/**
 * 한글 스크립트 매크로(JScript) 해석기 — 녹화 매크로가 쓰는 범위만 다룬다.
 *
 * 지원 문장:
 *   HAction.Run("동작");
 *   HAction.GetDefault("동작", HParameterSet.HXxx.HSet);
 *   with (HParameterSet.HXxx) { 항목 = 값; … }
 *   HParameterSet.HXxx.항목 = 값;
 *   HAction.Execute("동작", HParameterSet.HXxx.HSet);
 * 값: "문자열", 숫자(음수 포함), true/false, FontType("TTF"), RGBColor(r, g, b), FindDir("AllDoc") 등.
 * 그 밖의 문장(if·for·변수 등)은 실행하지 않고 '지원하지 않는 문장'으로 알린다.
 */

export type MacroValue = string | number | boolean | { rgb: [number, number, number] };

export type MacroOp =
  | { kind: 'run'; action: string }
  | { kind: 'execute'; action: string; params: Record<string, MacroValue> };

export interface CompiledMacro {
  ops: MacroOp[];
  unsupported: string[];
}

type Tok = { t: 'str' | 'num' | 'id' | 'p'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === '"' || c === "'") {
      let s = '';
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < src.length) {
          const n = src[i + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
          i += 2;
        } else s += src[i++];
      }
      i++;
      out.push({ t: 'str', v: s });
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(0x[0-9a-fA-F]+|[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?)/.exec(src.slice(i))!;
      out.push({ t: 'num', v: m[1] });
      i += m[1].length;
      continue;
    }
    if (/[A-Za-z_$\u0080-￿]/.test(c)) {
      const m = /^[A-Za-z0-9_$\u0080-￿]+/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    out.push({ t: 'p', v: c });
    i++;
  }
  return out;
}

/** function OnScriptMacro_…() { 본문 } 에서 본문만 꺼낸다. */
function body(script: string): string {
  const head = /function\s+OnScriptMacro[^(]*\([^)]*\)\s*\{/.exec(script);
  if (!head) return script;
  const start = head.index + head[0].length;
  let depth = 1;
  let inStr: string | null = null;
  for (let i = start; i < script.length; i++) {
    const c = script[i];
    if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'") inStr = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return script.slice(start, i);
  }
  return script.slice(start);
}

export function compileMacro(script: string): CompiledMacro {
  const toks = tokenize(body(script));
  let p = 0;
  const ops: MacroOp[] = [];
  const unsupported: string[] = [];
  const sets = new Map<string, Record<string, MacroValue>>();

  const peek = (k = 0) => toks[p + k];
  const isP = (v: string, k = 0) => peek(k)?.t === 'p' && peek(k)?.v === v;
  const isId = (v: string, k = 0) => peek(k)?.t === 'id' && peek(k)?.v === v;
  const expectP = (v: string) => { if (!isP(v)) throw new Error(`'${v}' 필요`); p++; };

  /** a.b.c 꼴 경로 */
  const path = (): string[] => {
    const parts: string[] = [];
    if (peek()?.t !== 'id') throw new Error('이름 필요');
    parts.push(toks[p++].v);
    while (isP('.') && peek(1)?.t === 'id') { p++; parts.push(toks[p++].v); }
    return parts;
  };

  const value = (): MacroValue => {
    const tk = peek();
    if (!tk) throw new Error('값 필요');
    if (isP('-') && peek(1)?.t === 'num') { p += 2; return -Number(toks[p - 1].v); }
    if (isP('(')) { p++; const v = value(); expectP(')'); return v; }
    if (tk.t === 'str') { p++; return tk.v; }
    if (tk.t === 'num') { p++; return Number(tk.v); }
    if (tk.t === 'id') {
      if (tk.v === 'true') { p++; return true; }
      if (tk.v === 'false') { p++; return false; }
      const parts = path();
      if (isP('(')) {
        p++;
        const args: MacroValue[] = [];
        while (!isP(')')) { args.push(value()); if (isP(',')) p++; else break; }
        expectP(')');
        const fn = parts[parts.length - 1];
        if (fn === 'RGBColor' && args.length >= 3) {
          return { rgb: [Number(args[0]) & 255, Number(args[1]) & 255, Number(args[2]) & 255] };
        }
        // FontType("TTF"), FindDir("AllDoc"), …은 인자 그대로.
        return args[0] ?? fn;
      }
      return parts.join('.');
    }
    throw new Error('알 수 없는 값');
  };

  /** HParameterSet.HXxx(.HSet) → HXxx */
  const setName = (parts: string[]): string => {
    const i = parts.indexOf('HParameterSet');
    return i >= 0 && parts[i + 1] ? parts[i + 1] : parts.filter(x => x !== 'HSet').join('.');
  };

  const assignInto = (set: string) => {
    const parts = path();
    expectP('=');
    const v = value();
    if (isP(';')) p++;
    const item = parts[parts.length - 1];
    if (!sets.has(set)) sets.set(set, {});
    sets.get(set)![item] = v;
  };

  /** 지원하지 않는 문장은 ; 또는 짝 맞는 } 까지 건너뛰고 기록한다. */
  const skip = (from: number) => {
    let depth = 0;
    while (p < toks.length) {
      const tk = toks[p++];
      if (tk.t === 'p' && tk.v === '{') depth++;
      else if (tk.t === 'p' && tk.v === '}') { if (--depth <= 0) break; }
      else if (tk.t === 'p' && tk.v === ';' && depth === 0) break;
    }
    const text = toks.slice(from, p).map(t => (t.t === 'str' ? `"${t.v}"` : t.v)).join(' ');
    unsupported.push(text.length > 80 ? text.slice(0, 77) + '…' : text);
  };

  while (p < toks.length) {
    const from = p;
    try {
      if (isP(';')) { p++; continue; }
      if (isId('HAction') && isP('.', 1) && peek(2)?.t === 'id') {
        const method = toks[p + 2].v;
        p += 3;
        expectP('(');
        const action = value();
        let set = '';
        if (isP(',')) { p++; set = setName(path()); }
        expectP(')');
        if (isP(';')) p++;
        const name = String(action);
        if (method === 'Run') ops.push({ kind: 'run', action: name });
        else if (method === 'GetDefault') sets.set(set || name, {});
        else if (method === 'Execute') ops.push({ kind: 'execute', action: name, params: { ...(sets.get(set || name) ?? {}) } });
        else { p = from; skip(from); }
        continue;
      }
      if (isId('with') && isP('(', 1)) {
        p += 2;
        const set = setName(path());
        expectP(')');
        expectP('{');
        while (!isP('}') && p < toks.length) assignInto(set);
        expectP('}');
        continue;
      }
      if (isId('HParameterSet')) {
        const save = p;
        const parts = path();
        if (isP('=')) {
          p = save;
          assignInto(setName(parts.slice(0, -1)));
          continue;
        }
        p = from;
      }
      skip(from);
    } catch {
      p = from;
      skip(from);
    }
  }
  return { ops, unsupported };
}

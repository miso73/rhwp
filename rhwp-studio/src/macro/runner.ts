/**
 * 해석한 한글 매크로 동작을 rhwp 편집기에서 실행한다.
 *
 *  - CharShape(글자 모양): 글꼴·진하게·기울임·밑줄·글자색·크기·자간·장평·상대 크기·글자 위치
 *  - AllReplace / ExecReplace(모두 바꾸기): 찾을 말 → 바꿀 말 (이어진 바꾸기는 한 번에 되돌리기)
 *  - Run: SelectAll·Cancel·CharShapeBold/Italic/Underline·Undo·Redo·Copy·Cut·Paste·커서 이동 등
 * 그 밖의 동작은 건너뛰고 결과에 알린다.
 */
import type { MacroOp, MacroValue } from './interpreter';

export interface MacroHost {
  applyCharFormat(props: Record<string, unknown>): void;
  /** 여러 바꾸기를 되돌리기 한 번으로 실행하고 바꾼 개수를 돌려준다. */
  replaceAll(items: { find: string; replace: string; caseSensitive: boolean }[]): number;
  command(id: string): void;
  key(key: string, mods?: { shift?: boolean; ctrl?: boolean }): void;
  cancelSelection(): void;
}

export interface MacroRunResult {
  done: number;
  skipped: string[];
  replaced: number;
}

const LANGS = ['Hangul', 'Latin', 'Hanja', 'Japanese', 'Other', 'Symbol', 'User'] as const;

function hex(v: MacroValue | undefined): string | undefined {
  if (v && typeof v === 'object' && 'rgb' in v) {
    return '#' + v.rgb.map(n => n.toString(16).padStart(2, '0')).join('');
  }
  if (typeof v === 'number' && v >= 0 && v <= 0xffffff) {
    // 한글 COLORREF 는 0x00BBGGRR.
    const r = v & 255, g = (v >> 8) & 255, b = (v >> 16) & 255;
    return '#' + [r, g, b].map(n => n.toString(16).padStart(2, '0')).join('');
  }
  return undefined;
}

function langArray(params: Record<string, MacroValue>, prefix: string): number[] | undefined {
  const vals = LANGS.map(l => params[prefix + l]);
  if (vals.every(v => v === undefined)) return undefined;
  const first = Number(vals.find(v => v !== undefined));
  return vals.map(v => (v === undefined ? first : Number(v)));
}

export function charShapeProps(params: Record<string, MacroValue>): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const face = LANGS.map(l => params['FaceName' + l]).find(v => typeof v === 'string' && v);
  if (face) props.fontName = face;
  if (params.Bold !== undefined) props.bold = !!params.Bold;
  if (params.Italic !== undefined) props.italic = !!params.Italic;
  if (params.UnderlineType !== undefined) props.underline = Number(params.UnderlineType) !== 0;
  else if (params.Underline !== undefined) props.underline = !!params.Underline;
  if (params.StrikeOutType !== undefined) props.strikethrough = Number(params.StrikeOutType) !== 0;
  if (params.SuperScript !== undefined) props.superscript = !!params.SuperScript;
  if (params.SubScript !== undefined) props.subscript = !!params.SubScript;
  const color = hex(params.TextColor);
  if (color) props.textColor = color;
  if (typeof params.Height === 'number' && params.Height > 0) props.fontSize = params.Height;
  const spacings = langArray(params, 'Spacing');
  if (spacings) props.spacings = spacings;
  const ratios = langArray(params, 'Ratio');
  if (ratios) props.ratios = ratios;
  const sizes = langArray(params, 'Size');
  if (sizes) props.relativeSizes = sizes;
  const offsets = langArray(params, 'Offset');
  if (offsets) props.charOffsets = offsets;
  return props;
}

const RUN_COMMANDS: Record<string, string> = {
  SelectAll: 'edit:select-all',
  CharShapeBold: 'format:bold',
  CharShapeItalic: 'format:italic',
  CharShapeUnderline: 'format:underline',
  Undo: 'edit:undo',
  Redo: 'edit:redo',
  Copy: 'edit:copy',
  Cut: 'edit:cut',
  Paste: 'edit:paste',
};

const RUN_KEYS: Record<string, [string, { shift?: boolean; ctrl?: boolean }?]> = {
  MoveLeft: ['ArrowLeft'], MoveRight: ['ArrowRight'], MoveUp: ['ArrowUp'], MoveDown: ['ArrowDown'],
  MoveLineBegin: ['Home'], MoveLineEnd: ['End'],
  MoveDocBegin: ['Home', { ctrl: true }], MoveDocEnd: ['End', { ctrl: true }],
  MoveSelLeft: ['ArrowLeft', { shift: true }], MoveSelRight: ['ArrowRight', { shift: true }],
  MoveSelUp: ['ArrowUp', { shift: true }], MoveSelDown: ['ArrowDown', { shift: true }],
  MoveSelLineBegin: ['Home', { shift: true }], MoveSelLineEnd: ['End', { shift: true }],
  MoveWordBegin: ['ArrowLeft', { ctrl: true }], MoveWordEnd: ['ArrowRight', { ctrl: true }],
  MoveSelWordBegin: ['ArrowLeft', { ctrl: true, shift: true }], MoveSelWordEnd: ['ArrowRight', { ctrl: true, shift: true }],
  BreakPara: ['Enter'], DeleteBack: ['Backspace'], Delete: ['Delete'],
};

export function runMacro(ops: MacroOp[], host: MacroHost): MacroRunResult {
  const result: MacroRunResult = { done: 0, skipped: [], replaced: 0 };
  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    if (op.kind === 'execute' && (op.action === 'AllReplace' || op.action === 'ExecReplace')) {
      // 이어진 바꾸기는 한 덩어리로(되돌리기 한 번).
      const items: { find: string; replace: string; caseSensitive: boolean }[] = [];
      while (i < ops.length) {
        const o = ops[i];
        if (o.kind !== 'execute' || (o.action !== 'AllReplace' && o.action !== 'ExecReplace')) break;
        const pr = o.params;
        const find = String(pr.FindString ?? '');
        if (!find) { i++; continue; }
        if (Number(pr.FindRegExp ?? 0) || Number(pr.UseWildCards ?? 0) || Number(pr.FindJaso ?? 0)) {
          result.skipped.push(`바꾸기(정규식·와일드카드·자소): ${find}`);
          i++;
          continue;
        }
        items.push({ find, replace: String(pr.ReplaceString ?? ''), caseSensitive: !!Number(pr.MatchCase ?? 0) });
        i++;
      }
      if (items.length) {
        result.replaced += host.replaceAll(items);
        result.done += items.length;
      }
      continue;
    }
    i++;
    if (op.kind === 'execute') {
      if (op.action === 'CharShape') {
        const props = charShapeProps(op.params);
        if (Object.keys(props).length) host.applyCharFormat(props);
        result.done++;
      } else {
        result.skipped.push(`${op.action} 실행`);
      }
      continue;
    }
    if (op.action === 'Cancel') { host.cancelSelection(); result.done++; continue; }
    const cmd = RUN_COMMANDS[op.action];
    if (cmd) { host.command(cmd); result.done++; continue; }
    const key = RUN_KEYS[op.action];
    if (key) { host.key(key[0], key[1]); result.done++; continue; }
    result.skipped.push(op.action);
  }
  return result;
}

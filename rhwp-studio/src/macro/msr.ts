/**
 * 한글(한컴) 스크립트 매크로 파일(.msr) 읽기.
 *
 * 구조(한글 2013~2024 에서 저장한 파일로 확인):
 *   "HWPW Script Macro Definition V1.0" 1A 01..05 "Hancom Inc(HNC)" + 0 채움 … (바이트 0~91)
 *   [92]  int32 단축키 칸 번호 (0 = Alt+1 … 8 = Alt+9, 9 = Alt+0, 10 = Alt+-,
 *                               11 = Alt+Shift+1 … 21 = Alt+Shift+-)
 *   int32 이름 길이(UTF-16 글자 수, NUL 제외) + 이름(UTF-16LE) + NUL
 *   int32 설명 길이 + 설명 + NUL
 *   int32 스크립트 길이 + 스크립트(UTF-16LE, JScript)
 * 머리 구조가 다르면 스크립트 본문(function OnScriptMacro_…)만 찾아 읽는다.
 */
export interface MsrMacro {
  name: string;
  description: string;
  /** 단축키 칸 번호(없으면 -1). */
  slot: number;
  script: string;
}

const SIGNATURE = 'HWPW Script Macro Definition';

function utf16le(bytes: Uint8Array, start: number, chars: number): string {
  return new TextDecoder('utf-16le').decode(bytes.subarray(start, start + chars * 2));
}

export function isMsr(bytes: Uint8Array): boolean {
  return new TextDecoder('latin1').decode(bytes.subarray(0, SIGNATURE.length)) === SIGNATURE;
}

export function parseMsr(buffer: ArrayBuffer, fileName = ''): MsrMacro {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (!isMsr(bytes)) throw new Error('한글 매크로 파일(.msr)이 아닙니다');

  // 정해진 자리에서 먼저 읽는다.
  try {
    const slot = view.getInt32(92, true);
    let p = 96;
    const nameLen = view.getInt32(p, true); p += 4;
    if (nameLen < 0 || nameLen > 200) throw new Error('name');
    const name = utf16le(bytes, p, nameLen); p += nameLen * 2 + 2; // 끝 NUL
    const descLen = view.getInt32(p, true); p += 4;
    if (descLen < 0 || descLen > 2000) throw new Error('desc');
    const description = utf16le(bytes, p, descLen); p += descLen * 2 + 2; // 끝 NUL
    const scriptLen = view.getInt32(p, true); p += 4;
    if (scriptLen <= 0 || p + scriptLen * 2 > bytes.length + 2) throw new Error('script');
    const script = utf16le(bytes, p, scriptLen).replace(/\0+$/, '');
    if (!/function\s+OnScriptMacro/.test(script)) throw new Error('body');
    return { name: name || nameFromScript(script, fileName), description, slot: slot >= 0 && slot <= 21 ? slot : -1, script };
  } catch {
    // 머리 구조가 다르면 본문만 찾는다.
  }
  const text = new TextDecoder('utf-16le').decode(bytes.subarray(bytes.length % 2 === 0 ? 0 : 1));
  const at = text.indexOf('function OnScriptMacro');
  if (at < 0) throw new Error('매크로 스크립트를 찾지 못했습니다');
  const script = text.slice(at).replace(/\0+$/, '');
  return { name: nameFromScript(script, fileName), description: '', slot: -1, script };
}

function nameFromScript(script: string, fileName: string): string {
  const m = /function\s+OnScriptMacro_([^\s(]+)\s*\(/.exec(script);
  return m?.[1] || fileName.replace(/\.msr$/i, '') || '매크로';
}

/** 단축키 칸 번호 → 표시 이름. */
export function slotLabel(slot: number): string {
  if (slot < 0 || slot > 21) return '';
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'];
  return slot <= 10 ? `Alt+${keys[slot]}` : `Alt+Shift+${keys[slot - 11]}`;
}

/** 키 이벤트 → 단축키 칸 번호(아니면 -1). iPad 키보드의 Option 은 Alt 와 같다. */
export function slotFromKeyEvent(e: KeyboardEvent): number {
  if (!e.altKey || e.ctrlKey || e.metaKey) return -1;
  const code = e.code;
  let idx = -1;
  if (/^Digit[1-9]$/.test(code)) idx = Number(code.slice(5)) - 1;
  else if (code === 'Digit0') idx = 9;
  else if (code === 'Minus') idx = 10;
  if (idx < 0) return -1;
  return e.shiftKey ? idx + 11 : idx;
}

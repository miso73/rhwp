/**
 * [iPad fix39] 캔버스 상태 문자열(font·fillStyle) 해석 — PDF 벡터 글자 쓰기에 쓴다.
 */

export interface ParsedFont {
  style: 'normal' | 'italic' | 'oblique';
  weight: number;
  sizePx: number;
  families: string[];
}

/** 캔버스가 정규화한 font 문자열(예: `bold 13.33px "함초롬바탕", serif`)을 나눈다. */
export function parseCanvasFont(font: string): ParsedFont | null {
  const m = /(?:^|\s)(\d*\.?\d+(?:e[+-]?\d+)?)px(?:\s*\/\s*\S+)?\s+(.+)$/i.exec(font.trim());
  if (!m) return null;
  const sizePx = Number(m[1]);
  const head = font.trim().slice(0, m.index + (m[0].startsWith(' ') ? 1 : 0)).toLowerCase();
  let style: ParsedFont['style'] = 'normal';
  if (/\bitalic\b/.test(head)) style = 'italic';
  else if (/\boblique\b/.test(head)) style = 'oblique';
  let weight = 400;
  const wn = /\b([1-9]00)\b/.exec(head);
  if (wn) weight = Number(wn[1]);
  else if (/\bbolder\b|\bbold\b/.test(head)) weight = 700;
  else if (/\blighter\b/.test(head)) weight = 300;
  const families: string[] = [];
  let cur = ''; let quote: string | null = null;
  for (const ch of m[2]) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ',') { if (cur.trim()) families.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) families.push(cur.trim());
  if (!(sizePx > 0) || families.length === 0) return null;
  return { style, weight, sizePx, families };
}

/** `#rrggbb`, `#rgb`, `rgb(a)(…)` 를 0..1 색과 투명도로. 그라데이션 등은 null. */
export function parseCssColor(c: unknown): { r: number; g: number; b: number; a: number } | null {
  if (typeof c !== 'string') return null;
  const s = c.trim().toLowerCase();
  let mm = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (mm) {
    const n = parseInt(mm[1], 16);
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a: mm[2] ? parseInt(mm[2], 16) / 255 : 1 };
  }
  mm = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (mm) return { r: parseInt(mm[1] + mm[1], 16) / 255, g: parseInt(mm[2] + mm[2], 16) / 255, b: parseInt(mm[3] + mm[3], 16) / 255, a: 1 };
  mm = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (mm) {
    let a = 1;
    if (mm[4] !== undefined) a = mm[4].endsWith('%') ? Number(mm[4].slice(0, -1)) / 100 : Number(mm[4]);
    return { r: Number(mm[1]) / 255, g: Number(mm[2]) / 255, b: Number(mm[3]) / 255, a };
  }
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (s === 'white') return { r: 1, g: 1, b: 1, a: 1 };
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  return null;
}

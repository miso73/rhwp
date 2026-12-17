/** [iPad fix41] 벡터 PDF: 글자마다 글꼴 고르기(브라우저의 글꼴 대체와 같은 순서). */

export function isBlankCp(cp: number): boolean {
  return cp <= 0x20 || cp === 0xa0 || cp === 0x3000 || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfeff;
}

/** 결합 문자(옛한글 자모 결합·발음 기호·이체자 선택자 등)는 앞 글자와 같은 글꼴로 쓴다. */
function joinsPrevious(cp: number): boolean {
  return (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0xd7b0 && cp <= 0xd7ff)
    || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef) || cp === 0x200d || cp === 0x302e || cp === 0x302f;
}

export interface FontSegment<F> { font: F; text: string }

/**
 * [iPad fix41] 브라우저처럼 글자마다 글꼴을 고른다.
 *
 * 전에는 글자 묶음 전체를 가진 글꼴만 골라, 제목용·장식용 글꼴(2,350자 글꼴, 특수 기호가 없는 글꼴)
 * 에 없는 글자가 한 자라도 끼면 묶음 전체가 다음 글꼴로 바뀌었다. 이제 글자마다 이름 순서대로
 * 그 글자를 가진 첫 글꼴을 쓰고, 같은 글꼴이 이어지는 글자끼리 묶는다. 빈칸과 결합 문자는 앞
 * 글자의 글꼴을 따른다. 어떤 글꼴에도 없는 글자가 있으면 null.
 */
export function segmentByFont<F>(text: string, fonts: readonly F[], has: (font: F, cp: number) => boolean, fallback: F | null): FontSegment<F>[] | null {
  const segs: FontSegment<F>[] = [];
  let pending = ''; // 아직 글꼴이 정해지지 않은 앞쪽 빈칸
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const last = segs[segs.length - 1];
    if (isBlankCp(cp) || joinsPrevious(cp)) {
      if (last) last.text += ch; else pending += ch;
      continue;
    }
    let font: F | null = null;
    for (const cand of fonts) { if (has(cand, cp)) { font = cand; break; } }
    if (font === null && fallback !== null && has(fallback, cp)) font = fallback;
    if (font === null) return null;
    if (last && last.font === font) last.text += ch;
    else { segs.push({ font, text: pending + ch }); pending = ''; }
  }
  if (pending) {
    if (segs.length) segs[segs.length - 1].text += pending;
    else return null; // 빈칸뿐
  }
  return segs;
}


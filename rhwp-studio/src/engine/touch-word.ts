/** [수정판 fix55] 손가락 글 선택의 계산: 낱말 경계와 선택할 수 있는 범위. */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 글에서 at 이 놓인 낱말의 범위. 앞뒤 따옴표·문장 부호는 뺀다. 빈칸 위면 앞 낱말, 없으면 뒤 낱말. */
export function wordRange(text: string, at: number): [number, number] | null {
  const solid = (i: number) => i >= 0 && i < text.length && !/\s/.test(text[i]);
  let i = Math.max(0, Math.min(at, text.length));
  if (!solid(i)) {
    if (solid(i - 1)) i -= 1;
    else { while (i < text.length && !solid(i)) i += 1; if (!solid(i)) return null; }
  }
  let s = i;
  let e = i + 1;
  while (solid(s - 1)) s -= 1;
  while (solid(e)) e += 1;
  const mark = /[.,!?;:"'“”‘’()[\]{}<>「」『』…·]/;
  let a = s;
  let b = e;
  while (a < b && mark.test(text[a])) a += 1;
  while (b > a && mark.test(text[b - 1])) b -= 1;
  return a < b ? [a, b] : [s, e];
}

/** 두 자리가 같은 글 흐름(본문끼리, 같은 칸끼리)인가. 본문과 표 칸을 걸친 선택은 만들지 않는다. */
export function sameFlow(a: any, b: any): boolean {
  if (a.sectionIndex !== b.sectionIndex) return false;
  const path = (p: any) => JSON.stringify((p.cellPath ?? []).map((c: any, i: number, all: any[]) =>
    [c.controlIndex, c.cellIndex, i === all.length - 1 ? 0 : c.cellParaIndex]));
  return a.parentParaIndex === b.parentParaIndex && a.controlIndex === b.controlIndex
    && a.cellIndex === b.cellIndex && path(a) === path(b);
}

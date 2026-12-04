/** [#9804] iPad(iOS) 폴백 입력의 글자 차이 계산 — 다른 모듈에 의존하지 않는 순수 함수. */

/**
 * [#9804] contentEditable 값이 기준 텍스트에 한 군데 끼워 넣은 결과일 때 끼워진 부분을 돌려준다.
 * 기준 텍스트의 글자가 지워졌으면 null.
 */
export function iosInsertedText(base: string, text: string): string | null {
  if (text.length < base.length) return null;
  let p = 0;
  const maxP = base.length;
  while (p < maxP && base.charCodeAt(p) === text.charCodeAt(p)) p++;
  let sfx = 0;
  const maxS = base.length - p;
  while (sfx < maxS && base.charCodeAt(base.length - 1 - sfx) === text.charCodeAt(text.length - 1 - sfx)) sfx++;
  if (p + sfx < base.length) return null;
  return text.slice(p, text.length - sfx);
}

/**
 * [#9804 후속] 거울 입력칸의 끝 줄바꿈 차이를 무시하고 새로 끼워진 글자를 구한다.
 *
 * 입력칸 끝의 빈 문단에 글자를 넣거나 지우면 브라우저가 맨 끝 보조 줄바꿈을 지우거나 덧붙인다
 * (예: 기준 "가\n\n\n" → 'ㅅ' 입력 "가\n\nㅅ" → 지움 "가\n\n"). 줄바꿈 하나만 떼고 비교하면
 * 지움이 "기준 글자 삭제"로 보여 세션이 끊기고, 한글 조합의 첫 글자('ㅅ')가 지워지지 않은 채
 * 다음 글자('수')가 붙었다(실기기 fix11: "ㅅ수숫수저정"). 같은 앞부분을 먼저 떼고, 남은
 * 뒷부분끼리는 끝 줄바꿈을 모두 뗀 뒤 비교한다.
 */
export function iosInsertedTextLoose(base: string, text: string): string | null {
  let p = 0;
  const max = Math.min(base.length, text.length);
  while (p < max && base.charCodeAt(p) === text.charCodeAt(p)) p++;
  const baseRest = base.slice(p).replace(/\n+$/, '');
  const textRest = text.slice(p).replace(/\n+$/, '');
  return iosInsertedText(baseRest, textRest);
}


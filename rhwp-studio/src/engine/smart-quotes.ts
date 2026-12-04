/**
 * [#9804 후속] 따옴표 자동 바꾸기 — 키보드로 친 곧은 따옴표(" ')를
 * 한글 문서에서 쓰는 둥근 따옴표(“ ” ‘ ’)로 바꾼다.
 *
 * 여는 따옴표: 문단 맨 앞이거나, 바로 앞 글자가 공백·여는 괄호·여는 따옴표일 때.
 * 그 밖에는 닫는 따옴표. 영어 축약(don't)의 아포스트로피는 ’ 가 되어 맞다.
 *
 * 끄려면 주소 뒤에 ?smartquotes=off 를 붙여 한 번 열면 기억된다(?smartquotes=on 으로 다시 켬).
 */

const STORAGE_KEY = 'rhwp-smart-quotes';
const OPEN_CONTEXT = new Set([
  ' ', '\t', '\n', '\r', ' ', '　',
  '(', '[', '{', '<', '“', '‘', '「', '『', '《', '〈', '（', '【',
]);

let enabled: boolean | null = null;

export function smartQuotesEnabled(): boolean {
  if (enabled !== null) return enabled;
  enabled = true;
  try {
    const q = new URLSearchParams(location.search).get('smartquotes');
    if (q === 'off' || q === '0') localStorage.setItem(STORAGE_KEY, 'off');
    else if (q === 'on' || q === '1') localStorage.removeItem(STORAGE_KEY);
    enabled = localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch { /* 저장소를 쓸 수 없으면 켠 상태 */ }
  return enabled;
}

/**
 * text 안의 곧은 따옴표를 둥근 따옴표로 바꾼다. before 는 text 바로 앞 문서 글자('' = 문단 맨 앞).
 * 글자 수는 바뀌지 않는다(1:1 치환) — 입력 세션의 길이 계산이 그대로 맞는다.
 */
export function smartenQuotes(text: string, before: string): string {
  if (!text || (text.indexOf('"') < 0 && text.indexOf("'") < 0)) return text;
  let prev = before;
  let out = '';
  for (const ch of text) {
    let c = ch;
    if (ch === '"' || ch === "'") {
      const opening = prev === '' || OPEN_CONTEXT.has(prev);
      if (ch === '"') c = opening ? '“' : '”';
      else c = opening ? '‘' : '’';
    }
    out += c;
    prev = c;
  }
  return out;
}

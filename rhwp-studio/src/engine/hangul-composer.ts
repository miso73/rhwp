/** [수정판 fix52] 앱 키보드의 두벌식 한글 조합. 자모를 하나씩 받아 지금 조합 중인 글자를 돌려준다. */
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
const PAIRS: Record<string, string> = {
  ㅗㅏ: 'ㅘ', ㅗㅐ: 'ㅙ', ㅗㅣ: 'ㅚ', ㅜㅓ: 'ㅝ', ㅜㅔ: 'ㅞ', ㅜㅣ: 'ㅟ', ㅡㅣ: 'ㅢ',
  ㄱㅅ: 'ㄳ', ㄴㅈ: 'ㄵ', ㄴㅎ: 'ㄶ', ㄹㄱ: 'ㄺ', ㄹㅁ: 'ㄻ', ㄹㅂ: 'ㄼ', ㄹㅅ: 'ㄽ', ㄹㅌ: 'ㄾ', ㄹㅍ: 'ㄿ', ㄹㅎ: 'ㅀ', ㅂㅅ: 'ㅄ',
};
const SPLIT: Record<string, string> = Object.fromEntries(Object.entries(PAIRS).map(([k, v]) => [v, k]));

interface Syllable { c: string; v: string; t: string }

function render({ c, v, t }: Syllable): string {
  if (c && v) return String.fromCharCode(0xac00 + (CHO.indexOf(c) * 21 + JUNG.indexOf(v)) * 28 + (t ? JONG.indexOf(t) : 0));
  return c || v;
}

export function isJamo(ch: string): boolean { return ch.length === 1 && (CHO.includes(ch) || JUNG.includes(ch)); }

export class HangulComposer {
  /** 지금 글자가 만들어져 온 단계들. 지우기는 한 단계씩 되돌아간다. */
  private steps: Syllable[] = [];

  get composing(): boolean { return this.steps.length > 0; }
  reset(): void { this.steps = []; }

  /** 자모 하나를 넣는다. 조합 중이던 글자(있으면 한 글자)를 이 결과로 바꾸면 된다. */
  input(j: string): string {
    const s = this.steps[this.steps.length - 1];
    if (!s) return this.start({ c: '', v: '', t: '', ...(JUNG.includes(j) ? { v: j } : { c: j }) });
    if (JUNG.includes(j)) {
      if (!s.t) {
        const v = s.v ? PAIRS[s.v + j] : j;
        return v ? this.grow({ ...s, v }) : render(s) + this.start({ c: '', v: j, t: '' });
      }
      const parts = SPLIT[s.t];
      const [keep, move] = parts ? [parts[0], parts[1]] : ['', s.t];
      const done = render({ ...s, t: keep });
      this.steps = [{ c: move, v: '', t: '' }];
      return done + this.grow({ c: move, v: j, t: '' });
    }
    if (s.c && s.v) {
      const t = s.t ? PAIRS[s.t + j] : JONG.includes(j) ? j : '';
      if (t) return this.grow({ ...s, t });
    }
    return render(s) + this.start({ c: j, v: '', t: '' });
  }

  /** 자모 하나를 지운다. 조합 중이던 글자를 이 결과로 바꾸면 된다(빈 글이면 글자가 사라진다). */
  back(): string {
    this.steps.pop();
    const s = this.steps[this.steps.length - 1];
    return s ? render(s) : '';
  }

  private start(s: Syllable): string { this.steps = [s]; return render(s); }
  private grow(s: Syllable): string { this.steps.push(s); return render(s); }
}

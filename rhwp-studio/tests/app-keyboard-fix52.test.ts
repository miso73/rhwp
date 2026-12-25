// [수정판 fix52] 앱 키보드: 두벌식 조합, 크기·자리 계산.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HangulComposer } from '../src/engine/hangul-composer.ts';

function type(keys: string): string {
  const c = new HangulComposer();
  let out = '';
  for (const k of keys) {
    const had = c.composing;
    const next = k === '<' ? c.back() : c.input(k);
    out = (had ? out.slice(0, -1) : out) + next;
  }
  return out;
}

test('두벌식 조합', () => {
  for (const [keys, want] of [
    ['ㅎㅏㄴㅏㄴㅣㅁㅇㅢ', '하나님의'], ['ㅇㅡㅣㄹㅗㅇㅜㄴ', '의로운'], ['ㅇㅡㅣㄹㅗㅇㅜㄴ<', '의로우'],
    ['ㄷㅏㄹㄱㅇㅣ', '닭이'], ['ㄷㅏㄹㄱㅣ', '달기'], ['ㅇㅓㅂㅅㅇㅓ', '없어'], ['ㅇㅓㅂㅅㅓ', '업서'],
    ['ㄱㅏㄸㅏ', '가따'], ['ㄱㅏㅆㄷㅏ', '갔다'], ['ㄲㅗㅏㄱ', '꽉'], ['ㅇㅗㅐ', '왜'], ['ㅁㅜㅓ', '뭐'], ['ㅋㅋㅋ', 'ㅋㅋㅋ'], ['ㅠㅠ', 'ㅠㅠ'],
    ['ㅇㅏㄴㅎㄷㅏ', '않다'], ['ㅇㅣㄹㄱㄷㅏ', '읽다'], ['ㅇㅏㄺ'.replace('ㄺ', 'ㄹㄱ') + '<<<', 'ㅇ'],
  ] as const) assert.equal(type(keys), want, keys);
});

test('지우기는 조합 단계를 하나씩 되돌리고, 다 지우면 글자가 없어진다', () => {
  assert.equal(type('ㄱㅏㅂㅅ<'), '갑');
  assert.equal(type('ㄱㅏㅂㅅ<<'), '가');
  assert.equal(type('ㄱㅏㅂㅅ<<<<'), '');
  assert.equal(type('ㄱㅗㅏ<'), '고');
});

test('크기와 자리: 가로는 화면의 7할, 어떤 값이 저장돼 있어도 화면 안에 든다', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/view/app-keyboard.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export function fitBox'), src.indexOf('const CSS')).replaceAll('export function', 'function');
  const { stripTypeScriptTypes } = await import('node:module') as any;
  const fitBox = new Function(`${stripTypeScriptTypes(body)}; return fitBox;`)();
  assert.deepEqual(fitBox(null, 1194, 834), { w: 836, h: 334, x: 179, y: 472 });
  for (const [vw, vh] of [[1194, 834], [834, 1194], [600, 834]]) {
    for (const saved of [{ w: 9999, h: 9999, x: -500, y: 9999 }, { w: 10, h: 10, x: 5000, y: -50 }, null]) {
      const b = fitBox(saved, vw, vh);
      assert.ok(b.x >= 8 && b.y >= 60 && b.x + b.w <= vw - 8 && b.y + b.h <= vh - 8, JSON.stringify([vw, vh, saved, b]));
    }
  }
});

test('[fix53] 배열: 줄마다 폭이 같고, ▲ 바로 아래가 ▼, 글자 줄은 윈도우 자판만큼 어긋난다', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module') as any;
  const src = readFileSync(new URL('../src/view/app-keyboard.ts', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('const ROWS'), src.indexOf('interface Box')).replaceAll('export function', 'function');
  const { layout, COLS, physicalKey } = new Function(`${stripTypeScriptTypes(part)}; return { layout, COLS, physicalKey };`)();
  for (const mode of ['ko', 'en', 'sym']) {
    const at = new Map<string, number>();
    for (const row of layout(mode)) {
      let x = 0;
      for (const k of row) { assert.ok(!at.has(k.id), `${mode} ${k.id} 겹침`); at.set(k.id, x); x += k.w; }
      assert.equal(x, COLS, mode);
    }
    assert.equal(at.get('ArrowUp'), at.get('ArrowDown'));
    if (mode === 'ko') assert.deepEqual(['1', 'ㅂ', 'ㅁ', 'ㅋ'].map((k) => at.get(k)), [1, 1.5, 1.75, 2.25]);
  }
  // [fix54] 한/영 글쇠 대신 Ctrl·Option 을 왼쪽 아래에 둔다. 단축키는 한글이 켜져 있어도 같은 자리의 영문 글쇠로 간다.
  assert.deepEqual(layout('ko')[4].slice(0, 2).map((k: any) => k.id), ['ctrl', 'alt']);
  assert.ok(!layout('ko').flat().some((k: any) => k.id === 'lang'));
  assert.deepEqual(physicalKey('ㅊ'), { key: 'c', code: 'KeyC' });
  assert.deepEqual(physicalKey('v'), { key: 'v', code: 'KeyV' });
});

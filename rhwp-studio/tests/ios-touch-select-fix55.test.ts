// [수정판 fix55] 손가락 글 선택의 낱말 경계, 좌우 분리 자판의 배열과 크기.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { sameFlow, wordRange } from '../src/engine/touch-word.ts';

const word = (text: string, at: number) => { const r = wordRange(text, at); return r && text.slice(...r); };

test('낱말 경계: 어절을 고르고 앞뒤 문장 부호는 뺀다', () => {
  const t = '성경이 말하는 ‘의로운’ 사람이다. 끝';
  assert.equal(word(t, 1), '성경이');
  assert.equal(word(t, 3), '성경이', '빈칸 위면 앞 낱말');
  assert.equal(word(t, 10), '의로운');
  assert.equal(word(t, t.indexOf('다.')), '사람이다');
  assert.equal(word(t, t.length), '끝');
  assert.equal(word('...', 1), '...');
  assert.equal(word('   ', 1), null);
  assert.equal(word('', 0), null);
});

test('본문과 표 칸, 서로 다른 칸을 걸쳐 고르지 않는다', () => {
  const body = { sectionIndex: 0, paragraphIndex: 1, charOffset: 0 };
  const cell = (cellIndex: number, para: number) => ({ sectionIndex: 0, paragraphIndex: 1, charOffset: 0, parentParaIndex: 1, controlIndex: 0, cellIndex, cellParaIndex: para, cellPath: [{ controlIndex: 0, cellIndex, cellParaIndex: para }] });
  assert.ok(sameFlow(body, { ...body, paragraphIndex: 5 }));
  assert.ok(sameFlow(cell(2, 0), cell(2, 3)));
  assert.ok(!sameFlow(cell(2, 0), cell(3, 0)));
  assert.ok(!sameFlow(body, cell(2, 0)));
});

test('좌우 분리 자판: 위 네 줄만 두벌식 왼손·오른손 사이가 벌어지고 스페이스는 하나다', () => {
  const src = readFileSync(new URL('../src/view/app-keyboard.ts', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('interface Key'), src.indexOf('const CSS')).replaceAll('export function', 'function');
  const { layout, COLS, fitSplit } = new Function(`${stripTypeScriptTypes(part)}; return { layout, COLS, fitSplit };`)();
  const rows = layout('ko', 'ko', 5);
  const plain = layout('ko');
  rows.forEach((row: any[], i: number) => {
    assert.equal(row.reduce((n, k) => n + k.w, 0), COLS + 5);
    assert.deepEqual(row.filter((k) => k.id).map((k) => k.id), plain[i].map((k: any) => k.id), '글쇠는 그대로');
    assert.equal(row.filter((k) => !k.id).length, i < 4 ? 1 : 0);
  });
  const beside = rows.slice(0, 4).map((row: any[]) => { const g = row.findIndex((k) => !k.id); return [row[g - 1].id, row[g + 1].id]; });
  assert.deepEqual(beside, [['5', '6'], ['ㅅ', 'ㅛ'], ['ㅎ', 'ㅗ'], ['ㅠ', 'ㅜ']]);
  for (const saved of [null, { h: 9999, y: -10, gap: 99 }, { h: 1, y: 9999, gap: 0 }]) {
    const b = fitSplit(saved, 1194, 834);
    assert.ok(b.h >= 220 && b.y >= 60 && b.y + b.h <= 834 && b.gap >= 1.5 && b.gap <= 9);
  }
});

test('[fix56] 스페이스 두 번: 글자 뒤 빈칸 하나일 때만 마침표로 바꾼다', () => {
  const src = readFileSync(new URL('../src/view/app-keyboard.ts', import.meta.url), 'utf8');
  const from = src.indexOf('export function endsWithWordSpace');
  const body = src.slice(from, src.indexOf('\n}', from) + 2).replace('export ', '');
  const ok = new Function(`${stripTypeScriptTypes(body)}; return endsWithWordSpace;`)();
  for (const t of ['한다 ', '한다\u00a0', '3 ', '”라고 했다” ']) assert.ok(ok(t), t);
  for (const t of ['한다', '한다  ', '한다. ', '한다, ', ' ', '', '줄\n ']) assert.ok(!ok(t), JSON.stringify(t));
});

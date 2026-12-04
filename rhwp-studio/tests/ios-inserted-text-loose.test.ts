import test from 'node:test';
import assert from 'node:assert/strict';
import { iosInsertedTextLoose } from '../src/engine/ios-text-diff.ts';

// [#9804 후속] iPad 거울 입력칸 끝의 보조 줄바꿈을 브라우저가 지우거나 덧붙여도
// 한글 조합(지움+넣기 쌍)이 "기준 글자 삭제"로 오인되지 않아야 한다.
// 실기기 fix11: 빈 문단에서 '수정'을 치면 "ㅅ수숫수저정"처럼 중간 글자가 남았다.

test('끝 빈 문단: 첫 자모 입력 → 지움 → 다음 글자', () => {
  const base = '가\n\n\n';
  assert.equal(iosInsertedTextLoose(base, '가\n\nㅅ'), 'ㅅ');
  assert.equal(iosInsertedTextLoose(base, '가\n\n'), '');
  assert.equal(iosInsertedTextLoose(base, '가\n\n수'), '수');
});

test('문단 가운데 끼우기', () => {
  assert.equal(iosInsertedTextLoose('가\n나다\n라\n', '가\n나x다\n라\n'), 'x');
});

test('기준 글자가 실제로 지워지면 null', () => {
  assert.equal(iosInsertedTextLoose('가\n나다\n라\n', '가\n다\n라\n'), null);
});

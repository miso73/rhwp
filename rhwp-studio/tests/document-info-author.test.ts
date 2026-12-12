// [iPad fix34] 지은이 칸에 프로그램 이름(rhwp)을 보이지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayedAuthor } from '../src/ui/document-author.ts';

test('rhwp 가 넣은 지은이는 빈 칸으로 보인다', () => {
  assert.equal(displayedAuthor('rhwp'), '');
  assert.equal(displayedAuthor(' RHWP '), '');
  assert.equal(displayedAuthor(undefined), '');
});

test('사람이 쓴 지은이는 그대로 보인다', () => {
  assert.equal(displayedAuthor('미소'), '미소');
  assert.equal(displayedAuthor('rhwp 연구회'), 'rhwp 연구회');
});

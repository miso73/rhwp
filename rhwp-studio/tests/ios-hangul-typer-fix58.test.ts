// [수정판 fix58] 매직 키보드의 한글을 앱이 조합한다.
// 실기기 녹화(2026-12-27, fix57): 「막하」를 지우고 「히다」를 치면 「막핳하히힏…」, 화면을 누른 뒤 「다다」를 치면 「닫다다」.
// 흉내 시험(크롬 + iPad 입력기 흉내): 수정 전 '막핳하히힏히다.' → 수정 후 '막히다.'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const src = read('engine/ios-hangul-typer.ts');
const JAMO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const part = src.slice(src.indexOf('const CODES'), src.indexOf('const MODIFIERS')).replaceAll('export ', '');
const hardKeyChar = new Function('isJamo', `${stripTypeScriptTypes(part)}; return hardKeyChar;`)((c: string) => JAMO.includes(c));
const ev = (key: string, code: string, o = {}) => ({ key, code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...o });

test('자모 글쇠는 앱이 맡는다(첫가끝 자모로 와도 같다)', () => {
  assert.equal(hardKeyChar(ev('ㅎ', 'KeyG'), false), 'ㅎ');
  assert.equal(hardKeyChar(ev('ㄲ', 'KeyR', { shiftKey: true }), true), 'ㄲ');
  assert.equal(hardKeyChar(ev('\u1112', 'KeyG'), true), 'ㅎ');
  assert.equal(hardKeyChar(ev('\u1101', 'KeyR', { shiftKey: true }), true), 'ㄲ');
});

test('한글을 치는 동안의 빈칸·부호·숫자도 맡고, 영문·단축키·이동·화면 키보드는 맡지 않는다', () => {
  for (const [key, code] of [[' ', 'Space'], ['.', 'Period'], ['3', 'Digit3'], ['~', 'Backquote']]) {
    assert.equal(hardKeyChar(ev(key, code), true), key);
    assert.equal(hardKeyChar(ev(key, code), false), '');
  }
  for (const e of [ev('a', 'KeyA'), ev('Backspace', 'Backspace'), ev('Enter', 'Enter'), ev('ArrowLeft', 'ArrowLeft'),
    ev('ㅋ', 'KeyZ', { ctrlKey: true }), ev('ㅊ', 'KeyC', { metaKey: true }), ev('ㅣ', ''), ev('ㅣ', 'Unidentified')]) {
    assert.equal(hardKeyChar(e, true), '', `${e.key}/${e.code}`);
  }
});

test('기준 글자가 지워졌을 때 거울을 늦게 한 번 더 깔지 않는다', () => {
  assert.match(read('engine/input-handler-text.ts'), /inserted === null\) \{[^}]*resetIosInputSession\?\.\(false\);/);
});

test('기호 자판에 ₩ 이 있다', () => {
  const rows = read('view/app-keyboard.ts').match(/sym: \[(.*)\]/)![1];
  assert.ok(rows.includes('₩'));
});

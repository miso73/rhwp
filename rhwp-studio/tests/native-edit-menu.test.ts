// [iPad fix35] 앱 오른쪽 단추 메뉴를 여는 동안 iPadOS 편집 메뉴가 겹치지 않게 입력칸 초점을 푼다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suppressNativeEditMenu, installSecondaryClickGuard, takeEarlySuppression } from '../src/ui/native-edit-menu.ts';

function fakeDoc(ios: boolean) {
  const body = { tag: 'body' };
  const calls: string[] = [];
  const doc: any = {
    body,
    activeElement: body as unknown,
    documentElement: { classList: { contains: (n: string) => ios && n === 'rhwp-ios' } },
    getSelection: () => ({ removeAllRanges: () => calls.push('clear-selection') }),
  };
  const editor: any = {
    isContentEditable: true,
    isConnected: true,
    blur: () => { calls.push('blur'); doc.activeElement = body; },
    focus: () => { calls.push('focus'); doc.activeElement = editor; },
  };
  doc.activeElement = editor;
  return { doc, editor, body, calls };
}

test('iPad: 입력칸 초점을 풀고, 메뉴를 닫으면 되돌린다', () => {
  const { doc, editor, calls } = fakeDoc(true);
  const restore = suppressNativeEditMenu(doc);
  assert.ok(restore);
  assert.deepEqual(calls, ['clear-selection', 'blur']);
  restore!();
  assert.equal(doc.activeElement, editor);
  assert.deepEqual(calls, ['clear-selection', 'blur', 'focus']);
});

test('메뉴 항목이 대화상자를 열어 초점을 가져갔으면 되돌리지 않는다', () => {
  const { doc, calls } = fakeDoc(true);
  const restore = suppressNativeEditMenu(doc)!;
  const dialogInput = { tagName: 'INPUT' };
  doc.activeElement = dialogInput;
  restore();
  assert.equal(doc.activeElement, dialogInput);
  assert.ok(!calls.includes('focus'));
});

test('iPad 가 아니거나 입력칸 초점이 없으면 아무것도 하지 않는다', () => {
  const { doc, calls } = fakeDoc(false);
  assert.equal(suppressNativeEditMenu(doc), null);
  assert.deepEqual(calls, []);
  const ios = fakeDoc(true);
  ios.doc.activeElement = ios.body;
  assert.equal(suppressNativeEditMenu(ios.doc), null);
});

// [iPad fix47] 보조 단추를 누르는 순간(앱 메뉴보다 먼저) 초점을 풀고, 앱 메뉴가 그 되돌리기를 넘겨받는다.
test('iPad: 보조 클릭을 누르는 순간 초점을 풀고 앱 메뉴가 되돌리기를 넘겨받는다', () => {
  const { doc, editor, calls } = fakeDoc(true);
  const listeners: Record<string, Array<(e: any) => void>> = {};
  doc.addEventListener = (type: string, fn: (e: any) => void) => { (listeners[type] ||= []).push(fn); };
  installSecondaryClickGuard(doc);
  for (const fn of listeners.mousedown ?? []) fn({ button: 0 });
  assert.deepEqual(calls, [], '주 단추는 건드리지 않는다');
  for (const fn of listeners.pointerdown ?? []) fn({ button: 2 });
  for (const fn of listeners.mousedown ?? []) fn({ button: 2 });
  assert.deepEqual(calls, ['clear-selection', 'blur'], '한 번만 푼다');
  const restore = takeEarlySuppression();
  assert.ok(restore);
  assert.equal(takeEarlySuppression(), null, '한 번만 넘겨준다');
  restore!();
  assert.equal(doc.activeElement, editor);
});

// [수정판 fix51] iPad 화면 키보드의 되돌리기·다시 실행 단추가 문서의 되돌리기로 이어지는지.
// 실제 신호 흐름은 WebKitGTK 2.52 에서 확인했다(2026-12-25): 신호마다 브라우저 기록이 하나씩 옮겨 간다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installIosNativeUndo } from '../src/engine/ios-native-undo.ts';

class FakeNode extends EventTarget {
  isConnected = true; textContent = '문서 글'; contains() { return false; }
}

function setup() {
  const g = globalThis as any;
  const win = new EventTarget();
  const div = new FakeNode();
  const calls: string[] = [];
  let leaked = 0;
  const send = (kind: string, inputType: string) => {
    const e = new Event(kind, { cancelable: true }) as any;
    Object.defineProperty(e, 'inputType', { value: inputType });
    Object.defineProperty(e, 'target', { value: div });
    win.dispatchEvent(e);
    return e as Event;
  };
  let seeds = 0;
  g.Node = FakeNode; g.window = win;
  g.document = {
    activeElement: div, getSelection: () => ({ selectAllChildren() {} }),
    execCommand: () => { seeds++; send('beforeinput', 'insertHTML'); send('input', 'insertHTML'); return true; },
  };
  const dispose = installIosNativeUndo(div as any, {
    undo: () => calls.push('undo'), redo: () => calls.push('redo'), remirror: () => calls.push('깔기'),
  });
  win.addEventListener('input', () => { leaked++; });
  return { win, div, calls, send, dispose, seeds: () => seeds, leaked: () => leaked };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('단추 신호는 입력칸을 바꾸지 않고 문서를 되돌린다', async () => {
  const s = setup();
  assert.equal(s.send('beforeinput', 'historyUndo').defaultPrevented, true);
  await tick();
  s.send('beforeinput', 'historyRedo');
  await tick();
  assert.deepEqual(s.calls.filter((c) => c !== '깔기'), ['undo', 'redo']);
  assert.equal(s.send('beforeinput', 'insertText').defaultPrevented, false, '글자 입력은 그대로');
  s.dispose();
});

test('빈 기록 만들기는 문서 입력으로 새지 않고, 다 쓰면 다시 채운다', async () => {
  const s = setup();
  s.div.dispatchEvent(new Event('focus'));
  assert.equal(s.seeds(), 20);
  assert.equal(s.leaked(), 0);
  for (let i = 0; i < 18; i++) { s.send('beforeinput', 'historyUndo'); await tick(); }
  assert.equal(s.seeds(), 40);
  assert.equal(s.calls.filter((c) => c === 'undo').length, 18);
  s.dispose();
});

test('⌘Z 와 같은 누름에서 온 신호로 두 번 되돌리지 않는다', async () => {
  const s = setup();
  const k = new Event('keydown') as any;
  k.metaKey = true; k.code = 'KeyZ';
  s.win.dispatchEvent(k);
  assert.equal(s.send('beforeinput', 'historyUndo').defaultPrevented, true);
  await tick();
  assert.deepEqual(s.calls, []);
  s.dispose();
});

// [iPad fix36] 파일 고르기 입력칸은 고르는 동안 문서에 붙어 있어야 한다(iPadOS 에서 change 유실 방지).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFile } from '../src/command/pick-file.ts';

function fakeDom() {
  const attached: any[] = [];
  const input: any = {
    style: {}, files: null as any, listeners: {} as Record<string, Array<() => void>>,
    setAttribute() {}, tabIndex: 0, clicked: false,
    addEventListener(name: string, fn: () => void) { (this.listeners[name] ??= []).push(fn); },
    click() { this.clicked = true; assert.ok(attached.includes(this), '클릭할 때 문서에 붙어 있어야 한다'); },
    remove() { const i = attached.indexOf(this); if (i >= 0) attached.splice(i, 1); },
    fire(name: string) { for (const fn of this.listeners[name] ?? []) fn(); },
  };
  (globalThis as any).document = {
    createElement: () => input,
    body: { appendChild: (el: any) => attached.push(el) },
  };
  return { input, attached };
}

test('고르는 동안 붙여 두고, 고르면 한 번만 넘긴 뒤 떼어 낸다', async () => {
  const { input, attached } = fakeDom();
  const got: any[] = [];
  pickFile('image/png', (f) => { got.push(f); });
  assert.ok(input.clicked);
  assert.equal(attached.length, 1);
  input.files = [{ name: 'IMG_0282.PNG' }];
  input.fire('input');
  input.fire('change');
  assert.deepEqual(got.map((f) => f.name), ['IMG_0282.PNG']);
  assert.equal(attached.length, 0);
});

test('취소하면 떼어 내고 아무것도 넘기지 않는다', () => {
  const { input, attached } = fakeDom();
  let called = false;
  pickFile('image/png', () => { called = true; });
  input.fire('cancel');
  assert.equal(attached.length, 0);
  assert.equal(called, false);
});

// [수정판 fix59] 폭 맞춤으로 쓰다가 화면을 돌리면 새 폭에 다시 맞춘다.
// 실기기 녹화(2026-12-27, fix58): 가로 143% → 세로 98% → 가로에서도 98%로 남음.
// 흉내 시험(크롬 + iPad 화면 정보): 수정 전 같은 값으로 재현, 수정 후 가로 143%·세로 98%.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const src = readFileSync(new URL('../src/view/reference-pane.ts', import.meta.url), 'utf8');
const at = src.indexOf('function installWidthRefit');
const code = stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', at) + 3));

function run(o: { mode?: string; context?: boolean; touch?: boolean; widths: number[] }): string[] {
  const calls: string[] = [];
  const rect = { top: 0, bottom: 500, height: 20 };
  const sc = { clientWidth: 1174, getBoundingClientRect: () => rect, querySelector: () => ({ getBoundingClientRect: () => rect }) };
  let observe = () => {};
  class RO { constructor(cb: () => void) { observe = cb; } observe() {} }
  const timers: (() => void)[] = [];
  const host = {
    getBody: () => ({}), getZoom: () => ({ mode: o.mode ?? 'fitWidth' }),
    applyFit: (m: string) => { calls.push(m); }, onRefit: (seen: boolean) => { calls.push(`caret:${seen}`); },
  };
  new Function('document', 'isTouchApp', 'fitContext', 'host', 'ResizeObserver', 'setTimeout', 'clearTimeout', `${code}; installWidthRefit();`)(
    { getElementById: () => sc }, () => o.touch ?? true, () => !!o.context, host, RO,
    (f: () => void) => { timers.length = 0; timers.push(f); return 1; }, () => { timers.length = 0; });
  for (const w of o.widths) { sc.clientWidth = w; observe(); }
  for (const f of timers) f();
  return calls;
}

test('폭이 바뀌면 폭 맞춤을 한 번 다시 하고, 보이던 캐럿을 알린다', () => {
  assert.deepEqual(run({ widths: [900, 814] }), ['fitWidth', 'caret:true']);
});
test('키보드(높이만 바뀜)·직접 정한 배율·쪽 맞춤·본문 맞춤·PC 에서는 하지 않는다', () => {
  assert.deepEqual(run({ widths: [1174, 1173] }), []);
  assert.deepEqual(run({ mode: 'none', widths: [814] }), []);
  assert.deepEqual(run({ mode: 'fitPage', widths: [814] }), []);
  assert.deepEqual(run({ context: true, widths: [814] }), []);
  assert.deepEqual(run({ touch: false, widths: [814] }), []);
});

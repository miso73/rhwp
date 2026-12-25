// [수정판 fix51] 화면 키보드가 뜬 채 iPad 를 돌려도 「끌어서 이동」 막대가 문서를 가리지 않는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plausibleHeight, ROTATE_SETTLE_MS, RotationWatch } from '../src/view/ios-keyboard-fit.ts';

test('키보드가 뜬 채 돌리면 한 번만 내린다', () => {
  const w = new RotationWatch(1194);
  w.observe(1194, 0);
  assert.equal(w.shouldDismiss(true, true, 0), false, '돌리지 않으면 내리지 않는다');
  w.observe(834, 100);
  assert.equal(w.shouldDismiss(true, true, 100), true);
  assert.equal(w.shouldDismiss(true, true, 200), false, '다시 누른 키보드는 그대로 둔다');
  w.observe(1194, 5000);
  assert.equal(w.shouldDismiss(true, true, 5400), true, '되돌릴 때도 같다');
});

test('하드웨어 키보드·대화상자 입력칸·시간이 지난 뒤에는 손대지 않는다', () => {
  const w = new RotationWatch(1194);
  w.observe(834, 0);
  assert.equal(w.shouldDismiss(false, true, 10), false);
  assert.equal(w.shouldDismiss(true, false, 10), false);
  assert.equal(w.shouldDismiss(true, true, ROTATE_SETTLE_MS + 1), false);
});

test('실기기에서 온 틀린 높이는 바로잡고, 맞는 높이는 그대로 둔다', () => {
  assert.equal(plausibleHeight(417, 1194, 1194, false), 657);
  assert.equal(plausibleHeight(198, 834, 834, true), 350);
  assert.equal(plausibleHeight(854, 1194, 1194, false), 854);
  assert.equal(plausibleHeight(405, 834, 834, true), 405);
  assert.equal(plausibleHeight(150, 500, 834, true), 150, '창 모드');
});

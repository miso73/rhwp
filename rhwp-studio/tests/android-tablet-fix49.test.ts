// [갤럭시탭 fix49] 갤럭시탭 처리와 아이패드 처리가 서로 섞이지 않는지, 화면 키보드 신호와 인쇄 배치 계산.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { ANDROID_PAD, classifyAndroidInput, stripAndroidPad } from '../src/engine/android-ime.ts';
import { planPrintSheets, type PrintPage } from '../src/command/print-pages.ts';
import { pickOpenFileHandle } from '../src/command/file-system-access.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function marks(nav: Record<string, unknown>): string[] {
  const set = new Set<string>();
  const documentElement = { classList: { add: (c: string) => set.add(c) }, style: { setProperty() {} } };
  const window = { navigator: nav, matchMedia: () => ({ matches: false }) };
  vm.runInNewContext(read('public/ios-init.js'), {
    navigator: nav, window, document: { documentElement }, location: { search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, URLSearchParams,
  });
  return [...set];
}

test('기기 표식: 아이패드·갤럭시탭·PC 가 서로 겹치지 않는다', () => {
  const ipadDesk = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 };
  const ipad = { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 };
  const tab = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0.0.0 Safari/537.36', platform: 'Linux armv81', maxTouchPoints: 5 };
  const tabDesk = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0 Safari/537.36', platform: 'Linux armv81', maxTouchPoints: 5 };
  assert.deepEqual(marks(ipadDesk), ['rhwp-ios']);
  assert.deepEqual(marks(ipad), ['rhwp-ios']);
  assert.deepEqual(marks(tab), ['rhwp-android']);
  assert.deepEqual(marks(tabDesk), ['rhwp-android']);
  for (const pc of [
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0', platform: 'Win32', maxTouchPoints: 10 },
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0.0.0', platform: 'MacIntel', maxTouchPoints: 0 },
    { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0', platform: 'Linux x86_64', maxTouchPoints: 0 },
    { userAgent: 'Mozilla/5.0 (X11; CrOS aarch64 15000) Chrome/143.0.0.0', platform: 'Linux aarch64', maxTouchPoints: 10 },
  ]) assert.deepEqual(marks(pc), [], String(pc.userAgent));
});

test('아이패드 입력 경로(_isIOS)의 판별 조건은 안드로이드를 보지 않는다', () => {
  const src = read('src/engine/input-handler.ts');
  assert.match(src, /private _isIOS = \/iPad\|iPhone\|iPod\/\.test\(navigator\.userAgent\) \|\|\s*\(navigator\.platform === 'MacIntel' && navigator\.maxTouchPoints > 1\);/);
  assert.match(src, /if \(isAndroidApp\(\)\) this\.setupAndroidInput\(this\.textarea\);/);
  assert.match(src, /if \(!this\.isComposing \|\| !isAndroidApp\(\)\) return;/);
});

test('화면 키보드 신호: 받침 글자가 지워지면 지우기, 줄바꿈만 오면 Enter, 글자는 그대로', () => {
  assert.equal(classifyAndroidInput(ANDROID_PAD.slice(1), 'deleteContentBackward', false), 'backspace');
  assert.equal(classifyAndroidInput('', 'deleteContentBackward', false), 'backspace');
  assert.equal(classifyAndroidInput(`${ANDROID_PAD}\n`, 'insertLineBreak', false), 'enter');
  assert.equal(classifyAndroidInput(`${ANDROID_PAD}가`, 'insertText', false), 'pass');
  assert.equal(classifyAndroidInput(ANDROID_PAD, 'insertText', false), 'pass');
  assert.equal(classifyAndroidInput('', 'insertCompositionText', true), 'pass');
  assert.equal(stripAndroidPad(`${ANDROID_PAD}한글`), '한글');
});

test('인쇄 배치: A4 맞춤과 두 쪽 모으기', () => {
  const page = (w: number, h: number): PrintPage => ({ svg: '', widthMm: w, heightMm: h, pageName: 'p', className: 'p' });
  const land = planPrintSheets([page(257, 182), page(257, 182), page(257, 182)], 'a4-2up');
  assert.deepEqual(land.map((s) => [s.widthMm, s.heightMm, s.items.length]), [[210, 297, 2], [210, 297, 1]]);
  assert.ok(land[0].items[1].top > land[0].items[0].top && land[0].items[0].left >= 0);
  const port = planPrintSheets([page(210, 297), page(210, 297)], 'a4-2up');
  assert.deepEqual([port[0].widthMm, port[0].heightMm, port[0].items.length], [297, 210, 2]);
  const fit = planPrintSheets([page(210, 297)], 'a4-fit')[0].items[0];
  assert.deepEqual([fit.left, fit.top, fit.scale], [0, 0, 1]);
});

test('파일 열기: 갤럭시탭에서만 형식 거르기를 뺀다', async () => {
  const seen: unknown[] = [];
  const win = { showOpenFilePicker: async (o: unknown) => { seen.push(o); return []; } } as never;
  await pickOpenFileHandle(win);
  await pickOpenFileHandle(win, false, true);
  assert.equal((seen[0] as { excludeAcceptAllOption?: boolean }).excludeAcceptAllOption, true);
  assert.deepEqual(seen[1], { multiple: false });
});

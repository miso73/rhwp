// [수정판 fix50] 온라인에서 한 번만 열어도 오프라인 준비가 끝나고, 저장한 엔진·글꼴에 기한이 없는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropLegacyWasmCache, whenOfflineManaged } from '../src/view/offline-ready.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

class FakeContainer extends EventTarget {
  controller: ServiceWorker | null = null;
  take() { this.controller = {} as ServiceWorker; this.dispatchEvent(new Event('controllerchange')); }
}
const container = (c: FakeContainer) => c as unknown as ServiceWorkerContainer;

function storage(initial: Record<string, string[]>) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    api: {
      keys: async () => [...map.keys()],
      open: async (n: string) => ({ keys: async () => (map.get(n) ?? []).map((url) => ({ url })) }),
      delete: async (n: string) => map.delete(n),
    } as unknown as CacheStorage,
  };
}
const PRECACHE = 'workbox-precache-v2-https://miso73.github.io/rhwp/';
const ENGINE = 'https://miso73.github.io/rhwp/assets/rhwp_bg-AbC123_-.wasm';

test('이미 관리받는 화면은 바로, 처음 연 화면은 넘겨받은 뒤에 진행한다', async () => {
  const managed = new FakeContainer();
  managed.take();
  assert.equal(await whenOfflineManaged(container(managed)), true);

  const first = new FakeContainer();
  let done = false;
  const waiting = whenOfflineManaged(container(first)).then((v) => { done = true; return v; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(done, false);
  first.take();
  assert.equal(await waiting, true);
});

test('기다리는 시간을 정하면 끝나지 않아도 멈춰 서지 않는다', async () => {
  assert.equal(await whenOfflineManaged(container(new FakeContainer()), 10), false);
});

test('예전 엔진 저장소는 새 저장소에 엔진이 있을 때만 지운다', async () => {
  const ready = storage({ 'wasm-cache': [ENGINE], [PRECACHE]: [ENGINE], 'cdn-font-cache': [], 'rhwp-user-fonts': [] });
  assert.equal(await dropLegacyWasmCache(ready.api), true);
  assert.deepEqual([...ready.map.keys()], [PRECACHE, 'cdn-font-cache', 'rhwp-user-fonts']);

  const notReady = storage({ 'wasm-cache': [ENGINE], [PRECACHE]: ['https://miso73.github.io/rhwp/index.html'] });
  assert.equal(await dropLegacyWasmCache(notReady.api), false);
  assert.ok(notReady.map.has('wasm-cache'));
});

test('빌드 설정: 엔진은 미리 저장하고, 저장한 파일에 날짜 기한을 두지 않는다', () => {
  const src = read('vite.config.ts');
  assert.match(src, /globPatterns: \[[^\]]*ENGINE_WASM_GLOB\]/);
  assert.match(src, /manifestTransforms: \[requireEngineWasm\]/);
  assert.doesNotMatch(src, /maxAgeSeconds/);
});

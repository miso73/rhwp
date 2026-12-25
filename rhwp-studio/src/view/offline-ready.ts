/**
 * [수정판 fix50] 오프라인 준비 — 온라인에서 한 번만 열어도 다음부터 인터넷 없이 열리게.
 *
 * 앱 파일과 편집 엔진(WASM)은 서비스 워커가 설치되면서 모두 저장한다(vite.config.ts 의 globPatterns).
 * 처음 연 화면은 그 설치가 끝나야 서비스 워커의 관리를 받는다. 그 전에 받은 글꼴은 저장되지 않으므로
 * 글꼴 받기(ios-font-offline.ts)는 whenOfflineManaged() 를 기다렸다가 시작한다.
 */

/** 엔진이 30일 기한으로 저장되던 예전 저장소. 판마다 수십 MB 가 쌓여 있다. */
const LEGACY_WASM_CACHE = 'wasm-cache';

type Container = Pick<ServiceWorkerContainer, 'controller' | 'addEventListener' | 'removeEventListener'>;

/**
 * 이 화면이 서비스 워커의 관리를 받게 되면 true. timeoutMs 안에 안 되면 false(0 이면 끝까지 기다린다).
 */
export function whenOfflineManaged(sw: Container, timeoutMs = 0): Promise<boolean> {
  if (sw.controller) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (managed: boolean) => {
      sw.removeEventListener('controllerchange', onChange);
      if (timer !== undefined) clearTimeout(timer);
      resolve(managed);
    };
    const onChange = () => finish(true);
    sw.addEventListener('controllerchange', onChange);
    if (timeoutMs > 0) timer = setTimeout(() => finish(!!sw.controller), timeoutMs);
  });
}

/**
 * 예전 저장소를 지운다. 새 저장소에 엔진이 들어 있는 것을 확인했을 때만 지우므로,
 * 준비가 덜 된 상태에서 오프라인 사용이 끊기지 않는다.
 */
export async function dropLegacyWasmCache(storage: CacheStorage): Promise<boolean> {
  const names = await storage.keys();
  if (!names.includes(LEGACY_WASM_CACHE)) return false;
  for (const name of names) {
    if (!name.includes('-precache-')) continue;
    const saved = await (await storage.open(name)).keys();
    if (saved.some(({ url }) => /\/assets\/rhwp_bg-[^/]+\.wasm(\?|$)/.test(url))) {
      return storage.delete(LEGACY_WASM_CACHE);
    }
  }
  return false;
}

export function installOfflineReady(): void {
  if (!('serviceWorker' in navigator) || !('caches' in window)) return;
  void whenOfflineManaged(navigator.serviceWorker)
    .then(() => dropLegacyWasmCache(caches))
    .catch(() => undefined);
}

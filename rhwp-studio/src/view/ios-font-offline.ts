/**
 * [#9804 후속] iPad 오프라인 글꼴 — 인터넷이 없을 때도 함초롬바탕 등이 고딕으로 바뀌지 않게.
 *
 * rhwp-studio 는 함초롬바탕·함초롬돋움을 비롯한 여러 한글 글꼴을 눈누(projectnoonnu) 등
 * jsDelivr CDN 에서 받아 쓴다. 서비스 워커가 다른 도메인 파일은 저장하지 않아 오프라인에서는
 * 글꼴을 못 받아 고딕으로 대신 그렸다. vite.config.ts 의 runtimeCaching 이 이제 CDN 글꼴을
 * 저장하고, 이 모듈은 그 저장을 미리 채운다.
 *
 *   1) iOS 에서 온라인이면 시작 뒤 잠시 있다가 기본 글꼴(함초롬바탕·함초롬돋움 계열)을 조용히 받아 둔다.
 *   2) 도구 메뉴에 "오프라인용 글꼴 모두 받기"를 둔다 — 문서에 쓰일 수 있는 CDN 글꼴 전부를 받는다.
 *
 * iPad 사파리는 웹 페이지에 사용자가 설치한 글꼴을 쓰게 하지 않으므로(지문 수집 방지),
 * 아이패드에 글꼴을 따로 설치하는 대신 이렇게 앱 저장소에 받아 둔다.
 */
import { FONT_RULE_WEBFONT_ENTRIES } from '@/core/font-rule-runtime';
import { isTouchApp } from '@/core/app-platform';

/** 시작할 때 조용히 받아 두는 기본 글꼴(문서 기본 서체). */
const CORE_FACES = ['함초롬바탕', '함초롬돋움', 'HCR Batang', 'HCR Dotum', 'HCRDotum', '한컴바탕', '한컴돋움'];
const STARTUP_DELAY_MS = 4000;

function externalFiles(filter?: (name: string) => boolean): string[] {
  const set = new Set<string>();
  for (const e of FONT_RULE_WEBFONT_ENTRIES) {
    if (!/^https?:\/\//i.test(e.file)) continue;
    if (filter && !filter(e.name)) continue;
    set.add(e.file);
  }
  return [...set];
}

/** 파일들을 받아 서비스 워커 저장소에 채운다. 받은 개수와 실패 개수를 돌려준다. */
async function warm(files: string[], onProgress?: (done: number, total: number) => void): Promise<{ ok: number; fail: number }> {
  let ok = 0;
  let fail = 0;
  let done = 0;
  const queue = [...files];
  const worker = async () => {
    for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
      try {
        const r = await fetch(f, { mode: 'cors' });
        if (r.ok) { await r.arrayBuffer(); ok++; } else fail++;
      } catch { fail++; }
      done++;
      onProgress?.(done, files.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { ok, fail };
}

function toast(text: string, keepMs = 0): HTMLElement {
  let el = document.getElementById('rhwp-font-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'rhwp-font-toast';
    el.setAttribute('role', 'status');
    el.style.cssText =
      'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:10001;' +
      'background:rgba(30,30,34,.94);color:#fff;padding:10px 16px;border-radius:10px;' +
      'font:500 14px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.3);' +
      'max-width:90vw;text-align:center;pointer-events:none;';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.style.display = 'block';
  if (keepMs > 0) {
    const target = el;
    setTimeout(() => { if (target.textContent === text) target.style.display = 'none'; }, keepMs);
  }
  return el;
}

let running = false;

async function downloadAll(): Promise<void> {
  if (running) return;
  if (!navigator.onLine) {
    toast('인터넷에 연결되어 있을 때 받을 수 있습니다.', 3500);
    return;
  }
  running = true;
  try {
    const files = externalFiles();
    toast(`오프라인용 글꼴 받는 중… 0/${files.length}`);
    const { ok, fail } = await warm(files, (d, t) => toast(`오프라인용 글꼴 받는 중… ${d}/${t}`));
    toast(fail === 0
      ? `글꼴 ${ok}개를 받았습니다. 이제 인터넷 없이도 이 글꼴들이 보입니다.`
      : `글꼴 ${ok}개를 받았습니다(${fail}개 실패). 다시 누르면 실패한 것만 다시 받습니다.`, 6000);
  } finally {
    running = false;
  }
}

function addMenuItem(): void {
  const dropdown = document.querySelector('.menu-item[data-menu="tool"] .menu-dropdown');
  if (!dropdown || dropdown.querySelector('#rhwp-font-offline-item')) return;
  const item = document.createElement('div');
  item.className = 'md-item';
  item.id = 'rhwp-font-offline-item';
  item.innerHTML = '<span class="md-icon"></span><span class="md-label">오프라인용 글꼴 모두 받기</span>';
  item.addEventListener('click', () => {
    // 메뉴를 닫는다(메뉴 막대는 Escape 로 닫힌다).
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    void downloadAll();
  });
  dropdown.appendChild(item);
}

export function installIosFontOffline(): void {
  if (!isTouchApp()) return; // iPad 와 갤럭시탭
  addMenuItem();
  if (!('serviceWorker' in navigator)) return;
  setTimeout(() => {
    if (!navigator.onLine) return;
    const core = new Set(CORE_FACES);
    void warm(externalFiles((n) => core.has(n)));
  }, STARTUP_DELAY_MS);
}

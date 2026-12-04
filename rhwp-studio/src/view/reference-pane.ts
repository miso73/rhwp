/**
 * [#9804 후속] 두 문서 나란히 — 편집 문서 옆에 다른 문서를 하나 더 열어 두고 참고하며 작업한다.
 *
 *  - 파일 > 참고 문서 열기(나란히 보기)…: 오른쪽에 두 번째 문서를 연다.
 *  - 쪽 보기 / 글 보기: 쪽 모양 그대로 보거나, 글만 모아 길게 눌러 복사할 수 있게 본다.
 *  - ⇄ 바꾸기: 참고 문서를 편집하고, 지금 편집하던 문서는 참고 창으로 옮긴다(고친 내용 유지).
 *  - ✕ 닫기: 참고 창만 닫는다. 참고 창의 문서에 저장 안 한 수정이 있으면 먼저 묻는다.
 *  - 가운데 손잡이를 끌어 폭을 바꾼다.
 */
import { WasmBridge } from '@/core/wasm-bridge';

export interface RefDoc {
  bytes: Uint8Array;
  fileName: string;
  /** 편집하다 옮겨 온 문서라 저장하지 않은 수정이 있음 */
  edited: boolean;
}

export interface ReferenceHost {
  /** 지금 편집 중인 문서(바꾸기용). 문서가 없으면 null. */
  takeMainDocument(): RefDoc | null;
  /** 문서를 편집 창에 연다(저장 안 함 확인 없이). edited 면 수정됨으로 표시한다. */
  openInEditor(doc: RefDoc): Promise<boolean>;
  toast(text: string, ms?: number): void;
  /** 편집 화면 배율(본문 맞춤용). */
  getZoom(): { zoom: number; mode: 'none' | 'fitWidth' | 'fitPage' } | null;
  setZoom(zoom: number, mode?: 'none' | 'fitWidth' | 'fitPage'): void;
  /** 편집 문서 첫 쪽의 본문 상자(px, 100% 기준). */
  getBody(): { pageWidth: number; left: number; right: number } | null;
}

const WIDTH_KEY = 'rhwp-ref-pane-width';
const BODYFIT_KEY = 'rhwp-ref-body-fit';
const MIN_W = 240;

let host: ReferenceHost | null = null;
let bridge: WasmBridge | null = null;
let current: RefDoc | null = null;
let mode: 'page' | 'text' = 'page';
let zoom = 1;
let pane: HTMLElement | null = null;
let body: HTMLElement | null = null;
let titleEl: HTMLElement | null = null;
let observer: IntersectionObserver | null = null;
let renderToken = 0;
/** 참고 창이 열려 있는 동안 왼쪽 편집 화면을 본문 폭에 맞출지 */
let bodyFit = localStorage.getItem(BODYFIT_KEY) !== 'off';
/** 참고 창을 열기 전 편집 화면 배율(닫을 때 되돌린다) */
let savedZoom: { zoom: number; mode: 'none' | 'fitWidth' | 'fitPage' } | null = null;
let bodyFitBtn: HTMLButtonElement | null = null;
let alignTimer: ReturnType<typeof setTimeout> | null = null;

function css(): void {
  if (document.getElementById('rhwp-ref-style')) return;
  const style = document.createElement('style');
  style.id = 'rhwp-ref-style';
  style.textContent = `
html.rhwp-ref-open #studio-root { width: calc(100% - var(--rhwp-ref-w, 420px)) !important; }
html.rhwp-ref-open #rhwp-cursor-pad { right: var(--rhwp-ref-w, 420px) !important; }
#rhwp-ref-pane { position: fixed; right: 0; top: 0; width: var(--rhwp-ref-w, 420px);
  height: var(--rhwp-vvh, 100dvh); background: #e9ebef; border-left: 1px solid #c5c9d2;
  display: flex; flex-direction: column; z-index: 50; box-sizing: border-box; font: 14px system-ui, -apple-system, sans-serif; }
html.rhwp-ios.rhwp-standalone #rhwp-ref-pane { top: calc(env(safe-area-inset-top, 0px) + var(--rhwp-ios-top-gap, 30px));
  height: calc(var(--rhwp-vvh, 100dvh) - env(safe-area-inset-top, 0px) - var(--rhwp-ios-top-gap, 30px)); }
#rhwp-ref-pane .rp-head { display: flex; align-items: center; gap: 4px; padding: 5px 6px; background: #f7f8fa; border-bottom: 1px solid #d5d8de; flex-wrap: wrap; }
#rhwp-ref-pane .rp-title { flex: 1 1 120px; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 4px; }
#rhwp-ref-pane button { min-width: 36px; min-height: 34px; padding: 0 8px; border: 1px solid #c3c7cf; border-radius: 6px; background: #fff; font: 13px system-ui, sans-serif; cursor: pointer; color: #222; }
#rhwp-ref-pane button.on { background: #1463ff; color: #fff; border-color: #1463ff; }
#rhwp-ref-pane .rp-body { flex: 1; overflow: auto; -webkit-overflow-scrolling: touch; padding: 8px; }
#rhwp-ref-pane .rp-page { display: block; margin: 0 auto 8px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
#rhwp-ref-pane .rp-text { background: #fff; padding: 14px 16px; line-height: 1.75; font-size: calc(15px * var(--rhwp-ref-zoom, 1));
  -webkit-user-select: text; user-select: text; white-space: pre-wrap; word-break: keep-all; color: #111; }
#rhwp-ref-pane .rp-text p { margin: 0 0 .5em; min-height: 1em; }
#rhwp-ref-pane .rp-grip { position: absolute; left: -16px; top: 0; bottom: 0; width: 32px; cursor: col-resize; touch-action: none; z-index: 2; }
#rhwp-ref-pane .rp-grip::before { content: ''; position: absolute; left: 15px; top: 0; bottom: 0; width: 2px; background: #b7bcc6; }
#rhwp-ref-pane .rp-grip::after { content: '⋮'; position: absolute; left: 4px; top: 50%; width: 24px; height: 64px; margin-top: -32px;
  border-radius: 12px; background: #fff; border: 1px solid #9aa0ab; box-shadow: 0 1px 4px rgba(0,0,0,.2);
  color: #555; font: 700 18px/64px system-ui, sans-serif; text-align: center; }
#rhwp-ref-pane .rp-grip.dragging::after { background: #1463ff; color: #fff; border-color: #1463ff; }
/* 본문 맞춤: 쪽 여백을 화면 밖으로 두고 본문만 꽉 차게 — 옆으로 밀리지 않게 가로 스크롤은 막는다 */
html.rhwp-ref-open.rhwp-body-fit #scroll-container { overflow-x: hidden !important; }
#rhwp-ref-pane .rp-empty { color: #666; padding: 20px; line-height: 1.6; }
`;
  document.head.appendChild(style);
}

function setWidth(px: number): void {
  const max = Math.max(MIN_W, window.innerWidth - 300);
  const w = Math.round(Math.min(max, Math.max(MIN_W, px)));
  document.documentElement.style.setProperty('--rhwp-ref-w', `${w}px`);
  try { localStorage.setItem(WIDTH_KEY, String(w)); } catch { /* 무시 */ }
}

function savedWidth(): number {
  const v = Number(localStorage.getItem(WIDTH_KEY));
  return v > 0 ? v : Math.round(window.innerWidth * 0.42);
}

function relayoutEditor(): void {
  // 편집 화면이 줄어든 폭에 맞춰 다시 배치되게 한다.
  window.dispatchEvent(new Event('resize'));
}

function btn(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  // 편집 입력칸의 포커스·키보드를 빼앗지 않게 mousedown 기본 동작을 막는다.
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', onClick);
  return b;
}

function buildPane(): void {
  if (pane) return;
  css();
  pane = document.createElement('aside');
  pane.id = 'rhwp-ref-pane';
  pane.setAttribute('aria-label', '참고 문서');
  const head = document.createElement('div');
  head.className = 'rp-head';
  titleEl = document.createElement('div');
  titleEl.className = 'rp-title';
  const pageBtn = btn('쪽', '쪽 모양으로 보기', () => { mode = 'page'; sync(); render(); });
  const textBtn = btn('글', '글만 보기(길게 눌러 복사)', () => { mode = 'text'; sync(); render(); });
  const minus = btn('−', '작게', () => { zoom = Math.max(0.5, Math.round((zoom - 0.15) * 100) / 100); render(); });
  const plus = btn('+', '크게', () => { zoom = Math.min(3, Math.round((zoom + 0.15) * 100) / 100); render(); });
  const swap = btn('⇄', '편집 문서와 바꾸기', () => { void swapWithEditor(); });
  bodyFitBtn = btn('본문', '왼쪽 편집 화면을 본문 폭에 맞추기', () => {
    bodyFit = !bodyFit;
    try { localStorage.setItem(BODYFIT_KEY, bodyFit ? 'on' : 'off'); } catch { /* 무시 */ }
    syncBodyFitBtn();
    if (bodyFit) applyBodyFit(); else restoreZoom();
  });
  const open = btn('열기', '다른 참고 문서 열기', () => pickReferenceFile());
  const close = btn('✕', '참고 창 닫기', () => { void closeReference(); });
  const sync = () => {
    pageBtn.classList.toggle('on', mode === 'page');
    textBtn.classList.toggle('on', mode === 'text');
  };
  sync();
  head.append(titleEl, bodyFitBtn, pageBtn, textBtn, minus, plus, swap, open, close);
  syncBodyFitBtn();
  body = document.createElement('div');
  body.className = 'rp-body';
  const grip = document.createElement('div');
  grip.className = 'rp-grip';
  grip.title = '끌어서 폭 바꾸기';
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    const move = (ev: PointerEvent) => setWidth(window.innerWidth - ev.clientX);
    const up = () => {
      grip.classList.remove('dragging');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      relayoutEditor();
      render();
      scheduleBodyFit(120);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  pane.append(grip, head, body);
  document.body.appendChild(pane);
}

function showPane(): void {
  buildPane();
  setWidth(savedWidth());
  document.documentElement.classList.add('rhwp-ref-open');
  pane!.style.display = 'flex';
  if (!savedZoom) savedZoom = host?.getZoom() ?? null;
  relayoutEditor();
  scheduleBodyFit(150);
}

function hidePane(): void {
  document.documentElement.classList.remove('rhwp-ref-open');
  if (pane) pane.style.display = 'none';
  observer?.disconnect();
  restoreZoom();
  savedZoom = null;
  relayoutEditor();
}

function syncBodyFitBtn(): void {
  bodyFitBtn?.classList.toggle('on', bodyFit);
}

function scheduleBodyFit(ms: number): void {
  if (alignTimer) clearTimeout(alignTimer);
  alignTimer = setTimeout(() => { alignTimer = null; applyBodyFit(); }, ms);
}

/** 왼쪽 편집 화면 배율을 본문 폭에 맞추고, 왼쪽 여백만큼 옆으로 옮겨 본문이 꽉 차게 한다. */
function applyBodyFit(): void {
  if (!bodyFit || !current || !host) return;
  const sc = document.getElementById('scroll-container');
  const body = host.getBody();
  if (!sc || !body || body.right - body.left <= 0) return;
  const bodyW = body.right - body.left;
  const pad = 10;
  const zoom = Math.max(0.3, Math.min(4, (sc.clientWidth - pad * 2) / bodyW));
  document.documentElement.classList.add('rhwp-body-fit');
  const cur = host.getZoom();
  if (!cur || Math.abs(cur.zoom - zoom) > 0.005) host.setZoom(zoom, 'none');
  // 새 배율로 쪽이 다시 그려진 뒤 한 번만 가로 위치를 맞춘다(계속 붙잡지 않는다).
  const expectW = body.pageWidth * zoom;
  let tries = 0;
  const align = () => {
    const canvas = sc.querySelector('canvas') as HTMLCanvasElement | null;
    const w = canvas?.getBoundingClientRect().width ?? 0;
    if ((!canvas || Math.abs(w - expectW) > 3) && tries++ < 20) { setTimeout(align, 60); return; }
    if (!canvas) return;
    const pageLeft = canvas.getBoundingClientRect().left - sc.getBoundingClientRect().left + sc.scrollLeft;
    sc.scrollLeft = Math.max(0, Math.round(pageLeft + body.left * zoom - pad));
  };
  requestAnimationFrame(() => requestAnimationFrame(align));
}

function restoreZoom(): void {
  document.documentElement.classList.remove('rhwp-body-fit');
  if (savedZoom && host) host.setZoom(savedZoom.zoom, savedZoom.mode);
}

function updateTitle(): void {
  if (titleEl && current) {
    titleEl.textContent = `${current.fileName}${current.edited ? ' (수정됨)' : ''}`;
    titleEl.title = titleEl.textContent;
  }
}

function render(): void {
  if (!body || !bridge || !current) return;
  const token = ++renderToken;
  observer?.disconnect();
  body.replaceChildren();
  document.documentElement.style.setProperty('--rhwp-ref-zoom', String(zoom));
  if (mode === 'text') {
    const box = document.createElement('div');
    box.className = 'rp-text';
    try {
      const sections = bridge.getSectionCount();
      for (let s = 0; s < sections; s++) {
        const n = bridge.getParagraphCount(s);
        for (let p = 0; p < n; p++) {
          const len = bridge.getParagraphLength(s, p);
          const para = document.createElement('p');
          para.textContent = len > 0 ? bridge.getTextRange(s, p, 0, len) : '';
          box.appendChild(para);
        }
      }
    } catch (e) {
      box.textContent = `글을 읽지 못했습니다: ${e instanceof Error ? e.message : String(e)}`;
    }
    body.appendChild(box);
    return;
  }
  const pages = bridge.pageCount;
  const avail = Math.max(120, body.clientWidth - 16);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || token !== renderToken) continue;
      const canvas = entry.target as HTMLCanvasElement;
      if (canvas.dataset.drawn) continue;
      canvas.dataset.drawn = '1';
      const page = Number(canvas.dataset.page);
      const scale = Number(canvas.dataset.scale);
      try {
        bridge!.renderPageToCanvasFiltered(page, canvas, scale * dpr, 'all');
        canvas.style.width = `${canvas.dataset.cssw}px`;
        canvas.style.height = `${canvas.dataset.cssh}px`;
      } catch (e) {
        console.warn('[reference] 쪽 그리기 실패', page, e);
      }
    }
  }, { root: body, rootMargin: '600px 0px' });
  for (let i = 0; i < pages; i++) {
    let info: { width: number; height: number };
    try { info = bridge.getPageInfo(i); } catch { continue; }
    const scale = (avail / info.width) * zoom;
    const canvas = document.createElement('canvas');
    canvas.className = 'rp-page';
    const cw = Math.ceil(info.width * scale);
    const ch = Math.ceil(info.height * scale);
    canvas.width = Math.ceil(cw * dpr);
    canvas.height = Math.ceil(ch * dpr);
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    canvas.dataset.page = String(i);
    canvas.dataset.scale = String(scale);
    canvas.dataset.cssw = String(cw);
    canvas.dataset.cssh = String(ch);
    canvas.setAttribute('aria-label', `${i + 1}쪽`);
    body.appendChild(canvas);
    observer.observe(canvas);
  }
}

async function load(doc: RefDoc): Promise<void> {
  if (!bridge) {
    bridge = new WasmBridge();
    await bridge.initialize();
  }
  bridge.loadDocument(doc.bytes, doc.fileName);
  try { bridge.refreshLayout(); } catch { /* 무시 */ }
  current = doc;
  showPane();
  updateTitle();
  if (body) body.scrollTop = 0;
  render();
}

export async function openReference(doc: RefDoc): Promise<void> {
  try {
    await load(doc);
  } catch (e) {
    host?.toast(`참고 문서를 열지 못했습니다: ${e instanceof Error ? e.message : String(e)}`, 6000);
  }
}

export function pickReferenceFile(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.hwp,.hwpx,.hwt,.hwtx';
  input.style.display = 'none';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    if (current?.edited && !confirm(`참고 창의 '${current.fileName}'에 저장하지 않은 수정이 있습니다.\n저장하지 않고 다른 문서로 바꿀까요?`)) return;
    await openReference({ bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name, edited: false });
  });
  document.body.appendChild(input);
  input.click();
}

function downloadDoc(doc: RefDoc): void {
  const blob = new Blob([doc.bytes as BlobPart], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = doc.fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

export async function closeReference(): Promise<void> {
  if (!current) { hidePane(); return; }
  if (current.edited) {
    const save = confirm(`'${current.fileName}'에 저장하지 않은 수정이 있습니다.\n\n[확인] 파일로 저장하고 닫기\n[취소] 닫지 않기`);
    if (!save) return;
    downloadDoc(current);
  }
  current = null;
  hidePane();
}

async function swapWithEditor(): Promise<void> {
  if (!host || !current) return;
  const main = host.takeMainDocument();
  const next = current;
  const ok = await host.openInEditor(next);
  if (!ok) return;
  if (main) {
    await load(main);
    scheduleBodyFit(400);
    host.toast(`'${next.fileName}'을(를) 편집합니다. '${main.fileName}'은(는) 참고 창으로 옮겼습니다.`, 4000);
  } else {
    current = null;
    hidePane();
  }
}

/** 편집 창에 다른 문서가 열린 뒤 본문 맞춤을 다시 한다. */
export function refitEditorBody(): void {
  if (current) scheduleBodyFit(300);
}

export function isReferenceOpen(): boolean {
  return !!current;
}

export function installReferencePane(h: ReferenceHost): void {
  host = h;
  const dropdown = document.querySelector('.menu-item[data-menu="file"] .menu-dropdown');
  if (dropdown && !dropdown.querySelector('#rhwp-ref-open-item')) {
    const item = document.createElement('div');
    item.className = 'md-item';
    item.id = 'rhwp-ref-open-item';
    item.innerHTML = '<span class="md-icon"></span><span class="md-label">참고 문서 열기(나란히 보기)…</span>';
    item.addEventListener('click', () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      pickReferenceFile();
    });
    const openItem = dropdown.querySelector('[data-cmd="file:open"]');
    dropdown.insertBefore(item, openItem?.nextSibling ?? null);
  }
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (!current) return;
    if (window.innerWidth !== lastW) { lastW = window.innerWidth; scheduleBodyFit(300); }
    if (mode !== 'page') return;
    clearTimeout((installReferencePane as any)._t);
    (installReferencePane as any)._t = setTimeout(render, 250);
  });
}

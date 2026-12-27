/**
 * [#9804 후속] 두 문서 나란히 — 편집 문서 옆에 다른 문서를 하나 더 열어 두고 참고하며 작업한다.
 *
 *  - 파일 > 참고 문서 열기(나란히 보기)…: 오른쪽에 두 번째 문서를 연다.
 *  - 쪽 보기 / 글 보기: 쪽 모양 그대로 보거나, 글만 모아 길게 눌러 복사할 수 있게 본다.
 *  - ⇄ 바꾸기: 참고 문서를 편집하고, 지금 편집하던 문서는 참고 창으로 옮긴다(고친 내용 유지).
 *  - ✕ 닫기: 참고 창만 닫는다. 참고 창의 문서에 저장 안 한 수정이 있으면 먼저 묻는다.
 *  - 가운데 손잡이를 끌어 폭을 바꾼다.
 */
import { isPageOutlineVisible, onPageOutlineChange, setFitWidthOverride } from './page-outline';
import type { SidePanelView } from './side-panel-host';
import { WasmBridge } from '@/core/wasm-bridge';
import { rememberAppCopy } from '@/engine/ios-clipboard-keys';
import { filePickerAccept, normalizePickedDocument } from '@/command/ios-file-pick';
import { isAndroidApp, isTouchApp } from '@/core/app-platform';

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
  /** 지금 화면 가운데 쪽의 본문 왼쪽 끝이 놓인 가로 스크롤 좌표(현재 배율). */
  getBodyScrollLeft(): number | null;
  /** 편집 화면 배율이 바뀔 때마다 부른다(핀치·배율 막대·맞춤 단추 포함). */
  onZoomChanged?(cb: () => void): void;
  /** 편집 화면의 가로 스크롤을 잠근다(null 이면 풂). */
  setHorizontalLock?(fn: (() => number | null) | null): void;
  /** 편집 문서의 캐럿 자리에 글을 넣는다(붙이기와 같은 경로·되돌리기 가능). */
  insertText(text: string): void;
  /** 쪽 맞춤·폭 맞춤을 지금 창 크기로 다시 계산해 적용한다(좁은 창에서 넓어졌을 때). */
  applyFit?(mode: 'fitWidth' | 'fitPage'): void;
  /** 화면을 돌려 폭 맞춤을 다시 한 뒤 — 캐럿이 키보드 뒤로 가지 않게 한다. */
  onRefit?(caretWasVisible: boolean): void;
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
/** 본문 맞춤으로 정한 배율. 가로 위치는 레이아웃에서 매번 새로 계산해 지킨다. */
let fitZoom = 0;
/** 본문 맞춤이 지금 화면에 적용돼 있는지(배율을 정하고 가로 위치를 맞춘 뒤 참) */
let fitActive = false;
let fitWidth = 0;
let guardInstalled = false;
/** 본문 맞춤과 쪽 여백 사이 여유(px) — 캐럿을 화면 안에 두는 여유(20px)보다 넓게 */
const FIT_PAD = 26;
/** 오른쪽 창의 AI 도우미(플러그인 패널)가 열려 있는지와 지금 보이는 쪽 */
let aiOpen = false;
let view: 'ref' | 'ai' = 'ref';
let aiBody: HTMLElement | null = null;
let tabsEl: HTMLElement | null = null;
let refTab: HTMLButtonElement | null = null;
let aiTab: HTMLButtonElement | null = null;
let toolsEl: HTMLElement | null = null;
let bodyWrapEl: HTMLElement | null = null;
let aiCloseCb: () => void = () => {};
/** AI 도우미를 여는 길(플러그인이 올라온 뒤 main 이 넣는다). 없으면 AI 탭을 숨긴다. */
let aiOpener: (() => void) | null = null;
export function setAiOpener(fn: () => void): void { aiOpener = fn; if (pane) syncView(); }
/** 참고 문서나 AI 도우미 중 하나라도 오른쪽 창에 떠 있는가 — 본문 맞춤은 이때만 */
function paneActive(): boolean { return !!current || aiOpen; }

const ANDROID_NARROW_PX = 760;
/**
 * [iPad fix27] 창이 화면보다 좁은가 — iPad 화면 나누기·창 모드로 다른 앱과 나란히 놓으면
 * 편집 화면 오른쪽이 잘린다. 이때는 참고 창이 없어도 본문 맞춤을 한다.
 */
function narrowWindow(): boolean {
  if (!isTouchApp()) return false; // iPad 와 갤럭시탭
  // 안드로이드는 화면 나누기 때 screen 크기까지 창 크기로 알려 주기도 한다 — A4 한 쪽(794px)이
  // 들어가지 않는 폭이면 좁은 창으로 본다.
  if (isAndroidApp() && window.innerWidth < ANDROID_NARROW_PX) return true;
  const a = screen.width;
  const b = screen.height;
  if (!a || !b) return false;
  const type = (screen as unknown as { orientation?: { type?: string } }).orientation?.type;
  const land = type ? type.startsWith('landscape') : window.innerWidth > window.innerHeight;
  const full = land ? Math.max(a, b) : Math.min(a, b);
  return window.innerWidth < full - 40;
}
/** 좁은 창의 본문 맞춤을 쓸지 — 사용자가 직접 배율을 바꾸면 끄고, 창 폭이 다시 바뀌면 켠다. */
let winFit = true;
let wasNarrow = false;
let lastWinW = 0;
/** [iPad fix30] 쪽 윤곽을 끈 상태인가(보기 > 쪽 윤곽) */
function draftMode(): boolean { return !isPageOutlineVisible(); }
const DRAFT_FIT_KEY = 'rhwp-draft-fit';
/** 쪽 윤곽을 끈 상태에서 「폭 맞춤」 = 본문 폭 맞춤을 쓰는가(기기에 기억) */
let draftFit = (() => { try { return localStorage.getItem(DRAFT_FIT_KEY) === '1'; } catch { return false; } })();
function setDraftFit(on: boolean): void {
  draftFit = on;
  try { if (on) localStorage.setItem(DRAFT_FIT_KEY, '1'); else localStorage.removeItem(DRAFT_FIT_KEY); } catch { /* 무시 */ }
}
/** 본문 맞춤을 할 자리인가(오른쪽 창이 떠 있거나 창이 좁거나 쪽 윤곽을 껐음) */
function fitContext(): boolean { return paneActive() || narrowWindow() || draftMode(); }
/** 지금 본문 맞춤을 해야 하는가 */
function fitWanted(): boolean {
  // 좁은 창 맞춤은 syncWindowFit 이 좁아진 것을 받아 원래 배율을 적어 둔 뒤부터만 한다.
  if (paneActive()) return bodyFit;
  return (wasNarrow && narrowWindow() && winFit) || (draftMode() && draftFit);
}

/** 창 폭이 바뀔 때 — 좁아지면 본문 맞춤, 다시 넓어지면 원래 배율로 되돌린다. */
function syncWindowFit(): void {
  const narrow = narrowWindow();
  const w = window.innerWidth;
  if (paneActive()) { wasNarrow = narrow; lastWinW = w; return; }
  if (narrow && !wasNarrow) {
    wasNarrow = true;
    winFit = true;
    if (!savedZoom) savedZoom = host?.getZoom() ?? null;
    scheduleBodyFit(150);
  } else if (!narrow && wasNarrow && draftMode() && draftFit) {
    // 쪽 윤곽을 끄고 본문 폭에 맞춰 쓰는 중 — 넓어져도 원래 배율로 돌리지 않고 다시 맞춘다.
    wasNarrow = false;
    savedZoom = null;
    winFit = true;
    scheduleBodyFit(150);
  } else if (!narrow && wasNarrow) {
    wasNarrow = false;
    if (alignTimer) { clearTimeout(alignTimer); alignTimer = null; }
    const back = winFit ? savedZoom : null;
    winFit = true;
    savedZoom = null;
    fitActive = false;
    host?.setHorizontalLock?.(null);
    document.documentElement.classList.remove('rhwp-body-fit');
    if (back && host) {
      if (back.mode !== 'none' && host.applyFit) {
        const mode = back.mode;
        setTimeout(() => host?.applyFit?.(mode), 60);
      } else host.setZoom(back.zoom, back.mode);
    }
  } else if (narrow && Math.abs(w - lastWinW) > 2) {
    winFit = true;
    scheduleBodyFit(150);
  }
  lastWinW = w;
}
/**
 * [수정판 fix59] 「폭 맞춤」으로 쓰는 중에 편집 화면 폭이 바뀌면(돌리기·창 크기 바꾸기) 새 폭에 다시 맞춘다.
 *
 * 폭 맞춤은 누른 때의 배율만 남아, 세로(98%)에서 가로로 돌리면 98% 그대로여서 쪽 맞춤처럼 작게 보였다
 * (실기기 2026-12-27 녹화). 세로로 돌릴 때는 위 좁은 창 처리가 돌리는 도중의 폭을 좁은 창으로 잘못 보고
 * 원래 맞춤으로 되돌리면서 우연히 맞았다. 키보드는 높이만 바꾸므로 여기에 걸리지 않는다.
 * 직접 정한 배율과 쪽 맞춤, 본문 맞춤(참고 창·좁은 창·쪽 윤곽 끔)은 건드리지 않는다.
 */
function installWidthRefit(): void {
  const sc = document.getElementById('scroll-container');
  if (!sc || !isTouchApp()) return; // iPad 와 갤럭시탭
  let width = sc.clientWidth;
  let timer: ReturnType<typeof setTimeout> | null = null;
  new ResizeObserver(() => {
    if (sc.clientWidth === 0 || Math.abs(sc.clientWidth - width) <= 2) return;
    width = sc.clientWidth;
    if (timer) clearTimeout(timer);
    // 좁은 창 처리(180ms 뒤 판단, 60ms 뒤 되돌리기)가 끝난 다음에 본다.
    timer = setTimeout(() => {
      timer = null;
      if (fitContext() || !host?.getBody() || host.getZoom()?.mode !== 'fitWidth') return;
      const view = sc.getBoundingClientRect();
      const caret = sc.querySelector('.caret')?.getBoundingClientRect();
      const seen = !!caret && caret.height > 0 && caret.bottom > view.top && caret.top < view.bottom;
      host.applyFit?.('fitWidth');
      host.onRefit?.(seen);
    }, 280);
  }).observe(sc);
}

/** 쪽 윤곽을 켜고 끌 때 — 끄면 폭 맞춤을 본문 폭 맞춤으로, 켜면 쪽 폭 맞춤으로 돌린다. */
function onOutlineChanged(visible: boolean): void {
  if (!host) return;
  if (!visible) {
    const z = host.getZoom();
    if (z?.mode === 'fitWidth' || fitActive || draftFit) setDraftFit(true);
    if (fitWanted()) {
      fitActive = false;
      scheduleBodyFit(120);
    }
    return;
  }
  if (paneActive() || (wasNarrow && narrowWindow() && winFit)) return; // 다른 까닭의 본문 맞춤은 그대로
  if (alignTimer) { clearTimeout(alignTimer); alignTimer = null; }
  const wasFitting = fitActive || document.documentElement.classList.contains('rhwp-body-fit');
  fitActive = false;
  host.setHorizontalLock?.(null);
  document.documentElement.classList.remove('rhwp-body-fit');
  if (wasFitting && draftFit && host.applyFit) {
    const h = host;
    setTimeout(() => h.applyFit?.('fitWidth'), 60);
  }
}

/** 참고 창에서 마지막으로 고른 글 / 복사한 글 */
let paneSelection = '';
let lastCopied = '';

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
#rhwp-ref-pane .rp-head { display: flex; flex-direction: column; gap: 4px; padding: 5px 6px; background: #f7f8fa; border-bottom: 1px solid #d5d8de; }
#rhwp-ref-pane .rp-titlerow { display: flex; align-items: center; gap: 6px; }
#rhwp-ref-pane .rp-title { flex: 1 1 auto; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 2px 4px 0; }
/* 단추는 늘 같은 순서로 한 줄에 — 창이 좁으면 옆으로 밀어서 본다(줄이 바뀌며 자리가 뒤섞이지 않게) */
#rhwp-ref-pane .rp-tools { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
#rhwp-ref-pane .rp-tools::-webkit-scrollbar { display: none; }
#rhwp-ref-pane .rp-tools button { flex: 0 0 auto; }
#rhwp-ref-pane .rp-sep { flex: 0 0 1px; align-self: stretch; margin: 4px 2px; background: #cfd3da; }
#rhwp-ref-pane button { min-width: 36px; min-height: 34px; padding: 0 8px; border: 1px solid #c3c7cf; border-radius: 6px; background: #fff; font: 13px system-ui, sans-serif; cursor: pointer; color: #222; }
/* 눌린 단추는 리본의 눌린 단추와 같은 회색 — 파란색은 문서 작업에 거슬려서 쓰지 않는다 */
#rhwp-ref-pane button.on { background: var(--ui-active, #c8c8c8); color: var(--color-text, #222); border-color: var(--ui-border-strong, #8a8f98); font-weight: 600; }
#rhwp-ref-pane .rp-bodywrap { flex: 1; min-height: 0; position: relative; display: flex; }
#rhwp-ref-pane .rp-body { flex: 1; min-width: 0; overflow: auto; -webkit-overflow-scrolling: touch; padding: 8px; }
#rhwp-ref-pane .rp-page { display: block; margin: 0 auto 8px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
#rhwp-ref-pane .rp-text { background: #fff; padding: 14px 16px; line-height: 1.75; font-size: calc(15px * var(--rhwp-ref-zoom, 1));
  -webkit-user-select: text; user-select: text; white-space: pre-wrap; word-break: keep-all; color: #111; }
#rhwp-ref-pane .rp-text p { margin: 0 0 .5em; min-height: 1em; }
#rhwp-ref-pane .rp-grip { position: absolute; left: -16px; top: 0; bottom: 0; width: 32px; cursor: col-resize; touch-action: none; z-index: 2; }
#rhwp-ref-pane .rp-grip::before { content: ''; position: absolute; left: 15px; top: 0; bottom: 0; width: 2px; background: #b7bcc6; }
#rhwp-ref-pane .rp-grip::after { content: '⋮'; position: absolute; left: 4px; top: 50%; width: 24px; height: 64px; margin-top: -32px;
  border-radius: 12px; background: #fff; border: 1px solid #9aa0ab; box-shadow: 0 1px 4px rgba(0,0,0,.2);
  color: #555; font: 700 18px/64px system-ui, sans-serif; text-align: center; }
#rhwp-ref-pane .rp-grip.dragging::after { background: var(--ui-active, #c8c8c8); color: #222; border-color: var(--ui-border-strong, #8a8f98); }
/* 본문 맞춤: 쪽 여백을 화면 밖으로 두고 본문만 꽉 차게 — 옆으로 밀리지 않게 가로 스크롤은 막는다 */
html.rhwp-body-fit #scroll-container { overflow-x: hidden !important; overscroll-behavior-x: none; touch-action: pan-y pinch-zoom; }
#rhwp-ref-pane .rp-empty { color: #666; padding: 20px; line-height: 1.6; }
#rhwp-ref-pane .rp-tabs { display: flex; gap: 4px; flex: 1 1 auto; min-width: 0; }
#rhwp-ref-pane .rp-tabs button { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#rhwp-ref-pane .rp-tabs[hidden] { display: none; }
#rhwp-ref-pane .rp-ai { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--color-surface, #fff); color: var(--color-text, #222); }
#rhwp-ref-pane .rp-ai[hidden] { display: none; }
#rhwp-ref-pane .rp-ai > .spl-panel { flex: 1; min-height: 0; height: auto; overflow: auto; -webkit-overflow-scrolling: touch; }
#rhwp-ref-pane .rp-ai > .spl-panel[hidden] { display: none; }
#rhwp-ref-pane[data-view='ai'] .rp-tools > :not(.rp-keep) { display: none; }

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
  const copyBtn = btn('복사', '고른 글 복사', () => { void copySelection(); });
  const insertBtn = btn('넣기', '고른 글을 편집 문서 캐럿 자리에 넣기', () => insertSelection());
  const close = btn('✕', '창 닫기', () => {
    if (view === 'ai') aiCloseCb(); else void closeReference();
  });
  refTab = btn('참고 문서', '참고 문서 보기', () => {
    if (!current) { pickReferenceFile(); return; }
    view = 'ref'; syncView(); render();
  });
  aiTab = btn('AI 도우미', 'AI 도우미 보기', () => {
    if (!aiOpen) { aiOpener?.(); return; }
    view = 'ai'; syncView();
  });
  tabsEl = document.createElement('div');
  tabsEl.className = 'rp-tabs';
  tabsEl.append(refTab, aiTab);
  const sync = () => {
    pageBtn.classList.toggle('on', mode === 'page');
    textBtn.classList.toggle('on', mode === 'text');
  };
  sync();
  const tools = document.createElement('div');
  tools.className = 'rp-tools';
  const sep = () => { const d = document.createElement('span'); d.className = 'rp-sep'; return d; };
  tools.append(bodyFitBtn, sep(), pageBtn, textBtn, minus, plus, sep(), copyBtn, insertBtn, sep(), swap, open);
  bodyFitBtn.classList.add('rp-keep');
  toolsEl = tools;
  // 닫기는 창이 좁아도 늘 보이게 제목 줄 오른쪽에 둔다.
  const titleRow = document.createElement('div');
  titleRow.className = 'rp-titlerow';
  titleRow.append(tabsEl, titleEl, close);
  head.append(titleRow, tools);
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
      // 창 폭을 옮기면 늘 본문 맞춤으로 — 꺼져 있었어도 다시 켜서 편집 글자를 키운다.
      enableBodyFit(120);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  // 본문을 감싸 용지 색 덮개(.rp-tint)를 스크롤과 무관하게 위에 얹는다.
  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'rp-bodywrap';
  const tint = document.createElement('div');
  tint.className = 'rp-tint';
  tint.setAttribute('aria-hidden', 'true');
  bodyWrap.append(body, tint);
  bodyWrapEl = bodyWrap;
  // AI 도우미 자리 — 플러그인 패널이 이 안에 붙는다(참고 문서와 같은 창, 탭으로 오간다).
  aiBody = document.createElement('div');
  aiBody.className = 'rp-ai';
  aiBody.hidden = true;
  pane.append(grip, head, bodyWrap, aiBody);
  document.body.appendChild(pane);
}

/** 참고 문서/AI 도우미 중 무엇을 보일지 맞춘다. 둘 다 열려 있으면 위쪽 탭으로 오간다. */
function syncView(): void {
  if (!pane) return;
  if (view === 'ai' && !aiOpen) view = 'ref';
  if (view === 'ref' && !current && aiOpen) view = 'ai';
  pane.dataset.view = view;
  if (bodyWrapEl) bodyWrapEl.hidden = view !== 'ref';
  if (bodyWrapEl) bodyWrapEl.style.display = view === 'ref' ? '' : 'none';
  if (aiBody) aiBody.hidden = view !== 'ai';
  // 위쪽 탭: 참고 문서 ⇄ AI 도우미. 열려 있지 않은 쪽을 누르면 그쪽을 연다(참고 문서는 파일 고르기).
  const tabs = !!aiOpener || aiOpen;
  if (tabsEl) tabsEl.hidden = !tabs;
  if (refTab) {
    refTab.textContent = current ? `참고: ${current.fileName}` : '참고 문서 열기…';
    refTab.title = current ? current.fileName : '나란히 볼 참고 문서 열기';
  }
  refTab?.classList.toggle('on', view === 'ref' && !!current);
  aiTab?.classList.toggle('on', view === 'ai');
  if (titleEl) titleEl.style.display = tabs ? 'none' : '';
  if (!tabs) updateTitle();
  pane.setAttribute('aria-label', view === 'ai' ? 'AI 도우미' : '참고 문서');
}

function showPane(): void {
  buildPane();
  setWidth(savedWidth());
  document.documentElement.classList.add('rhwp-ref-open');
  pane!.style.display = 'flex';
  syncView();
  if (!savedZoom) savedZoom = host?.getZoom() ?? null;
  relayoutEditor();
  scheduleBodyFit(150);
}

function hidePane(): void {
  document.documentElement.classList.remove('rhwp-ref-open');
  if (pane) pane.style.display = 'none';
  observer?.disconnect();
  if (narrowWindow() || (draftMode() && draftFit)) {
    // 창이 좁거나 쪽 윤곽을 끄고 본문 폭에 맞춰 쓰는 중이면 원래 배율로 돌리지 않고
    // 넓어진 편집 화면에 본문을 다시 맞춘다.
    if (!narrowWindow()) savedZoom = null;
    wasNarrow = true;
    winFit = true;
    lastWinW = window.innerWidth;
    relayoutEditor();
    scheduleBodyFit(200);
    return;
  }
  restoreZoom();
  savedZoom = null;
  relayoutEditor();
}

function syncBodyFitBtn(): void {
  bodyFitBtn?.classList.toggle('on', bodyFit);
}

/** 본문 맞춤을 켜고(단추·저장 상태 포함) 맞춘다. */
function enableBodyFit(ms = 0): void {
  if (!fitContext()) return;
  if (alignTimer) clearTimeout(alignTimer);
  // 켜는 일은 실제로 맞출 때 한다 — 그 사이 다른 배율 변경이 맞춤을 꺼도 다시 켜지게.
  alignTimer = setTimeout(() => {
    alignTimer = null;
    if (!paneActive()) {
      winFit = true;
      if (draftMode()) setDraftFit(true);
    } else if (!bodyFit) {
      bodyFit = true;
      try { localStorage.setItem(BODYFIT_KEY, 'on'); } catch { /* 무시 */ }
      syncBodyFitBtn();
    }
    applyBodyFit();
  }, ms);
}

function scheduleBodyFit(ms: number): void {
  if (alignTimer) clearTimeout(alignTimer);
  alignTimer = setTimeout(() => { alignTimer = null; applyBodyFit(); }, ms);
}

/** 본문 맞춤의 가로 스크롤 목표 — 레이아웃(쪽 위치·배율)에서 매번 새로 계산한다. */
function fitTarget(): number | null {
  const x = host?.getBodyScrollLeft();
  return x == null || !Number.isFinite(x) ? null : Math.max(0, Math.round(x - FIT_PAD));
}

/** 왼쪽 편집 화면 배율을 본문 폭에 맞추고, 왼쪽 여백만큼 옆으로 옮겨 본문이 꽉 차게 한다. */
function applyBodyFit(): void {
  if (!fitWanted() || !host) return;
  const sc = document.getElementById('scroll-container');
  const body = host.getBody();
  if (!sc || !body || body.right - body.left <= 0) return;
  const bodyW = body.right - body.left;
  const zoom = Math.max(0.3, Math.min(4, (sc.clientWidth - FIT_PAD * 2) / bodyW));
  installScrollGuard(sc);
  fitActive = false;
  host.setHorizontalLock?.(null);
  fitZoom = zoom;
  fitWidth = sc.clientWidth;
  document.documentElement.classList.add('rhwp-body-fit');
  const cur = host.getZoom();
  if (!cur || Math.abs(cur.zoom - zoom) > 0.005) host.setZoom(zoom, 'none');
  // 새 배율로 다시 배치된 뒤 가로 위치를 맞춘다. 그 뒤로는 가드가 같은 계산으로 지킨다.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!fitWanted()) return;
    fitActive = true;
    host?.setHorizontalLock?.(() => (fitActive && fitWanted() ? fitTarget() : null));
    keepFit(sc);
  }));
}

/** 본문 맞춤 중 가로 위치를 목표에 둔다. 사용자가 배율을 바꿨으면 맞춤을 끄고 단추에도 보인다. */
function keepFit(sc: HTMLElement): void {
  if (!fitActive || !fitWanted()) return;
  const z = host?.getZoom()?.zoom ?? fitZoom;
  if (Math.abs(z - fitZoom) > 0.005) {
    // 핀치·배율 막대·폭/쪽 맞춤 단추로 배율을 바꿈 — 본문 맞춤을 풀고 단추를 꺼서 보여 준다.
    // 다시 누르면 본문 맞춤으로 돌아온다.
    fitActive = false;
    if (paneActive()) {
      bodyFit = false;
      syncBodyFitBtn();
    } else {
      // 좁은 창에서 직접 배율을 바꿈 — 창 폭이 다시 바뀌거나 폭 맞춤을 누르면 돌아온다.
      winFit = false;
      // 쪽 윤곽을 끈 상태에서 배율을 직접 바꿈 — 폭 맞춤을 누르면 다시 본문 폭에 맞춘다.
      if (draftMode()) setDraftFit(false);
    }
    host?.setHorizontalLock?.(null);
    document.documentElement.classList.remove('rhwp-body-fit');
    return;
  }
  const target = fitTarget();
  if (target === null || Math.abs(sc.scrollLeft - target) <= 2) return;
  // 안전장치: 다른 무엇(사파리 자체 스크롤 등)이 계속 옆으로 밀면 되돌리기를 잠깐 멈췄다가
  // 한 번만 맞춘다 — 서로 밀고 당기며 화면이 떨리는 일이 없게.
  const now = performance.now();
  if (now < fixPausedUntil) {
    if (!fixRetryTimer) fixRetryTimer = setTimeout(() => { fixRetryTimer = null; keepFit(sc); }, fixPausedUntil - now + 20);
    return;
  }
  fixTimes = fixTimes.filter((t) => now - t < 1000);
  fixTimes.push(now);
  if (fixTimes.length > 6) {
    fixTimes = [];
    fixPausedUntil = now + 1200;
    return;
  }
  sc.scrollLeft = target;
}
let fixTimes: number[] = [];
let fixPausedUntil = 0;
let fixRetryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 본문 맞춤 중 가로 위치를 지킨다. 손가락으로는 옆으로 못 밀게 막아 두었지만, iPad 사파리는
 * 입력칸에 초점이 갈 때나 키보드가 오르내릴 때 스크롤을 스스로 옮기고, 편집 화면 폭이 바뀌면
 * 쪽 둘레의 가로 여유도 달라진다(실기기 fix13: 화면을 내리자 본문이 옆으로 밀리고 오른쪽 글이
 * 잘림). 목표 위치를 매번 레이아웃에서 새로 계산해 되돌리고, 폭이 바뀌면 배율부터 다시 맞춘다.
 */
function installScrollGuard(sc: HTMLElement): void {
  if (guardInstalled) return;
  guardInstalled = true;
  const fix = () => keepFit(sc);
  sc.addEventListener('scroll', fix, { passive: true });
  window.visualViewport?.addEventListener('resize', () => requestAnimationFrame(fix));
  document.addEventListener('focusin', () => requestAnimationFrame(fix));
  host?.onZoomChanged?.(() => requestAnimationFrame(fix));
  // 편집 화면 폭이 바뀌면(창·참고 창 폭·화면 회전) 본문 폭에 다시 맞춘다.
  new ResizeObserver(() => {
    if (!fitWanted()) return;
    if (Math.abs(sc.clientWidth - fitWidth) > 2) scheduleBodyFit(120);
    else requestAnimationFrame(fix);
  }).observe(sc);
}

function restoreZoom(): void {
  fitActive = false;
  host?.setHorizontalLock?.(null);
  document.documentElement.classList.remove('rhwp-body-fit');
  if (savedZoom && host) host.setZoom(savedZoom.zoom, savedZoom.mode);
}

function updateTitle(): void {
  if (titleEl && current) {
    titleEl.textContent = `${current.fileName}${current.edited ? ' (수정됨)' : ''}`;
    titleEl.title = titleEl.textContent;
  }
  if (refTab && current) refTab.textContent = `참고: ${current.fileName}${current.edited ? ' (수정됨)' : ''}`;
}

function render(): void {
  if (!body || !bridge || !current || view !== 'ref') return;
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
  view = 'ref';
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
  input.accept = filePickerAccept('.hwp,.hwpx,.hwt,.hwtx');
  input.style.display = 'none';
  input.addEventListener('change', async () => {
    const picked = input.files?.[0];
    input.remove();
    if (!picked) return;
    // [iPad fix32] 구글 드라이브 등에서 확장자 없이 넘어온 파일은 내용으로 판별해 이름을 맞춘다.
    const file = await normalizePickedDocument(picked);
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
  if (!current) { if (!aiOpen) hidePane(); else { view = 'ai'; syncView(); } return; }
  if (current.edited) {
    const save = confirm(`'${current.fileName}'에 저장하지 않은 수정이 있습니다.\n\n[확인] 파일로 저장하고 닫기\n[취소] 닫지 않기`);
    if (!save) return;
    downloadDoc(current);
  }
  current = null;
  if (aiOpen) { view = 'ai'; syncView(); return; }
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
/** 문서를 열기 시작할 때 — 열기 중 배율 변경을 사용자가 바꾼 것으로 보지 않게 지키기를 멈춘다. */
export function holdBodyFit(): void {
  fitActive = false;
}

export function refitEditorBody(): void {
  syncWindowFit();
  // 문서를 열며 배율이 바뀐 것은 사용자가 바꾼 것이 아니다 — 좁은 창 맞춤을 다시 켠다.
  if (!paneActive() && narrowWindow()) winFit = true;
  if (fitWanted() || (fitContext() && paneActive())) {
    // 다시 맞출 때까지 지키기를 멈춘다 — 열기 중의 배율 변경을 사용자의 배율 변경으로 보지 않게.
    fitActive = false;
    scheduleBodyFit(300);
  }
}

function selectionInPane(): string {
  const sel = window.getSelection();
  if (!pane || !sel || sel.isCollapsed || sel.rangeCount === 0) return '';
  if (!pane.contains(sel.anchorNode) || !pane.contains(sel.focusNode)) return '';
  return sel.toString();
}

async function copySelection(): Promise<void> {
  const text = selectionInPane() || paneSelection;
  if (!text) {
    host?.toast(mode === 'page' ? "'글' 보기에서 글을 길게 눌러 고른 뒤 복사하세요." : '복사할 글을 먼저 고르세요.', 3500);
    return;
  }
  lastCopied = text;
    rememberAppCopy(text);
  try { await navigator.clipboard?.writeText(text); } catch { /* 앱 안 붙이기용으로는 남아 있다 */ }
  host?.toast(`복사했습니다(${text.length}자). 편집 화면에서 붙이기(⌘V/Ctrl+V) 하세요.`, 2500);
}

function insertSelection(): void {
  const text = selectionInPane() || paneSelection || lastCopied;
  if (!text) {
    host?.toast(mode === 'page' ? "'글' 보기에서 넣을 글을 길게 눌러 고르세요." : '넣을 글을 먼저 고르세요.', 3500);
    return;
  }
  host?.insertText(text);
}

/** 참고 창의 글을 단축키·메뉴로 복사하고 편집 창에 붙일 수 있게 한다. */
function installClipboard(): void {
  document.addEventListener('selectionchange', () => {
    const t = selectionInPane();
    if (t) paneSelection = t;
  });
  // Ctrl/⌘+C: 참고 창에 고른 글이 있으면 편집기의 복사 명령 대신 그 글을 복사한다.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'KeyC') return;
    const text = selectionInPane();
    if (!text) return;
    e.stopImmediatePropagation();
    lastCopied = text;
    rememberAppCopy(text);
    // 기본 동작(복사)은 그대로 둔다 — 아래 copy 처리에서 글을 담는다.
    try { void navigator.clipboard?.writeText(text); } catch { /* 무시 */ }
  }, true);
  const onCopy = (e: ClipboardEvent) => {
    const text = selectionInPane();
    if (!text) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData?.setData('text/plain', text);
    lastCopied = text;
    rememberAppCopy(text);
  };
  window.addEventListener('copy', onCopy, true);
  // 붙이기에 시스템 클립보드 글이 비어 오면(권한 등) 참고 창에서 복사한 글을 넣는다.
  window.addEventListener('paste', (e) => {
    if (!lastCopied) return;
    const t = e.clipboardData?.getData('text/plain') ?? '';
    const html = e.clipboardData?.getData('text/html') ?? '';
    if (t || html || (e.clipboardData?.files?.length ?? 0) > 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    host?.insertText(lastCopied);
  }, true);
}

export function isReferenceOpen(): boolean {
  return !!current;
}

export function installReferencePane(h: ReferenceHost): void {
  host = h;
  css();
  onPageOutlineChange(onOutlineChanged);
  setFitWidthOverride(() => {
    if (!fitContext()) return false;
    enableBodyFit(0);
    return true;
  });
  installClipboard();
  // 나란히 보기 중의 '폭 맞춤'은 쪽 전체 폭이 아니라 본문 맞춤으로(글자가 너무 작아지지 않게).
  document.addEventListener('click', (e) => {
    if (!fitContext()) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('#sb-zoom-fit-width')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      enableBodyFit(0);
    }
    // 메뉴의 「폭 맞춤」은 명령(view:zoom-fit-width)이 setFitWidthOverride 로 본문 맞춤을 한다.
  }, true);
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
  installWidthRefit();
  let lastW = window.innerWidth;
  // 창 폭이 바뀌면(화면 나누기·창 크기 조절·회전) 좁은 창의 본문 맞춤을 맞추거나 푼다.
  let winTimer: ReturnType<typeof setTimeout> | null = null;
  const onWin = () => {
    if (winTimer) clearTimeout(winTimer);
    winTimer = setTimeout(() => { winTimer = null; syncWindowFit(); }, 180);
  };
  window.addEventListener('resize', onWin);
  window.addEventListener('orientationchange', onWin);
  window.visualViewport?.addEventListener('resize', onWin);
  window.addEventListener('resize', () => {
    if (!paneActive()) return;
    if (window.innerWidth !== lastW) { lastW = window.innerWidth; scheduleBodyFit(300); }
    if (!current) return;
    if (mode !== 'page') return;
    clearTimeout((installReferencePane as any)._t);
    (installReferencePane as any)._t = setTimeout(render, 250);
  });
}

/**
 * AI 도우미 같은 플러그인 패널을 참고 문서와 같은 오른쪽 창에 띄우는 화면 구현(iPad 수정판).
 * 참고 창처럼 화면 전체 높이의 오른쪽 창으로 열리고, 가운데 손잡이로 폭을 바꾸며, 왼쪽 편집
 * 화면은 본문 맞춤으로 글자를 크게 유지한다. 참고 문서가 함께 열려 있으면 위쪽 탭으로 오간다.
 */
export function createPaneSidePanelView(): SidePanelView {
  const containers = new Map<string, HTMLElement>();
  return {
    createContainer(id) {
      buildPane();
      const container = document.createElement('div');
      container.className = 'spl-panel';
      container.dataset.panelId = id;
      container.hidden = true;
      aiBody!.append(container);
      containers.set(id, container);
      return container;
    },
    removeContainer(id) {
      containers.get(id)?.remove();
      containers.delete(id);
    },
    show(id, panelTitle) {
      buildPane();
      for (const [key, container] of containers) container.hidden = key !== id;
      if (aiTab) aiTab.textContent = panelTitle;
      const wasOpen = document.documentElement.classList.contains('rhwp-ref-open');
      aiOpen = true;
      view = 'ai';
      if (wasOpen) { syncView(); } else { showPane(); }
    },
    hide() {
      const hadFocus = !!aiBody?.contains(document.activeElement);
      aiOpen = false;
      for (const container of containers.values()) container.hidden = true;
      if (current) { view = 'ref'; syncView(); render(); }
      else hidePane();
      if (hadFocus) document.getElementById('scroll-container')?.focus();
    },
    onCloseRequest(cb) { aiCloseCb = cb; },
    onResize() { /* 폭은 참고 창 손잡이가 정한다 */ },
  };
}

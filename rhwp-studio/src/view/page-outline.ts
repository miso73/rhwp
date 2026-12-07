/**
 * [iPad fix30] 쪽 윤곽 — 한컴 「보기 > 쪽 윤곽」.
 *
 * 켜면(기본) 지금처럼 종이 한 장씩 위아래 여백까지 보인다. 끄면 쪽마다 위아래 여백과
 * 머리말·꼬리말을 숨기고 본문만 이어서 보인다. 이때 「폭 맞춤」은 본문 폭에 맞춘다
 * (좌우 여백을 화면 밖으로 — reference-pane.ts 의 본문 맞춤).
 *
 * 설정은 기기에 기억한다. 화면 표시만 바꾸며 문서 내용·인쇄·저장과는 상관없다.
 */

const KEY = 'rhwp-page-outline';

type Listener = (visible: boolean) => void;

let applyToView: ((visible: boolean) => void) | null = null;
const listeners: Listener[] = [];

export function isPageOutlineVisible(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

function syncUi(visible: boolean): void {
  document.querySelectorAll('[data-cmd="view:page-outline"]').forEach((el) => {
    el.classList.toggle('active', visible);
    el.setAttribute('aria-checked', String(visible));
  });
  const btn = document.getElementById('sb-page-outline');
  if (btn) {
    btn.classList.toggle('active', visible);
    btn.setAttribute('aria-pressed', String(visible));
  }
}

/** 화면(CanvasView)에 연결하고 기억해 둔 설정을 적용한다. */
export function installPageOutline(apply: (visible: boolean) => void): void {
  applyToView = apply;
  const visible = isPageOutlineVisible();
  apply(visible);
  syncUi(visible);
  const btn = document.getElementById('sb-page-outline');
  btn?.addEventListener('mousedown', (e) => e.preventDefault());
  btn?.addEventListener('click', () => setPageOutlineVisible(!isPageOutlineVisible()));
}

export function setPageOutlineVisible(visible: boolean): void {
  try {
    if (visible) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch { /* 기억 못 해도 지금 화면에는 적용 */ }
  applyToView?.(visible);
  syncUi(visible);
  for (const fn of listeners) {
    try { fn(visible); } catch { /* 다른 구독자는 계속 */ }
  }
}

export function onPageOutlineChange(fn: Listener): void {
  listeners.push(fn);
}

/**
 * 「폭 맞춤」을 다른 방식(본문 폭 맞춤)으로 처리할 곳 — reference-pane.ts 가 등록한다.
 * 쪽 윤곽을 껐거나 참고 창·좁은 창이면 true 를 돌려주고 직접 맞춘다.
 */
let fitWidthOverride: (() => boolean) | null = null;
export function setFitWidthOverride(fn: (() => boolean) | null): void {
  fitWidthOverride = fn;
}
export function tryFitWidthOverride(): boolean {
  try { return fitWidthOverride?.() ?? false; } catch { return false; }
}

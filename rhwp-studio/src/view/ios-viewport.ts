/**
 * [#9804 후속] iPad 가상 키보드 대응.
 *
 * iOS 사파리는 가상 키보드가 올라와도 화면 배치 높이를 줄이지 않고 키보드로 아래쪽을
 * 덮는다. 그래서 편집 화면 아래쪽 줄을 고칠 때 캐럿과 고치는 글자가 키보드 뒤에 숨는다.
 * 실제로 보이는 높이(visualViewport.height)로 앱 높이를 맞추고, 높이가 바뀌면 캐럿을
 * 다시 화면 안으로 끌어온다.
 *
 * [갤럭시탭 fix49] 안드로이드 크롬도 108 판부터 키보드가 화면 배치 높이를 줄이지 않아 같은 처리를 쓴다.
 *
 * ?debug=1 로 열면 화면 왼쪽 아래에 진단 정보를 띄운다(본문 폭 맞춤·트랙패드·화면 높이).
 */
import { trackpadDebug } from '../engine/ios-caret-trackpad';
import { isAndroidApp, isTouchApp } from '../core/app-platform';
import { plausibleHeight, RotationWatch } from './ios-keyboard-fit';

export function installIosViewportFit(onResized: () => void): void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  if (!vv || !isTouchApp()) return;
  const android = isAndroidApp();
  const rotation = android ? null : new RotationWatch(root.clientWidth);

  let last = -1;
  let lastKbd: boolean | null = null;
  let lastPad: boolean | null = null;
  /** 지금 글자 입력을 받는 칸이 있는가 — 없으면 가상 키보드도 떠 있을 수 없다. */
  const typingTarget = (): Element | null => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body || a === document.documentElement) return null;
    if (a.isContentEditable) return a;
    if (a instanceof HTMLTextAreaElement) return a;
    if (a instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(a.type)) return a;
    return null;
  };
  const apply = () => {
    const full = Math.max(window.innerHeight, document.documentElement.clientHeight);
    let target = typingTarget();
    let h = Math.round(vv.height);
    // 사용자가 손가락으로 화면 자체를 확대한 상태에서는 높이를 건드리지 않는다.
    // 안드로이드 「데스크톱 사이트」는 확대하지 않아도 배율이 1 이 아니므로 보이는 폭으로 가린다.
    const zoomed = android
      ? vv.width < document.documentElement.clientWidth * 0.98
      : Math.abs((vv.scale || 1) - 1) > 0.01;
    if (!zoomed && (window.scrollX !== 0 || window.scrollY !== 0)) window.scrollTo(0, 0);
    // iPadOS 가 키보드를 내린 뒤 보이는 높이를 늦게(또는 아예) 알려 주지 않는 일이 있다
    // (홈 화면 앱·하드웨어 키보드 연결 때). 입력칸에 초점이 없으면 키보드는 내려간 것이다.
    // [fix56] 앱 키보드를 쓰는 동안(inputmode="none")에는 iPad 키보드가 없다. 돌린 뒤 남는 틀린 높이를 믿지 않는다.
    const ownKeyboard = !android && target?.getAttribute('inputmode') === 'none';
    if (ownKeyboard && !zoomed) h = full;
    // [fix51] 키보드가 뜬 채 돌리면 iPad 가 높이를 틀리게 알려 준다(ios-keyboard-fit.ts).
    if (rotation && !zoomed && !ownKeyboard) {
      const now = Date.now();
      rotation.observe(root.clientWidth, now);
      const editing = target?.getAttribute('aria-label') === '문서 편집 입력';
      if (rotation.shouldDismiss(h < full * 0.8, editing, now)) {
        (target as HTMLElement).blur();
        target = typingTarget();
      } else if (target) {
        const landscape = window.matchMedia('(orientation: landscape)').matches;
        const { width, height } = window.screen;
        h = plausibleHeight(h, full, landscape ? Math.min(width, height) : Math.max(width, height), landscape);
      }
    }
    if (!target && h < full * 0.8) h = full;
    const kbd = h < full * 0.8;
    // 커서 이동 막대는 문서 편집 칸에 입력 중이고 키보드가 떠 있을 때만 — AI 입력칸·대화상자
    // 입력칸에 쓸 때나 키보드를 내린 뒤에는 보이지 않게 한다.
    const pad = kbd && target?.getAttribute('aria-label') === '문서 편집 입력';
    if (pad !== lastPad) { lastPad = pad; root.classList.toggle('rhwp-pad', pad); }
    if (zoomed || h <= 0 || (h === last && kbd === lastKbd)) return;
    last = h;
    lastKbd = kbd;
    root.style.setProperty('--rhwp-vvh', `${h}px`);
    // 가상 키보드가 올라오면(보이는 높이가 크게 줄면) 큰 아이콘 도구 상자를 잠시 숨겨
    // 키보드 위에 편집 줄이 더 많이 보이게 한다.
    root.classList.toggle('rhwp-kbd', kbd);
    requestAnimationFrame(() => requestAnimationFrame(onResized));
  };
  const later = () => { for (const ms of [0, 120, 400, 900]) setTimeout(apply, ms); };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  window.addEventListener('resize', later);
  window.addEventListener('orientationchange', later);
  window.addEventListener('pageshow', later);
  document.addEventListener('visibilitychange', later);
  document.addEventListener('focusin', later, true);
  document.addEventListener('focusout', later, true);
  // 키보드가 떠 있다고 보는 동안에는 가볍게 다시 확인한다(알림을 놓쳐 막대가 남지 않게).
  setInterval(() => { if (root.classList.contains('rhwp-kbd') || root.classList.contains('rhwp-pad')) apply(); }, 700);
  apply();

  installDebugOverlay(vv);
}

function installDebugOverlay(vv: VisualViewport): void {
  let on = false;
  try { on = new URLSearchParams(location.search).get('debug') === '1'; } catch { /* 없음 */ }
  if (!on) return;
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;left:4px;bottom:40px;z-index:99999;background:rgba(0,0,0,.72);color:#fff;' +
    'font:11px/1.35 ui-monospace,monospace;padding:4px 6px;border-radius:4px;pointer-events:none;white-space:pre;';
  document.body.appendChild(box);
  setInterval(() => {
    const c = document.getElementById('scroll-container');
    box.textContent =
      `화면 ${Math.round(vv.width)}x${Math.round(vv.height)} 위치 ${Math.round(vv.offsetTop)} 확대 ${vv.scale.toFixed(2)}\n` +
      `가로 ${c ? Math.round(c.scrollLeft) : '-'} 폭 ${c?.clientWidth ?? '-'}/${c?.scrollWidth ?? '-'}\n` +
      `트랙패드 이동 ${trackpadDebug.moves}회 거울 ${trackpadDebug.mirrors}회 마지막 ${trackpadDebug.last || '-'} 배율 ${trackpadDebug.zoom.toFixed(2)}`;
  }, 300);
}

/**
 * [#9804 후속] iPad 가상 키보드 대응.
 *
 * iOS 사파리는 가상 키보드가 올라와도 화면 배치 높이를 줄이지 않고 키보드로 아래쪽을
 * 덮는다. 그래서 편집 화면 아래쪽 줄을 고칠 때 캐럿과 고치는 글자가 키보드 뒤에 숨는다.
 * 실제로 보이는 높이(visualViewport.height)로 앱 높이를 맞추고, 높이가 바뀌면 캐럿을
 * 다시 화면 안으로 끌어온다.
 *
 * ?debug=1 로 열면 화면 왼쪽 아래에 진단 정보를 띄운다(본문 폭 맞춤·트랙패드·화면 높이).
 */
import { trackpadDebug } from '../engine/ios-caret-trackpad';

export function installIosViewportFit(onResized: () => void): void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  if (!vv || !root.classList.contains('rhwp-ios')) return;

  let last = -1;
  const apply = () => {
    // 사용자가 손가락으로 화면 자체를 확대한 상태에서는 건드리지 않는다.
    if (Math.abs((vv.scale || 1) - 1) > 0.01) return;
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    const h = Math.round(vv.height);
    if (h <= 0 || h === last) return;
    last = h;
    root.style.setProperty('--rhwp-vvh', `${h}px`);
    // 가상 키보드가 올라오면(보이는 높이가 크게 줄면) 큰 아이콘 도구 상자를 잠시 숨겨
    // 키보드 위에 편집 줄이 더 많이 보이게 한다.
    const full = Math.max(window.innerHeight, document.documentElement.clientHeight);
    root.classList.toggle('rhwp-kbd', h < full * 0.8);
    requestAnimationFrame(() => requestAnimationFrame(onResized));
  };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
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

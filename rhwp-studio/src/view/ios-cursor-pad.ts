/**
 * [#9804 후속] iPad 커서 패드 — 가상 키보드가 올라와 있을 때 키보드 바로 위에 뜨는 작은 막대.
 *
 * iOS 스페이스바 트랙패드는 웹 입력칸에서 동작이 기기·버전마다 달라 커서를 정확히 옮기기
 * 어렵다. 그래서 앱이 직접 처리하는 커서 이동 수단을 둔다.
 *   ◀ ▲ ▼ ▶ : 한 칸/한 줄 이동(누르고 있으면 계속)
 *   가운데 "끌기" 칸 : 손가락으로 좌우로 끌면 글자 단위, 위아래로 끌면 줄 단위로 이동
 *
 * 버튼을 눌러도 입력칸 포커스를 빼앗지 않으므로(포인터 기본 동작을 막음) 키보드는 그대로다.
 */

type NavKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/** 끌기 칸에서 한 글자·한 줄로 치는 손가락 이동 거리(px). */
const DRAG_STEP_X = 14;
const DRAG_STEP_Y = 26;
const REPEAT_DELAY_MS = 380;
const REPEAT_MS = 70;

export function installIosCursorPad(navigate: (key: NavKey) => void): void {
  const root = document.documentElement;
  if (!root.classList.contains('rhwp-ios')) return;

  const pad = document.createElement('div');
  pad.id = 'rhwp-cursor-pad';
  pad.setAttribute('role', 'toolbar');
  pad.setAttribute('aria-label', '커서 이동');

  const mk = (label: string, title: string, key: NavKey | null, cls = ''): HTMLElement => {
    const b = document.createElement('div');
    b.className = `rcp-btn ${cls}`.trim();
    b.textContent = label;
    b.title = title;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', title);
    if (key) b.dataset.key = key;
    return b;
  };

  pad.append(
    mk('⇤', '줄 처음', 'Home'),
    mk('◀', '왼쪽 한 칸', 'ArrowLeft'),
    mk('▲', '위 줄', 'ArrowUp'),
    mk('끌어서 이동', '좌우로 끌면 글자, 위아래로 끌면 줄 단위로 이동', null, 'rcp-drag'),
    mk('▼', '아래 줄', 'ArrowDown'),
    mk('▶', '오른쪽 한 칸', 'ArrowRight'),
    mk('⇥', '줄 끝', 'End'),
    mk('⌄', '키보드와 이 막대 닫기', null, 'rcp-close'),
  );
  document.body.appendChild(pad);

  // 입력칸 포커스를 지키기 위해 기본 동작(포커스 이동, 확대, 스크롤)을 막는다.
  const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); };
  pad.addEventListener('touchstart', stop, { passive: false });
  pad.addEventListener('touchmove', stop, { passive: false });
  pad.addEventListener('mousedown', stop);

  let repeatTimer: ReturnType<typeof setTimeout> | null = null;
  const stopRepeat = () => {
    if (repeatTimer) { clearTimeout(repeatTimer); repeatTimer = null; }
  };

  let drag: { id: number; x: number; y: number } | null = null;

  pad.addEventListener('pointerdown', (e) => {
    stop(e);
    const target = (e.target as HTMLElement).closest('.rcp-btn') as HTMLElement | null;
    if (!target) return;
    if (target.classList.contains('rcp-close')) {
      // 안전장치: 키보드를 내린 뒤에도 막대가 남아 있으면 눌러서 닫는다(편집 칸 초점을 놓는다).
      (document.activeElement as HTMLElement | null)?.blur?.();
      document.documentElement.classList.remove('rhwp-pad');
      return;
    }
    target.classList.add('rcp-active');
    try { pad.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (target.classList.contains('rcp-drag')) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    const key = target.dataset.key as NavKey | undefined;
    if (!key) return;
    navigate(key);
    if (key === 'Home' || key === 'End') return;
    const repeat = () => {
      navigate(key);
      repeatTimer = setTimeout(repeat, REPEAT_MS);
    };
    stopRepeat();
    repeatTimer = setTimeout(repeat, REPEAT_DELAY_MS);
  });

  pad.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    stop(e);
    let dx = e.clientX - drag.x;
    let dy = e.clientY - drag.y;
    // 주로 움직인 방향만 따른다(대각선으로 끌 때 줄과 칸이 함께 튀지 않게).
    if (Math.abs(dx) >= Math.abs(dy)) {
      while (dx >= DRAG_STEP_X) { navigate('ArrowRight'); dx -= DRAG_STEP_X; drag.x += DRAG_STEP_X; }
      while (dx <= -DRAG_STEP_X) { navigate('ArrowLeft'); dx += DRAG_STEP_X; drag.x -= DRAG_STEP_X; }
      drag.y = e.clientY;
    } else {
      while (dy >= DRAG_STEP_Y) { navigate('ArrowDown'); dy -= DRAG_STEP_Y; drag.y += DRAG_STEP_Y; }
      while (dy <= -DRAG_STEP_Y) { navigate('ArrowUp'); dy += DRAG_STEP_Y; drag.y -= DRAG_STEP_Y; }
      drag.x = e.clientX;
    }
  });

  const end = (e: PointerEvent) => {
    stopRepeat();
    if (drag && e.pointerId === drag.id) drag = null;
    pad.querySelectorAll('.rcp-active').forEach((el) => el.classList.remove('rcp-active'));
  };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  pad.addEventListener('lostpointercapture', end as EventListener);
}

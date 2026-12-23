/**
 * iPad 수정판: 손가락 끌기를 마우스 끌기로 바꿔 주는 다리.
 *
 * 편집기의 도형·글상자·그림 넣기(끌어서 크기 정하기)와 개체·표의 이동·크기 조절은 마우스를
 * 누른 채 움직이는 방식이다. iPad 에서 손가락으로 끌면 화면이 스크롤될 뿐 마우스 이동이
 * 생기지 않아 이 기능들이 손가락으로는 되지 않았다(트랙패드로는 된다).
 *
 * 다음 경우에만 한 손가락 터치를 마우스 누름·이동·뗌으로 바꾼다:
 *  - 도형·글상자·그림·연결선을 넣는 중(배치 모드)
 *  - 그림·도형 같은 개체나 표 전체가 선택된 동안(손잡이를 끌어 크기 조절, 개체를 끌어 이동)
 * 그 밖에는 손대지 않아 평소처럼 스크롤·캐럿 이동·확대가 된다. 두 손가락 이상은 늘 그대로 둔다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { isTouchApp } from '../core/app-platform';

interface BridgeHost {
  getInputHandler(): any;
}

function wantsBridge(ih: any): boolean {
  if (!ih) return false;
  if (ih.imagePlacementMode || ih.textboxPlacementMode || ih.connectorDrawingMode) return true;
  try {
    if (ih.isInPictureObjectSelection?.() || ih.isInTableObjectSelection?.()) return true;
  } catch { /* 무시 */ }
  return false;
}

function fire(type: string, x: number, y: number, target: EventTarget, buttons: number, detail = 1): void {
  const ev = new MouseEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: window,
    clientX: x, clientY: y, screenX: x, screenY: y,
    button: 0, buttons, detail,
  });
  target.dispatchEvent(ev);
}

export function installIosTouchBridge(host: BridgeHost): void {
  if (!isTouchApp()) return; // iPad 와 갤럭시탭
  const sc = document.getElementById('scroll-container');
  if (!sc) return;
  let active = false;
  let id = -1;
  let target: EventTarget | null = null;
  let lastX = 0;
  let lastY = 0;

  sc.addEventListener('touchstart', (e: TouchEvent) => {
    if (e.touches.length !== 1) { active = false; return; }
    const ih = host.getInputHandler();
    if (!wantsBridge(ih)) return;
    const t = e.touches[0];
    // 스크롤 막대·화면 밖 요소가 아닌 쪽(캔버스) 위에서만
    const el = document.elementFromPoint(t.clientX, t.clientY);
    if (!el || !sc.contains(el)) return;
    e.preventDefault();
    active = true;
    id = t.identifier;
    target = el;
    lastX = t.clientX;
    lastY = t.clientY;
    fire('mousedown', lastX, lastY, el, 1);
  }, { passive: false });

  sc.addEventListener('touchmove', (e: TouchEvent) => {
    if (!active) return;
    const t = Array.from(e.changedTouches).find((c) => c.identifier === id);
    if (!t) return;
    e.preventDefault();
    lastX = t.clientX;
    lastY = t.clientY;
    const el = document.elementFromPoint(lastX, lastY) ?? target ?? document;
    fire('mousemove', lastX, lastY, el, 1);
  }, { passive: false });

  const end = (e: TouchEvent) => {
    if (!active) return;
    const t = Array.from(e.changedTouches).find((c) => c.identifier === id);
    if (!t) return;
    e.preventDefault();
    active = false;
    const el = document.elementFromPoint(t.clientX, t.clientY) ?? target ?? document;
    fire('mouseup', t.clientX, t.clientY, el, 0);
    if (e.type === 'touchend') fire('click', t.clientX, t.clientY, el, 0);
    target = null;
  };
  sc.addEventListener('touchend', end, { passive: false });
  sc.addEventListener('touchcancel', end, { passive: false });
}

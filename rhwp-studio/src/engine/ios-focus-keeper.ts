/**
 * iPad 수정판(fix28): 매직 키보드 입력이 끊기지 않게 편집 입력칸의 초점을 지킨다.
 *
 * 실기기(fix27): 「끌어서 이동」 막대가 떠 있을 때 메뉴 위 빈 여백을 누르면 막대는 사라지지만,
 * 그 뒤로 매직 키보드가 먹지 않았다(손가락으로 캐럿은 옮겨짐). 빈 곳을 누르면 iPad 사파리가
 * 편집 입력칸(contentEditable)의 초점을 거두고, 그 뒤 화면을 눌러 다시 초점을 줘도 하드웨어
 * 키 입력이 입력칸으로 돌아오지 않는 일이 있다.
 *
 *  1. 편집 중에 메뉴줄·도구 상자·상태 막대 같은 빈 곳을 눌러도 초점을 빼앗기지 않게 한다
 *     (그 자리의 누름 기본 동작만 막는다 — 단추·메뉴의 눌림은 그대로).
 *  2. 문서 화면을 한 번 눌렀다 떼면(스크롤 아님) 입력칸에 초점을 다시 준다. 손가락을 뗄 때가
 *     iPad 가 초점 주기를 가장 확실하게 허락하는 때다.
 *  3. 그래도 초점이 없는 채로 키가 들어오면(키가 문서 전체로 감) 입력칸에 초점을 주고 그 키를
 *     편집기로 넘긴다 — 화살표·지우기·줄바꿈 등은 그대로 처리되고, 영문·숫자 글자는 넣는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { isTouchApp } from '../core/app-platform';

interface KeeperHost {
  getInputHandler(): any;
}

const TYPING = 'input, textarea, select, option, [contenteditable="true"], [contenteditable=""]';
/** 이 안을 누를 때는 손대지 않는다(제 나름의 누름 처리·글 고르기가 있는 곳). */
const HANDS_OFF = '#scroll-container, #rhwp-ref-pane, .modal-overlay, .dialog-overlay, [role="dialog"], #rhwp-cursor-pad, a[href], label';

function editorEl(ih: any): HTMLElement | null {
  const el = ih?.textarea as HTMLElement | undefined;
  return el && el.isConnected ? el : null;
}

function overlayOpen(): boolean {
  return !!document.querySelector('.modal-overlay, .dialog-overlay, [role="dialog"]:not([hidden]), .menu-item.open');
}

function nothingFocused(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || a === document.documentElement;
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'Unidentified', 'Process', 'Dead']);

export function installIosFocusKeeper(host: KeeperHost): void {
  if (!isTouchApp()) return; // iPad 와 갤럭시탭

  // 1. 편집 중 빈 곳 누름으로 초점을 잃지 않게
  document.addEventListener('mousedown', (e) => {
    const ih = host.getInputHandler();
    const ed = editorEl(ih);
    if (!ed || document.activeElement !== ed) return;
    const t = e.target as HTMLElement | null;
    if (!t || !(t instanceof Element)) return;
    if (t.closest(TYPING) || t.closest(HANDS_OFF)) return;
    e.preventDefault();
  }, true);

  // 2. 문서 화면을 톡 누르고 떼면 초점을 다시 준다
  const sc = document.getElementById('scroll-container');
  let start: { x: number; y: number; t: number } | null = null;
  sc?.addEventListener('touchstart', (e) => {
    start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
  }, { passive: true, capture: true });
  sc?.addEventListener('touchend', (e) => {
    const s = start;
    start = null;
    if (!s || e.changedTouches.length !== 1) return;
    const c = e.changedTouches[0];
    if (Math.abs(c.clientX - s.x) > 10 || Math.abs(c.clientY - s.y) > 10 || Date.now() - s.t > 600) return;
    const ih = host.getInputHandler();
    const ed = editorEl(ih);
    if (!ed || overlayOpen() || document.activeElement === ed) return;
    try { ed.focus({ preventScroll: true }); } catch { ed.focus(); }
  }, { passive: true, capture: true });

  // 3. 초점 없이 들어온 키를 살린다
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.isComposing) return;
    if (MODIFIERS.has(e.key)) return;
    if (!nothingFocused() || overlayOpen()) return;
    const ih = host.getInputHandler();
    const ed = editorEl(ih);
    if (!ed) return;
    try { ed.focus({ preventScroll: true }); } catch { ed.focus(); }
    if (document.activeElement !== ed) return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.altKey;
    if (printable) {
      // 한글 자모는 초점만 돌려 두면 뒤이어 앱의 한글 조합기가 넣는다(ios-hangul-typer.ts).
      if (/[ᄀ-ᇿ㄰-㆏가-힣]/.test(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      document.execCommand('insertText', false, e.key);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    ed.dispatchEvent(new KeyboardEvent('keydown', {
      key: e.key, code: e.code, keyCode: e.keyCode, which: e.which,
      shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: false,
      repeat: e.repeat, location: e.location, bubbles: true, cancelable: true, composed: true,
    } as KeyboardEventInit));
  }, true);
}

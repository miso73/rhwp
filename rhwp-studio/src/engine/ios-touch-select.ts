/**
 * [수정판 fix55] iPad: 손가락으로 본문 글 선택하기.
 *
 * 편집기의 글 선택은 마우스를 누른 채 끄는 방식이라 손가락으로는 화면만 밀렸다. 다음을 더한다.
 *  - 두 번 톡톡: 그 낱말(어절), 세 번 톡톡: 그 문단
 *  - 길게 누르기: 그 낱말을 고르고, 떼지 않고 끌면 그 자리까지 넓힌다
 *  - 고른 글의 양 끝 손잡이를 끌어 범위를 고치고, 위에 뜨는 막대에서 복사·오려 두기·붙이기를 한다
 * 짧게 누르기(캐럿 옮기기), 밀기(스크롤), 두 손가락, 그림·표 개체 끌기는 그대로 둔다.
 * 갤럭시탭과 PC, 마우스·트랙패드에서는 아무것도 하지 않는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { isIosApp } from '../core/app-platform';
import { sameFlow, wordRange } from './touch-word';

const HOLD_MS = 420;
const TAP_MS = 350;
const MOVE_PX = 10;
const NEAR_PX = 30;
const EDGE_PX = 36;
const WINDOW = 60;

interface Host { getInputHandler(): any; run(commandId: string): void }

function paragraph(ih: any, p: any): { length: number; read(start: number, count: number): string } {
  const w = ih.wasm;
  if (p.parentParaIndex === undefined) {
    return {
      length: w.getParagraphLength(p.sectionIndex, p.paragraphIndex),
      read: (s, n) => w.getTextRange(p.sectionIndex, p.paragraphIndex, s, n),
    };
  }
  if (p.cellPath?.length) {
    const path = JSON.stringify(p.cellPath);
    return {
      length: w.getCellParagraphLengthByPath(p.sectionIndex, p.parentParaIndex, path),
      read: (s, n) => w.getTextInCellByPath(p.sectionIndex, p.parentParaIndex, path, s, n),
    };
  }
  return {
    length: w.getCellParagraphLength(p.sectionIndex, p.parentParaIndex, p.controlIndex, p.cellIndex, p.cellParaIndex),
    read: (s, n) => w.getTextInCell(p.sectionIndex, p.parentParaIndex, p.controlIndex, p.cellIndex, p.cellParaIndex, s, n),
  };
}

export function installIosTouchSelect(host: Host): void {
  if (!isIosApp()) return;
  const sc = document.getElementById('scroll-container');
  if (!sc) return;

  // ── 고르기 ──
  /** 글을 고를 수 있는 상태인가. 머리말·각주 편집, 개체·칸 선택, 끌어서 넣기 중에는 원래 동작에 맡긴다. */
  const usable = (ih: any): boolean => {
    if (!ih?.active || ih.imagePlacementMode || ih.textboxPlacementMode || ih.connectorDrawingMode || ih.polygonDrawingMode) return false;
    const c = ih.cursor;
    return !(c.isInHeaderFooter?.() || c.isInFootnote?.() || c.isInCellSelectionMode?.()
      || c.isInPictureObjectSelection?.() || c.isInTableObjectSelection?.());
  };
  const hitAt = (ih: any, x: number, y: number): any => {
    const p = ih.pagePointFromClientPoint(x, y);
    if (!p) return null;
    try { if (ih.wasm.hitTestHeaderFooter(p.pageIdx, p.pageX, p.pageY)?.hit) return null; } catch { /* 본문으로 본다 */ }
    try { if (ih.findPictureAtClick?.(p.pageIdx, p.pageX, p.pageY)) return null; } catch { /* 본문으로 본다 */ }
    return ih.hitTestFromClientPoint(x, y);
  };
  const select = (ih: any, anchor: any, focus: any) => {
    const c = ih.cursor;
    c.clearSelection();
    c.moveTo(anchor);
    c.setAnchor();
    c.moveTo(focus);
    c.resetPreferredX();
    ih.updateCaretNoScroll();
  };
  const bare = ({ cursorRect: _r, ...p }: any) => p;
  /** 낱말(또는 문단 전체)의 양 끝. 글이 없으면 null. */
  const span = (ih: any, hit: any, whole: boolean): { start: any; end: any } | null => {
    try {
      const para = paragraph(ih, hit);
      if (whole) return para.length ? { start: { ...bare(hit), charOffset: 0 }, end: { ...bare(hit), charOffset: para.length } } : null;
      const from = Math.max(0, hit.charOffset - WINDOW);
      const r = wordRange(para.read(from, Math.min(para.length - from, WINDOW * 2)), hit.charOffset - from);
      return r && { start: { ...bare(hit), charOffset: from + r[0] }, end: { ...bare(hit), charOffset: from + r[1] } };
    } catch { return null; }
  };
  const before = (a: any, b: any): boolean => {
    const key = (p: any) => (p.parentParaIndex === undefined ? p.paragraphIndex
      : p.cellPath?.length ? p.cellPath[p.cellPath.length - 1].cellParaIndex : p.cellParaIndex) ?? 0;
    return key(a) !== key(b) ? key(a) < key(b) : a.charOffset < b.charOffset;
  };

  // ── 끌기 ── (낱말에서 넓히기와 손잡이가 함께 쓴다)
  let drag: { id: number; start: any; end: any; dx: number; dy: number; x: number; y: number } | null = null;
  let scroller: ReturnType<typeof setInterval> | null = null;
  const floor = () => {
    const r = sc.getBoundingClientRect();
    const kb = document.querySelector('#rhwp-appkbd.on')?.getBoundingClientRect();
    return kb && kb.top > r.top + 120 ? Math.min(r.bottom, kb.top) : r.bottom;
  };
  const extend = () => {
    const ih = host.getInputHandler();
    if (!drag || !ih) return;
    const hit = hitAt(ih, drag.x + drag.dx, drag.y + drag.dy);
    if (!hit || !sameFlow(hit, drag.start)) return;
    if (before(hit, drag.start)) select(ih, drag.end, bare(hit));
    else if (before(drag.end, hit)) select(ih, drag.start, bare(hit));
    else if (drag.start.charOffset !== drag.end.charOffset || before(drag.start, drag.end)) select(ih, drag.start, drag.end);
  };
  const beginDrag = (d: NonNullable<typeof drag>) => {
    drag = d;
    scroller = setInterval(() => {
      if (!drag) return;
      const top = sc.getBoundingClientRect().top;
      const step = drag.y < top + EDGE_PX ? -14 : drag.y > floor() - EDGE_PX ? 14 : 0;
      if (step) { sc.scrollTop += step; extend(); }
    }, 30);
    paint();
  };
  const endDrag = () => {
    drag = null;
    if (scroller) clearInterval(scroller);
    scroller = null;
    settle();
  };
  /** 고르기를 마친 뒤 입력칸을 새 자리에 맞추고 초점을 준다. */
  const settle = () => {
    const ih = host.getInputHandler();
    ih?.resetIosInputSession?.();
    try { ih?.textarea?.focus({ preventScroll: true }); } catch { /* 무시 */ }
    paint();
  };

  let press: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout>; held: boolean } | null = null;
  let tap = { t: 0, x: 0, y: 0, n: 0 };
  const cancelPress = () => { if (press) clearTimeout(press.timer); press = null; };
  const onPage = (e: TouchEvent) => Array.from(e.touches).filter((t) => sc.contains(t.target as Node)).length;
  const find = (e: TouchEvent, id: number) => Array.from(e.changedTouches).find((t) => t.identifier === id);

  sc.addEventListener('touchstart', (e) => {
    pasteOnly = false;
    // 아이패드를 쥔 손가락이 키보드나 화면 가장자리에 닿아 있을 수 있어, 문서 위의 손가락만 센다.
    if (onPage(e) !== 1) { cancelPress(); if (drag) endDrag(); return; }
    if (!usable(host.getInputHandler()) || !(e.target as Element | null)?.closest?.('#scroll-content')) return;
    const t = e.changedTouches[0];
    cancelPress();
    press = {
      id: t.identifier, x: t.clientX, y: t.clientY, held: false,
      timer: setTimeout(() => {
        const ih = host.getInputHandler();
        const p = press;
        if (!p || !usable(ih)) return;
        const hit = hitAt(ih, p.x, p.y);
        if (!hit) return;
        p.held = true;
        const w = span(ih, hit, false);
        if (w) {
          select(ih, w.start, w.end);
          beginDrag({ id: p.id, ...w, dx: 0, dy: 0, x: p.x, y: p.y });
        } else {
          // 빈 줄: 캐럿만 옮기고 붙이기 막대를 띄운다.
          ih.cursor.clearSelection();
          ih.cursor.moveToHit(hit);
          ih.updateCaretNoScroll();
          pasteOnly = true;
        }
      }, HOLD_MS),
    };
  }, { passive: true });

  sc.addEventListener('touchmove', (e) => {
    if (drag) {
      const t = find(e, drag.id);
      if (!t) return;
      e.preventDefault();
      drag.x = t.clientX;
      drag.y = t.clientY;
      extend();
      return;
    }
    const t = press && find(e, press.id);
    if (!press || !t) return;
    if (press.held) { e.preventDefault(); return; }
    if (Math.hypot(t.clientX - press.x, t.clientY - press.y) > MOVE_PX) { cancelPress(); tap.n = 0; }
  }, { passive: false });

  const onEnd = (e: TouchEvent) => {
    const p = press;
    if (!p || !find(e, p.id)) return;
    cancelPress();
    if (p.held) {
      // 이어지는 가짜 마우스 누름이 고른 글을 풀지 않게 한다.
      e.preventDefault();
      if (drag) endDrag(); else settle();
      tap.n = 0;
      return;
    }
    if (e.type === 'touchend' && tapped(p)) e.preventDefault();
  };
  /** 짧게 눌렀다 뗀 자리. 두 번째면 낱말, 세 번째면 문단을 고르고 true. */
  const tapped = (p: { x: number; y: number }): boolean => {
    const now = Date.now();
    const near = now - tap.t < TAP_MS && Math.hypot(p.x - tap.x, p.y - tap.y) < NEAR_PX;
    tap = { t: now, x: p.x, y: p.y, n: near ? tap.n + 1 : 1 };
    if (tap.n < 2) return false;
    const ih = host.getInputHandler();
    const hit = usable(ih) ? hitAt(ih, p.x, p.y) : null;
    const w = hit && span(ih, hit, tap.n >= 3);
    if (!w) return false;
    select(ih, w.start, w.end);
    settle();
    return true;
  };
  sc.addEventListener('touchend', onEnd, { passive: false });
  sc.addEventListener('touchcancel', onEnd, { passive: false });

  // ── 손잡이와 막대 ──
  const style = document.createElement('style');
  style.textContent = `
.rhwp-sel-knob,#rhwp-sel-bar{position:fixed;display:none;z-index:890;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.rhwp-sel-knob{width:68px;height:68px;margin:-34px 0 0 -34px}
.rhwp-sel-knob::after{content:'';position:absolute;left:25px;top:25px;width:18px;height:18px;border-radius:50%;background:#1a73e8;border:2px solid #fff;box-sizing:border-box;box-shadow:0 1px 4px rgba(0,0,0,.35)}
#rhwp-sel-bar{border-radius:10px;background:#2c2c30;color:#fff;font:15px system-ui,-apple-system,sans-serif;box-shadow:0 3px 14px rgba(0,0,0,.35);overflow:hidden}
#rhwp-sel-bar>div{padding:11px 15px;white-space:nowrap;border-left:1px solid rgba(255,255,255,.14)}
#rhwp-sel-bar>div:first-child{border-left:0}
#rhwp-sel-bar>div:active{background:#0a84ff}`;
  document.head.appendChild(style);
  const knobs = [0, 1].map((i) => {
    const k = document.createElement('div');
    k.className = `rhwp-sel-knob${i ? '' : ' start'}`;
    document.body.appendChild(k);
    return k;
  });
  const bar = document.createElement('div');
  bar.id = 'rhwp-sel-bar';
  const items: [string, string, boolean][] = [
    ['edit:copy', '복사', true], ['edit:cut', '오려 두기', true], ['edit:paste', '붙이기', false], ['edit:select-all', '모두 선택', false],
  ];
  const cells = items.map(([id, label]) => {
    const b = document.createElement('div');
    b.textContent = label;
    b.setAttribute('role', 'button');
    // 클립보드는 손가락을 뗀 때에만 쓸 수 있다.
    b.addEventListener('pointerup', () => { pasteOnly = false; host.run(id); paint(); });
    bar.appendChild(b);
    return b;
  });
  document.body.appendChild(bar);
  const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); };
  for (const type of ['touchstart', 'touchmove', 'mousedown']) bar.addEventListener(type, stop, { passive: false });

  /** 화면에 보이는 두 점의 가운데. */
  const dots: ([number, number] | null)[] = [null, null];
  let byTouch = false;
  let pasteOnly = false;
  let queued = false;
  window.addEventListener('pointerdown', (e) => { byTouch = e.pointerType === 'touch'; paint(); }, true);

  /** 화면에 그려진 고른 글의 첫 칸과 끝 칸. */
  const ends = (): { first: DOMRect; last: DOMRect } | null => {
    const ih = host.getInputHandler();
    if (!ih?.cursor?.getSelection?.() || !usable(ih)) return null;
    const rects = Array.from(sc.querySelectorAll<HTMLElement>('.selection-layer .selection-highlight'))
      .filter((d) => d.style.display !== 'none').map((d) => d.getBoundingClientRect()).filter((r) => r.width > 0);
    return rects.length ? { first: rects[0], last: rects[rects.length - 1] } : null;
  };
  const draw = () => {
    queued = false;
    const e = byTouch ? ends() : null;
    const view = sc.getBoundingClientRect();
    const low = floor();
    const inside = (y: number) => y > view.top && y < low;
    const spots = e ? [[e.first.left, e.first.top], [e.last.right, e.last.bottom]] : [];
    knobs.forEach((k, i) => {
      const s = spots[i];
      const show = !!s && inside(s[1] + (i ? -2 : 2));
      dots[i] = show ? [s[0], s[1] + (i ? 9 : -9)] : null;
      // 끄는 동안에는 잡은 점이 가려져도 없애지 않는다 — 없애면 iPad 가 손가락을 놓친다.
      if (!show && drag) { k.style.opacity = '0'; return; }
      k.style.opacity = '1';
      k.style.display = show ? 'block' : 'none';
      if (show) { k.style.left = `${s[0]}px`; k.style.top = `${s[1] + (i ? 9 : -9)}px`; }
    });
    const caret = pasteOnly && byTouch ? sc.querySelector('.caret')?.getBoundingClientRect() : null;
    const box = e ? { top: e.first.top, bottom: e.last.bottom, x: (e.first.left + e.last.right) / 2 }
      : caret?.height ? { top: caret.top, bottom: caret.bottom, x: caret.left } : null;
    if (!box || drag || box.bottom < view.top || box.top > low) { bar.style.display = 'none'; return; }
    cells.forEach((c, i) => { c.style.display = !e && items[i][2] ? 'none' : ''; });
    bar.style.display = 'flex';
    const h = bar.offsetHeight;
    const w = bar.offsetWidth;
    const above = box.top - h - 34;
    const below = box.bottom + 34;
    const y = above > view.top ? above : below + h < low ? below : Math.max(view.top + 6, (view.top + low - h) / 2);
    bar.style.top = `${y}px`;
    bar.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, box.x - w / 2))}px`;
  };
  function paint(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(draw);
  }
  sc.addEventListener('scroll', paint, { passive: true });
  window.addEventListener('resize', paint);
  const content = document.getElementById('scroll-content');
  if (content) {
    new MutationObserver((list) => {
      if (list.some((m) => (m.target as Element).closest?.('.selection-layer') || (m.target as Element).classList?.contains('caret'))) paint();
    }).observe(content, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  }

  // 손가락은 점보다 훨씬 굵어 점의 위아래·옆을 짚기 쉽다. 점 둘레를 넓게 받고, 두 점 가운데 가까운 쪽을 잡는다.
  // 움직이기 전에는 누름으로 보아, 글 위에 겹친 자리에서도 톡톡과 캐럿 옮기기가 그대로 된다.
  let grab: { id: number; x: number; y: number } | null = null;
  const startGrab = (t: Touch) => {
    const ih = host.getInputHandler();
    const sel = ih?.cursor?.getSelectionOrdered?.();
    const spot = ends();
    if (!grab || !sel || !spot) return;
    const far = dots.map((d) => (d ? Math.hypot(d[0] - grab!.x, d[1] - grab!.y) : Infinity));
    const i = far[1] <= far[0] ? 1 : 0;
    const r = i ? spot.last : spot.first;
    const fixed = bare(i ? sel.start : sel.end);
    // 손가락이 아니라 고른 글의 끝을 기준으로 옮긴다 — 잡는 순간 범위가 튀지 않는다.
    beginDrag({
      id: t.identifier, start: fixed, end: fixed, x: grab.x, y: grab.y,
      dx: (i ? r.right - 1 : r.left + 1) - grab.x, dy: r.top + r.height / 2 - grab.y,
    });
  };
  const onGrabMove = (e: TouchEvent) => {
    const t = grab && find(e, grab.id);
    if (!grab || !t) return;
    if (e.cancelable) e.preventDefault();
    if (!drag) {
      if (Math.hypot(t.clientX - grab.x, t.clientY - grab.y) < 4) return;
      startGrab(t);
      if (!drag) return;
    }
    drag.x = t.clientX;
    drag.y = t.clientY;
    extend();
  };
  const onGrabEnd = (e: TouchEvent) => {
    const g = grab;
    if (!g || !find(e, g.id)) return;
    if (e.cancelable) e.preventDefault();
    grab = null;
    if (drag) { endDrag(); tap.n = 0; return; }
    if (e.type !== 'touchend' || tapped(g)) return;
    const ih = host.getInputHandler();
    const hit = usable(ih) ? hitAt(ih, g.x, g.y) : null;
    if (!hit) return;
    ih.cursor.clearSelection();
    ih.cursor.moveToHit(hit);
    ih.cursor.resetPreferredX();
    ih.updateCaretNoScroll();
    settle();
  };
  for (const k of knobs) {
    k.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (grab || drag) return;
      const t = e.changedTouches[0];
      grab = { id: t.identifier, x: t.clientX, y: t.clientY };
    }, { passive: false });
    k.addEventListener('touchmove', onGrabMove, { passive: false });
    k.addEventListener('touchend', onGrabEnd, { passive: false });
    k.addEventListener('touchcancel', onGrabEnd, { passive: false });
  }
}

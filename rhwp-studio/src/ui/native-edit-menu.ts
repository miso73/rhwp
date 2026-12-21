/**
 * [iPad fix35] iPad 에서 트랙패드 두 손가락 누르기(보조 클릭)를 하면, 글 입력칸에 초점이 있는 한
 * iPadOS 가 자기 편집 메뉴(검정 바탕: 붙여넣기·선택·전체 선택·자동 완성·포맷·Siri)를 띄운다.
 * 앱의 오른쪽 단추 메뉴와 겹치므로, 앱 메뉴를 여는 동안 입력칸 초점을 잠시 풀어(첫 응답자 해제)
 * 시스템 메뉴가 뜨지 않게 하고, 앱 메뉴를 닫을 때 초점을 되돌린다.
 */

interface FocusableLike {
  isContentEditable?: boolean;
  tagName?: string;
  isConnected?: boolean;
  blur(): void;
  focus(options?: { preventScroll?: boolean }): void;
}

interface DocumentLike {
  activeElement: unknown;
  body?: unknown;
  documentElement?: { classList?: { contains(name: string): boolean } };
  getSelection?: () => { removeAllRanges(): void } | null;
}

function isTextEntry(el: FocusableLike | null): el is FocusableLike {
  if (!el || typeof el.blur !== 'function') return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'TEXTAREA' || tag === 'INPUT';
}

/**
 * iOS 이고 글 입력칸에 초점이 있으면 초점을 풀고, 되돌리는 함수를 돌려준다. 아니면 null.
 * 되돌리기는 그 사이 다른 칸(대화상자 입력 등)이 초점을 가져갔으면 건드리지 않는다.
 */
export function suppressNativeEditMenu(doc: DocumentLike = document as unknown as DocumentLike): (() => void) | null {
  if (!doc.documentElement?.classList?.contains('rhwp-ios')) return null;
  const active = doc.activeElement as FocusableLike | null;
  if (!isTextEntry(active)) return null;
  try { doc.getSelection?.()?.removeAllRanges(); } catch { /* 선택 해제 실패는 무시 */ }
  active.blur();
  return () => {
    const now = doc.activeElement;
    if (now && now !== doc.body) return;
    if (active.isConnected === false) return;
    try { active.focus({ preventScroll: true }); } catch { /* 되돌리기 실패는 무시 */ }
  };
}

/**
 * [iPad fix47] 앱 메뉴를 연 뒤(contextmenu 이벤트)에 초점을 풀면 이미 늦을 때가 있다: iPadOS 는
 * 보조 클릭을 누르는 순간 입력칸에 초점이 있으면 편집 메뉴를 준비한다. 그래서 보조 단추를
 * **누르는 순간(pointerdown/mousedown, button 2)** 초점을 먼저 풀어 두고, 이어서 앱 메뉴가 열리면
 * 그 되돌리기를 넘겨받는다. 앱 메뉴가 열리지 않으면 잠시 뒤 초점을 되돌린다.
 */
let earlyRestore: (() => void) | null = null;
let earlyTimer: ReturnType<typeof setTimeout> | null = null;
let guardInstalled = false;

export function installSecondaryClickGuard(doc: Document = document): void {
  if (guardInstalled) return;
  guardInstalled = true;
  const onDown = (e: MouseEvent) => {
    if (e.button !== 2) return;
    const restore = suppressNativeEditMenu(doc as unknown as DocumentLike);
    if (!restore) return;
    earlyRestore = restore;
    if (earlyTimer) clearTimeout(earlyTimer);
    earlyTimer = setTimeout(() => {
      earlyTimer = null;
      const r = earlyRestore;
      earlyRestore = null;
      r?.();
    }, 1500);
  };
  doc.addEventListener('pointerdown', onDown as EventListener, true);
  doc.addEventListener('mousedown', onDown as EventListener, true);
}

/** 보조 클릭에서 미리 풀어 둔 초점의 되돌리기를 넘겨받는다(앱 메뉴를 닫을 때 쓴다). */
export function takeEarlySuppression(): (() => void) | null {
  if (earlyTimer) { clearTimeout(earlyTimer); earlyTimer = null; }
  const r = earlyRestore;
  earlyRestore = null;
  return r;
}

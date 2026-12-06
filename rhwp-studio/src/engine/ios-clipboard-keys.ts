/**
 * [#9804 후속] iPad 하드웨어 키보드의 Ctrl+C / Ctrl+X / Ctrl+V / Ctrl+Z(되돌리기) / Ctrl+Y·Ctrl+Shift+Z(다시 실행).
 *
 * iPadOS 사파리는 ⌘C·⌘V에만 브라우저 복사·붙이기(copy/paste 이벤트)를 일으키고 Ctrl 조합에는
 * 아무것도 하지 않는다. 또 한글 입력 상태에서는 e.key 가 'ㅊ'·'ㅍ'으로 와서 'c'·'v'를 찾는
 * 기존 처리도 지나친다. 그래서 iPad에서는 자판 위치(e.code)로 Ctrl+C/X/V를 직접 받아
 * 편집기의 복사·잘라내기·붙이기 경로(onCopy / onCut / onPaste)에 가짜 클립보드 이벤트로 넘긴다.
 *
 *  - 복사·잘라내기: 편집기가 담은 글(text/plain·text/html)을 시스템 클립보드에 쓰고 앱 안에도 기억한다.
 *  - 붙이기: 시스템 클립보드를 읽어 붙인다. 같은 사이트가 쓴 내용이면 사파리가 '붙여넣기' 풍선 없이
 *    바로 준다. 읽기가 막히면 앱 안에서 마지막으로 복사한 글을 붙인다.
 *  - ⌘ 조합은 사파리 기본 동작이 이미 되므로 건드리지 않는다.
 */

interface AppClip { text: string; html: string }

let appClip: AppClip | null = null;

/** 앱 안 붙이기 예비용으로 마지막 복사 글을 기억한다(참고 창 복사도 여기에 남긴다). */
export function rememberAppCopy(text: string, html = ''): void {
  if (text || html) appClip = { text, html };
}

interface ClipHost {
  getInputHandler(): any;
  /** 편집 명령 실행(되돌리기·다시 실행) */
  dispatch(commandId: string): void;
  toast(text: string, ms?: number): void;
}

function fakeClipboardEvent(store: Record<string, string>): ClipboardEvent {
  const clipboardData = {
    setData: (type: string, value: string) => { store[type] = value; },
    getData: (type: string) => store[type] ?? '',
    clearData: () => { for (const k of Object.keys(store)) delete store[k]; },
    get types() { return Object.keys(store); },
    items: [] as unknown[],
    files: [] as unknown[],
  };
  return { clipboardData, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} } as unknown as ClipboardEvent;
}

async function writeSystemClipboard(text: string, html: string): Promise<void> {
  try {
    if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
      return;
    }
    await navigator.clipboard?.writeText(text);
  } catch {
    try { await navigator.clipboard?.writeText(text); } catch { /* 앱 안 붙이기용으로는 남아 있다 */ }
  }
}

async function readSystemClipboard(): Promise<AppClip | null> {
  const nav = navigator.clipboard;
  if (!nav) return null;
  try {
    if (nav.read) {
      const items = await nav.read();
      let text = '';
      let html = '';
      for (const item of items) {
        if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
        if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
      }
      if (text || html) return { text, html };
    }
  } catch { /* readText 로 다시 시도 */ }
  try {
    const text = await nav.readText();
    return text ? { text, html: '' } : null;
  } catch {
    return null;
  }
}

/** 편집 입력칸(또는 편집 화면)에 초점이 있을 때만 받는다 — 다른 입력칸·대화상자·참고 창은 제외. */
function targetsEditor(ih: any, e: KeyboardEvent): boolean {
  const t = (e.target as HTMLElement | null) ?? null;
  if (t?.closest?.('#rhwp-ref-pane, .modal-overlay, .dialog-overlay, [role="dialog"]')) return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return true;
  if (ih?.textarea && active === ih.textarea) return true;
  if (active.closest?.('#scroll-container')) return true;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return false;
  return true;
}

function paneHasSelection(): boolean {
  const sel = window.getSelection();
  const pane = document.getElementById('rhwp-ref-pane');
  return !!(pane && sel && !sel.isCollapsed && sel.rangeCount > 0 && pane.contains(sel.anchorNode));
}

export function installIosClipboardKeys(host: ClipHost): void {
  if (!document.documentElement.classList.contains('rhwp-ios')) return;
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;
    // 되돌리기·다시 실행: 한글 상태에서는 e.key 가 'ㅋ'·'ㅛ'로 온다.
    if (code === 'KeyZ' || code === 'KeyY') {
      const ih0 = host.getInputHandler();
      if (!ih0 || !targetsEditor(ih0, e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      host.dispatch(code === 'KeyY' || e.shiftKey ? 'edit:redo' : 'edit:undo');
      return;
    }
    if (e.shiftKey) return;
    if (code !== 'KeyC' && code !== 'KeyX' && code !== 'KeyV') return;
    // 참고 창에서 고른 글의 복사는 참고 창이 맡는다.
    if (code === 'KeyC' && paneHasSelection()) return;
    const ih = host.getInputHandler();
    if (!ih || !targetsEditor(ih, e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (code === 'KeyV') { void paste(ih, host); return; }
    copyOrCut(ih, code === 'KeyX');
  }, true);
}

export function copyOrCut(ih: any, cut: boolean): void {
  // 그림·표 개체 선택은 편집기의 개체 복사·잘라내기 명령을 그대로 쓴다.
  if (ih.cursor?.isInPictureObjectSelection?.() || ih.cursor?.isInTableObjectSelection?.()) {
    if (cut) ih.performCut?.(); else ih.performCopy?.();
    return;
  }
  const store: Record<string, string> = {};
  const ev = fakeClipboardEvent(store);
  if (cut) ih.onCut?.(ev); else ih.onCopy?.(ev);
  const text = store['text/plain'] ?? '';
  const html = store['text/html'] ?? '';
  if (!text && !html) return;
  rememberAppCopy(text, html);
  void writeSystemClipboard(text, html);
}

export async function paste(ih: any, host: Pick<ClipHost, 'toast'>): Promise<void> {
  let clip = await readSystemClipboard();
  if (!clip) clip = appClip;
  if (!clip) {
    host.toast('붙일 내용이 없습니다. 먼저 복사(Ctrl+C)하세요.', 2500);
    return;
  }
  const store: Record<string, string> = {};
  if (clip.text) store['text/plain'] = clip.text;
  if (clip.html) store['text/html'] = clip.html;
  ih.focusTextarea?.();
  ih.onPaste?.(fakeClipboardEvent(store));
}

/** 아이패드 홈 화면 앱인가 — 오려두기·복사·붙이기 명령을 아이패드용 경로로 보낼지 정한다. */
export function isIosApp(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('rhwp-ios');
}

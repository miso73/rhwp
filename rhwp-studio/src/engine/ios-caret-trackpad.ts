/**
 * [#9804 후속] iOS 가상 키보드 스페이스바 트랙패드로 문서 캐럿 옮기기 — "문단 거울" 방식.
 *
 * iPad/iPhone 에서 스페이스바를 길게 눌러 끌면 iOS 는 포커스된 입력칸 안의 네이티브 캐럿을
 * 옮긴다. 입력칸(contentEditable div)에 문서의 실제 문단 글자를 그대로 깔아 두고(거울),
 * 네이티브 캐럿이 놓인 자리(몇째 문단 몇째 글자)로 문서 캐럿을 곧바로 옮긴다.
 *
 * 앞선 방식(빈칸 글자를 깔고 움직인 칸 수를 세기)은 iOS 가 캐럿을 끝으로 옮기거나
 * 제스처 도중 입력칸을 다시 깔 때 칸 수가 어긋나 캐럿이 엉뚱한 곳으로 가고 화면이 떨렸다.
 * 거울 방식은 위치를 그대로 옮기므로 누적 오차가 없고, 제스처 도중에는 입력칸을 건드리지 않는다.
 *
 * 입력칸은 문서 캐럿 자리에 겹쳐 두고 글자 크기·줄 간격·폭을 문서 화면에 맞춘다.
 * 그래서 iOS 가 그리는 떠 있는 커서도 문서 위에서 비슷한 자리를 지난다. 글자는 투명하다.
 *
 * 머리말·꼬리말·각주·표 안에서는 거울을 깔지 않는다(그곳의 입력은 예전처럼 동작).
 */

/** 거울에 담는 문단 수(캐럿 문단 앞뒤로). */
const WINDOW_PARAS = 12;
/** 포커스·거울 재배치 직후 브라우저가 캐럿을 옮기는 것은 트랙패드로 보지 않는다(ms). */
const SETTLE_GUARD_MS = 300;
/** 글자 입력 직후의 캐럿 변화는 입력 때문이다(ms). */
const INPUT_GUARD_MS = 150;
/** 트랙패드가 멈춘 뒤, 거울 끝 가까이 왔으면 다시 깔기까지 기다리는 시간(ms). */
const IDLE_REMIRROR_MS = 800;
/** 10pt 본문 기준 화면 글자 크기(px, 배율 1). */
const DOC_FONT_PX = 10 * 96 / 72;
/** 한 번의 캐럿 변화로 이만큼 넘게 문단을 건너뛰면 한 번은 믿지 않는다(실기기에서 본 헛이동). */
const MAX_PARA_JUMP = 2;

export interface BodyCaret { sec: number; para: number; offset: number }

export interface IosTrackpadHost {
  isComposing(): boolean;
  /** 본문 문단의 캐럿(표·머리말·꼬리말·각주면 null). */
  getBodyCaret(): BodyCaret | null;
  paragraphCount(sec: number): number;
  paragraphText(sec: number, para: number): string;
  /** 트랙패드 이동 — 입력 세션을 부드럽게 끝내고 문서 캐럿을 옮긴다. */
  moveCaretTo(sec: number, para: number, offset: number): void;
  /** 거울을 새로 깔았다 — 입력 세션 기준 텍스트로 쓴다. */
  onMirrored(content: string): void;
  getZoom(): number;
  /** 본문 폭(px, 배율 1). 모르면 null. */
  getBodyWidth(): number | null;
  /** 화면의 문서 캐럿 사각형(뷰포트 좌표). */
  getCaretClientRect(): DOMRect | null;
}

/** 진단 표시(?debug=1)용 상태. */
export const trackpadDebug = { moves: 0, ignored: 0, last: '', zoom: 0, mirrors: 0 };

/** 스칼라(코드포인트) 오프셋 → UTF-16 오프셋. */
function scalarToUtf16(text: string, scalar: number): number {
  let i = 0;
  let n = 0;
  for (const ch of text) {
    if (n >= scalar) break;
    i += ch.length;
    n++;
  }
  return i;
}

function utf16ToScalar(text: string, utf16: number): number {
  return Array.from(text.slice(0, utf16)).length;
}

function placeCaret(div: HTMLElement, offset: number): void {
  const sel = document.getSelection();
  if (!sel) return;
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  let remain = offset;
  let node = walker.nextNode() as Text | null;
  let last: Text | null = null;
  while (node) {
    if (remain <= node.data.length) {
      const r = document.createRange();
      r.setStart(node, remain);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    remain -= node.data.length;
    last = node;
    node = walker.nextNode() as Text | null;
  }
  const r = document.createRange();
  if (last) r.setStart(last, last.data.length);
  else r.setStart(div, 0);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

/** div 안 캐럿의 UTF-16 선형 오프셋. div 밖이거나 범위 선택이면 null. */
function readLinearOffset(div: HTMLElement): number | null {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const focus = sel.focusNode;
  if (!focus || !div.contains(focus)) return null;
  const r = document.createRange();
  r.setStart(div, 0);
  try {
    r.setEnd(focus, sel.focusOffset);
  } catch {
    return null;
  }
  return r.toString().length;
}

/** 지금 선택(캐럿)의 화면 사각형. */
function selectionClientRect(): DOMRect | null {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const rects = sel.getRangeAt(0).getClientRects();
  if (rects.length > 0) return rects[0];
  const b = sel.getRangeAt(0).getBoundingClientRect();
  return b.width || b.height ? b : null;
}

export class IosCaretTrackpad {
  /** 거울 첫 줄의 문단 번호(구역). null 이면 거울 없음. */
  private windowSec = 0;
  private windowStart: number | null = null;
  private windowLines = 0;
  private settleUntil = 0;
  private lastInputAt = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 멀리 튄 캐럿 변화(한 번 보류한 것). 바로 이어 같은 곳 가까이로 또 오면 진짜 이동으로 본다. */
  private heldJump: number | null = null;
  private readonly onSelectionChange = () => this.handleSelectionChange();
  private readonly onFocus = () => this.mirror();
  private readonly onInput = () => { this.lastInputAt = performance.now(); };

  constructor(private readonly div: HTMLElement, private readonly host: IosTrackpadHost) {
    const s = div.style;
    s.position = 'fixed';
    s.whiteSpace = 'pre-wrap';
    s.wordBreak = 'break-all';
    s.overflow = 'hidden';
    s.pointerEvents = 'none';
    s.fontFamily = "'함초롬바탕', 'HCR Batang', 'Noto Serif KR', serif";
    s.setProperty('-webkit-text-fill-color', 'transparent');
    // 입력칸의 네이티브 캐럿은 감춘다. 입력칸은 문서와 글꼴·문단 간격·줄 나눔이 달라
    // 네이티브 캐럿이 문서 캐럿과 다른 자리에 그려지고(실기기 fix7: 캐럿이 두 개로 보임),
    // 사용자는 어느 쪽이 진짜인지 알 수 없었다. 트랙패드로 끄는 동안에는 문서 캐럿이 바로 따라온다.
    s.caretColor = 'transparent';
    s.setProperty('-webkit-user-select', 'text');
    const self = this;
    Object.defineProperty(div, 'value', {
      configurable: true,
      get() { return div.textContent || ''; },
      set(v: string) {
        if (!v) self.mirror();
        else { div.textContent = v; self.windowStart = null; }
      },
    });
    document.addEventListener('selectionchange', this.onSelectionChange);
    div.addEventListener('focus', this.onFocus);
    div.addEventListener('input', this.onInput, true);
    this.mirror();
  }

  dispose(): void {
    document.removeEventListener('selectionchange', this.onSelectionChange);
    this.div.removeEventListener('focus', this.onFocus);
    this.div.removeEventListener('input', this.onInput, true);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.deferredTimer) clearTimeout(this.deferredTimer);
  }

  /** 입력칸 글자 크기·줄 간격·폭을 문서 화면에 맞춘다. */
  private syncMetrics(): void {
    let zoom = 1;
    try { zoom = this.host.getZoom() || 1; } catch { /* 1 */ }
    trackpadDebug.zoom = zoom;
    const fontPx = DOC_FONT_PX * zoom;
    const bodyW = this.host.getBodyWidth();
    const s = this.div.style;
    s.fontSize = `${fontPx.toFixed(2)}px`;
    s.lineHeight = `${(fontPx * 1.6).toFixed(2)}px`;
    s.width = `${Math.max(60, Math.round((bodyW ?? 600) * zoom))}px`;
    // 둘레 여러 줄이 보이게 키운다(iOS 가 보이는 글자 위에서만 트랙패드 캐럿을 움직이므로).
    s.height = `${Math.round(fontPx * 1.6 * 40)}px`;
  }

  /**
   * 문서 캐럿 둘레 문단들을 입력칸에 깔고, 네이티브 캐럿을 문서 캐럿과 같은 자리에 둔다.
   * 입력 세션은 새로 시작된다(host.onMirrored 로 기준 텍스트를 넘긴다).
   */
  mirror(): void {
    this.syncMetrics();
    const caret = this.host.getBodyCaret();
    let content = '';
    let caretOffset = 0;
    if (caret) {
      let count = 0;
      try { count = this.host.paragraphCount(caret.sec); } catch { count = 0; }
      if (count > 0 && caret.para < count) {
        const start = Math.max(0, caret.para - WINDOW_PARAS);
        const end = Math.min(count - 1, caret.para + WINDOW_PARAS);
        const lines: string[] = [];
        for (let p = start; p <= end; p++) {
          let t = '';
          try { t = this.host.paragraphText(caret.sec, p) ?? ''; } catch { t = ''; }
          lines.push(t.replace(/[\r\n]/g, ' '));
        }
        for (let i = 0; i < caret.para - start; i++) caretOffset += lines[i].length + 1;
        caretOffset += scalarToUtf16(lines[caret.para - start], caret.offset);
        // 끝에 줄바꿈을 하나 더 둔다 — 마지막 문단이 비어 있어도 그 줄에 캐럿이 설 수 있게
        // (contentEditable 은 맨 끝 줄바꿈 뒤 빈 줄을 그리지 않아 캐럿이 앞 줄 끝으로 밀린다).
        content = lines.join('\n') + '\n';
        this.windowLines = lines.length;
        this.windowSec = caret.sec;
        this.windowStart = start;
      } else {
        this.windowStart = null;
      }
    } else {
      this.windowStart = null;
    }
    if (this.div.textContent !== content) this.div.textContent = content;
    this.heldJump = null;
    trackpadDebug.mirrors++;
    this.settleUntil = performance.now() + SETTLE_GUARD_MS;
    if (document.activeElement === this.div) {
      placeCaret(this.div, caretOffset);
      this.alignOverDocCaret();
    }
    this.host.onMirrored(content);
  }

  private deferredTimer: ReturnType<typeof setTimeout> | null = null;

  /** 지금 처리 중인 동작(키·클릭)이 문서 캐럿을 옮긴 뒤에 거울을 다시 깐다. */
  scheduleMirror(): void {
    if (this.deferredTimer) clearTimeout(this.deferredTimer);
    this.deferredTimer = setTimeout(() => {
      this.deferredTimer = null;
      this.mirror();
    }, 0);
  }

  /** 입력칸을 옮겨 네이티브 캐럿이 화면의 문서 캐럿 자리에 겹치게 한다. */
  private alignOverDocCaret(): void {
    const target = this.host.getCaretClientRect();
    if (!target) return;
    // 먼저 대략 둔 뒤, 네이티브 캐럿 위치를 재서 차이만큼 보정한다.
    const cur = this.div.getBoundingClientRect();
    const native = selectionClientRect();
    if (!native) {
      this.div.style.left = `${Math.round(target.left)}px`;
      this.div.style.top = `${Math.round(target.top)}px`;
      return;
    }
    const left = cur.left + (target.left - native.left);
    const top = cur.top + (target.top - native.top);
    this.div.style.left = `${Math.round(left)}px`;
    this.div.style.top = `${Math.round(top)}px`;
  }

  private handleSelectionChange(): void {
    if (document.activeElement !== this.div || this.windowStart === null) return;
    const now = performance.now();
    if (this.host.isComposing() || now - this.lastInputAt < INPUT_GUARD_MS) return;
    const linear = readLinearOffset(this.div);
    if (linear === null) return;
    if (now < this.settleUntil) return;

    const content = this.div.textContent || '';
    const before = content.slice(0, linear);
    const line = (before.match(/\n/g) || []).length;
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineEnd = content.indexOf('\n', lineStart);
    const lineText = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd);
    if (line >= this.windowLines) {
      // 맨 끝 보조 줄 — 문서 자리가 없다. 거울을 다시 깔아 캐럿을 제자리로.
      this.mirror();
      return;
    }
    const para = this.windowStart + line;
    const offset = utf16ToScalar(lineText, linear - lineStart);

    // 거울이 문서와 어긋났으면(다른 경로로 문서가 바뀜) 믿지 않고 새로 깐다.
    let docText: string | null = null;
    try { docText = (this.host.paragraphText(this.windowSec, para) ?? '').replace(/[\r\n]/g, ' '); } catch { docText = null; }
    if (docText === null || docText !== lineText) {
      trackpadDebug.ignored++;
      this.mirror();
      return;
    }

    const cur = this.host.getBodyCaret();
    if (cur && cur.sec === this.windowSec && cur.para === para && cur.offset === offset) return;
    // 손가락으로 끄는 트랙패드는 캐럿을 이웃 줄로 조금씩 옮긴다. 한 번에 여러 문단을 건너뛴
    // 변화는 iOS 가 입력칸을 다시 그리며 캐럿을 엉뚱한 데 놓은 헛이동일 때가 많아(실기기 fix6·fix7
    // 에서 화면이 아래로 튀었다 돌아옴) 한 번은 보류한다. 끄는 중이면 바로 다음 변화가 같은 근처로
    // 오므로 그때 옮긴다.
    if (cur && cur.sec === this.windowSec && Math.abs(cur.para - para) > MAX_PARA_JUMP) {
      if (this.heldJump === null || Math.abs(this.heldJump - para) > 1) {
        this.heldJump = para;
        trackpadDebug.ignored++;
        return;
      }
    }
    this.heldJump = null;
    trackpadDebug.moves++;
    trackpadDebug.last = `문단 ${para + 1} ${offset}째`;
    this.host.moveCaretTo(this.windowSec, para, offset);
    this.scheduleIdleRemirror();
  }

  /** 트랙패드가 멈춘 뒤 캐럿이 거울 끝 가까이 있으면 거울을 다시 깐다. */
  private scheduleIdleRemirror(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (document.activeElement !== this.div || this.windowStart === null) return;
      if (performance.now() - this.lastInputAt < IDLE_REMIRROR_MS) return;
      const cur = this.host.getBodyCaret();
      if (!cur) return;
      let count = 0;
      try { count = this.host.paragraphCount(cur.sec); } catch { return; }
      const end = this.windowStart + this.windowLines - 1;
      const nearStart = cur.para - this.windowStart < 3 && this.windowStart > 0;
      const nearEnd = end - cur.para < 3 && end < count - 1;
      if (nearStart || nearEnd) this.mirror();
    }, IDLE_REMIRROR_MS);
  }
}

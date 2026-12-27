/**
 * [수정판 fix58] iPad 에서 한글을 앱이 직접 조합해 넣는다(앱 키보드와 매직 키보드가 함께 쓴다).
 *
 * 매직 키보드의 한글은 iPad 의 한글 입력기가 조합했다. 그런데 지우기·줄바꿈·화살표·화면 누름은 앱이
 * 처리하고 입력칸을 다시 까므로, 입력기는 지워진 글자를 아직 조합 중인 줄 알고 다음 자모를 거기에
 * 이어 붙였다(실기기 2026-12-27 녹화: 「막하」를 지우고 ㅎㅣㄷ → 「막핳하히힏」, 「강」을 지우고 ㄴ → 낱자 「ㄴ」).
 * 입력기의 속을 비우는 방법이 웹에는 없으므로, 자모 글쇠를 앱이 받아 조합한다. 입력기에는 자모가 가지 않는다.
 */
import { HangulComposer, isJamo } from './hangul-composer';

export interface HangulTyperHost {
  editor(): HTMLElement | null;
  /** 앞서 넣은 글자를 이어 고칠 수 있는가(입력 세션이 살아 있는가). */
  sessionOpen(): boolean;
  hasSelection(): boolean;
  pressKey(key: string): void;
}

export class HangulTyper {
  private readonly composer = new HangulComposer();
  /** 마지막으로 넣은 뒤의 입력칸 글. 달라졌으면 캐럿이 옮겨졌거나 다른 편집이 끼어든 것이다. */
  private lastText: string | null = null;
  /** 블록을 지운 뒤 입력칸을 다시 까는 동안 들어온 키. */
  private waiting: (() => void)[] | null = null;
  /** 지금 이 모듈이 글자를 넣는 중인가. */
  inserting = false;

  constructor(private readonly host: HangulTyperHost) {}

  reset(): void { this.composer.reset(); }

  /** 입력칸을 다시 까는 중이면 뒤로 미루고 true. */
  later(run: () => void): boolean {
    this.waiting?.push(run);
    return !!this.waiting;
  }

  /** 마지막으로 넣은 뒤 아무것도 끼어들지 않았는가. */
  untouched(): boolean {
    return this.host.sessionOpen() && this.host.editor()?.textContent === this.lastText;
  }

  put(text: string, replaceLast: boolean): void {
    const ed = this.host.editor();
    const sel = document.getSelection();
    if (!ed || !sel || document.activeElement !== ed) return;
    this.inserting = true;
    try {
      if (replaceLast) sel.modify('extend', 'backward', 'character');
      if (text) document.execCommand('insertText', false, text); else document.execCommand('delete');
    } finally {
      this.inserting = false;
    }
    this.lastText = ed.textContent;
  }

  private continuing(): boolean {
    if (this.composer.composing && !this.untouched()) this.composer.reset();
    return this.composer.composing;
  }

  type(ch: string): void {
    if (this.later(() => this.type(ch))) return;
    if (this.host.hasSelection()) {
      // 블록은 새 글자로 바꾼다. 지운 뒤 입력칸이 다시 깔린 다음에 넣어야 조합이 끊기지 않는다.
      this.composer.reset();
      this.host.pressKey('Backspace');
      if (!this.host.hasSelection()) {
        this.waiting = [() => this.type(ch)];
        setTimeout(() => { const run = this.waiting ?? []; this.waiting = null; for (const f of run) f(); }, 20);
        return;
      }
    }
    const joined = this.continuing();
    if (isJamo(ch)) { this.put(this.composer.input(ch), joined); return; }
    this.composer.reset();
    this.put(ch, false);
  }

  /** 조합 중이면 자모 하나를 지우고 true. */
  backJamo(): boolean {
    if (!this.continuing()) return false;
    this.put(this.composer.back(), true);
    return true;
  }
}

const CODES: Record<string, string> = Object.fromEntries(
  Array.from('qwertyuiopasdfghjklzxcvbnm').map((c, i) => [`Key${c.toUpperCase()}`, 'ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡ'[i]]),
);
const SHIFTED: Record<string, string> = { ㅂ: 'ㅃ', ㅈ: 'ㅉ', ㄷ: 'ㄸ', ㄱ: 'ㄲ', ㅅ: 'ㅆ', ㅐ: 'ㅒ', ㅔ: 'ㅖ' };

export interface HardKey { key: string; code: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }

/**
 * 매직 키보드의 글쇠가 넣을 글자. 앱이 맡지 않을 글쇠면 ''.
 * 자모뿐 아니라 한글을 치는 동안의 빈칸·문장 부호·숫자도 맡아야 빨리 칠 때 순서가 바뀌지 않는다.
 * 화면 키보드는 글쇠 자리(code)를 주지 않으므로 여기서 걸러진다(천지인 자판 등은 iPad 에 맡긴다).
 */
export function hardKeyChar(e: HardKey, inHangul: boolean): string {
  if (e.ctrlKey || e.altKey || e.metaKey || !e.code || e.code === 'Unidentified') return '';
  const jamo = CODES[e.code];
  if (jamo && /^[\u1100-\u11ff\u3130-\u318f]$/.test(e.key)) return isJamo(e.key) ? e.key : (e.shiftKey && SHIFTED[jamo]) || jamo;
  return inHangul && e.key.length === 1 && !/[A-Za-z]/.test(e.key) ? e.key : '';
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'FnLock', 'Process', 'Unidentified', 'Dead']);
/** 글쇠를 친 뒤 이 안에 움직임 없이 들어온 트랙패드 누름은 손바닥이 닿은 것으로 본다. */
const PALM_MS = 250;
/** 앱이 맡은 글쇠를 입력기도 넣으려 하면 이 동안 막는다. */
const ECHO_MS = 60;

/** 매직 키보드의 한글을 앱이 조합하게 하고, 치는 도중 손바닥이 트랙패드에 닿아 캐럿이 튀는 것을 막는다. */
export function installHardwareHangul(host: HangulTyperHost, typer: HangulTyper): void {
  if (!document.documentElement.classList.contains('rhwp-ios')) return;
  let inHangul = false;
  let typedAt = -Infinity;
  let takenAt = -Infinity;

  // 편집기의 글쇠 처리(단축키·이동·지우기)가 먼저 보고 남긴 것만 받는다.
  window.addEventListener('keydown', (e) => {
    const ed = host.editor();
    if (!e.isTrusted || !ed || document.activeElement !== ed || MODIFIERS.has(e.key)) return;
    takenAt = -Infinity;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typedAt = performance.now();
    const ch = e.defaultPrevented ? '' : hardKeyChar(e, inHangul);
    if (!ch) {
      typer.reset();
      if (/^[A-Za-z]$/.test(e.key)) inHangul = false;
      return;
    }
    if (isJamo(ch)) inHangul = true;
    e.preventDefault();
    takenAt = performance.now();
    typer.type(ch);
  });
  window.addEventListener('beforeinput', (e) => {
    if (typer.inserting || performance.now() - takenAt > ECHO_MS || e.target !== host.editor()) return;
    if (!/^(insert(Text|CompositionText|ReplacementText)|deleteContentBackward)$/.test(e.inputType)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  // 손바닥: 글쇠를 친 바로 뒤, 포인터가 그 자리에 가만히 있다가 들어온 누름만 거른다.
  let movedAt = -Infinity;
  let palmUntil = -Infinity;
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && Math.abs(e.movementX) + Math.abs(e.movementY) > 0) movedAt = performance.now();
  }, { capture: true, passive: true });
  const palm = (e: Event) => {
    const now = performance.now();
    if (!(e.target instanceof Element) || !e.target.closest('#scroll-container')) return;
    if (e.type === 'pointerdown') {
      palmUntil = (e as PointerEvent).pointerType === 'mouse' && now - typedAt < PALM_MS && movedAt < typedAt ? now + 400 : -Infinity;
    }
    if (now > palmUntil) return;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick']) window.addEventListener(type, palm, true);
}

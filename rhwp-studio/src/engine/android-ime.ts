/**
 * [갤럭시탭 fix49] 안드로이드 화면 키보드(삼성 키보드·Gboard) 입력 보조.
 *
 * 편집 입력칸(textarea)은 글자를 문서로 옮긴 뒤 늘 비운다. 안드로이드 화면 키보드의 지우기는
 * 키 이벤트가 아니라 "커서 앞 글자를 지워라"로 오는 일이 많아, 입력칸이 비어 있으면 아무 일도
 * 일어나지 않는다(keydown 도 key='Unidentified', keyCode=229 로만 온다). 그래서 보이지 않는
 * 받침 글자(폭 없는 빈칸) 두 개를 깔아 두고, 그것이 지워지면 문서의 지우기로 바꾼다.
 *
 * `value` 읽기는 받침 글자를 뺀 값만 주므로 기존 조합·입력 경로는 이것을 모른다.
 * 한 번의 지우기 신호는 받침이 몇 개 지워졌든 문서에서 한 번만 지운다.
 */
const PAD_CHAR = '\u200B';
export const ANDROID_PAD = PAD_CHAR + PAD_CHAR;

export function stripAndroidPad(raw: string): string {
  return raw.split(PAD_CHAR).join('');
}

export type AndroidInputAction = 'pass' | 'backspace' | 'enter';

/** 입력칸의 원래 값으로, 이 input 이벤트를 무엇으로 볼지 정한다. */
export function classifyAndroidInput(raw: string, inputType: string | undefined, composing: boolean): AndroidInputAction {
  if (composing) return 'pass';
  const text = stripAndroidPad(raw);
  if (text === '\n' || (text === '' && (inputType === 'insertLineBreak' || inputType === 'insertParagraph'))) return 'enter';
  if (text === '' && raw.length < ANDROID_PAD.length) return 'backspace';
  return 'pass';
}

export interface AndroidImeHost {
  isComposing(): boolean;
  /** 문서 편집 키로 넘긴다(편집기의 keydown 처리). */
  pressKey(key: 'Backspace' | 'Enter'): void;
}

/** 편집기의 다른 이벤트 처리기를 붙이기 **전에** 불러야 한다(먼저 받아 거르려고). */
export function installAndroidIme(textarea: HTMLTextAreaElement, host: AndroidImeHost): void {
  const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
  const readRaw = (): string => native.get!.call(textarea) as string;
  const caretToEnd = () => {
    const end = readRaw().length;
    if (textarea.selectionStart !== end || textarea.selectionEnd !== end) textarea.setSelectionRange(end, end);
  };
  const write = (v: string) => {
    native.set!.call(textarea, ANDROID_PAD + v);
    caretToEnd();
  };
  Object.defineProperty(textarea, 'value', {
    configurable: true,
    get: () => stripAndroidPad(readRaw()),
    set: (v: string) => write(String(v ?? '')),
  });
  write('');

  // 물리 키보드의 지우기·줄바꿈은 편집기가 keydown 에서 이미 처리한다. 그 키의 기본 동작이
  // 남아 input 이 뒤따라도 두 번 하지 않게 표시해 둔다.
  let handledKey = false;
  textarea.addEventListener('keydown', (e) => {
    handledKey = e.isTrusted && e.keyCode !== 229 && (e.key === 'Backspace' || e.key === 'Enter' || e.key === 'Delete');
    if (handledKey) setTimeout(() => { handledKey = false; }, 0);
  }, true);

  textarea.addEventListener('input', (e) => {
    const ev = e as InputEvent;
    const action = classifyAndroidInput(readRaw(), ev.inputType, host.isComposing() || ev.isComposing);
    if (action === 'pass') return;
    ev.stopImmediatePropagation();
    write('');
    if (handledKey) return;
    host.pressKey(action === 'backspace' ? 'Backspace' : 'Enter');
  }, true);

  // 초점을 받을 때와 키보드의 커서 밀기 뒤에도 받침 글자 뒤에서 입력을 받는다.
  const settle = () => {
    if (host.isComposing()) return;
    if (stripAndroidPad(readRaw()) !== '') return;
    if (readRaw() !== ANDROID_PAD) write(''); else caretToEnd();
  };
  textarea.addEventListener('focus', settle);
  textarea.addEventListener('selectionchange', settle);
}

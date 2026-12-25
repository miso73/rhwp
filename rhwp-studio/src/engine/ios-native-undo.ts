/**
 * [수정판 fix51] iPad 화면 키보드 왼쪽 위의 되돌리기·다시 실행 단추(세 손가락 쓸기도 같은 신호)를 문서에 잇는다.
 *
 * 이 단추는 문서가 아니라 브라우저의 되돌리기 기록을 쓴다. 문서는 앱이 따로 관리하므로 눌러도 문서는
 * 되돌려지지 않았고, 브라우저 기록이 비어 있으면 아무 신호도 오지 않는다. 그래서
 *  1. 입력칸이 초점을 받을 때 빈 기록을 몇 개 만들어 단추가 늘 신호를 보내게 하고,
 *  2. 신호(beforeinput historyUndo·historyRedo)가 오면 입력칸은 그대로 두고 문서의 되돌리기를 실행한다.
 * 신호마다 브라우저 기록이 되돌리기 ↔ 다시 실행으로 하나씩 옮겨 가므로 두 단추의 횟수가 문서와 맞는다.
 */
const POOL = 20;
const LOW = 2;
/** ⌘Z·Ctrl+Z 는 앱이 이미 처리한다. 같은 누름에서 온 신호로 두 번 되돌리지 않는다. */
const KEY_GUARD_MS = 100;

export interface NativeUndoHost {
  undo(): void;
  redo(): void;
  /** 입력칸에 문서 글을 다시 깐다. */
  remirror(): void;
}

/** 입력칸의 다른 초점 처리기(거울 깔기)보다 먼저 불러야 한다. 돌려주는 함수로 뗀다. */
export function installIosNativeUndo(div: HTMLElement, host: NativeUndoHost): () => void {
  let seeding = false;
  let left = 0;
  let keyAt = -Infinity;
  let handledAt = -Infinity;

  const seed = () => {
    const sel = document.getSelection();
    if (!sel || document.activeElement !== div) return;
    seeding = true;
    try {
      div.textContent = '';
      sel.selectAllChildren(div);
      left = 0;
      for (let i = 0; i < POOL; i++) if (document.execCommand('insertHTML', false, 'x')) left++;
    } finally {
      div.textContent = '';
      seeding = false;
    }
  };

  const run = (type: string) => {
    if (performance.now() - keyAt < KEY_GUARD_MS) return;
    handledAt = performance.now();
    // 신호를 처리하는 도중에 입력칸을 바꾸지 않도록 끝난 뒤에 실행한다.
    setTimeout(() => {
      if (!div.isConnected) return;
      if (type === 'historyUndo') host.undo(); else host.redo();
      if (left <= LOW) seed();
      host.remirror();
    }, 0);
  };

  const mine = (e: Event) => e.target instanceof Node && (e.target === div || div.contains(e.target));
  const onBeforeInput = (e: Event) => {
    if (!mine(e)) return;
    if (seeding) { e.stopImmediatePropagation(); return; }
    const type = (e as InputEvent).inputType;
    if (type !== 'historyUndo' && type !== 'historyRedo') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    left += type === 'historyUndo' ? -1 : 1;
    run(type);
  };
  const onInput = (e: Event) => {
    if (!mine(e)) return;
    if (seeding) { e.stopImmediatePropagation(); return; }
    const type = (e as InputEvent).inputType;
    if (type !== 'historyUndo' && type !== 'historyRedo') return;
    // 앞의 막기가 듣지 않아 입력칸이 바뀐 경우 — 글자 입력으로 보지 않는다.
    e.stopImmediatePropagation();
    if (performance.now() - handledAt > KEY_GUARD_MS) run(type);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyZ' || e.code === 'KeyY')) keyAt = performance.now();
  };

  window.addEventListener('beforeinput', onBeforeInput, true);
  window.addEventListener('input', onInput, true);
  window.addEventListener('keydown', onKeyDown, true);
  div.addEventListener('focus', seed);
  return () => {
    window.removeEventListener('beforeinput', onBeforeInput, true);
    window.removeEventListener('input', onInput, true);
    window.removeEventListener('keydown', onKeyDown, true);
    div.removeEventListener('focus', seed);
  };
}

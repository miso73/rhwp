/**
 * [수정판 fix52] iPad 앱 키보드 — 전체 키보드와 유동형 사이의 중간 크기 화면 키보드.
 *
 * iPad 키보드의 크기는 웹 앱이 바꿀 수 없다. 켜면 편집 칸에 inputmode="none" 을 주어 iPad 키보드가
 * 올라오지 않게 하고, 앱이 그린 키보드를 문서 위에 띄운다. 글자는 편집 칸에 넣어(insertText) 지금까지의
 * iPad 입력 길(input-handler-text.ts)을 그대로 타게 한다 — 저장·되돌리기·표 안 입력이 따로 없다.
 *
 *  - 처음 크기는 화면 폭의 7할(11인치에서 세로 화면 키보드만 한 폭). 크기·자리는 가로·세로 따로 기억한다.
 *  - 문서 편집 칸에 초점이 있을 때만 보인다. 대화상자 입력칸에서는 iPad 키보드가 나온다.
 *  - 매직 키보드를 치면 숨는다. 오른쪽 아래 단추로 다시 부른다.
 *  - 갤럭시탭·PC 에서는 아무것도 하지 않는다.
 */
import { HangulComposer, isJamo } from '../engine/hangul-composer';
import { isIosApp } from '../core/app-platform';

export interface KeyMods { shift: boolean; ctrl: boolean; alt: boolean; code?: string }
const PLAIN: KeyMods = { shift: false, ctrl: false, alt: false };

export interface AppKeyboardHost {
  editor(): HTMLElement | null;
  /** 앞서 넣은 글자를 이어 고칠 수 있는가(입력 세션이 살아 있는가). */
  sessionOpen(): boolean;
  hasSelection(): boolean;
  pressKey(key: string, mods?: KeyMods): void;
  /** 「Ctrl+K, …」처럼 다음 글자를 기다리는 단축키가 열려 있는가. */
  chordOpen(): boolean;
  /** 한 화면 넘기기. visible 은 키보드에 가리지 않은 문서 높이. */
  page(direction: -1 | 1, extend: boolean, visible: number): void;
  undo(): void;
  redo(): void;
  /** 편집 명령(복사·오려 두기·붙이기). */
  run(commandId: string): void;
}

type Mode = 'ko' | 'en' | 'sym';
interface Key { id: string; w: number; label?: string }
/** 좌우 분리 자판에서 줄을 나누는 글쇠: 이 글쇠부터 오른쪽 덩어리다(두벌식 왼손·오른손 경계). */
const SPLIT_AT = [6, 6, 6, 6];

const ROWS: Record<Mode, string[]> = {
  ko: ['ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ', 'ㅋㅌㅊㅍㅠㅜㅡ'],
  en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  sym: ['()[]{}<>「」', '@#%&*+=/\\', '『』…·—※~'],
};
const KO_SHIFT: Record<string, string> = { ㅂ: 'ㅃ', ㅈ: 'ㅉ', ㄷ: 'ㄸ', ㄱ: 'ㄲ', ㅅ: 'ㅆ', ㅐ: 'ㅒ', ㅔ: 'ㅖ' };
/** 함께 적힌 두 번째 글자(⇧ 를 누르면 나온다). 설교 원고에 자주 쓰는 : 와 ? 는 그냥 눌러 나오게 앞에 둔다. */
const SHIFTED: Record<string, string> = {
  1: '!', 2: '@', 3: '#', 4: '$', 5: '%', 6: '^', 7: '&', 8: '*', 9: '(', 0: ')',
  '`': '~', '-': '_', ':': ';', ',': '<', '.': '>', '?': '/',
};
/** 한 줄의 폭(글자 글쇠 하나 = 1). 모든 줄의 합이 같다. */
const COLS = 13.5;
const STORE = 'rhwp.appkbd';
const HEAD = 38;
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 65;
/** 스페이스를 이만큼 옆으로 쓸면 한/영을 바꾼다. 빨리 칠 때의 흔들림보다 크게 둔다. */
const SWIPE_PX = 30;
/** 이 안에 스페이스를 두 번 치면 마침표를 찍는다. */
const DOUBLE_SPACE_MS = 500;
/** 글자(문장 부호 말고) 바로 뒤에 빈칸이 하나 있는가. 닫는 따옴표·괄호 뒤도 된다. */
export function endsWithWordSpace(text: string): boolean {
  return /[^\s.,!?:;…·~\-([{<「『‘“][ \u00a0]$/.test(text);
}
const REPEATS = new Set(['back', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * 윈도우 자판의 배열: 줄마다 반 칸·4분의 1 칸씩 어긋나고, 방향키는 오른쪽 아래에 ㅗ 모양으로 둔다
 * (▲ 바로 아래가 ▼). 한/영 글쇠는 없고 스페이스를 옆으로 쓸어 바꾼다.
 */
function layout(mode: Mode, letters: Mode = mode, gap = 0): Key[][] {
  const chars = (s: string): Key[] => Array.from(s).map((id) => ({ id, w: 1 }));
  const [a, b, c] = ROWS[mode];
  const rows: Key[][] = [
    [...chars('`1234567890-'), { id: 'back', w: 1.5, label: '⌫' }],
    [{ id: 'Tab', w: 1.5, label: 'Tab' }, ...chars(a), ...chars(`'"`)],
    [{ id: 'caps', w: 1.75, label: 'Caps' }, ...chars(b), ...chars(':'), { id: 'enter', w: 1.75, label: 'Enter' }],
    [{ id: 'shift', w: 2.25, label: '⇧ Shift' }, ...chars(c), { id: ',', w: 1.125 }, { id: '.', w: 1.125 }, { id: 'ArrowUp', w: 1, label: '▲' }, { id: '?', w: 1 }],
    [{ id: 'ctrl', w: 1.5, label: 'Ctrl' }, { id: 'alt', w: 1.5, label: 'Alt' }, { id: 'sym', w: 1.25, label: mode === 'sym' ? '글자' : '#+=' },
      { id: ' ', w: 5.25, label: letters === 'en' ? '‹  English  ›' : '‹  한글  ›' }, { id: 'hide', w: 1, label: '⌄' },
      { id: 'ArrowLeft', w: 1, label: '◀' }, { id: 'ArrowDown', w: 1, label: '▼' }, { id: 'ArrowRight', w: 1, label: '▶' }],
  ];
  if (gap) {
    // 위 네 줄은 가운데를 띄우고, 스페이스 줄은 스페이스를 늘려 하나로 둔다.
    SPLIT_AT.forEach((at, i) => rows[i].splice(at, 0, { id: '', w: gap }));
    const space = rows[4].find((k) => k.id === ' ');
    if (space) space.w += gap;
  }
  return rows;
}

/** 단축키에 쓸 실제 자판 글쇠. 한글이 켜져 있어도 같은 자리의 영문 글쇠로 보낸다. */
export function physicalKey(id: string): { key: string; code: string } {
  for (let i = 0; i < 3; i++) {
    const at = Math.max(ROWS.ko[i].indexOf(id), ROWS.en[i].indexOf(id));
    if (at >= 0) return { key: ROWS.en[i][at], code: `Key${ROWS.en[i][at].toUpperCase()}` };
  }
  if (/^[0-9]$/.test(id)) return { key: id, code: `Digit${id}` };
  if (id === '?') return { key: '/', code: 'Slash' };
  if (id === ':') return { key: ';', code: 'Semicolon' };
  return { key: id, code: '' };
}

interface Box { x: number; y: number; w: number; h: number }

/** 저장된 자리·크기를 지금 화면에 맞춘다. 저장된 것이 없으면 가운데 아래. */
export function fitBox(saved: Partial<Box> | null, vw: number, vh: number): Box {
  const clamp = (n: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, n)));
  const w = clamp(saved?.w ?? (vw > vh ? vw * 0.7 : vw - 16), Math.min(460, vw - 16), vw - 16);
  const h = clamp(saved?.h ?? w * 0.4, 220, vh * 0.6);
  return { w, h, x: clamp(saved?.x ?? (vw - w) / 2, 8, vw - w - 8), y: clamp(saved?.y ?? vh - h - 28, 60, vh - h - 8) };
}

interface SplitBox { h: number; y: number; gap: number }

/** 좌우 분리 자판: 폭은 늘 화면에 꽉 차고, 높이·위치·가운데 간격만 바뀐다. */
export function fitSplit(saved: Partial<SplitBox> | null, vw: number, vh: number): SplitBox {
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
  const h = Math.round(clamp(saved?.h ?? clamp(vw * 0.3, 300, vh * 0.42), 220, vh * 0.6));
  // 거의 바닥이면 바닥에 붙인다 — 돌리는 동안의 높이로 저장된 자리가 떠 보이지 않게.
  const y = saved?.y === undefined || saved.y + h > vh - 70 ? vh - h : Math.max(60, saved.y);
  return { h, y: Math.round(y), gap: clamp(saved?.gap ?? (vw > vh ? 5 : 3), 1.5, 9) };
}

const CSS = `
#rhwp-appkbd,#rhwp-appkbd-open{display:none;position:fixed;z-index:900;box-sizing:border-box;touch-action:none;
 -webkit-user-select:none;user-select:none;-webkit-touch-callout:none;font-family:system-ui,-apple-system,sans-serif;color:#fff}
#rhwp-appkbd.on{display:flex;flex-direction:column;padding:4px 8px 8px;border-radius:16px;background:#2c2c30;
 box-shadow:0 6px 26px rgba(0,0,0,.38)}
#rhwp-appkbd .akh{display:flex;align-items:center;gap:6px;height:${HEAD - 4}px;flex:none}
#rhwp-appkbd .akr{display:flex;flex:1;min-height:0}
#rhwp-appkbd .akk{display:flex;padding:3px;box-sizing:border-box;min-width:0}
#rhwp-appkbd .akk>span{flex:1;display:flex;align-items:center;justify-content:center;border-radius:7px;background:rgba(255,255,255,.2);
 font-size:21px;white-space:nowrap;overflow:hidden}
#rhwp-appkbd .akk.fn>span{background:rgba(255,255,255,.1);font-size:16px}
#rhwp-appkbd .akk>span{position:relative}
#rhwp-appkbd .akk i{position:absolute;top:3px;right:6px;font-style:normal;font-size:12px;opacity:.6}
#rhwp-appkbd .akk.arrow>span{font-size:20px;background:rgba(255,255,255,.16)}
#rhwp-appkbd.split{border-radius:14px 14px 0 0;padding:4px 6px 16px}
#rhwp-appkbd .akk.gap{pointer-events:none}
#rhwp-appkbd .akk.gap>span{background:none}
#rhwp-appkbd .akb.lit{background:#e8e8ec;color:#111}
#rhwp-appkbd.narrow .opt{display:none}
#rhwp-appkbd .akk.lit>span{background:#e8e8ec;color:#111}
#rhwp-appkbd .akk.down>span{background:#fff;color:#111}
#rhwp-appkbd .akb{min-width:38px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:7px;font-size:16px;
 background:rgba(255,255,255,.1);padding:0 8px;box-sizing:border-box;white-space:nowrap}
#rhwp-appkbd .akb.down{background:#fff;color:#111}
#rhwp-appkbd .akb.size{min-width:68px;height:34px}
#rhwp-appkbd .akb.size svg{width:26px;height:26px;pointer-events:none}
#rhwp-appkbd .akb.txt{font-size:13px}
#rhwp-appkbd .akm{flex:1;height:100%;display:flex;align-items:center;justify-content:center;min-width:60px}
#rhwp-appkbd .akm::before{content:'';width:72px;height:5px;border-radius:3px;background:rgba(255,255,255,.45)}
#rhwp-appkbd-open.on{display:flex;align-items:center;justify-content:center;right:14px;bottom:44px;height:40px;padding:0 14px;
 border-radius:20px;background:rgba(44,44,48,.92);font-size:14px;box-shadow:0 2px 10px rgba(0,0,0,.3)}
html.rhwp-appkbd-up #scroll-container::after{content:'';display:block;height:var(--rhwp-appkbd-room,0px)}
`;

export function installAppKeyboard(host: AppKeyboardHost): void {
  if (!isIosApp()) return;
  const root = document.documentElement;
  const composer = new HangulComposer();
  let mode: Mode = 'ko';
  let letters: Mode = 'ko';
  let shift = 0; // 0 없음, 1 한 글자, 2 잠금
  let shiftAt = 0;
  let shiftHeld = false;
  let shiftUsed = false;
  // Ctrl·Alt: 누른 채 다른 글쇠를 치거나, 한 번 눌렀다 떼고 다음 글쇠를 친다. 다시 누르면 풀린다.
  const ctrl = { on: false, held: false, used: false };
  const alt = { on: false, held: false, used: false };
  let hardware = false;
  /** 「선택」 단추: 켜져 있는 동안 방향키가 글을 고른다(Shift 를 누르고 있는 것과 같다). */
  let selecting = false;
  let store: { on?: boolean; land?: Box; port?: Box; split?: boolean; sland?: SplitBox; sport?: SplitBox } = {};
  try { store = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { /* 처음 */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(store)); } catch { /* 이번에만 쓴다 */ } };

  const style = document.createElement('style');
  style.textContent = CSS;
  const panel = document.createElement('div');
  panel.id = 'rhwp-appkbd';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', '앱 키보드');
  const opener = document.createElement('div');
  opener.id = 'rhwp-appkbd-open';
  opener.setAttribute('role', 'button');
  opener.textContent = '⌨ 앱 키보드';
  document.head.appendChild(style);
  document.body.append(panel, opener);

  // ── 글자 넣기 ──
  /** 마지막으로 넣은 뒤의 입력칸 글. 달라졌으면 캐럿이 옮겨졌거나 다른 편집이 끼어든 것이다. */
  let lastText: string | null = null;
  const put = (text: string, replaceLast: boolean) => {
    const ed = host.editor();
    const sel = document.getSelection();
    if (!ed || !sel || document.activeElement !== ed) return;
    if (replaceLast) sel.modify('extend', 'backward', 'character');
    if (text) document.execCommand('insertText', false, text); else document.execCommand('delete');
    lastText = ed.textContent;
  };
  const continuing = () => {
    if (composer.composing && !(host.sessionOpen() && host.editor()?.textContent === lastText)) composer.reset();
    return composer.composing;
  };
  /** 블록을 지운 뒤 입력칸을 다시 까는 동안 들어온 키. */
  let waiting: (() => void)[] | null = null;
  const type = (ch: string) => {
    if (waiting) { waiting.push(() => type(ch)); return; }
    if (host.hasSelection()) {
      // 블록은 새 글자로 바꾼다. 지운 뒤 입력칸이 다시 깔린 다음에 넣어야 조합이 끊기지 않는다.
      composer.reset();
      host.pressKey('Backspace');
      if (!host.hasSelection()) {
        waiting = [() => type(ch)];
        setTimeout(() => { const run = waiting ?? []; waiting = null; for (const f of run) f(); }, 20);
        return;
      }
    }
    const joined = continuing();
    if (isJamo(ch)) { put(composer.input(ch), joined); return; }
    composer.reset();
    put(ch, false);
  };
  /** 캐럿 바로 앞의 입력칸 글. */
  const beforeCaret = (): string => {
    const ed = host.editor();
    const sel = document.getSelection();
    if (!ed || !sel?.focusNode || !ed.contains(sel.focusNode)) return '';
    const range = document.createRange();
    range.setStart(ed, 0);
    range.setEnd(sel.focusNode, sel.focusOffset);
    return range.toString();
  };
  let spaceAt = -Infinity;
  /** 스페이스. 글자 뒤에서 빠르게 두 번 치면 앞의 빈칸을 마침표로 바꾼다(iPad 키보드와 같다). */
  const typeSpace = () => {
    const now = performance.now();
    const again = now - spaceAt < DOUBLE_SPACE_MS && !waiting && !host.hasSelection()
      && host.sessionOpen() && host.editor()?.textContent === lastText && endsWithWordSpace(beforeCaret());
    spaceAt = again ? -Infinity : now;
    if (again) { composer.reset(); put('. ', true); } else type(' ');
  };
  const press = (id: string, m: KeyMods = PLAIN) => {
    if (waiting) { waiting.push(() => press(id, m)); return; }
    if (id === 'back' && !m.ctrl && !m.alt) {
      if (continuing()) put(composer.back(), true);
      else host.pressKey('Backspace');
      return;
    }
    composer.reset();
    // Ctrl+방향키: ▲▼ 한 화면 위·아래, ◀▶ 줄의 처음·끝. Shift 를 함께 누르면 그만큼 고른다.
    if (m.ctrl && !m.alt && id.startsWith('Arrow')) {
      const only = { ...PLAIN, shift: m.shift };
      if (id === 'ArrowLeft') host.pressKey('Home', only);
      else if (id === 'ArrowRight') host.pressKey('End', only);
      else host.page(id === 'ArrowUp' ? -1 : 1, m.shift, visibleHeight());
      return;
    }
    if (id === 'back') host.pressKey('Backspace', m);
    else if (id === 'enter') host.pressKey('Enter', m);
    else if (id === 'undo') host.undo();
    else if (id === 'redo') host.redo();
    else host.pressKey(id, m);
  };

  // ── 그리기 ──
  const face = (id: string): string => {
    // 단축키를 누르려는 동안에는 한글 대신 영문 글쇠를 보여 준다(Ctrl+C 의 C 가 어디인지).
    if ((ctrl.on || alt.on) && isJamo(id)) return physicalKey(id).key.toUpperCase();
    if (!shift || id.length !== 1) return id;
    // Caps(잠금)는 실제 자판처럼 글자에만 듣는다.
    if (SHIFTED[id]) return shift === 1 ? SHIFTED[id] : id;
    if (mode === 'ko') return shift === 1 ? KO_SHIFT[id] ?? id : id;
    return mode === 'en' ? id.toUpperCase() : id;
  };
  const keysBox = document.createElement('div');
  keysBox.style.cssText = 'flex:1;display:flex;flex-direction:column;min-height:0';
  const slot = () => (innerWidth > innerHeight ? 'land' : 'port') as 'land' | 'port';
  const splitBox = () => fitSplit(store[`s${slot()}`] ?? null, innerWidth, innerHeight);
  const draw = () => {
    const gap = store.split ? splitBox().gap : 0;
    keysBox.replaceChildren(...layout(mode, letters, gap).map((row) => {
      const r = document.createElement('div');
      r.className = 'akr';
      for (const k of row) {
        const el = document.createElement('div');
        el.className = `akk${k.label && k.id !== ' ' ? ' fn' : ''}${k.id ? '' : ' gap'}`;
        el.style.width = `${(k.w / (COLS + gap)) * 100}%`;
        el.dataset.id = k.id;
        const s = document.createElement('span');
        s.textContent = k.label ?? face(k.id);
        if (SHIFTED[k.id]) {
          const i = document.createElement('i');
          i.textContent = shift === 1 ? k.id : SHIFTED[k.id];
          s.appendChild(i);
        }
        if (selecting && k.id.startsWith('Arrow')) el.classList.add('lit');
        if (k.id.startsWith('Arrow')) el.classList.add('arrow');
        if (k.id === ' ') s.style.fontSize = '14px';
        if ((k.id === 'shift' && shift === 1) || (k.id === 'caps' && shift === 2) || (k.id === 'ctrl' && ctrl.on) || (k.id === 'alt' && alt.on)) el.classList.add('lit');
        el.appendChild(s);
        r.appendChild(el);
      }
      return r;
    }));
  };
  const head = document.createElement('div');
  head.className = 'akh';
  const button = (id: string, text: string, title: string, cls = '') => {
    const b = document.createElement('div');
    b.className = `akb ${cls}`;
    b.dataset.id = id;
    b.textContent = text;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', title);
    return b;
  };
  const grip = document.createElement('div');
  grip.className = 'akm';
  grip.setAttribute('aria-label', '끌어서 옮기기');
  // 글자 ⤢ 는 iPad 에서 아주 작게 나와 그림으로 그린다.
  const sizeButton = button('size', '', '끌어서 크기 바꾸기', 'size');
  sizeButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/></svg>';
  const selectButton = button('select', '선택', '방향키로 글 선택하기', 'txt');
  const splitButton = button('split', '좌우 분리', '자판 모양 바꾸기', 'txt');
  head.append(
    button('undo', '↶', '되돌리기'), button('redo', '↷', '다시 실행'), selectButton,
    button('run:edit:copy', '복사', '복사', 'txt opt'), button('run:edit:cut', '오려 두기', '오려 두기', 'txt opt'), button('run:edit:paste', '붙이기', '붙이기', 'txt'),
    grip, splitButton, button('system', 'iPad 키보드', 'iPad 키보드로 바꾸기', 'txt'),
    sizeButton,
  );
  panel.append(head, keysBox);

  // ── 자리와 크기 ──
  let box: Box = fitBox(null, innerWidth, innerHeight);
  const place = (b: Box) => {
    box = b;
    Object.assign(panel.style, { left: `${b.x}px`, top: store.split && b.y + b.h >= innerHeight - 1 ? 'auto' : `${b.y}px`, bottom: store.split && b.y + b.h >= innerHeight - 1 ? '0' : 'auto', width: `${b.w}px`, height: `${b.h}px` });
    root.style.setProperty('--rhwp-appkbd-room', `${Math.max(0, innerHeight - b.y)}px`);
  };
  const visibleHeight = () => {
    const r = document.getElementById('scroll-container')?.getBoundingClientRect();
    if (!r) return innerHeight;
    const above = box.y - r.top;
    return above > 120 && above < r.height ? above : r.height;
  };
  const replace = () => {
    const split = !!store.split;
    panel.classList.toggle('split', split);
    splitButton.textContent = split ? '모아 쓰기' : '좌우 분리';
    if (split) { const b = splitBox(); place({ x: 0, w: innerWidth, h: b.h, y: b.y }); }
    else place(fitBox(store[slot()] ?? null, innerWidth, innerHeight));
    panel.classList.toggle('narrow', box.w < 640);
    draw();
  };
  replace();
  const setSelecting = (on: boolean) => {
    if (selecting === on) return;
    selecting = on;
    selectButton.classList.toggle('lit', on);
    draw();
  };

  /** 문서 캐럿이 키보드에 가리면 문서를 밀어 보이게 한다. */
  const reveal = () => {
    if (!panel.classList.contains('on')) return;
    const sc = document.getElementById('scroll-container');
    const c = sc?.querySelector('.caret')?.getBoundingClientRect();
    if (!sc || !c || !c.height) return;
    // 캐럿이 키보드 옆에 있어도 그 줄을 치다 보면 키보드 뒤로 들어가므로 높이만 본다.
    if (c.bottom < box.y || c.top > box.y + box.h) return;
    const top = sc.getBoundingClientRect().top;
    const goal = box.y - 16;
    if (goal - top > c.height + 8) sc.scrollTop += c.bottom - goal;
    else sc.scrollTop -= box.y + box.h + 16 - c.top;
  };
  const revealSoon = () => { for (const ms of [30, 180]) setTimeout(reveal, ms); };

  // ── 보이기와 전환 ──
  const refresh = () => {
    const ed = host.editor();
    if (ed) {
      if (store.on) ed.setAttribute('inputmode', 'none');
      else if (ed.getAttribute('inputmode') === 'none') ed.setAttribute('inputmode', 'text');
    }
    const editing = !!store.on && !!ed && document.activeElement === ed;
    const show = editing && !hardware;
    if (show !== panel.classList.contains('on')) {
      panel.classList.toggle('on', show);
      root.classList.toggle('rhwp-appkbd-up', show);
      composer.reset();
      if (show) { seen = ''; resized(); }
    }
    opener.classList.toggle('on', editing && hardware);
  };
  /** inputmode 는 초점을 새로 받을 때 적용된다. 손가락을 뗀 때 불러야 iPad 가 키보드를 올려 준다. */
  const setOn = (on: boolean) => {
    store.on = on;
    hardware = false;
    save();
    const ed = host.editor();
    refresh();
    if (ed) { ed.blur(); ed.focus({ preventScroll: true }); }
    refresh();
    label();
  };
  document.addEventListener('focusin', () => setTimeout(refresh, 0), true);
  document.addEventListener('focusout', () => setTimeout(refresh, 0), true);
  // 돌린 직후에는 화면 크기가 몇 번에 나뉘어 바뀐다. 다 바뀐 뒤의 크기로 다시 맞춘다.
  let seen = '';
  const resized = () => {
    const size = `${innerWidth}x${innerHeight}`;
    if (!panel.classList.contains('on') || size === seen) return;
    seen = size;
    replace();
    revealSoon();
  };
  for (const type of ['resize', 'orientationchange']) {
    window.addEventListener(type, () => { for (const ms of [0, 150, 500, 1000]) setTimeout(resized, ms); });
  }
  document.getElementById('scroll-container')?.addEventListener('pointerup', () => { setSelecting(false); setTimeout(reveal, 250); }, { passive: true });
  // iPad 키보드를 올리지 않는 동안의 진짜 키 입력은 모두 매직 키보드에서 온다.
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !store.on || hardware) return;
    hardware = true;
    composer.reset();
    refresh();
  }, true);

  // ── 누르기 ── (여러 손가락을 따로 다룬다. 닿는 순간 넣어 빨리 쳐도 빠지지 않게 한다)
  const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); };
  for (const el of [panel, opener]) {
    el.addEventListener('touchstart', stop, { passive: false });
    el.addEventListener('touchmove', stop, { passive: false });
    el.addEventListener('mousedown', stop);
  }
  opener.addEventListener('pointerup', () => { hardware = false; refresh(); });

  const nearest = (x: number, y: number): HTMLElement | null => {
    let best: HTMLElement | null = null;
    let min = Infinity;
    for (const el of keysBox.querySelectorAll<HTMLElement>('.akk:not(.gap)')) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      if (d < min) { min = d; best = el; }
    }
    // 좌우 분리 자판의 가운데 빈 곳은 글쇠가 아니다.
    return min < 24 ? best : null;
  };
  interface Held { el: HTMLElement; id: string; x: number; m: KeyMods; timer?: ReturnType<typeof setTimeout>; /** 이미 처리했다 */ done?: boolean; /** 뗄 때 보낼 단축키 */ combo?: boolean }
  const held = new Map<number, Held>();
  let drag: { id: number; kind: 'move' | 'size'; x: number; y: number; from: Box; gap: number } | null = null;

  const mods = (): KeyMods => ({ shift: shift === 1, ctrl: ctrl.on, alt: alt.on });
  /** 한 번 쓴 Shift·Ctrl·Alt 을 푼다. 누른 채 치는 동안에는 떼기 전까지 듣는다. */
  const consume = () => {
    let changed = false;
    if (shiftHeld) shiftUsed = true;
    else if (shift === 1) { shift = 0; changed = true; }
    for (const k of [ctrl, alt]) {
      if (k.held) k.used = true;
      else if (k.on) { k.on = false; changed = true; }
    }
    if (changed) draw();
  };
  const act = (id: string, m: KeyMods = mods()) => {
    if (id === 'ctrl' || id === 'alt') {
      const k = id === 'ctrl' ? ctrl : alt;
      k.on = !k.on; k.held = k.on; k.used = false;
      draw();
      return;
    }
    if (id === 'shift') {
      const now = performance.now();
      shift = shift === 0 ? 1 : shift === 1 && now - shiftAt < 350 ? 2 : 0;
      shiftAt = now;
      shiftHeld = shift === 1;
      shiftUsed = false;
      draw();
    } else if (id === 'caps') { shift = shift === 2 ? 0 : 2; draw();
    } else if (id === 'sym') { mode = mode === 'sym' ? letters : 'sym'; if (shift === 1) shift = 0; draw(); }
    else if (id === 'lang') { letters = letters === 'ko' ? 'en' : 'ko'; mode = letters; if (shift === 1) shift = 0; composer.reset(); draw(); }
    else if (id === 'select') { composer.reset(); setSelecting(!selecting); }
    else if (id === 'hide' || id === 'system' || id === 'split' || id.startsWith('run:')) { /* 손가락을 뗄 때 */ }
    else if (id.length === 1) {
      setSelecting(false);
      if (id === ' ') typeSpace(); else { spaceAt = -Infinity; type(face(id)); }
      consume();
      revealSoon();
    } else {
      if (id.startsWith('Arrow')) press(id, selecting ? { ...m, shift: true } : m);
      else { setSelecting(false); press(id, m); }
      consume();
      revealSoon();
    }
  };

  /** 스페이스는 옆으로 쓸 수 있어 뗄 때 넣는다. 그 전에 다른 글쇠가 눌리면 순서가 바뀌지 않게 먼저 넣는다. */
  const flushSpace = () => {
    for (const h of held.values()) if (h.id === ' ' && !h.done) { h.done = true; act(' '); }
  };

  panel.addEventListener('pointerdown', (e) => {
    stop(e);
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>('.akb');
    const kind = t.closest('.akm') ? 'move' : b?.dataset.id === 'size' ? 'size' : null;
    if (kind) {
      if (!drag) drag = { id: e.pointerId, kind, x: e.clientX, y: e.clientY, from: box, gap: splitBox().gap };
      try { panel.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
      return;
    }
    const el = b ?? (keysBox.contains(t) || t === panel ? nearest(e.clientX, e.clientY) : null);
    const id = el?.dataset.id;
    if (!el || !id) return;
    el.classList.add('down');
    flushSpace();
    const m = mods();
    const h: Held = { el, id, x: e.clientX, m };
    held.set(e.pointerId, h);
    if (id === ' ') return;
    // 글자 단축키는 뗄 때 보낸다 — 붙이기·저장·인쇄 창은 손가락을 뗀 때에만 iPad 가 허락한다.
    if (id.length === 1 && (m.ctrl || m.alt || host.chordOpen())) { h.combo = true; consume(); return; }
    act(id, m);
    if (REPEATS.has(id)) {
      const again = () => { act(id, m); h.timer = setTimeout(again, REPEAT_MS); };
      h.timer = setTimeout(again, REPEAT_DELAY_MS);
    }
  });
  window.addEventListener('pointermove', (e) => {
    const h = held.get(e.pointerId);
    if (h?.id === ' ' && !h.done && Math.abs(e.clientX - h.x) > SWIPE_PX) { h.done = true; act('lang'); return; }
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const f = drag.from;
    if (store.split) {
      // 위 막대는 위아래로만 옮기고, ⤢ 는 높이(위아래)와 가운데 간격(좌우)을 바꾼다.
      const next = drag.kind === 'move' ? { h: f.h, y: f.y + dy, gap: drag.gap }
        : { h: f.h - dy, y: f.y + f.h - Math.max(220, Math.min(innerHeight * 0.6, f.h - dy)), gap: drag.gap + dx / 45 };
      store[`s${slot()}`] = fitSplit(next, innerWidth, innerHeight);
      replace();
      return;
    }
    if (drag.kind === 'move') place(fitBox({ ...f, x: f.x + dx, y: f.y + dy }, innerWidth, innerHeight));
    else {
      // 오른쪽 위 모서리를 끈다 — 왼쪽 아래는 제자리에 둔다.
      const n = fitBox({ w: Math.min(f.w + dx, innerWidth - f.x - 8), h: Math.min(f.h - dy, f.y + f.h - 60), x: f.x, y: 0 }, innerWidth, innerHeight);
      place({ ...n, x: f.x, y: f.y + f.h - n.h });
    }
  });
  const release = (e: PointerEvent) => {
    if (drag?.id === e.pointerId) {
      drag = null;
      if (!store.split) store[slot()] = box;
      save();
      reveal();
      return;
    }
    const h = held.get(e.pointerId);
    if (!h) return;
    held.delete(e.pointerId);
    clearTimeout(h.timer);
    h.el.classList.remove('down');
    if (h.id === 'shift') {
      shiftHeld = false;
      if (shiftUsed && shift === 1) { shift = 0; draw(); }
    }
    if (h.id === 'ctrl' || h.id === 'alt') {
      const k = h.id === 'ctrl' ? ctrl : alt;
      k.held = false;
      if (k.used && k.on) { k.on = false; draw(); }
    }
    if (e.type !== 'pointerup') return;
    if (h.id === ' ' && !h.done) act(' ');
    if (h.combo) {
      composer.reset();
      const { key, code } = physicalKey(h.id);
      host.pressKey(key, { ...h.m, code });
      setSelecting(false);
      revealSoon();
    }
    if (h.id === 'system') setOn(false);
    else if (h.id === 'split') { store.split = !store.split; save(); replace(); revealSoon(); }
    else if (h.id.startsWith('run:')) { composer.reset(); host.run(h.id.slice(4)); setSelecting(false); revealSoon(); }
    else if (h.id === 'hide') { setSelecting(false); composer.reset(); host.editor()?.blur(); }
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  // ── 켜는 곳: 도구 메뉴와 「끌어서 이동」 막대 ──
  const item = document.createElement('div');
  item.className = 'md-item';
  item.id = 'rhwp-appkbd-item';
  item.innerHTML = '<span class="md-icon"></span><span class="md-label"></span>';
  const label = () => { item.lastElementChild!.textContent = store.on ? 'iPad 키보드로 바꾸기' : '앱 키보드 쓰기(중간 크기)'; };
  label();
  item.addEventListener('click', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    setOn(!store.on);
  });
  document.querySelector('.menu-item[data-menu="tool"] .menu-dropdown')?.appendChild(item);
  const pad = document.getElementById('rhwp-cursor-pad');
  if (pad) {
    const b = document.createElement('div');
    b.className = 'rcp-btn rcp-appkbd';
    b.style.cssText = 'font-size:13px;padding:0 12px';
    b.textContent = '앱 키보드';
    b.setAttribute('role', 'button');
    b.addEventListener('pointerup', () => setOn(true));
    pad.insertBefore(b, pad.querySelector('.rcp-close'));
  }
  refresh();
}

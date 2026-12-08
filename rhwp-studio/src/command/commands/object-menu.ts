/**
 * [iPad fix31] 그림·개체 오른쪽 단추 메뉴(한컴 「개체」 문맥 메뉴)의 명령.
 *
 *  - 본문과의 배치: 글자처럼 취급 · 어울림 · 자리 차지 · 글 앞으로 · 글 뒤로
 *  - 개체 모양 복사 / 붙이기 (크기·테두리·그림 효과·여백·배치 중 고른 것)
 *  - 자르기: 그림의 조절점을 끌면 크기를 바꾸는 대신 그 쪽을 잘라 낸다
 *
 * 변경은 개체 속성 대화상자와 같은 setter 와 되돌리기(스냅샷) 경로를 쓴다.
 */
import type { CommandDef, CommandServices } from '../types';
import { getObjectProps, setObjectProps, type ObjectPropsRef } from '@/engine/object-props';
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';

type InputHandlerLike = NonNullable<ReturnType<CommandServices['getInputHandler']>>;

export type WrapChoice = 'tac' | 'Square' | 'TopAndBottom' | 'InFrontOfText' | 'BehindText';

/** 배치를 바꿀 수 있는 선택(수식·여러 개 선택 제외) */
function singleObjectRef(services: CommandServices): { ih: InputHandlerLike; ref: ObjectPropsRef } | null {
  const ih = services.getInputHandler();
  if (!ih) return null;
  if (ih.isMultiPictureSelection?.()) return null;
  const ref = ih.getSelectedPictureRef();
  if (!ref || ref.type === 'equation') return null;
  return { ih, ref: ref as ObjectPropsRef };
}

function readProps(services: CommandServices, ref: ObjectPropsRef): Record<string, unknown> | null {
  try {
    return getObjectProps(services.wasm, ref);
  } catch {
    return null;
  }
}

/** 선택 개체의 지금 배치 — 메뉴의 체크 표시에 쓴다. */
export function currentWrapOfSelection(services: CommandServices): WrapChoice | null {
  const sel = singleObjectRef(services);
  if (!sel) return null;
  const props = readProps(services, sel.ref);
  if (!props) return null;
  if (props.treatAsChar) return 'tac';
  const wrap = String(props.textWrap ?? '');
  return (['Square', 'TopAndBottom', 'InFrontOfText', 'BehindText'] as const).find((w) => w === wrap) ?? null;
}

/** 개체 변경을 스냅샷으로 기록해 되돌리기가 되게 한다(개체 속성 대화상자와 같은 경로). */
function applyWithUndo(ih: InputHandlerLike, services: CommandServices, ref: ObjectPropsRef, patch: Record<string, unknown>, opType: string): void {
  const pos = ih.getPositionOutsideSelectedPicture?.() ?? ih.getCursorPosition();
  ih.executeOperation({
    kind: 'snapshot',
    operationType: opType,
    operation: () => {
      setObjectProps(services.wasm, ref, patch);
      return pos;
    },
  });
}

function wrapCommand(id: string, choice: WrapChoice, label: string): CommandDef {
  return {
    id,
    label,
    canExecute: (ctx) => ctx.inPictureObjectSelection,
    execute(services) {
      const sel = singleObjectRef(services);
      if (!sel) return;
      const props = readProps(services, sel.ref);
      if (!props) return;
      let patch: Record<string, unknown>;
      if (choice === 'tac') {
        patch = { treatAsChar: !props.treatAsChar };
      } else {
        if (!props.treatAsChar && props.textWrap === choice) return;
        // 한컴처럼 배치를 고르면 글자처럼 취급은 풀린다.
        patch = props.treatAsChar ? { treatAsChar: false, textWrap: choice } : { textWrap: choice };
      }
      applyWithUndo(sel.ih, services, sel.ref, patch, 'objectWrap');
    },
  };
}

// ─── 개체 모양 복사 / 붙이기 ───────────────────────────────────────

type StyleGroup = 'size' | 'border' | 'effect' | 'margin' | 'wrap';

const STYLE_KEYS: Record<StyleGroup, string[]> = {
  size: ['width', 'height'],
  border: ['borderColor', 'borderWidth'],
  effect: ['brightness', 'contrast', 'effect', 'transparency'],
  margin: [
    'paddingLeft', 'paddingTop', 'paddingRight', 'paddingBottom',
    'outerMarginLeft', 'outerMarginTop', 'outerMarginRight', 'outerMarginBottom',
  ],
  wrap: ['treatAsChar', 'textWrap'],
};

const STYLE_LABELS: Record<StyleGroup, string> = {
  size: '크기',
  border: '테두리 선(색·굵기)',
  effect: '그림 효과(밝기·대비·효과·투명도)',
  margin: '여백(안쪽·바깥)',
  wrap: '본문과의 배치(글자처럼 취급 포함)',
};

const STYLE_GROUPS: StyleGroup[] = ['size', 'border', 'effect', 'margin', 'wrap'];
const STYLE_CHOICE_KEY = 'rhwp-object-style-groups';

let styleClipboard: { patch: Record<string, unknown>; sourceType: string } | null = null;

export function hasObjectStyleClipboard(): boolean {
  return styleClipboard !== null;
}

function rememberedGroups(): Set<StyleGroup> {
  try {
    const raw = localStorage.getItem(STYLE_CHOICE_KEY);
    if (raw) return new Set(JSON.parse(raw) as StyleGroup[]);
  } catch { /* 기본값 */ }
  return new Set<StyleGroup>(['border', 'effect']);
}

class ObjectStyleCopyDialog extends ModalDialog {
  private checks = new Map<StyleGroup, HTMLInputElement>();

  constructor(
    private props: Record<string, unknown>,
    private sourceType: string,
  ) {
    super('개체 모양 복사', 380);
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'obj-style-body';
    const note = document.createElement('div');
    note.textContent = '복사할 모양을 고르세요. 다른 개체를 고른 뒤 「개체 모양 붙이기」로 붙입니다.';
    note.style.cssText = 'font-size:12px;color:#555;margin-bottom:8px;line-height:1.5';
    body.appendChild(note);
    const chosen = rememberedGroups();
    for (const g of STYLE_GROUPS) {
      const available = STYLE_KEYS[g].some((k) => this.props[k] !== undefined);
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:32px;font-size:13px';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = available && chosen.has(g);
      input.disabled = !available;
      input.dataset.styleGroup = g;
      input.style.cssText = 'width:18px;height:18px';
      label.append(input, document.createTextNode(STYLE_LABELS[g]));
      if (!available) label.style.color = '#999';
      body.appendChild(label);
      this.checks.set(g, input);
    }
    return body;
  }

  protected onConfirm(): boolean | void {
    const groups = STYLE_GROUPS.filter((g) => this.checks.get(g)?.checked);
    if (groups.length === 0) {
      showToast({ message: '복사할 모양을 하나 이상 고르세요.', durationMs: 2500 });
      return false;
    }
    const patch: Record<string, unknown> = {};
    for (const g of groups) {
      for (const k of STYLE_KEYS[g]) {
        if (this.props[k] !== undefined) patch[k] = this.props[k];
      }
    }
    styleClipboard = { patch, sourceType: this.sourceType };
    try { localStorage.setItem(STYLE_CHOICE_KEY, JSON.stringify(groups)); } catch { /* 무시 */ }
    showToast({ message: '개체 모양을 복사했습니다. 붙일 개체를 고른 뒤 「개체 모양 붙이기」를 누르세요.', durationMs: 3000 });
  }
}

// ─── 자르기 ──────────────────────────────────────────────────────

export const objectMenuCommands: CommandDef[] = [
  wrapCommand('object:wrap-tac', 'tac', '글자처럼 취급'),
  wrapCommand('object:wrap-square', 'Square', '어울림'),
  wrapCommand('object:wrap-topbottom', 'TopAndBottom', '자리 차지'),
  wrapCommand('object:wrap-front', 'InFrontOfText', '글 앞으로'),
  wrapCommand('object:wrap-behind', 'BehindText', '글 뒤로'),
  {
    id: 'object:style-copy',
    opensDialog: true,
    label: '개체 모양 복사',
    shortcutLabel: 'Alt+Shift+C',
    canExecute: (ctx) => ctx.inPictureObjectSelection,
    execute(services) {
      const sel = singleObjectRef(services);
      if (!sel) return;
      const props = readProps(services, sel.ref);
      if (!props) return;
      new ObjectStyleCopyDialog(props, sel.ref.type).show();
    },
  },
  {
    id: 'object:style-paste',
    label: '개체 모양 붙이기',
    shortcutLabel: 'Alt+Shift+V',
    canExecute: (ctx) => ctx.inPictureObjectSelection && styleClipboard !== null,
    execute(services) {
      const sel = singleObjectRef(services);
      if (!sel || !styleClipboard) return;
      const props = readProps(services, sel.ref);
      if (!props) return;
      // 붙일 개체에 없는 속성(예: 도형에 그림 효과)은 빼고, 크기 고정 개체는 크기를 빼고 붙인다.
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(styleClipboard.patch)) {
        if (props[k] === undefined) continue;
        if ((k === 'width' || k === 'height') && props.sizeProtect) continue;
        if (props[k] !== v) patch[k] = v;
      }
      if (Object.keys(patch).length === 0) {
        showToast({ message: '이미 같은 모양입니다.', durationMs: 2000 });
        return;
      }
      applyWithUndo(sel.ih, services, sel.ref, patch, 'objectStylePaste');
    },
  },
  {
    id: 'object:crop',
    label: '자르기',
    canExecute: (ctx) => ctx.inPictureObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const ref = ih.getSelectedPictureRef();
      if (!ref || ref.type !== 'image' || ih.isMultiPictureSelection?.()) {
        showToast({ message: '자르기는 그림 하나를 골랐을 때 쓸 수 있습니다.', durationMs: 2500 });
        return;
      }
      const props = readProps(services, ref as ObjectPropsRef);
      if (props && Number(props.rotationAngle ?? 0) % 360 !== 0) {
        showToast({ message: '돌린 그림은 자를 수 없습니다. 회전을 0°로 되돌린 뒤 잘라 주세요.', durationMs: 3500 });
        return;
      }
      ih.setPictureCropMode(true);
      showToast({
        message: '자르기: 그림 테두리의 조절점을 안쪽으로 끌면 그만큼 잘려 나갑니다. 마치려면 그림 밖을 누르거나 Esc.',
        durationMs: 4500,
      });
    },
  },
];

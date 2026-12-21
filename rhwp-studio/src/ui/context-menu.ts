import type { CommandDispatcher } from '@/command/dispatcher';
import type { CommandRegistry } from '@/command/registry';
import { formatShortcutLabel } from '@/engine/navigation-keymap';
import { suppressNativeEditMenu, installSecondaryClickGuard, takeEarlySuppression } from './native-edit-menu';

/** 컨텍스트 메뉴 항목 정의 */
export interface ContextMenuItem {
  type: 'command' | 'separator' | 'submenu';
  commandId?: string;
  params?: Record<string, unknown>;
  label?: string;
  /** [iPad fix31] 체크 표시(지금 고른 배치 등) */
  checked?: boolean;
  /** [iPad fix31] 하위 메뉴(type: 'submenu') */
  children?: ContextMenuItem[];
  /** [iPad fix31] 명령이 켜져 있어도 이 자리에서는 흐리게(예: 묶음 아닌 개체의 개체 풀기) */
  disabled?: boolean;
}

/**
 * 우클릭 컨텍스트 메뉴
 *
 * - show()로 화면 좌표에 메뉴 표시
 * - CommandDispatcher 연동: canExecute 체크로 비활성 항목 표시
 * - ESC / 외부 클릭으로 닫기
 */
export class ContextMenu {
  private el: HTMLDivElement | null = null;
  private escHandler: ((e: KeyboardEvent) => void) | null = null;
  private outsideHandler: ((e: MouseEvent) => void) | null = null;
  /** [iPad fix35] 메뉴를 여느라 풀어 둔 입력칸 초점을 되돌린다. */
  private restoreFocus: (() => void) | null = null;

  constructor(
    private dispatcher: CommandDispatcher,
    private registry: CommandRegistry,
  ) {
    installSecondaryClickGuard();
  }

  /** 메뉴 항목들을 container 에 채운다(하위 메뉴는 재귀). */
  private fill(menu: HTMLElement, items: ContextMenuItem[]): void {
    for (const item of items) {
      if (item.type === 'separator') {
        // 맨 앞·연속 구분선은 넣지 않는다(항목이 빠져도 모양이 깨지지 않게).
        const last = menu.lastElementChild;
        if (!last || last.classList.contains('md-sep')) continue;
        const sep = document.createElement('div');
        sep.className = 'md-sep';
        menu.appendChild(sep);
        continue;
      }

      if (item.type === 'submenu') {
        const row = document.createElement('div');
        row.className = 'md-item cm-sub';
        const check = document.createElement('span');
        check.className = 'cm-check';
        row.appendChild(check);
        row.appendChild(document.createTextNode(item.label ?? ''));
        const arrow = document.createElement('span');
        arrow.className = 'cm-arrow';
        arrow.textContent = '›';
        row.appendChild(arrow);
        const panel = document.createElement('div');
        panel.className = 'context-menu cm-sub-panel';
        this.fill(panel, item.children ?? []);
        row.appendChild(panel);
        if (!panel.querySelector('.md-item:not(.disabled)')) row.classList.add('disabled');
        const open = () => {
          if (row.classList.contains('disabled')) return;
          menu.querySelectorAll(':scope > .cm-sub.open').forEach((o) => { if (o !== row) o.classList.remove('open'); });
          row.classList.add('open');
          this.placeSubmenu(row, panel);
        };
        row.addEventListener('mouseenter', open);
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          if ((e.target as HTMLElement).closest('.cm-sub-panel') !== null) return;
          if (row.classList.contains('open')) row.classList.remove('open');
          else open();
        });
        menu.appendChild(row);
        continue;
      }

      const cmdId = item.commandId!;
      const def = this.registry.get(cmdId);
      if (!def) continue;

      const row = document.createElement('div');
      row.className = 'md-item';
      row.dataset.cmd = cmdId;

      // canExecute 체크
      if (item.disabled || !this.dispatcher.isEnabled(cmdId)) {
        row.classList.add('disabled');
      }

      const check = document.createElement('span');
      check.className = 'cm-check';
      if (item.checked) {
        check.textContent = '✓';
        row.classList.add('checked');
        row.setAttribute('aria-checked', 'true');
      }
      row.appendChild(check);

      // 레이블
      const labelSpan = document.createTextNode(item.label ?? def.label);
      row.appendChild(labelSpan);

      // 단축키 표시
      if (def.shortcutLabel) {
        const shortcut = document.createElement('span');
        shortcut.className = 'md-shortcut';
        shortcut.textContent = formatShortcutLabel(def.shortcutLabel);
        row.appendChild(shortcut);
      }

      // 클릭 핸들러
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (row.classList.contains('disabled')) return;
        this.hide();
        this.dispatcher.dispatch(cmdId, item.params);
      });

      menu.appendChild(row);
    }
    // 끝 구분선 제거
    while (menu.lastElementChild?.classList.contains('md-sep')) menu.lastElementChild.remove();
  }

  /** 하위 메뉴를 오른쪽에(넘치면 왼쪽에) 붙인다. */
  private placeSubmenu(row: HTMLElement, panel: HTMLElement): void {
    panel.style.left = '';
    panel.style.top = '';
    const r = row.getBoundingClientRect();
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    let left = r.right - 2;
    if (left + pw > window.innerWidth) left = Math.max(0, r.left - pw + 2);
    let top = r.top - 4;
    if (top + ph > window.innerHeight) top = Math.max(0, window.innerHeight - ph - 2);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  /** clientX/Y에 메뉴를 표시한다 */
  show(x: number, y: number, items: ContextMenuItem[]): void {
    this.hide();
    // [iPad fix35] iPadOS 편집 메뉴(검정)가 앱 메뉴와 겹쳐 뜨지 않게 입력칸 초점을 잠시 푼다.
    this.restoreFocus = takeEarlySuppression() ?? suppressNativeEditMenu();

    const menu = document.createElement('div');
    menu.className = 'context-menu';
    this.fill(menu, items);

    document.body.appendChild(menu);
    this.el = menu;

    // 화면 경계 보정
    const rect = menu.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (x + rect.width > vw) x = vw - rect.width - 2;
    if (y + rect.height > vh) y = vh - rect.height - 2;
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;

    // ESC 닫기
    this.escHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.hide();
      }
    };
    document.addEventListener('keydown', this.escHandler, true);

    // 외부 클릭 닫기 (다음 이벤트 루프에서 등록)
    requestAnimationFrame(() => {
      this.outsideHandler = (e: MouseEvent) => {
        if (this.el && !this.el.contains(e.target as Node)) {
          this.hide();
        }
      };
      document.addEventListener('mousedown', this.outsideHandler, true);
    });
  }

  /** 메뉴를 닫는다 */
  hide(): void {
    if (this.escHandler) {
      document.removeEventListener('keydown', this.escHandler, true);
      this.escHandler = null;
    }
    if (this.outsideHandler) {
      document.removeEventListener('mousedown', this.outsideHandler, true);
      this.outsideHandler = null;
    }
    this.el?.remove();
    this.el = null;
    const restore = this.restoreFocus;
    this.restoreFocus = null;
    restore?.();
  }

  /** 메뉴가 열려있는가? */
  get isOpen(): boolean {
    return this.el !== null;
  }

  dispose(): void {
    this.hide();
  }
}

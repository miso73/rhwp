import { compareFontNames } from '../core/font-name-order.ts';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { EventBus } from '@/core/event-bus';
import type { CharProperties, ParaProperties } from '@/core/types';
import type { CommandDispatcher } from '@/command/dispatcher';
import { userSettings } from '@/core/user-settings';
import type { FontSet } from '@/core/user-settings';
import { getLocalFonts } from '@/core/local-fonts';
import { getUserFontNames } from '@/view/user-fonts';

import { t } from '../i18n/index.ts';
type FontMenuCategory = 'all' | 'current' | 'document' | 'fontSets' | 'system';

interface FontMenuEntry {
  value: string;
  label: string;
}

const BUILTIN_BASE_FONTS = ['함초롬바탕', '함초롬돋움', '맑은 고딕', '나눔고딕', '바탕', '돋움', '궁서'];
/** 기본 목록 + [#9804 후속] 이 기기에 등록한 내 글꼴(눈누 글꼴·사용자 글꼴 파일). */
function baseFonts(): string[] {
  return [...new Set([...BUILTIN_BASE_FONTS, ...getUserFontNames()])];
}

const FONT_MENU_CATEGORIES: ReadonlyArray<{ id: FontMenuCategory; label: string }> = [
  { id: 'all', label: t('dialog.toolbar.label') },
  { id: 'current', label: t('dialog.toolbar.label.xd6736f') },
  { id: 'document', label: t('dialog.toolbar.label.x59330b') },
  { id: 'fontSets', label: t('dialog.toolbar.label.xfef286') },
  { id: 'system', label: t('dialog.toolbar.label.x8a1767') },
];

/** 서식 도구 모음 (style-bar) 컨트롤러 */
export class Toolbar {
  private styleName: HTMLSelectElement;
  private fontName: HTMLSelectElement;
  private fontSize: HTMLInputElement;
  private btnBold: HTMLButtonElement;
  private btnItalic: HTMLButtonElement;
  private btnUnderline: HTMLButtonElement;
  private btnStrike: HTMLButtonElement;
  private btnTextColor: HTMLButtonElement;
  private colorPicker: HTMLInputElement;
  private colorBar: HTMLElement;
  private btnHighlight: HTMLButtonElement;
  private highlightDropdown: HTMLElement;
  private highlightBar: HTMLElement;
  private highlightColor = '#ffff00';
  private btnSizeUp: HTMLButtonElement;
  private btnSizeDown: HTMLButtonElement;
  private charfxDropdown: HTMLElement;
  private charfxBtn: HTMLButtonElement;
  private charfxIcon: HTMLElement;
  private charfxMenu: HTMLElement;
  private lsSelect: HTMLSelectElement;
  private btnLsUp: HTMLButtonElement;
  private btnLsDown: HTMLButtonElement;
  private fontLang: HTMLSelectElement;
  private alignButtons: Array<{ button: HTMLButtonElement; alignment: string }> = [];

  private enabled = false;
  private styleDropdownInitialized = false;
  private styleMenu: HTMLElement | null = null;
  private styleMenuIndex = 0;
  /** 한컴형 글꼴 메뉴. native select는 선택값/접근성 호환 상태로 유지한다. */
  private fontMenu: HTMLElement | null = null;
  private fontMenuCategory: FontMenuCategory = 'document';
  private fontMenuDocumentFonts: string[] = [];
  private fontMenuCleanup: (() => void) | null = null;
  /** 글꼴 메뉴에서 화살표 키로 고른 항목 번호(-1: 없음) */
  private fontMenuActive = -1;
  /** 마지막으로 받은 fontFamilies (언어별 7개 배열) */
  private lastFontFamilies?: string[];

  constructor(
    private container: HTMLElement,
    private wasm: WasmBridge,
    private eventBus: EventBus,
    private dispatcher: CommandDispatcher,
  ) {
    this.styleName = container.querySelector('#style-name')!;
    this.fontName = container.querySelector('#font-name')!;
    this.fontSize = container.querySelector('#font-size')!;
    this.btnBold = container.querySelector('#btn-bold')!;
    this.btnItalic = container.querySelector('#btn-italic')!;
    this.btnUnderline = container.querySelector('#btn-underline')!;
    this.btnStrike = container.querySelector('#btn-strike')!;
    this.btnTextColor = container.querySelector('#btn-text-color')!;
    this.colorPicker = container.querySelector('#text-color-picker')!;
    this.colorBar = container.querySelector('#color-bar')!;
    this.btnHighlight = container.querySelector('#btn-highlight')!;
    this.highlightDropdown = container.querySelector('#highlight-dropdown')!;
    this.highlightBar = container.querySelector('#highlight-bar')!;
    this.btnSizeUp = container.querySelector('#btn-size-up')!;
    this.btnSizeDown = container.querySelector('#btn-size-down')!;
    this.charfxDropdown = container.querySelector('#charfx-dropdown')!;
    this.charfxBtn = container.querySelector('#btn-charfx')!;
    this.charfxIcon = container.querySelector('#charfx-icon')!;
    this.charfxMenu = container.querySelector('#charfx-menu')!;
    this.lsSelect = container.querySelector('#linespacing-select')!;
    this.btnLsUp = container.querySelector('#btn-ls-up')!;
    this.btnLsDown = container.querySelector('#btn-ls-down')!;
    this.fontLang = container.querySelector('#font-lang')!;

    this.setupFormatButtons();
    this.setupCharfxDropdown();
    this.setupLineSpacingDropdown();
    this.setupFontControls();
    this.setupColorPicker();
    this.setupHighlightPicker();
    this.setupAlignButtons();
    this.setupBulletPopup();
    this.setupStyleDropdown();

    eventBus.on('cursor-format-changed', (props) => {
      this.updateState(props as CharProperties);
    });

    eventBus.on('cursor-para-changed', (props) => {
      this.updateParaState(props as ParaProperties);
    });

    eventBus.on('cursor-style-changed', (info) => {
      this.updateStyleState(info as { id: number; name: string });
    });

    eventBus.on('local-fonts-changed', () => {
      this.refreshFontDropdown();
    });
  }

  /** B/I/U/S 토글 버튼 클릭 이벤트 → 커맨드 디스패치 */
  private setupFormatButtons(): void {
    const buttons: [HTMLButtonElement, string][] = [
      [this.btnBold, 'format:bold'],
      [this.btnItalic, 'format:italic'],
      [this.btnUnderline, 'format:underline'],
      [this.btnStrike, 'format:strikethrough'],
    ];
    for (const [btn, cmdId] of buttons) {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.dispatcher.dispatch(cmdId);
      });
      btn.addEventListener('click', (event) => {
        // 키보드 Enter/Space가 만드는 click에는 선행 mousedown이 없다.
        if (event.detail === 0) this.dispatcher.dispatch(cmdId);
      });
    }
  }

  /** 글자 효과 드롭다운 설정 */
  private setupCharfxDropdown(): void {
    // 버튼 클릭 → 드롭다운 열기/닫기
    this.charfxBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.charfxDropdown.classList.toggle('open');
    });

    // 메뉴 항목 클릭 → 커맨드 디스패치 + 닫기
    this.charfxMenu.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const item = (e.target as HTMLElement).closest('.sb-dropdown-item') as HTMLElement | null;
      if (!item) return;
      const fmt = item.dataset.format;
      if (fmt) {
        this.dispatcher.dispatch(`format:${fmt}`);
      }
      this.charfxDropdown.classList.remove('open');
    });

    // 외부 클릭 시 닫기
    document.addEventListener('mousedown', (e) => {
      if (!this.charfxDropdown.contains(e.target as Node)) {
        this.charfxDropdown.classList.remove('open');
      }
    });
  }

  /** 줄 간격 셀렉트 + 증감 버튼 + 더블클릭 직접 입력 설정 */
  private setupLineSpacingDropdown(): void {
    // 셀렉트 변경 → 적용
    this.lsSelect.addEventListener('change', () => {
      const val = Number(this.lsSelect.value);
      if (val > 0) this.dispatcher.dispatch('format:line-spacing', { value: val });
    });

    // 더블클릭 → 직접 입력 모드
    this.lsSelect.addEventListener('dblclick', (e) => {
      e.preventDefault();
      const curVal = this.lsSelect.value;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'sb-ls-select';
      input.style.textAlign = 'center';
      input.value = curVal;
      this.lsSelect.style.display = 'none';
      this.lsSelect.parentElement!.insertBefore(input, this.lsSelect);
      input.focus();
      input.select();

      const commit = () => {
        const num = parseInt(input.value, 10);
        // format:line-spacing-increase 커맨드(format.ts)와 동일하게 500%로 상한 clamp
        if (num > 0) {
          const clamped = Math.min(500, num);
          this.ensureLsOption(clamped);
          this.lsSelect.value = String(clamped);
          this.dispatcher.dispatch('format:line-spacing', { value: clamped });
        }
        input.remove();
        this.lsSelect.style.display = '';
      };

      input.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') { ke.preventDefault(); commit(); }
        else if (ke.key === 'Escape') { input.remove(); this.lsSelect.style.display = ''; }
      });
      input.addEventListener('blur', commit);
    });

    // ▲ 버튼: +5%
    this.btnLsUp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const cur = Number(this.lsSelect.value) || 160;
      const next = Math.min(500, cur + 5);
      this.ensureLsOption(next);
      this.lsSelect.value = String(next);
      this.dispatcher.dispatch('format:line-spacing', { value: next });
    });

    // ▼ 버튼: -5%
    this.btnLsDown.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const cur = Number(this.lsSelect.value) || 160;
      const next = Math.max(5, cur - 5);
      this.ensureLsOption(next);
      this.lsSelect.value = String(next);
      this.dispatcher.dispatch('format:line-spacing', { value: next });
    });
  }

  /** 프리셋에 없는 줄간격 값이면 option을 동적 추가한다 */
  private ensureLsOption(val: number): void {
    const str = String(val);
    if (!this.lsSelect.querySelector(`option[value="${str}"]`)) {
      const opt = document.createElement('option');
      opt.value = str;
      opt.textContent = `${val} %`;
      // 올바른 위치에 삽입 (정렬 순서)
      let inserted = false;
      for (const existing of this.lsSelect.options) {
        if (Number(existing.value) > val) {
          this.lsSelect.insertBefore(opt, existing);
          inserted = true;
          break;
        }
      }
      if (!inserted) this.lsSelect.appendChild(opt);
    }
  }

  /** 글꼴 선택 + 크기 변경 이벤트 */
  private setupFontControls(): void {
    this.populateFontSetOptions();

    // native select는 선택값과 기존 자동화 호환에만 사용한다. 실제 목록은 범주형 메뉴로 연다.
    this.fontName.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.toggleFontMenu();
    });
    this.fontName.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.openFontMenu();
      } else if (event.key === 'Escape') {
        this.closeFontMenu();
      }
    });

    this.fontName.addEventListener('change', () => {
      const name = this.fontName.value;
      if (!name) return;

      // 대표 글꼴 세트 선택인지 확인
      const fontSet = this.findFontSetByName(name);
      if (fontSet) {
        this.applyFontSet(fontSet);
        return;
      }

      const langVal = this.fontLang.value;
      if (langVal === 'all') {
        // 전체 언어 일괄 적용
        const fontId = this.wasm.findOrCreateFontId(name);
        if (fontId >= 0) {
          this.eventBus.emit('format-char', { fontId } as CharProperties);
        }
      } else {
        // 특정 언어만 적용 (fontIds 배열)
        const langIdx = parseInt(langVal, 10);
        const fontId = this.wasm.findOrCreateFontIdForLang(langIdx, name);
        if (fontId >= 0 && this.lastFontFamilies) {
          // 현재 fontIds를 기반으로 해당 언어만 교체
          const ids: number[] = [];
          for (let i = 0; i < 7; i++) {
            if (i === langIdx) {
              ids.push(fontId);
            } else {
              // 다른 언어는 현재 글꼴 ID 유지 (기존 값 조회)
              const existingName = this.lastFontFamilies[i] || this.lastFontFamilies[0];
              ids.push(this.wasm.findOrCreateFontIdForLang(i, existingName));
            }
          }
          this.eventBus.emit('format-char', { fontIds: ids } as CharProperties);
        }
      }
    });

    // 언어 선택 변경 시 해당 언어의 글꼴명을 드롭다운에 표시
    this.fontLang.addEventListener('change', () => {
      this.updateFontNameByLang();
    });

    // 크기 입력 (Enter 키로 확정)
    this.fontSize.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const pt = parseFloat(this.fontSize.value);
        if (!isNaN(pt) && pt > 0) {
          const clampedPt = Math.min(4096, Math.max(1, pt));
          this.fontSize.value = String(clampedPt);
          this.eventBus.emit('format-char', { fontSize: Math.round(clampedPt * 100) } as CharProperties);
        }
      }
    });

    // 크기 증감 버튼 (char-shape-dialog.ts의 fontSize 범위 100~409600과 동일한 1~4096pt로 clamp)
    this.btnSizeUp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const pt = parseFloat(this.fontSize.value) || 10;
      const newPt = Math.min(4096, pt + 1);
      this.fontSize.value = String(newPt);
      this.eventBus.emit('format-char', { fontSize: Math.round(newPt * 100) } as CharProperties);
    });

    this.btnSizeDown.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const pt = parseFloat(this.fontSize.value) || 10;
      const newPt = Math.max(1, pt - 1);
      this.fontSize.value = String(newPt);
      this.eventBus.emit('format-char', { fontSize: Math.round(newPt * 100) } as CharProperties);
    });
  }

  /** 글자색 팔레트 설정 (iPad 는 숨은 input[type=color] 의 프로그램 click 으로 피커가 열리지 않으므로
   *  형광펜과 같은 탭 가능한 팔레트를 쓴다. "다른 색..." 은 실제 color input 을 버튼 위에 겹쳐
   *  사용자가 직접 탭하게 해 iOS 에서도 시스템 색 선택기가 열린다.) */
  private setupColorPicker(): void {
    const PALETTE = [
      ['#000000', '#404040', '#808080', '#a6a6a6', '#d9d9d9', '#ffffff', '#1f3864'],
      ['#ff0000', '#ff8000', '#ffc000', '#00b050', '#00b0f0', '#0070c0', '#7030a0'],
      ['#c00000', '#c55a11', '#bf8f00', '#548235', '#2e75b6', '#1f4e79', '#5b2c6f'],
      ['#ff9999', '#ffcc99', '#ffe699', '#a9d08e', '#9dc3e6', '#8faadc', '#c9a0dc'],
    ];
    const dropdown = this.container.querySelector('#text-color-dropdown') as HTMLElement | null;
    const palette = this.container.querySelector('#text-color-palette') as HTMLElement | null;
    if (!dropdown || !palette) return;

    const apply = (color: string) => {
      this.colorBar.style.background = color;
      this.colorPicker.value = color;
      this.eventBus.emit('format-char', { textColor: color } as CharProperties);
      dropdown.classList.remove('open');
    };

    // 액션 행: 검정(기본) / 다른 색...
    const actRow = document.createElement('div');
    actRow.className = 'sb-hl-palette-actions';
    const btnAuto = document.createElement('button');
    btnAuto.type = 'button';
    btnAuto.textContent = '검정(기본)';
    btnAuto.addEventListener('mousedown', (e) => e.preventDefault());
    btnAuto.addEventListener('click', () => apply('#000000'));
    const otherWrap = document.createElement('span');
    otherWrap.className = 'sb-tc-other';
    const btnOther = document.createElement('button');
    btnOther.type = 'button';
    btnOther.tabIndex = -1;
    btnOther.textContent = t('dialog.toolbar.btnOther.text');
    otherWrap.appendChild(btnOther);
    // 기존 숨은 color input 을 "다른 색..." 위로 옮겨 직접 탭 대상으로 만든다.
    this.colorPicker.removeAttribute('style');
    this.colorPicker.classList.add('sb-tc-other-input');
    otherWrap.appendChild(this.colorPicker);
    actRow.appendChild(btnAuto);
    actRow.appendChild(otherWrap);

    for (const row of PALETTE) {
      const rowEl = document.createElement('div');
      rowEl.className = 'sb-hl-palette-row';
      for (const color of row) {
        const swatch = document.createElement('div');
        swatch.className = 'sb-hl-swatch';
        swatch.style.background = color;
        swatch.title = color;
        swatch.dataset.color = color;
        swatch.addEventListener('mousedown', (e) => {
          e.preventDefault();
          apply(color);
        });
        rowEl.appendChild(swatch);
      }
      palette.appendChild(rowEl);
    }
    palette.appendChild(actRow);

    // 선택(블록)은 mousedown 에서 보존하고, click 으로 팔레트를 연다.
    this.btnTextColor.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.btnTextColor.addEventListener('click', () => {
      this.highlightDropdown.classList.remove('open');
      dropdown.classList.toggle('open');
    });

    this.colorPicker.addEventListener('input', () => {
      const color = this.colorPicker.value;
      this.colorBar.style.background = color;
      this.eventBus.emit('format-char', { textColor: color } as CharProperties);
    });
    this.colorPicker.addEventListener('change', () => {
      dropdown.classList.remove('open');
    });

    dropdown.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !dropdown.classList.contains('open')) return;
      event.preventDefault();
      event.stopPropagation();
      dropdown.classList.remove('open');
      this.btnTextColor.focus();
    });
    document.addEventListener('mousedown', (e) => {
      if (!dropdown.contains(e.target as Node)) dropdown.classList.remove('open');
    });
  }

  /** 형광펜 팔레트 설정 */
  private setupHighlightPicker(): void {
    // 한컴 형광펜 색상 팔레트 (7열 × 5행 + 하단 액션)
    const PALETTE = [
      ['#ff0000', '#ff8000', '#ffff00', '#80ff00', '#00ff00', '#00ff80', '#00ffff'],
      ['#0080ff', '#0000ff', '#8000ff', '#ff00ff', '#ff0080', '#c0c0c0', '#808080'],
      ['#ff9999', '#ffcc99', '#ffff99', '#ccff99', '#99ff99', '#99ffcc', '#99ffff'],
      ['#99ccff', '#9999ff', '#cc99ff', '#ff99ff', '#ff99cc', '#e0e0e0', '#404040'],
      ['#cc0000', '#cc6600', '#cccc00', '#66cc00', '#00cc00', '#00cc66', '#00cccc'],
      ['#0066cc', '#0000cc', '#6600cc', '#cc00cc', '#cc0066', '#999999', '#000000'],
    ];

    const palette = this.container.querySelector('#highlight-palette')!;

    // "색 없음" + "다른 색..." 액션 행
    const actRow = document.createElement('div');
    actRow.className = 'sb-hl-palette-actions';
    const btnNone = document.createElement('button');
    btnNone.textContent = t('dialog.toolbar.btnNone.text');
    btnNone.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    btnNone.addEventListener('click', () => {
      this.highlightColor = '#ffffff';
      this.highlightBar.style.background = '#ffffff';
      this.eventBus.emit('highlight-pick', '#ffffff');
      this.highlightDropdown.classList.remove('open');
    });
    const btnOther = document.createElement('button');
    btnOther.textContent = t('dialog.toolbar.btnOther.text');
    const hiddenPicker = document.createElement('input');
    hiddenPicker.type = 'color';
    hiddenPicker.tabIndex = -1;
    hiddenPicker.setAttribute('aria-label', t('dialog.toolbar.setupHighlightPicker.label'));
    hiddenPicker.value = this.highlightColor;
    hiddenPicker.style.cssText = 'position:absolute;width:0;height:0;opacity:0;';
    btnOther.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    btnOther.addEventListener('click', () => {
      hiddenPicker.click();
    });
    hiddenPicker.addEventListener('input', () => {
      this.highlightColor = hiddenPicker.value;
      this.highlightBar.style.background = this.highlightColor;
      this.eventBus.emit('highlight-pick', this.highlightColor);
      this.highlightDropdown.classList.remove('open');
    });
    actRow.appendChild(btnNone);
    actRow.appendChild(btnOther);
    actRow.appendChild(hiddenPicker);
    palette.appendChild(actRow);

    // 색상 스워치 행들
    for (const row of PALETTE) {
      const rowEl = document.createElement('div');
      rowEl.className = 'sb-hl-palette-row';
      for (const color of row) {
        const swatch = document.createElement('div');
        swatch.className = 'sb-hl-swatch';
        swatch.style.background = color;
        swatch.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this.highlightColor = color;
          this.highlightBar.style.background = color;
          this.eventBus.emit('highlight-pick', color);
          this.highlightDropdown.classList.remove('open');
        });
        rowEl.appendChild(swatch);
      }
      palette.appendChild(rowEl);
    }

    // 버튼 클릭 → 팔레트 토글
    this.btnHighlight.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.btnHighlight.addEventListener('click', () => {
      // 연속 형광펜 모드 중이면 버튼 클릭으로 모드 종료
      if (this.btnHighlight.classList.contains('active')) {
        this.eventBus.emit('highlight-pen-exit');
        return;
      }
      this.container.querySelector('#text-color-dropdown')?.classList.remove('open');
      this.highlightDropdown.classList.toggle('open');
    });

    // 연속 형광펜 모드 진입/종료 시 버튼 눌림 상태 동기화
    this.eventBus.on('highlight-pen-changed', (color) => {
      this.btnHighlight.classList.toggle('active', color != null);
    });

    this.highlightDropdown.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.highlightDropdown.classList.contains('open')) return;
      event.preventDefault();
      event.stopPropagation();
      this.highlightDropdown.classList.remove('open');
      this.btnHighlight.focus();
    });

    // 외부 클릭 시 닫기
    document.addEventListener('mousedown', (e) => {
      if (!this.highlightDropdown.contains(e.target as Node)) {
        this.highlightDropdown.classList.remove('open');
      }
    });
  }

  /** 문단 정렬 버튼 이벤트 → 커맨드 디스패치 */
  private setupAlignButtons(): void {
    const aligns: [string, string, string][] = [
      ['#btn-align-left', 'left', 'format:align-left'],
      ['#btn-align-center', 'center', 'format:align-center'],
      ['#btn-align-right', 'right', 'format:align-right'],
      ['#btn-align-justify', 'justify', 'format:align-justify'],
      ['#btn-align-distribute', 'distribute', 'format:align-distribute'],
      ['#btn-align-split', 'split', 'format:align-split'],
    ];
    for (const [sel, alignment, cmdId] of aligns) {
      const btn = this.container.querySelector(sel) as HTMLButtonElement;
      if (btn) {
        this.alignButtons.push({ button: btn, alignment });
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this.dispatcher.dispatch(cmdId);
        });
        btn.addEventListener('click', (event) => {
          if (event.detail === 0) this.dispatcher.dispatch(cmdId);
        });
      }
    }
  }

  /** 글머리표 버튼 팝업 (18종 선택 그리드) */
  private setupBulletPopup(): void {
    const btn = document.getElementById('tb-bullet');
    if (!btn) return;

    const BULLETS = [
      '●', '■', '◆', '▶', '○', '□',
      '◇', '▷', '★', '☆', '♠', '♣',
      '♥', '♦', '✓', '→', '-', '·',
    ];

    let popup: HTMLDivElement | null = null;
    // 바깥 탭으로 닫기. 팝업을 닫을 때마다 반드시 해제한다 — 예전에는 항목 선택으로 닫으면
    // 이 리스너가 남아, 다음 버튼 탭(대상이 버튼 안의 글자 span)에서 새 팝업을 곧바로 닫아
    // "한 번만 되고 다음부터 안 되는" 증상이 생겼다.
    const onOutside = (e: MouseEvent) => {
      if (popup && !popup.contains(e.target as Node) && !btn.contains(e.target as Node)) {
        closePopup();
      }
    };
    const closePopup = () => {
      popup?.remove();
      popup = null;
      document.removeEventListener('mousedown', onOutside, true);
    };
    const showPopup = () => {
      if (popup) { closePopup(); return; }
      popup = document.createElement('div');
      popup.className = 'bullet-popup';
      popup.style.cssText = 'position:absolute;z-index:1000;background:var(--color-surface);border:1px solid var(--color-border);border-radius:3px;box-shadow:var(--shadow-dropdown);padding:4px;display:grid;grid-template-columns:repeat(6,1fr);gap:2px;color:var(--color-text);';
      const rect = btn.getBoundingClientRect();
      popup.style.left = `${rect.left + window.scrollX}px`;
      popup.style.top = `${rect.bottom + window.scrollY + 2}px`;
      const big = document.documentElement.classList.contains('rhwp-ios');
      const cellSize = big ? 40 : 28;
      for (const ch of BULLETS) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.style.cssText = `width:${cellSize}px;height:${cellSize}px;border:1px solid var(--color-border);border-radius:2px;background:var(--color-surface);color:var(--color-text);cursor:pointer;font-size:${big ? 20 : 16}px;display:flex;align-items:center;justify-content:center;color-scheme:inherit;`;
        cell.textContent = ch;
        cell.title = ch;
        cell.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          closePopup();
          this.dispatcher.dispatch('format:apply-bullet', { bulletChar: ch });
        });
        cell.addEventListener('mouseenter', () => { cell.style.background = 'var(--color-accent-bg)'; });
        cell.addEventListener('mouseleave', () => { cell.style.background = 'var(--color-surface)'; });
        popup.appendChild(cell);
      }
      // 글머리표 없애기
      const none = document.createElement('button');
      none.type = 'button';
      none.className = 'bullet-popup-none';
      none.textContent = '글머리표 없음';
      none.style.cssText = `grid-column:1 / -1;height:${big ? 36 : 26}px;margin-top:2px;border:1px solid var(--color-border);border-radius:2px;background:var(--color-surface);color:var(--color-text);cursor:pointer;font-size:${big ? 14 : 12}px;`;
      none.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closePopup();
        this.dispatcher.dispatch('format:clear-bullet');
      });
      popup.appendChild(none);
      document.body.appendChild(popup);
      setTimeout(() => { if (popup) document.addEventListener('mousedown', onOutside, true); }, 0);
    };

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showPopup();
    });
  }

  /** 스타일 콤보의 목록 표시와 기존 스타일 적용 경로를 연결한다. */
  private setupStyleDropdown(): void {
    const select = this.styleName;
    select.setAttribute('aria-controls', 'style-picker-list');
    select.setAttribute('aria-expanded', 'false');
    select.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      if (this.styleMenu) this.closeStyleMenu();
      else this.openStyleMenu();
    });
    select.addEventListener('keydown', (event) => {
      const { key } = event;
      const menu = this.styleMenu;
      if (!menu) {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'F4'].includes(key)) {
          event.preventDefault();
          this.openStyleMenu();
        }
        return;
      }
      if (key === 'Tab') {
        this.closeStyleMenu();
        return;
      }
      const page = Math.max(1, Math.floor(menu.clientHeight / (menu.firstElementChild as HTMLElement).offsetHeight));
      const positions: Record<string, number> = {
        ArrowDown: this.styleMenuIndex + 1,
        ArrowUp: this.styleMenuIndex - 1,
        PageDown: this.styleMenuIndex + page,
        PageUp: this.styleMenuIndex - page,
        Home: 0,
        End: menu.children.length - 1,
      };
      if (Object.hasOwn(positions, key)) {
        this.highlightStyle(positions[key]);
      } else if (key === 'Escape' || key === 'F4') {
        this.closeStyleMenu();
      } else if (key === 'Enter' || key === ' ') {
        this.chooseStyle(this.styleMenuIndex);
      } else if (key.length !== 1 || event.ctrlKey || event.metaKey) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    document.addEventListener('pointerdown', (event) => {
      const target = event.target;
      if (target instanceof Node && !select.contains(target) && !this.styleMenu?.contains(target)) {
        this.closeStyleMenu();
      }
    }, true);
    window.addEventListener('resize', () => this.closeStyleMenu());
    this.styleName.addEventListener('change', () => {
      const styleId = parseInt(this.styleName.value);
      if (!isNaN(styleId)) {
        this.dispatcher.dispatch('format:apply-style', { styleId });
      }
    });
  }

  private openStyleMenu(): void {
    const select = this.styleName;
    if (select.disabled || select.length === 0) return;
    const menu = document.createElement('div');
    menu.id = 'style-picker-list';
    menu.className = 'style-picker-list';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', select.title);
    const rect = select.getBoundingClientRect();
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom + 2}px`;
    menu.style.minWidth = `${rect.width}px`;
    menu.style.maxWidth = `${window.innerWidth - rect.left - 4}px`;
    menu.style.maxHeight = `min(26rem, ${window.innerHeight - rect.bottom - 6}px)`;
    Array.from(select.options).forEach((option, index) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.id = `style-picker-option-${index}`;
      item.tabIndex = -1;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.selected));
      item.textContent = option.text;
      item.addEventListener('mousedown', (event) => event.preventDefault());
      item.addEventListener('click', () => this.chooseStyle(index));
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    this.styleMenu = menu;
    select.setAttribute('aria-expanded', 'true');
    select.focus({ preventScroll: true });
    this.highlightStyle(select.selectedIndex);
  }

  private highlightStyle(index: number): void {
    const menu = this.styleMenu!;
    this.styleMenuIndex = Math.min(Math.max(0, index), menu.children.length - 1);
    menu.querySelector('.active')?.classList.remove('active');
    const item = menu.children[this.styleMenuIndex];
    item.classList.add('active');
    this.styleName.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  }

  private chooseStyle(index: number): void {
    this.closeStyleMenu();
    if (this.styleName.selectedIndex === index) return;
    this.styleName.selectedIndex = index;
    this.styleName.dispatchEvent(new Event('change', { bubbles: true }));
  }

  private closeStyleMenu(): void {
    if (!this.styleMenu) return;
    this.styleMenu.remove();
    this.styleMenu = null;
    this.styleName.setAttribute('aria-expanded', 'false');
    this.styleName.removeAttribute('aria-activedescendant');
  }

  /** 문서 로드 시 글꼴 드롭다운을 초기화한다 (기본 글꼴 + 문서 글꼴 + 대표/로컬) */
  initFontDropdown(docFonts?: string[]): void {
    this.lastFontFamilies = docFonts ? [...docFonts] : undefined;
    this.fontMenuDocumentFonts = this.normalizeFontNames(docFonts ?? []).sort(compareFontNames);
    this.fontMenuCategory = this.fontMenuDocumentFonts.length > 0 ? 'document' : 'current';
    this.closeFontMenu();
    this.fontName.replaceChildren();
    for (const name of baseFonts()) {
      this.ensureFontOption(name);
    }
    if (docFonts?.length) {
      for (const name of docFonts) {
        this.ensureFontOption(name);
      }
    }
    this.populateFontSetOptions();
  }

  private refreshFontDropdown(): void {
    const previousValue = this.fontName.value;
    // 재감지는 현재 캐럿의 7개 언어 글꼴이 아니라 문서 전체 글꼴 목록을 유지해야 한다.
    this.initFontDropdown(this.fontMenuDocumentFonts);
    if (previousValue && this.fontName.querySelector(`option[value="${CSS.escape(previousValue)}"]`)) {
      this.fontName.value = previousValue;
    }
  }

  /** 문서 로드 시 스타일 목록으로 드롭다운을 채운다 */
  initStyleDropdown(): void {
    this.closeStyleMenu();
    try {
      const styles = this.wasm.getStyleList();
      this.styleName.replaceChildren();
      for (const style of styles) {
        const opt = document.createElement('option');
        opt.value = String(style.id);
        opt.textContent = style.name;
        this.styleName.appendChild(opt);
      }
      this.styleDropdownInitialized = true;
    } catch {
      // 문서 미로드 시 무시
    }
  }

  /** 커서 위치의 문단 속성(줄간격 등)을 도구 모음에 반영한다 */
  private updateParaState(props: ParaProperties): void {
    for (const { button, alignment } of this.alignButtons) {
      this.setActive(button, props.alignment === alignment);
    }

    if (props.lineSpacingType === 'Percent' && props.lineSpacing !== undefined) {
      const val = Math.round(props.lineSpacing);
      this.ensureLsOption(val);
      this.lsSelect.value = String(val);
      return;
    }
    // 백분율이 아닌 줄 간격(고정 값/최소/여백만 지정)은 이 백분율 목록으로 표현할 수 없다.
    // 직전 문단의 값을 남겨 두면 두 가지가 함께 깨진다 — 표시가 실제와 어긋나고, 사용자가
    // 그 표시값과 같은 항목을 고르면 select 의 change 가 발화하지 않아(핸들러가 change 에
    // 달려 있다) "눌러도 안 먹고 여러 번 눌러야 반영되는" 상태가 된다. 비워서 둘 다 막는다.
    this.lsSelect.selectedIndex = -1;
  }

  /** 커서 위치의 스타일을 드롭다운에 반영한다 */
  private updateStyleState(info: { id: number; name: string }): void {
    if (!this.styleDropdownInitialized) return;
    this.styleName.value = String(info.id);
    if (this.styleMenu) {
      for (const [index, item] of Array.from(this.styleMenu.children).entries()) {
        item.setAttribute('aria-selected', String(index === this.styleName.selectedIndex));
      }
    }
  }

  /** 커서 위치의 서식을 도구 모음에 반영한다 */
  updateState(props: CharProperties): void {
    // B/I/U/S + 양각/음각/외곽선/위첨/아래첨 토글 상태
    this.setActive(this.btnBold, !!props.bold);
    this.setActive(this.btnItalic, !!props.italic);
    this.setActive(this.btnUnderline, !!props.underline);
    this.setActive(this.btnStrike, !!props.strikethrough);
    // 글자 효과 드롭다운: 항목별 active 표시 + 메인 버튼 active
    const fxState: Record<string, boolean> = {
      emboss: !!props.emboss,
      engrave: !!props.engrave,
      outline: !!(props.outlineType),
      superscript: !!props.superscript,
      subscript: !!props.subscript,
    };
    let anyFxActive = false;
    for (const item of this.charfxMenu.querySelectorAll<HTMLElement>('.sb-dropdown-item')) {
      const fmt = item.dataset.format ?? '';
      const on = fxState[fmt] ?? false;
      item.classList.toggle('active', on);
      if (on) anyFxActive = true;
    }
    this.setActive(this.charfxBtn, anyFxActive);

    // fontFamilies 배열 저장 (언어별 글꼴 선택용)
    if (props.fontFamilies) {
      this.lastFontFamilies = props.fontFamilies;
    }

    // 글꼴명 — 선택된 언어 카테고리에 따라 표시
    const displayFont = this.getDisplayFontFamily(props);
    if (displayFont) {
      this.ensureFontOption(displayFont);
      this.fontName.value = displayFont;
    }

    // 글자 크기 (HWPUNIT → pt, 1pt = 100 HWPUNIT)
    if (props.fontSize !== undefined) {
      const pt = props.fontSize / 100;
      this.fontSize.value = pt.toFixed(1);
    }

    // 글자색
    if (props.textColor) {
      this.colorBar.style.background = props.textColor;
      this.colorPicker.value = props.textColor;
    }

    // 형광펜 색상 표시
    if (props.shadeColor) {
      this.highlightBar.style.background = props.shadeColor;
      this.highlightColor = props.shadeColor;
    }
  }

  /** 문서 로드 상태에 따라 활성화/비활성화 */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.closeStyleMenu();
    const opacity = enabled ? '1' : '0.5';
    this.container.style.opacity = opacity;
    this.container.style.pointerEvents = enabled ? 'auto' : 'none';
    this.container.setAttribute('aria-disabled', String(!enabled));
    this.container.inert = !enabled;
  }

  /** 선택된 언어 카테고리에 해당하는 글꼴명을 반환한다 */
  private getDisplayFontFamily(props: CharProperties): string | undefined {
    const langVal = this.fontLang.value;
    if (langVal !== 'all' && props.fontFamilies) {
      const idx = parseInt(langVal, 10);
      if (idx >= 0 && idx < props.fontFamilies.length) {
        return props.fontFamilies[idx];
      }
    }
    return props.fontFamily;
  }

  /** 언어 콤보 변경 시 해당 언어의 글꼴명을 드롭다운에 표시한다 */
  private updateFontNameByLang(): void {
    if (!this.lastFontFamilies) return;
    const langVal = this.fontLang.value;
    let displayFont: string | undefined;
    if (langVal === 'all') {
      displayFont = this.lastFontFamilies[0]; // 한글 기준
    } else {
      const idx = parseInt(langVal, 10);
      if (idx >= 0 && idx < this.lastFontFamilies.length) {
        displayFont = this.lastFontFamilies[idx];
      }
    }
    if (displayFont) {
      this.ensureFontOption(displayFont);
      this.fontName.value = displayFont;
    }
  }

  private setActive(btn: HTMLElement, active: boolean): void {
    btn.classList.toggle('active', active);
  }

  /** 대표 글꼴 optgroup을 #font-name 드롭다운에 추가 */
  private populateFontSetOptions(): void {
    const fontSets = userSettings.getAllFontSets().sort((left, right) => compareFontNames(left.name, right.name));
    if (fontSets.length === 0) return;

    // 기존 optgroup 제거 (재호출 대비)
    this.fontName.querySelectorAll('optgroup[label="대표 글꼴"]').forEach(g => g.remove());

    const group = document.createElement('optgroup');
    group.label = '대표 글꼴';

    for (const fs of fontSets) {
      const opt = document.createElement('option');
      opt.value = `__fontset__${fs.name}`;
      opt.textContent = `◆ ${fs.name}`;
      group.appendChild(opt);
    }

    this.fontName.insertBefore(group, this.fontName.firstChild);
  }

  /** native select에 없는 글꼴은 상태 동기화용 option만 추가한다. */
  private ensureFontOption(name: string): void {
    const normalized = name.trim();
    if (!normalized || Array.from(this.fontName.options).some(option => option.value === normalized)) return;
    const opt = document.createElement('option');
    opt.value = normalized;
    opt.textContent = normalized;
    this.fontName.appendChild(opt);
  }

  private normalizeFontNames(names: readonly string[]): string[] {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const candidate of names) {
      const name = candidate.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      normalized.push(name);
    }
    return normalized;
  }

  private toggleFontMenu(): void {
    if (this.fontMenu) {
      this.closeFontMenu();
    } else {
      this.openFontMenu();
    }
  }

  /** 한컴처럼 범주를 먼저 고르는 글꼴 메뉴를 연다. */
  private openFontMenu(): void {
    if (this.fontMenu) return;
    const menu = document.createElement('div');
    menu.className = 'font-picker-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', t('dialog.toolbar.openFontMenu.label'));

    const categories = document.createElement('div');
    categories.className = 'font-picker-categories';
    categories.setAttribute('role', 'tablist');
    for (const category of FONT_MENU_CATEGORIES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'font-picker-category';
      button.dataset.category = category.id;
      button.textContent = category.label;
      button.setAttribute('role', 'tab');
      button.addEventListener('click', () => {
        this.fontMenuCategory = category.id;
        this.renderFontMenu(menu);
      });
      categories.appendChild(button);
    }

    const content = document.createElement('div');
    content.className = 'font-picker-content';
    const heading = document.createElement('div');
    heading.className = 'font-picker-heading';
    heading.dataset.role = 'heading';
    const list = document.createElement('div');
    list.className = 'font-picker-list';
    list.dataset.role = 'list';
    list.setAttribute('role', 'listbox');
    // iPad 사파리는 스크롤 막대를 숨기므로 늘 보이는 위아래 이동 막대를 따로 단다.
    const listWrap = document.createElement('div');
    listWrap.className = 'font-picker-listwrap';
    const track = document.createElement('div');
    track.className = 'font-picker-track';
    track.dataset.role = 'track';
    const thumb = document.createElement('div');
    thumb.className = 'font-picker-thumb';
    track.appendChild(thumb);
    listWrap.append(list, track);
    content.append(heading, listWrap);
    menu.append(categories, content);
    this.setupFontMenuScroll(list, track, thumb);

    const rect = this.fontName.getBoundingClientRect();
    const top = rect.bottom + 2;
    // 화면 아래 끝까지 쓰도록 높이를 넉넉히(최대 560px) — 글꼴이 많아도 한눈에 더 보이게.
    const height = Math.max(240, Math.min(560, window.innerHeight - top - 8));
    menu.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 510))}px`;
    menu.style.top = `${Math.min(top, window.innerHeight - height - 4)}px`;
    menu.style.height = `${height}px`;
    document.body.appendChild(menu);
    this.fontMenu = menu;
    this.fontName.setAttribute('aria-expanded', 'true');
    this.renderFontMenu(menu);

    const closeOnPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (menu.contains(target) || this.fontName.contains(target))) return;
      this.closeFontMenu();
    };
    const closeOnKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { this.closeFontMenu(); return; }
      // 화살표·Page·Home/End·Enter 로 목록을 움직이고 고른다(편집 화면 캐럿은 움직이지 않게 가로챈다).
      if (this.handleFontMenuKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    document.addEventListener('pointerdown', closeOnPointerDown, true);
    window.addEventListener('keydown', closeOnKeyDown, true);
    window.addEventListener('resize', this.closeFontMenu);
    this.fontMenuCleanup = () => {
      document.removeEventListener('pointerdown', closeOnPointerDown, true);
      window.removeEventListener('keydown', closeOnKeyDown, true);
      window.removeEventListener('resize', this.closeFontMenu);
    };
  }

  private closeFontMenu = (): void => {
    this.fontMenuCleanup?.();
    this.fontMenuCleanup = null;
    this.fontMenu?.remove();
    this.fontMenu = null;
    this.fontName.setAttribute('aria-expanded', 'false');
  };

  private renderFontMenu(menu: HTMLElement): void {
    const heading = menu.querySelector<HTMLElement>('[data-role="heading"]');
    const list = menu.querySelector<HTMLElement>('[data-role="list"]');
    if (!heading || !list) return;
    const category = FONT_MENU_CATEGORIES.find(item => item.id === this.fontMenuCategory)!;
    const entries = this.getFontMenuEntries(this.fontMenuCategory)
      .sort((left, right) => compareFontNames(left.label, right.label));
    heading.textContent = `${category.label} (${entries.length})`;
    for (const button of menu.querySelectorAll<HTMLButtonElement>('.font-picker-category')) {
      const active = button.dataset.category === this.fontMenuCategory;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    }

    const fragment = document.createDocumentFragment();
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'font-picker-empty';
      empty.textContent = t('dialog.toolbar.empty.text');
      fragment.appendChild(empty);
    } else {
      for (const entry of entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'font-picker-option';
        button.setAttribute('role', 'option');
        button.setAttribute('aria-selected', String(entry.value === this.fontName.value));
        button.textContent = entry.label;
        button.title = entry.label;
        button.dataset.value = entry.value;
        button.addEventListener('click', () => this.selectFontMenuEntry(entry.value));
        fragment.appendChild(button);
      }
    }
    list.replaceChildren(fragment);
    // 처음 열거나 범주를 바꾸면 지금 글꼴을 가리키고 화면 안으로 가져온다.
    const options = list.querySelectorAll<HTMLElement>('.font-picker-option');
    this.fontMenuActive = Array.from(options).findIndex(o => o.getAttribute('aria-selected') === 'true');
    list.scrollTop = 0;
    if (this.fontMenuActive >= 0) this.revealFontOption(list, options[this.fontMenuActive], true);
    list.dispatchEvent(new Event('scroll'));
  }

  /** 늘 보이는 위아래 이동 막대(끌기·누르기)와 가장자리 자동 스크롤을 단다. */
  private setupFontMenuScroll(list: HTMLElement, track: HTMLElement, thumb: HTMLElement): void {
    const update = () => {
      const { scrollHeight, clientHeight, scrollTop } = list;
      const scrollable = scrollHeight > clientHeight + 1;
      track.classList.toggle('hidden', !scrollable);
      if (!scrollable) return;
      const trackH = track.clientHeight;
      const h = Math.max(28, Math.round(trackH * clientHeight / scrollHeight));
      const y = Math.round((trackH - h) * scrollTop / (scrollHeight - clientHeight));
      thumb.style.height = `${h}px`;
      thumb.style.transform = `translateY(${y}px)`;
    };
    list.addEventListener('scroll', update, { passive: true });
    requestAnimationFrame(update);
    // 막대 끌기
    thumb.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      thumb.setPointerCapture(e.pointerId);
      thumb.classList.add('dragging');
      const startY = e.clientY;
      const startTop = list.scrollTop;
      const ratio = (list.scrollHeight - list.clientHeight) / Math.max(1, track.clientHeight - thumb.offsetHeight);
      const move = (ev: PointerEvent) => { list.scrollTop = startTop + (ev.clientY - startY) * ratio; };
      const up = () => {
        thumb.classList.remove('dragging');
        thumb.removeEventListener('pointermove', move);
        thumb.removeEventListener('pointerup', up);
        thumb.removeEventListener('pointercancel', up);
      };
      thumb.addEventListener('pointermove', move);
      thumb.addEventListener('pointerup', up);
      thumb.addEventListener('pointercancel', up);
    });
    // 막대 빈 곳 누르기: 그쪽으로 한 화면씩
    track.addEventListener('pointerdown', (e) => {
      if (e.target === thumb) return;
      e.preventDefault();
      const r = thumb.getBoundingClientRect();
      const dir = e.clientY < r.top ? -1 : 1;
      list.scrollBy({ top: dir * (list.clientHeight - 30), behavior: 'smooth' });
    });
    // 포인터(트랙패드 커서)가 목록 위·아래 가장자리에 머무르면 그쪽으로 저절로 넘긴다.
    const EDGE = 30;
    let speed = 0;
    let raf = 0;
    const step = () => {
      raf = 0;
      if (!speed || !list.isConnected) return;
      list.scrollTop += speed;
      raf = requestAnimationFrame(step);
    };
    list.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = list.getBoundingClientRect();
      const fromTop = e.clientY - r.top;
      const fromBottom = r.bottom - e.clientY;
      speed = fromBottom < EDGE ? Math.ceil((EDGE - fromBottom) / 5)
        : fromTop < EDGE && list.scrollTop > 0 ? -Math.ceil((EDGE - fromTop) / 5) : 0;
      if (speed && !raf) raf = requestAnimationFrame(step);
    });
    list.addEventListener('pointerleave', () => { speed = 0; });
  }

  /** 항목이 목록 안에 보이게 스크롤한다(필요할 때만, 가운데로 옮길 수도 있다). */
  private revealFontOption(list: HTMLElement, option: HTMLElement | undefined, center = false): void {
    if (!option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (center) {
      list.scrollTop = Math.max(0, top - (list.clientHeight - option.offsetHeight) / 2);
    } else if (top < list.scrollTop) {
      list.scrollTop = top - 3;
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight + 3;
    }
  }

  /** 글꼴 메뉴가 열린 동안의 키 처리. 처리했으면 true. */
  private handleFontMenuKey(event: KeyboardEvent): boolean {
    const menu = this.fontMenu;
    if (!menu || event.ctrlKey || event.metaKey || event.altKey) return false;
    const list = menu.querySelector<HTMLElement>('[data-role="list"]');
    if (!list) return false;
    const options = Array.from(list.querySelectorAll<HTMLElement>('.font-picker-option'));
    const n = options.length;
    const perPage = Math.max(1, Math.floor(list.clientHeight / (options[0]?.offsetHeight || 27)) - 1);
    let i = this.fontMenuActive;
    switch (event.key) {
      case 'ArrowDown': i = i < 0 ? 0 : Math.min(n - 1, i + 1); break;
      case 'ArrowUp': i = i < 0 ? n - 1 : Math.max(0, i - 1); break;
      case 'PageDown': i = Math.min(n - 1, Math.max(0, i) + perPage); break;
      case 'PageUp': i = Math.max(0, Math.max(0, i) - perPage); break;
      case 'Home': i = 0; break;
      case 'End': i = n - 1; break;
      case 'Enter': {
        const value = options[i]?.dataset.value;
        if (value) this.selectFontMenuEntry(value);
        return true;
      }
      case 'ArrowLeft':
      case 'ArrowRight': {
        // 범주 바꾸기
        const ids = FONT_MENU_CATEGORIES.map(c => c.id);
        const at = ids.indexOf(this.fontMenuCategory);
        const next = ids[(at + (event.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
        this.fontMenuCategory = next;
        this.renderFontMenu(menu);
        return true;
      }
      default: return false;
    }
    if (n === 0) return true;
    options.forEach((o, k) => o.classList.toggle('kbd-active', k === i));
    this.fontMenuActive = i;
    this.revealFontOption(list, options[i]);
    return true;
  }

  private getFontMenuEntries(category: FontMenuCategory): FontMenuEntry[] {
    const current = this.fontName.value && !this.fontName.value.startsWith('__fontset__')
      ? [{ value: this.fontName.value, label: this.fontName.value }]
      : [];
    const documentFonts = this.fontMenuDocumentFonts.map(name => ({ value: name, label: name }));
    const baseFontEntries = baseFonts().map(name => ({ value: name, label: name }));
    const fontSets = userSettings.getAllFontSets().map(fontSet => ({
      value: `__fontset__${fontSet.name}`,
      label: `◆ ${fontSet.name}`,
    }));
    switch (category) {
      case 'current':
        return current;
      case 'document':
        return documentFonts;
      case 'fontSets':
        return fontSets;
      case 'system':
        return getLocalFonts().map(name => ({ value: name, label: name }));
      case 'all':
        return this.uniqueFontMenuEntries([
          ...current,
          ...documentFonts,
          ...baseFontEntries,
          ...fontSets,
          ...getLocalFonts().map(name => ({ value: name, label: name })),
        ]);
    }
  }

  private uniqueFontMenuEntries(entries: readonly FontMenuEntry[]): FontMenuEntry[] {
    const seen = new Set<string>();
    return entries.filter((entry) => {
      if (seen.has(entry.value)) return false;
      seen.add(entry.value);
      return true;
    });
  }

  private selectFontMenuEntry(value: string): void {
    if (!value) return;
    this.ensureFontOption(value);
    this.fontName.value = value;
    this.fontName.dispatchEvent(new Event('change', { bubbles: true }));
    this.closeFontMenu();
  }

  /** 대표 글꼴 세트 이름으로 FontSet 검색 */
  private findFontSetByName(value: string): FontSet | undefined {
    if (!value.startsWith('__fontset__')) return undefined;
    const name = value.slice('__fontset__'.length);
    return userSettings.getAllFontSets().find(fs => fs.name === name);
  }

  /** 대표 글꼴 세트를 7개 언어에 일괄 적용 */
  private applyFontSet(fs: FontSet): void {
    const langKeys: (keyof Omit<FontSet, 'name'>)[] = [
      'korean', 'english', 'chinese', 'japanese', 'other', 'symbol', 'user',
    ];
    const ids: number[] = [];
    for (let i = 0; i < 7; i++) {
      const fontName = fs[langKeys[i]];
      ids.push(this.wasm.findOrCreateFontIdForLang(i, fontName));
    }
    this.eventBus.emit('format-char', { fontIds: ids } as CharProperties);
  }
}

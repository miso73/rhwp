/**
 * 파일 > 문서 정보 — 한컴 「문서 정보 > 문서 요약」처럼 제목·주제·지은이·날짜·키워드·설명을
 * 넣고 고친다. 고친 값은 문서에 담겨 저장할 때 함께 저장된다
 * (HWP: HwpSummaryInformation, HWPX: content.hpf metadata).
 */
import type { CommandServices } from '@/command/types';
import type { DocumentSummary } from '@/core/wasm-bridge';
import { ModalDialog } from './dialog';
import { showToast } from './toast';
import { displayedAuthor } from './document-author';

const AUTHOR_KEY = 'rhwp-doc-author';

/** 한컴과 같은 날짜 글 — 「2026년 12월 7일 월요일 오전 10:10:54」 */
export function hancomDateString(d = new Date()): string {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const h = d.getHours();
  const ampm = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${days[d.getDay()]}요일 ${ampm} ${h12}:${mm}:${ss}`;
}

function rememberedAuthor(): string {
  try { return localStorage.getItem(AUTHOR_KEY) ?? ''; } catch { return ''; }
}

function rememberAuthor(name: string): void {
  try {
    if (displayedAuthor(name).trim()) localStorage.setItem(AUTHOR_KEY, name.trim());
  } catch { /* 저장 공간을 못 쓰면 기억하지 않는다 */ }
}

const FIELDS: Array<{ key: keyof DocumentSummary; label: string; multiline?: boolean }> = [
  { key: 'title', label: '제목' },
  { key: 'subject', label: '주제' },
  { key: 'author', label: '지은이' },
  { key: 'date', label: '날짜' },
  { key: 'keywords', label: '키워드', multiline: true },
  { key: 'comments', label: '설명', multiline: true },
];

export class DocumentInfoDialog extends ModalDialog {
  private services: CommandServices;
  private inputs = new Map<keyof DocumentSummary, HTMLInputElement | HTMLTextAreaElement>();
  private original: DocumentSummary | null = null;

  constructor(services: CommandServices) {
    super('문서 정보', 480);
    this.services = services;
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'doc-info-body';

    const style = document.createElement('style');
    style.textContent = `
.doc-info-body { display: flex; flex-direction: column; gap: 8px; }
.doc-info-general { font-size: 12px; color: #555; line-height: 1.6; padding: 6px 8px; background: #f4f5f7; border-radius: 4px; word-break: break-all; }
.doc-info-head { font-weight: 600; font-size: 13px; margin-top: 2px; }
.doc-info-row { display: flex; align-items: flex-start; gap: 8px; }
.doc-info-row > label { flex: 0 0 52px; padding-top: 5px; font-size: 13px; }
.doc-info-row input, .doc-info-row textarea { flex: 1 1 auto; min-width: 0; box-sizing: border-box; border: 1px solid #aaa; border-radius: 3px; padding: 4px 6px; font: 13px system-ui, sans-serif; }
.doc-info-row input { height: 28px; }
.doc-info-row textarea { height: 64px; resize: vertical; }
.doc-info-row .doc-info-side { flex: 0 0 auto; height: 28px; padding: 0 10px; font-size: 12px; }
html.rhwp-ios .doc-info-row input, html.rhwp-ios .doc-info-row textarea { font-size: 16px; }
html.rhwp-ios .doc-info-row input, html.rhwp-ios .doc-info-row .doc-info-side { height: 36px; }
`;
    body.appendChild(style);

    const general = document.createElement('div');
    general.className = 'doc-info-general';
    let pages = 0;
    try { pages = this.services.wasm.pageCount; } catch { pages = 0; }
    general.textContent = `파일 이름: ${this.services.wasm.fileName || '(이름 없음)'}  ·  쪽 수: ${pages}`;
    body.appendChild(general);

    const head = document.createElement('div');
    head.className = 'doc-info-head';
    head.textContent = '문서 요약';
    body.appendChild(head);

    let summary: DocumentSummary | null = null;
    try { summary = this.services.wasm.getDocumentSummary(); } catch { summary = null; }
    this.original = summary;

    for (const f of FIELDS) {
      const row = document.createElement('div');
      row.className = 'doc-info-row';
      const label = document.createElement('label');
      label.textContent = f.label;
      const input = f.multiline ? document.createElement('textarea') : document.createElement('input');
      if (input instanceof HTMLInputElement) input.type = 'text';
      input.value = f.key === 'author' ? displayedAuthor(summary?.author) : (summary?.[f.key] ?? '');
      input.dataset.docInfo = f.key;
      input.setAttribute('autocomplete', 'off');
      const id = `doc-info-${f.key}`;
      input.id = id;
      label.htmlFor = id;
      row.append(label, input);
      if (f.key === 'author') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dialog-btn doc-info-side';
        btn.textContent = '지은이';
        btn.title = '전에 넣은 지은이 이름을 넣습니다';
        btn.addEventListener('click', () => {
          const name = rememberedAuthor();
          if (name) input.value = name;
          else showToast({ message: '아직 기억해 둔 지은이 이름이 없습니다. 한 번 적어 두면 다음부터 넣어 줍니다.', durationMs: 3500 });
        });
        row.appendChild(btn);
      } else if (f.key === 'date') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dialog-btn doc-info-side';
        btn.textContent = '오늘 날짜';
        btn.addEventListener('click', () => { input.value = hancomDateString(); });
        row.appendChild(btn);
      }
      this.inputs.set(f.key, input);
      body.appendChild(row);
    }

    if (!summary) {
      for (const input of this.inputs.values()) input.disabled = true;
      const note = document.createElement('div');
      note.className = 'doc-info-general';
      note.textContent = '이 판에서는 문서 요약을 읽고 쓸 수 없습니다. 앱을 새 수정판으로 다시 열어 주세요.';
      body.appendChild(note);
    }
    return body;
  }

  /** 여러 줄 칸에서는 Enter 가 줄바꿈이어야 한다. */
  protected shouldConfirmOnEnter(target: HTMLElement): boolean {
    return !(target instanceof HTMLTextAreaElement);
  }

  show(): void {
    super.show();
    const first = this.inputs.get('title');
    if (first && !first.disabled) setTimeout(() => first.focus(), 0);
  }

  protected onConfirm(): boolean | void {
    if (!this.original) return;
    const next = { ...this.original };
    for (const [key, input] of this.inputs) next[key] = input.value;
    const changed = (Object.keys(next) as Array<keyof DocumentSummary>)
      .some((k) => next[k] !== this.original![k]);
    if (!changed) return;
    try {
      if (!this.services.wasm.setDocumentSummary(next)) return;
    } catch (e) {
      showToast({ message: `문서 정보를 바꾸지 못했습니다: ${e instanceof Error ? e.message : String(e)}`, durationMs: 4000 });
      return false;
    }
    rememberAuthor(next.author);
    this.services.documentState?.markDirty('document-summary');
    showToast({ message: '문서 정보를 바꿨습니다. 저장하면 파일에 함께 담깁니다.', durationMs: 2500 });
  }
}

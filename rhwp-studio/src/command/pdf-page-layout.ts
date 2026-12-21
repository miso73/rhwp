/**
 * [iPad fix48] 인쇄용 쪽 배치 — 문서 쪽을 A4 용지에 맞춰 놓거나 한 장에 두 쪽씩 모은다.
 *
 * iPadOS 인쇄는 PDF 쪽 크기를 그대로 받아 용지에 맞춘다. B5 가로 문서처럼 용지와 방향이 다른
 * 쪽은 옆으로 돌아가 한가운데 작게 찍힌다. 그래서 인쇄할 때는 A4 크기의 PDF 쪽(용지)을 만들고,
 * 문서 쪽 하나하나를 Form XObject 로 담아 용지 위에 똑바로 세워 배치한다(회전 없음, 비율 유지).
 *
 * - original : 지금까지처럼 문서 쪽 크기 그대로
 * - a4-fit   : A4 세로 한 장에 한 쪽, 용지에 맞게 키우거나 줄여 가운데 배치
 * - a4-2up   : A4 한 장에 두 쪽. 가로 쪽은 A4 세로에 위·아래로, 세로 쪽은 A4 가로에 좌·우로
 */
import type { PdfBuilder } from './pdf-export';

export type PrintLayout = 'original' | 'a4-fit' | 'a4-2up';

export const PRINT_LAYOUTS: readonly PrintLayout[] = ['original', 'a4-fit', 'a4-2up'];

/** A4 크기(pt): 210 × 297 mm */
export const A4_W_PT = 595.2756;
export const A4_H_PT = 841.8898;

const num = (v: number): string => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

export interface LayoutSlot { x: number; y: number; w: number; h: number }
export interface SheetPlan { sheetW: number; sheetH: number; slots: LayoutSlot[] }

/**
 * 용지 크기와 칸(slot)을 정한다. 칸의 y 는 PDF 좌표(아래가 0)이며, 첫 칸이 위/왼쪽이다.
 * `firstW/firstH` 는 그 용지에 처음 놓을 문서 쪽의 크기다(2쪽 모아 찍기의 방향을 고른다).
 */
export function planSheet(layout: Exclude<PrintLayout, 'original'>, firstW: number, firstH: number): SheetPlan {
  if (layout === 'a4-fit') {
    return { sheetW: A4_W_PT, sheetH: A4_H_PT, slots: [{ x: 0, y: 0, w: A4_W_PT, h: A4_H_PT }] };
  }
  const landscapePage = firstW > firstH;
  if (landscapePage) {
    // 가로 쪽 두 개 → A4 세로에 위·아래
    const h = A4_H_PT / 2;
    return {
      sheetW: A4_W_PT,
      sheetH: A4_H_PT,
      slots: [{ x: 0, y: h, w: A4_W_PT, h }, { x: 0, y: 0, w: A4_W_PT, h }],
    };
  }
  // 세로 쪽 두 개 → A4 가로에 좌·우
  const w = A4_H_PT / 2;
  return {
    sheetW: A4_H_PT,
    sheetH: A4_W_PT,
    slots: [{ x: 0, y: 0, w, h: A4_W_PT }, { x: w, y: 0, w, h: A4_W_PT }],
  };
}

/** 쪽(w×h)을 칸에 비율을 지켜 가장 크게, 가운데 놓는 변환 [s,0,0,s,tx,ty]. */
export function fitIntoSlot(w: number, h: number, slot: LayoutSlot): [number, number, number, number, number, number] {
  const s = Math.min(slot.w / w, slot.h / h);
  const tx = slot.x + (slot.w - w * s) / 2;
  const ty = slot.y + (slot.h - h * s) / 2;
  return [s, 0, 0, s, tx, ty];
}

interface QueuedPage { id: number; w: number; h: number }

/**
 * 쪽 내용을 받아 PDF 쪽(또는 용지)으로 내보낸다. 각 PDF 생성기는 쪽 하나를 다 만들 때마다
 * `addPage` 를 부르고, 마지막에 `finish()` 로 /Pages 의 Kids 를 받는다.
 */
export class PdfPageSink {
  private readonly pageIds: number[] = [];
  private queue: QueuedPage[] = [];
  private plan: SheetPlan | null = null;

  private readonly pdf: PdfBuilder;
  private readonly pagesId: number;
  readonly layout: PrintLayout;

  constructor(pdf: PdfBuilder, pagesId: number, layout: PrintLayout = 'original') {
    this.pdf = pdf;
    this.pagesId = pagesId;
    this.layout = layout;
  }

  /**
   * @param streamDict 내용 스트림 사전의 추가 항목(예: ' /Filter /FlateDecode')
   * @param data       내용 스트림 바이트
   * @param resources  `<< … >>` 안쪽에 들어갈 자원 항목(예: '/Font << … >> /XObject << … >>')
   */
  addPage(wPt: number, hPt: number, streamDict: string, data: Uint8Array, resources: string): void {
    const pdf = this.pdf;
    if (this.layout === 'original') {
      const contentId = pdf.reserve();
      pdf.stream(contentId, streamDict, data);
      const pageId = pdf.reserve();
      pdf.obj(pageId, `<< /Type /Page /Parent ${this.pagesId} 0 R /MediaBox [0 0 ${num(wPt)} ${num(hPt)}] `
        + `/Resources << ${resources} >> /Contents ${contentId} 0 R >>`);
      this.pageIds.push(pageId);
      return;
    }
    const formId = pdf.reserve();
    pdf.stream(formId, ` /Type /XObject /Subtype /Form /BBox [0 0 ${num(wPt)} ${num(hPt)}] `
      + `/Resources << ${resources} >>${streamDict}`, data);
    if (!this.plan) this.plan = planSheet(this.layout, wPt, hPt);
    this.queue.push({ id: formId, w: wPt, h: hPt });
    if (this.queue.length >= this.plan.slots.length) this.flushSheet();
  }

  private flushSheet(): void {
    if (!this.queue.length || !this.plan) return;
    const pdf = this.pdf;
    const plan = this.plan;
    let content = '';
    let xobj = '';
    this.queue.forEach((p, k) => {
      const m = fitIntoSlot(p.w, p.h, plan.slots[k]);
      content += `q ${m.map(num).join(' ')} cm /P${k} Do Q\n`;
      xobj += ` /P${k} ${p.id} 0 R`;
    });
    const contentId = pdf.reserve();
    pdf.stream(contentId, '', new TextEncoder().encode(content));
    const pageId = pdf.reserve();
    pdf.obj(pageId, `<< /Type /Page /Parent ${this.pagesId} 0 R /MediaBox [0 0 ${num(plan.sheetW)} ${num(plan.sheetH)}] `
      + `/Resources << /XObject <<${xobj} >> >> /Contents ${contentId} 0 R >>`);
    this.pageIds.push(pageId);
    this.queue = [];
    this.plan = null;
  }

  /** 남은 쪽을 내보내고 /Pages Kids 순서의 쪽 객체 번호를 돌려준다. */
  finish(): number[] {
    this.flushSheet();
    return [...this.pageIds];
  }
}

const LAYOUT_STORE_KEY = 'rhwp.print.layout';

export function loadPrintLayout(): PrintLayout {
  try {
    const v = localStorage.getItem(LAYOUT_STORE_KEY);
    if (v && (PRINT_LAYOUTS as readonly string[]).includes(v)) return v as PrintLayout;
  } catch { /* 저장소 없음 */ }
  return 'original';
}

export function savePrintLayout(layout: PrintLayout): void {
  try { localStorage.setItem(LAYOUT_STORE_KEY, layout); } catch { /* 저장소 없음 */ }
}

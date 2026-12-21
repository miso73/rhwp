/**
 * PDF 파일로 바로 저장 (iPad 수정판)
 *
 * 브라우저 인쇄 창(window.print)은 iPad 홈 화면 앱에서 열리지 않거나 PDF 저장 경로가
 * 없어서, 앱 안에서 직접 PDF 파일을 만든다.
 *
 * - 쪽 그림: 편집 화면과 같은 렌더러(screen profile, 설치한 글꼴 포함)로 각 쪽을
 *   240dpi 로 그려 넣는다. 그래서 글꼴·글자 모양·표·그림이 화면에 보이는 그대로 담긴다.
 *   글자 위주 쪽은 무손실(Flate), 사진이 많아 무손실이 지나치게 큰 쪽만 JPEG 로 넣는다.
 * - 글자 층: 같은 쪽의 SVG 배치에서 글자 위치를 읽어 보이지 않는 글자(렌더 모드 3)를
 *   겹쳐 넣는다. PDF 에서 글자 찾기·복사·고르기가 된다. [iPad fix38] 윤곽 없는 글리프
 *   하나뿐인 작은 TrueType 글꼴(pdf-text-font.ts)을 Identity-H 로 실어, iPhone·iPad 에서도
 *   글자를 골라 「말하기」로 읽을 수 있다(종전 Type3 크기 0 글리프는 고를 수 없었다).
 *   낱말 사이 빈칸도 넣어 읽을 때 낱말이 붙지 않게 하고, 문서 언어를 한국어로 적는다.
 * - 화면 보조 표시(문단 부호·조판 부호·투명 선)는 끄고 그린 뒤 원래대로 돌려 놓는다.
 */
import { PdfPageSink, type PrintLayout } from './pdf-page-layout';
import type { CommandServices } from './types';
import {
  buildGlyphlessTtf, cidToGidMapAllToGlyph1, identityToUnicodeCMap, glyphCode, GLYPHLESS_FONT_NAME,
} from './pdf-text-font';

const RENDER_SCALE = 2.5; // 96dpi × 2.5 = 240dpi
const PX_TO_PT = 72 / 96;
/** 무손실 쪽이 이보다 크면(사진 위주 쪽) JPEG 로 바꾼다. */
const FLATE_MAX_BYTES = 2.2 * 1024 * 1024;
const JPEG_QUALITY = 0.9;

export interface PdfExportResult {
  blob: Blob;
  fileName: string;
  pageCount: number;
  /** [fix48] 인쇄 배치에서 만든 PDF 쪽(용지) 수. 원래 크기 그대로이면 pageCount 와 같다. */
  sheetCount?: number;
  /** [fix41] 글꼴 파일을 실을 수 없어 비슷한 글꼴로 바꿔 담은 글꼴 이름들. */
  substitutedFonts?: string[];
}

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
function mul(m: Mat, n: Mat): Mat {
  // m ∘ n (n 을 먼저 적용)
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

interface Glyph { ch: string; m: Mat; size: number; width: number }

export const enc = new TextEncoder();

export async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
  const CS = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (!CS) return null;
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CS('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('쪽 그림을 만들지 못했습니다'))), type, quality);
  });
}

function isWide(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6)
    || cp >= 0x20000;
}

function nums(v: string | null): number[] {
  if (!v) return [];
  return v.trim().split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n));
}

function elementMatrix(el: Element, root: Element): Mat {
  // 조상 <g>/<svg> 의 transform 을 모두 합친다.
  const chain: Element[] = [];
  for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) chain.unshift(e);
  let m: Mat = IDENT;
  for (const e of chain) {
    const tl = (e as unknown as SVGGraphicsElement).transform?.baseVal;
    if (tl && tl.numberOfItems > 0) {
      const c = tl.consolidate();
      if (c) {
        const k = c.matrix;
        m = mul(m, [k.a, k.b, k.c, k.d, k.e, k.f]);
      }
    }
  }
  return m;
}

/** 쪽 SVG 에서 글자마다 위치(쪽 px 좌표계 행렬)·크기·폭을 읽는다. */
function extractGlyphs(svgText: string): Glyph[] {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') return [];
  const out: Glyph[] = [];
  const texts = Array.from(root.getElementsByTagName('text'));
  for (const t of texts) {
    // 숨김·투명 글자는 넣지 않는다.
    if (t.getAttribute('visibility') === 'hidden' || t.getAttribute('display') === 'none') continue;
    const base = elementMatrix(t, root);
    const parts: Element[] = Array.from(t.getElementsByTagName('tspan'));
    const runs = parts.length ? parts : [t];
    let fallbackX = nums(t.getAttribute('x'))[0] ?? 0;
    let fallbackY = nums(t.getAttribute('y'))[0] ?? 0;
    for (const run of runs) {
      const content = run.textContent ?? '';
      const chars = Array.from(content);
      if (!chars.length) continue;
      const size = Number(run.getAttribute('font-size') ?? t.getAttribute('font-size') ?? 16) || 16;
      const xs = nums(run.getAttribute('x'));
      const ys = nums(run.getAttribute('y'));
      const tl = Number(run.getAttribute('textLength') ?? t.getAttribute('textLength'));
      const est = chars.map((c) => (isWide(c.codePointAt(0) ?? 0) ? size : size * 0.5));
      const estSum = est.reduce((a, b) => a + b, 0) || 1;
      const widths = Number.isFinite(tl) && tl > 0 ? est.map((w) => (w / estSum) * tl) : est;
      let cx = xs[0] ?? fallbackX;
      let cy = ys[0] ?? fallbackY;
      chars.forEach((ch, i) => {
        if (xs[i] !== undefined) cx = xs[i];
        if (ys[i] !== undefined) cy = ys[i];
        // [iPad fix38] 빈칸도 넣는다 — 낱말 경계가 있어야 고르기·말하기가 낱말 단위로 된다.
        if (ch.trim() || ch === ' ' || ch === '\u00a0' || ch === '\u3000') {
          // 글자 공간: 원점 (cx,cy) 기준선, y 위쪽이 양수 → SVG 에서는 아래쪽이 양수라 뒤집는다.
          out.push({ ch: ch.trim() ? ch : ' ', m: mul(base, [1, 0, 0, -1, cx, cy]), size, width: widths[i] });
        }
        cx += widths[i];
      });
      fallbackX = cx;
      fallbackY = cy;
    }
  }
  return out;
}

export class PdfBuilder {
  private chunks: Uint8Array[] = [];
  private length = 0;
  private offsets: number[] = [0];

  reserve(): number { this.offsets.push(-1); return this.offsets.length - 1; }

  private push(b: Uint8Array | string): void {
    const u = typeof b === 'string' ? enc.encode(b) : b;
    this.chunks.push(u);
    this.length += u.length;
  }

  start(): void { this.push('%PDF-1.7\n'); this.push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); }

  obj(id: number, body: string): void {
    this.offsets[id] = this.length;
    this.push(`${id} 0 obj\n${body}\nendobj\n`);
  }

  stream(id: number, dict: string, data: Uint8Array): void {
    this.offsets[id] = this.length;
    this.push(`${id} 0 obj\n<<${dict} /Length ${data.length}>>\nstream\n`);
    this.push(data);
    this.push('\nendstream\nendobj\n');
  }

  finish(rootId: number, infoId: number): Blob {
    const xref = this.length;
    let s = `xref\n0 ${this.offsets.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < this.offsets.length; i++) {
      s += `${String(Math.max(0, this.offsets[i])).padStart(10, '0')} 00000 n \n`;
    }
    s += `trailer\n<< /Size ${this.offsets.length} /Root ${rootId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    this.push(s);
    return new Blob(this.chunks as BlobPart[], { type: 'application/pdf' });
  }
}

export function pdfString(s: string): string {
  // UTF-16BE 16진 문자열 (BOM 포함)
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex.toUpperCase()}>`;
}

export const f = (n: number) => (Math.abs(n) < 1e-6 ? '0' : Number(n.toFixed(4)).toString());

export function pdfDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(tz) / 60))}'${p(Math.abs(tz) % 60)}'`;
}

export function pdfFileNameFor(fileName: string): string {
  const base = (fileName || '문서').replace(/\.(hwpx?|hml|hwp3|pdf|docx?|html?)$/i, '') || '문서';
  return `${base}.pdf`;
}

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * [iPad fix39] 글자를 진짜 글자(글꼴을 실은 벡터)로 쓰는 PDF 를 먼저 만들고, 그 과정이 실패하면
 * 예전 방식(쪽 그림 + 보이지 않는 글자 층)으로 만든다.
 */
export async function buildDocumentPdf(
  services: CommandServices,
  onProgress: (current: number, total: number) => void,
  layout: PrintLayout = 'original',
): Promise<PdfExportResult> {
  try {
    const { buildVectorTextPdf } = await import('./pdf-export-vector');
    return await buildVectorTextPdf(services, onProgress, layout);
  } catch (err) {
    console.warn('[pdf-export] 벡터 글자 PDF 실패 — 쪽 그림 방식으로 만든다:', err);
    return buildRasterPdf(services, onProgress, layout);
  }
}

/** 예전 방식: 쪽 그림 + 보이지 않는 글자 층. */
export async function buildRasterPdf(
  services: CommandServices,
  onProgress: (current: number, total: number) => void,
  layout: PrintLayout = 'original',
): Promise<PdfExportResult> {
  const wasm = services.wasm;
  const pageCount = wasm.pageCount;
  if (!pageCount) throw new Error('문서에 쪽이 없습니다');

  const saved = {
    para: safe(() => wasm.getShowParagraphMarks(), false),
    ctrl: safe(() => wasm.getShowControlCodes(), false),
    tb: safe(() => wasm.getShowTransparentBorders(), false),
  };
  const setMarks = (para: boolean, ctrl: boolean, tb: boolean) => {
    try { wasm.setShowParagraphMarks(para); } catch { /* 구버전 */ }
    try { wasm.setShowControlCodes(ctrl); } catch { /* 구버전 */ }
    try { wasm.setShowTransparentBorders(tb); } catch { /* 구버전 */ }
  };

  const pdf = new PdfBuilder();
  pdf.start();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const sink = new PdfPageSink(pdf, pagesId, layout);
  // [iPad fix38] 글자 층 글꼴: 빈 글리프 TrueType 하나(Type0/Identity-H). 쓰일 때만 싣는다.
  const textFontId = pdf.reserve();
  let textFontUsed = false;

  setMarks(false, false, false);
  try {
    // 글꼴 데우기: 아직 화면에 나오지 않은 쪽의 웹 글꼴이 캔버스에 대체 글꼴로 그려지지 않게
    // 한 번 작게 그려 글꼴 내려받기를 시작시키고, 다 받을 때까지 기다린다.
    const warm = document.createElement('canvas');
    for (let i = 0; i < pageCount; i++) {
      try { wasm.renderPageToCanvasFiltered(i, warm, 0.2, 'all', 'screen'); } catch { /* 다음 단계에서 다시 */ }
      if (i % 4 === 3) await nextFrame();
    }
    try { await (document as Document & { fonts?: FontFaceSet }).fonts?.ready; } catch { /* 무시 */ }
    await new Promise((r) => setTimeout(r, 250));

    for (let i = 0; i < pageCount; i++) {
      onProgress(i + 1, pageCount);
      await nextFrame();
      const info = wasm.getPageInfo(i);
      const wPt = info.width * PX_TO_PT;
      const hPt = info.height * PX_TO_PT;

      // 1) 쪽 그림
      const src = document.createElement('canvas');
      wasm.renderPageToCanvasFiltered(i, src, RENDER_SCALE, 'all', 'screen');
      const W = src.width || Math.round(info.width * RENDER_SCALE);
      const H = src.height || Math.round(info.height * RENDER_SCALE);
      const flat = document.createElement('canvas');
      flat.width = W; flat.height = H;
      const ctx = flat.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(src, 0, 0);
      src.width = src.height = 0;

      let imgData: Uint8Array | null = null;
      let imgFilter = '/FlateDecode';
      const rgba = ctx.getImageData(0, 0, W, H).data;
      const rgb = new Uint8Array(W * H * 3);
      for (let s = 0, d = 0; s < rgba.length; s += 4, d += 3) {
        rgb[d] = rgba[s]; rgb[d + 1] = rgba[s + 1]; rgb[d + 2] = rgba[s + 2];
      }
      imgData = await deflate(rgb);
      if (!imgData || imgData.length > FLATE_MAX_BYTES) {
        const jpeg = await canvasToBlob(flat, 'image/jpeg', JPEG_QUALITY);
        const jbytes = new Uint8Array(await jpeg.arrayBuffer());
        if (!imgData || jbytes.length < imgData.length) {
          imgData = jbytes;
          imgFilter = '/DCTDecode';
        }
      }
      flat.width = flat.height = 0;
      const imgId = pdf.reserve();
      pdf.stream(imgId, ` /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${imgFilter}`, imgData);

      // 2) 보이지 않는 글자 층
      let glyphs: Glyph[] = [];
      try { glyphs = extractGlyphs(wasm.renderPageSvg(i)); } catch (e) { console.warn('[pdf-export] 글자 층 생략:', e); }
      const F: Mat = [PX_TO_PT, 0, 0, -PX_TO_PT, 0, hPt];
      let content = `q ${f(wPt)} 0 0 ${f(hPt)} 0 0 cm /Im0 Do Q\n`;
      let pageHasText = false;
      if (glyphs.length) {
        content += 'BT 3 Tr\n';
        let curSize = -1; let curTz = -1;
        for (const g of glyphs) {
          const code = glyphCode(g.ch);
          if (!code || !(g.size > 0)) continue;
          if (g.size !== curSize) {
            content += `/TX ${f(g.size)} Tf\n`;
            curSize = g.size;
          }
          // 글리프 폭이 1em(1000) 이라 가로 비율로 실제 글자 폭에 맞춘다.
          const tz = Math.max(1, Math.round((g.width / g.size) * 1000) / 10);
          if (tz !== curTz) { content += `${tz} Tz\n`; curTz = tz; }
          const m = mul(F, g.m);
          content += `${m.map(f).join(' ')} Tm <${code}> Tj\n`;
          pageHasText = true;
        }
        content += 'ET\n';
      }
      if (pageHasText) textFontUsed = true;
      const raw = enc.encode(content);
      const packed = await deflate(raw);
      const fontRes = pageHasText ? `/TX ${textFontId} 0 R` : '';
      sink.addPage(wPt, hPt, packed ? ' /Filter /FlateDecode' : '', packed ?? raw,
        `/XObject << /Im0 ${imgId} 0 R >>${fontRes ? ` /Font << ${fontRes} >>` : ''}`);
    }
  } finally {
    setMarks(saved.para, saved.ctrl, saved.tb);
  }

  // [iPad fix38] 글자 층 글꼴: 빈 글리프 TrueType(FontFile2) + CIDFontType2 + Type0/Identity-H.
  if (textFontUsed) {
    const ttf = buildGlyphlessTtf();
    const ttfId = pdf.reserve();
    const ttfPacked = await deflate(ttf);
    pdf.stream(ttfId, `${ttfPacked ? ' /Filter /FlateDecode' : ''} /Length1 ${ttf.length}`, ttfPacked ?? ttf);
    const descId = pdf.reserve();
    pdf.obj(descId, `<< /Type /FontDescriptor /FontName /${GLYPHLESS_FONT_NAME} /Flags 5 /FontBBox [0 -200 1000 800] `
      + `/ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 ${ttfId} 0 R >>`);
    const gidMap = cidToGidMapAllToGlyph1();
    const gidMapId = pdf.reserve();
    const gidPacked = await deflate(gidMap);
    pdf.stream(gidMapId, gidPacked ? ' /Filter /FlateDecode' : '', gidPacked ?? gidMap);
    const cidFontId = pdf.reserve();
    pdf.obj(cidFontId, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${GLYPHLESS_FONT_NAME} `
      + `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> `
      + `/FontDescriptor ${descId} 0 R /DW 1000 /CIDToGIDMap ${gidMapId} 0 R >>`);
    const cmapRaw = enc.encode(identityToUnicodeCMap());
    const cmapPacked = await deflate(cmapRaw);
    const cmapId = pdf.reserve();
    pdf.stream(cmapId, cmapPacked ? ' /Filter /FlateDecode' : '', cmapPacked ?? cmapRaw);
    pdf.obj(textFontId, `<< /Type /Font /Subtype /Type0 /BaseFont /${GLYPHLESS_FONT_NAME} /Encoding /Identity-H `
      + `/DescendantFonts [${cidFontId} 0 R] /ToUnicode ${cmapId} 0 R >>`);
  } else {
    pdf.obj(textFontId, '<< >>');
  }

  const pageIds = sink.finish();
  pdf.obj(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  // [iPad fix38] 문서 언어를 한국어로 적어, 「말하기」가 한국어 목소리로 읽게 한다.
  pdf.obj(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (ko-KR) /ViewerPreferences << /DisplayDocTitle true >> >>`);
  const fileName = pdfFileNameFor(wasm.fileName);
  const now = pdfDate(new Date());
  pdf.obj(infoId, `<< /Title ${pdfString(fileName.replace(/\.pdf$/i, ''))} /Producer ${pdfString('rhwp (iPad 수정판)')} /CreationDate (${now}) /ModDate (${now}) >>`);
  return { blob: pdf.finish(catalogId, infoId), fileName, pageCount, sheetCount: pageIds.length };
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

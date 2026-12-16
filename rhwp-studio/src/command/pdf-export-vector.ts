/**
 * [iPad fix39] 글자를 진짜 글자(글꼴을 실은 벡터)로 쓰는 PDF.
 *
 * 한글오피스가 만드는 PDF 처럼 확대해도 글자가 흐려지거나 깨지지 않게 한다.
 *
 * - 쪽을 편집 화면과 같은 렌더러로 그리되, 글자 그리기(fillText·strokeText)는 캔버스에 칠하지
 *   않고 받아 적는다: 글자열·위치·변환 행렬·글꼴·색·정렬·자간.
 * - 받아 적은 글자는 같은 글꼴 파일(앱이 쓰는 웹 글꼴, 내 글꼴)에서 쓰인 글리프 윤곽만 꺼내
 *   만든 TrueType 부분 글꼴(pdf-font-subset.ts)을 PDF 에 실어 같은 자리에 쓴다. 글꼴 해석·
 *   윤곽·글자 배치(합자·옛한글 조합 포함)는 fontkit 이 맡는다. 글자 고르기·찾기·「말하기」도 된다.
 * - 글자가 빠진 나머지(표 선·도형·그림·배경)는 지금처럼 240dpi 쪽 그림으로 깐다. 글자가
 *   없는 흰 쪽이면 그림을 넣지 않는다.
 * - 글꼴 파일을 못 구했거나 글꼴에 없는 글자는 쪽 그림에 그대로 그려 빠지지 않게 한다.
 */
import type { CommandServices } from './types';
import { FONT_RULE_WEBFONT_ENTRIES, normalizeProjectedFontFamily } from '@/core/font-rule-runtime';
import { getUserFontBytes } from '@/view/user-fonts';
import { PdfBuilder, deflate, canvasToBlob, enc, f, pdfString, pdfDate } from './pdf-export';
import { buildTrueTypeSubset, type PathCommand } from './pdf-font-subset';
import { parseCanvasFont, parseCssColor, type ParsedFont } from './pdf-canvas-parse';

const RENDER_SCALE = 2.5; // 96dpi × 2.5 = 240dpi
const PX_TO_PT = 72 / 96;
const FLATE_MAX_BYTES = 2.2 * 1024 * 1024;
const JPEG_QUALITY = 0.9;
const FONT_FETCH_TIMEOUT_MS = 15000;
const FALLBACK_SANS = 'fonts/NotoSansKR-Regular.woff2';
const FALLBACK_SERIF = 'fonts/NotoSerifKR-Regular.woff2';

export interface PdfExportResult {
  blob: Blob;
  fileName: string;
  pageCount: number;
  /** 글자를 벡터로 쓴 개수와 쪽 그림에 남긴 개수(진단용). */
  vectorRuns?: number;
  rasterRuns?: number;
}

type Mat = [number, number, number, number, number, number];
function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** 캔버스 글자 그리기 한 번의 기록. */
export interface TextRun {
  kind: 'fill' | 'stroke';
  text: string;
  x: number;
  y: number;
  font: string;
  fill: string | null;
  stroke: string | null;
  lineWidth: number;
  alpha: number;
  m: Mat;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  direction: CanvasDirection;
  letterSpacing: number;
  wordSpacing: number;
}

// ── 글꼴 공급 ──

interface FkGlyph { id: number; advanceWidth: number; codePoints: number[]; path: { commands: PathCommand[] } }
interface FontkitFont {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  postscriptName?: string;
  ['OS/2']?: { usWeightClass?: number };
  hasGlyphForCodePoint(cp: number): boolean;
  getGlyph(id: number): FkGlyph;
  layout(text: string): { glyphs: FkGlyph[]; positions: Array<{ xAdvance: number }>; advanceWidth: number };
}

/** PDF 에 실을 부분 글꼴: 원래 글리프 번호 → CID(새 글리프 번호). */
interface SubsetState {
  cidOf: Map<number, number>;
  gids: number[];
  uni: string[];
  fontRef: number;
  resName: string;
}

interface LoadedFont {
  key: string;
  fk: FontkitFont;
  weightClass: number;
  subset: SubsetState | null;
}

type FontkitModule = { create(buf: Uint8Array): FontkitFont };

class FontSupply {
  private byKey = new Map<string, Promise<LoadedFont | null>>();
  private userByFamily = new Map<string, Promise<LoadedFont | null>>();
  private entriesByFamily = new Map<string, string[]>();

  readonly used: LoadedFont[] = [];
  constructor(private fontkit: FontkitModule, private pdf: PdfBuilder) {
    for (const e of FONT_RULE_WEBFONT_ENTRIES) {
      const k = normalizeProjectedFontFamily(e.name);
      const list = this.entriesByFamily.get(k) ?? [];
      if (!list.includes(e.file)) list.push(e.file);
      this.entriesByFamily.set(k, list);
    }
  }

  private load(key: string, getBytes: () => Promise<ArrayBuffer | null>): Promise<LoadedFont | null> {
    let p = this.byKey.get(key);
    if (!p) {
      p = (async () => {
        try {
          const buf = await getBytes();
          if (!buf || buf.byteLength < 12) return null;
          const bytes = new Uint8Array(buf);
          const fk = this.fontkit.create(bytes);
          if (!fk || typeof fk.hasGlyphForCodePoint !== 'function') return null; // 글꼴 모음(TTC) 등
          const weightClass = fk['OS/2']?.usWeightClass ?? 400;
          return { key, fk, weightClass, subset: null };
        } catch (e) {
          console.warn('[pdf-export] 글꼴을 읽지 못함', key, e);
          return null;
        }
      })();
      this.byKey.set(key, p);
    }
    return p;
  }

  private fetchFile(file: string): Promise<LoadedFont | null> {
    return this.load(`file:${file}`, async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FONT_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(file, { signal: ctrl.signal });
        return res.ok ? await res.arrayBuffer() : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** 앱이 이 이름의 글꼴 파일을 알고 있는가(내 글꼴 또는 웹 글꼴 목록). */
  knows(family: string): boolean {
    return this.entriesByFamily.has(normalizeProjectedFontFamily(family));
  }

  /** 글꼴 이름 하나에 해당하는 후보 글꼴들(내 글꼴 먼저, 그다음 앱 웹 글꼴). */
  async candidates(family: string): Promise<LoadedFont[]> {
    const out: LoadedFont[] = [];
    const k = normalizeProjectedFontFamily(family);
    let user = this.userByFamily.get(k);
    if (!user) {
      user = this.load(`user:${k}`, () => getUserFontBytes(family));
      this.userByFamily.set(k, user);
    }
    const u = await user;
    if (u) out.push(u);
    let files = this.entriesByFamily.get(k) ?? [];
    if (files.length === 0) {
      if (k === 'serif' || k === 'ui-serif') files = [FALLBACK_SERIF];
      else if (k === 'sans-serif' || k === 'system-ui' || k === 'ui-sans-serif' || k === 'monospace') files = [FALLBACK_SANS];
    }
    for (const f of files) {
      const lf = await this.fetchFile(f);
      if (lf) out.push(lf);
    }
    return out;
  }

  async fallback(): Promise<LoadedFont | null> {
    return this.fetchFile(FALLBACK_SANS);
  }

  /** 이 글꼴을 PDF 에 싣기로 하고(처음이면 자리 예약) 부분 글꼴 상태를 돌려준다. */
  subsetFor(lf: LoadedFont): SubsetState {
    if (!lf.subset) {
      lf.subset = { cidOf: new Map([[0, 0]]), gids: [0], uni: [''], fontRef: this.pdf.reserve(), resName: `F${this.used.length}` };
      this.used.push(lf);
    }
    return lf.subset;
  }
}

function cidFor(st: SubsetState, g: FkGlyph): number {
  let cid = st.cidOf.get(g.id);
  if (cid === undefined) {
    cid = st.gids.length;
    st.cidOf.set(g.id, cid);
    st.gids.push(g.id);
    st.uni.push(String.fromCodePoint(...(g.codePoints ?? []).filter((c) => c > 0)));
  }
  return cid;
}

function utf16HexOf(s: string): string {
  let h = '';
  for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0');
  return h.toUpperCase();
}

/** 실은 글꼴들의 PDF 객체(부분 TrueType + CIDFontType2 + Type0 + ToUnicode)를 쓴다. */
async function writeFonts(pdf: PdfBuilder, used: LoadedFont[]): Promise<void> {
  let n = 0;
  for (const lf of used) {
    const st = lf.subset!;
    const fk = lf.fk;
    const upm = fk.unitsPerEm || 1000;
    const glyphs = st.gids.map((gid) => {
      try {
        const g = fk.getGlyph(gid);
        return { commands: gid === 0 ? [] : (g.path?.commands ?? []), advance: g.advanceWidth ?? upm };
      } catch {
        return { commands: [] as PathCommand[], advance: upm };
      }
    });
    const tag = String.fromCharCode(...Array.from({ length: 6 }, (_, i) => 65 + ((n * 7 + i * 3) % 26)));
    const base = `${tag}+${(fk.postscriptName || `RhwpFont${n}`).replace(/[^A-Za-z0-9-]/g, '') || `RhwpFont${n}`}`;
    n++;
    const ttf = buildTrueTypeSubset({ name: base.slice(7), unitsPerEm: upm, ascent: fk.ascent, descent: fk.descent, glyphs });
    const k = 1000 / upm;
    const fileId = pdf.reserve();
    const packed = await deflate(ttf.bytes);
    pdf.stream(fileId, `${packed ? ' /Filter /FlateDecode' : ''} /Length1 ${ttf.bytes.length}`, packed ?? ttf.bytes);
    const descId = pdf.reserve();
    const [bx0, by0, bx1, by1] = ttf.bbox.map((v) => Math.round(v * k));
    pdf.obj(descId, `<< /Type /FontDescriptor /FontName /${base} /Flags 4 /FontBBox [${bx0} ${by0} ${bx1} ${by1}] `
      + `/ItalicAngle 0 /Ascent ${Math.round(fk.ascent * k)} /Descent ${Math.round(fk.descent * k)} `
      + `/CapHeight ${Math.round(fk.ascent * k * 0.9)} /StemV 80 /FontFile2 ${fileId} 0 R >>`);
    const widths = glyphs.map((g) => Math.round(g.advance * k)).join(' ');
    const cidId = pdf.reserve();
    pdf.obj(cidId, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} `
      + `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> `
      + `/FontDescriptor ${descId} 0 R /DW 1000 /W [0 [${widths}]] /CIDToGIDMap /Identity >>`);
    let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
      + `/CMapName /Rhwp-${tag}-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n`;
    const pairs: string[] = [];
    st.uni.forEach((u, cid) => { if (cid > 0 && u) pairs.push(`<${cid.toString(16).padStart(4, '0').toUpperCase()}> <${utf16HexOf(u)}>`); });
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100);
      cmap += `${part.length} beginbfchar\n${part.join('\n')}\nendbfchar\n`;
    }
    cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
    const cmapRaw = enc.encode(cmap);
    const cmapPacked = await deflate(cmapRaw);
    const cmapId = pdf.reserve();
    pdf.stream(cmapId, cmapPacked ? ' /Filter /FlateDecode' : '', cmapPacked ?? cmapRaw);
    pdf.obj(st.fontRef, `<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H `
      + `/DescendantFonts [${cidId} 0 R] /ToUnicode ${cmapId} 0 R >>`);
  }
}

function coversText(fk: FontkitFont, text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x20 || cp === 0xa0 || cp === 0x3000 || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfeff) continue;
    if (!fk.hasGlyphForCodePoint(cp)) return false;
  }
  return true;
}

async function chooseFont(supply: FontSupply, pf: ParsedFont, text: string): Promise<LoadedFont | null> {
  let knownButMissing = false;
  for (const fam of pf.families) {
    const list = await supply.candidates(fam);
    for (const lf of list) {
      if (coversText(lf.fk, text)) return lf;
    }
    if (list.length === 0 && supply.knows(fam)) knownButMissing = true;
  }
  // 화면이 쓴 글꼴 파일을 못 받았으면(오프라인 등) 다른 글꼴로 바꿔 쓰지 않고 쪽 그림에 남긴다.
  if (knownButMissing) return null;
  const fb = await supply.fallback();
  return fb && coversText(fb.fk, text) ? fb : null;
}

// ── 쪽 하나 그리기와 글자 받아 적기 ──

type TextFn = (text: string, x: number, y: number, maxWidth?: number) => void;

function captureRuns(ctx: CanvasRenderingContext2D, sink: TextRun[]): () => void {
  const record = (kind: 'fill' | 'stroke') => function (this: CanvasRenderingContext2D, text: string, x: number, y: number) {
    const t = this.getTransform();
    const ext = this as CanvasRenderingContext2D & { letterSpacing?: string; wordSpacing?: string };
    const ls = parseFloat(String(ext.letterSpacing ?? '0')) || 0;
    const ws = parseFloat(String(ext.wordSpacing ?? '0')) || 0;
    sink.push({
      kind,
      text: String(text ?? ''),
      x: Number(x) || 0,
      y: Number(y) || 0,
      font: this.font,
      fill: typeof this.fillStyle === 'string' ? this.fillStyle : null,
      stroke: typeof this.strokeStyle === 'string' ? this.strokeStyle : null,
      lineWidth: this.lineWidth,
      alpha: this.globalAlpha,
      m: [t.a, t.b, t.c, t.d, t.e, t.f],
      align: this.textAlign,
      baseline: this.textBaseline,
      direction: this.direction,
      letterSpacing: ls,
      wordSpacing: ws,
    });
  };
  const target = ctx as unknown as Record<string, TextFn>;
  target.fillText = record('fill') as TextFn;
  target.strokeText = record('stroke') as TextFn;
  return () => {
    delete target.fillText;
    delete target.strokeText;
  };
}

/** 벡터로 쓰지 못하는 글자를 쪽 그림에 원래대로 그린다. */
function replayOnCanvas(ctx: CanvasRenderingContext2D, run: TextRun): void {
  ctx.save();
  try {
    ctx.setTransform(run.m[0], run.m[1], run.m[2], run.m[3], run.m[4], run.m[5]);
    ctx.font = run.font;
    if (run.fill) ctx.fillStyle = run.fill;
    if (run.stroke) ctx.strokeStyle = run.stroke;
    ctx.lineWidth = run.lineWidth;
    ctx.globalAlpha = run.alpha;
    ctx.textAlign = run.align;
    ctx.textBaseline = run.baseline;
    ctx.direction = run.direction;
    try {
      const ext = ctx as CanvasRenderingContext2D & { letterSpacing?: string; wordSpacing?: string };
      ext.letterSpacing = `${run.letterSpacing}px`;
      ext.wordSpacing = `${run.wordSpacing}px`;
    } catch { /* 구형 */ }
    const proto = CanvasRenderingContext2D.prototype;
    if (run.kind === 'fill') proto.fillText.call(ctx, run.text, run.x, run.y);
    else proto.strokeText.call(ctx, run.text, run.x, run.y);
  } finally {
    ctx.restore();
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

export function pdfFileNameFor(fileName: string): string {
  const base = (fileName || '문서').replace(/\.(hwpx?|hml|hwp3|pdf|docx?|html?)$/i, '') || '문서';
  return `${base}.pdf`;
}

export async function buildVectorTextPdf(
  services: CommandServices,
  onProgress: (current: number, total: number) => void,
): Promise<PdfExportResult> {
  const wasm = services.wasm;
  const pageCount = wasm.pageCount;
  if (!pageCount) throw new Error('문서에 쪽이 없습니다');

  const fontkitMod = await import('@pdf-lib/fontkit');
  const fontkit = ((fontkitMod as unknown as { default?: FontkitModule }).default ?? fontkitMod) as unknown as FontkitModule;
  if (typeof fontkit.create !== 'function') throw new Error('글꼴 해석기를 불러오지 못했습니다');

  const pdf = new PdfBuilder();
  pdf.start();
  const catalogId = pdf.reserve();
  const pagesId = pdf.reserve();
  const infoId = pdf.reserve();
  const pageIds: number[] = [];
  const supply = new FontSupply(fontkit, pdf);
  const gsIds = new Map<string, number>();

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

  let vectorRuns = 0;
  let rasterRuns = 0;

  setMarks(false, false, false);
  try {
    // 글꼴 데우기(쪽 그림에 남길 글자도 웹 글꼴로 그려지게)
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

      // 1) 글자는 받아 적고 나머지만 그린다
      const src = document.createElement('canvas');
      const sctx = src.getContext('2d', { willReadFrequently: true })!;
      const runs: TextRun[] = [];
      const release = captureRuns(sctx, runs);
      try {
        wasm.renderPageToCanvasFiltered(i, src, RENDER_SCALE, 'all', 'screen');
      } finally {
        release();
      }
      const W = src.width || Math.round(info.width * RENDER_SCALE);
      const H = src.height || Math.round(info.height * RENDER_SCALE);
      const scale = W / info.width;

      // 2) 글자마다 글꼴을 정하고, 못 쓰는 글자는 쪽 그림에 그린다
      interface Planned {
        run: TextRun; pf: ParsedFont; lf: LoadedFont;
        color: { r: number; g: number; b: number; a: number };
        lay: ReturnType<FontkitFont['layout']>;
      }
      const planned: Planned[] = [];
      for (const run of runs) {
        if (!run.text || !run.text.trim()) continue;
        const pf = parseCanvasFont(run.font);
        const color = parseCssColor(run.kind === 'fill' ? run.fill : run.stroke);
        const lf = pf && color ? await chooseFont(supply, pf, run.text) : null;
        let lay: Planned['lay'] | null = null;
        if (lf) {
          try {
            lay = lf.fk.layout(run.text);
            // 배치 결과에 빈 글리프(.notdef)가 끼면 벡터로 쓰지 않는다.
            if (!lay.glyphs.length || lay.glyphs.some((g) => g.id === 0 && (g.codePoints ?? []).some((c) => c > 0x20))) lay = null;
          } catch { lay = null; }
        }
        if (pf && color && lf && lay) planned.push({ run, pf, lf, color, lay });
        else { replayOnCanvas(sctx, run); rasterRuns++; }
      }

      // 3) 남은 그림(흰 바탕 위). 아무것도 없으면 넣지 않는다.
      let content = '';
      let xobj = '';
      const flat = document.createElement('canvas');
      flat.width = W; flat.height = H;
      const ctx = flat.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(src, 0, 0);
      src.width = src.height = 0;
      const rgba = ctx.getImageData(0, 0, W, H).data;
      let blank = true;
      for (let s = 0; s < rgba.length; s += 4) {
        if (rgba[s] !== 255 || rgba[s + 1] !== 255 || rgba[s + 2] !== 255) { blank = false; break; }
      }
      if (!blank) {
        const rgb = new Uint8Array(W * H * 3);
        for (let s = 0, d = 0; s < rgba.length; s += 4, d += 3) {
          rgb[d] = rgba[s]; rgb[d + 1] = rgba[s + 1]; rgb[d + 2] = rgba[s + 2];
        }
        let imgData = await deflate(rgb);
        let filter = '/FlateDecode';
        if (!imgData || imgData.length > FLATE_MAX_BYTES) {
          const jpeg = new Uint8Array(await (await canvasToBlob(flat, 'image/jpeg', JPEG_QUALITY)).arrayBuffer());
          if (!imgData || jpeg.length < imgData.length) { imgData = jpeg; filter = '/DCTDecode'; }
        }
        const imgId = pdf.reserve();
        pdf.stream(imgId, ` /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter}`, imgData);
        content += `q ${f(wPt)} 0 0 ${f(hPt)} 0 0 cm /Im0 Do Q\n`;
        xobj = `/XObject << /Im0 ${imgId} 0 R >>`;
      }
      flat.width = flat.height = 0;

      // 4) 글자를 벡터로
      const F: Mat = [PX_TO_PT / scale, 0, 0, -PX_TO_PT / scale, 0, hPt];
      const pageFonts = new Map<string, number>();
      const pageGs = new Map<string, number>();
      const ts = { gs: '', color: '', lw: '', tf: '', mode: -1, tc: '' };
      let text = '';
      for (const { run, pf, lf, color, lay } of planned) {
        const alpha = Math.max(0, Math.min(1, run.alpha * color.a));
        if (alpha <= 0) continue;
        const st = supply.subsetFor(lf);
        const fk = lf.fk;
        const upm = fk.unitsPerEm || 1000;
        const size = pf.sizePx;
        let width = 0;
        let spaces = 0;
        const parts: string[] = [];
        let hex = '';
        lay.glyphs.forEach((g, gi) => {
          const cid = cidFor(st, g);
          hex += cid.toString(16).padStart(4, '0');
          const adv = lay.positions[gi]?.xAdvance ?? g.advanceWidth;
          width += (adv / upm) * size + run.letterSpacing;
          let adj = -((adv - g.advanceWidth) / upm) * 1000;
          const isSpace = (g.codePoints ?? []).some((c) => c === 0x20 || c === 0xa0 || c === 0x3000);
          if (isSpace && run.wordSpacing) { spaces++; adj -= (run.wordSpacing / size) * 1000; }
          if (Math.abs(adj) > 0.01) { parts.push(`<${hex}>`, f(adj)); hex = ''; }
        });
        if (hex) parts.push(`<${hex}>`);
        width += spaces * run.wordSpacing;
        const rtl = run.direction === 'rtl';
        let dx = 0;
        const a = run.align;
        if (a === 'center') dx = -width / 2;
        else if (a === 'right' || (a === 'end' && !rtl) || (a === 'start' && rtl)) dx = -width;
        const asc = (fk.ascent / upm) * size;
        const desc = (fk.descent / upm) * size; // 음수
        let dy = 0;
        switch (run.baseline) {
          case 'top': dy = asc; break;
          case 'hanging': dy = asc * 0.8; break;
          case 'middle': dy = (asc + desc) / 2; break;
          case 'bottom': case 'ideographic': dy = desc; break;
          default: dy = 0;
        }
        let glyph: Mat = [1, 0, 0, -1, run.x + dx, run.y + dy];
        if (pf.style !== 'normal') glyph = mul(glyph, [1, 0, 0.2, 1, 0, 0]);
        const tm = mul(F, mul(run.m, glyph));
        const syntheticBold = pf.weight >= 600 && lf.weightClass < 600;
        pageFonts.set(st.resName, st.fontRef);
        // 글자 상태는 바뀔 때만 쓴다(한 쪽 = 글자 객체 하나). 색·gs·w 는 글자 객체 안에서도 쓸 수 있다.
        let ops = '';
        const gsKey = alpha < 1 ? alpha.toFixed(3) : '1';
        if (gsKey !== ts.gs) {
          let gsName = 'GS1';
          if (gsKey !== '1') {
            let gsId = gsIds.get(gsKey);
            if (gsId === undefined) {
              gsId = pdf.reserve();
              pdf.obj(gsId, `<< /Type /ExtGState /ca ${gsKey} /CA ${gsKey} >>`);
              gsIds.set(gsKey, gsId);
            }
            gsName = `GS${gsKey.replace('.', '_')}`;
            pageGs.set(gsName, gsId);
          } else {
            let gsId = gsIds.get('1');
            if (gsId === undefined) {
              gsId = pdf.reserve();
              pdf.obj(gsId, '<< /Type /ExtGState /ca 1 /CA 1 >>');
              gsIds.set('1', gsId);
            }
            pageGs.set(gsName, gsId);
          }
          ops += `/${gsName} gs `;
          ts.gs = gsKey;
        }
        const col = `${f(color.r)} ${f(color.g)} ${f(color.b)}`;
        if (col !== ts.color) { ops += `${col} rg ${col} RG `; ts.color = col; }
        let mode = 0;
        let lw = ts.lw;
        if (run.kind === 'stroke') { mode = 1; lw = f(run.lineWidth || 1); }
        else if (syntheticBold) { mode = 2; lw = f(size * 0.03); }
        if (mode !== 0 && lw !== ts.lw) { ops += `${lw} w `; ts.lw = lw; }
        const tf = `/${st.resName} ${f(size)}`;
        if (tf !== ts.tf) { ops += `${tf} Tf `; ts.tf = tf; }
        if (mode !== ts.mode) { ops += `${mode} Tr `; ts.mode = mode; }
        const tc = f(run.letterSpacing);
        if (tc !== ts.tc) { ops += `${tc} Tc `; ts.tc = tc; }
        const shown = parts.length === 1 ? `${parts[0]} Tj` : `[${parts.join(' ')}] TJ`;
        text += `${ops}${tm.map(f).join(' ')} Tm ${shown}\n`;
        vectorRuns++;
      }

      if (text) content += `BT\n${text}ET\n`;
      const raw = enc.encode(content);
      const packed = await deflate(raw);
      const contentId = pdf.reserve();
      pdf.stream(contentId, packed ? ' /Filter /FlateDecode' : '', packed ?? raw);
      const fontRes = [...pageFonts].map(([n, id]) => `/${n} ${id} 0 R`).join(' ');
      const gsRes = [...pageGs].map(([n, id]) => `/${n} ${id} 0 R`).join(' ');
      const pageId = pdf.reserve();
      pdf.obj(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(wPt)} ${f(hPt)}] `
        + `/Resources << ${xobj}${fontRes ? ` /Font << ${fontRes} >>` : ''}${gsRes ? ` /ExtGState << ${gsRes} >>` : ''} >> `
        + `/Contents ${contentId} 0 R >>`);
      pageIds.push(pageId);
    }
  } finally {
    setMarks(saved.para, saved.ctrl, saved.tb);
  }

  await writeFonts(pdf, supply.used);
  pdf.obj(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  pdf.obj(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (ko-KR) /ViewerPreferences << /DisplayDocTitle true >> >>`);
  const fileName = pdfFileNameFor(wasm.fileName);
  const now = pdfDate(new Date());
  pdf.obj(infoId, `<< /Title ${pdfString(fileName.replace(/\.pdf$/i, ''))} /Producer ${pdfString('rhwp (iPad 수정판)')} /CreationDate (${now}) /ModDate (${now}) >>`);
  return { blob: pdf.finish(catalogId, infoId), fileName, pageCount, vectorRuns, rasterRuns };
}

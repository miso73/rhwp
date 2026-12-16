/**
 * [iPad fix40] WOFF2 → 일반 TrueType/OpenType 바이트.
 *
 * fontkit 은 WOFF2 글꼴에서 글리프 하나만 필요해도 glyf 표 전체를 JS 객체(점마다 객체)로 풀어
 * 글꼴 하나에 55~190MB 를 쓴다. iPad 에서 PDF 를 만들 때 글꼴 두세 개면 앱이 멈췄다.
 * Brotli 압축 풀기만 fontkit 에 맡기고(_decompress), WOFF2 의 변환된 glyf·loca·hmtx 는 여기서
 * 바이트로 바로 되살려 평범한 글꼴 파일을 만든다. 힌팅 명령은 버린다(윤곽만 쓰므로).
 * 사양: https://www.w3.org/TR/WOFF2/#glyf_table_format
 */

interface Woff2Entry {
  tag: string;
  offset: number;
  length: number;
  transformed: boolean;
  transformVersion: number;
  transformLength?: number;
}

interface Woff2FontLike {
  _decompress(): void;
  stream: { buffer: Uint8Array };
  directory: { flavor: number; tables: Record<string, Woff2Entry> };
}

class Reader {
  pos: number;
  private b: Uint8Array;
  readonly end: number;
  constructor(b: Uint8Array, start: number, end: number) { this.b = b; this.pos = start; this.end = end; }
  u8(): number { if (this.pos >= this.end) throw new Error('WOFF2 자료가 짧습니다'); return this.b[this.pos++]; }
  i8(): number { const v = this.u8(); return v > 127 ? v - 256 : v; }
  u16(): number { return (this.u8() << 8) | this.u8(); }
  i16(): number { const v = this.u16(); return v > 32767 ? v - 65536 : v; }
  u32(): number { return ((this.u16() << 16) | this.u16()) >>> 0; }
  u255(): number {
    const code = this.u8();
    if (code === 253) return this.u16();
    if (code === 255) return this.u8() + 253;
    if (code === 254) return this.u8() + 506;
    return code;
  }
  bytes(n: number): Uint8Array { const s = this.b.subarray(this.pos, this.pos + n); this.pos += n; return s; }
}

class Out {
  buf: Uint8Array;
  len = 0;
  constructor(cap = 1 << 16) { this.buf = new Uint8Array(cap); }
  private ensure(n: number) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const nb = new Uint8Array(cap); nb.set(this.buf.subarray(0, this.len)); this.buf = nb;
  }
  u8(v: number) { this.ensure(1); this.buf[this.len++] = v & 0xff; }
  u16(v: number) { this.ensure(2); this.buf[this.len++] = (v >> 8) & 0xff; this.buf[this.len++] = v & 0xff; }
  i16(v: number) { this.u16(v < 0 ? v + 65536 : v); }
  u32(v: number) { this.u16((v >>> 16) & 0xffff); this.u16(v & 0xffff); }
  bytes(b: Uint8Array) { this.ensure(b.length); this.buf.set(b, this.len); this.len += b.length; }
  pad4() { while (this.len % 4) this.u8(0); }
  done(): Uint8Array { return this.buf.slice(0, this.len); }
}

function withSign(flag: number, v: number): number { return flag & 1 ? v : -v; }

/** 변환된 glyf 를 되살려 glyf·loca(긴 형식)와 글리프별 xMin 을 돌려준다. */
function reconstructGlyf(data: Uint8Array, start: number, end: number): { glyf: Uint8Array; loca: Uint8Array; xMins: Int16Array } {
  const h = new Reader(data, start, end);
  h.u16(); // reserved
  h.u16(); // optionFlags
  const numGlyphs = h.u16();
  h.u16(); // indexFormat
  const sizes = Array.from({ length: 7 }, () => h.u32());
  let p = h.pos;
  const streams = sizes.map((sz) => { const r = new Reader(data, p, p + sz); p += sz; return r; });
  const [nContourS, nPointsS, flagS, glyphS, compositeS, bboxS] = streams;
  const bitmapLen = 4 * Math.floor((numGlyphs + 31) / 32);
  const bboxBitmap = bboxS.bytes(bitmapLen);

  const glyf = new Out(1 << 20);
  const loca = new Out((numGlyphs + 1) * 4);
  const xMins = new Int16Array(numGlyphs);
  const xs: number[] = []; const ys: number[] = []; const on: boolean[] = [];

  for (let gi = 0; gi < numGlyphs; gi++) {
    loca.u32(glyf.len);
    const nContours = nContourS.i16();
    const hasBbox = (bboxBitmap[gi >> 3] & (0x80 >> (gi & 7))) !== 0;
    if (nContours === 0) continue; // 빈 글리프
    if (nContours > 0) {
      const ends: number[] = [];
      let total = 0;
      for (let c = 0; c < nContours; c++) { total += nPointsS.u255(); ends.push(total - 1); }
      xs.length = 0; ys.length = 0; on.length = 0;
      let x = 0; let y = 0;
      for (let i = 0; i < total; i++) {
        let flag = flagS.u8();
        on.push(!(flag >> 7));
        flag &= 0x7f;
        let dx: number; let dy: number;
        if (flag < 10) { dx = 0; dy = withSign(flag, ((flag & 14) << 7) + glyphS.u8()); }
        else if (flag < 20) { dx = withSign(flag, (((flag - 10) & 14) << 7) + glyphS.u8()); dy = 0; }
        else if (flag < 84) {
          const b0 = flag - 20; const b1 = glyphS.u8();
          dx = withSign(flag, 1 + (b0 & 0x30) + (b1 >> 4));
          dy = withSign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f));
        } else if (flag < 120) {
          const b0 = flag - 84;
          dx = withSign(flag, 1 + (Math.floor(b0 / 12) << 8) + glyphS.u8());
          dy = withSign(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + glyphS.u8());
        } else if (flag < 124) {
          const b1 = glyphS.u8(); const b2 = glyphS.u8();
          dx = withSign(flag, (b1 << 4) + (b2 >> 4));
          dy = withSign(flag >> 1, ((b2 & 0x0f) << 8) + glyphS.u8());
        } else {
          dx = withSign(flag, glyphS.u16());
          dy = withSign(flag >> 1, glyphS.u16());
        }
        x += dx; y += dy;
        xs.push(x); ys.push(y);
      }
      glyphS.u255(); // 명령 길이(명령은 버린다)
      let xMin: number; let yMin: number; let xMax: number; let yMax: number;
      if (hasBbox) { xMin = bboxS.i16(); yMin = bboxS.i16(); xMax = bboxS.i16(); yMax = bboxS.i16(); }
      else {
        xMin = Math.min(...xs); xMax = Math.max(...xs); yMin = Math.min(...ys); yMax = Math.max(...ys);
      }
      xMins[gi] = xMin;
      glyf.i16(nContours); glyf.i16(xMin); glyf.i16(yMin); glyf.i16(xMax); glyf.i16(yMax);
      for (const e of ends) glyf.u16(e);
      glyf.u16(0);
      for (let i = 0; i < total; i++) glyf.u8(on[i] ? 1 : 0);
      let px = 0; for (let i = 0; i < total; i++) { glyf.i16(xs[i] - px); px = xs[i]; }
      let py = 0; for (let i = 0; i < total; i++) { glyf.i16(ys[i] - py); py = ys[i]; }
      glyf.pad4();
    } else {
      // 합성 글리프: 구성 요소를 그대로 옮기고 명령은 길이 0 으로 둔다.
      const xMin = bboxS.i16(); const yMin = bboxS.i16(); const xMax = bboxS.i16(); const yMax = bboxS.i16();
      xMins[gi] = xMin;
      glyf.i16(-1); glyf.i16(xMin); glyf.i16(yMin); glyf.i16(xMax); glyf.i16(yMax);
      let more = true; let haveInstr = false;
      while (more) {
        const flags = compositeS.u16();
        haveInstr = haveInstr || (flags & 0x0100) !== 0;
        more = (flags & 0x0020) !== 0;
        let argLen = flags & 0x0001 ? 4 : 2;
        if (flags & 0x0008) argLen += 2;
        else if (flags & 0x0040) argLen += 4;
        else if (flags & 0x0080) argLen += 8;
        glyf.u16(flags);
        glyf.bytes(compositeS.bytes(2 + argLen)); // glyphIndex + 인자 + 변환
      }
      if (haveInstr) { glyphS.u255(); glyf.u16(0); }
      glyf.pad4();
    }
  }
  loca.u32(glyf.len);
  return { glyf: glyf.done(), loca: loca.done(), xMins };
}

function reconstructHmtx(data: Uint8Array, start: number, end: number, numHMetrics: number, numGlyphs: number, xMins: Int16Array): Uint8Array {
  const r = new Reader(data, start, end);
  const flags = r.u8();
  const adv: number[] = [];
  for (let i = 0; i < numHMetrics; i++) adv.push(r.u16());
  const out = new Out(numHMetrics * 4 + (numGlyphs - numHMetrics) * 2);
  const lsb1: number[] = [];
  for (let i = 0; i < numHMetrics; i++) lsb1.push(flags & 1 ? xMins[i] : r.i16());
  for (let i = 0; i < numHMetrics; i++) { out.u16(adv[i]); out.i16(lsb1[i]); }
  for (let i = numHMetrics; i < numGlyphs; i++) out.i16(flags & 2 ? xMins[i] : r.i16());
  return out.done();
}

/** fontkit 의 WOFF2 글꼴 객체로 Brotli 만 풀게 하고 나머지는 직접 되살린다. */
export function woff2ToSfnt(font: Woff2FontLike): Uint8Array {
  font._decompress();
  const data = font.stream.buffer;
  const entries = Object.values(font.directory.tables);
  const tables = new Map<string, Uint8Array>();
  const get = (e: Woff2Entry) => data.subarray(e.offset, e.offset + (e.transformed ? (e.transformLength ?? e.length) : e.length));
  for (const e of entries) {
    if (e.transformed && (e.tag === 'glyf' || e.tag === 'loca' || e.tag === 'hmtx')) continue;
    tables.set(e.tag, get(e));
  }
  const glyfE = font.directory.tables.glyf;
  let xMins: Int16Array = new Int16Array(0);
  if (glyfE && glyfE.transformed) {
    const g = reconstructGlyf(data, glyfE.offset, glyfE.offset + (glyfE.transformLength ?? glyfE.length));
    tables.set('glyf', g.glyf);
    tables.set('loca', g.loca);
    xMins = g.xMins;
    const head = tables.get('head');
    if (head) {
      const nh = head.slice();
      nh[50] = 0; nh[51] = 1; // indexToLocFormat = 1(긴 형식)
      tables.set('head', nh);
    }
  }
  const hmtxE = font.directory.tables.hmtx;
  if (hmtxE && hmtxE.transformed) {
    const hhea = tables.get('hhea');
    const maxp = tables.get('maxp');
    if (!hhea || !maxp) throw new Error('WOFF2: hhea/maxp 가 없습니다');
    const numH = (hhea[34] << 8) | hhea[35];
    const numG = (maxp[4] << 8) | maxp[5];
    tables.set('hmtx', reconstructHmtx(data, hmtxE.offset, hmtxE.offset + (hmtxE.transformLength ?? hmtxE.length), numH, numG, xMins));
  }

  const tags = [...tables.keys()].sort();
  const n = tags.length;
  let entrySelector = 0;
  while ((1 << (entrySelector + 1)) <= n) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  let size = 12 + n * 16;
  for (const t of tags) size += (tables.get(t)!.length + 3) & ~3;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, font.directory.flavor >>> 0);
  dv.setUint16(4, n); dv.setUint16(6, searchRange); dv.setUint16(8, entrySelector); dv.setUint16(10, n * 16 - searchRange);
  let off = 12 + n * 16;
  tags.forEach((t, i) => {
    const d = tables.get(t)!;
    const at = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[at + k] = t.charCodeAt(k);
    dv.setUint32(at + 4, 0); // 검사합: fontkit 은 보지 않는다(PDF 에는 새로 만든 부분 글꼴을 싣는다)
    dv.setUint32(at + 8, off);
    dv.setUint32(at + 12, d.length);
    out.set(d, off);
    off += (d.length + 3) & ~3;
  });
  return out;
}

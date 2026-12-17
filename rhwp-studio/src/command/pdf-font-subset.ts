/**
 * [iPad fix39] 쓰인 글자만 담은 TrueType 부분 글꼴을 직접 만든다.
 *
 * 앱의 웹 글꼴은 WOFF2·WOFF(·OTF) 라 그대로는 PDF 에 실을 수 없다. fontkit 으로 글꼴을 읽어
 * 글리프 윤곽(path)만 꺼내고, 그 윤곽으로 작은 TrueType 글꼴을 새로 쓴다. fontkit 의 부분 글꼴
 * 만들기는 WOFF2 글꼴에서 글리프가 비거나 파일이 수 MB 로 부푸는 문제가 있어 쓰지 않는다.
 *
 * - 2차 곡선(TrueType 윤곽)은 그대로, 3차 곡선(CFF 윤곽)은 2차 곡선 몇 개로 나눠 근사한다
 *   (오차 0.5 글꼴 단위 이내 — 화면·인쇄에서 구별되지 않는다).
 * - 글리프 번호는 PDF 의 CID 와 같게 0(.notdef), 1, 2 … 로 다시 매긴다(CIDToGIDMap Identity).
 */
import { Bytes, checksum, utf16be } from './pdf-text-font.ts';

export interface PathCommand { command: string; args: number[] }

export interface SubsetGlyphInput {
  commands: PathCommand[];
  advance: number;
}

interface Pt { x: number; y: number; on: boolean }

function cubicToQuads(
  p0x: number, p0y: number, c1x: number, c1y: number, c2x: number, c2y: number, p3x: number, p3y: number,
  tolerance = 0.5,
): Array<[number, number, number, number]> {
  // 2차 근사 오차 추정: √3/36 · |p3 − 3c2 + 3c1 − p0|
  const dx = p3x - 3 * c2x + 3 * c1x - p0x;
  const dy = p3y - 3 * c2y + 3 * c1y - p0y;
  const err = (Math.sqrt(3) / 36) * Math.hypot(dx, dy);
  const n = Math.max(1, Math.min(16, Math.ceil(Math.cbrt(err / tolerance))));
  const out: Array<[number, number, number, number]> = [];
  const at = (t: number) => {
    const u = 1 - t;
    return [
      u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p3x,
      u * u * u * p0y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p3y,
    ];
  };
  const d = (t: number) => {
    const u = 1 - t;
    return [
      3 * u * u * (c1x - p0x) + 6 * u * t * (c2x - c1x) + 3 * t * t * (p3x - c2x),
      3 * u * u * (c1y - p0y) + 6 * u * t * (c2y - c1y) + 3 * t * t * (p3y - c2y),
    ];
  };
  for (let i = 0; i < n; i++) {
    const t0 = i / n; const t1 = (i + 1) / n;
    const [ax, ay] = at(t0); const [bx, by] = at(t1);
    const [dax, day] = d(t0); const [dbx, dby] = d(t1);
    // 양 끝 접선의 교점을 조절점으로. 평행하면 중점의 3차 값을 쓴다.
    const h = (t1 - t0);
    const pax = ax + (dax * h) / 2; const pay = ay + (day * h) / 2;
    const pbx = bx - (dbx * h) / 2; const pby = by - (dby * h) / 2;
    out.push([(pax + pbx) / 2, (pay + pby) / 2, bx, by]);
  }
  return out;
}

function contoursFromPath(commands: PathCommand[]): Pt[][] {
  const contours: Pt[][] = [];
  let cur: Pt[] | null = null;
  let lx = 0; let ly = 0;
  const close = () => {
    if (cur && cur.length > 1) {
      const a = cur[0]; const b = cur[cur.length - 1];
      if (b.on && a.on && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y)) cur.pop();
    }
    if (cur && cur.length > 1) contours.push(cur);
    cur = null;
  };
  for (const c of commands) {
    const a = c.args;
    switch (c.command) {
      case 'moveTo':
        close();
        cur = [{ x: a[0], y: a[1], on: true }];
        lx = a[0]; ly = a[1];
        break;
      case 'lineTo':
        if (!cur) cur = [{ x: lx, y: ly, on: true }];
        cur.push({ x: a[0], y: a[1], on: true });
        lx = a[0]; ly = a[1];
        break;
      case 'quadraticCurveTo':
        if (!cur) cur = [{ x: lx, y: ly, on: true }];
        cur.push({ x: a[0], y: a[1], on: false }, { x: a[2], y: a[3], on: true });
        lx = a[2]; ly = a[3];
        break;
      case 'bezierCurveTo':
        if (!cur) cur = [{ x: lx, y: ly, on: true }];
        for (const [qx, qy, x, y] of cubicToQuads(lx, ly, a[0], a[1], a[2], a[3], a[4], a[5])) {
          cur.push({ x: qx, y: qy, on: false }, { x, y, on: true });
        }
        lx = a[4]; ly = a[5];
        break;
      case 'closePath':
        close();
        break;
      default:
        break;
    }
  }
  close();
  return contours;
}

interface EncodedGlyph { data: Uint8Array; xMin: number; yMin: number; xMax: number; yMax: number; points: number; contours: number }

function encodeGlyph(commands: PathCommand[]): EncodedGlyph {
  const contours = contoursFromPath(commands)
    .map((ct) => {
      // 정수로 반올림하고 같은 자리 연속 점은 하나로
      const out: Pt[] = [];
      for (const p of ct) {
        const q = { x: Math.round(p.x), y: Math.round(p.y), on: p.on };
        const last = out[out.length - 1];
        if (last && last.x === q.x && last.y === q.y && last.on === q.on) continue;
        out.push(q);
      }
      return out;
    })
    .filter((ct) => ct.length >= 2);
  if (contours.length === 0) return { data: new Uint8Array(0), xMin: 0, yMin: 0, xMax: 0, yMax: 0, points: 0, contours: 0 };
  let xMin = Infinity; let yMin = Infinity; let xMax = -Infinity; let yMax = -Infinity;
  const pts: Pt[] = [];
  const ends: number[] = [];
  for (const ct of contours) {
    for (const p of ct) {
      pts.push(p);
      if (p.x < xMin) xMin = p.x; if (p.x > xMax) xMax = p.x;
      if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y;
    }
    ends.push(pts.length - 1);
  }
  const b = new Bytes().i16(contours.length).i16(xMin).i16(yMin).i16(xMax).i16(yMax);
  for (const e of ends) b.u16(e);
  b.u16(0); // 명령 없음
  for (const p of pts) b.u8(p.on ? 1 : 0); // x·y 모두 2바이트 부호 있는 차이값
  let px = 0;
  for (const p of pts) { b.i16(p.x - px); px = p.x; }
  let py = 0;
  for (const p of pts) { b.i16(p.y - py); py = p.y; }
  while (b.length % 4 !== 0) b.u8(0);
  return { data: b.done(), xMin, yMin, xMax, yMax, points: pts.length, contours: contours.length };
}

/** cmap format 4: 코드와 글리프 번호가 함께 1씩 늘어나는 구간마다 한 segment(idDelta). */
function cmapFormat4(pairs: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const sorted = [...pairs].filter(([cp, gid]) => cp >= 0 && cp < 0xffff && gid > 0).sort((a, b) => a[0] - b[0]);
  const segs: Array<[number, number, number]> = []; // start, end, delta
  for (const [cp, gid] of sorted) {
    const last = segs[segs.length - 1];
    if (last && cp === last[1] + 1 && ((gid - cp) & 0xffff) === last[2]) last[1] = cp;
    else if (!last || cp > last[1]) segs.push([cp, cp, (gid - cp) & 0xffff]);
  }
  segs.push([0xffff, 0xffff, 1]);
  if (16 + segs.length * 8 > 0xffff) throw new Error('cmap 이 너무 큽니다');
  const segX2 = segs.length * 2;
  let es = 0;
  while ((1 << (es + 1)) <= segs.length) es++;
  const sr = (1 << es) * 2;
  const b = new Bytes().u16(4).u16(16 + segs.length * 8).u16(0).u16(segX2).u16(sr).u16(es).u16(segX2 - sr);
  for (const s of segs) b.u16(s[1]);
  b.u16(0);
  for (const s of segs) b.u16(s[0]);
  for (const s of segs) b.u16(s[2]);
  for (let i = 0; i < segs.length; i++) b.u16(0);
  return b.done();
}

export interface SubsetFontInfo {
  bytes: Uint8Array;
  bbox: [number, number, number, number];
}

/** 글리프 0 은 .notdef 로 쓴다(입력 glyphs[0]). */
export function buildTrueTypeSubset(opts: {
  name: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  glyphs: SubsetGlyphInput[];
  /** [iPad fix44] 브라우저용으로 쓸 때: 유니코드(BMP) → 글리프 번호. 없으면 빈 cmap(PDF 용). */
  cmap?: ReadonlyArray<readonly [number, number]>;
}): SubsetFontInfo {
  const upm = Math.max(16, Math.round(opts.unitsPerEm));
  const enc = opts.glyphs.map((g) => encodeGlyph(g.commands));
  const n = enc.length;
  let xMin = 0; let yMin = 0; let xMax = 0; let yMax = 0; let maxPoints = 0; let maxContours = 0; let advMax = 0;
  let first = true;
  enc.forEach((g, i) => {
    advMax = Math.max(advMax, Math.round(opts.glyphs[i].advance));
    if (g.contours === 0) return;
    if (first) { xMin = g.xMin; yMin = g.yMin; xMax = g.xMax; yMax = g.yMax; first = false; }
    xMin = Math.min(xMin, g.xMin); yMin = Math.min(yMin, g.yMin);
    xMax = Math.max(xMax, g.xMax); yMax = Math.max(yMax, g.yMax);
    maxPoints = Math.max(maxPoints, g.points); maxContours = Math.max(maxContours, g.contours);
  });
  const asc = Math.round(opts.ascent);
  const desc = Math.round(opts.descent);

  const glyf = new Bytes();
  const loca = new Bytes();
  let off = 0;
  for (const g of enc) { loca.u32(off); glyf.bytes(g.data); off += g.data.length; }
  loca.u32(off);
  if (off === 0) glyf.zeros(4);

  const hmtx = new Bytes();
  enc.forEach((g, i) => { hmtx.u16(Math.max(0, Math.round(opts.glyphs[i].advance))).i16(g.contours ? g.xMin : 0); });

  const tables: Record<string, Uint8Array> = {};
  tables.head = new Bytes()
    .fixed(1).fixed(1).u32(0).u32(0x5f0f3cf5).u16(0x000b).u16(upm)
    .zeros(8).zeros(8)
    .i16(xMin).i16(yMin).i16(xMax).i16(yMax)
    .u16(0).u16(8).i16(2)
    .i16(1) // indexToLocFormat: long
    .i16(0)
    .done();
  tables.hhea = new Bytes()
    .fixed(1).i16(asc).i16(desc).i16(0).u16(advMax)
    .i16(xMin).i16(0).i16(xMax).i16(1).i16(0).i16(0).zeros(8).i16(0).u16(n)
    .done();
  tables.maxp = new Bytes()
    .fixed(1).u16(n).u16(maxPoints).u16(maxContours).u16(0).u16(0).u16(2)
    .u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0)
    .done();
  tables.hmtx = hmtx.done();
  tables.loca = loca.done();
  tables.glyf = glyf.done();
  // cmap: PDF 는 CID→GID(항등)로 고르므로 빈 format 4 만 둔다. 브라우저용은 실제 대응표를 쓴다.
  tables.cmap = new Bytes().u16(0).u16(1).u16(3).u16(1).u32(12).bytes(cmapFormat4(opts.cmap ?? [])).done();
  const psName = opts.name.replace(/[^A-Za-z0-9-]/g, '').slice(0, 60) || 'RhwpSubset';
  const names: Array<[number, string]> = [[1, psName], [2, 'Regular'], [3, psName], [4, psName], [5, 'Version 1.0'], [6, psName]];
  const nameStrings = names.map(([, s]) => utf16be(s));
  const nb = new Bytes().u16(0).u16(names.length).u16(6 + names.length * 12);
  let so = 0;
  names.forEach(([id], i) => { nb.u16(3).u16(1).u16(0x409).u16(id).u16(nameStrings[i].length).u16(so); so += nameStrings[i].length; });
  for (const s of nameStrings) nb.bytes(s);
  tables.name = nb.done();
  tables.post = new Bytes().fixed(3).fixed(0).i16(-100).i16(50).u32(0).zeros(16).done();
  tables['OS/2'] = new Bytes()
    .u16(3).i16(Math.round(advMax / 2)).u16(400).u16(5).u16(0)
    .i16(650).i16(600).i16(0).i16(75).i16(650).i16(600).i16(0).i16(350).i16(50).i16(250).i16(0)
    .zeros(10).u32(0).u32(0).u32(0).u32(0).tag('NONE').u16(0x0040).u16(0x0020).u16(0xffff)
    .i16(asc).i16(desc).i16(0).u16(Math.max(0, yMax, asc)).u16(Math.max(0, -yMin, -desc))
    .u32(0).u32(0).i16(Math.round(asc * 0.5)).i16(Math.round(asc * 0.7)).u16(0).u16(0x20).u16(0)
    .done();

  const tags = Object.keys(tables).sort();
  const numTables = tags.length;
  let entrySelector = 0;
  while ((1 << (entrySelector + 1)) <= numTables) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  const header = new Bytes().u32(0x00010000).u16(numTables).u16(searchRange).u16(entrySelector).u16(numTables * 16 - searchRange);
  let offset = 12 + numTables * 16;
  const parts: Uint8Array[] = [];
  let headAt = -1;
  for (const tag of tags) {
    const data = tables[tag];
    header.tag(tag).u32(checksum(data)).u32(offset).u32(data.length);
    if (tag === 'head') headAt = offset;
    parts.push(data);
    const pad = (4 - (data.length % 4)) % 4;
    if (pad) parts.push(new Uint8Array(pad));
    offset += data.length + pad;
  }
  const head = header.done();
  const font = new Uint8Array(offset);
  font.set(head, 0);
  let at = head.length;
  for (const p of parts) { font.set(p, at); at += p.length; }
  const adjust = (0xb1b0afba - checksum(font)) >>> 0;
  const ca = headAt + 8;
  font[ca] = adjust >>> 24; font[ca + 1] = (adjust >>> 16) & 0xff; font[ca + 2] = (adjust >>> 8) & 0xff; font[ca + 3] = adjust & 0xff;
  return { bytes: font, bbox: [xMin, yMin, xMax, yMax] };
}

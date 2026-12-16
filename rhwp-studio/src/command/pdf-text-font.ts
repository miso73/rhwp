/**
 * [iPad fix38] PDF 보이지 않는 글자 층용 「빈 글리프 TrueType 글꼴」.
 *
 * 종전 글자 층은 Type3 글꼴에 크기 0 짜리 글리프(d1 0 0 0 0)를 썼다. 찾기·복사는 되는 앱도
 * 있지만, iPhone·iPad 의 PDF 보기(PDFKit)는 글자 상자가 0 이라 글자를 고를 수 없어 「말하기」로
 * 읽을 수 없었다. 스캔 문서 OCR 결과(PDF+보이지 않는 글자)가 널리 쓰는 방식 그대로,
 * 모양 없는(윤곽 없는) 글리프 하나만 가진 작은 TrueType 글꼴을 실어 CIDFontType2·Identity-H 로
 * 쓴다. 모든 CID 를 그 글리프로 보내고(CIDToGIDMap), 글자 코드 = UTF-16 코드 단위라서
 * ToUnicode 는 항등 사상이다. 글리프마다 폭(1000/1000 em)과 글꼴 상자가 있어 PDFKit 이 글자를
 * 고르고 읽을 수 있다.
 *
 * 글꼴 파일은 외부에서 가져오지 않고 여기서 바이트로 만든다(라이선스 걱정 없음).
 */

const FONT_NAME = 'RhwpGlyphLess';

export class Bytes {
  private out: number[] = [];
  u8(v: number): this { this.out.push(v & 0xff); return this; }
  u16(v: number): this { return this.u8(v >> 8).u8(v); }
  i16(v: number): this { return this.u16(v < 0 ? v + 0x10000 : v); }
  u32(v: number): this { return this.u16((v >>> 16) & 0xffff).u16(v & 0xffff); }
  fixed(major: number, minor = 0): this { return this.u16(major).u16(minor); }
  zeros(n: number): this { for (let i = 0; i < n; i++) this.u8(0); return this; }
  tag(s: string): this { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i)); return this; }
  bytes(b: ArrayLike<number>): this { for (let i = 0; i < b.length; i++) this.u8(b[i]); return this; }
  get length(): number { return this.out.length; }
  done(): Uint8Array { return Uint8Array.from(this.out); }
}

export function checksum(data: Uint8Array): number {
  let sum = 0;
  const padded = data.length % 4 === 0 ? data : Uint8Array.from([...data, ...new Array(4 - (data.length % 4)).fill(0)]);
  for (let i = 0; i < padded.length; i += 4) {
    sum = (sum + ((padded[i] << 24) | (padded[i + 1] << 16) | (padded[i + 2] << 8) | padded[i + 3])) >>> 0;
  }
  return sum >>> 0;
}

export function utf16be(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out.push(c >> 8, c & 0xff); }
  return out;
}

/** 윤곽 없는 글리프 두 개(.notdef, 빈 글리프)의 TrueType 글꼴. 폭은 둘 다 1000/1000 em. */
export function buildGlyphlessTtf(): Uint8Array {
  const tables: Record<string, Uint8Array> = {};

  // head (checkSumAdjustment 는 맨 끝에 채운다)
  tables.head = new Bytes()
    .fixed(1).fixed(1) // version, fontRevision
    .u32(0) // checkSumAdjustment
    .u32(0x5f0f3cf5) // magic
    .u16(0x000b) // flags
    .u16(1000) // unitsPerEm
    .zeros(8).zeros(8) // created, modified
    .i16(0).i16(-200).i16(1000).i16(800) // xMin yMin xMax yMax
    .u16(0) // macStyle
    .u16(8) // lowestRecPPEM
    .i16(2) // fontDirectionHint
    .i16(0) // indexToLocFormat: short
    .i16(0) // glyphDataFormat
    .done();

  tables.hhea = new Bytes()
    .fixed(1)
    .i16(800).i16(-200).i16(0) // ascender descender lineGap
    .u16(1000) // advanceWidthMax
    .i16(0).i16(0).i16(1000) // minLSB minRSB xMaxExtent
    .i16(1).i16(0).i16(0) // caretSlopeRise/Run, caretOffset
    .zeros(8) // reserved
    .i16(0) // metricDataFormat
    .u16(2) // numberOfHMetrics
    .done();

  tables.maxp = new Bytes()
    .fixed(1)
    .u16(2) // numGlyphs
    .u16(0).u16(0).u16(0).u16(0) // maxPoints maxContours maxCompositePoints maxCompositeContours
    .u16(2) // maxZones
    .u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0) // twilight..componentDepth
    .done();

  tables.hmtx = new Bytes().u16(1000).i16(0).u16(1000).i16(0).done();
  // 두 글리프 모두 비어 있다: loca 오프셋이 모두 0. glyf 는 빈 표로 두지 않고 4바이트를 둔다.
  tables.loca = new Bytes().u16(0).u16(0).u16(0).done();
  tables.glyf = new Bytes().zeros(4).done();

  // cmap: 끝 구간만 있는 format 4 (PDF 는 CIDToGIDMap 을 쓰므로 실제 사상은 필요 없다)
  const fmt4 = new Bytes()
    .u16(4).u16(32).u16(0) // format length language
    .u16(4).u16(4).u16(1).u16(0) // segCountX2=4 searchRange entrySelector rangeShift
    .u16(0x0020).u16(0xffff) // endCode[2]
    .u16(0) // reservedPad
    .u16(0x0020).u16(0xffff) // startCode[2]
    .i16(1 - 0x20).i16(1) // idDelta: U+0020 → 1, U+FFFF → 0
    .u16(0).u16(0) // idRangeOffset
    .done();
  tables.cmap = new Bytes().u16(0).u16(1).u16(3).u16(1).u32(12).bytes(fmt4).done();

  const names: Array<[number, string]> = [
    [1, FONT_NAME], [2, 'Regular'], [3, `${FONT_NAME}-1.0`], [4, FONT_NAME], [5, 'Version 1.0'], [6, FONT_NAME],
  ];
  const nameStrings = names.map(([, s]) => utf16be(s));
  const nameHeader = new Bytes().u16(0).u16(names.length).u16(6 + names.length * 12);
  let off = 0;
  names.forEach(([id], i) => {
    nameHeader.u16(3).u16(1).u16(0x409).u16(id).u16(nameStrings[i].length).u16(off);
    off += nameStrings[i].length;
  });
  for (const s of nameStrings) nameHeader.bytes(s);
  tables.name = nameHeader.done();

  tables.post = new Bytes().fixed(3).fixed(0).i16(-100).i16(50).u32(0).zeros(16).done();

  tables['OS/2'] = new Bytes()
    .u16(3) // version
    .i16(1000) // xAvgCharWidth
    .u16(400).u16(5).u16(0) // weight width fsType(설치 가능)
    .i16(650).i16(600).i16(0).i16(75) // subscript size x/y offset x/y
    .i16(650).i16(600).i16(0).i16(350) // superscript
    .i16(50).i16(250) // strikeout size/pos
    .i16(0) // sFamilyClass
    .zeros(10) // panose
    .u32(0).u32(0).u32(0).u32(0) // ulUnicodeRange
    .tag('NONE')
    .u16(0x0040) // fsSelection REGULAR
    .u16(0x0020).u16(0xffff) // first/last char index
    .i16(800).i16(-200).i16(0) // typo asc desc gap
    .u16(1000).u16(200) // win ascent descent
    .u32(0).u32(0) // codepage ranges
    .i16(500).i16(700) // xHeight capHeight
    .u16(0).u16(0x20).u16(0) // default break maxContext
    .done();

  const tags = Object.keys(tables).sort();
  const numTables = tags.length;
  let entrySelector = 0;
  while ((1 << (entrySelector + 1)) <= numTables) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  const header = new Bytes()
    .u32(0x00010000).u16(numTables).u16(searchRange).u16(entrySelector).u16(numTables * 16 - searchRange);
  let offset = 12 + numTables * 16;
  const body = new Bytes();
  const headOffsetHolder = { at: -1 };
  for (const tag of tags) {
    const data = tables[tag];
    header.tag(tag).u32(checksum(data)).u32(offset).u32(data.length);
    if (tag === 'head') headOffsetHolder.at = offset;
    body.bytes(data);
    const pad = (4 - (data.length % 4)) % 4;
    body.zeros(pad);
    offset += data.length + pad;
  }
  const font = Uint8Array.from([...header.done(), ...body.done()]);
  const adjust = (0xb1b0afba - checksum(font)) >>> 0;
  const at = headOffsetHolder.at + 8;
  font[at] = adjust >>> 24; font[at + 1] = (adjust >>> 16) & 0xff; font[at + 2] = (adjust >>> 8) & 0xff; font[at + 3] = adjust & 0xff;
  return font;
}

/** 모든 CID(0..65535)를 글리프 1(빈 글리프)로 보내는 CIDToGIDMap 스트림 내용. */
export function cidToGidMapAllToGlyph1(): Uint8Array {
  const map = new Uint8Array(65536 * 2);
  for (let i = 1; i < map.length; i += 2) map[i] = 1;
  return map;
}

/** 코드(UTF-16 코드 단위) = 유니코드인 항등 ToUnicode CMap. 대리 쌍 영역(D800–DFFF)은 뺀다. */
export function identityToUnicodeCMap(): string {
  let s = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
    + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
    + '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  const ranges: string[] = [];
  for (let hi = 0; hi < 256; hi++) {
    if (hi >= 0xd8 && hi <= 0xdf) continue;
    const h = hi.toString(16).padStart(2, '0').toUpperCase();
    ranges.push(`<${h}00> <${h}FF> <${h}00>`);
  }
  for (let i = 0; i < ranges.length; i += 100) {
    const part = ranges.slice(i, i + 100);
    s += `${part.length} beginbfrange\n${part.join('\n')}\nendbfrange\n`;
  }
  s += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
  return s;
}

export const GLYPHLESS_FONT_NAME = FONT_NAME;

/** 글자 층에 넣을 문자의 2바이트 코드(BMP 만). 넣을 수 없으면 null. */
export function glyphCode(ch: string): string | null {
  if (ch.length !== 1) return null; // 보조 평면 글자(대리 쌍)는 뺀다
  const c = ch.charCodeAt(0);
  if (c >= 0xd800 && c <= 0xdfff) return null;
  return c.toString(16).padStart(4, '0').toUpperCase();
}

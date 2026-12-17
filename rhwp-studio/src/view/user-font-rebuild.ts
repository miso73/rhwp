/**
 * [iPad fix44] 내 글꼴 파일을 브라우저가 받아들이는 깨끗한 TrueType 으로 다시 만든다.
 *
 * 1990년대 한글 TrueType(양재소슬체S YSOS07.TTF 등)은 글리프 경계 상자가 틀리고 힌팅 표가 어긋나는 등
 * 구조 오류가 있다. 크롬은 고쳐 가며 쓰지만 iPad 사파리는 이런 파일을 글꼴로 쓰지 않아, 글꼴 목록에는
 * 있어도 문서에는 대체 글꼴이 나왔다. 윤곽·폭·문자 대응만 옮겨 새 파일을 만들고(힌팅 버림) 그것으로
 * 등록한다. 글꼴 해석은 PDF 내보내기와 같은 fontkit 을 쓴다(필요할 때만 불러온다).
 */
import { buildTrueTypeSubset, type PathCommand } from '../command/pdf-font-subset.ts';

interface FkGlyph { id: number; advanceWidth: number; path: { commands: PathCommand[] } }
interface FkFont {
  numGlyphs: number; unitsPerEm: number; ascent: number; descent: number; postscriptName?: string;
  characterSet: number[];
  getGlyph(id: number): FkGlyph;
  glyphForCodePoint(cp: number): FkGlyph;
}

export async function rebuildFontForBrowser(bytes: ArrayBuffer, name: string): Promise<ArrayBuffer> {
  const mod = await import('@pdf-lib/fontkit');
  const fontkit = (mod as unknown as { default?: { create(b: Uint8Array): unknown } }).default ?? (mod as unknown as { create(b: Uint8Array): unknown });
  let fk = fontkit.create(new Uint8Array(bytes)) as FkFont & { fonts?: FkFont[] };
  if (Array.isArray(fk.fonts) && fk.fonts.length) fk = fk.fonts[0];
  const glyphs = [];
  for (let id = 0; id < fk.numGlyphs; id++) {
    let commands: PathCommand[] = [];
    let advance = 0;
    try {
      const g = fk.getGlyph(id);
      advance = g.advanceWidth ?? 0;
      commands = id === 0 ? [] : (g.path?.commands ?? []);
    } catch { /* 읽을 수 없는 글리프는 빈 글리프로 */ }
    glyphs.push({ commands, advance });
  }
  const cmap: Array<[number, number]> = [];
  for (const cp of fk.characterSet ?? []) {
    if (cp > 0xfffe) continue;
    try {
      const id = fk.glyphForCodePoint(cp)?.id ?? 0;
      if (id > 0 && id < fk.numGlyphs) cmap.push([cp, id]);
    } catch { /* 무시 */ }
  }
  const out = buildTrueTypeSubset({
    name: fk.postscriptName || name,
    unitsPerEm: fk.unitsPerEm || 1000,
    ascent: fk.ascent,
    descent: fk.descent,
    glyphs,
    cmap,
  });
  return out.bytes.buffer.slice(out.bytes.byteOffset, out.bytes.byteOffset + out.bytes.byteLength) as ArrayBuffer;
}

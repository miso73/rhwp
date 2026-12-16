// [iPad fix38] PDF 글자 층용 빈 글리프 TrueType 글꼴과 항등 ToUnicode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGlyphlessTtf, identityToUnicodeCMap, glyphCode, cidToGidMapAllToGlyph1 } from '../src/command/pdf-text-font.ts';

function u32(b: Uint8Array, at: number): number {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}

test('글꼴: TrueType 머리말·표 목록·전체 검사합이 맞다', () => {
  const ttf = buildGlyphlessTtf();
  assert.equal(u32(ttf, 0), 0x00010000);
  const numTables = (ttf[4] << 8) | ttf[5];
  const tags: string[] = [];
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    tags.push(String.fromCharCode(...ttf.slice(at, at + 4)));
    const off = u32(ttf, at + 8);
    const len = u32(ttf, at + 12);
    assert.ok(off + len <= ttf.length, `${tags[i]} 표가 파일 안에 있어야 한다`);
  }
  for (const t of ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']) {
    assert.ok(tags.includes(t), `${t} 표가 있어야 한다`);
  }
  assert.deepEqual([...tags].sort(), tags, '표 목록은 이름 순');
  const padded = new Uint8Array(Math.ceil(ttf.length / 4) * 4);
  padded.set(ttf);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + u32(padded, i)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
});

test('ToUnicode: 2바이트 항등 구간, 대리 쌍 영역 제외', () => {
  const cmap = identityToUnicodeCMap();
  assert.ok(cmap.includes('<0000> <FFFF>'));
  assert.ok(cmap.includes('<AC00> <ACFF> <AC00>'), '한글 음절 구간');
  assert.ok(!cmap.includes('<D800>'));
  const ranges = cmap.match(/<[0-9A-F]{4}> <[0-9A-F]{4}> <[0-9A-F]{4}>/g) ?? [];
  assert.equal(ranges.length, 256 - 8);
});

test('글자 코드와 CIDToGIDMap', () => {
  assert.equal(glyphCode('하'), 'D558');
  assert.equal(glyphCode(' '), '0020');
  assert.equal(glyphCode('😀'), null);
  const map = cidToGidMapAllToGlyph1();
  assert.equal(map.length, 131072);
  assert.equal(map[0], 0); assert.equal(map[1], 1); assert.equal(map[0xd558 * 2 + 1], 1);
});

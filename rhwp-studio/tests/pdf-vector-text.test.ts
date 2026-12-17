// [iPad fix39] 벡터 글자 PDF: 캔버스 상태 해석과 TrueType 부분 글꼴.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCanvasFont, parseCssColor } from '../src/command/pdf-canvas-parse.ts';
import { buildTrueTypeSubset } from '../src/command/pdf-font-subset.ts';
import { segmentByFont } from '../src/command/pdf-export-vector-segment.ts';

test('캔버스 font 문자열을 나눈다', () => {
  assert.deepEqual(parseCanvasFont('bold 13.3333px "함초롬바탕", serif'),
    { style: 'normal', weight: 700, sizePx: 13.3333, families: ['함초롬바탕', 'serif'] });
  assert.deepEqual(parseCanvasFont('italic 600 20px "Noto Sans KR"'),
    { style: 'italic', weight: 600, sizePx: 20, families: ['Noto Sans KR'] });
  assert.equal(parseCanvasFont('16px')?.families.length ?? 0, 0);
});

test('색 문자열을 해석한다', () => {
  assert.deepEqual(parseCssColor('#ff0000'), { r: 1, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseCssColor('rgba(0, 0, 255, 0.5)'), { r: 0, g: 0, b: 1, a: 0.5 });
  assert.equal(parseCssColor({}), null);
});

function u32(b: Uint8Array, at: number): number {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}

test('부분 글꼴: 2차·3차 곡선 윤곽을 TrueType 으로 쓰고 검사합이 맞다', () => {
  const square = [
    { command: 'moveTo', args: [100, 0] }, { command: 'lineTo', args: [900, 0] },
    { command: 'lineTo', args: [900, 800] }, { command: 'lineTo', args: [100, 800] }, { command: 'closePath', args: [] },
  ];
  const curve = [
    { command: 'moveTo', args: [0, 0] },
    { command: 'bezierCurveTo', args: [0, 500, 1000, 500, 1000, 0] },
    { command: 'quadraticCurveTo', args: [500, -300, 0, 0] },
    { command: 'closePath', args: [] },
  ];
  const { bytes, bbox } = buildTrueTypeSubset({
    name: 'Test', unitsPerEm: 1000, ascent: 880, descent: -120,
    glyphs: [{ commands: [], advance: 500 }, { commands: square, advance: 1000 }, { commands: curve, advance: 1000 }, { commands: [], advance: 250 }],
  });
  assert.equal(u32(bytes, 0), 0x00010000);
  assert.ok(bbox[0] <= 0 && bbox[2] >= 1000 && bbox[3] >= 375);
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
  padded.set(bytes);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + u32(padded, i)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
});

// [iPad fix41] 글자마다 글꼴 고르기: 제목용 글꼴에 없는 글자만 다음 글꼴로 넘긴다.

test('글꼴에 없는 글자만 다음 글꼴로 넘긴다', () => {
  const title = new Set([...'가나다라 '].map((c) => c.codePointAt(0)!));
  const all = { name: 'noto' };
  const t = { name: 'title' };
  const has = (font: { name: string }, cp: number) => font === all || title.has(cp);
  const segs = segmentByFont('가나 ①다라·', [t, all], has, null);
  assert.deepEqual(segs?.map((s) => [s.font.name, s.text]), [['title', '가나 '], ['noto', '①'], ['title', '다라'], ['noto', '·']]);
  // 앞쪽 빈칸은 첫 글자의 글꼴을 따른다
  assert.deepEqual(segmentByFont('  가', [t], has, null)?.map((s) => s.text), ['  가']);
  // 아무 글꼴에도 없으면 null, 대체 글꼴이 있으면 그것으로
  assert.equal(segmentByFont('가①', [t], has, null), null);
  assert.deepEqual(segmentByFont('가①', [t], has, all)?.map((s) => s.font.name), ['title', 'noto']);
});

// [iPad fix44] 브라우저용 TrueType: cmap 이 문자 → 글리프를 그대로 잇는다.
test('cmap 을 넣은 TrueType 은 문자마다 글리프를 고른다', () => {
  const sq = (x: number) => [
    { command: 'moveTo', args: [x, 0] }, { command: 'lineTo', args: [x + 100, 0] },
    { command: 'lineTo', args: [x + 100, 100] }, { command: 'closePath', args: [] },
  ];
  const out = buildTrueTypeSubset({
    name: 'T', unitsPerEm: 1000, ascent: 800, descent: -200,
    glyphs: [{ commands: [], advance: 500 }, { commands: sq(0), advance: 600 }, { commands: sq(50), advance: 700 }, { commands: sq(10), advance: 800 }],
    cmap: [[0xac00, 1], [0xac01, 2], [0x41, 3]],
  });
  const v = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength);
  const n = v.getUint16(4);
  let cmapAt = -1;
  for (let i = 0; i < n; i++) if (v.getUint32(12 + i * 16) === 0x636d6170) cmapAt = v.getUint32(12 + i * 16 + 8);
  const sub = cmapAt + v.getUint32(cmapAt + 8);
  const segX2 = v.getUint16(sub + 6);
  const look = (cp: number) => {
    for (let i = 0; i < segX2 / 2; i++) {
      const end = v.getUint16(sub + 14 + i * 2);
      const start = v.getUint16(sub + 16 + segX2 + i * 2);
      if (cp <= end) return cp >= start ? (cp + v.getUint16(sub + 16 + segX2 * 2 + i * 2)) & 0xffff : 0;
    }
    return 0;
  };
  assert.deepEqual([look(0xac00), look(0xac01), look(0x41), look(0x42)], [1, 2, 3, 0]);
});

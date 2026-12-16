// [iPad fix39] 벡터 글자 PDF: 캔버스 상태 해석과 TrueType 부분 글꼴.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCanvasFont, parseCssColor } from '../src/command/pdf-canvas-parse.ts';
import { buildTrueTypeSubset } from '../src/command/pdf-font-subset.ts';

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

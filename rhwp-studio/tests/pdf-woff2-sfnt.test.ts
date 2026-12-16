// [iPad fix40] WOFF2 → TrueType 변환: fontkit 의 WOFF2 직접 해석과 윤곽·폭이 같아야 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { woff2ToSfnt } from '../src/command/woff2-to-sfnt.ts';

for (const name of ['NotoSansKR-Regular', 'NanumMyeongjo-Regular']) {
  test(`${name}.woff2 를 되살린 글꼴의 윤곽이 같다`, () => {
    const bytes = readFileSync(new URL(`../public/fonts/${name}.woff2`, import.meta.url));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const direct: any = fontkit.create(bytes);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ttf = woff2ToSfnt(fontkit.create(bytes) as any);
    assert.equal(String.fromCharCode(...ttf.subarray(0, 4)) === 'wOF2', false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const conv: any = fontkit.create(ttf);
    assert.equal(conv.numGlyphs, direct.numGlyphs);
    for (const cp of [0x41, 0x67, 0xAC00, 0xD55C, 0xAE00, 0x3131, 0x2460, 0x300C]) {
      const a = direct.glyphForCodePoint(cp);
      const b = conv.glyphForCodePoint(cp);
      assert.equal(b.id, a.id, `U+${cp.toString(16)} 글리프 번호`);
      assert.equal(b.advanceWidth, a.advanceWidth, `U+${cp.toString(16)} 폭`);
      assert.equal(b.path.toSVG(), a.path.toSVG(), `U+${cp.toString(16)} 윤곽`);
    }
  });
}

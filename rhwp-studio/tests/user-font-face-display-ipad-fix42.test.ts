// 관계형: CSS 후보 순서(내 글꼴 face 가 시스템 대체보다 앞)를 검사하며 실물 페이지 좌표를 고정하지 않는다.
// 주석 갱신: 2026-12-17 19:40 KST. 신규 파일.
// 실측: rhwp-studio 빌드 + headless Chrome 에서 내 글꼴 '양재소슬체S'(대용 글꼴)로 문서를 열어,
// 수정 전 체인 `__rhwp_ttf__양재소슬체S, "Malgun Gothic", …`(원래 이름 빠짐, 화면은 대체 글꼴) →
// 수정 후 `__rhwp_ttf__양재소슬체S, 양재소슬체S, "Malgun Gothic", …`(화면·PDF 모두 내 글꼴)을 확인했다.
/**
 * [iPad fix42] 「내 글꼴」(감지 초기화로 지우지 않는 face)도 실제 바이트를 가진 face 로 본다.
 * 0.9.2 부터 화면 글꼴 고르기는 초기화 대상 face 만 찾아, 내 글꼴이 목록에는 보이는데 문서에는
 * 대체 글꼴로 그려졌다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerLoadedLocalFontFace,
  unregisterLoadedLocalFontFace,
  clearLoadedLocalFontFaces,
  hasLoadedLocalFontFamily,
} from '../src/core/font-loader.ts';
import { parseCssFontFamilyList, formatCssFontFamilyList, substituteCssFontFamily } from '../src/core/font-substitution.ts';

test('내 글꼴 face 는 예약 별칭 뒤에서 시스템 대체보다 먼저 남는다', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const faces = new Set<FontFace>();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { fonts: faces } });
  try {
    const family = '양재소슬체S';
    const descriptor = '16px ' + formatCssFontFamilyList([`__rhwp_ttf__${family}`, family, 'Malgun Gothic', 'sans-serif']);
    // 등록 전: 원래 이름은 빠진다(실제 프로그램이 없으므로).
    assert.ok(!parseCssFontFamilyList(substituteCssFontFamily(descriptor).slice(5)).includes(family));

    const face = { family, status: 'loaded' } as FontFace;
    registerLoadedLocalFontFace(face, false);
    assert.equal(hasLoadedLocalFontFamily(family), true);
    const names = parseCssFontFamilyList(substituteCssFontFamily(descriptor).slice(5));
    assert.deepEqual(names.slice(0, 2), [`__rhwp_ttf__${family}`, family]);

    // 감지 초기화로는 지워지지 않고, 내 글꼴 삭제로만 거둔다.
    clearLoadedLocalFontFaces();
    assert.equal(hasLoadedLocalFontFamily(family), true);
    unregisterLoadedLocalFontFace(face);
    assert.equal(hasLoadedLocalFontFamily(family), false);
    assert.ok(!parseCssFontFamilyList(substituteCssFontFamily(descriptor).slice(5)).includes(family));
  } finally {
    clearLoadedLocalFontFaces();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

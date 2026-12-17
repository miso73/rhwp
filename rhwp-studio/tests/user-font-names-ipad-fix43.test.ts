// 고정형: 합성 name 테이블에서 읽은 글꼴 이름 문자열을 검사한다(페이지·좌표와 무관).
// 주석 갱신: 2026-12-17 21:00 KST. 신규 파일.
/**
 * [iPad fix43] 옛 한글 TrueType 은 한글 이름을 완성형(EUC-KR)으로 적는다(Windows 3,5 · Mac 1,3).
 * 예전에는 이 이름을 못 읽어 영문 이름으로만 등록해, 문서의 '양재소슬체S'와 이어지지 않았다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFontNames, fontAliasNames } from '../src/view/user-fonts.ts';

/** name 테이블 하나뿐인 sfnt. records: [platform, encoding, lang, nameId, bytes] */
function sfntWithNames(records: [number, number, number, number, number[]][]): ArrayBuffer {
  const strings: number[] = [];
  const recs = records.map(([p, e, l, n, bytes]) => { const off = strings.length; strings.push(...bytes); return [p, e, l, n, bytes.length, off]; });
  const nameLen = 6 + recs.length * 12 + strings.length;
  const buf = new ArrayBuffer(12 + 16 + nameLen);
  const v = new DataView(buf);
  v.setUint32(0, 0x00010000); v.setUint16(4, 1);
  v.setUint32(12, 0x6e616d65); v.setUint32(20, 28); v.setUint32(24, nameLen);
  const base = 28;
  v.setUint16(base, 0); v.setUint16(base + 2, recs.length); v.setUint16(base + 4, 6 + recs.length * 12);
  recs.forEach((r, i) => r.forEach((x, k) => v.setUint16(base + 6 + i * 12 + k * 2, x)));
  new Uint8Array(buf, base + 6 + recs.length * 12).set(strings);
  return buf;
}

const EUC = [0xbe, 0xe7, 0xc0, 0xe7, 0xbc, 0xd2, 0xbd, 0xbd, 0xc3, 0xbc, 0x53]; // 양재소슬체S
const ascii16 = (s: string) => [...s].flatMap((c) => [0, c.charCodeAt(0)]);
const packed16 = [0xbe, 0xe7, 0xc0, 0xe7, 0xbc, 0xd2, 0xbd, 0xbd, 0xc3, 0xbc, 0x00, 0x53];

test('완성형(3,5) 한글 이름을 읽는다 — 바이트 그대로', () => {
  const names = readFontNames(sfntWithNames([[3, 1, 0x409, 1, ascii16('YJSOSULS')], [3, 5, 0x412, 1, EUC]]));
  assert.deepEqual(names, ['양재소슬체S', 'YJSOSULS']);
});

test('완성형(3,5) 한글 이름을 읽는다 — 16비트 단위', () => {
  assert.deepEqual(readFontNames(sfntWithNames([[3, 5, 0x412, 1, packed16]])), ['양재소슬체S']);
});

test('Mac 한국어(1,3) 이름도 읽는다', () => {
  assert.deepEqual(readFontNames(sfntWithNames([[1, 3, 23, 4, EUC]])), ['양재소슬체S']);
});

test('등록 이름에 빈칸 없앤 이름과 파일 이름을 보탠다', () => {
  assert.deepEqual(fontAliasNames(['양재 소슬체S', 'YJ SOSUL S'], '양재소슬체S.TTF'),
    ['양재 소슬체S', 'YJ SOSUL S', '양재소슬체S', 'YJSOSULS']);
});

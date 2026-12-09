import test from 'node:test';
import assert from 'node:assert/strict';

import {
  filePickerAccept,
  normalizePickedDocument,
  sniffDocumentKind,
} from '../src/command/ios-file-pick.ts';

const bytes = (...xs: number[]) => new Uint8Array(xs);
const text = (s: string) => new TextEncoder().encode(s);

test('iOS 가 아니면 accept 를 그대로 둔다', () => {
  assert.equal(filePickerAccept('.hwp,.hwpx', false), '.hwp,.hwpx');
});

test('iOS 에서는 구글 드라이브 등의 MIME 과 모든 데이터 파일을 더한다', () => {
  const accept = filePickerAccept('.hwp,.hwpx', true).split(',');
  assert.ok(accept.includes('.hwp') && accept.includes('.hwpx'));
  assert.ok(accept.includes('application/x-hwp'));
  assert.ok(accept.includes('application/hwp+zip'));
  assert.ok(accept.includes('application/octet-stream'));
  // 이미지·동영상 형식이 섞이면 iOS 가 사진 보관함 메뉴를 먼저 띄운다.
  assert.ok(!accept.some((a) => a.startsWith('image/') || a.startsWith('video/')));
});

test('머리 바이트로 문서 종류를 가린다', () => {
  assert.equal(sniffDocumentKind(bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0)), 'hwp');
  assert.equal(sniffDocumentKind(bytes(0x50, 0x4b, 0x03, 0x04, 0x14)), 'hwpx');
  assert.equal(sniffDocumentKind(text('%PDF-1.7')), 'pdf');
  assert.equal(sniffDocumentKind(text('﻿<?xml version="1.0"?><HWPML Version="2.8">')), 'hml');
  assert.equal(sniffDocumentKind(text('<?xml version="1.0"?><svg/>')), null);
  assert.equal(sniffDocumentKind(text('그냥 글')), null);
});

test('확장자가 있으면 이름을 바꾸지 않는다', async () => {
  const file = new File([bytes(0x50, 0x4b, 0x03, 0x04)], '설교 원고.hwpx');
  assert.equal(await normalizePickedDocument(file), file);
});

test('확장자 없이 넘어온 문서에 판별한 확장자를 붙인다', async () => {
  const hwp = new File([bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)], '주일 설교');
  const fixed = await normalizePickedDocument(hwp);
  assert.equal(fixed.name, '주일 설교.hwp');
  assert.equal(fixed.size, hwp.size);

  const hwpx = new File([bytes(0x50, 0x4b, 0x03, 0x04)], '새벽기도');
  assert.equal((await normalizePickedDocument(hwpx)).name, '새벽기도.hwpx');
});

test('판별하지 못한 파일은 그대로 두어 기존 「지원하지 않는 파일」 안내가 뜨게 한다', async () => {
  const other = new File([text('hello')], '메모.txt');
  assert.equal((await normalizePickedDocument(other)).name, '메모.txt');
});

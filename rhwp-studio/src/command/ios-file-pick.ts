/**
 * [iPad fix32] iPad·iPhone 파일 열기 — iCloud 뿐 아니라 구글 드라이브 등 다른 저장소에서도 고르게.
 *
 * iOS 는 `<input accept>` 의 확장자·MIME 을 iOS 파일 형식(UTI)으로 바꿔 고를 수 있는 파일을 거른다.
 * `.hwp`/`.hwpx` 는 iOS 에 등록된 형식이 없어 확장자로 만든 임시 형식이 되는데, iCloud(파일 앱)는
 * 파일도 확장자로 형식을 매겨 맞아떨어지지만 구글 드라이브 같은 다른 저장소는 자기 MIME
 * (application/x-hwp, application/zip 등)으로 형식을 알려 주어 어긋나고, 파일이 흐리게 나와 고를 수
 * 없다. 그래서 iOS 에서는 모든 데이터 파일(application/octet-stream → public.data)을 고르게 열고,
 * 고른 뒤에 파일 머리 바이트로 한/글 문서인지 가린다. 확장자가 빠진 채 넘어온 이름에는 판별한
 * 확장자를 붙인다(저장할 때 형식을 맞추려고).
 */

import { isAndroidApp } from '../core/app-platform.ts';

/**
 * [갤럭시탭 fix49] 안드로이드도 파일을 MIME 으로 거르는데 hwp·hwpx 는 등록된 형식이 없는 일이 많아
 * (구글 드라이브·내 파일이 octet-stream 이나 zip 으로 알려 줌) 흐리게 나온다. 같은 방법으로 넓힌다.
 */
export function needsBroadPicker(): boolean {
  return isIOSDevice() || isAndroidApp();
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** 한/글 문서를 다른 저장소가 알릴 수 있는 MIME. iOS 아닌 곳에서도 해롭지 않다. */
const HANCOM_MIME_TYPES = [
  'application/x-hwp',
  'application/haansofthwp',
  'application/vnd.hancom.hwp',
  'application/hwp+zip',
  'application/haansofthwpx',
  'application/vnd.hancom.hwpx',
];

/**
 * 파일 선택 창 `accept` 값. iOS 에서는 구글 드라이브 등에서도 고를 수 있게 넓힌다
 * (`application/octet-stream` 이 iOS 의 public.data 가 되어 모든 파일이 고를 수 있게 된다;
 * 이미지·동영상 형식이 없으므로 사진 보관함 메뉴 없이 바로 파일 창이 뜬다).
 */
export function filePickerAccept(baseAccept: string, broad = needsBroadPicker()): string {
  if (!broad) return baseAccept;
  return [baseAccept, ...HANCOM_MIME_TYPES, 'application/zip', 'application/octet-stream'].join(',');
}

export type SniffedDocumentKind = 'hwp' | 'hwpx' | 'hml' | 'pdf';

/** 파일 머리 바이트로 문서 종류를 가린다. 모르면 null. */
export function sniffDocumentKind(head: Uint8Array): SniffedDocumentKind | null {
  const startsWith = (sig: number[]) => sig.every((b, i) => head[i] === b);
  // HWP 5: OLE 복합 문서(CFB)
  if (startsWith([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'hwp';
  // HWPX: ZIP — 첫 항목이 mimetype(application/hwp+zip)
  if (startsWith([0x50, 0x4b, 0x03, 0x04])) return 'hwpx';
  // PDF
  if (startsWith([0x25, 0x50, 0x44, 0x46])) return 'pdf';
  // HML: XML 문서(앞 공백·BOM 허용)
  const text = new TextDecoder('utf-8', { fatal: false }).decode(head.subarray(0, 512));
  if (/^﻿?\s*<(\?xml|HWPML)/i.test(text) && /HWPML/i.test(text)) return 'hml';
  return null;
}

const KNOWN_DOCUMENT_EXT = /\.(hwp|hwpx|hml|hwt|hwtx|pdf)$/i;

/**
 * 고른 파일의 이름을 문서로 열 수 있게 맞춘다. 이름에 알려진 확장자가 있으면 그대로,
 * 없으면 머리 바이트로 판별한 확장자를 붙인다. 판별하지 못하면 원래 이름 그대로 돌려준다.
 */
export async function normalizePickedDocument(file: File): Promise<File> {
  const name = file.name.trim();
  if (KNOWN_DOCUMENT_EXT.test(name)) return file;
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const kind = sniffDocumentKind(head);
  if (!kind) return file;
  const base = name.length > 0 ? name : '문서';
  return new File([file], `${base}.${kind}`, { type: file.type, lastModified: file.lastModified });
}

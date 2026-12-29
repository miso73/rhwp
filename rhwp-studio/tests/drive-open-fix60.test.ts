// [수정판 fix60] 구글 드라이브의 한글 문서 열기 — 검색식, 거르기, 쓰기 범위.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { driveErrorMessage, DriveError, driveQuery, isHangulFile, sameDriveContent } from '../src/drive/drive-api.ts';

test('한글 문서만, 휴지통은 빼고 찾는다. 따옴표가 든 이름도 안전하다', () => {
  const q = driveQuery("  성탄 John's\\ ");
  assert.match(q, /^trashed = false and \(name contains 'hwp' or mimeType = /);
  assert.ok(q.endsWith(" and name contains '성탄' and name contains 'John\\'s\\\\'"));
  assert.ok(!driveQuery(' ').includes("contains ''"));
});
test('이름이나 형식이 한글 문서인 것만 보여 준다', () => {
  assert.ok(isHangulFile({ id: '1', name: '설교.hwpx' }) && isHangulFile({ id: '1', name: '설교.HWP ' }));
  assert.ok(isHangulFile({ id: '1', name: '확장자 없음', mimeType: 'application/x-hwp' }));
  assert.ok(!isHangulFile({ id: '1', name: 'hwp 사용법.pdf', mimeType: 'application/pdf' }));
});
test('허가 값을 저장하거나 비밀번호를 담지 않고, 쓰는 길은 연 파일의 내용 바꾸기 하나뿐이다', () => {
  const src = ['drive-api', 'drive-open-dialog', 'drive-save'].map((f) => readFileSync(new URL(`../src/drive/${f}.ts`, import.meta.url), 'utf8')).join('\n');
  assert.ok(!/localStorage|sessionStorage|indexedDB|GOCSPX/.test(src));
  assert.deepEqual([...src.matchAll(/method: '(\w+)'/g)].map((m) => m[1]).sort(), ['PATCH', 'PATCH', 'PUT']);
  assert.ok(!/DELETE|permissions|addParents|trashed: ?true/.test(src));
  assert.equal(src.match(/uploadDriveFile\(/g)!.length, 2); // 정의 하나, 부르는 곳 하나
});
test('다른 곳에서 고쳤는지는 내용으로 가린다', () => {
  assert.ok(sameDriveContent({ sha256Checksum: 'a', headRevisionId: '1' }, { sha256Checksum: 'a', headRevisionId: '2' }));
  assert.ok(!sameDriveContent({ sha256Checksum: 'a' }, { sha256Checksum: 'b' }));
  assert.ok(!sameDriveContent({ headRevisionId: '1' }, { headRevisionId: '2' }));
  assert.ok(!sameDriveContent({}, {}));
});
test('문제마다 쉬운 안내를 보여 준다', () => {
  assert.match(driveErrorMessage(new DriveError('api-off')), /Google Drive API/);
  assert.match(driveErrorMessage(new Error('x')), /주고받지 못했습니다/);
});

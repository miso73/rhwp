// [iPad fix47] iPad 는 입력칸 거울과의 차이로만 한글을 받는다. iPadOS 가 조합 이벤트를 보내도
// 일반 조합 경로(거울 글자를 조합 글자로 보고 거듭 넣던 경로)로 들어가지 않아야 한다.
// 실측(2026-12-21): 개발 빌드에 iPad UA 로 CDP 조합 이벤트를 보내 '주의 소식'을 치면 수정 전
// '주주의\n 주주의  소…'처럼 불어나고 긴 문장에서는 멈췄다. 수정 후 원문과 같고 ⌘Z 로 모두 되돌려진다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src/engine/input-handler-text.ts'), 'utf8');

function body(name: string): string {
  const at = src.indexOf(`export function ${name}(`);
  assert.ok(at >= 0, `${name} 가 있어야 한다`);
  return src.slice(at, src.indexOf('\n}\n', at));
}

test('iPad 에서는 조합 시작·끝이 첫 문장에서 바로 돌아간다', () => {
  for (const name of ['onCompositionStart', 'onCompositionEnd']) {
    const code = body(name).split('\n').filter((l) => l.trim() && !l.trim().startsWith('//'));
    assert.match(code[1], /if \(this\._isIOS\) return;/, `${name} 첫 문장`);
  }
});

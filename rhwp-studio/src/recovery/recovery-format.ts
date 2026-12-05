import type { AutosaveDraft } from './autosave-store.ts';

function baseNameWithoutKnownExtension(fileName: string): string {
  const trimmed = fileName.trim() || '문서.hwp';
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) return trimmed;

  const ext = trimmed.slice(dot).toLowerCase();
  if (ext === '.hwp' || ext === '.hwpx' || ext === '.hml') {
    return trimmed.slice(0, dot);
  }
  return trimmed;
}

/**
 * 복구본 이름. 이미 복구본인 문서를 다시 복구해도 "복구본 복구본 …"처럼 길어지지 않게
 * 끝에 붙은 "복구본"/"복구본 N"을 모두 걷어 내고 번호만 올린다.
 *   문서.hwp → 문서 복구본.hwp → 문서 복구본 2.hwp → 문서 복구본 3.hwp
 */
export function recoveryFileName(fileName: string): string {
  let base = baseNameWithoutKnownExtension(fileName);
  let tokens = 0;
  let lastNumber = 0;
  const tail = /\s*복구본(?:\s*(\d+))?\s*$/;
  for (;;) {
    const m = base.match(tail);
    if (!m || m.index === undefined || m.index === 0) break;
    if (tokens === 0) lastNumber = m[1] ? Number(m[1]) : 1;
    tokens += 1;
    base = base.slice(0, m.index);
  }
  const count = Math.max(tokens, lastNumber);
  base = base.trimEnd() || '문서';
  // autosave draft는 exportHwp() 결과이므로 모든 출처의 복구본은 HWP로 생성한다.
  return count === 0 ? `${base} 복구본.hwp` : `${base} 복구본 ${count + 1}.hwp`;
}

export function formatDraftSavedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '저장 시각 알 수 없음';
  return new Date(timestamp).toLocaleString('ko-KR');
}

export function formatDraftSize(byteLength: number): string {
  if (!Number.isFinite(byteLength) || byteLength < 0) return '크기 알 수 없음';
  if (byteLength < 1024) return `${byteLength} B`;
  const kb = byteLength / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function describeDraft(draft: AutosaveDraft): string {
  const format = draft.sourceFormat.toUpperCase();
  const suffix = ['hwpx', 'hml'].includes(draft.sourceFormat.toLowerCase()) ? ' → HWP 복구본' : '';
  return `${draft.protection ? '암호화된 복구본 · ' : ''}${formatDraftSavedAt(draft.savedAt)} · ${formatDraftSize(draft.byteLength)} · ${format}${suffix}`;
}

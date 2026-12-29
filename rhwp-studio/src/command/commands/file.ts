import { RecoveryCipher } from '../../recovery/recovery-crypto';
import type { CommandDef, CommandServices } from '../types';
import {
  buildHtmlExportFile,
  HTML_EXPORT_DETAILS,
  type HtmlExportFormat,
} from '@/command/export-html';
import { PageSetupDialog } from '@/ui/page-setup-dialog';
import { DocumentInfoDialog } from '@/ui/document-info-dialog';
import { AboutDialog } from '@/ui/about-dialog';
import { showSaveAs } from '@/ui/save-as-dialog';
import { showConfirm } from '@/ui/confirm-dialog';
import { showHwpSavePasswordDialog } from '@/ui/hwp-password-dialog';
import { showUnsavedChangesDialog } from '@/ui/unsaved-changes-dialog';
import { showHmlSaveFormatDialog } from '@/ui/hml-save-format-dialog';
import { showPdfSaveFormatDialog } from '@/ui/pdf-save-format-dialog';
import {
  fileNameForFormat,
  markConvertedHmlSaveHandle,
  markConvertedPdfSaveHandle,
  requiresSaveFormatChoice,
  resolveSaveTarget,
  type SaveFormat,
} from '@/command/save-target';
import { SAVE_FORMAT_DETAILS } from '@/command/save-format';
import {
  exportDocumentWithReportForFormat,
  exportPasswordProtectedDocumentWithReportForFormat,
  type SaveExportArtifact,
} from '@/command/save-document-format';
import {
  buildContentLossNotice,
  persistDownloadWithContentLoss,
  persistWithContentLoss,
  type ContentLossReport,
} from '@/core/export-content-loss';
import {
  readHmlSaveContext,
  resolveHmlSaveCapability,
} from '@/core/hml-save-capability';
import {
  appendPrintPages,
  appendPrintStyle,
  createPrintPage,
  pdfPrintTitle,
  printProgressText,
  printReadyText,
  type PrintPage,
} from '@/command/print-pages';
import {
  createPrintPreviewSurface,
  createPrintSurface,
  PrintPreviewBlockedError,
  waitForPrintSurfaceReady,
  type PrintPreviewSurface,
  type PrintSurface,
} from '@/command/print-surface';
import {
  readFileFromHandle,
  saveDocumentToFileSystem,
  type FileSystemFileHandleLike,
  type SaveDocumentResult,
  type FileSystemWindowLike,
} from '@/command/file-system-access';
import { openDocumentViaPicker } from '../file-open-picker';
import { composePrintMemos, createPrintMemoOptions, type PrintMemoOptions } from '@/command/print-memo';
import { PdfPrintDialog } from '@/ui/pdf-print-dialog';
import { buildDocumentPdf } from '../pdf-export';
import { loadPrintLayout, savePrintLayout, PRINT_LAYOUTS, type PrintLayout } from '../pdf-page-layout';
import { isAndroidApp } from '@/core/app-platform';
import { userSettings } from '@/core/user-settings';
import { showToast } from '@/ui/toast';
import { currentDriveDocument, detachDriveDocument, saveDriveDocument, type DriveDocument } from '@/drive/drive-save';
import { addRecentDoc, clearRecentDocs, listRecentDocs, removeRecentDoc } from '@/recent/recent-store';
import { openRecentEntry } from '@/recent/recent-open';
import { isDesktopFormat } from '@/desktop/desktop-host';

import { t } from '../../i18n/index.ts';
/**
 * 파일 열기 대화상자(File System Access picker, 미지원 시 숨김 input 폴백)를 열어
 * 문서를 로드한다. `file:open` 커맨드와 "최근 문서" 메타-only 항목 재열기가 공유한다.
 */
async function openFileViaPicker(services: CommandServices): Promise<void> {
  if (services.desktopFiles) {
    await services.desktopFiles.request('open');
    return;
  }
  await openDocumentViaPicker({
    pdfImportEnabled: services.wasm.hasPdfImportCapability?.() === true,
    canReplace: () => confirmSaveBeforeReplacingDocument(services),
    windowLike: window as FileSystemWindowLike,
    findFileInput: () => document.getElementById('file-input') as HTMLInputElement | null,
    emitOpenDocument: (payload) => services.eventBus.emit('open-document-bytes', payload),
    warn: (message, error) => console.warn(message, error),
    alert: (message) => alert(message),
  });
}

/** 최근 문서 핸들의 읽기 권한을 확인/요청한다. 최종 'granted' 여부 반환. */
async function ensureReadPermission(handle: FileSystemFileHandleLike): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      if ((await handle.queryPermission({ mode: 'read' })) === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      return (await handle.requestPermission({ mode: 'read' })) === 'granted';
    }
    // 권한 API 미지원 브라우저 → getFile() 시도로 위임(여기선 통과).
    return true;
  } catch {
    return false;
  }
}

/** [Task #833] 사용자 명시 cancel 에러 검출.
 * - AbortError: showSaveFilePicker / showOpenFilePicker 다이얼로그 취소
 * - NotAllowedError: writeBlobToHandle 권한 거부 (Chrome "변경사항 저장" 프롬프트 취소)
 *
 * 두 케이스 모두 fallback download 우회 — 사용자가 명시적으로 취소했으므로
 * 의도하지 않은 Downloads 폴더 저장 + chrome-extension viewer 자동 연결 차단. */
function isUserCancelError(e: unknown): boolean {
  return e instanceof DOMException
      && (e.name === 'AbortError' || e.name === 'NotAllowedError');
}

function saveBaseNameFor(fileName: string, format: SaveFormat): string {
  return fileNameForFormat(fileName, format).replace(/\.(hwp|hwpx|hml)$/i, '');
}

export function flushDeferredPaginationBeforeExplicitOutput(
  services: CommandServices,
  reason: string,
): void {
  const inputHandler = services.getInputHandler();
  if (!inputHandler) return;
  inputHandler.flushDeferredPaginationIfNeeded(reason);
  if (inputHandler.hasDeferredPaginationPending()) {
    throw new Error(`출력 전 페이지네이션을 완료하지 못했습니다 (${reason})`);
  }
}

async function chooseSaveAsFormat(services: CommandServices): Promise<SaveFormat | null> {
  const sourceFormat = services.wasm.getSourceFormat();
  if (sourceFormat === 'pdf') return showPdfSaveFormatDialog();
  if (sourceFormat !== 'hml') return sourceFormat === 'hwpx' ? 'hwpx' : 'hwp';
  const context = getHmlSaveContext(services);
  return showHmlSaveFormatDialog(
    context.metadata,
    context.exporterAvailable,
  );
}

interface SavePayload {
  blob: Blob;
  contentLoss: ContentLossReport | null;
}

function createSavePayload(
  services: CommandServices,
  format: SaveFormat,
  password?: string,
): SavePayload {
  const artifact: SaveExportArtifact = password === undefined
    ? exportDocumentWithReportForFormat(services.wasm, format)
    : exportPasswordProtectedDocumentWithReportForFormat(
      services.wasm,
      requirePasswordSaveFormat(format),
      password,
    );
  return {
    blob: new Blob([artifact.bytes as unknown as BlobPart], {
      type: SAVE_FORMAT_DETAILS[format].mimeType,
    }),
    contentLoss: artifact.contentLoss,
  };
}

function showExportContentLoss(report: ContentLossReport): void {
  const message = buildContentLossNotice(report);
  if (!message) return;
  showToast({ message, durationMs: 0, confirmLabel: t('command.file.showExportContentLoss.message') });
}

function requirePasswordSaveFormat(format: SaveFormat): Exclude<SaveFormat, 'hml'> {
  if (format === 'hml') {
    throw new Error('암호 설정 저장은 HWP 또는 HWPX 형식에서만 지원합니다.');
  }
  return format;
}

function isHmlSaveEnabled(services: CommandServices): boolean {
  const context = getHmlSaveContext(services);
  return resolveHmlSaveCapability(
    context.metadata,
    context.exporterAvailable,
  ).hmlEnabled;
}

function getHmlSaveContext(services: CommandServices) {
  return readHmlSaveContext(
    () => services.wasm.getHmlOpenMetadata(),
    () => services.wasm.hasHmlExportCapability(),
  );
}

async function tryFileSystemSave(
  services: CommandServices,
  format: SaveFormat,
  blob: Blob,
  suggestedName: string,
  forceSaveAs: boolean,
  currentHandle: FileSystemFileHandleLike | null,
): Promise<SaveDocumentResult | 'cancelled'> {
  try {
    return await saveDocumentToFileSystem({
      blob,
      suggestedName,
      currentHandle,
      windowLike: window as FileSystemWindowLike,
      forceSaveAs,
      saveFormat: format,
    });
  } catch (error) {
    if (isUserCancelError(error)) return 'cancelled';
    console.warn('[file:save] File System Access API 실패, 폴백:', error);
    return { method: 'fallback', handle: null, fileName: suggestedName };
  }
}

function publishSaveProtection(services: CommandServices, protectedFile: boolean,
  cipher: RecoveryCipher | null, generation: number): void {
  if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
  if (protectedFile !== Boolean(cipher)) throw new Error('RECOVERY_PROTECTION_NOT_READY');
  services.wasm.setRecoveryCipher?.(cipher);
}

function completeHandleSave(
  services: CommandServices,
  sourceFormat: string,
  saveFormat: SaveFormat,
  result: SaveDocumentResult,
  reason: 'save' | 'save-as',
  passwordProtected = false,
  cipher: RecoveryCipher | null = null,
  generation = services.wasm.documentGeneration,
): void {
  publishSaveProtection(services, passwordProtected, cipher, generation);
  if (sourceFormat === 'hml') markConvertedHmlSaveHandle(result.handle);
  if (sourceFormat === 'pdf') markConvertedPdfSaveHandle(result.handle);
  services.wasm.currentFileHandle = result.handle;
  services.wasm.fileName = result.fileName;
  void addRecentDoc({
    fileName: result.fileName,
    sourceFormat: saveFormat,
    handle: result.handle,
  }).catch(() => undefined);
  services.refreshDocumentStatus();
  services.wasm.requiresPasswordForSave = passwordProtected;
  // [fix60] 다른 이름으로 저장하면 그 파일이 지금 문서가 된다. 드라이브의 원래 파일에는 더 쓰지 않는다.
  if (reason === 'save-as') detachDriveDocument();
  services.documentState.markClean(reason);
}

function exportHtmlBasedFile(services: CommandServices, format: HtmlExportFormat): void {
  const label = HTML_EXPORT_DETAILS[format].label;
  try {
    const file = buildHtmlExportFile(services.wasm, format, services.wasm.fileName);
    downloadBlob(new Blob([file.content], { type: file.mimeType }), file.fileName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    alert(t('command.file.exportHtmlBasedFile.message', { p1: label, p2: message }));
  }
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  try {
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function promptFallbackName(
  suggestedName: string,
  format: SaveFormat,
): Promise<string | null> {
  const result = await showSaveAs(saveBaseNameFor(suggestedName, format), format, {
    allowPassword: false,
  });
  return result?.fileName ?? null;
}

interface SaveAsOptions {
  fileName: string;
  password: string | null;
}

async function promptSaveAsOptions(
  services: CommandServices,
  format: SaveFormat,
): Promise<SaveAsOptions | null> {
  const protectedDoc = services.wasm.requiresPasswordForSave;
  const passwordFormat = format !== 'hml';
  const selection = await showSaveAs(
    saveBaseNameFor(services.wasm.fileName, format),
    format,
    {
      allowPassword: passwordFormat,
      inheritPassword: protectedDoc && passwordFormat,
    },
  );
  if (selection === null) return null;

  if (protectedDoc && format === 'hml') {
    const confirmed = await showConfirm(
      '보호 해제',
      'HML 형식은 문서 암호를 지원하지 않습니다. 암호 없이 저장하면 보호가 해제됩니다. 계속할까요?',
    );
    if (!confirmed) return null;
    return { fileName: selection.fileName, password: null };
  }

  if (!selection.configurePassword) {
    return { fileName: selection.fileName, password: null };
  }

  const password = await showHwpSavePasswordDialog(selection.fileName);
  if (password === null) return null;
  return { fileName: selection.fileName, password };
}

async function saveAsFormat(services: CommandServices, format: SaveFormat): Promise<void> {
  let password: string | null = null;
  let recoveryCipher: RecoveryCipher | null = null;
  const generation = services.wasm.documentGeneration;
  try {
    const sourceFormat = services.wasm.getSourceFormat();
    const options = await promptSaveAsOptions(services, format);
    if (options === null) return;
    password = options.password;
    if (services.desktopFiles && password === null && isDesktopFormat(format)
      && isDesktopFormat(sourceFormat) && !services.wasm.requiresPasswordForSave) {
      if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
      await services.desktopFiles.request('saveAs', format, options.fileName);
      return;
    }

    flushDeferredPaginationBeforeExplicitOutput(services, 'save-as');
    const saveName = options.fileName;
    recoveryCipher = password !== null ? await RecoveryCipher.create(password) : null;
    if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
    const payload = createSavePayload(services, format, password ?? undefined);
    const originalHandle = sourceFormat === 'hml' || sourceFormat === 'pdf'
      ? services.wasm.currentFileHandle : null;
    const result = await persistWithContentLoss(
      payload.contentLoss,
      () => tryFileSystemSave(
        services,
        format,
        payload.blob,
        saveName,
        true,
        originalHandle,
      ),
      (saveResult) => saveResult !== 'cancelled' && saveResult.method !== 'fallback',
      (saveResult) => completeHandleSave(
        services,
        sourceFormat,
        format,
        saveResult as SaveDocumentResult,
        'save-as',
        password !== null, recoveryCipher, generation,
      ),
      showExportContentLoss,
    );
    if (result === 'cancelled') return;
    if (result.method !== 'fallback') {
      return;
    }
    const downloadName = await promptFallbackName(saveName, format);
    if (!downloadName) return;
    persistDownloadWithContentLoss(
      payload.contentLoss,
      () => downloadBlob(payload.blob, downloadName),
      () => {
        publishSaveProtection(services, password !== null, recoveryCipher, generation);
        // download 시작이 실패하면 현재 backing copy의 보호 의도를 유지한다 (#5986).
        services.wasm.fileName = downloadName;
        void addRecentDoc({
          fileName: downloadName,
          sourceFormat: format,
          handle: null,
        }).catch(() => undefined);
        services.refreshDocumentStatus();
        services.wasm.requiresPasswordForSave = password !== null;
        detachDriveDocument();
        services.documentState.markClean('save-as');
      },
      showExportContentLoss,
    );
  } catch (error) {
    reportSaveError('file:save-as', error);
  } finally {
    if (services.wasm.recoveryCipher !== recoveryCipher) recoveryCipher?.dispose();
    password = '';
  }
}

function reportSaveError(scope: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[${scope}] 저장 실패:`, message);
  alert(t('command.file.reportSaveError.message', { p1: message }));
}

export type SaveCurrentDocumentResult = 'saved' | 'cancelled' | 'failed' | 'unsupported';

// ─────────────────────────────────────────────────────────────────────────────
// 저장 창 (iPad 수정판)
//
// 아이패드 홈 화면 앱(웹 앱)은 파일 앱의 폴더에 직접 쓸 권한이 없다. 대신 iPad 공유 창의
// "파일에 저장"으로 넘기면 사용자가 "나의 iPad"·"iCloud Drive"의 폴더를 고를 수 있고,
// iPadOS 는 마지막에 고른 폴더를 다음에 먼저 열어 준다. 그래서 저장 창에서 이름·형식을
// 정한 뒤 "파일 앱에 저장" 한 번으로 그 창을 연다.
// ─────────────────────────────────────────────────────────────────────────────

type PanelFormat = 'hwpx' | 'hwp' | 'pdf' | 'html' | 'doc';

const PANEL_FORMATS: { fmt: PanelFormat; label: string; ext: string; mime: string; desc: string }[] = [
  { fmt: 'hwpx', label: 'HWPX', ext: '.hwpx', mime: 'application/hwp+zip', desc: '한글 표준 문서 (기본·권장) — 한글 2014 이후와 모바일 한글에서 열립니다.' },
  { fmt: 'hwp', label: 'HWP', ext: '.hwp', mime: 'application/x-hwp', desc: '예전 한글 문서 — 오래된 한글 프로그램과 주고받을 때 씁니다.' },
  { fmt: 'pdf', label: 'PDF', ext: '.pdf', mime: 'application/pdf', desc: '보기·인쇄·전달용 — 화면과 같은 글꼴·모양 그대로 담깁니다(편집 불가).' },
  { fmt: 'html', label: 'HTML', ext: '.html', mime: 'text/html', desc: '웹 페이지로 내보내기.' },
  { fmt: 'doc', label: 'Word', ext: '.doc', mime: 'application/msword', desc: 'Word 에서 여는 .doc 문서로 내보내기.' },
];

function isIosApp(): boolean {
  return document.documentElement.classList.contains('rhwp-ios');
}

function useSavePanel(services: CommandServices): boolean {
  if (isIosApp()) return true;
  const hasPicker = typeof (window as FileSystemWindowLike).showSaveFilePicker === 'function';
  return !hasPicker || !services.wasm.currentFileHandle;
}

function sanitizeBaseName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.replace(/\.(hwpx?|hml|pdf|html?|docx?)$/i, '').trim() || '문서';
}

function currentBaseName(services: CommandServices): string {
  return sanitizeBaseName(services.wasm.fileName || '새 문서');
}

/** 공유 창(파일에 저장)으로 넘긴다. 공유를 쓸 수 없으면 null. */
async function shareFile(blob: Blob, fileName: string, mime: string): Promise<'shared' | 'cancelled' | null> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return null;
  const candidates = [new File([blob], fileName, { type: mime }), new File([blob], fileName, { type: 'application/octet-stream' })];
  const file = candidates.find((f) => { try { return nav.canShare!({ files: [f] }); } catch { return false; } });
  if (!file) return null;
  try {
    await nav.share({ files: [file] });
    return 'shared';
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return 'cancelled';
    throw err;
  }
}

function showSavePanel(services: CommandServices, mode: 'save' | 'save-as'): Promise<SaveCurrentDocumentResult> {
  return new Promise((resolve) => {
    const ios = isIosApp();
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    const canShare = typeof nav.share === 'function' && typeof nav.canShare === 'function';
    const hasPicker = typeof (window as FileSystemWindowLike).showSaveFilePicker === 'function';
    let format: PanelFormat = 'hwpx';
    let busy = false;
    let finished = false;
    let documentSaved = false;
    // 오래 걸리는 준비(암호 입력·PDF 생성) 뒤에는 iPad 가 공유 창을 막으므로 한 번 더 누르게 한다.
    let prepared: { key: string; blob: Blob; fileName: string; mime: string; commit?: () => void } | null = null;

    const overlay = document.createElement('div');
    overlay.className = 'rhwp-save-panel';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:20000;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;padding:16px;';
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '저장');
    box.style.cssText = 'background:var(--color-surface,#fff);color:var(--color-text,#222);border-radius:14px;box-shadow:0 10px 34px rgba(0,0,0,.3);padding:20px 22px;width:min(520px,100%);font:15px system-ui,-apple-system,sans-serif;max-height:calc(100% - 20px);overflow:auto;';
    const h = document.createElement('div');
    h.style.cssText = 'font-weight:700;font-size:18px;margin-bottom:14px;';
    h.textContent = mode === 'save-as' ? '다른 이름으로 저장' : '저장';

    const nameLabel = document.createElement('label');
    nameLabel.style.cssText = 'display:block;font-size:13px;opacity:.75;margin-bottom:4px;';
    nameLabel.textContent = '파일 이름';
    const nameRow = document.createElement('div');
    nameRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:14px;';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'rhwp-save-name';
    nameInput.value = currentBaseName(services);
    nameInput.setAttribute('autocomplete', 'off');
    nameInput.style.cssText = 'flex:1;min-width:0;font-size:16px;padding:9px 10px;border:1px solid var(--color-border,#c5c9d2);border-radius:8px;background:var(--color-surface,#fff);color:inherit;';
    const extSpan = document.createElement('span');
    extSpan.style.cssText = 'font-size:16px;opacity:.7;min-width:48px;';
    nameRow.append(nameInput, extSpan);

    const fmtLabel = document.createElement('div');
    fmtLabel.style.cssText = 'font-size:13px;opacity:.75;margin-bottom:6px;';
    fmtLabel.textContent = '저장 형식';
    const fmtRow = document.createElement('div');
    fmtRow.className = 'rhwp-save-formats';
    fmtRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;';
    const fmtDesc = document.createElement('div');
    fmtDesc.style.cssText = 'font-size:13px;line-height:1.5;min-height:2.9em;margin-bottom:12px;opacity:.85;';
    const fmtButtons = new Map<PanelFormat, HTMLButtonElement>();
    for (const f of PANEL_FORMATS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.format = f.fmt;
      b.textContent = f.fmt === 'hwpx' ? 'HWPX (기본)' : f.label;
      b.addEventListener('click', () => { if (!busy) selectFormat(f.fmt); });
      fmtButtons.set(f.fmt, b);
      fmtRow.appendChild(b);
    }

    const note = document.createElement('div');
    note.style.cssText = 'font-size:13px;line-height:1.55;background:var(--ui-border-light,#f1f3f6);border-radius:8px;padding:9px 11px;margin-bottom:12px;';
    note.textContent = ios
      ? '「파일 앱에 저장」을 누르면 iPad 공유 창이 열립니다. 「파일에 저장」을 누르고 「나의 iPad」나 「iCloud Drive」에서 폴더를 고르세요. 한 번 고른 폴더는 다음 저장 때 먼저 열립니다.'
      : '저장할 위치를 고르는 창이 열립니다.';

    const status = document.createElement('div');
    status.className = 'rhwp-save-status';
    status.style.cssText = 'font-size:14px;min-height:1.4em;margin-bottom:12px;color:#2b6cb0;';

    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;';
    const mkBtn = (label: string, primary = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = `padding:10px 16px;border-radius:9px;font-size:15px;cursor:pointer;border:1px solid ${primary ? '#2b6cb0' : 'var(--color-border,#c5c9d2)'};background:${primary ? '#2b6cb0' : 'var(--color-surface,#fff)'};color:${primary ? '#fff' : 'var(--color-text,#222)'};`;
      return b;
    };
    const cancelBtn = mkBtn('취소');
    const downloadBtn = mkBtn('내려받기');
    const primaryLabel = ios || (canShare && !hasPicker) ? '파일 앱에 저장' : '저장';
    const primaryBtn = mkBtn(primaryLabel, true);
    primaryBtn.className = 'rhwp-save-primary';
    downloadBtn.className = 'rhwp-save-download';
    btns.append(cancelBtn, downloadBtn, primaryBtn);

    box.append(h, nameLabel, nameRow, fmtLabel, fmtRow, fmtDesc, note, status, btns);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    function selectFormat(id: PanelFormat) {
      format = id;
      const def = PANEL_FORMATS.find((f) => f.fmt === id)!;
      extSpan.textContent = def.ext;
      fmtDesc.textContent = def.desc;
      for (const [fid, b] of fmtButtons) {
        const on = fid === id;
        b.setAttribute('aria-pressed', String(on));
        b.style.cssText = `padding:8px 12px;border-radius:8px;font-size:14px;cursor:pointer;border:1px solid ${on ? '#2b6cb0' : 'var(--color-border,#c5c9d2)'};background:${on ? '#e8f0fb' : 'var(--color-surface,#fff)'};color:${on ? '#1d4f8a' : 'inherit'};font-weight:${on ? 700 : 400};`;
      }
      prepared = null;
      status.textContent = '';
      primaryBtn.textContent = primaryLabel;
    }
    selectFormat('hwpx');
    nameInput.addEventListener('input', () => { prepared = null; status.textContent = ''; primaryBtn.textContent = primaryLabel; });

    const finish = (result: SaveCurrentDocumentResult) => {
      if (finished) return;
      finished = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      // 편집 화면으로 초점을 돌려 바로 이어서 쓰고 Ctrl+S 도 다시 되게 한다.
      try { services.getInputHandler()?.focus(); } catch { /* 무시 */ }
      resolve(result);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) finish(documentSaved ? 'saved' : 'cancelled'); }
      else if (e.key === 'Enter' && !e.isComposing && !busy) { e.preventDefault(); e.stopPropagation(); void act('primary'); }
    };
    document.addEventListener('keydown', onKey, true);
    cancelBtn.addEventListener('click', () => { if (!busy) finish(documentSaved ? 'saved' : 'cancelled'); });
    primaryBtn.addEventListener('click', () => { void act('primary'); });
    downloadBtn.addEventListener('click', () => { void act('download'); });

    const setBusy = (on: boolean) => {
      busy = on;
      for (const b of [primaryBtn, downloadBtn, cancelBtn, ...fmtButtons.values()]) b.disabled = on;
      nameInput.disabled = on;
      box.style.opacity = on ? '0.92' : '1';
    };

    /** 파일 내용을 만든다. 오래 걸리거나 입력을 기다리면 async=true. */
    async function prepare(): Promise<{ blob: Blob; fileName: string; mime: string; commit?: () => void; wasAsync: boolean } | null> {
      const def = PANEL_FORMATS.find((f) => f.fmt === format)!;
      const base = sanitizeBaseName(nameInput.value);
      const fileName = `${base}${def.ext}`;
      flushDeferredPaginationBeforeExplicitOutput(services, 'save-panel');
      if (format === 'hwpx' || format === 'hwp') {
        const generation = services.wasm.documentGeneration;
        let password: string | null = null;
        let wasAsync = false;
        if (services.wasm.requiresPasswordForSave) {
          wasAsync = true;
          password = await showHwpSavePasswordDialog(fileName);
          if (password === null) return null;
        }
        const cipher = password !== null ? await RecoveryCipher.create(password) : null;
        if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
        const payload = createSavePayload(services, format, password ?? undefined);
        const protectedFile = password !== null;
        password = '';
        const commit = () => {
          persistDownloadWithContentLoss(
            payload.contentLoss,
            () => undefined,
            () => {
              publishSaveProtection(services, protectedFile, cipher, generation);
              services.wasm.currentFileHandle = null;
              services.wasm.fileName = fileName;
              // 다시 열 수 있게 저장한 내용의 사본을 최근 문서에 함께 기록한다(아이패드).
              void payload.blob.arrayBuffer()
                .then((buf) => addRecentDoc({ fileName, sourceFormat: format as SaveFormat, handle: null, snapshot: new Uint8Array(buf) }))
                .catch(() => undefined);
              services.refreshDocumentStatus();
              services.wasm.requiresPasswordForSave = protectedFile;
              if (mode === 'save-as') detachDriveDocument();
              services.documentState.markClean(mode);
            },
            showExportContentLoss,
          );
          documentSaved = true;
        };
        return { blob: payload.blob, fileName, mime: def.mime, commit, wasAsync };
      }
      if (format === 'pdf') {
        const result = await buildDocumentPdf(services, (cur, total) => {
          status.textContent = `PDF를 만드는 중입니다… (${cur} / ${total}쪽)`;
        });
        return { blob: result.blob, fileName, mime: def.mime, wasAsync: true };
      }
      const file = buildHtmlExportFile(services.wasm, format, `${base}.hwpx`);
      return { blob: new Blob([file.content], { type: file.mimeType }), fileName, mime: file.mimeType, wasAsync: false };
    }

    async function deliver(item: { blob: Blob; fileName: string; mime: string; commit?: () => void }, how: 'primary' | 'download'): Promise<boolean> {
      if (how === 'download') {
        downloadBlob(item.blob, item.fileName);
        item.commit?.();
        showToast({ message: `${item.fileName} 을(를) 내려받았습니다.`, durationMs: 2500 });
        return true;
      }
      if (ios || (canShare && !hasPicker)) {
        let shared: 'shared' | 'cancelled' | null;
        try {
          shared = await shareFile(item.blob, item.fileName, item.mime);
        } catch (err) {
          if ((err as Error)?.name === 'NotAllowedError') {
            prepared = { key: keyNow(), ...item };
            status.textContent = '준비되었습니다. 「파일 앱에 저장」을 한 번 더 눌러 주세요.';
            return false;
          }
          throw err;
        }
        if (shared === 'cancelled') { status.textContent = '저장을 취소했습니다. 다시 고를 수 있습니다.'; prepared = { key: keyNow(), ...item }; return false; }
        if (shared === null) {
          // 공유 창을 쓸 수 없는 형식·환경 → 내려받기로 넘기고 방법을 알린다.
          downloadBlob(item.blob, item.fileName);
          item.commit?.();
          showToast({ message: '파일 미리보기 화면 오른쪽 위의 공유 단추 → 「파일에 저장」을 누르세요.', durationMs: 6000 });
          return true;
        }
        item.commit?.();
        showToast({ message: `${item.fileName} 을(를) 저장했습니다.`, durationMs: 2500 });
        return true;
      }
      if (hasPicker && (format === 'hwpx' || format === 'hwp')) {
        const r = await tryFileSystemSave(services, format, item.blob, item.fileName, true, null);
        if (r === 'cancelled') { status.textContent = '저장을 취소했습니다.'; return false; }
        if (r.method !== 'fallback') {
          item.commit?.();
          services.wasm.currentFileHandle = r.handle;
          services.wasm.fileName = r.fileName;
          services.refreshDocumentStatus();
          return true;
        }
      }
      downloadBlob(item.blob, item.fileName);
      item.commit?.();
      return true;
    }

    function keyNow(): string {
      return `${format}|${sanitizeBaseName(nameInput.value)}|${services.wasm.documentGeneration}`;
    }

    async function act(how: 'primary' | 'download'): Promise<void> {
      if (busy) return;
      try {
        if (prepared && prepared.key === keyNow()) {
          const item = prepared;
          prepared = null;
          setBusy(true);
          const ok = await deliver(item, how);
          setBusy(false);
          if (ok) finish(documentSaved ? 'saved' : 'cancelled');
          return;
        }
        setBusy(true);
        status.textContent = format === 'pdf' ? 'PDF를 만드는 중입니다…' : '';
        const item = await prepare();
        if (!item) { setBusy(false); status.textContent = ''; return; }
        if (item.wasAsync && how === 'primary' && (ios || (canShare && !hasPicker))) {
          // 시간이 걸린 뒤에는 iPad 가 공유 창을 막으므로 한 번 더 누르게 한다.
          prepared = { key: keyNow(), blob: item.blob, fileName: item.fileName, mime: item.mime, commit: item.commit };
          const mb = item.blob.size / (1024 * 1024);
          status.textContent = `준비되었습니다 (${mb >= 1 ? `${mb.toFixed(1)}MB` : `${Math.max(1, Math.round(item.blob.size / 1024))}KB`}). 「파일 앱에 저장」을 한 번 더 눌러 주세요.`;
          primaryBtn.textContent = '파일 앱에 저장 ✓';
          setBusy(false);
          primaryBtn.focus();
          return;
        }
        const ok = await deliver(item, how);
        setBusy(false);
        if (ok) finish(documentSaved ? 'saved' : 'cancelled');
      } catch (err) {
        setBusy(false);
        const m = err instanceof Error ? err.message : String(err);
        console.error('[file:save-panel]', err);
        status.style.color = '#c0392b';
        status.textContent = `저장하지 못했습니다: ${m}`;
        setTimeout(() => { status.style.color = '#2b6cb0'; }, 4000);
      }
    }

    setTimeout(() => {
      if (mode === 'save-as') { nameInput.focus(); nameInput.select(); }
      else primaryBtn.focus();
    }, 50);
  });
}



let driveSaving = false;

/** [fix60] 드라이브에서 연 문서를 원래 파일에 저장한다. */
async function saveToDrive(services: CommandServices, doc: DriveDocument): Promise<SaveCurrentDocumentResult> {
  if (driveSaving) {
    showToast({ message: '드라이브에 저장하는 중입니다. 잠시만 기다려 주세요.', durationMs: 2500 });
    return 'cancelled';
  }
  driveSaving = true;
  const generation = doc.generation;
  const message = document.getElementById('sb-message');
  const before = message?.textContent ?? '';
  let cipher: RecoveryCipher | null = null;
  let protectedFile = false;
  let contentLoss: ContentLossReport | null = null;
  // 올리는 동안 고친 글은 아직 저장되지 않은 것이다.
  let edited = false;
  const watch = ['document-mutated', 'document-changed'].map((name) => services.eventBus.on(name, () => { edited = true; }));
  try {
    const result = await saveDriveDocument(doc, async () => {
      flushDeferredPaginationBeforeExplicitOutput(services, 'save-drive');
      const target = resolveSaveTarget(services.wasm.getSourceFormat(), doc.name, null);
      let password: string | null = null;
      protectedFile = services.wasm.requiresPasswordForSave;
      if (protectedFile) {
        password = await showHwpSavePasswordDialog(doc.name);
        if (password === null) return null;
      }
      if (cipher !== services.wasm.recoveryCipher) cipher?.dispose();
      cipher = password !== null ? await RecoveryCipher.create(password) : null;
      if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
      const payload = createSavePayload(services, target.format, password ?? undefined);
      password = '';
      contentLoss = payload.contentLoss;
      edited = false;
      return payload.blob;
    }, (text) => { if (message) message.textContent = text || before; });
    if (message) message.textContent = before;
    if (services.wasm.documentGeneration !== generation) return 'failed';
    if (result.kind === 'cancelled') return 'cancelled';
    if (result.kind === 'device') {
      const saved = await showSavePanel(services, 'save');
      if (saved === 'saved') {
        services.wasm.fileName = doc.name;
        services.refreshDocumentStatus();
        showToast({ message: '기기에 저장했습니다. 드라이브의 파일은 아직 고쳐지지 않았습니다.', durationMs: 6000 });
      }
      return saved;
    }
    publishSaveProtection(services, protectedFile, cipher, generation);
    services.wasm.requiresPasswordForSave = protectedFile;
    if (!edited) services.documentState.markClean('save');
    services.refreshDocumentStatus();
    showToast({ message: `구글 드라이브에 저장했습니다.\n${doc.name}`, durationMs: 2500 });
    if (contentLoss) showExportContentLoss(contentLoss);
    return edited ? 'cancelled' : 'saved';
  } catch (error) {
    if (message) message.textContent = before;
    reportSaveError('file:save-drive', error);
    return 'failed';
  } finally {
    for (const off of watch) (off as unknown as (() => void) | undefined)?.();
    if (services.wasm.recoveryCipher !== cipher) (cipher as RecoveryCipher | null)?.dispose();
    driveSaving = false;
  }
}

export async function saveCurrentDocument(services: CommandServices): Promise<SaveCurrentDocumentResult> {
  const driveDocument = currentDriveDocument(services.wasm.documentGeneration);
  if (driveDocument) return saveToDrive(services, driveDocument);
  // iPad 수정판: 덮어쓸 파일 핸들이 없으면(아이패드는 항상) 저장 창에서 형식·이름을 고르고
  // 파일 앱에 저장한다. 데스크톱에서 이미 연 파일을 Ctrl+S 하면 예전처럼 바로 덮어쓴다.
  if (useSavePanel(services)) return showSavePanel(services, 'save');
  let password: string | null = null;
  let recoveryCipher: RecoveryCipher | null = null;
  const generation = services.wasm.documentGeneration;
  try {
    if (services.desktopFiles && isDesktopFormat(services.wasm.getSourceFormat()) && !services.wasm.requiresPasswordForSave) {
      const result = await services.desktopFiles.request('save');
      return result === 'completed' ? 'failed' : result;
    }
    flushDeferredPaginationBeforeExplicitOutput(services, 'save');
    const sourceFormat = services.wasm.getSourceFormat();
    let target = resolveSaveTarget(
      sourceFormat,
      services.wasm.fileName,
      services.wasm.currentFileHandle,
    );
    const hmlEnabled = target.format !== 'hml' || isHmlSaveEnabled(services);
    if (requiresSaveFormatChoice(target, hmlEnabled)) {
      const format = await chooseSaveAsFormat(services);
      if (format === null) return 'cancelled';
      target = {
        ...target,
        format,
        forceSaveAs: target.forceSaveAs || format !== target.format,
        suggestedName: fileNameForFormat(services.wasm.fileName, format),
      };
    }
    if (services.wasm.requiresPasswordForSave) {
      const passwordFormat = requirePasswordSaveFormat(target.format);
      password = await showHwpSavePasswordDialog(fileNameForFormat(services.wasm.fileName, passwordFormat));
      if (password === null) return 'cancelled';
    }
    recoveryCipher = password !== null ? await RecoveryCipher.create(password) : null;
    if (services.wasm.documentGeneration !== generation) throw new Error('DOCUMENT_CHANGED_DURING_SAVE');
    const payload = createSavePayload(services, target.format, password ?? undefined);
    const result = await persistWithContentLoss(
      payload.contentLoss,
      () => tryFileSystemSave(
        services,
        target.format,
        payload.blob,
        target.suggestedName,
        target.forceSaveAs,
        services.wasm.currentFileHandle,
      ),
      (saveResult) => saveResult !== 'cancelled' && saveResult.method !== 'fallback',
      (saveResult) => completeHandleSave(
        services,
        sourceFormat,
        target.format,
        saveResult as SaveDocumentResult,
        'save',
        password !== null, recoveryCipher, generation,
      ),
      showExportContentLoss,
    );
    if (result === 'cancelled') return 'cancelled';
    if (result.method !== 'fallback') {
      return 'saved';
    }
    const downloadName = await fallbackNameForCurrentSave(services, target);
    if (!downloadName) return 'cancelled';
    persistDownloadWithContentLoss(
      payload.contentLoss,
      () => downloadBlob(payload.blob, downloadName),
      () => {
        publishSaveProtection(services, password !== null, recoveryCipher, generation);
        services.wasm.requiresPasswordForSave = password !== null;
        services.documentState.markClean('save');
      },
      showExportContentLoss,
    );
    return 'saved';
  } catch (error) {
    reportSaveError('file:save', error);
    return 'failed';
  } finally {
    if (services.wasm.recoveryCipher !== recoveryCipher) recoveryCipher?.dispose();
    password = '';
  }
}

async function fallbackNameForCurrentSave(
  services: CommandServices,
  target: ReturnType<typeof resolveSaveTarget>,
): Promise<string | null> {
  if (!services.wasm.isNewDocument && !target.forceSaveAs) return target.suggestedName;
  const downloadName = await promptFallbackName(target.suggestedName, target.format);
  if (!downloadName) return null;
  services.wasm.fileName = downloadName;
  if (target.forceSaveAs) services.wasm.currentFileHandle = null;
  return downloadName;
}

export async function confirmSaveBeforeReplacingDocument(
  services: CommandServices,
  options: {
    /**
     * embed 프로파일용: false면 다이얼로그의 '저장' 선택지를 막는다. 이 경로의
     * 저장은 registry를 우회한 직접 호출이라 커맨드 미등록으로는 닫히지 않는다.
     * 자동 discard는 데이터 손실 위험이 있으므로 선택은 사용자에게 남긴다.
     */
    allowLocalSave?: boolean;
  } = {},
): Promise<boolean> {
  const ctx = services.getContext();
  if (!ctx.hasDocument || !ctx.isDirty) return true;

  const allowLocalSave = options.allowLocalSave !== false;
  const choice = await showUnsavedChangesDialog({
    fileName: services.wasm.fileName,
    canSave: allowLocalSave, // full: HWPX 직접 저장 활성화로 모든 출처 저장 가능
    ...(allowLocalSave ? {} : {
      saveUnavailableReason: '저장은 호스트 애플리케이션이 담당합니다.',
    }),
  });

  if (choice === 'cancel') return false;
  if (choice === 'discard') return true;
  // canSave=false면 다이얼로그가 'save'를 낼 수 없다 — 방어적으로 취소와 동일 취급.
  if (!allowLocalSave) return false;

  const result = await saveCurrentDocument(services);
  return result === 'saved';
}

function setupPrintDocument(
  doc: Document,
  fileName: string,
  printPages: PrintPage[],
  previewWindow: Window | null = null,
  updateMemos?: (options: PrintMemoOptions) => PrintPage[],
): void {
  doc.documentElement.lang = 'ko';

  doc.head.replaceChildren();
  const meta = doc.createElement('meta');
  meta.setAttribute('charset', 'UTF-8');
  const viewport = doc.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1.0';
  doc.head.append(meta, viewport);
  doc.title = previewWindow
    ? t('command.file.doc.tooltip', { p1: fileName })
    : pdfPrintTitle(fileName);
  // [갤럭시탭 fix49] 갤럭시탭 미리보기는 마지막에 고른 용지 배치로 연다. PC 는 늘 문서 용지 그대로.
  const layout: PrintLayout = previewWindow && isAndroidApp() ? loadPrintLayout() : 'original';
  appendPrintStyle(doc, printPages, layout);

  doc.body.replaceChildren();
  doc.body.className = previewWindow ? 'rhwp-print-preview' : '';
  if (previewWindow) {
    appendPrintPreviewBar(doc, previewWindow, fileName, printPages, layout, updateMemos);
  }
  appendPrintPages(doc, doc.body, printPages, layout);
}

function appendPrintPreviewBar(
  doc: Document,
  printWindow: Window,
  fileName: string,
  printPages: PrintPage[],
  initialLayout: PrintLayout,
  updateMemos?: (options: PrintMemoOptions) => PrintPage[],
): void {
  const bar = doc.createElement('div');
  bar.className = 'print-preview-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', t('command.file.appendPrintPreviewBar.label'));

  const printButton = doc.createElement('button');
  printButton.id = 'print-btn';
  printButton.type = 'button';
  printButton.className = 'print-preview-primary';
  printButton.textContent = t('command.file.printButton.text');
  printButton.addEventListener('click', () => printWindow.print());

  const closeButton = doc.createElement('button');
  closeButton.id = 'close-btn';
  closeButton.type = 'button';
  closeButton.textContent = t('command.file.closeButton.text');
  closeButton.addEventListener('click', () => printWindow.close());

  const title = doc.createElement('span');
  title.className = 'print-preview-title';
  title.textContent = t('command.file.title.text', { p1: fileName, p2: printPages.length });

  let pages = printPages;
  let layout = initialLayout;
  const redraw = () => {
    const replacement = doc.createDocumentFragment();
    appendPrintPages(doc, replacement, pages, layout);
    doc.querySelector('style')?.remove();
    appendPrintStyle(doc, pages, layout);
    doc.body.querySelectorAll(':scope > .page, :scope > .rhwp-sheet').forEach(page => page.remove());
    doc.body.append(replacement);
  };

  bar.append(printButton, closeButton, title);
  if (isAndroidApp()) bar.insertBefore(createSheetLayoutSelect(doc, layout, (next) => { layout = next; redraw(); }), title);
  if (updateMemos) {
    const options = createPrintMemoOptions(doc);
    const disclosure = doc.createElement('details');
    const summary = doc.createElement('summary');
    summary.textContent = t('dialog.memo.printOptions');
    disclosure.append(summary, options.fieldset);
    const feedback = doc.createElement('span');
    feedback.setAttribute('role', 'status');
    options.fieldset.addEventListener('change', () => {
      try {
        pages = updateMemos(options.value());
        redraw();
        title.textContent = t('command.file.title.text', { p1: fileName, p2: pages.length });
        feedback.textContent = '';
        printButton.disabled = false;
      } catch (error) {
        feedback.textContent = String(error);
        printButton.disabled = true;
      }
    });
    bar.append(disclosure, feedback);
  }
  doc.body.appendChild(bar);
}

/** [갤럭시탭 fix49] 인쇄 미리보기의 용지 배치 고르기. 고른 값은 다음 인쇄에도 쓴다. */
function createSheetLayoutSelect(
  doc: Document,
  current: PrintLayout,
  onPick: (layout: PrintLayout) => void,
): HTMLSelectElement {
  const select = doc.createElement('select');
  select.id = 'print-layout';
  select.setAttribute('aria-label', '용지 배치');
  select.style.cssText = 'height:36px;font:inherit;padding:0 8px;border-radius:5px;border:1px solid #64748b;background:#475569;color:#fff;';
  const labels: Record<PrintLayout, string> = {
    original: '문서 용지 그대로',
    'a4-fit': 'A4 세로에 한 쪽씩',
    'a4-2up': 'A4 한 장에 두 쪽씩',
  };
  for (const value of PRINT_LAYOUTS) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = labels[value];
    select.appendChild(option);
  }
  select.value = current;
  select.addEventListener('change', () => {
    const next = select.value as PrintLayout;
    savePrintLayout(next);
    onPick(next);
  });
  return select;
}

function waitForHostAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

async function waitForHostPaint(): Promise<void> {
  await waitForHostAnimationFrame();
  await waitForHostAnimationFrame();
}

function setPrintPreviewLoading(
  surface: PrintPreviewSurface,
  message: string,
): void {
  const loadingMessage = surface.document.getElementById('print-loading-message');
  if (loadingMessage) loadingMessage.textContent = message;
}

function capturePrintSource(services: CommandServices, captureMemos: boolean) {
  const wasm = services.wasm;
  // 기준 글자와 본문은 같은 portable print 쪽 배치에서 읽는다.
  return wasm.withPrintJobContext(() => wasm.withPortableMetrics(() => ({
    pages: Array.from({ length: wasm.pageCount }, (_, i) => ({
      svg: wasm.renderPageSvgWithProfile(i, 'print'),
      info: wasm.getPageInfo(i),
    })),
    memos: captureMemos ? wasm.getMemos().map(memo => ({ memo, rect: wasm.getMemoTarget(memo)?.rect ?? null })) : [],
  })));
}

function makePrintPages(source: ReturnType<typeof capturePrintSource>, options: PrintMemoOptions): PrintPage[] {
  return composePrintMemos(source.pages, source.memos, options)
    .map(({ svg, info }, index) => createPrintPage(svg, info, index));
}

async function reportPreparedPages(
  pages: PrintPage[], onProgress: (current: number, total: number) => void,
): Promise<PrintPage[]> {
  for (let i = 0; i < pages.length; i++) {
    onProgress(i + 1, pages.length);
    if (i % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return pages;
}

let printJobActive = false;

function beginPrintJob(): boolean {
  if (printJobActive) {
    showToast({ message: t('command.file.beginPrintJob.message'), durationMs: 2500 });
    return false;
  }
  printJobActive = true;
  return true;
}

async function runPdfPrint(services: CommandServices): Promise<void> {
  if (!beginPrintJob()) return;

  const wasm = services.wasm;
  const statusEl = document.getElementById('sb-message');
  const originalStatus = statusEl?.textContent || '';
  let dialog: PdfPrintDialog | null = null;
  let surface: PrintSurface | null = null;
  let restoreStatus = true;
  let dialogVisible = false;
  let originalDocumentTitle: string | null = null;

  try {
    flushDeferredPaginationBeforeExplicitOutput(services, 'print-pdf');
    const pageCount = wasm.pageCount;
    if (pageCount === 0) return;

    const showGuidance = userSettings.getShowPdfPrintGuidance();
    dialog = new PdfPrintDialog(pageCount, showGuidance, wasm.getMemos().length > 0);
    dialogVisible = true;
    const decision = await dialog.showAsync();
    if (!decision.confirmed) return;
    if (decision.hideFutureGuidance) {
      try {
        userSettings.setShowPdfPrintGuidance(false);
      } catch (error) {
        console.warn('[file:print-to-pdf] 안내 표시 설정을 저장하지 못했습니다:', error);
      }
    }

    const initialProgress = printProgressText('pdf', 0, pageCount);
    if (statusEl) statusEl.textContent = initialProgress;
    dialog.updateProgress(0);
    await waitForHostPaint();

    surface = await createPrintSurface();
    const source = capturePrintSource(services, decision.memos.include);
    const printPages = await reportPreparedPages(makePrintPages(source, decision.memos), (current, total) => {
      if (statusEl) statusEl.textContent = printProgressText('pdf', current, total);
      dialog?.updateProgress(Math.min(current, source.pages.length));
    });

    setupPrintDocument(surface.document, wasm.fileName, printPages);
    await waitForPrintSurfaceReady(surface);
    if (statusEl) statusEl.textContent = printReadyText('pdf');

    dialog.closeBeforePrint();
    dialogVisible = false;
    await waitForHostPaint();

    console.info(
      `[file:print-to-pdf] 브라우저 인쇄 호출 `
      + `(surface=iframe, pages=${pageCount}, profile=print)`,
    );
    // Chromium/Edge는 iframe을 인쇄해도 최상위 문서 제목을 PDF 기본 파일명으로
    // 사용한다. native print()가 열린 동안에만 원본 파일의 basename을 노출한다.
    originalDocumentTitle = document.title;
    document.title = pdfPrintTitle(wasm.fileName);
    surface.window.print();
  } catch (err) {
    restoreStatus = false;
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[file:print-to-pdf]', msg);
    if (statusEl) statusEl.textContent = t('command.file.statusEl.text', { p1: msg });
    if (dialogVisible && dialog) {
      dialog.showError(msg);
    } else {
      showToast({ message: t('command.file.runPdfPrint.message', { p1: msg }), durationMs: 5000 });
    }
  } finally {
    if (originalDocumentTitle !== null) {
      document.title = originalDocumentTitle;
    }
    surface?.dispose();
    printJobActive = false;
    if (restoreStatus && statusEl) statusEl.textContent = originalStatus;
  }
}

/** [iPad fix48] 쪽 크기(pt)를 흔한 용지 이름으로 — 안내 문구용. */
function describePaper(wPt: number, hPt: number): string {
  const mm = (pt: number) => Math.round(pt / 72 * 25.4);
  const w = mm(wPt);
  const h = mm(hPt);
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  const known: Array<[string, number, number]> = [
    ['A3', 297, 420], ['A4', 210, 297], ['A5', 148, 210], ['B4', 257, 364], ['B5', 182, 257],
    ['B5(ISO)', 176, 250], ['레터', 216, 279],
  ];
  const hit = known.find(([, a, b]) => Math.abs(a - short) <= 2 && Math.abs(b - long) <= 2);
  const dir = w > h ? '가로' : '세로';
  return `${hit ? `${hit[0]} ` : ''}${dir} (${w}×${h}mm)`;
}

/**
 * [iPad fix48] 인쇄 배치 고르기. 고르면 그 값, 취소하면 null.
 * 마지막에 고른 배치를 기억해 다음 인쇄의 기본값으로 쓴다.
 */
function choosePrintLayout(
  services: CommandServices,
  msg: HTMLElement,
  btns: HTMLElement,
  bar: HTMLElement,
  mkBtn: (label: string, primary?: boolean) => HTMLButtonElement,
): Promise<PrintLayout | null> {
  let paper = '';
  let landscape = false;
  try {
    const info = services.wasm.getPageInfo(0);
    paper = describePaper(info.width * 0.75, info.height * 0.75);
    landscape = info.width > info.height;
  } catch { /* 쪽 정보 없음 */ }
  const options: Array<{ value: PrintLayout; title: string; desc: string }> = [
    { value: 'original', title: '문서 용지 그대로', desc: '쪽 크기 그대로 보냅니다. 용지와 크기·방향이 다르면 프린터가 돌리거나 줄여 찍습니다.' },
    { value: 'a4-fit', title: 'A4 세로에 한 쪽씩', desc: 'A4 세로 용지에 쪽을 돌리지 않고 똑바로 세워, 용지에 맞게 키우거나 줄여 가운데 놓습니다.' },
    {
      value: 'a4-2up',
      title: 'A4 한 장에 두 쪽씩',
      desc: landscape
        ? 'A4 세로 용지에 가로 쪽 두 개를 위·아래로 모읍니다.'
        : 'A4 가로 용지에 세로 쪽 두 개를 나란히 모읍니다(프린터가 A4 용지에 맞춰 찍습니다).',
    },
  ];
  let current = loadPrintLayout();
  return new Promise((resolve) => {
    bar.style.display = 'none';
    msg.innerHTML = '';
    const head = document.createElement('div');
    head.textContent = paper ? `용지 배치를 고르세요. 이 문서: ${paper}` : '용지 배치를 고르세요.';
    head.style.cssText = 'margin-bottom:10px;';
    msg.appendChild(head);
    const list = document.createElement('div');
    list.setAttribute('role', 'radiogroup');
    list.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
    const rows: HTMLLabelElement[] = [];
    const paint = () => rows.forEach((row) => {
      const on = row.dataset.value === current;
      row.style.borderColor = on ? '#6b7280' : 'var(--color-border,#c5c9d2)';
      row.style.background = on ? 'rgba(107,114,128,.12)' : 'transparent';
      (row.querySelector('input') as HTMLInputElement).checked = on;
    });
    for (const opt of options) {
      const row = document.createElement('label');
      row.dataset.value = opt.value;
      row.style.cssText = 'display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--color-border,#c5c9d2);border-radius:10px;cursor:pointer;';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'rhwp-print-layout';
      radio.value = opt.value;
      radio.style.cssText = 'margin-top:4px;accent-color:#6b7280;';
      const text = document.createElement('div');
      const t = document.createElement('div');
      t.textContent = opt.title;
      t.style.fontWeight = '600';
      const d = document.createElement('div');
      d.textContent = opt.desc;
      d.style.cssText = 'font-size:13px;opacity:.75;line-height:1.45;';
      text.append(t, d);
      row.append(radio, text);
      row.addEventListener('click', () => { current = opt.value; paint(); });
      rows.push(row);
      list.appendChild(row);
    }
    msg.appendChild(list);
    paint();
    btns.innerHTML = '';
    const cancel = mkBtn('취소');
    cancel.addEventListener('click', () => resolve(null));
    const go = mkBtn('PDF 만들기', true);
    go.addEventListener('click', () => {
      savePrintLayout(current);
      bar.style.display = '';
      resolve(current);
    });
    btns.append(cancel, go);
  });
}

/**
 * PDF 파일로 바로 저장 (iPad 수정판). 브라우저 인쇄 창을 거치지 않고 앱이 PDF 를 만들어
 * 공유(파일에 저장·메일 등) 또는 내려받기로 넘긴다. 만드는 데 시간이 걸려 사용자 탭의
 * 허용 시간이 지나므로, 완성 뒤 "저장" 단추를 한 번 더 누르게 한다(iOS 공유 시트 조건).
 */
async function runPdfExport(services: CommandServices, purpose: 'save' | 'print' = 'save'): Promise<void> {
  if (!beginPrintJob()) return;
  const overlay = document.createElement('div');
  overlay.className = 'rhwp-pdf-export';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:20000;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;';
  const box = document.createElement('div');
  box.style.cssText = 'background:var(--color-surface,#fff);color:var(--color-text,#222);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.3);padding:22px 24px;min-width:300px;max-width:420px;font:15px system-ui,-apple-system,sans-serif;';
  const title = document.createElement('div');
  title.style.cssText = 'font-weight:700;font-size:17px;margin-bottom:10px;';
  title.textContent = purpose === 'print' ? '인쇄' : 'PDF로 저장';
  const msg = document.createElement('div');
  msg.className = 'rhwp-pdf-export-msg';
  msg.style.cssText = 'line-height:1.6;margin-bottom:16px;';
  msg.textContent = 'PDF를 만드는 중입니다…';
  const bar = document.createElement('div');
  bar.style.cssText = 'height:6px;background:var(--ui-border-light,#e3e6ea);border-radius:3px;overflow:hidden;margin-bottom:16px;';
  const fill = document.createElement('div');
  fill.style.cssText = 'height:100%;width:0;background:#2b6cb0;transition:width .15s;';
  bar.appendChild(fill);
  const btns = document.createElement('div');
  btns.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;';
  const mkBtn = (label: string, primary = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = `padding:9px 16px;border-radius:8px;font-size:15px;cursor:pointer;border:1px solid ${primary ? '#2b6cb0' : 'var(--color-border,#c5c9d2)'};background:${primary ? '#2b6cb0' : 'var(--color-surface,#fff)'};color:${primary ? '#fff' : 'var(--color-text,#222)'};`;
    return b;
  };
  let cancelled = false;
  const close = () => { overlay.remove(); };
  const cancelBtn = mkBtn('취소');
  cancelBtn.addEventListener('click', () => { cancelled = true; close(); });
  btns.appendChild(cancelBtn);
  box.append(title, msg, bar, btns);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  const statusEl = document.getElementById('sb-message');
  const originalStatus = statusEl?.textContent || '';
  try {
    flushDeferredPaginationBeforeExplicitOutput(services, 'export-pdf');
    // [iPad fix48] 인쇄는 먼저 용지 배치를 고른다(A4 맞춤 · 한 장에 두 쪽).
    let layout: PrintLayout = 'original';
    if (purpose === 'print') {
      const picked = await choosePrintLayout(services, msg, btns, bar, mkBtn);
      if (!picked) { close(); return; }
      layout = picked;
      msg.textContent = 'PDF를 만드는 중입니다…';
      btns.innerHTML = '';
      btns.appendChild(cancelBtn);
    }
    await waitForHostPaint();
    const result = await buildDocumentPdf(services, (cur, total) => {
      msg.textContent = `PDF를 만드는 중입니다… (${cur} / ${total}쪽)`;
      fill.style.width = `${Math.round((cur / total) * 100)}%`;
      if (statusEl) statusEl.textContent = `PDF 만드는 중 ${cur}/${total}`;
    }, layout);
    if (cancelled) return;
    fill.style.width = '100%';
    const mb = result.blob.size / (1024 * 1024);
    const sizeText = mb >= 1 ? `${mb.toFixed(1)}MB` : `${Math.max(1, Math.round(result.blob.size / 1024))}KB`;
    msg.innerHTML = '';
    const line1 = document.createElement('div');
    const sheetNote = layout !== 'original' && result.sheetCount
      ? `${result.pageCount}쪽 → A4 ${result.sheetCount}장` : `${result.pageCount}쪽`;
    line1.textContent = purpose === 'print'
      ? `인쇄할 준비가 되었습니다. (${sheetNote}) 「인쇄하기」를 누른 뒤 공유 창에서 「프린트」를 고르세요.`
        + (layout !== 'original' ? ' 프린터 옵션의 용지는 A4로 두세요.' : '')
      : `PDF가 준비되었습니다. (${result.pageCount}쪽, ${sizeText})`;
    const line2 = document.createElement('div');
    line2.style.cssText = 'font-size:13px;opacity:.75;margin-top:4px;word-break:break-all;';
    line2.textContent = result.fileName;
    msg.append(line1, line2);
    if (result.substitutedFonts?.length) {
      // [fix41] 파일을 실을 수 없던 글꼴을 알려 준다(내 글꼴로 넣으면 그대로 담긴다).
      const line3 = document.createElement('div');
      line3.style.cssText = 'font-size:13px;opacity:.85;margin-top:8px;';
      line3.textContent = `글꼴 파일이 없어 비슷한 글꼴로 담은 글꼴: ${result.substitutedFonts.join(', ')}`
        + ' — 「도구 › 내 글꼴 추가」로 글꼴 파일을 넣으면 그 글꼴 그대로 담깁니다.';
      msg.append(line3);
    }
    bar.remove();
    btns.innerHTML = '';
    const file = new File([result.blob], result.fileName, { type: 'application/pdf' });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    const canShareFile = typeof nav.share === 'function' && !!nav.canShare?.({ files: [file] });
    const closeBtn = mkBtn('닫기');
    closeBtn.addEventListener('click', close);
    const dlBtn = mkBtn(canShareFile ? '내려받기' : '저장하기', !canShareFile);
    dlBtn.addEventListener('click', () => {
      downloadBlob(result.blob, result.fileName);
      close();
      showToast({ message: `${result.fileName} 을(를) 내려받았습니다.`, durationMs: 2500 });
    });
    btns.append(closeBtn, dlBtn);
    if (canShareFile) {
      const shareBtn = mkBtn(purpose === 'print' ? '인쇄하기' : '공유 · 파일에 저장', true);
      shareBtn.addEventListener('click', async () => {
        try {
          // [iPad fix38] 제목·글을 함께 넘기면 iPadOS 「파일에 저장」이 그 제목을 담은
          // 「텍스트」 파일을 PDF 옆에 따로 만든다. 파일만 넘긴다(파일 이름은 그대로 남는다).
          await nav.share({ files: [file] });
          close();
        } catch (err) {
          // 사용자가 공유 시트를 닫으면 AbortError — 창은 그대로 두어 다시 고를 수 있게 한다.
          if ((err as Error)?.name !== 'AbortError') {
            console.warn('[file:export-pdf] 공유 실패:', err);
            showToast({ message: '공유하지 못했습니다. "내려받기"를 눌러 주세요.', durationMs: 3000 });
          }
        }
      });
      btns.append(shareBtn);
    }
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    console.error('[file:export-pdf]', err);
    close();
    showToast({ message: `PDF를 만들지 못했습니다: ${m}`, durationMs: 5000 });
  } finally {
    printJobActive = false;
    if (statusEl) statusEl.textContent = originalStatus;
  }
}

async function runPrintPreview(services: CommandServices): Promise<void> {
  if (!beginPrintJob()) return;

  const wasm = services.wasm;
  const statusEl = document.getElementById('sb-message');
  const originalStatus = statusEl?.textContent || '';
  let surface: PrintPreviewSurface | null = null;
  let keepPreviewOpen = false;
  let restoreStatus = true;

  try {
    flushDeferredPaginationBeforeExplicitOutput(services, 'print');
    const pageCount = wasm.pageCount;
    if (pageCount === 0) return;

    // popup 허용을 위해 사용자 클릭에서 첫 await 전에 창을 연다.
    const surfacePromise = createPrintPreviewSurface();
    const initialProgress = printProgressText('print', 0, pageCount);
    if (statusEl) statusEl.textContent = initialProgress;

    surface = await surfacePromise;
    if (!surface) return;
    setPrintPreviewLoading(surface, initialProgress);

    const source = capturePrintSource(services, true);
    const updateMemos = (options: PrintMemoOptions) => makePrintPages(source, options);
    const printPages = await reportPreparedPages(updateMemos({ include: false, list: false }), (current, total) => {
      const progressText = printProgressText('print', current, total);
      if (statusEl) statusEl.textContent = progressText;
      if (surface) setPrintPreviewLoading(surface, progressText);
    });
    setupPrintDocument(surface.document, wasm.fileName, printPages, surface.window,
      source.memos.length ? updateMemos : undefined);
    await waitForPrintSurfaceReady(surface);
    if (statusEl) statusEl.textContent = printReadyText('print');
    keepPreviewOpen = true;

    console.info(
      `[file:print] 인쇄 미리보기 준비 완료 `
      + `(surface=window, pages=${pageCount}, profile=print)`,
    );
  } catch (err) {
    restoreStatus = false;
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[file:print]', msg);
    if (statusEl) statusEl.textContent = t('command.file.statusEl.text.x2f5125', { p1: msg });
    if (err instanceof PrintPreviewBlockedError) {
      alert(t('command.file.runPrintPreview.message'));
    } else {
      showToast({ message: t('command.file.runPrintPreview.message.xc4753b', { p1: msg }), durationMs: 5000 });
    }
  } finally {
    if (!keepPreviewOpen) surface?.close();
    printJobActive = false;
    if (restoreStatus && statusEl) statusEl.textContent = originalStatus;
  }
}

export const fileCommands: CommandDef[] = [
  {
    id: 'file:new-doc',
    label: t('command.file.newDoc.label'),
    icon: 'icon-new-doc',
    shortcutLabel: 'Alt+N',
    canExecute: () => true,
    execute(services) {
      services.eventBus.emit('create-new-document');
    },
  },
  {
    // 문서 닫기 — 저장 안 된 변경은 먼저 묻고, 프로그램은 그대로 둔 채 빈 새 문서로 돌아간다.
    id: 'file:close-doc',
    label: '문서 닫기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.eventBus.emit('close-document');
    },
  },
  {
    id: 'file:open',
    label: t('command.file.open.label'),
    execute: openFileViaPicker,
  },
  {
    // 최근 문서 재열기 — 저장된 핸들 권한 재확인 후 라이브 파일 로드. params.id로 레코드 지정.
    // #2285 범위: 바이트 스냅샷 폴백 없음. 권한 거부는 항목 유지(다음에 다시 시도 가능),
    // 파일 이동/삭제(getFile 실패)는 항목 제거 + 안내. 결과 규칙은
    // recent-open.ts(openRecentEntry) — 테스트 가능한 순수 로직으로 분리.
    id: 'file:open-recent',
    label: t('command.file.openRecent.registryLabel'),
    async execute(services, params) {
      const id = typeof params?.id === 'string' ? params.id : undefined;
      if (!id) return;
      const recents = await listRecentDocs();
      const entry = recents.find((r) => r.id === id);
      if (!entry) {
        showToast({ message: t('command.file.execute.message'), durationMs: 2500 });
        return;
      }

      await openRecentEntry(entry, {
        ensurePermission: ensureReadPermission,
        readFile: readFileFromHandle,
        remove: removeRecentDoc,
        toast: (message, durationMs) => showToast({ message, durationMs }),
        emitOpen: (payload) => services.eventBus.emit('open-document-bytes', payload),
        // 메타-only 항목: 핸들이 없어 자동 재열기 불가 → 열기 대화상자를 다시 연다.
        requestReopen: () => { void openFileViaPicker(services); },
      });
    },
  },
  {
    // 최근 문서 목록 전체 삭제.
    id: 'file:clear-recent',
    label: t('command.file.clearRecent.registryLabel'),
    async execute() {
      if (!confirm(t('command.file.execute.message.xb74439'))) return;
      await clearRecentDocs();
      showToast({ message: t('command.file.execute.message.x93673a'), durationMs: 2200 });
    },
  },
  {
    id: 'file:save',
    label: t('command.file.save.label'),
    icon: 'icon-save',
    shortcutLabel: 'Ctrl+S',
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await saveCurrentDocument(services);
    },
  },
  {
    // [Task #833] 다른 이름으로 저장 — currentFileHandle 무시 + 항상 picker.
    // 출처 포맷 유지(HWPX→HWPX, HWP→HWP).
    id: 'file:save-as',
    label: t('command.file.saveAs.registryLabel'),
    shortcutLabel: 'Ctrl+Shift+S',
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await showSavePanel(services, 'save-as');
    },
  },
  {
    // [#1613] HWP 형식으로 저장 — 출처 무관 HWP 출력.
    id: 'file:save-as-hwp',
    label: t('command.file.saveAsHwp.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await saveAsFormat(services, 'hwp');
    },
  },
  {
    // [#1613] HWPX 형식으로 저장 — 출처 무관 HWPX 출력.
    id: 'file:save-as-hwpx',
    label: t('command.file.saveAsHwpx.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await saveAsFormat(services, 'hwpx');
    },
  },
  {
    // 문서 정보 — 한컴 「파일 > 문서 정보 > 문서 요약」처럼 제목·주제·지은이·날짜·키워드·설명.
    id: 'file:document-info',
    opensDialog: true,
    label: '문서 정보',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      new DocumentInfoDialog(services).show();
    },
  },
  {
    id: 'file:page-setup',
    opensDialog: true,
    label: t('command.file.pageSetup.label'),
    icon: 'icon-page-setup',
    shortcutLabel: 'F7',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const dialog = new PageSetupDialog(services.wasm, services.eventBus, 0, services);
      dialog.show();
    },
  },
  {
    // PDF 파일로 바로 저장 — 화면과 같은 글꼴·모양으로 쪽을 그려 넣고 찾기·복사용 글자 층을 겹친다.
    id: 'file:export-pdf',
    label: 'PDF로 저장',
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await runPdfExport(services);
    },
  },
  {
    id: 'file:print-to-pdf',
    label: t('command.file.printToPdf.label'),
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      await runPdfPrint(services);
    },
  },
  {
    // 문서 전체를 selection HTML 조립 기반의 단일 HTML 파일로 내보낸다.
    id: 'file:export-html',
    label: t('command.file.exportHtml.label'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      exportHtmlBasedFile(services, 'html');
    },
  },
  {
    // Word 가 여는 HTML 기반 .doc 문서로 내보낸다 (OOXML 아님).
    id: 'file:export-doc',
    label: t('command.file.exportDoc.label'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      exportHtmlBasedFile(services, 'doc');
    },
  },
  {
    id: 'file:print',
    label: t('command.file.print.label'),
    icon: 'icon-print',
    shortcutLabel: 'Ctrl+P',
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      // iPad 홈 화면 앱은 인쇄 미리보기 새 창을 막는다 — PDF 를 만들어 공유 창의 「프린트」로 보낸다.
      if (isIosApp()) { await runPdfExport(services, 'print'); return; }
      await runPrintPreview(services);
    },
  },
  {
    id: 'file:about',
    opensDialog: true,
    label: t('command.file.about.label'),
    icon: 'icon-help',
    execute() {
      new AboutDialog().show();
    },
  },
];

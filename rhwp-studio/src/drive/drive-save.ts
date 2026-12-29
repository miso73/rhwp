/**
 * [수정판 fix60] 드라이브에서 연 문서를 원래 파일에 저장한다.
 *
 * 순서: 구글 허가 확인 → 드라이브의 지금 상태 확인(그 사이 바뀌었으면 묻기) → 문서 만들기 → 올리기 → 내용 대조.
 * 어디서 멈추든 쓰던 글은 화면에 그대로 있고, 「기기에 저장」으로 빠질 수 있다.
 */
import { ModalDialog } from '@/ui/dialog';
import { sniffDocumentKind } from '@/command/ios-file-pick';
import {
  connectDrive, driveConnected, DriveError, driveErrorMessage, driveFileState, prepareDriveLogin, sameDriveContent, sha256Hex,
  uploadDriveFile, type DriveState,
} from './drive-api';

export interface DriveDocument { id: string; name: string; state: DriveState; generation: number; triedSha?: string }

let current: DriveDocument | null = null;
export function attachDriveDocument(doc: DriveDocument): void { current = doc; }
export function detachDriveDocument(): void { current = null; }
/** 지금 편집하는 문서가 드라이브에서 연 것이면 그 파일. 다른 문서를 열면 세대가 달라져 저절로 풀린다. */
export function currentDriveDocument(generation: number): DriveDocument | null {
  if (current && current.generation !== generation) current = null;
  return current;
}

/** 단추를 골라 답하는 창. 닫으면 null. */
class ChoiceDialog extends ModalDialog {
  private answer: number | null = null;
  private body!: HTMLElement;
  constructor(title: string, private readonly text: string, private readonly labels: string[],
    private readonly done: (n: number | null) => void, private readonly onFirst?: (dialog: ChoiceDialog) => void) { super(title, 420); }
  protected createBody(): HTMLElement {
    const b = this.body = document.createElement('div');
    b.style.cssText = 'padding:16px 20px;line-height:1.6;white-space:pre-line;font-size:15px';
    b.textContent = this.text;
    return b;
  }
  override show(): void {
    super.show();
    const footer = this.dialog.querySelector('.dialog-footer') as HTMLElement;
    footer.id = 'rhwp-drive-choice';
    footer.style.flexWrap = 'wrap';
    const first = footer.querySelector('.dialog-btn-primary') as HTMLButtonElement;
    first.textContent = this.labels[0];
    first.style.width = 'auto';
    this.labels.slice(1).forEach((label, i) => {
      const b = document.createElement('button');
      b.className = 'dialog-btn';
      b.style.width = 'auto';
      b.textContent = label;
      b.addEventListener('click', () => { this.answer = i + 1; this.hide(); });
      footer.insertBefore(b, footer.lastElementChild);
    });
  }
  setText(text: string): void { this.body.textContent = text; }
  finish(): void { if (this.overlay.isConnected) { this.answer = 0; this.hide(); } }
  /** onFirst 가 있으면 첫 단추로 닫지 않고, 일이 끝났을 때 finish 로 닫는다. */
  protected onConfirm(): boolean {
    if (this.onFirst) { this.onFirst(this); return false; }
    this.answer = 0;
    return true;
  }
  override hide(): void { super.hide(); this.done(this.answer); }
}
function choose(title: string, text: string, labels: string[], onFirst?: (dialog: ChoiceDialog) => void): Promise<number | null> {
  return new Promise((resolve) => new ChoiceDialog(title, text, labels, resolve, onFirst).show());
}

export type DriveSaveResult =
  | { kind: 'saved'; blob: Blob }
  | { kind: 'cancelled' }
  | { kind: 'device' };

const TITLE = '구글 드라이브에 저장';

/**
 * 다시 연결하게 한다. 끝나면 true, 기기에 저장을 고르면 'device', 그만두면 false.
 * 로그인 창을 그냥 닫으면 구글이 알려 주지 않는 일이 있어, 연결될 때까지 이 창을 띄워 두고 다시 누를 수 있게 한다.
 */
async function reconnect(): Promise<boolean | 'device'> {
  const safe = '쓰시던 글은 화면에 그대로 있습니다.';
  void prepareDriveLogin().catch(() => undefined);
  const n = await choose(TITLE, `구글 허가 시간이 지났습니다. 저장하려면 다시 연결해 주세요.\n${safe}`, ['구글 계정 연결', '기기에 저장'], (dialog) => {
    dialog.setText(`구글 로그인 창에서 계속해 주세요. 창이 보이지 않으면 다시 누르세요.\n${safe}`);
    connectDrive().then(() => dialog.finish(), (e) => {
      dialog.setText(`${driveErrorMessage(e)}\n${safe}`);
      if (e instanceof DriveError && e.kind === 'script') void prepareDriveLogin().catch(() => undefined);
    });
  });
  return n === 1 ? 'device' : n === 0;
}

/**
 * @param makeBlob 문서를 지금 내용으로 만든다(암호 입력을 그만두면 null). 확인이 끝난 뒤 불러야 그 사이 고친 글도 담긴다.
 */
export async function saveDriveDocument(doc: DriveDocument, makeBlob: () => Promise<Blob | null>, onProgress: (text: string) => void): Promise<DriveSaveResult> {
  /** 덮어써도 된다고 답한 드라이브 쪽 내용. 그 뒤 또 바뀌면 다시 묻는다. */
  let accepted: DriveState | null = null;
  for (;;) {
    try {
      if (!driveConnected()) {
        const ok = await reconnect();
        if (ok === 'device') return { kind: 'device' };
        if (!ok) return { kind: 'cancelled' };
      }
      onProgress('드라이브의 파일을 확인하는 중…');
      const now = await driveFileState(doc.id);
      if (now.trashed) throw new DriveError('not-found');
      if (now.capabilities?.canEdit === false) throw new DriveError('forbidden');
      // 지난번에 보낸 것이 응답만 끊기고 실제로는 저장됐다면 다른 곳에서 고친 것이 아니다.
      const mine = !!doc.triedSha && now.sha256Checksum === doc.triedSha;
      if (!mine && !sameDriveContent(now, doc.state) && !(accepted && sameDriveContent(now, accepted))) {
        const n = await choose(TITLE,
          `「${doc.name}」은(는) 여신 뒤에 다른 곳에서 고쳐졌습니다.\n덮어쓰면 그쪽에서 고친 내용 대신 지금 화면의 글이 저장됩니다.`,
          ['덮어쓰기', '기기에 저장']);
        if (n === null) return { kind: 'cancelled' };
        if (n === 1) return { kind: 'device' };
        accepted = now;
      }
      const blob = await makeBlob();
      if (!blob) return { kind: 'cancelled' };
      // 한글 문서가 아닌 것(빈 내용·다른 형식)으로 원래 파일을 덮지 않는다.
      const kind = sniffDocumentKind(new Uint8Array(await blob.slice(0, 1024).arrayBuffer()));
      const ext = /\.(hwpx?)$/i.exec(doc.name.trim())?.[1].toLowerCase();
      if ((kind !== 'hwp' && kind !== 'hwpx') || (ext && ext !== kind)) {
        const n = await choose(TITLE, '이 문서는 형식이 달라 드라이브의 원래 파일에 저장할 수 없습니다. 기기에 저장해 주세요.', ['기기에 저장']);
        return { kind: n === 0 ? 'device' : 'cancelled' };
      }
      const sha = await sha256Hex(blob);
      doc.triedSha = sha;
      onProgress('드라이브에 저장하는 중…');
      const mime = now.mimeType || (kind === 'hwpx' ? 'application/hwp+zip' : 'application/x-hwp');
      doc.state = await uploadDriveFile(doc.id, blob, mime, sha);
      return { kind: 'saved', blob };
    } catch (e) {
      if (!(e instanceof DriveError)) throw e;
      onProgress('');
      if (e.kind === 'expired' || e.kind === 'denied') continue;
      const again = e.kind !== 'forbidden' && e.kind !== 'not-found';
      const n = await choose(TITLE, `드라이브에 저장하지 못했습니다.\n${driveErrorMessage(e)}\n쓰시던 글은 화면에 그대로 있습니다.`,
        again ? ['다시 시도', '기기에 저장'] : ['기기에 저장']);
      if (n === null) return { kind: 'cancelled' };
      if (!again || n === 1) return { kind: 'device' };
    }
  }
}

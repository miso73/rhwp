/** [수정판 fix60] 「구글 드라이브에서 열기」 창 — 연결 단추, 한글 문서 목록, 이름으로 찾기. */
import { ModalDialog } from '@/ui/dialog';
import {
  connectDrive, driveConnected, DriveError, driveErrorMessage, DRIVE_CLIENT_ID, listDriveFiles, prepareDriveLogin, readDriveFile,
  type DriveFile, type DriveState,
} from './drive-api';

function when(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. ${two(d.getHours())}:${two(d.getMinutes())}`;
}
function sizeText(size?: string): string {
  const n = Number(size);
  if (!n) return '';
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`;
}

export type DriveOpener = (file: File, source: DriveFile, state: DriveState) => Promise<void>;

class DriveOpenDialog extends ModalDialog {
  private search!: HTMLInputElement;
  private note!: HTMLDivElement;
  private connect!: HTMLButtonElement;
  private list!: HTMLDivElement;
  private more!: HTMLButtonElement;
  private next: string | undefined;
  /** 늦게 온 응답이 새 목록을 덮지 않게 한다. */
  private turn = 0;
  private busy = false;

  constructor(private readonly open: DriveOpener, private readonly canReplace: () => Promise<boolean>) { super('구글 드라이브에서 열기', 560); }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.id = 'rhwp-drive';
    body.innerHTML = `<style>
#rhwp-drive{font-size:15px}
#rhwp-drive input{width:100%;box-sizing:border-box;height:38px;font-size:16px;padding:0 10px;margin-bottom:8px}
#rhwp-drive .dn{white-space:pre-line;line-height:1.5;margin:4px 2px 8px}
#rhwp-drive .dc,#rhwp-drive .dm{display:block;width:100%;height:44px;font-size:16px;margin:6px 0}
#rhwp-drive .dl{max-height:46vh;overflow-y:auto;-webkit-overflow-scrolling:touch}
#rhwp-drive .df{display:block;width:100%;text-align:left;background:none;border:0;border-bottom:1px solid rgba(128,128,128,.35);padding:10px 6px;font:inherit;color:inherit;min-height:48px;cursor:pointer}
#rhwp-drive .df:active{background:rgba(128,128,128,.25)}
#rhwp-drive .df b{display:block;font-weight:600;overflow-wrap:anywhere}
#rhwp-drive .df span{font-size:12px;opacity:.7}
#rhwp-drive [hidden]{display:none}
</style>`;
    this.search = document.createElement('input');
    this.search.type = 'search';
    this.search.placeholder = '파일 이름으로 찾기';
    this.search.setAttribute('aria-label', '파일 이름으로 찾기');
    this.note = document.createElement('div');
    this.note.className = 'dn';
    this.note.setAttribute('role', 'status');
    this.connect = document.createElement('button');
    this.connect.className = 'dialog-btn dc';
    this.connect.textContent = '구글 계정 연결';
    this.connect.addEventListener('click', () => this.onConnect());
    this.list = document.createElement('div');
    this.list.className = 'dl';
    this.more = document.createElement('button');
    this.more.className = 'dialog-btn dm';
    this.more.textContent = '더 보기';
    this.more.addEventListener('click', () => { void this.load(false); });
    body.append(this.search, this.note, this.connect, this.list, this.more);
    return body;
  }

  override show(): void {
    super.show();
    const find = this.dialog.querySelector('.dialog-footer .dialog-btn-primary');
    if (find) find.textContent = '찾기';
    if (driveConnected()) { void this.load(true); return; }
    this.askConnect('구글 계정을 연결하면 드라이브에 있는 한글 문서를 볼 수 있습니다.\n드라이브의 파일은 직접 열어서 저장을 누르신 것만 고칩니다. 지우지 않습니다.');
  }

  protected onConfirm(): boolean {
    if (driveConnected()) void this.load(true);
    else this.onConnect();
    return false;
  }

  protected override shouldConfirmOnEnter(target: HTMLElement): boolean { return target === this.search; }

  private askConnect(text: string): void {
    this.turn++;
    this.list.replaceChildren();
    this.more.hidden = true;
    this.search.hidden = true;
    this.connect.hidden = false;
    this.connect.disabled = true;
    this.note.textContent = text;
    prepareDriveLogin().then(
      () => { this.connect.disabled = false; },
      (e) => { this.connect.disabled = false; this.note.textContent = driveErrorMessage(e); },
    );
  }

  private onConnect(): void {
    if (this.connect.disabled) return;
    // 로그인 창을 닫아도 알림이 오지 않는 일이 있어 단추는 계속 누를 수 있게 둔다.
    this.note.textContent = '구글 로그인 창에서 계속해 주세요.';
    connectDrive().then(() => this.load(true), (e) => {
      if (driveConnected()) return;
      this.note.textContent = driveErrorMessage(e);
      if (e instanceof DriveError && e.kind === 'script') this.askConnect('구글 로그인을 다시 준비했습니다. 단추를 한 번 더 눌러 주세요.');
    });
  }

  private async load(first: boolean): Promise<void> {
    const turn = ++this.turn;
    this.connect.hidden = true;
    this.search.hidden = false;
    this.more.hidden = true;
    if (first) { this.next = undefined; this.list.replaceChildren(); }
    this.note.textContent = '목록을 가져오는 중…';
    try {
      const { files, next } = await listDriveFiles(this.search.value, first ? undefined : this.next);
      if (turn !== this.turn) return;
      this.next = next;
      this.list.append(...files.map((f) => this.row(f)));
      this.more.hidden = !next;
      this.note.textContent = this.list.childElementCount ? '열 문서를 누르세요. 최근에 고친 순서입니다.'
        : this.search.value.trim() ? '찾는 이름의 한글 문서가 없습니다. 이름의 앞부분으로 찾아 보세요.' : '드라이브에 한글 문서가 없습니다.';
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  private fail(e: unknown): void {
    if (driveConnected()) this.note.textContent = driveErrorMessage(e);
    else this.askConnect(driveErrorMessage(e));
  }

  private row(f: DriveFile): HTMLElement {
    const b = document.createElement('button');
    b.className = 'df';
    const name = document.createElement('b');
    name.textContent = f.name;
    const info = document.createElement('span');
    info.textContent = [when(f.modifiedTime), sizeText(f.size)].filter(Boolean).join('  ·  ');
    b.append(name, info);
    b.addEventListener('click', () => { void this.pick(f); });
    return b;
  }

  private async pick(f: DriveFile): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    // 고치던 문서를 먼저 저장하게 한다. 받은 뒤에 물으면 같은 파일을 다시 열 때 저장 전 내용이 열린다.
    if (!await this.canReplace()) { this.busy = false; return; }
    const turn = ++this.turn;
    this.note.textContent = `「${f.name}」을(를) 여는 중…`;
    try {
      const { file, state } = await readDriveFile(f);
      // 받는 동안 창을 닫았으면 열지 않는다.
      if (turn !== this.turn || !this.overlay.isConnected) return;
      this.hide();
      await this.open(file, f, state);
    } catch (e) {
      if (this.overlay.isConnected) this.fail(e);
    } finally {
      this.busy = false;
    }
  }
}

/** 파일 메뉴의 「열기」 아래에 항목을 넣는다. 앱 번호가 없으면 넣지 않는다. */
export function installDriveOpen(open: DriveOpener, canReplace: () => Promise<boolean>): void {
  if (!DRIVE_CLIENT_ID) return;
  const openItem = document.querySelector('.menu-item[data-menu="file"] .menu-dropdown [data-cmd="file:open"]');
  if (!openItem || document.getElementById('rhwp-drive-item')) return;
  const item = document.createElement('div');
  item.className = 'md-item';
  item.id = 'rhwp-drive-item';
  item.innerHTML = '<span class="md-icon"></span><span class="md-label">구글 드라이브에서 열기…</span>';
  item.addEventListener('click', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    new DriveOpenDialog(open, canReplace).show();
  });
  openItem.after(item);
}

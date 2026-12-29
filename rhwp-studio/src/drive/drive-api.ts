/**
 * [수정판 fix60] 구글 드라이브 — 로그인(짧은 허가), 파일 목록·읽기, 연 파일에 다시 저장.
 *
 * 구글의 파일 고르는 창(Picker)은 docs.google.com 을 화면 안에 끼워 띄우는데, iPad(WebKit)는 그 안의
 * 구글 쿠키를 막아 「계정에 접근할 수 없음」이 된다. 그래서 목록은 Drive API 로 받아 앱이 직접 그린다.
 * 원래 파일에 저장하려면 drive 권한(보기와 수정)이 필요하다. 구글이 파일마다 나누어 주는 권한은 위의 고르는
 * 창으로 고른 파일에만 되기 때문이다. 그래서 앱이 스스로 지킨다: 쓰는 길은 uploadDriveFile 하나뿐이고,
 * 사용자가 열어서 저장을 누른 파일에만 쓴다. 지우기·옮기기·이름 바꾸기·공유는 만들지 않는다.
 * 허가 값은 메모리에만 두고 저장하지 않는다.
 */

/**
 * 구글에 등록한 앱 번호(OAuth 클라이언트 ID, 웹 애플리케이션). 비밀 값이 아니며 https://miso73.github.io 에서만
 * 쓰인다. 비어 있으면 메뉴가 나타나지 않는다. 클라이언트 보안 비밀번호(secret)는 여기에 절대 넣지 않는다.
 */
const REGISTERED_CLIENT_ID = '612643984959-b2kr8btjktv7qt25adhqdupsem371j4c.apps.googleusercontent.com';
export const DRIVE_CLIENT_ID: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_DRIVE_CLIENT_ID || REGISTERED_CLIENT_ID;

const SCOPE = 'https://www.googleapis.com/auth/drive';
const GSI = 'https://accounts.google.com/gsi/client';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
/** 이보다 크면 나누어 올리는 방식(resumable)을 쓴다. */
const SIMPLE_LIMIT = 5 * 1024 * 1024;

export interface DriveFile { id: string; name: string; mimeType?: string; modifiedTime?: string; size?: string }

export type DriveErrorKind = 'offline' | 'script' | 'popup' | 'closed' | 'denied' | 'expired' | 'api-off' | 'not-found' | 'forbidden' | 'full' | 'damaged' | 'other';
export class DriveError extends Error {
  readonly kind: DriveErrorKind;
  constructor(kind: DriveErrorKind, detail = '') { super(detail || kind); this.kind = kind; }
}

const MESSAGES: Record<DriveErrorKind, string> = {
  offline: '인터넷에 연결되어 있지 않습니다. 연결한 뒤 다시 눌러 주세요.',
  script: '구글 로그인 준비를 하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.',
  popup: '구글 로그인 창을 열지 못했습니다. 다시 눌러 주세요.',
  closed: '구글 로그인이 끝나지 않았습니다. 다시 눌러 주세요.',
  denied: '구글이 허락하지 않았습니다. 등록한 구글 계정으로 로그인했는지, 드라이브 권한에 표시했는지 확인해 주세요.',
  expired: '구글 허가 시간이 지났습니다. 다시 연결해 주세요.',
  'api-off': '구글 등록에서 「Google Drive API」가 아직 켜져 있지 않습니다. 켠 직후라면 몇 분 뒤 다시 해 주세요.',
  'not-found': '파일을 찾지 못했습니다. 지워졌거나 옮겨졌을 수 있습니다.',
  forbidden: '이 파일을 고칠 권한이 없습니다. 다른 분이 보기만 허락한 파일일 수 있습니다.',
  full: '구글 드라이브의 저장 공간이 가득 찼습니다.',
  damaged: '드라이브에 저장된 내용이 보낸 것과 다릅니다. 다시 저장해 주세요.',
  other: '구글 드라이브와 주고받지 못했습니다. 잠시 뒤 다시 해 주세요.',
};
export function driveErrorMessage(error: unknown): string {
  return error instanceof DriveError ? MESSAGES[error.kind] : MESSAGES.other;
}

interface TokenResponse { access_token?: string; expires_in?: number | string; error?: string; scope?: string }
interface TokenClient { requestAccessToken(o?: { prompt?: string }): void }
interface Gsi {
  initTokenClient(c: {
    client_id: string; scope: string;
    callback(r: TokenResponse): void;
    error_callback(e: { type?: string }): void;
  }): TokenClient;
}
const gsi = (): Gsi | undefined =>
  (window as unknown as { google?: { accounts?: { oauth2?: Gsi } } }).google?.accounts?.oauth2;

let loading: Promise<void> | null = null;
/** 로그인 도구를 받아 둔다. 누른 순간에 창을 띄워야 하므로 단추를 누르기 전에 끝나 있어야 한다. */
export function prepareDriveLogin(): Promise<void> {
  if (gsi()) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GSI;
    s.async = true;
    s.onload = () => (gsi() ? resolve() : reject(new DriveError('script')));
    s.onerror = () => { s.remove(); reject(new DriveError(navigator.onLine === false ? 'offline' : 'script')); };
    document.head.appendChild(s);
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

let token: { value: string; until: number } | null = null;
export function driveConnected(now = Date.now()): boolean { return !!token && now < token.until; }
export function forgetDriveToken(): void { token = null; }

/** 구글 로그인 창을 띄운다. 반드시 손가락·마우스로 누른 바로 그 순간에 부른다. */
export function connectDrive(): Promise<void> {
  const g = gsi();
  if (!g) return Promise.reject(new DriveError('script'));
  return new Promise((resolve, reject) => {
    g.initTokenClient({
      client_id: DRIVE_CLIENT_ID,
      scope: SCOPE,
      callback: (r) => {
        if (r.error || !r.access_token) { reject(new DriveError('denied', r.error)); return; }
        // 허가 화면에서 드라이브 권한의 표시를 뺀 채 계속하면 로그인만 되고 목록은 볼 수 없다.
        if (r.scope !== undefined && !r.scope.split(/\s+/).includes(SCOPE)) { reject(new DriveError('denied')); return; }
        token = { value: r.access_token, until: Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60_000 };
        resolve();
      },
      error_callback: (e) => reject(new DriveError(e.type === 'popup_failed_to_open' ? 'popup' : 'closed', e.type)),
    }).requestAccessToken({ prompt: '' });
  });
}

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  if (!driveConnected()) throw new DriveError('expired');
  let r: Response;
  try {
    r = await fetch(url, {
      ...init, cache: 'no-store',
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token!.value}` },
    });
  } catch {
    throw new DriveError(navigator.onLine === false ? 'offline' : 'other');
  }
  if (r.ok) return r;
  if (r.status === 401) { forgetDriveToken(); throw new DriveError('expired'); }
  if (r.status === 404) throw new DriveError('not-found');
  const text = r.status === 403 ? await r.text().catch(() => '') : '';
  if (/accessNotConfigured|SERVICE_DISABLED/.test(text)) throw new DriveError('api-off');
  if (/storageQuotaExceeded/.test(text)) throw new DriveError('full');
  if (/insufficientFilePermissions|cannotModify/.test(text)) throw new DriveError('forbidden');
  if (/insufficient/i.test(text)) { forgetDriveToken(); throw new DriveError('denied'); }
  throw new DriveError('other', `HTTP ${r.status}`);
}

const MIME = ['application/x-hwp', 'application/haansofthwp', 'application/vnd.hancom.hwp', 'application/hwp+zip',
  'application/haansofthwpx', 'application/vnd.hancom.hwpx'];

/** 드라이브 검색식. 이름은 낱말의 앞부분으로 찾으므로 'hwp' 가 .hwp 와 .hwpx 를 모두 찾는다. */
export function driveQuery(words: string): string {
  const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const kinds = [`name contains 'hwp'`, ...MIME.map((m) => `mimeType = ${quote(m)}`)].join(' or ');
  const names = words.trim().split(/\s+/).filter(Boolean).map((w) => ` and name contains ${quote(w)}`).join('');
  return `trashed = false and (${kinds})${names}`;
}

export function isHangulFile(f: DriveFile): boolean {
  return /\.hwpx?$/i.test(f.name.trim()) || MIME.includes(f.mimeType ?? '');
}

/** 한글 문서를 최근에 고친 순서로 가져온다. */
export async function listDriveFiles(words: string, pageToken?: string): Promise<{ files: DriveFile[]; next?: string }> {
  const p = new URLSearchParams({
    q: driveQuery(words), orderBy: 'modifiedTime desc', pageSize: '50',
    fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size)',
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
  });
  if (pageToken) p.set('pageToken', pageToken);
  const data = await (await call(`${API}?${p}`)).json() as { files?: DriveFile[]; nextPageToken?: string };
  return { files: (data.files ?? []).filter(isHangulFile), next: data.nextPageToken };
}

/** 파일 내용을 메모리로 가져온다. 기기에 파일을 만들지 않는다. */
export async function readDriveFile(f: DriveFile): Promise<{ file: File; state: DriveState }> {
  // 상태를 먼저 읽는다. 받는 사이 파일이 바뀌면 저장할 때 「바뀌었음」으로 보여 안전한 쪽으로 틀린다.
  const state = await driveFileState(f.id);
  const blob = await (await call(`${API}/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`)).blob();
  const file = new File([blob], f.name, { lastModified: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now() });
  return { file, state };
}

export interface DriveState {
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  sha256Checksum?: string;
  headRevisionId?: string;
  trashed?: boolean;
  capabilities?: { canEdit?: boolean };
}
const STATE_FIELDS = 'mimeType,size,modifiedTime,sha256Checksum,headRevisionId,trashed,capabilities(canEdit)';

/** 드라이브에 있는 파일의 지금 상태. 그 사이 다른 곳에서 고쳤는지 가리는 데 쓴다. */
export async function driveFileState(id: string): Promise<DriveState> {
  return await (await call(`${API}/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${STATE_FIELDS}`)).json() as DriveState;
}

/** 두 상태의 내용이 같은가. 이름을 바꾸거나 폴더를 옮긴 것은 내용이 같다고 본다. */
export function sameDriveContent(a: DriveState, b: DriveState): boolean {
  if (a.sha256Checksum && b.sha256Checksum) return a.sha256Checksum === b.sha256Checksum;
  if (a.headRevisionId && b.headRevisionId) return a.headRevisionId === b.headRevisionId;
  return !!a.modifiedTime && a.modifiedTime === b.modifiedTime;
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(d, (n) => n.toString(16).padStart(2, '0')).join('');
}

/** 연 파일의 내용을 바꾼다. 이 앱이 드라이브에 쓰는 유일한 길이다. 저장된 내용이 보낸 것과 같은지도 확인한다. */
export async function uploadDriveFile(id: string, blob: Blob, mimeType: string, sha: string): Promise<DriveState> {
  const url = (type: string) => `${UPLOAD}/${encodeURIComponent(id)}?uploadType=${type}&supportsAllDrives=true&fields=${STATE_FIELDS}`;
  let response: Response;
  if (blob.size <= SIMPLE_LIMIT) {
    response = await call(url('media'), { method: 'PATCH', headers: { 'Content-Type': mimeType }, body: blob });
  } else {
    const start = await call(url('resumable'), { method: 'PATCH', headers: { 'X-Upload-Content-Type': mimeType } });
    const session = start.headers.get('Location');
    if (!session || new URL(session).origin !== new URL(UPLOAD).origin) throw new DriveError('other', 'no upload session');
    response = await call(session, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: blob });
  }
  const state = await response.json() as DriveState;
  if (state.sha256Checksum ? state.sha256Checksum !== sha : Number(state.size) !== blob.size) throw new DriveError('damaged');
  return state;
}

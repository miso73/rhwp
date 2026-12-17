/**
 * [#9804 후속] 내 글꼴 — 아이패드에서도 원하는 글꼴로 문서를 그리고 고를 수 있게.
 *
 * iPad 사파리는 기기에 설치한 글꼴을 웹 페이지에 쓰게 하지 않는다. 그래서 글꼴 파일을 앱 저장소
 * (Cache Storage)에 넣어 두고, 시작할 때마다 FontFace 로 등록한다. 등록은 font-loader 의
 * `registerLoadedLocalFontFace` 를 거쳐 "실제 프로그램을 가진 글꼴"로 취급되므로, 문서가 그 이름을
 * 쓰면 대체 글꼴 대신 이 글꼴로 그린다.
 *
 *  - 눈누(무료) 글꼴: 마포마포나루·경기천년제목 Medium 은 인터넷이 될 때 한 번 받아 저장한다.
 *  - 내 글꼴 파일: HY견명조·양재소슬처럼 무료 배포가 아닌 글꼴은 사용자가 가진 .ttf/.otf 파일을
 *    "도구 > 내 글꼴 추가"로 불러온다. 파일은 이 기기의 앱 저장소에만 남고 어디에도 올라가지 않는다.
 *    글꼴 이름은 파일 안의 이름표(name 테이블)에서 한글·영문 이름을 모두 읽어 등록한다.
 */
import { registerLoadedLocalFontFace, unregisterLoadedLocalFontFace } from '../core/font-loader.ts';

const CACHE = 'rhwp-user-fonts';
const META_KEY = 'rhwp-user-fonts';

export interface UserFontMeta {
  /** 저장 키(Cache 경로 끝). */
  id: string;
  /** 등록할 글꼴 이름들(첫 이름이 대표 이름). */
  names: string[];
  source: 'noonnu' | 'file';
  fileName?: string;
}

/** 눈누에서 받는 무료 글꼴. url 은 눈누가 안내하는 웹폰트 주소다. */
const NOONNU_PRESETS: { id: string; names: string[]; url: string }[] = [
  {
    id: 'noonnu-mapo-maponaru',
    names: ['Mapo마포나루', '마포마포나루', 'MapoMapoNaru', 'Mapo 마포나루'],
    url: 'https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2001@1.1/MapoMaponaruA.woff',
  },
  {
    id: 'noonnu-gyeonggi-title-medium',
    names: ['경기천년제목 Medium', '경기천년제목Medium', '경기천년제목M', '경기천년제목 M', 'GyeonggiTitleM', 'Gyeonggi Title Medium'],
    url: 'https://cdn.jsdelivr.net/gh/projectnoonnu/2410-3@1.0/Title_Medium.woff',
  },
];

const registered = new Map<string, FontFace[]>();
/** [fix44] 원래 파일 대신 다시 만든 파일로 등록한 글꼴. */
const rebuiltIds = new Set<string>();
let onChange: (() => void) | null = null;

function cacheUrl(id: string): string {
  return new URL(`__user-fonts/${encodeURIComponent(id)}`, location.href).href;
}

function loadMeta(): UserFontMeta[] {
  try {
    const raw = localStorage.getItem(META_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(m => m && typeof m.id === 'string' && Array.isArray(m.names)) : [];
  } catch {
    return [];
  }
}

function saveMeta(list: UserFontMeta[]): void {
  try { localStorage.setItem(META_KEY, JSON.stringify(list)); } catch { /* 저장 공간 부족 등 */ }
}

/** 등록이 끝난 내 글꼴의 대표 이름들(도구 막대 글꼴 목록에 보탠다). */
export function getUserFontNames(): string[] {
  const names: string[] = [];
  for (const meta of loadMeta()) {
    if (registered.has(meta.id)) names.push(meta.names[0]);
  }
  return names;
}

/** [fix43] 내 글꼴 상태(목록 보기용): 대표 이름, 등록한 이름들, 등록 여부. */
export function describeUserFonts(): { name: string; names: string[]; source: 'noonnu' | 'file'; registered: boolean; rebuilt: boolean; missingFile: boolean; fileName?: string }[] {
  return loadMeta().map((meta) => ({
    name: meta.names[0], names: meta.names, source: meta.source, registered: registered.has(meta.id),
    rebuilt: rebuiltIds.has(meta.id), missingFile: missingFileIds.has(meta.id), fileName: meta.fileName,
  }));
}

/** [fix45] 파일이 사라져 다시 넣어야 하는 내 글꼴 이름들. */
export function getMissingUserFontNames(): string[] {
  return loadMeta().filter((meta) => missingFileIds.has(meta.id)).map((meta) => meta.names[0]);
}

export function getUserFonts(): UserFontMeta[] {
  return loadMeta();
}

async function loadFaces(names: readonly string[], bytes: ArrayBuffer): Promise<FontFace[]> {
  const faces: FontFace[] = [];
  for (const name of names) {
    try {
      const face = new FontFace(name, bytes.slice(0));
      await face.load();
      faces.push(face);
    } catch (e) {
      console.warn('[user-fonts] 등록 실패', name, e);
    }
  }
  return faces;
}

/**
 * [iPad fix44] 등록한 face 로 실제 글자가 그려지는지 본다. 같은 글자를 이 글꼴(뒤에 대체 글꼴)과
 * 대체 글꼴만으로 그려, 두 대체 글꼴 어느 쪽과도 다르면 이 글꼴이 쓰인 것이다. 사파리는 구조가
 * 어긋난 옛 TrueType 을 오류 없이 '불러온 것'으로 두고도 그릴 때는 대체 글꼴을 쓴다.
 */
function faceIsEffective(family: string): boolean {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    const draw = (font: string, text: string) => {
      ctx.clearRect(0, 0, 96, 64);
      ctx.font = font;
      ctx.fillStyle = '#000';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(text, 4, 50);
      return ctx.getImageData(0, 0, 96, 64).data;
    };
    const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      for (let i = 3; i < a.length; i += 4) if (a[i] !== b[i]) return false;
      return true;
    };
    const quoted = `"${family.replace(/["\\]/g, '')}"`;
    for (const text of ['가', 'A']) {
      const mine = draw(`48px ${quoted}, serif`, text);
      const serif = draw('48px serif', text);
      const mine2 = draw(`48px ${quoted}, sans-serif`, text);
      const sans = draw('48px sans-serif', text);
      if (!same(mine, serif) && !same(mine2, sans)) return true;
    }
    return false;
  } catch {
    return true; // 확인할 수 없으면 그대로 쓴다
  }
}

function forceRebuild(): boolean {
  try { return localStorage.getItem('rhwp-user-fonts-force-rebuild') === '1'; } catch { return false; }
}

async function registerBytes(meta: UserFontMeta, bytes: ArrayBuffer): Promise<boolean> {
  let faces = forceRebuild() && meta.source === 'file' ? [] : await loadFaces(meta.names, bytes);
  // 확인 전에 먼저 등록해야 화면 글꼴 고르기(캔버스 font 바꿔 쓰기)가 이 이름을 남긴다.
  for (const face of faces) registerLoadedLocalFontFace(face, false);
  if (meta.source === 'file' && (faces.length === 0 || !faces.some((f) => faceIsEffective(f.family.replace(/^['"]|['"]$/g, ''))))) {
    // [fix44] 원래 파일을 쓸 수 없으면 깨끗하게 다시 만든 파일로 등록한다(다시 만든 파일은 저장해 둔다).
    for (const f of faces) unregisterLoadedLocalFontFace(f);
    try {
      let clean = await readBytes(`${meta.id}#clean`);
      if (!clean) {
        const { rebuildFontForBrowser } = await import('./user-font-rebuild');
        clean = await rebuildFontForBrowser(bytes, meta.names[0]);
        await storeBytes(`${meta.id}#clean`, clean);
      }
      const rebuilt = await loadFaces(meta.names, clean);
      if (rebuilt.length) {
        console.info('[user-fonts] 다시 만든 글꼴로 등록', meta.names[0]);
        faces = rebuilt;
        rebuiltIds.add(meta.id);
      }
    } catch (e) {
      console.warn('[user-fonts] 글꼴 다시 만들기 실패', meta.names[0], e);
    }
  }
  if (faces.length === 0) return false;
  for (const face of faces) registerLoadedLocalFontFace(face, false);
  registered.set(meta.id, faces);
  return true;
}

/**
 * [iPad fix45] 글꼴 파일은 IndexedDB 에 저장한다(Cache 저장소는 보조).
 *
 * iPad 는 저장 공간이 모자라면 Cache 저장소를 '임시 자료'로 보고 지운다. 글꼴 이름표(localStorage)는
 * 남고 파일만 사라져, 내 글꼴 목록에는 있는데 '등록 안 됨'이 되고 매번 다시 넣어야 했다. IndexedDB 는
 * 앱 자료로 보관되며, 처음 저장할 때 지속 저장(navigator.storage.persist)도 요청한다.
 */
const IDB_NAME = 'rhwp-user-fonts';
const IDB_STORE = 'files';
let idbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(IDB_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return idbPromise;
}

async function idbRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, mode);
      const req = run(tx.objectStore(IDB_STORE));
      let value: T | null = null;
      req.onsuccess = () => { value = (req.result ?? null) as T | null; };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch { resolve(null); }
  });
}

let persistAsked = false;
function askPersistentStorage(): void {
  if (persistAsked) return;
  persistAsked = true;
  try { void navigator.storage?.persist?.(); } catch { /* 무시 */ }
}

async function storeBytes(id: string, bytes: ArrayBuffer): Promise<void> {
  askPersistentStorage();
  await idbRequest('readwrite', (store) => store.put(bytes.slice(0), id));
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open(CACHE);
    await cache.put(cacheUrl(id), new Response(bytes, { headers: { 'Content-Type': 'font/sfnt' } }));
  } catch { /* IndexedDB 에 있으면 된다 */ }
}

async function readBytes(id: string): Promise<ArrayBuffer | null> {
  const stored = await idbRequest<ArrayBuffer>('readonly', (store) => store.get(id));
  if (stored && stored.byteLength > 0) return stored;
  if (!('caches' in window)) return null;
  try {
    const cache = await caches.open(CACHE);
    const res = await cache.match(cacheUrl(id));
    if (!res) return null;
    const bytes = await res.arrayBuffer();
    // 예전 판(Cache 에만 저장)의 글꼴은 IndexedDB 로 옮겨 둔다.
    await idbRequest('readwrite', (store) => store.put(bytes.slice(0), id));
    return bytes;
  } catch {
    return null;
  }
}

async function deleteBytes(id: string): Promise<void> {
  await idbRequest('readwrite', (store) => store.delete(id));
  if (!('caches' in window)) return;
  try { await (await caches.open(CACHE)).delete(cacheUrl(id)); } catch { /* 무시 */ }
}

/** [fix45] 이름표는 있는데 글꼴 파일이 사라진 내 글꼴(다시 넣어야 함). */
const missingFileIds = new Set<string>();

/**
 * [iPad fix39] 글꼴 이름으로 내 글꼴 파일 바이트를 찾는다(PDF 에 글꼴을 실을 때 쓴다).
 * 등록한 이름 가운데 하나와 같으면(대소문자·빈칸 무시) 그 파일을 돌려준다.
 */
export function hasUserFontNamed(family: string): boolean {
  const norm = (v: string) => v.normalize('NFC').replace(/^['"]|['"]$/g, '').replace(/\s+/g, '').toLowerCase();
  const want = norm(family);
  return loadMeta().some((meta) => meta.names.some((n) => norm(n) === want));
}

export async function getUserFontBytes(family: string): Promise<ArrayBuffer | null> {
  // [fix41] 문서·화면은 '경기천년제목 Medium'·'경기천년제목Medium'처럼 빈칸을 달리 쓰기도 한다.
  const norm = (v: string) => v.normalize('NFC').replace(/^['"]|['"]$/g, '').replace(/\s+/g, '').toLowerCase();
  const want = norm(family);
  for (const meta of loadMeta()) {
    if (!meta.names.some((n) => norm(n) === want)) continue;
    try {
      const bytes = await readBytes(meta.id);
      if (bytes) return bytes;
    } catch { /* 저장소를 못 읽으면 다음 후보 */ }
  }
  return null;
}

function upsertMeta(meta: UserFontMeta): void {
  const list = loadMeta().filter(m => m.id !== meta.id);
  list.push(meta);
  saveMeta(list);
}

/** 눈누 기본 글꼴을 (없으면) 받아 저장하고 등록한다. */
async function ensurePresets(): Promise<number> {
  let added = 0;
  for (const preset of NOONNU_PRESETS) {
    if (registered.has(preset.id)) continue;
    let bytes = await readBytes(preset.id);
    if (!bytes) {
      if (!navigator.onLine) continue;
      try {
        const res = await fetch(preset.url, { mode: 'cors' });
        if (!res.ok) continue;
        bytes = await res.arrayBuffer();
        await storeBytes(preset.id, bytes);
      } catch {
        continue;
      }
    }
    const meta: UserFontMeta = { id: preset.id, names: preset.names, source: 'noonnu' };
    upsertMeta(meta);
    if (await registerBytes(meta, bytes)) added++;
  }
  return added;
}

/** 저장해 둔 내 글꼴 파일을 모두 등록한다. */
async function restoreFiles(): Promise<number> {
  let added = 0;
  for (const meta of loadMeta()) {
    if (meta.source !== 'file' || registered.has(meta.id)) continue;
    const bytes = await readBytes(meta.id);
    if (!bytes) { missingFileIds.add(meta.id); continue; }
    missingFileIds.delete(meta.id);
    // [fix43] 이름 읽기를 고쳤으니 저장해 둔 파일에서 이름을 다시 읽어 보탠다(다시 넣지 않아도 되게).
    const names = fontAliasNames([...readFontNames(bytes), ...meta.names], meta.fileName);
    if (names.join("\n") !== meta.names.join("\n")) {
      meta.names = names;
      upsertMeta(meta);
    }
    if (await registerBytes(meta, bytes)) added++;
  }
  return added;
}

// ── 글꼴 파일의 이름표(name 테이블) 읽기 ──

function utf16be(view: DataView, off: number, len: number): string {
  let s = '';
  for (let i = 0; i + 1 < len; i += 2) s += String.fromCharCode(view.getUint16(off + i));
  return s;
}

/**
 * [iPad fix43] 옛 한글 글꼴(양재·한양 등 1990년대 TrueType)은 한글 이름을 유니코드가 아니라
 * 완성형(KS C 5601, EUC-KR)으로 적어 둔다: Windows 완성형(3,5)·Mac 한국어(1,3). 예전에는 이
 * 이름을 읽지 못해 영문 이름으로만 등록했고, 문서가 '양재소슬체S'라고 부르면 찾지 못했다.
 * 바이트 그대로와 16비트 단위(0x00XX = 영문 한 바이트) 두 가지로 풀어 깨진 글자가 적은 쪽을 쓴다.
 */
function eucKr(view: DataView, off: number, len: number): string {
  let decoder: TextDecoder;
  try { decoder = new TextDecoder('euc-kr'); } catch { return ''; }
  const raw = new Uint8Array(view.buffer, view.byteOffset + off, len);
  const packed: number[] = [];
  for (let i = 0; i + 1 < len; i += 2) {
    const hi = raw[i];
    const lo = raw[i + 1];
    if (hi === 0) packed.push(lo); else packed.push(hi, lo);
  }
  const candidates = [decoder.decode(raw), decoder.decode(new Uint8Array(packed))]
    .map((text) => text.replace(/\0/g, '').trim());
  const bad = (text: string) => (text.match(/[\ufffd\u0000-\u001f]/g) ?? []).length;
  candidates.sort((a, b) => bad(a) - bad(b));
  return bad(candidates[0]) === 0 ? candidates[0] : '';
}

function macRoman(view: DataView, off: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(off + i));
  return s;
}

/** sfnt(TTF/OTF/TTC 첫 글꼴)의 글꼴 이름들. 한글 이름을 앞에 둔다. 읽을 수 없으면 빈 배열. */
export function readFontNames(bytes: ArrayBuffer): string[] {
  try {
    const view = new DataView(bytes);
    let base = 0;
    const tag = view.getUint32(0);
    if (tag === 0x74746366 /* ttcf */) base = view.getUint32(12);
    else if (tag !== 0x00010000 && tag !== 0x4f54544f /* OTTO */ && tag !== 0x74727565 /* true */) return [];
    const numTables = view.getUint16(base + 4);
    let nameOff = -1;
    for (let i = 0; i < numTables; i++) {
      const rec = base + 12 + i * 16;
      if (view.getUint32(rec) === 0x6e616d65 /* name */) { nameOff = view.getUint32(rec + 8); break; }
    }
    if (nameOff < 0) return [];
    const count = view.getUint16(nameOff + 2);
    const strOff = nameOff + view.getUint16(nameOff + 4);
    const ko: string[] = [];
    const en: string[] = [];
    // 1=family, 4=full name, 16=typographic family
    for (const wanted of [1, 4, 16]) {
      for (let i = 0; i < count; i++) {
        const r = nameOff + 6 + i * 12;
        const platform = view.getUint16(r);
        const encoding = view.getUint16(r + 2);
        const lang = view.getUint16(r + 4);
        const nameId = view.getUint16(r + 6);
        if (nameId !== wanted) continue;
        const len = view.getUint16(r + 8);
        const off = strOff + view.getUint16(r + 10);
        let text = '';
        if (platform === 3 && encoding === 5) text = eucKr(view, off, len);
        else if (platform === 1 && encoding === 3) text = eucKr(view, off, len);
        else if (platform === 3 || platform === 0) text = utf16be(view, off, len);
        else if (platform === 1 && lang === 0) text = macRoman(view, off, len);
        text = text.replace(/\0/g, '').trim();
        if (!text || /[\ufffd]/.test(text)) continue;
        const hasHangul = /[\u3131-\u318e\uac00-\ud7a3]/.test(text);
        const target = hasHangul || (platform === 3 && lang === 0x0412) ? ko : en;
        if (!target.includes(text)) target.push(text);
      }
    }
    return [...new Set([...ko, ...en])];
  } catch {
    return [];
  }
}

/**
 * [iPad fix43] 등록할 이름 목록: 이름표의 이름 + 빈칸 없앤 이름 + (사용자 파일이면) 파일 이름.
 * 한글 문서는 '양재 소슬체S'·'양재소슬체S'처럼 빈칸을 달리 적기도 하고, 이름표를 읽지 못하는
 * 글꼴도 파일 이름은 대개 글꼴 이름이다.
 */
export function fontAliasNames(tableNames: readonly string[], fileName?: string): string[] {
  const out: string[] = [];
  const push = (name: string | undefined) => {
    const v = (name ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  for (const name of tableNames) push(name);
  for (const name of tableNames) push(name.replace(/\s+/g, ''));
  if (fileName) {
    const stem = fileName.replace(/\.[^.]+$/, '');
    push(stem);
    push(stem.replace(/\s+/g, ''));
  }
  return out;
}

/** 고른 글꼴 파일들을 저장·등록한다. 등록한 대표 이름 목록을 돌려준다. */
export async function addFontFiles(files: FileList | File[]): Promise<{ added: string[]; failed: string[] }> {
  const added: string[] = [];
  const failed: string[] = [];
  for (const file of Array.from(files)) {
    try {
      const bytes = await file.arrayBuffer();
      const names = fontAliasNames(readFontNames(bytes), file.name);
      if (names.length === 0) { failed.push(file.name); continue; }
      const id = `file-${names[0]}`;
      const meta: UserFontMeta = { id, names, source: 'file', fileName: file.name };
      registered.delete(id);
      missingFileIds.delete(id);
      await deleteBytes(`${id}#clean`);
      if (!await registerBytes(meta, bytes)) { failed.push(file.name); continue; }
      await storeBytes(id, bytes);
      upsertMeta(meta);
      added.push(names[0]);
    } catch {
      failed.push(file.name);
    }
  }
  if (added.length) onChange?.();
  return { added, failed };
}

export async function removeUserFont(id: string): Promise<void> {
  for (const face of registered.get(id) ?? []) unregisterLoadedLocalFontFace(face);
  registered.delete(id);
  saveMeta(loadMeta().filter(m => m.id !== id));
  missingFileIds.delete(id);
  await deleteBytes(id);
  await deleteBytes(`${id}#clean`);
  onChange?.();
}

/** 시작할 때 한 번: 저장된 글꼴을 등록하고, 인터넷이 되면 눈누 기본 글꼴을 받아 둔다. */
export async function installUserFonts(changed: () => void): Promise<void> {
  onChange = changed;
  const restored = await restoreFiles();
  const presets = await ensurePresets();
  if (restored + presets > 0) changed();
  // 처음엔 오프라인이었다가 나중에 연결되면 그때 받는다.
  window.addEventListener('online', () => {
    void ensurePresets().then(n => { if (n > 0) changed(); });
  });
}

/** 파일 고르기 창을 띄워 글꼴 파일을 추가한다(도구 메뉴에서 호출). */
export function pickFontFiles(done: (result: { added: string[]; failed: string[] }) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.ttf,.otf,.ttc,.woff,.woff2,font/ttf,font/otf';
  input.style.display = 'none';
  input.addEventListener('change', () => {
    const files = input.files;
    input.remove();
    if (!files || files.length === 0) return;
    void addFontFiles(files).then(done);
  });
  document.body.appendChild(input);
  input.click();
}

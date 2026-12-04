/**
 * [#9804 후속] 한글 매크로(.msr) 불러오기·등록·실행.
 *
 *  - 도구 > 매크로…: 등록한 매크로 목록, 단축키 바꾸기, 실행, 지우기, "매크로 파일 불러오기"
 *  - 단축키: 한글과 같은 Alt+1…Alt+0, Alt+-, Alt+Shift+1… (iPad 매직 키보드는 Option 키)
 *  - 매크로는 이 기기 저장소(localStorage)에 남는다.
 */
import { parseMsr, slotFromKeyEvent, slotLabel } from './msr';
import { compileMacro } from './interpreter';
import { runMacro, type MacroHost } from './runner';

const STORE_KEY = 'rhwp-macros';

export interface StoredMacro {
  id: string;
  name: string;
  description: string;
  slot: number;
  script: string;
}

export function loadMacros(): StoredMacro[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(list) ? list.filter(m => m && typeof m.script === 'string') : [];
  } catch {
    return [];
  }
}

function saveMacros(list: StoredMacro[]): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(list));
}

/** 매크로를 등록한다. 같은 이름은 바꾸고, 같은 단축키를 쓰던 다른 매크로는 단축키를 뗀다. */
export function addMacro(m: Omit<StoredMacro, 'id'>): StoredMacro {
  const list = loadMacros().filter(x => x.name !== m.name);
  if (m.slot >= 0) for (const x of list) if (x.slot === m.slot) x.slot = -1;
  const stored: StoredMacro = { ...m, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` };
  list.push(stored);
  saveMacros(list);
  return stored;
}

function setSlot(id: string, slot: number): void {
  const list = loadMacros();
  for (const x of list) {
    if (x.id === id) x.slot = slot;
    else if (slot >= 0 && x.slot === slot) x.slot = -1;
  }
  saveMacros(list);
}

function removeMacro(id: string): void {
  saveMacros(loadMacros().filter(x => x.id !== id));
}

let host: MacroHost | null = null;
let swallowUntil = 0;
let notify: (text: string, ms?: number) => void = () => {};

export function runStoredMacro(m: StoredMacro): void {
  if (!host) return;
  const compiled = compileMacro(m.script);
  const result = runMacro(compiled.ops, host);
  const skipped = [...compiled.unsupported, ...result.skipped];
  let text = `매크로 '${m.name}' 실행`;
  if (result.replaced) text += ` — ${result.replaced}곳 바꿈`;
  if (skipped.length) text += ` (지원하지 않는 ${skipped.length}개 건너뜀: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ' …' : ''})`;
  notify(text, skipped.length ? 6000 : 2500);
}

// ── 대화 상자 ──

const SLOT_OPTIONS = Array.from({ length: 22 }, (_, i) => i);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, css = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (css) e.style.cssText = css;
  if (text) e.textContent = text;
  return e;
}

const BTN = 'padding:7px 12px;border:1px solid #b8bcc6;border-radius:6px;background:#fff;font:14px system-ui,sans-serif;cursor:pointer;min-height:36px;';

export function openMacroDialog(): void {
  document.getElementById('rhwp-macro-dialog')?.remove();
  const back = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.28);z-index:10002;display:flex;align-items:flex-start;justify-content:center;padding-top:70px;');
  back.id = 'rhwp-macro-dialog';
  const box = el('div', 'background:#fff;color:#222;border-radius:10px;box-shadow:0 6px 28px rgba(0,0,0,.3);width:min(560px,94vw);max-height:80vh;display:flex;flex-direction:column;font:14px system-ui,-apple-system,sans-serif;');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', '매크로');
  const head = el('div', 'padding:12px 16px;border-bottom:1px solid #e3e5ea;font-weight:600;font-size:16px;', '매크로');
  const list = el('div', 'overflow:auto;padding:6px 10px;flex:1;min-height:120px;');
  const foot = el('div', 'display:flex;gap:8px;justify-content:space-between;padding:10px 12px;border-top:1px solid #e3e5ea;flex-wrap:wrap;');
  const importBtn = el('button', BTN + 'background:#1463ff;color:#fff;border-color:#1463ff;', '매크로 파일 불러오기(.msr)');
  const closeBtn = el('button', BTN, '닫기');
  foot.append(importBtn, closeBtn);
  box.append(head, list, foot);
  back.appendChild(box);

  const close = () => back.remove();
  closeBtn.onclick = close;
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });

  const render = () => {
    list.replaceChildren();
    const macros = loadMacros().sort((a, b) => (a.slot < 0 ? 99 : a.slot) - (b.slot < 0 ? 99 : b.slot) || a.name.localeCompare(b.name));
    if (macros.length === 0) {
      list.appendChild(el('div', 'padding:18px 8px;color:#666;line-height:1.6;',
        '등록한 매크로가 없습니다. 한글에서 쓰던 매크로 파일(.msr)을 불러오면 한글과 같은 단축키(Alt+5 등, iPad 키보드는 Option+5)로 실행할 수 있습니다.'));
      return;
    }
    for (const m of macros) {
      const row = el('div', 'display:flex;align-items:center;gap:8px;padding:8px 4px;border-bottom:1px solid #f0f1f4;');
      const info = el('div', 'flex:1;min-width:0;');
      info.append(el('div', 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', m.name));
      if (m.description) info.append(el('div', 'color:#777;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', m.description));
      const sel = el('select', 'font:13px system-ui;padding:4px;border-radius:5px;min-height:32px;');
      sel.setAttribute('aria-label', `${m.name} 단축키`);
      const none = el('option', '', '단축키 없음');
      none.value = '-1';
      sel.appendChild(none);
      for (const s of SLOT_OPTIONS) {
        const o = el('option', '', slotLabel(s));
        o.value = String(s);
        sel.appendChild(o);
      }
      sel.value = String(m.slot);
      sel.onchange = () => { setSlot(m.id, Number(sel.value)); render(); };
      const run = el('button', BTN + 'padding:6px 10px;', '실행');
      run.onclick = () => { close(); setTimeout(() => runStoredMacro(m), 30); };
      const del = el('button', BTN + 'padding:6px 10px;color:#c33;', '지우기');
      del.onclick = () => { if (confirm(`매크로 '${m.name}'을(를) 지울까요?`)) { removeMacro(m.id); render(); } };
      row.append(info, sel, run, del);
      list.appendChild(row);
    }
  };

  importBtn.onclick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.msr';
    input.style.display = 'none';
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      input.remove();
      const ok: string[] = [];
      const bad: string[] = [];
      for (const f of files) {
        try {
          const parsed = parseMsr(await f.arrayBuffer(), f.name);
          addMacro(parsed);
          ok.push(parsed.slot >= 0 ? `${parsed.name}(${slotLabel(parsed.slot)})` : parsed.name);
        } catch {
          bad.push(f.name);
        }
      }
      render();
      notify(`${ok.length ? `불러옴: ${ok.join(', ')}` : ''}${bad.length ? ` 읽지 못함: ${bad.join(', ')}` : ''}`, 5000);
    };
    document.body.appendChild(input);
    input.click();
  };

  render();
  document.body.appendChild(back);
}

function addMenuItem(): void {
  const dropdown = document.querySelector('.menu-item[data-menu="tool"] .menu-dropdown');
  if (!dropdown || dropdown.querySelector('#rhwp-macro-item')) return;
  const item = document.createElement('div');
  item.className = 'md-item';
  item.id = 'rhwp-macro-item';
  item.innerHTML = '<span class="md-icon"></span><span class="md-label">매크로…</span>';
  item.addEventListener('click', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    openMacroDialog();
  });
  dropdown.insertBefore(item, dropdown.firstChild);
}

/** 매크로 기능을 켠다. host 는 편집기에 실제로 적용하는 방법, toast 는 짧은 알림. */
export function installMacros(h: MacroHost, toast: (text: string, ms?: number) => void): void {
  host = h;
  notify = toast;
  addMenuItem();
  // 단축키는 편집 입력칸보다 먼저 받아 글자(Option+5 → ∞ 등)가 들어가지 않게 막는다.
  window.addEventListener('keydown', (e) => {
    const slot = slotFromKeyEvent(e);
    if (slot < 0) return;
    if (document.getElementById('rhwp-macro-dialog')) return;
    const m = loadMacros().find(x => x.slot === slot);
    if (!m) return;
    e.preventDefault();
    e.stopPropagation();
    swallowUntil = Date.now() + 120;
    runStoredMacro(m);
  }, true);
  // iPad 키보드는 keydown 을 막아도 Option+숫자 글자(∞ 등)를 입력 이벤트로 넣을 수 있어 함께 막는다.
  window.addEventListener('beforeinput', (e) => {
    if (Date.now() < swallowUntil) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

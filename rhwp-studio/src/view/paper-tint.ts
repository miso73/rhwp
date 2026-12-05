/**
 * 편집 용지 색 (보기 > 테마 > 용지 색)
 *
 * 밤에 흰 용지가 눈부시지 않도록 화면에서만 용지를 옅은 미색·회색으로 보이게 한다.
 * 문서 자체(저장되는 용지·배경색)는 바꾸지 않는다.
 *
 * 방식: 편집 화면(스크롤 영역)과 참고 창 위에 `mix-blend-mode: multiply` 덮개를 한 장 얹는다.
 * 곱하기 합성이라 흰 용지는 정확히 지정한 옅은 색이 되고, 검은 글자는 그대로 검고,
 * 색 글자는 채도가 거의 그대로 남는다(각 채널이 4~10% 정도만 어두워짐). 그래서 글자에
 * 색을 입혀도 색이 이상하게 바뀌어 보이지 않는다. 덮개는 GPU 합성 한 장이라 스크롤에
 * 부담이 없고, 렌더러(캔버스/CanvasKit)와 무관하게 똑같이 보인다.
 */

export type PaperTint = 'white' | 'ivory' | 'gray';

/** 곱하기 합성용 색. 너무 진하면 색 글자가 탁해지므로 밝기 6~9% 정도만 낮춘다. */
export const PAPER_TINT_COLORS: Record<Exclude<PaperTint, 'white'>, string> = {
  // 미색: 전자책 '세피아'보다 훨씬 옅은 아이보리 (R 96.5%, G 94%, B 88%)
  ivory: '#f6f0e0',
  // 옅은 회색: 색상 치우침 없이 밝기만 약 8% 낮춤
  gray: '#ebebe9',
};

const STORAGE_KEY = 'rhwp-paper-tint';
const OVERLAY_ID = 'rhwp-paper-tint';
const STYLE_ID = 'rhwp-paper-tint-style';

const CSS = `
#${OVERLAY_ID} {
  grid-column: 2; grid-row: 2;
  position: relative; z-index: 6;
  pointer-events: none;
  mix-blend-mode: multiply;
  background: var(--rhwp-paper-tint, transparent);
  display: none;
}
html[data-paper-tint] #${OVERLAY_ID} { display: block; }
#rhwp-ref-pane .rp-tint {
  position: absolute; inset: 0; pointer-events: none;
  mix-blend-mode: multiply; background: var(--rhwp-paper-tint, transparent);
  display: none;
}
html[data-paper-tint] #rhwp-ref-pane .rp-tint { display: block; }
`;

function isPaperTint(v: unknown): v is PaperTint {
  return v === 'white' || v === 'ivory' || v === 'gray';
}

export function getPaperTint(): PaperTint {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (isPaperTint(v)) return v;
  } catch { /* 저장소 사용 불가 */ }
  return 'white';
}

function ensureDom(): void {
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  if (!document.getElementById(OVERLAY_ID)) {
    const area = document.getElementById('editor-area');
    if (area) {
      const overlay = document.createElement('div');
      overlay.id = OVERLAY_ID;
      overlay.setAttribute('aria-hidden', 'true');
      area.appendChild(overlay);
    }
  }
}

export function syncPaperTintMenu(tint: PaperTint = getPaperTint()): void {
  for (const item of document.querySelectorAll<HTMLElement>('[data-paper-tint-choice]')) {
    const active = item.dataset.paperTintChoice === tint;
    item.classList.toggle('active', active);
    item.setAttribute('aria-checked', String(active));
  }
}

export function applyPaperTint(tint: PaperTint = getPaperTint()): void {
  ensureDom();
  const root = document.documentElement;
  if (tint === 'white') {
    delete root.dataset.paperTint;
    root.style.removeProperty('--rhwp-paper-tint');
  } else {
    root.dataset.paperTint = tint;
    root.style.setProperty('--rhwp-paper-tint', PAPER_TINT_COLORS[tint]);
  }
  syncPaperTintMenu(tint);
}

export function setPaperTint(tint: PaperTint): void {
  try { localStorage.setItem(STORAGE_KEY, tint); } catch { /* 저장소 사용 불가 */ }
  applyPaperTint(tint);
}

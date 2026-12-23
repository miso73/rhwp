/**
 * 어떤 태블릿에서 도는지 — 아이패드 처리와 갤럭시탭(안드로이드) 처리를 가르는 한 곳.
 *
 * 표식은 public/ios-init.js 가 첫 화면 전에 <html> 에 붙인다. 두 표식은 함께 붙지 않는다.
 *   rhwp-ios     : iPad·iPhone (판별 조건은 예전 그대로)
 *   rhwp-android : 안드로이드(갤럭시탭 등) — 크롬 「데스크톱 사이트」로 열었을 때 포함
 *
 * 입력 방식이 서로 다르다: 아이패드는 거울 입력칸과의 차이로, 안드로이드는 조합 이벤트로 한글을
 * 받는다. 그러므로 입력 경로(_isIOS)는 안드로이드에서 켜지 않는다. 화면 높이·손가락 끌기·붙이기처럼
 * 둘 다에 필요한 것만 isTouchApp() 으로 함께 쓴다.
 */
function hasMark(name: string): boolean {
  return typeof document !== 'undefined' && !!document.documentElement?.classList?.contains(name);
}

export function isIosApp(): boolean { return hasMark('rhwp-ios'); }

export function isAndroidApp(): boolean { return hasMark('rhwp-android'); }

/** 아이패드 또는 갤럭시탭 */
export function isTouchApp(): boolean { return isIosApp() || isAndroidApp(); }

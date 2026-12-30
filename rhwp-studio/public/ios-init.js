/*
 * [#9804 후속] iPad/iPhone 표시 보정 — 번들 전에 동기 실행해 첫 화면부터 적용한다.
 * (수정판 0.9.3-ipadfix61, 2026-12-30 배포)
 *
 * iPadOS 26 이후 홈 화면 웹 앱·사파리는 화면 맨 위(상태 막대 아래)에 시스템의
 * '스크롤 가장자리 흐림' 효과를 덮어, 그 자리에 있던 메뉴 막대 글자가 흐리게 보인다.
 * iOS 에서는 앱 위쪽에 빈 띠를 두어 메뉴 막대를 흐림 영역 아래로 내린다.
 *
 * 띠 높이는 기본 30px. 기기마다 다르면 주소 뒤에 ?topgap=40 처럼 붙여 한 번 열면
 * 그 값이 기억된다(?topgap=0 이면 띠 없음, ?topgap=reset 이면 기본값으로).
 */
(function () {
  try {
    var ua = navigator.userAgent || '';
    var isIOS = /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var root = document.documentElement;
    if (!isIOS) {
      // [갤럭시탭 fix49] 안드로이드는 따로 표시한다(아이패드 표시와 함께 붙지 않는다).
      // 크롬 「데스크톱 사이트」로 열면 UA 에 Android 가 없으므로 ARM 리눅스 + 손가락 화면으로도 본다.
      var uaData = navigator.userAgentData;
      var isAndroid = /Android/i.test(ua) || !!(uaData && uaData.platform === 'Android') ||
        (!/CrOS/.test(ua) && /^Linux (arm|aarch)/i.test(navigator.platform || '') && navigator.maxTouchPoints > 1);
      if (isAndroid) root.classList.add('rhwp-android');
      return;
    }
    root.classList.add('rhwp-ios');
    var standalone = window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (standalone) root.classList.add('rhwp-standalone');

    var KEY = 'rhwp-ios-top-gap';
    var gap = 30;
    try {
      var q = new URLSearchParams(location.search).get('topgap');
      if (q === 'reset') localStorage.removeItem(KEY);
      else if (q !== null && /^\d{1,3}$/.test(q)) localStorage.setItem(KEY, q);
      var saved = localStorage.getItem(KEY);
      if (saved !== null && /^\d{1,3}$/.test(saved)) gap = parseInt(saved, 10);
    } catch (e) { /* 저장소를 쓸 수 없으면 기본값 */ }
    root.style.setProperty('--rhwp-ios-top-gap', gap + 'px');
  } catch (e) { /* 보정 실패는 무시 — 기본 화면 유지 */ }
})();

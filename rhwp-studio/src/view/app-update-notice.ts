/**
 * iPad 수정판: 새 수정판 알림.
 *
 * 앱은 오프라인으로도 쓰도록 서비스 워커가 앱 파일을 저장해 두고 쓴다. 새 수정판이 올라오면
 * 서비스 워커가 뒤에서 새 파일을 받아 바로 넘겨받지만(autoUpdate), 이미 열린 화면은 옛 파일로
 * 돌고 있어 앱을 닫았다 다시 열어야 새 수정판이 보였다. 홈 화면 앱에는 당겨서 새로 고침도 없다.
 *
 * - 앱을 열 때와 앱으로 돌아올 때(10분에 한 번) 새 수정판이 있는지 확인한다.
 * - 새 수정판이 넘겨받으면 「새 수정판이 준비되었습니다 — 지금 적용」 알림을 띄운다.
 * - 「지금 적용」은 저장하지 않은 문서가 있으면 먼저 저장 여부를 묻고 화면을 다시 불러온다.
 */
import { showToast } from '@/ui/toast';

interface UpdateHost {
  /** 저장 안 된 문서가 있으면 저장·버리기·취소를 묻는다. 계속해도 되면 true. */
  confirmLeave(): Promise<boolean>;
}

const CHECK_INTERVAL_MS = 10 * 60 * 1000;

export function installAppUpdateNotice(host: UpdateHost): void {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  // 처음 설치(이전 관리자 없음)는 새 수정판이 아니다.
  let hadController = !!sw.controller;
  let shown = false;
  let lastCheck = 0;

  const check = async () => {
    const now = Date.now();
    if (now - lastCheck < CHECK_INTERVAL_MS) return;
    lastCheck = now;
    try {
      const reg = await sw.getRegistration();
      await reg?.update();
    } catch { /* 오프라인 등 — 다음에 다시 */ }
  };

  const announce = () => {
    if (shown) return;
    shown = true;
    showToast({
      message: '새 수정판이 준비되었습니다.\n「지금 적용」을 누르면 새 수정판으로 다시 엽니다.',
      durationMs: 0,
      action: {
        label: '지금 적용',
        onClick: () => {
          void (async () => {
            if (!await host.confirmLeave()) { shown = false; return; }
            location.reload();
          })();
        },
      },
    });
  };

  sw.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    announce();
  });

  // 새 서비스 워커가 설치를 마치고 기다리는 중이면(넘겨받기 전) 그것도 알린다.
  void sw.getRegistration().then((reg) => {
    if (!reg) return;
    if (reg.waiting && sw.controller) announce();
    reg.addEventListener('updatefound', () => {
      const next = reg.installing;
      next?.addEventListener('statechange', () => {
        if (next.state === 'installed' && sw.controller) {
          // autoUpdate 는 곧바로 넘겨받으므로 controllerchange 에서 알린다. 넘겨받지 않으면 여기서 알린다.
          setTimeout(() => { if (reg.waiting === next) announce(); }, 3000);
        }
      });
    });
  }).catch(() => undefined);

  window.addEventListener('load', () => { setTimeout(() => { void check(); }, 4000); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
}

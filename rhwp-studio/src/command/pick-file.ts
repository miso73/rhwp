/**
 * [iPad fix36] 파일 고르기 창을 열고, 고른 첫 파일을 넘긴다.
 *
 * 문서에 붙이지 않은 `<input type=file>` 은 iPadOS 사파리에서 사진 고르기 창이 떠 있는 동안
 * 정리되어 버릴 수 있다. 그러면 사진을 골라도 change 가 오지 않아 아무 일도 일어나지 않는다
 * (실기 2026-12-13: 그림 넣기에서 사진을 골랐는데 배치 안내도, 오류도 없이 끝남).
 * 고르는 동안 입력칸을 문서에 붙여 두고, change·input 중 먼저 온 쪽으로 한 번만 처리한다.
 */
export function pickFile(accept: string, onPicked: (file: File) => void | Promise<void>): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
  input.setAttribute('aria-hidden', 'true');
  input.tabIndex = -1;
  let handled = false;
  const finish = () => {
    if (handled) return;
    const file = input.files?.[0];
    if (!file) return;
    handled = true;
    input.remove();
    void onPicked(file);
  };
  input.addEventListener('change', finish);
  input.addEventListener('input', finish);
  input.addEventListener('cancel', () => input.remove());
  document.body.appendChild(input);
  input.click();
}

/** 그림 파일을 읽어 원본 크기를 잰다. 브라우저가 응답하지 않으면 시간 제한으로 실패한다. */
export function measureImageFile(file: Blob, timeoutMs = 20000): Promise<{ naturalWidth: number; naturalHeight: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    const done = (fn: () => void) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new Error('그림을 읽는 데 너무 오래 걸립니다.'))), timeoutMs);
    img.onload = () => done(() => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) reject(new Error('이미지 크기를 확인할 수 없습니다.'));
      else resolve({ naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight });
    });
    img.onerror = () => done(() => reject(new Error('브라우저가 이 이미지 파일을 읽지 못했습니다.')));
    img.src = url;
  });
}

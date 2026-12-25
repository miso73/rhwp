/**
 * [수정판 fix51] iPad: 화면 키보드가 뜬 채 화면을 돌렸을 때의 높이 바로잡기.
 *
 * iPadOS 는 키보드가 떠 있는 동안 화면을 돌리면 visualViewport.height 를 실제보다 훨씬 작게 알려 주고,
 * 다시 돌리거나 키보드를 줄여도 틀린 값이 남는다(실기기: 세로 854 → 417, 가로 405 → 198). 그 값으로
 * 화면을 맞추면 「끌어서 이동」 막대가 위로 올라와 문서를 가린다.
 *
 *  1. 돌린 직후 키보드가 떠 있으면 편집 칸 초점을 한 번 놓아 키보드를 내린다(막대의 ⌄ 단추와 같은 동작).
 *     키보드가 다시 뜰 때 iPad 가 높이를 새로 잰다. 문서를 누르면 이어서 쓸 수 있다.
 *  2. 그래도 키보드로는 나올 수 없을 만큼 작은 값이 오면 쓸 수 있는 최소 높이까지만 줄인다.
 *
 * 하드웨어 키보드를 쓸 때는 화면 키보드가 없으므로 어느 쪽도 일어나지 않는다. 갤럭시탭에서는 쓰지 않는다.
 */

/** 돌린 뒤 이 시간 안에 화면 키보드가 떠 있는 것으로 보이면 한 번 내린다. */
export const ROTATE_SETTLE_MS = 1000;

export class RotationWatch {
  private width: number;
  private until = 0;

  constructor(width: number) { this.width = width; }

  /** 화면 폭이 바뀌었으면(돌림·창 크기 바꿈) 잠시 지켜본다. 키보드는 폭을 바꾸지 않는다. */
  observe(width: number, now: number): void {
    if (width === this.width) return;
    this.width = width;
    this.until = now + ROTATE_SETTLE_MS;
  }

  /** 지금 키보드를 내려야 하는가. 한 번 돌릴 때 한 번만 true. */
  shouldDismiss(keyboardUp: boolean, editing: boolean, now: number): boolean {
    if (now >= this.until || !keyboardUp || !editing) return false;
    this.until = 0;
    return true;
  }
}

/**
 * 키보드가 떠 있을 때 믿을 수 있는 최소 높이. iPad 키보드는 가로에서 화면의 약 절반, 세로에서 약 3할을 쓴다.
 * 창이 화면 전체 높이가 아니면(창 모드) 키보드가 창을 얼마든지 가릴 수 있으므로 손대지 않는다.
 */
export function plausibleHeight(reported: number, full: number, screenHeight: number, landscape: boolean): number {
  if (full < screenHeight * 0.85) return reported;
  return Math.max(reported, Math.round(full * (landscape ? 0.42 : 0.55)));
}

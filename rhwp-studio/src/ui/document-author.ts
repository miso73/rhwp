/**
 * [iPad fix34] 예전 수정판은 새 문서를 HWPX 로 저장할 때 지은이 칸에 프로그램 이름 「rhwp」를
 * 넣었다. 그것은 사람이 쓴 지은이가 아니므로 빈 칸으로 보여 준다(확인하면 비운 값이 저장된다).
 */
export function displayedAuthor(author: string | undefined | null): string {
  const value = author ?? '';
  return value.trim().toLowerCase() === 'rhwp' ? '' : value;
}

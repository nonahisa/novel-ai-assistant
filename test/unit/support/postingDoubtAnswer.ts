/**
 * 投稿の前の確かめ（1.34.1。設計書6.68.3 の7）に「まだ出していない」と答える。
 *
 * 記録が無いサイトでは「どの話まで投稿済みですか」、記録から言えない話では「もう出していますか」が、
 * 投稿ページを開く前に出る。確かめそのものを見ない試験は、選ぶ窓の台の頭でこれを通す。
 * note・なろうの画面を開く前の、ヘルパーの案内の窓（T0105）は［開く］で通す。
 *
 * @returns 確かめの窓でなければ undefined（いつもの答えへ進む）
 */
export function answerNotPostedYet<T>(items: readonly T[]): T | undefined {
  return items.find((item) => {
    const { upto, answer, button } = item as { upto?: number; answer?: string; button?: string };
    return upto === 0 || answer === "notYet" || button === "開く";
  });
}

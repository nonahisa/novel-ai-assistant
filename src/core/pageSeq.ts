/**
 * 画面の便の番号を、**画面だけが読み込み直しても数え続ける**（設計書6.25.9。2026-12-27）。
 *
 * 画面は便の番号を1から付け、読み込み直すとまた1から始める。本体の側の「何番まで
 * 裁き終えたか」「何番まで当て終えたか」は同じパネルのまま残るので、そのまま比べると
 * 新しい画面の便がどれも「もう済んだ」に見える。打った字の入る前に［保存］が
 * 「保存しました」と答え、打った字を知らない本文で画面が描き直される。
 *
 * そこで本体の中では「画面の番号＋土台」で数え、画面が動き出し直すたびに土台を
 * いちばん新しい番号へ上げる。0へ戻す形にしないのは、**読み込み直す前に送った便が
 * あとから当たる**ことがあるため（戻した値が、古い便の番号でまた上がる）。
 *
 * VS Code に依存させない（番号の計算だけ）。
 */
export interface PageSeq {
  /** 画面が動き出した（`ready`）。最初の1回では何も変わらない */
  restarted(): void;
  /** 届いた便の番号を、本体の番号に直して覚える */
  receive(seq: number): number;
  /** 画面の番号を、本体の番号に直す（覚えない。保存の頼みなど） */
  fromPage(seq: number): number;
  /**
   * 本体の番号を、いまの画面の番号に直す。前の画面の便は0以下になるので、
   * 新しい画面の便（1から）の返事と取り違えない
   */
  toPage(seq: number): number;
  /** 届いた便のうち、いちばん新しい番号（本体の番号。まだ無ければ0） */
  latest(): number;
}

export function createPageSeq(): PageSeq {
  let base = 0;
  let latest = 0;
  const fromPage = (seq: number): number => base + seq;
  return {
    restarted() {
      base = latest;
    },
    receive(seq) {
      const own = fromPage(seq);
      if (own > latest) latest = own;
      return own;
    },
    fromPage,
    toPage: (seq) => seq - base,
    latest: () => latest,
  };
}

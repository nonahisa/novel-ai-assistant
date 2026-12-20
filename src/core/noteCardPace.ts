/**
 * 原稿（note）のカードの題名と絵を、**いつ**問い合わせるか（作者の答え 2026-12-20「最初から入にする」。
 * 設計書6.69「問い合わせる間合い」）。
 *
 * 設定が最初から入になったので、URL を1字打つたびに途中の字のサイト（`https://note.co` など）へ
 * 知らせが飛ぶのは困る。だから
 *
 * - **URL の行が、同じ字のまま2秒在りつづけたら**問い合わせる。1字でも変われば別の URL として数え直す
 * - 画面を開いたときにもう在った URL は、打っている途中ではないので待たない
 * - 見えていない画面（裏のタブ）では始めない。見えたときに呼ぶ側が `look` を呼べば、そこで始める
 *
 * 「カーソルがその行を離れたとき」ではなく時間で見るのは、URL を貼ってそのまま待つ作者にも題名と絵を
 * 出すため。カーソルの知らせは便より遅れて届くので、行の見分けとも食い違う。
 *
 * 1つの URL は1回・同時に3本まで・設定が切なら0回は、問い合わせる側（`noteCardInfo.ts`）が持つ。
 * 時計は呼ぶ側が渡せる（試験のため）。vscode には触らない。
 */

/** URL の行が、同じ字のまま在りつづける長さ（ミリ秒） */
export const NOTE_CARD_WAIT_MS = 2000;

export interface NoteCardPaceDeps<T> {
  /** いまの本文の、カードになる URL（予約が来たときも読み直す。便より先に字が変わっていることがある） */
  urls(): readonly string[];
  /** 画面が見えているか */
  visible(): boolean;
  /**
   * 待ち終えた URL を渡す。**同じ URL を何度も渡す**（1回だけにするのは受け取る側）。
   * 1つも無くても渡す（順番を待っている間に消えた URL を、受け取る側が捨てられるように）
   */
  ask(urls: readonly string[]): void;
  now(): number;
  setTimer(run: () => void, ms: number): T;
  clearTimer(handle: T): void;
}

export class NoteCardPace<T> {
  /** URL → 数え始めた時刻 */
  private since = new Map<string, number>();
  private opened = false;
  private closed = false;
  private timer: { handle: T } | undefined;

  constructor(private readonly deps: NoteCardPaceDeps<T>) {}

  /** いまの本文を見て、待ち終えた URL を渡す。本文が変わった・画面が見えた・設定が変わったときに呼ぶ */
  look(): void {
    if (this.closed) return;
    this.cancel();
    const now = this.deps.now();
    const next = new Map<string, number>();
    for (const url of this.deps.urls()) {
      next.set(url, this.since.get(url) ?? (this.opened ? now : now - NOTE_CARD_WAIT_MS));
    }
    this.since = next;
    this.opened = true;
    const due: string[] = [];
    let wait = Infinity;
    for (const [url, since] of next) {
      const rest = since + NOTE_CARD_WAIT_MS - now;
      if (rest <= 0) due.push(url);
      else wait = Math.min(wait, rest);
    }
    if (wait !== Infinity) {
      this.timer = {
        handle: this.deps.setTimer(() => {
          this.timer = undefined;
          this.look();
        }, wait),
      };
    }
    if (this.deps.visible()) this.deps.ask(due);
  }

  dispose(): void {
    this.closed = true;
    this.cancel();
  }

  private cancel(): void {
    if (this.timer) this.deps.clearTimer(this.timer.handle);
    this.timer = undefined;
  }
}

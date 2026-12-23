/**
 * 名前を変えている間に画面から届いた字の行き先（設計書6.69「記事の題をファイル名へ」）。
 *
 * 古い名前の文書へ当てると未保存で残り、保存したときに同じ話が2つのファイルに割れる。そこで
 * 改名が済むまで待たせ、済んだら新しい名前の原稿へ回す。変えなかったら、いつもどおり当てる。
 */
export class RenameLateEdits {
  private move:
    | { promise: Promise<string | undefined>; resolve: (to: string | undefined) => void; base: string }
    | undefined;

  /** 変わった先の名前（変わっていなければ undefined） */
  private movedPath: string | undefined;
  get movedTo(): string | undefined {
    return this.movedPath;
  }

  /** 行き先が決まるのを待つ。待たせていなければ、その場で undefined（いつもどおり） */
  async destination(): Promise<string | undefined> {
    return this.move?.promise;
  }

  /** ここから届く字を待たせる。@param base 待たせ始めたときの文書の本文 */
  hold(base: string): void {
    if (this.move) return;
    let resolve: (to: string | undefined) => void = () => undefined;
    const promise = new Promise<string | undefined>((done) => {
      resolve = done;
    });
    this.move = { promise, resolve, base };
  }

  /** 行き先を決める。変えなかったなら undefined */
  settle(to: string | undefined): void {
    this.move?.resolve(to);
    if (this.move) this.movedPath = to;
    // 変わったあとは、この面から届く字をずっと新しい名前へ回す（面はもう閉じる）
    if (to === undefined) this.move = undefined;
  }

  /**
   * 1便の行き先を決める。新しい名前へ回したら true、いつもどおり当ててよければ false。
   * 続けて届いた便は、前に回した本文との差だけを当てられるように、元の本文を進める
   */
  async route(
    text: string,
    carry: (to: string, base: string, text: string) => Promise<void>
  ): Promise<boolean> {
    const move = this.move;
    if (!move) return false;
    const to = await move.promise;
    if (to === undefined) return false;
    const base = move.base;
    move.base = text;
    await carry(to, base, text);
    return true;
  }
}

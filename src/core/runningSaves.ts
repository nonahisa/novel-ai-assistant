/**
 * 走っている保存と、最後に保存が動いた時刻を、ファイルごとに覚える（設計書6.69「記事の題をファイル名へ」）。
 *
 * `document.save()` を待つだけでは、走っている本体の保存を待てないことがある。VS Code は、保存の
 * 参加者（保存の直前に走る処理）を処理中なら、合流せずに「保存できている」と返す。そこで、始まり
 * （`onWillSaveTextDocument`）と終わり（`onDidSaveTextDocument`）の知らせも見る。
 * **始まりの知らせは、ほかの参加者のあとに遅れて届きうる**ので、静かな間（`quietFor`）と組にして使う。
 *
 * 数ではなく「走っているか」だけを持つ：同じファイルの保存を VS Code は1つずつ走らせ、途中で
 * 取りやめた保存は終わりの知らせを出さない。数えると、取りやめのたびに1つ残る。
 */
interface FileSaves {
  runningSince?: number;
  lastAt: number;
  /** この機能が頼んだ保存。waiting は始まりの知らせを待っている、running は書いている途中 */
  own?: "waiting" | "running";
}

export class RunningSaves {
  private readonly files = new Map<string, FileSaves>();

  /** 作者が保存を押した */
  asked(file: string, now: number): void {
    this.files.set(file, { ...this.files.get(file), lastAt: now });
  }

  /**
   * これから自分で保存を頼む。**自分の保存では、静かな間を数え直さない**（待ち終えれば書き終わって
   * いる。数え直すと、保存 → 待ち → 打ち足し → 保存…をくり返し、いつまでも名前が変わらない）。
   *
   * @param willWrite 書くはずか。未変更なら書かないので、間に来た始まりはほかの保存のもの
   * @returns 待ち終えたら呼ぶ。書き終わっていなければ、ほかの保存と重なったと見て数え直す
   */
  own(file: string, willWrite: boolean): (now: number) => void {
    if (!willWrite) return () => undefined;
    this.files.set(file, { lastAt: -Infinity, ...this.files.get(file), own: "waiting" });
    return (now) => {
      const found = this.files.get(file);
      if (!found?.own) return;
      this.files.set(file, {
        runningSince: found.runningSince,
        lastAt: found.own === "running" ? now : found.lastAt,
      });
    };
  }

  started(file: string, now: number): void {
    const found = this.files.get(file);
    this.files.set(
      file,
      found?.own === "waiting"
        ? { runningSince: now, lastAt: found.lastAt, own: "running" }
        : { runningSince: now, lastAt: now }
    );
  }
  finished(file: string, now: number): void {
    const found = this.files.get(file);
    this.files.set(file, {
      lastAt: found?.own === "running" ? found.lastAt : now,
      own: found?.own === "waiting" ? "waiting" : undefined,
    });
  }
  /** 文書を閉じた。終わりの知らせが来なかった保存の印を、次に開いたときまで残さない */
  closed(file: string, now: number): void {
    if (this.files.get(file)?.runningSince !== undefined) this.files.set(file, { lastAt: now });
  }

  /** いちばん新しい保存が走り始めてからの長さ。走っていなければ undefined */
  runningFor(file: string, now: number): number | undefined {
    const since = this.files.get(file)?.runningSince;
    return since === undefined ? undefined : now - since;
  }
  /** 最後に（自分の保存のほかの）保存が動いてからの長さ。走っている間は 0 */
  quietFor(file: string, now: number): number {
    const found = this.files.get(file);
    if (!found) return Infinity;
    return found.runningSince === undefined ? now - found.lastAt : 0;
  }
}

/** この機能が書いている途中の保存（ファイルの鍵 → 書き終わり） */
const ownWrites = new Map<string, Promise<unknown>>();

export function trackOwnWrite(file: string, write: Promise<unknown>): void {
  ownWrites.set(file, write);
  const done = (): void => {
    if (ownWrites.get(file) === write) ownWrites.delete(file);
  };
  write.then(done, done);
}

/**
 * この機能の保存が書いている途中なら、その書き終わり。**F2 と右クリックの改名（`applyEpisodeRename`）は、始める前に
 * 待つ**——途中で名前を変えると、書き終わりが古い名前のファイルを作り直し、同じ話が2つに割れる。
 * ［前に話を挿入］などの付け替え・サブタイトル案・.md 化は待たない
 */
export function ownWriteOf(file: string): Promise<unknown> | undefined {
  return ownWrites.get(file);
}

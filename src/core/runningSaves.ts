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
export class RunningSaves {
  private readonly files = new Map<string, { runningSince?: number; lastAt: number }>();

  /** 作者が保存を押した */
  asked(file: string, now: number): void {
    this.files.set(file, { ...this.files.get(file), lastAt: now });
  }
  started(file: string, now: number): void {
    this.files.set(file, { runningSince: now, lastAt: now });
  }
  finished(file: string, now: number): void {
    this.files.set(file, { lastAt: now });
  }
  /** いちばん新しい保存が走り始めてからの長さ。走っていなければ undefined */
  runningFor(file: string, now: number): number | undefined {
    const since = this.files.get(file)?.runningSince;
    return since === undefined ? undefined : now - since;
  }
  /** 最後に保存が動いてからの長さ。走っている間は 0 */
  quietFor(file: string, now: number): number {
    const found = this.files.get(file);
    if (!found) return Infinity;
    return found.runningSince === undefined ? now - found.lastAt : 0;
  }
}

import { allActions, type ActionCounter } from "./actionTree";

/**
 * メニューの操作に付く件数（承認待ちの更新・IME辞書の古さ・同じ人物とみられる組）を、
 * 作品ごとに数えて覚える。
 *
 * 数え方そのものは持たない（作品の置き場を読むので、`extension.ts` から渡す）。
 * VS Code API に依存しない。
 */
export class ActionCounts {
  /** 全作品の合計（独り言が使う）。**作品ごとの件数の和**として作る */
  private readonly counts = new Map<ActionCounter, number>();

  /**
   * 作品ごとの件数（メニューの印。合計の元でもある）。
   *
   * 以前は合計と作品ごとを別々に数えていて、作品を選び直すだけで全作品の
   * 資料を読み直していた（2026-10-29 の測定：写しで1回93ms・ファイル431回）。
   * 作品ごとに覚えて、合計はその和にする。数え直すのは変わった作品だけ。
   */
  private readonly workCounts = new Map<string, Map<ActionCounter, number>>();

  /**
   * 作品ごとの数え直しの番号。**後から始めた数え直しが残る**ようにする。
   * 数え直しは await せずに重なる（抽出のあと・反映のあとなど）ので、
   * 遅れて返った古い数が新しい数を上書きしないため
   */
  private readonly countSequence = new Map<string, number>();

  /**
   * @param load その作品だけの件数を数える。数え方そのものはここに持たない
   *   （作品の登録状況に依存するため）。
   * @param listWorkIds 登録されている作品。合計に入れる作品と、
   *   全部数えるときの範囲を決める。
   */
  constructor(
    private readonly load: (
      counter: ActionCounter,
      workId: string
    ) => Promise<number>,
    private readonly listWorkIds: () => readonly string[]
  ) {}

  /**
   * 数え直す。描き直すのは呼んだ側（数え終わるのを待ってから）。
   *
   * `workId` を渡すと**その作品だけ**数え直す（抽出・反映など、作品の分かる
   * 操作のあと）。渡さなければ全作品を数える（起動直後・登録簿の変化など、
   * どの作品が変わったか分からないとき）。
   * **まだ数えていない作品があれば、作品を渡されても全部数える**——
   * 合計が欠けたまま出ないようにするため。
   */
  async refresh(workId?: string): Promise<void> {
    const listed = this.listWorkIds();
    const all =
      workId === undefined || listed.some((id) => !this.workCounts.has(id));
    const targets = all ? [...listed] : [workId];
    const results = await Promise.all(targets.map((id) => this.countWork(id)));

    for (const [index, id] of targets.entries()) {
      const result = results[index];
      /*
        後から始めた数え直しに追い越された（`countSequence`）。**書く直前にも
        確かめる**（2026-10-30、母艦のレビュー）。その作品を数え終えた時点では
        いちばん新しくても、ほかの作品を待つ `Promise.all` の間に同じ作品の
        数え直しが始まって済んでいれば、ここで書くと古い数で上書きする
      */
      if (!result || this.countSequence.get(id) !== result.sequence) continue;
      this.workCounts.set(id, result.counts);
    }
    // 登録から外れた作品は覚えておかない（合計にも入れない）
    const known = new Set(this.listWorkIds());
    for (const id of [...this.workCounts.keys()]) {
      if (!known.has(id)) {
        this.workCounts.delete(id);
        // 番号（`countSequence`）は消さない。消すと、同じ作品が登録し直されたとき
        // 番号が1から振り直され、外れる前に始めた古い数え直しと同じ番号になりうる
      }
    }
    this.recountTotals(known);
  }

  /**
   * 1作品を数える。後から同じ作品の数え直しが始まっていれば undefined
   * （古い数で上書きしない）
   */
  private async countWork(
    workId: string
  ): Promise<{ sequence: number; counts: Map<ActionCounter, number> } | undefined> {
    const sequence = (this.countSequence.get(workId) ?? 0) + 1;
    this.countSequence.set(workId, sequence);
    const next = new Map<ActionCounter, number>();
    for (const counter of usedCounters()) {
      let count = 0;
      try {
        count = await this.load(counter, workId);
      } catch {
        // 数えられなくてもメニューは出す。読めない作品は0件（印が出ないだけ）
        count = 0;
      }
      next.set(counter, count);
    }
    return this.countSequence.get(workId) === sequence ? { sequence, counts: next } : undefined;
  }

  /** 合計を作品ごとの件数の和で作り直す */
  private recountTotals(listed: ReadonlySet<string>): void {
    for (const counter of usedCounters()) {
      let total = 0;
      for (const [id, byCounter] of this.workCounts) {
        if (listed.has(id)) total += byCounter.get(counter) ?? 0;
      }
      this.counts.set(counter, total);
    }
  }

  countOf(counter: ActionCounter): number {
    return this.counts.get(counter) ?? 0;
  }

  /** その作品だけの件数。まだ数えていなければ0（印が出ないだけ） */
  countOfWork(workId: string | undefined, counter: ActionCounter): number {
    if (workId === undefined) return 0;
    return this.workCounts.get(workId)?.get(counter) ?? 0;
  }
}

/** 実際に使われている件数の種類だけを数える */
function usedCounters(): ActionCounter[] {
  return [...new Set(allActions().flatMap((item) => item.counter ?? []))];
}

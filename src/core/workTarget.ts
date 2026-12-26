/**
 * 「どの作品について」を決める（設計書6.124.5。前の形は6.68.2／6.104）。
 *
 * ## 決め方
 *
 * いまの作品は「選んだ作品」（`core/selectedWork.ts`）1つだけなので、作品を渡されずに
 * 動いた操作は、それで動く。順は次のとおり。
 *
 * - **メニューから押した**：1作品だけ → 選んだ作品 → 訊く。押す所のすぐ上に作品名が
 *   出ているので、名指しと同じに扱う（推し量った印は付けない）
 * - **メニューの外（コマンドパレット・キー）から**：1作品だけ → 相談で光らせた項目の作品
 *   → 選んだ作品（推し量った印つき）→ 訊く。押した場所に作品名が出ていないため、長い処理は
 *   「以降は訊かない」を選んであっても確かめの窓が出る
 * - **原稿に手を加える操作（`preferLast: false`）をメニューの外から**：1作品だけ → 訊く
 *
 * ## なぜ純粋な関数にするか
 *
 * 作品を決める場面は3つある（コマンドの入口・種類の関門・`resolveWork`）。それぞれが
 * 順番を持つと、関門が見た作品と実際に動く作品が食い違う。順番だけをここへ置き、
 * 画面なしで確かめられるようにする。
 *
 * VS Code API に依存しない。
 */

/** どこから作品を決めたか。理由を持たせるのは、記録と検査のため */
export type WorkTargetSource =
  /** 登録が1作品しかない。選ばせる意味がない */
  | "single"
  /** 相談から光らせた項目に結んであった作品 */
  | "chat"
  /** 選んだ作品 */
  | "selected";

export interface WorkTargetQuery {
  /** 登録簿にある作品のID。ここに無いものは使わない */
  registeredIds: readonly string[];
  /** 選んだ作品のID。選んでいなければ渡さない */
  selectedWorkId?: string;
  /**
   * 相談から光らせた項目を押した1回だけ渡す、相談の作品のID
   * （作者の判断 2026-11-01。`SpotlightWorkBinding`）
   */
  spotlightWorkId?: string;
  /** 作品名の見えているメニューから押したか */
  fromMenu?: boolean;
  /**
   * 訊かずに選んだ作品を使ってよいか。省けば true。
   * 原稿に手を加える操作だけ false にする（メニューから押したときは見ない）
   */
  preferLast?: boolean;
}

export type WorkTargetDecision =
  | {
      kind: "use";
      workId: string;
      source: WorkTargetSource;
      /** 推し量って決めたときの決め方。名指しと同じに扱うなら undefined */
      inferred?: InferredWorkSource;
    }
  | { kind: "ask" };

/**
 * 作品を渡されずに動いた操作の、対象の作品を決める。
 *
 * 決められないときは `ask`（呼び出し側が作者に訊く）。登録から外れた ID は使わない。
 */
export function decideWorkTarget(query: WorkTargetQuery): WorkTargetDecision {
  const registered = new Set(query.registeredIds);
  // 1作品しか無いなら、画面で何を指していてもそこしかない
  if (query.registeredIds.length === 1) {
    return { kind: "use", workId: query.registeredIds[0], source: "single" };
  }

  const selected =
    query.selectedWorkId !== undefined && registered.has(query.selectedWorkId)
      ? query.selectedWorkId
      : undefined;
  if (query.fromMenu) {
    return selected === undefined
      ? { kind: "ask" }
      : { kind: "use", workId: selected, source: "selected" };
  }

  // 原稿に手を加える操作は、押した場所に作品名が出ていなければ必ず訊く。
  // 別の作品の原稿を書き換えると、作者が気づくのは後になる
  if (query.preferLast === false) return { kind: "ask" };

  if (query.spotlightWorkId !== undefined && registered.has(query.spotlightWorkId)) {
    return { kind: "use", workId: query.spotlightWorkId, source: "chat", inferred: "chat" };
  }
  return selected === undefined
    ? { kind: "ask" }
    : { kind: "use", workId: selected, source: "selected", inferred: "selected" };
}

/**
 * 詳細メニューから押したときにコマンドへ渡る印（作者の判断 2026-11-02）。
 *
 * コマンドの側だけでは、詳細メニューから押されたのか、コマンドパレットから引数なしで
 * 呼ばれたのかを見分けられない。**呼ばれ方そのものに印を付ける**——原稿エディターの
 * キーの印（`manuscriptKeys.ts`）と同じ形である。
 *
 * 印はコマンド登録の包み（`extension.ts` の `registerCommand`）が、**押した時点の
 * 選んだ作品**に替える。行を描いた時点の作品を引数に持たせると、見出しの作品名が
 * 替わってから行が描き直されるまでの間に押したとき、前の作品で動いてしまう。
 */
export const DETAIL_MENU_SOURCE = "detailMenu";

export interface DetailMenuArgs {
  readonly source: typeof DETAIL_MENU_SOURCE;
}

export const DETAIL_MENU_ARGS: DetailMenuArgs = { source: DETAIL_MENU_SOURCE };

/** コマンドの第1引数が、詳細メニューから押した印か */
export function isDetailMenuArgs(value: unknown): value is DetailMenuArgs {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { source?: unknown }).source === DETAIL_MENU_SOURCE
  );
}

/**
 * 詳細メニューから押しても、選んだ作品を渡さない操作。
 *
 * 「期限切れ指摘消去」は「すべての作品」も選べる自前の窓を持つ（作者の依頼、
 * 2026-09-23「全作品を選択できるようにしてください」）。作品を渡すとその1作品に
 * 決まり、全作品を選ぶ機会が無くなる。
 */
const COMMANDS_WITH_OWN_WORK_PICKER: ReadonlySet<string> = new Set([
  "novelai.pruneFindings",
]);

/** 詳細メニューから押したとき、選んだ作品を引数で渡してよい操作か */
export function detailMenuPassesWork(command: string): boolean {
  return !COMMANDS_WITH_OWN_WORK_PICKER.has(command);
}

/** 選ぶ画面で上に置いた理由（作者の判断 2026-11-02） */
export type LikelyWorkReason = "manuscript" | "tree";

export interface LikelyWorkHints {
  /** いま書いている原稿（前面の原稿エディター・素のエディター）の作品 */
  manuscriptWorkId?: string;
  /** 作品一覧で行が選ばれている作品 */
  treeSelectedId?: string;
}

/**
 * 作品を選ぶ画面で、**いまいちばんありそうな作品を上へ**置く
 * （作者の判断 2026-11-02）。
 *
 * この画面が出るのは、作品を選んでいないとき。手がかりは、前に出ている原稿と
 * 作品一覧で光っている行の2つだけになる。いちばん上は選ばれた状態で開くので、
 * 当たっていれば Enter だけで進める。
 *
 * **重なった作品は上の理由で1度だけ**出す。残りの並びは変えない（登録順は作者が
 * 見慣れた並びである）。登録から外れた手がかりは使わない。
 */
export function orderByLikelyWork<T extends { id: string }>(
  works: readonly T[],
  hints: LikelyWorkHints
): { work: T; reason?: LikelyWorkReason }[] {
  const candidates: [string | undefined, LikelyWorkReason][] = [
    [hints.manuscriptWorkId, "manuscript"],
    [hints.treeSelectedId, "tree"],
  ];
  const top: { work: T; reason?: LikelyWorkReason }[] = [];
  const used = new Set<string>();
  for (const [id, reason] of candidates) {
    if (id === undefined || used.has(id)) continue;
    const work = works.find((entry) => entry.id === id);
    if (!work) continue;
    used.add(id);
    top.push({ work, reason });
  }
  return [
    ...top,
    ...works.filter((work) => !used.has(work.id)).map((work) => ({ work })),
  ];
}

/** 上に置いた理由を、選ぶ画面の説明欄の言葉で */
export function describeLikelyWorkReason(reason: LikelyWorkReason): string {
  switch (reason) {
    case "manuscript":
      return "いま書いている原稿";
    case "tree":
      return "作品一覧で選んでいる作品";
  }
}

/**
 * 作品を**推し量って**決めたときの、決め方（作者の裁定、2026-09-23）。
 *
 * - `"selected"`：選んだ作品で動いた（メニューの外から、作品を渡さずに動かしたとき）
 * - `"chat"`：相談の作品で動いた（相談からの実行・相談が光らせた項目）
 * - `"file"`：開いているファイルがその作品の中にあった
 *
 * **1作品しか登録が無いとき（`"single"`）は含めない。** 取り違える相手が
 * いないので、推し量ったことにしなくてよい。
 */
export type InferredWorkSource = "selected" | "chat" | "file";

/**
 * 推し量って決めた作品の印。
 *
 * ## なぜ要るか
 *
 * ノートPCの実機（2026-09-23）で、作品一覧の行を誤って選んでいたため、
 * 詳細メニューの「場所を抽出」が**作者の本物の作品**で確認画面まで進んだ。
 * 確認で「以降は訊かない」を選んでいれば、**約1時間30分の抽出が黙って走る。**
 * 作者の裁定は「推し量ったときは、覚えていても確認を出す。右クリックや
 * 作品を選ぶ画面で名指ししたときは、これまでどおり訊かない」。
 *
 * ## なぜ作品そのものに印を付けるか
 *
 * 作品を決める所（`extension.ts` の `resolveWork` など）と、確認を出す所
 * （`views/notify.ts` の `confirmRun`）のあいだは、**作品の入れ物が
 * そのまま通る**——コマンドは作品を機能へ渡し、機能は確認へ渡すだけである。
 * 決め方を別の引数で運ぶと、コマンドと機能の関数をすべて書き換えることになり、
 * 1か所渡し忘れれば、そこだけ黙って走る。印を入れ物に付けておけば、
 * **作品が届く所には決め方も届く。**
 *
 * ## なぜ写しに付けるか
 *
 * 登録簿（`WorkRegistry.list()`）が返す作品は、同じ入れ物が使い回される
 * ことがある。それに印を付けると、あとで右クリックで名指ししたときまで
 * 「推し量った」ことになる。**印は写しにだけ付け、元には触らない。**
 *
 * `WeakMap` にするのは、写しが要らなくなったら印も一緒に消える
 * ようにするため（覚えたまま溜まり続けない）。
 */
const inferredWorks = new WeakMap<object, InferredWorkSource>();

/**
 * 推し量って決めた作品に印を付けた**写し**を返す。
 *
 * 呼び出し側は、返った写しを元の代わりに使うこと（元には印が付かない）。
 */
export function markInferredWork<T extends object>(
  work: T,
  source: InferredWorkSource
): T {
  const copy = { ...work };
  inferredWorks.set(copy, source);
  return copy;
}

/** その作品は推し量って決めたものか。名指しなら undefined */
export function inferredWorkSource(
  work: object | undefined
): InferredWorkSource | undefined {
  return work ? inferredWorks.get(work) : undefined;
}

/**
 * 確認画面に添える、決め方の言い方。
 *
 * 「なぜ今回は訊かれたのか」が分からないと、作者は「以降は訊かない」が
 * 壊れたと受け取る。**どこから決めたか**を具体的に言う。
 */
export function describeInferredWorkSource(source: InferredWorkSource): string {
  switch (source) {
    case "selected":
      return "いま選んでいる作品";
    case "chat":
      return "相談パネルの作品";
    case "file":
      return "開いているファイルの作品";
  }
}

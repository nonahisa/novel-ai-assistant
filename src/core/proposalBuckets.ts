/**
 * 提案パネルの中身を、分類ごとに分けて持つ（設計書6.11.3）。
 *
 * **他の検知を走らせると、それまでの作業が消えていた。**
 * 誤字脱字を1件ずつ見ている途中で推敲を実行すると、パネルの中身が
 * 丸ごと入れ替わり、適用済み・見送り済みの判断も、まだ見ていない指摘も
 * すべて失われた（2026-08-22、作者の指摘）。
 *
 * ## 混ぜずに、分けて足す
 *
 * 1つの配列へ足していくと、**誤字脱字と推敲が入り混じる。** 見る観点が
 * 違うものが並ぶと、作者はどちらの目で読めばよいのか分からなくなる。
 * かといって入れ替えると作業が消える。だから**分類ごとに置き場を持ち、
 * 切り替えて見る。**
 *
 * ## 同じ分類をもう一度走らせたときは、判断を残す
 *
 * 話を絞って2回に分けて実行することがある。2回目で1回目の結果が消えては
 * 同じことになるので、**同じ印（id）のものは作者の判断を残し、
 * 新しいものだけを足す。**
 *
 * ただし**まだ手を付けていないもの（`pending`）は、新しい内容で置き換える。**
 * 作者は何も決めていないので、古い内容を抱え込む理由がない。
 *
 * VS Code APIに依存しない。
 */

import { comparesWholeLine } from "../models/targetOffset";

/** 提案パネルに並ぶものが、最低限持っている形 */
export interface ProposalLike {
  id: string;
  status: string;
  /**
   * 作者が提案パネルで［直した］を押した印（2026-12-06。設計書6.96.5）。`resolved` でも
   * 作者の判断なので、同じ指摘がまた届いても未処理へ戻さない（`mergeProposals`）
   */
  fixedByAuthor?: boolean;
}

/**
 * まだ作者の手が要るもの。
 *
 * 適用したもの・見送ったものは判断が済んでいる。**失敗したものは残りに数える**
 * ——手は付けたが、片付いていない。
 */
export function isRemaining(item: ProposalLike): boolean {
  return item.status === "pending" || item.status === "failed";
}

/**
 * 「同じ指摘かどうか」を内容で見分けるための項目（設計書6.8）。
 *
 * **印（id）では見分けられない。** 誤字脱字の印は
 * `チャンクのハッシュ:行:並び順` で作られており、同じ誤字でも本文の
 * 並び順が揺れれば変わる。中身が同じかどうかは中身で見る。
 *
 * 矛盾や設定資料の更新のように、置き換える文字列を持たないものもある。
 * **持っていないものには鍵を作らない**（`undefined` を返す）。
 */
export interface ProposalContent {
  filePath?: string;
  line?: number;
  target?: string;
  suggestion?: string;
}

/**
 * 同じ指摘を見分ける鍵。ファイル・行・置き換える文字列・直し方が
 * すべて同じなら、同じ指摘とみなす。
 *
 * @returns 鍵を作れないもの（矛盾・設定資料の更新）は `undefined`
 */
export function contentKeyOf(
  item: ProposalLike & ProposalContent
): string | undefined {
  if (!item.filePath || item.target === undefined) return undefined;
  // **区切り文字でつながない。** `target` には本文がそのまま入るので、
  // どんな区切りを選んでも中身に現れうる（「A|B」と「A」＋「B」が同じ鍵に
  // なる）。JSONにすれば境目が中身と混ざらない
  return JSON.stringify([
    item.filePath,
    item.line ?? null,
    item.target,
    item.suggestion ?? "",
  ]);
}

/** 指摘の指す所（原文・直す語・位置・検知したときの行・直し方） */
export interface AimedProposal extends ProposalLike, ProposalContent {
  original?: string;
  targetOffset?: number;
  lineAtDetection?: string;
}

/** 指す所の指紋（`sameAim` の材料）。画面の行にも持たせ、押したときに照らす */
export function aimKeyOf(item: AimedProposal): string {
  return JSON.stringify([
    contentKeyOf(item) ?? null,
    item.original ?? null,
    item.targetOffset ?? null,
    item.lineAtDetection ?? null,
  ]);
}

/** 同じ所を指す指摘か。行の中の語の並びが変わっていれば、番号が同じでも別の指摘である */
export function sameAim(a: AimedProposal, b: AimedProposal): boolean {
  return aimKeyOf(a) === aimKeyOf(b);
}

/**
 * 同じ行の同じ語を指しているか。`sameAim` と違い、**検知したときの行は、両方が持っていて食い違う
 * ときだけ別と見る**——同じ行の別の直しを写したあとは、置き場の側だけが行を持つことがある
 */
export function samePlace(a: AimedProposal, b: AimedProposal): boolean {
  return (
    contentKeyOf(a) === contentKeyOf(b) &&
    a.original === b.original &&
    a.targetOffset === b.targetOffset &&
    (a.lineAtDetection === undefined ||
      b.lineAtDetection === undefined ||
      a.lineAtDetection === b.lineAtDetection)
  );
}

/**
 * 検知の結果を足す前の下ごしらえ（設計書6.8.9）。どちらも `mergeProposals` が番号だけで
 * 突き合わせるために要る。
 *
 * - **新しい検知に置き換わった行を外す**：まだ片付いていない行のうち、届いたものと同じ所を指す行と、
 *   同じ行・同じ語・同じ直しの、当て損ねた行・行ぜんたいで照らす行（行が変われば二度と当たらない）
 * - **片付いた行（と、別の所の当て損ねた行）と番号だけが同じ指摘に、別の番号を振る**：検知の番号は「チャンク:行:並び」なので、
 *   1つめを当てて検知し直すと、残りの1件が当てた行と同じ番号になり、一覧から落ちていた。
 *   指す所まで同じなら、作者が決めたものがまた届いただけなので、番号はそのまま（戻さない）
 */
export function prepareDetected<T extends AimedProposal>(
  existing: readonly T[],
  incoming: readonly T[]
): { existing: T[]; incoming: T[] } {
  const arrived = new Set(incoming.map(contentKeyOf));
  const arrivedAims = new Set(incoming.map(aimKeyOf));
  const arrivedById = new Map(incoming.map((item) => [item.id, item]));
  const kept = existing.flatMap((item) => {
    const key = contentKeyOf(item);
    if (!isRemaining(item) || key === undefined || !arrived.has(key)) return [item];
    const replaced =
      item.status === "failed" || comparesWholeLine(item) || arrivedAims.has(aimKeyOf(item));
    if (!replaced) return [item];
    // 番号が同じなら、並びの場所を保ったまま入れ替える
    const twin = arrivedById.get(item.id);
    return twin ? [twin] : [];
  });
  return { existing: kept, incoming: renumberColliding(kept, incoming) };
}

/** 番号だけが同じで、指す所の違う指摘に、空いている番号を振る（`mergeProposals` が捨てる組だけ） */
export function renumberColliding<T extends AimedProposal>(
  existing: readonly T[],
  incoming: readonly T[]
): T[] {
  const byId = new Map(existing.map((item) => [item.id, item]));
  const used = new Set([...existing, ...incoming].map((item) => item.id));
  return incoming.map((item) => {
    const twin = byId.get(item.id);
    const keptByMerge = ["applied", "dismissed", "failed"].includes(twin?.status ?? "");
    if (!twin || !keptByMerge || sameAim(twin, item)) return item;
    let id = item.id;
    for (let copy = 2; used.has(id); copy++) id = `${item.id}#${copy}`;
    used.add(id);
    return { ...item, id };
  });
}

/**
 * 同じ分類の中へ、新しい結果を足す。
 *
 * ## 解消済みは、同じ指摘がまた届いたら未処理へ戻す
 *
 * 再チェックで本文から引用が消えていると `resolved`（作者が書き直して
 * 片付いた）にする。ところが作者が本文を元へ戻して検知し直すと、**同じ
 * 指摘がまた届くのに解消済みのままで、一覧に出なかった**（2026-09-06、
 * 作者の裁定）。誤字が見えないまま残るので、届いたこと自体を
 * 「本文が元へ戻った証拠」と読んで未処理へ戻す。
 *
 * **`applied`・`dismissed` は戻さない。** 適用も「今後直さない」も
 * 作者が決めたことで、本文がどう動いても覆す筋合いがない。作者が［直した］を
 * 押した `resolved`（`fixedByAuthor`）も同じ理由で戻さない。
 *
 * @param existing いま持っているもの（作者の判断が入っている）
 * @param incoming 今回の検知結果
 */
export function mergeProposals<T extends ProposalLike & ProposalContent>(
  existing: readonly T[],
  incoming: readonly T[]
): T[] {
  const merged = [...existing];
  const positionById = new Map(merged.map((item, index) => [item.id, index]));
  // 解消済みだけを鍵で引けるようにする。作者が決めたもの（適用済み・
  // 見送り済み）は戻さないので、はじめから入れない
  const resolvedByKey = new Map<string, number>();
  merged.forEach((item, index) => {
    if (item.status !== "resolved" || item.fixedByAuthor) return;
    const key = contentKeyOf(item);
    if (key === undefined || resolvedByKey.has(key)) return;
    resolvedByKey.set(key, index);
  });

  /** 戻した先の印も入れ替える。古い印のままだと適用の当て先を見失う */
  const revive = (at: number, item: T): void => {
    merged[at] = item;
    positionById.set(item.id, at);
  };

  for (const item of incoming) {
    const at = positionById.get(item.id);
    const key = contentKeyOf(item);
    if (at !== undefined) {
      // **作者が決めたものは触らない。** 適用済みを `pending` へ戻すと、
      // 同じ直しをもう一度当てにいくことになる
      if (merged[at].status === "pending") {
        merged[at] = item;
      } else if (
        merged[at].status === "resolved" &&
        !merged[at].fixedByAuthor &&
        key !== undefined
      ) {
        // **鍵を作れるものだけ戻す。** 矛盾のように置き換える文字列を
        // 持たないものは、届いたことが「本文が元へ戻った」証拠にならない
        revive(at, item);
        resolvedByKey.delete(key);
      }
      continue;
    }

    // 印が変わっていても、同じ中身の解消済みがあれば、それが戻ってきたと読む。
    // **1件につき1件だけ戻す**——届いた1件が2件へ増えないようにする
    const resolvedAt = key === undefined ? undefined : resolvedByKey.get(key);
    if (resolvedAt !== undefined && key !== undefined) {
      revive(resolvedAt, item);
      resolvedByKey.delete(key);
      continue;
    }

    positionById.set(item.id, merged.length);
    merged.push(item);
  }
  return merged;
}

/**
 * 番号（id）の作り方が違うだけの、同じ指摘を畳む（設計書6.96.4）。
 *
 * ## なぜ `mergeProposals` では畳めないのか
 *
 * 置き場から戻した指摘の番号は**中身から作った `f…`**、検知が出す番号は
 * **`チャンク:行:並び`** で、別物である。`mergeProposals` は番号で突き合わせる
 * ので、戻した指摘ともう一度検知した指摘が**二重に並ぶ**。作者は必ず踏む。
 *
 * **内容鍵（`contentKeyOf`）では足りない。** 鍵に行番号が入っているうえ、
 * 矛盾・逸脱は置き換える文字列を持たないので鍵そのものが作れない
 * （＝二重のまま残る）。そこで「置き場と同じ番号」を両側で作り、それを
 * 見分けの拠り所にする。番号の作り方は `core/findingSource.ts` の1か所に
 * あるので、ここが二つ目の見分け方になることはない。
 *
 * ## どちらを残すか
 *
 * **検知したてのほうを残す**（`keepIncoming`）。戻した指摘はチャンクの
 * ハッシュを持たず、再チェックへ渡せない。逆に、置き場から戻す側が呼ぶ
 * ときは `keepIncoming: false` で、**既に画面にある検知の結果を守る**。
 *
 * **作者の判断が入っている行は落とさない。** 落とすのは `pending` だけ
 * である——適用済みを消すと、戻す（undo）先が画面から消える。
 *
 * @param identitiesOf その行の、置き場での番号。**複数返してよい**——
 *   置き場から戻した行は残っていた番号を、検知の結果は中身から作り直した
 *   番号を名乗る。番号の作り方をあとから変えると、同じ指摘が2通りの番号で
 *   呼ばれる時期ができるので、**どちらで呼ばれても同じものと分かる**
 *   ようにしておく。作れないものは空でよい
 */
export function foldSameFindings<T extends ProposalLike>(
  existing: readonly T[],
  incoming: readonly T[],
  identitiesOf: (item: T) => readonly string[],
  options: { keepIncoming: boolean }
): { existing: T[]; incoming: T[] } {
  // 既にある「まだ手を付けていない」行だけを引けるようにする
  const pendingByIdentity = new Map<string, string>();
  /*
    作者が［直した］を押した行（2026-12-06。設計書6.96.5）。同じ指摘が番号を変えて
    また届いても、届いたほうを捨てる——並べると、灰色の隣に同じ指摘が未処理で出る
  */
  const authorFixedByIdentity = new Map<string, string>();
  for (const item of existing) {
    if (item.status === "resolved" && item.fixedByAuthor) {
      for (const identity of identitiesOf(item)) {
        if (!authorFixedByIdentity.has(identity)) authorFixedByIdentity.set(identity, item.id);
      }
      continue;
    }
    if (item.status !== "pending") continue;
    for (const identity of identitiesOf(item)) {
      if (!pendingByIdentity.has(identity)) pendingByIdentity.set(identity, item.id);
    }
  }
  if (pendingByIdentity.size === 0 && authorFixedByIdentity.size === 0) {
    return { existing: [...existing], incoming: [...incoming] };
  }

  /** 落とす側の印（番号で引く。同じ番号のものは `mergeProposals` が畳む） */
  const dropExisting = new Set<string>();
  const keptIncoming: T[] = [];
  for (const item of incoming) {
    const fixedTwin = identitiesOf(item)
      .map((identity) => authorFixedByIdentity.get(identity))
      .find((id) => id !== undefined);
    // 番号まで同じなら `mergeProposals` が作者の印を残す
    if (fixedTwin !== undefined && fixedTwin !== item.id) continue;
    let twin: string | undefined;
    for (const identity of identitiesOf(item)) {
      twin = pendingByIdentity.get(identity);
      if (twin !== undefined) break;
    }
    // 番号まで同じなら `mergeProposals` が畳むので、ここでは何もしない
    if (twin === undefined || twin === item.id) {
      keptIncoming.push(item);
      continue;
    }
    if (options.keepIncoming) {
      dropExisting.add(twin);
      keptIncoming.push(item);
    }
    // `keepIncoming` でなければ、届いたほうを捨てる（画面の側を守る）
  }

  return {
    existing: existing.filter((item) => !dropExisting.has(item.id)),
    incoming: keptIncoming,
  };
}

/** 今回届いた結果が、一覧でどう扱われたか */
export interface IncomingCount {
  /** 一覧に残った（まだ作者の手が要る）件数 */
  remaining: number;
  /** 既に適用・見送り・解消済みで、一覧に出ない件数 */
  handled: number;
}

/**
 * 今回届いた結果のうち、何件が一覧に残ったかを数える（設計書6.8）。
 *
 * **完了通知の「指摘 N件」は、ここが返す `remaining` を言う。**
 * 検知が返した件数をそのまま言うと、前に適用済み・解消済みだったものまで
 * 数えてしまい、パネルの見出し（`remainingIn`）と食い違う。実機で
 * 「指摘 1件」と通知が出たのに一覧が空だった（2026-09-06、作者の報告）。
 *
 * **前の回の残りは数えない。** 見たいのは「今回の結果がどうなったか」で
 * あって、パネル全体の残数ではない。
 *
 * @param merged `mergeProposals` を通したあとの、その分類の全件
 * @param incoming 今回の検知が返したもの
 */
export function countIncoming(
  merged: readonly ProposalLike[],
  incoming: readonly ProposalLike[]
): IncomingCount {
  const statusById = new Map(merged.map((item) => [item.id, item.status]));
  const seen = new Set<string>();
  let remaining = 0;
  let handled = 0;
  for (const item of incoming) {
    // 同じ印が二度届いても、一覧には1件しか並ばない
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const status = statusById.get(item.id);
    // 見つからないのは足し込む前の呼び方をされたとき。**残りとして数える**
    // （数え落として「0件」と言うより、多めに言うほうが害が小さい）
    if (status === undefined || isRemaining({ id: item.id, status })) {
      remaining++;
    } else {
      handled++;
    }
  }
  return { remaining, handled };
}

/** 分類の見出しに添える数（画面のタブに出す） */
export interface CategorySummary {
  name: string;
  /** まだ手を付けていない件数 */
  remaining: number;
  /** その分類に入っている総数（0件でもタブは残す） */
  total: number;
  active: boolean;
}

/**
 * 作品の切り替え口に並べるもの（設計書6.11.3）。
 *
 * **検知は2つの作品で同時に走らせられる。** 後から届いた結果で画面を
 * 奪わない代わりに、どの作品に何件あるかを出して、選んで移れるようにする。
 */
export interface WorkSummary {
  id: string;
  title: string;
  /** その作品全体で、まだ手を付けていない件数（分類をまたいで合計する） */
  remaining: number;
  active: boolean;
}

/**
 * タブに並べる順を決める。
 *
 * **走らせた順に並べる。** 分類の名前で並べ替えると、いま実行したものが
 * どこへ入ったのか目で追えない。`Map` は入れた順を保つので、そのまま使う。
 */
export function summarizeCategories(
  counts: ReadonlyMap<string, { remaining: number; total: number }>,
  active: string
): CategorySummary[] {
  return [...counts].map(([name, count]) => ({
    name,
    remaining: count.remaining,
    total: count.total,
    active: name === active,
  }));
}

/**
 * パネルのタブに出す印の説明。
 *
 * **分類ごとの内訳まで出す。** 合計だけだと、どれを見に行けばよいか
 * 分からない（提案パネルは下段にあり、開くまで中身が見えない）。
 */
export function describeBadgeTooltip(
  summaries: readonly CategorySummary[]
): string {
  const parts = summaries
    .filter((summary) => summary.remaining > 0)
    .map((summary) => `${summary.name} ${summary.remaining}件`);
  if (parts.length === 0) return "未処理はありません";
  return `未処理：${parts.join(" / ")}`;
}

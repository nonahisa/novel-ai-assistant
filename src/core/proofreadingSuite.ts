/**
 * 校正のまとめ実行（設計書6.80）の、順番と控えと文面だけを持つ部品。
 *
 * ## 順番と分類名は、ここが唯一の置き場である
 *
 * まとめ実行は「既にあるコマンドを順に呼び、そのあと提案パネルの残り件数を
 * 読む」だけの機能である。つまり**コマンドIDと分類名という2本の文字列**でしか
 * 実物と結ばれていない。写しを作ると、片方だけ改名したときに
 * **件数がいつも0件と出る**——例外は出ないので、作者からは「指摘が
 * 無かった」としか見えない。噛み合っていることは
 * `test/unit/core/proofreadingSuite.test.ts` が実物と突き合わせて見張る。
 *
 * VS Code APIに依存しない。
 */

import { paidPriceLine } from "./paidUsageNotice";
import {
  describeCallTimeEstimate,
  type CallTimeEstimate,
} from "./etaEstimate";
import { withCommas } from "./withCommas";
import type { AiGrayReason } from "./aiReachability";
import type { AiBlockReason } from "./suiteAiSignals";

export type ProofreadingCheckId =
  | "notation"
  | "typos"
  | "proofread"
  | "ijiDokun"
  | "opening"
  | "deviations"
  | "contradictions"
  | "foreshadows";

export interface ProofreadingCheck {
  readonly id: ProofreadingCheckId;
  /** 選択画面と完了の知らせに出す短い名前 */
  readonly label: string;
  /** 実際に走らせるコマンド。処理はここでは持たない */
  readonly command: string;
  /**
   * AIへ本文を送るか。
   *
   * **確認の文面がここで変わる**（設計書6.80）。送る量も料金も発生しない
   * 機能（表記ゆれ）だけを選んだときは、確認そのものを出さない。判定を
   * 呼び出し側へ写すと、機能を足したときに片方だけ古くなる。
   */
  readonly usesAI: boolean;
  /**
   * 提案パネルの分類名。**持たないものは結果がパネルに出ない**
   * （冒頭診断は文書として開く）ので、件数を数えない。
   */
  readonly category?: string;
  /**
   * 校正のまとめ実行（選ぶ画面と走らせる列）に入るか（作者の指示、2026-11-08）。
   *
   * 「「矛盾」までは校正で良いとして、冒頭分析と伏線の検知は校正ではないと
   * 思われます。一括処理からはずしてください」。冒頭診断と伏線の検知だけが偽。
   * **表からは消さない**——「新作をひと通り仕上げる」（`finishNewWork.ts`）は
   * 全件を引いて走らせ続ける（作者の指示「可能なことをすべて一気に」）。
   * 詳細メニューからの単独実行も残る。
   */
  readonly inSuite: boolean;
  /**
   * 原稿エディターの「校正一括実行（この話）」に並ぶか（作者の答え 2026-11-27。設計書6.25）。
   *
   * 話1つに範囲を絞っても意味が変わらないものだけが真。**表記ゆれは偽**——作品の
   * 中で表記をそろえる校正なので、話1つに絞ると「この話の中でそろえる」別物になる
   * （品書きには「表記ゆれ（作品全体）」が別に並ぶ）。
   */
  readonly episodeScoped: boolean;
}

/** まとめ実行の入口。`package.json` と詳細メニューが同じIDを使う */
export const PROOFREADING_SUITE_COMMAND = "novelai.runProofreadingSuite";

/** 前回の選択の控え（`globalState`）の鍵 */
export const PROOFREADING_SUITE_SELECTION_KEY =
  "novelai.proofreadingSuite.selection";

/**
 * 「校正一括実行（この話）」の前回の選択の控えの鍵（作者の答え 2026-11-27）。
 *
 * **作品全体の控えと分ける。** 話の道には表記ゆれが並ばないので、同じ鍵に書くと
 * 話の道で走らせるたびに作品全体の控えから表記ゆれが落ちる
 */
export const PROOFREADING_EPISODE_SELECTION_KEY =
  "novelai.proofreadingSuite.episodeSelection";

/**
 * 実行の確認の窓で［実行］を押したときの AI（`aiSignature`）の控え。**作品ごと・範囲ごと
 * （作品全体／この話）・校正ごと**に持つ。「前回と同じ組で実行」で窓を省くとき、AI が
 * 替わっていないかをこれと比べる
 */
export const PROOFREADING_CONFIRMED_AI_KEY =
  "novelai.proofreadingSuite.confirmedAi";

/** 選ぶ画面の先頭の行「前回と同じ組で実行」の印 */
export const SAME_AS_LAST_ID = "same";

/**
 * 検知の機能の全件と、その順番（まとめ実行に入らないものも含む）。
 *
 * **軽いものから重いものへ並べる**（設計書6.80）。表記ゆれは機械判定で
 * すぐ終わり、伏線は全話をAIで読む。先に軽い結果が届くほうが、待ちながら
 * 読み始められる。**選んだ順では走らせない。**
 *
 * 校正のまとめ実行が使うのは、このうち `inSuite` のもの（`PROOFREADING_CHECKS`）。
 * 全件を引くのは「新作をひと通り仕上げる」。
 */
export const CHECK_FEATURES: readonly ProofreadingCheck[] = [
  {
    id: "notation",
    label: "表記ゆれ",
    command: "novelai.checkNotation",
    inSuite: true,
    episodeScoped: false,
    usesAI: false,
    category: "表記ゆれ",
  },
  {
    id: "typos",
    label: "誤字脱字",
    command: "novelai.checkTypos",
    inSuite: true,
    episodeScoped: true,
    usesAI: true,
    category: "誤字脱字",
  },
  {
    id: "proofread",
    label: "推敲",
    command: "novelai.checkProofread",
    inSuite: true,
    episodeScoped: true,
    usesAI: true,
    category: "推敲",
  },
  {
    /*
      異字同訓（設計書6.9.4）。推敲の隣に並べ、はじめから選んでおく（作者の決定
      2026-12-26、台帳 D0079「最初から入れる」。見逃し・誤検出の測りを見たうえでの答え）
    */
    id: "ijiDokun",
    label: "異字同訓",
    command: "novelai.checkIjiDokun",
    inSuite: true,
    episodeScoped: true,
    usesAI: true,
    category: "異字同訓",
  },
  {
    // 結果は文書として開く。提案パネルへは出ないので分類を持たない
    id: "opening",
    label: "冒頭診断",
    command: "novelai.checkOpening",
    inSuite: false,
    episodeScoped: false,
    usesAI: true,
  },
  {
    id: "deviations",
    label: "プロット逸脱",
    command: "novelai.checkDeviations",
    inSuite: true,
    episodeScoped: true,
    usesAI: true,
    category: "プロット逸脱",
  },
  {
    id: "contradictions",
    label: "矛盾",
    command: "novelai.checkContradictions",
    inSuite: true,
    episodeScoped: true,
    usesAI: true,
    category: "矛盾",
  },
  {
    id: "foreshadows",
    label: "伏線の検知",
    command: "novelai.checkForeshadows",
    inSuite: false,
    episodeScoped: false,
    usesAI: true,
    category: "伏線の候補",
  },
];

/**
 * 校正のまとめ実行で選べる機能（設計書6.80）。
 *
 * 冒頭診断と伏線の検知は入らない（作者の指示、2026-11-08）。前の版の控えに
 * 2つのidが残っていても、`sortToRunOrder` がここに無いidを捨てるので走らない。
 */
export const PROOFREADING_CHECKS: readonly ProofreadingCheck[] =
  CHECK_FEATURES.filter((check) => check.inSuite);

/**
 * はじめて開いたときに選ばれているもの（設計書6.80）。
 *
 * 逸脱を外してあるのは、**前提が要る**ためである（プロットが無いと、
 * 走らせても指摘が出ないか的外れになる）。冒頭診断と伏線の検知は、
 * そもそもまとめ実行に入らない（2026-11-08）。
 *
 * **ここを増やしても、前に選んだ組のある人の並びは替わらない。** 覚えているのは走らせた
 * 組そのもので、覚えがあればそれを使う（`parseStoredSelection`）。
 */
export const DEFAULT_PROOFREADING_CHECK_IDS: readonly ProofreadingCheckId[] = [
  "notation",
  "typos",
  "proofread",
  "ijiDokun",
  "contradictions",
];

/**
 * 原稿エディターの「校正一括実行（この話）」で選べる機能（作者の答え 2026-11-27）。
 *
 * まとめ実行の並びのうち、話1つに絞れるもの（`episodeScoped`）。並びの順は
 * 作品全体と同じ（軽いものから重いものへ）。
 */
export const EPISODE_PROOFREADING_CHECKS: readonly ProofreadingCheck[] =
  PROOFREADING_CHECKS.filter((check) => check.episodeScoped);

/**
 * 「校正一括実行（この話）」をはじめて開いたときに選ばれているもの。
 *
 * **作品全体の既定から、並ばないもの（表記ゆれ）を抜いただけにする。** 別の
 * 組を決めると、2つの道で「はじめに選ばれているもの」の理由が食い違う
 */
export const DEFAULT_EPISODE_CHECK_IDS: readonly ProofreadingCheckId[] =
  DEFAULT_PROOFREADING_CHECK_IDS.filter((id) =>
    EPISODE_PROOFREADING_CHECKS.some((check) => check.id === id)
  );

/**
 * 選ばれたidを、走らせる順に並べ直す。
 *
 * 知らないid（古い控え）は捨て、同じidが2つあっても1度しか走らせない。
 *
 * @param pool 選べる機能の並び。既定は作品全体のまとめ実行。「校正一括実行（この話）」は
 *   `EPISODE_PROOFREADING_CHECKS` を渡す（並ばないidは捨てる）
 */
export function sortToRunOrder(
  ids: Iterable<string>,
  pool: readonly ProofreadingCheck[] = PROOFREADING_CHECKS
): readonly ProofreadingCheck[] {
  const chosen = new Set(ids);
  return pool.filter((check) => chosen.has(check.id));
}

/**
 * 作者が前に選んだ組。控えが無い・読めるものが1つも無いときは undefined
 * （`parseStoredSelection` は既定へ倒すので、「前回」の有無はこちらで見る）
 */
export function previousSelection(
  stored: unknown,
  pool: readonly ProofreadingCheck[] = PROOFREADING_CHECKS
): readonly ProofreadingCheckId[] | undefined {
  if (!Array.isArray(stored)) return undefined;
  const known = sortToRunOrder(
    stored.filter((value): value is string => typeof value === "string"),
    pool
  ).map((check) => check.id);
  return known.length > 0 ? known : undefined;
}

/**
 * 「前回と同じ組で実行」の行にチェックがあるまま決めたとき、前回の組を走らせるか。
 * 機能の側のチェックが前回のままのときだけ真。**全部外して行だけを残した回は偽**——
 * 操作があいまいなので、走らせるのは前回の組でも実行の確認の窓は省かない
 */
export function keepsPreviousSelection(
  pickedChecks: readonly string[],
  previous: readonly ProofreadingCheckId[]
): boolean {
  return (
    pickedChecks.length === previous.length &&
    previous.every((id) => pickedChecks.includes(id))
  );
}

/**
 * AI の印。**料金の有無と、本文の届く先（表示名に添える宛先）まで入れる**——プロバイダと
 * モデルが同じでも、有料になった・別の機械へ送る形になったときは、確認の窓を出し直す
 */
export function aiSignature(input: {
  providerId: string;
  model: string;
  isPaid: boolean;
  name: string;
}): string {
  return JSON.stringify([input.providerId, input.model, input.isPaid, input.name]);
}

/**
 * 控えに残す範囲の数の上限。登録を外した作品の分が溜まり続けないように、
 * 古く書いたものから捨てる（捨てられた作品は、次に確認の窓が1回出るだけ）
 */
export const CONFIRMED_AI_MAX_SCOPES = 100;

/** 控えの1件（作品と範囲ごと。`ai` は校正の id → `aiSignature`） */
export interface ConfirmedAiEntry {
  readonly scope: string;
  readonly ai: Readonly<Record<string, string>>;
}

/**
 * 控えの範囲の鍵。**作品全体と「この話」は分ける**——送る量が何十倍も違うので、
 * 1話で確かめたことを作品全体に効かせると、料金の断りの意味が無くなる。
 * 「この話」は話が替わっても同じ範囲として扱う
 */
export function confirmedAiScope(workId: string, episode: boolean): string {
  return JSON.stringify([workId, episode ? "episode" : "work"]);
}

/**
 * 控えを読む。形の合わないものは捨てる（捨てた分は窓を出し直す）。
 * 作品と範囲を持たない前の形は、確かめていない扱いにする
 */
export function parseConfirmedAi(stored: unknown): ConfirmedAiEntry[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown): ConfirmedAiEntry[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { scope, ai } = entry as { scope?: unknown; ai?: unknown };
    if (typeof scope !== "string" || typeof ai !== "object" || ai === null) return [];
    const signatures = Object.fromEntries(
      Object.entries(ai).filter(
        (pair): pair is [string, string] => typeof pair[1] === "string"
      )
    );
    return [{ scope, ai: signatures }];
  });
}

/** その範囲で確かめた AI（校正の id → `aiSignature`）。無ければ空 */
export function confirmedAiIn(
  entries: readonly ConfirmedAiEntry[],
  scope: string
): Readonly<Record<string, string>> {
  return entries.find((entry) => entry.scope === scope)?.ai ?? {};
}

/** その範囲の控えを書き換えて先頭へ置く。上限を超えた古いものは捨てる */
export function withConfirmedAi(
  entries: readonly ConfirmedAiEntry[],
  scope: string,
  ai: Readonly<Record<string, string>>
): ConfirmedAiEntry[] {
  return [{ scope, ai }, ...entries.filter((entry) => entry.scope !== scope)].slice(
    0,
    CONFIRMED_AI_MAX_SCOPES
  );
}

/** AI を使う校正のすべてが、前に窓で確かめたのと同じ AI か。分からないものが1つでもあれば偽 */
export function usesConfirmedAi(
  checks: readonly ProofreadingCheck[],
  featureOf: Readonly<Record<string, string>>,
  estimate: SuiteEstimate | undefined,
  confirmed: Readonly<Record<string, string>>
): boolean {
  return checks
    .filter((check) => check.usesAI)
    .every((check) => {
      const now = estimate?.aiByFeature?.[featureOf[check.id]];
      return now !== undefined && confirmed[check.id] === now;
    });
}

/**
 * 窓で［実行］されたあとの控え。AI が分からなかった校正の分は消す
 * （分からないまま走った回をまたいで、古い AI の確認が生き残らないように）
 */
export function confirmedAiAfterRun(
  checks: readonly ProofreadingCheck[],
  featureOf: Readonly<Record<string, string>>,
  estimate: SuiteEstimate | undefined,
  confirmed: Readonly<Record<string, string>>
): Record<string, string> {
  const next = { ...confirmed };
  for (const check of checks) {
    if (!check.usesAI) continue;
    const now = estimate?.aiByFeature?.[featureOf[check.id]];
    if (now === undefined) delete next[check.id];
    else next[check.id] = now;
  }
  return next;
}

/**
 * 「前回と同じ組で実行」の行の下に出す、送る量・AI・料金（実行の窓を省くぶん、ここで見せる）。
 * 1行で切れるので、**お金のことを頭に置く**
 */
export function describeSameAsLast(
  checks: readonly ProofreadingCheck[],
  estimate: SuiteEstimate | undefined
): string {
  const aiCount = checks.filter((check) => check.usesAI).length;
  if (aiCount === 0) return "AIは使いません";
  if (!estimate) return "送る量は、実行時にモデルの大きさから決まります";
  const total = aiCount * estimate.chunkCount;
  return [
    estimate.isPaid
      ? `有料。${paidPriceLine()}`
      : `無料（${describeSuiteRunTime(total, estimate)}）`,
    `使うAI：${estimate.providerNames.join("・")}`,
    `本文 ${withCommas(estimate.totalChars)}字・およそ${total}チャンク`,
  ].join("／");
}

/** 控えへ書く形（走らせる順のid配列） */
export function serializeSelection(
  checks: Iterable<{ readonly id: ProofreadingCheckId }>,
  pool: readonly ProofreadingCheck[] = PROOFREADING_CHECKS
): ProofreadingCheckId[] {
  return sortToRunOrder(
    [...checks].map((check) => check.id),
    pool
  ).map((check) => check.id);
}

/**
 * 控えを読む。
 *
 * **読めないものは既定に戻す。** 空のまま進めると、選択画面に何も
 * 選ばれていない状態で開き、作者は毎回1件ずつ選び直すことになる。
 */
export function parseStoredSelection(
  stored: unknown,
  pool: readonly ProofreadingCheck[] = PROOFREADING_CHECKS,
  defaults: readonly ProofreadingCheckId[] = DEFAULT_PROOFREADING_CHECK_IDS
): readonly ProofreadingCheckId[] {
  if (!Array.isArray(stored)) return defaults;
  const known = sortToRunOrder(
    stored.filter((value): value is string => typeof value === "string"),
    pool
  ).map((check) => check.id);
  return known.length > 0 ? known : defaults;
}

/**
 * 校正の各コマンドが、まとめ実行へ返す答え（設計書6.80）。
 *
 * **「止める」と「失敗した」を分ける**（0.33.7のレビュー）。0.33.6では
 * 結果を出さずに終わったものを一律で中止扱いにしていたが、**AIの失敗や
 * 応答の読み取り失敗は、次の検知を止める理由にならない**——レート上限も
 * 解析の失敗も、次の機能では起きないことのほうが多い。
 *
 * - `cancelled` … 作者が止めた・確認で取りやめた・前提が無い
 *   （AI未設定・作品未選択・本文なし）。**残りも走らせない**（同じ理由で
 *   また止まる）
 * - `failed` … 走ろうとして失敗した（AIエラー・応答を読めない・保存できない）。
 *   **次へ進み**、内訳に「◯◯は失敗しました」と出す
 * - `skipped` … 前提が足りなくて走らせなかった（プロットが無い・設定資料が
 *   無い）。**次へ進み**、内訳に「◯◯は飛ばしました（◯◯がまだ無いため）」
 *   と出す。**「失敗」とは別にする**——作者は「失敗しました」を見た時点で
 *   不具合を疑い、原因を探しに行く（実機確認 2026-09-06）。壊れてはおらず、
 *   足りないものを足せば走る、という違いが伝わらなければならない
 * - `completed` … 走り切った
 */
export type CheckOutcomeKind =
  | "completed"
  | "cancelled"
  | "failed"
  | "skipped";

export interface CheckCommandOutcome {
  readonly kind: CheckOutcomeKind;
  /**
   * まとめの知らせへ持ち越す一言（設計書6.80）。
   *
   * **確認を1回にした代わりに、機能ごとの警告を出す場が無くなった。**
   * 「突き合わせる設定資料がまだありません」は作者が次に何をするかを
   * 決める情報なので、黙って失敗にせず理由ごと持ち帰る。
   */
  readonly notes?: readonly string[];
  /**
   * 飛ばした短い理由（「プロットがまだ無いため」）。
   *
   * 内訳の括弧へそのまま入るので、**文末を作らない**（「〜ため」で切る）。
   * くわしい次の一手は `notes` のほうへ書く。
   */
  readonly reason?: string;
}

/**
 * 機能の関数が返す、走った結果（設定資料の抽出・各話あらすじ。精査 R15）。
 *
 * **真偽では取りやめと失敗を分けられない。** 確認で断った回も走って失敗した
 * 回も同じ `false` で、まとめ実行と案内の内訳が取りやめを「失敗しました」と
 * 言っていた（設計書6.104「見分けが付かないまま残っているもの」）。
 * コマンドの登録がこれを `CHECK_*` へ読み替える。
 */
export type FeatureRunResult = "done" | "cancelled" | "failed";

/** 結果を出さずに終わった（まとめ実行はここで止まる） */
export const CHECK_CANCELLED: CheckCommandOutcome = { kind: "cancelled" };

/** 走り切った（まとめ実行は次へ進む） */
export const CHECK_COMPLETED: CheckCommandOutcome = { kind: "completed" };

/** 走ろうとして失敗した（まとめ実行は次へ進み、内訳に失敗と書く） */
export const CHECK_FAILED: CheckCommandOutcome = { kind: "failed" };

/**
 * 理由つきの失敗。
 *
 * 前提が無くて走れなかったとき（設定資料が無い・プロットが無い）に使う。
 * **中止（`cancelled`）にしない**——残りの検知はその前提を要らないので、
 * ここで列を止めると関係のない機能まで走らずに終わる。
 */
export function checkFailed(...notes: string[]): CheckCommandOutcome {
  return { kind: "failed", notes };
}

/**
 * 前提が足りなくて走らせなかった。
 *
 * **`checkFailed` と分ける**（作者の指摘、2026-09-06）。プロットの無い
 * 作品でまとめ実行を走らせると「プロット逸脱は失敗しました」と出ており、
 * 作者はそこで不具合を疑って原因を探しに行った。**壊れていない**ことと、
 * 足りないものを足せば走ることを、内訳の1行で伝える。
 *
 * @param reason 括弧に入る短い理由（「プロットがまだ無いため」）
 * @param notes 次の一手（まとめの末尾へ並ぶ）
 */
export function checkSkipped(
  reason: string,
  ...notes: string[]
): CheckCommandOutcome {
  return { kind: "skipped", reason, notes };
}

/** コマンドが持ち帰った一言。持っていなければ空 */
export function outcomeNotesOf(outcome: unknown): string[] {
  if (typeof outcome !== "object" || outcome === null) return [];
  const notes = (outcome as { notes?: unknown }).notes;
  if (!Array.isArray(notes)) return [];
  return notes.filter((note): note is string => typeof note === "string");
}

/** コマンドが持ち帰った、飛ばした短い理由。持っていなければ空 */
export function outcomeReasonOf(outcome: unknown): string {
  if (typeof outcome !== "object" || outcome === null) return "";
  const reason = (outcome as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : "";
}

/**
 * 各検知のコマンドが受け取る、任意の第2引数（設計書6.80）。
 *
 * **メニューからの単独実行では渡らない。** 渡らなければ、これまでどおり
 * 機能ごとの確認が出る——単独で押した作者は、その1回ぶんの量と料金を
 * まだ知らされていない。
 */
export interface CheckRunOptions {
  readonly suite?: SuiteFeatureContext;
}

/**
 * まとめ実行から呼ばれていることを伝える印。
 *
 * `noteMissing` は**コマンドの登録側（`extension.ts`）が足す**。
 * まとめ実行が送るのは `{ confirmed: true }` だけなので、コマンドの
 * 境界をまたぐのは素の値だけである。
 */
export interface SuiteFeatureContext {
  /** まとめ実行が、量と料金の確認を先に1回だけ取ってある */
  readonly confirmed: true;
  /**
   * **実行の札（設計書6.76）は、まとめ実行が丸ごと持っている。**
   *
   * 作者の報告（2026-09-13）：「校正をまとめて実行と、資料生成の
   * まとめて抽出を時間差で実行したところ、途中で差し込まれたように
   * 見えます」。
   *
   * それまでは、まとめ実行が札を取らずに**各機能へ順に取らせていた**。
   * 機能と機能のあいだで札がいったん空くので、あとから押した
   * 「まとめて抽出」がそこへ入り、7工程のまとめ実行が3工程目で
   * 止まって待つことになった。**作者は時間差で押したのだから、
   * あとのものは後ろに並ぶはずである。**
   *
   * 札を持ったまま各機能を呼ぶので、機能側はもう取らない（取ると
   * 自分の持つ札を自分で待つ形になり、永久に進まない）。
   */
  readonly holdsRun?: true;
  /**
   * 原稿エディターの「校正一括実行（この話）」から来たときの、その話の場所（作者の答え
   * 2026-11-27）。**作品の走査が返した話の場所**を入れる（範囲の絞りが厳密な
   * 一致で比べる所があるため。入口の `extension.ts` の `manuscriptNodeFor` で直す）。
   *
   * 受けた機能は範囲を訊かずにこの話だけを見る（`resolveCheckScope`）。無ければ
   * 今までどおり作品全体
   */
  readonly onlyFile?: string;
  /**
   * 前提が無くて走れなかった理由を伝える口。
   *
   * **戻り値の型を増やさないための逃げ道である。** 各検知の戻り値は
   * それぞれ10項目近くあり、「前提が無い」ためだけに空の結果を組み立てると、
   * 呼び出し側が「走って0件だった」と読み違える。
   *
   * @param note まとめの末尾へ並ぶ、次の一手
   * @param reason 内訳の括弧に入る短い理由（「プロットがまだ無いため」）
   */
  readonly noteMissing?: (note: string, reason?: string) => void;
}

/**
 * 各検知の関数が受ける、まとめ実行まわりの任意項目（設計書6.80）。
 *
 * **5つの機能で同じものを持つので、置き場は1つにする。** 写しを作ると、
 * 片方だけ意味が変わったときに「まとめ実行なのに確認が出る機能」ができる。
 */
export interface SuiteAwareOptions {
  /**
   * まとめ実行から呼ばれている。
   *
   * 量と料金の確認は**まとめ実行が最初に1回だけ**取ってあるので、
   * 機能ごとの「続けますか」は出さない。**飛ばした中身は捨てず、
   * `logStep` へ残すこと**——逸脱検知の「小さめのモデルではほとんど
   * 働きません」のような断りは、その確認の中にしか書かれていない。
   */
  suiteConfirmed?: boolean;
  /**
   * **実行の札は、まとめ実行が持っている。** 自分で取らないこと。
   *
   * 取ると、自分の持つ札を自分で待つ形になり、永久に進まない
   * （`aiTurn.ts` の `alreadyHeld`）。
   */
  suiteHoldsRun?: boolean;
  /**
   * 前提が無くて走れなかった理由の伝え先（まとめ実行のときだけ渡る）。
   *
   * 単独実行では作者へ警告のダイアログを出せばよいが、まとめ実行では
   * 出す場が無い。理由を持ち帰って、最後のまとめへ一言として並べる。
   *
   * @param note まとめの末尾へ並ぶ、次の一手
   * @param reason 内訳の括弧に入る短い理由（「プロットがまだ無いため」）
   */
  noteMissing?: (note: string, reason?: string) => void;
}

/**
 * まとめ実行が実行の札を持っているか（コマンドの第2引数を読む）。
 *
 * **確認済みかどうかとは別に見る。** まとめ実行以外から
 * `suiteConfirmed` 相当の呼ばれ方をする道が増えたときに、
 * 札まで「持っているつもり」になると誰も取らないまま流れてしまう。
 */
export function isSuiteHoldingRun(options: unknown): boolean {
  return suiteContextOf(options)?.holdsRun === true;
}

/**
 * 「校正一括実行（この話）」から来たなら、その話の場所（コマンドの第2引数を読む）。
 * 作品全体のまとめ実行・単独の実行では undefined
 */
export function suiteOnlyFileOf(options: unknown): string | undefined {
  const onlyFile = suiteContextOf(options)?.onlyFile;
  return typeof onlyFile === "string" && onlyFile.length > 0
    ? onlyFile
    : undefined;
}

/** まとめ実行が確認を済ませているか（コマンドの第2引数を読む） */
export function isSuiteConfirmed(options: unknown): boolean {
  return suiteContextOf(options) !== undefined;
}

/** コマンドの第2引数から、まとめ実行の印を取り出す */
export function suiteContextOf(
  options: unknown
): SuiteFeatureContext | undefined {
  if (typeof options !== "object" || options === null) return undefined;
  const suite = (options as { suite?: unknown }).suite;
  if (typeof suite !== "object" || suite === null) return undefined;
  return (suite as { confirmed?: unknown }).confirmed === true
    ? (suite as SuiteFeatureContext)
    : undefined;
}

/**
 * 1チャンクにかかるおおよその秒数。**速さを測っていないときだけ使う**
 * （設計書6.8.19）。
 *
 * 誤字脱字検知が前から使っている見込み（`checkTypos.ts` の `estimateMinutes`）
 * と同じ値である。**新しい換算を作らない**——ここだけ別の数字にすると、
 * 単独で走らせたときとまとめ実行で目安が食い違う。
 *
 * 速さが台帳に入っていれば、送る量と速さから出した1チャンクぶんの見積もり
 * （`SuiteEstimate.chunkTime`）に替わる。CPUだけの機械ではこの15秒が
 * 何倍も外れる（ノートPCの実機、2026-09-23。人物抽出で15倍）。
 */
export const SECONDS_PER_CHUNK = 15;

/** まとめ実行の確認に出す、送る量とAIの見積もり */
export interface SuiteEstimate {
  /** 本文の総文字数 */
  readonly totalChars: number;
  /** 1機能あたりのチャンク数 */
  readonly chunkCount: number;
  /** 使うAIの名前（機能別に割り当てていれば複数になる） */
  readonly providerNames: readonly string[];
  /** 1つでも有料なら真 */
  readonly isPaid: boolean;
  /**
   * 機能の割り当てごとの AI の印（`aiSignature`）。「前回と同じ組」で窓を省いてよいかを
   * 比べる。割り当ての決まらない機能は載らない
   */
  readonly aiByFeature?: Readonly<Record<string, string>>;
  /**
   * 1チャンクぶんの所要時間の見積もり（設計書6.8.19）。**機能ごとの割当の
   * 速さを平均したもの**（`features/proofreadingSuite.ts` の
   * `collectEstimateForFeatures`）。無ければ `SECONDS_PER_CHUNK` の決め打ち。
   */
  readonly chunkTime?: CallTimeEstimate;
}

/**
 * まとめ実行の確認に出す、所要時間の目安（「目安 ◯ 分程度（出どころ）」）。
 *
 * **2つの確認（校正のまとめ実行・新作の仕上げ）で同じ関数を使う。** 言い方は
 * 単独の機能の確認と同じ部品（`describeCallTimeEstimate`）に寄せ、
 * 決め打ちなら決め打ちだと名乗らせる。
 */
export function describeSuiteRunTime(
  totalChunks: number,
  estimate: SuiteEstimate
): string {
  const perChunk: CallTimeEstimate = estimate.chunkTime ?? {
    ms: SECONDS_PER_CHUNK * 1000,
    source: "fixed",
  };
  return describeCallTimeEstimate({
    ms: perChunk.ms * totalChunks,
    source: perChunk.source,
    // 何を測っていないかも連れて歩く（名乗りがそれを名指しする）
    unmeasured: perChunk.unmeasured,
  });
}

/** 確認の文面が要るのは、名前とAIを使うかの2つだけ */
export interface SuiteConfirmCheck {
  readonly label: string;
  readonly usesAI: boolean;
}

export interface SuiteConfirmInput {
  readonly workTitle: string;
  /**
   * 走らせる機能（走る順）。
   *
   * **名前の並びも「AIを使う数」も、この1つの配列から数える**（作者の指摘、
   * 2026-09-06）。以前は名前の配列と件数を別々に受けており、
   * 「走らせるもの：表記ゆれ・誤字脱字・推敲・プロット逸脱・矛盾」（5つ）の
   * 直後に「選んだ4機能それぞれが…」と出て、**1つずれて見えていた**。
   * 数え方が2つあるかぎり、文面をどう直してもまた食い違う。
   */
  readonly checks: readonly SuiteConfirmCheck[];
  /** 見積もり。取れなければ省く（量の話をしない） */
  readonly estimate?: SuiteEstimate;
  /**
   * 「校正一括実行（この話）」のときの話の名前（ファイル名）。見出しでどの話を送るかを
   * 名乗る——作品の名前だけだと、全話ぶんを送ると読める
   */
  readonly episodeName?: string;
}

/**
 * まとめ実行の、**最初に1回だけ**出す確認（設計書6.80）。
 *
 * ## なぜ1回にするのか
 *
 * 7つの機能を順に呼ぶと、各機能の確認が7回出ていた。1回目に「実行」を
 * 押した作者は、残り6回も同じ意味で押す——押し続けるうちに中身を
 * 読まなくなるので、**確認としては働かなくなる。** 量と料金を1枚に
 * まとめて、選んだ直後に1度だけ問う。
 *
 * @returns 出す確認。AIを使う機能が1つも無ければ `undefined`（表記ゆれ
 *   だけを選んだときは、送る量も料金も発生しないので聞く意味が無い）
 */
export function buildSuiteConfirm(
  input: SuiteConfirmInput
): { message: string; detail: string } | undefined {
  const labels = input.checks.map((check) => check.label);
  const n = input.checks.filter((check) => check.usesAI).length;
  if (n === 0) return undefined;

  const estimate = input.estimate;
  const lines: string[] = [`実行するもの（この順）：${labels.join("・")}`];

  if (estimate) {
    lines.push(
      `本文 ${withCommas(estimate.totalChars)}字 / ${estimate.chunkCount}チャンク`
    );
  }
  if (estimate && estimate.providerNames.length > 0) {
    lines.push(`使うAI：${estimate.providerNames.join("・")}`);
  }
  lines.push("");

  /**
   * 何が本文を送るのかの言い方。
   *
   * **並べた名前の数と食い違わせない**（作者の指摘、2026-09-06）。
   * 全部がAIを使うなら「選んだ3機能それぞれが」でよいが、AIを使わない
   * 機能（表記ゆれ）が混ざると数が減るので、**減った理由を書く。**
   */
  const subject =
    n === labels.length
      ? `選んだ${n}機能それぞれが`
      : `選んだ${labels.length}件のうち、AIを使う${n}機能が`;

  if (estimate) {
    const total = n * estimate.chunkCount;
    // **かけ算を見せる。** 「36チャンク」とだけ書くと、1機能ぶんだと
    // 読まれる。機能の数だけ本文を送り直すことが、ここでいちばん重い
    //
    // **「最大」とは言わない**（2026-09-19の実機。`finishNewWork.ts` と
    // 同じ理由）。この数は本文の量だけを割ったもので、指示や参照資料の
    // ぶんは入っていない。上限に入らないチャンクは送る直前に分け直される
    lines.push(
      `${subject}本文をチャンクごとに送ります` +
        `（およそ ${n}×${estimate.chunkCount}＝${total}チャンク。` +
        "処理済みのチャンクは飛ばし、指示や参照資料が増えたぶんは" +
        "分かれて数が増えることがあります）。"
    );
    if (estimate.isPaid) {
      lines.push(paidPriceLine());
    } else {
      // 無料のAI（Ollama・LM Studio）では料金の話をしない。
      // 作者が知りたいのは「どれくらい待つか」だけである
      lines.push(
        `${describeSuiteRunTime(total, estimate)}。処理済みのぶんだけ短くなります。`
      );
    }
  } else {
    // 見積もりが取れない（モデルの詳細を引けない）ときでも、確認そのものは
    // 出す。押した覚えのないまま走り始めるのがいちばん困る
    lines.push(`${subject}、本文をAIへ送ります。`);
    if (estimate === undefined) {
      lines.push("送る量は、実行時にモデルの大きさから決まります。");
    }
  }

  lines.push("");
  // **このあと聞かれない、と先に言う。** 言わないと、作者は機能ごとの
  // 確認を待って画面の前を離れられない
  lines.push(
    "このあと機能ごとの確認は出しません。 本文は書き換えません。" +
      "途中で中止すると、残りは実行しません。"
  );

  return {
    message: input.episodeName
      ? `${input.workTitle} の「${input.episodeName}」を校正します。`
      : `${input.workTitle} の校正をまとめて実行します。`,
    detail: lines.join("\n"),
  };
}

/**
 * コマンドが返した印を読む。
 *
 * **何も返さないコマンドは、走り切ったものとして扱う。** 戻り値を持たない
 * 入口から呼ばれたときに、まとめ実行が勝手に止まってはいけない。
 */
export function outcomeKindOf(outcome: unknown): CheckOutcomeKind {
  if (typeof outcome !== "object" || outcome === null) return "completed";
  const kind = (outcome as { kind?: unknown }).kind;
  return kind === "cancelled" || kind === "failed" || kind === "skipped"
    ? kind
    : "completed";
}

/** 作者が止めた（＝残りも走らせない）か。**失敗はここに入らない** */
export function isCancelledOutcome(outcome: unknown): boolean {
  return outcomeKindOf(outcome) === "cancelled";
}

/** 進み具合の文字（「2/4：推敲」） */
export function describeStep(
  done: number,
  total: number,
  label: string
): string {
  return `${done}/${total}：${label}`;
}

/** 走らせ終わった1件と、そのあと提案パネルに残っていた件数 */
export interface SuiteStepResult {
  readonly label: string;
  /** 分類を持たない機能（冒頭診断）は数えない */
  readonly count?: number;
  /**
   * 走ろうとして失敗した。
   *
   * **件数は持たない**——結果が出ていないので、パネルに残っている数を
   * その機能の成果として並べると、前の実行の残りを今回の結果と読ませる。
   */
  readonly failed?: boolean;
  /**
   * 前提が足りなくて走らせなかった（プロットが無い・設定資料が無い）。
   *
   * **`failed` と分ける。** 「失敗しました」と出すと、作者はそこで
   * 不具合を疑って原因を探しに行く（実機確認 2026-09-06）。
   */
  readonly skipped?: boolean;
  /** 飛ばした短い理由（「プロットがまだ無いため」）。括弧に入る */
  readonly reason?: string;
  /**
   * まとめの末尾へ持ち越す一言（前提が無くて走れなかった理由など）。
   *
   * **「失敗しました」だけでは、作者はAIが落ちたのだと思う。** 走れなかった
   * 理由が「設定資料がまだ無い」なら、そう書けば次の一手が分かる。
   */
  readonly notes?: readonly string[];
}

export interface SuiteRunSummary {
  readonly done: readonly SuiteStepResult[];
  /** 中止で走らせなかったものの表示名。完走したら空 */
  readonly remaining: readonly string[];
  /**
   * AI が使えずに走らなかった・途中で止まったもの（設計書6.120.7）。
   *
   * **`done` に混ぜない。** 混ぜると提案パネルの残り（前の実行の指摘）を
   * その機能の今回の結果として数えてしまう（1.10.0 で「誤字脱字◯件」と出た）。
   */
  readonly notRun?: readonly SuiteNotRun[];
}

/**
 * AI が使えずに走らなかった1件（設計書6.120.7）。
 *
 * **id の型だけを開いてある**——支援機能全工程実行（`core/finishNewWork.ts`）も
 * 資料・あらすじの段を同じ形で持ち、同じ文の部品で書くため
 */
export interface SuiteNotRun<Id extends string = ProofreadingCheckId> {
  readonly id: Id;
  readonly label: string;
  readonly reason: AiBlockReason;
  /** プロバイダの表示名。**サービス名を決め打ちしない**（実装ルール5） */
  readonly aiName?: string;
  /** 送り始めてから止まった（真）か、始める前に止めた（偽）か */
  readonly during?: boolean;
  /**
   * 止まるまでに出た指摘の数（提案パネルの残り）。**止まった理由
   * （残高切れ・回数の上限・読み込めない）の段だけが持つ**——その機能は
   * 止まるまでの指摘をパネルへ出しているので、本物の指摘である。鍵の段は
   * 持たない（送る前・最初の送信で断られ、パネルの残りは前の実行のもの）
   */
  readonly count?: number;
  /** 作者が次に取れる操作（`recoveryForAIError` の文）。止まった理由のときだけ */
  readonly next?: string;
}

/**
 * 同じ理由（と同じ AI）の機能をまとめる。並びは最初に出てきた順。
 * 「誤字脱字・推敲は Claude の鍵が使えないので」と1文で言うため
 */
function groupNotRun<T extends { label: string; reason: AiBlockReason; aiName?: string }>(
  items: readonly T[],
  keyOf: (item: T) => string
): { labels: string[]; first: T }[] {
  const groups = new Map<string, { labels: string[]; first: T }>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.labels.push(item.label);
    else groups.set(key, { labels: [item.label], first: item });
  }
  return [...groups.values()];
}

/** 理由の言い方（「〇〇の鍵が使えない」）。文末と助詞は呼ぶ側が付ける */
function aiBlockPhrase(reason: AiBlockReason, aiName: string | undefined): string {
  const ai = aiName ? `${aiName} ` : "AI ";
  switch (reason) {
    case "keyRejected":
      return `${ai}の鍵が使えない`;
    case "unreachable":
      return `${ai}に届かない`;
    case "unset":
      return "使う AI が設定されていない";
    case "creditOut":
      return `${ai}の残高が足りない`;
    case "rateLimited":
      return `${ai}の回数の上限に達した`;
    case "modelLoadFailed":
      return `${ai}のモデルを読み込めなかった`;
  }
}

/**
 * 始める前の確認の窓に足す行（設計書6.120.7）。
 * 例：「誤字脱字・推敲は Claude の鍵が使えないので走りません。」
 */
export function describeAiBlockedBeforeRun(
  blocks: readonly { label: string; reason: AiBlockReason; aiName?: string }[]
): string {
  return groupNotRun(blocks, (block) => `${block.reason}|${block.aiName ?? ""}`)
    .map(
      ({ labels, first }) =>
        `${labels.join("・")}は${first.reason === "unset" ? "" : " "}` +
        `${aiBlockPhrase(first.reason, first.aiName)}ので実行しません。`
    )
    .join("\n");
}

/**
 * 理由の中でいちばん先に直すもの。鍵が使えない → 未設定 → 届かない の順。
 * ボタンは1つにする（種別ごとに次の操作を1つ。実装ルール5）
 */
export function primaryAiBlockReason(
  reasons: readonly AiGrayReason[]
): AiGrayReason | undefined {
  for (const reason of ["keyRejected", "unset", "unreachable"] as const) {
    if (reasons.includes(reason)) return reason;
  }
  return undefined;
}

/** 始める前の確認の窓の、直すボタン（理由ごとに1つ） */
export const AI_BLOCK_FIX_BUTTONS: Readonly<Record<AiGrayReason, string>> = {
  keyRejected: "鍵を直す",
  unset: "AIの設定",
  unreachable: "再試行",
};

/** 始める前の確認の窓の、走らせられる分だけ走らせるボタン */
export const AI_BLOCK_RUN_REST_BUTTON = "使える分だけ実行";
/** 始める前の確認の窓の、やめるボタン */
export const AI_BLOCK_CANCEL_BUTTON = "やめる";

/** 終わりのまとめの、走らなかった分を走らせ直すボタン（理由ごとに1つ） */
export const AI_NOT_RUN_RETRY_BUTTONS: Readonly<Record<AiGrayReason, string>> = {
  keyRejected: "鍵を直して、実行しなかった分だけ実行",
  unset: "AIを設定して、実行しなかった分だけ実行",
  unreachable: "実行しなかった分だけ実行",
};

/**
 * 走らせ直しの確認の見出し（作者の頼み 2026-12-06 の4）。
 * 例：「さっき走らなかった誤字脱字を走らせますか。」
 */
export function describeSuiteRetryQuestion(
  labels: readonly string[],
  episodeName?: string
): string {
  const where = episodeName ? `「${episodeName}」の` : "";
  return `さっき実行しなかった${where}${labels.join("・")}を実行しますか。`;
}

/**
 * 走らなかった1件の結果（「走りませんでした（Claude の鍵が使えないため）」）。
 * 全工程実行の紙の表の1マスにも使う（言い方を2通りにしない）
 */
export function describeAiNotRunResult(
  item: Pick<SuiteNotRun<string>, "reason" | "aiName" | "during" | "count">
): string {
  const why = `（${aiBlockPhrase(item.reason, item.aiName)}ため）`;
  /*
    **止まるまでに指摘が出ていれば、件数を消さない**（設計書6.120.7）。残高切れ・
    回数の上限で止まった機能は、それまでの指摘を提案パネルへ出している。
    「走りませんでした」と書くと、パネルの本物の指摘を作者が疑う。1件も出る前に
    止まったなら、走らなかったのと同じなのでそう言う
  */
  if (item.count !== undefined) {
    return item.count > 0
      ? `途中で止まりました${why}。ここまでの指摘 ${item.count}件`
      : `実行しませんでした${why}`;
  }
  return `${item.during ? "途中で止まりました" : "実行しませんでした"}${why}`;
}

/**
 * 終わりのまとめの、走らなかった機能の文（「誤字脱字は走りませんでした（…ため）」）。
 * 全工程実行の終わりの知らせも同じ文で書く。
 *
 * 止まった理由の段があれば、次の一手（`recoveryForAIError` の文）を末尾に
 * 1つずつ足す（同じ文は1回だけ）。各要素は句点を付けずに返す（呼ぶ側が
 * 「。」でつなぐ）
 */
export function describeAiNotRun(
  notRun: readonly Pick<
    SuiteNotRun<string>,
    "label" | "reason" | "aiName" | "during" | "count" | "next"
  >[]
): string[] {
  const lines = groupNotRun(
    notRun,
    // 件数を持つ段はまとめない（「誤字脱字・推敲は…ここまでの指摘 3件」と
    // 言うと、どちらの件数か分からない）
    (item) =>
      `${item.reason}|${item.aiName ?? ""}|${item.during ? 1 : 0}|` +
      `${item.count === undefined ? "" : `${item.label}|${item.count}`}`
  ).map(({ labels, first }) => `${labels.join("・")}は${describeAiNotRunResult(first)}`);
  const nexts = [
    ...new Set(
      notRun.flatMap((item) =>
        item.next ? [item.next.trim().replace(/。$/, "")] : []
      )
    ),
  ].filter((next) => next.length > 0);
  return [...lines, ...nexts];
}

/** 止まるまでに出た指摘の合計（まとめの「提案パネルで確認できます」に数える） */
export function countOfStoppedSteps(
  notRun: readonly Pick<SuiteNotRun<string>, "count">[]
): { readonly counted: number; readonly total: number } {
  const counted = notRun.filter((item) => item.count !== undefined);
  return {
    counted: counted.length,
    total: counted.reduce((sum, item) => sum + (item.count ?? 0), 0),
  };
}

/** 記録の種別の括弧（「種別：keyRejected、Claude」）。エラー文は入れない（実装ルール5） */
function aiBlockLogTail(item: { reason: AiBlockReason; aiName?: string }): string {
  return `（種別：${item.reason}${item.aiName ? `、${item.aiName}` : ""}）`;
}

/**
 * 記録の1行：段の途中で AI が使えず、走らなかった・止まった
 * （校正のまとめ実行と全工程実行で同じ形。どちらの記録も同じ言い方で追えるように）
 */
export function describeAiNotRunLog(
  runLabel: string,
  done: number,
  total: number,
  label: string,
  item: { reason: AiBlockReason; aiName?: string; during?: boolean; count?: number }
): string {
  return (
    `${runLabel} ${done}/${total} ${label} → ` +
    `AI が使えないため${item.during ? "途中で止まりました" : "走りませんでした"}` +
    (item.count !== undefined ? `（ここまでの指摘 ${item.count}件）` : "") +
    aiBlockLogTail(item)
  );
}

/** 記録の1行：始める前の確かめで AI が使えず、走らせなかった */
export function describeAiBlockedLog(
  runLabel: string,
  item: { label: string; reason: AiBlockReason; aiName?: string }
): string {
  return (
    `${runLabel} ${item.label} → 始める前の確かめで AI が使えないため走らせませんでした` +
    aiBlockLogTail(item)
  );
}

/**
 * 終わったときの1通知（設計書6.80）。
 *
 * **走らなかったものを黙らない。** 「終わりました」とだけ出すと、
 * 中止で飛ばした機能まで済んだと読める。
 */
export function describeSuiteResult(
  summary: SuiteRunSummary,
  /**
   * 原稿エディターの「校正一括実行（この話）」から来たときは、話の道の言い方にする
   * （作者の答え 2026-11-27「分ける」。押した名前と知らせの言葉をそろえる）
   */
  scope: "work" | "episode" = "work"
): string {
  const wording =
    scope === "episode"
      ? { prefix: "校正一括実行（この話）", complete: "校正一括実行（この話）が済みました。" }
      : { prefix: "校正をまとめて実行", complete: "校正をまとめて実行しました。" };
  /*
    **AI が使えずに走らなかったものを、いちばん先に書く**（設計書6.120.7。
    届いていないことを先に、済んだことはあとに）。1.10.0 では鍵の失敗が右下の
    知らせだけに出て、まとめは「校正をまとめて実行しました。誤字脱字◯件」で
    始まり、作者は誤字脱字が動いたと読んだ
  */
  const notRun = summary.notRun ?? [];
  if (notRun.length > 0) {
    const notRunText = `${wording.prefix}：${describeAiNotRun(notRun).join("。")}。`;
    const stopped = countOfStoppedSteps(notRun);
    const rest = describeSuiteResult({ done: summary.done, remaining: summary.remaining }, scope);
    // 残りの文の頭（「校正をまとめて実行しました。」）は、走らなかったものがあるので言わない
    let withoutHead = rest.startsWith(wording.complete)
      ? rest.slice(wording.complete.length)
      : rest.startsWith(`${wording.prefix}：`)
        ? rest.slice(wording.prefix.length + 1)
        : rest;
    /*
      **途中で止まった段の指摘も、パネルの話に数える**（設計書6.120.7）。数えないと、
      止まった誤字脱字に3件あるのに「手を付ける指摘は残っていません」と並ぶ
    */
    if (stopped.total > 0) {
      const none = "手を付ける指摘は残っていません。";
      const panel = "提案パネルで確認できます。";
      if (withoutHead.includes(none)) withoutHead = withoutHead.replace(none, panel);
      else if (!withoutHead.includes(panel)) withoutHead = `${withoutHead}${panel}`;
    }
    return `${notRunText}${withoutHead}`;
  }
  if (summary.done.length === 0) {
    // 走らせるものを選んだのに1件も走らなかったのなら、**黙らない**
    // （1件目で止まると通知がゼロだった。0.33.7のレビュー）
    if (summary.remaining.length === 0) return "";
    return (
      `${wording.prefix}：1件も実行せずに止まりました` +
      `（残り：${summary.remaining.join("・")}）。`
    );
  }

  const head =
    summary.remaining.length > 0
      ? `${wording.prefix}：ここまで実行しました（残り：${summary.remaining.join(
          "・"
        )}）。`
      : wording.complete;

  const parts = summary.done.map((step) => {
    // **「飛ばした」を「失敗」と言わない**（作者の指摘、2026-09-06）。
    // プロットの無い作品で「プロット逸脱は失敗しました」と出ており、
    // 作者はそこで不具合を疑った。壊れてはおらず、足りないものがあるだけ
    if (step.skipped) {
      return step.reason
        ? `${step.label}は飛ばしました（${step.reason}）`
        : `${step.label}は飛ばしました`;
    }
    if (step.failed) return `${step.label}は失敗しました`;
    return step.count === undefined
      ? `${step.label}（結果は別の文書に出しました）`
      : `${step.label}${step.count}件`;
  });

  // 件数を持つ機能が1つも無いときは、パネルの話をしない
  const counted = summary.done.filter(
    (step) => !step.failed && !step.skipped && step.count !== undefined
  );
  const total = counted.reduce((sum, step) => sum + (step.count ?? 0), 0);
  const tail =
    counted.length === 0
      ? ""
      : total > 0
        ? "提案パネルで確認できます。"
        : "手を付ける指摘は残っていません。";

  // 走れなかった理由は最後に並べる。件数の内訳に混ぜると、どれが結果で
  // どれが断りなのか読み分けられなくなる
  const notes = summary.done.flatMap((step) => step.notes ?? []).join("");

  return `${head}${parts.join("・")}。${tail}${notes}`;
}

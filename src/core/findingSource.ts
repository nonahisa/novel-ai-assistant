/*
  **`paths` ではなく `pathText` を読む**（2026-10-01）。`paths` は `toUri` のために
  `vscode` を読み込むので、外から指摘を置く道（MCP の束）がここを通ると
  束が起動した瞬間に落ちる。使うのは文字列の組み立てだけである
*/
import * as path from "./pathText";
import { relocateQuote } from "./relocateQuote";
import { FACT_CONTRADICTION_CATEGORY } from "./factContradiction";
import { MISREAD_FINDING_LABEL } from "./readingMisreadLabel";
import {
  findingId,
  type Finding,
  type FindingCategory,
  type FindingComparison,
  type FindingFingerprint,
  type FindingOrigin,
  type FindingProducer,
} from "../models/finding";
import type { FactContradictionMark } from "../models/allowedFactContradiction";

/**
 * 検知が出した指摘を、数日残す形（`models/finding.ts`）へ写すところ
 * （設計書6.96）。
 *
 * ## 対応表を1つしか置かない
 *
 * **残す側**（提案パネルの `replaceContents`）と**戻す側**
 * （`features/primeFindings.ts`）が、同じ表を見る。片方だけを直すと、
 * 残したのに戻らない指摘や、戻したのに判断が別の番号へ足される指摘が
 * できる——どちらも画面からは「消えた」としか見えない。
 *
 * ## `vscode` に触らない
 *
 * 本文の読み込みは `features` 側の仕事である。ここは「本文の文字列を
 * 渡されたら、1件を組む」だけを受け持つので、単体で試せる。
 */

/** 戻すときに、提案パネルのどちらの形で組むか */
export type FindingShape =
  /** 本文の置き換え（`ProposalViewItem`）。適用の道がある */
  | "item"
  /** 食い違い（`ContradictionViewItem`）。適用の道は無い */
  | "contradiction";

/**
 * 提案パネルの分類名 → 残すときの種類。
 *
 * **ここに無い分類は残さない。** 残さないものには理由がある。
 *
 * - **編集部からの提案**：`proposals.jsonl` に既に永続している（5.6.1.1）
 * - **設定資料の更新・伏線の候補**：`.aiwriter/pending-characters/` に
 *   既に永続している。そもそも本文の指摘ではない
 * - **名前の付け替え**：「資料にも反映」と対になった一続きの操作で、
 *   対応表を `workspaceState` に預けている。数日後に置き換えだけが
 *   戻ってきても、資料と噛み合わない
 * - **単話プロット・単話プロットと本文**：指しているのが本文ではなく
 *   プロットのファイルで、飛び先も押せる口も本文の指摘とは違う。
 *   戻すと「押しても何も起きない口」ができる
 *
 * **検知を足したら、ここへ1行足す。** 足し忘れると記録されないので、
 * `test/unit/models/findingRecording.test.ts` が実際の検知の口を通して見張る。
 */
const RECORDED: ReadonlyMap<
  string,
  { category: FindingCategory; shape: FindingShape }
> = new Map<string, { category: FindingCategory; shape: FindingShape }>([
  ["誤字脱字", { category: "typo", shape: "item" }],
  ["表記ゆれ", { category: "notation", shape: "item" }],
  ["推敲", { category: "proofread", shape: "item" }],
  // 異字同訓（設計書6.9.4）。推敲の観点の1つ。分類名を残すので、戻すときは「異字同訓」のタブへ
  ["異字同訓", { category: "proofread", shape: "item" }],
  ["矛盾", { category: "contradiction", shape: "contradiction" }],
  [
    FACT_CONTRADICTION_CATEGORY,
    { category: "contradiction", shape: "contradiction" },
  ],
  ["プロット逸脱", { category: "deviation", shape: "contradiction" }],
  /*
    読み間違いの見込み（設計書6.42.5）。AIの検知ではないが、修正案（その場所へ振るルビ）を持つ
    本文の置き換えなので、提案パネルにも並べ、［適用］と校正・メモパネルの［ここにルビを振る］を
    同じ当て方（ハッシュの照合・文字コードと改行の保持・［戻す］）に乗せる
  */
  [MISREAD_FINDING_LABEL, { category: "other", shape: "item" }],
]);

/**
 * 分類名を残していなかった記録の、戻し先（種類 → 分類名）。
 *
 * **0.68.2 までの記録のためだけにある。** いまは分類名（`Finding.label`）を
 * そのまま残すので、ここは通らない。古い記録を黙って捨てないために置く
 * ——「矛盾（事実の照合）」で出たものは「矛盾」のタブへ入るが、
 * 出ないよりはよい。
 */
const LEGACY_RESTORED: ReadonlyMap<
  FindingCategory,
  { shape: FindingShape; panelCategory: string }
> = new Map<FindingCategory, { shape: FindingShape; panelCategory: string }>([
  ["typo", { shape: "item", panelCategory: "誤字脱字" }],
  ["notation", { shape: "item", panelCategory: "表記ゆれ" }],
  ["proofread", { shape: "item", panelCategory: "推敲" }],
  ["contradiction", { shape: "contradiction", panelCategory: "矛盾" }],
  ["deviation", { shape: "contradiction", panelCategory: "プロット逸脱" }],
]);

/**
 * 残す分類名の一覧（校正・メモパネルの選び口に並びうる指摘の種類）。
 *
 * **色の表の取りこぼしの見張りに使う**（`test/unit/core/noteTones.test.ts`）。
 * 検知を足して上の表へ1行足したのに、色の表（`core/sceneMemoRows.ts` の
 * `FINDING_TONES`）へ足し忘れると、そこで落ちる
 */
export function recordedFindingLabels(): string[] {
  return [...RECORDED.keys()];
}

/** その分類の指摘を残すか。**残さないなら `undefined`** */
export function findingCategoryOf(
  panelCategory: string
): FindingCategory | undefined {
  return RECORDED.get(panelCategory)?.category;
}

/**
 * その指摘をどう戻すか。**戻し方の無い種類（`other`）は `undefined`**。
 *
 * **分類名（`label`）を先に見る**（設計書6.88.9）。「矛盾」と
 * 「矛盾（事実の照合）」は同じ種類だが別のタブで、作者はこの2つを
 * 並行させて見比べる。種類から決めると片方へ混ざる。
 */
export function findingRestoreOf(
  finding: { category: FindingCategory; label?: string }
): { shape: FindingShape; panelCategory: string } | undefined {
  const label = finding.label ?? "";
  const recorded = label ? RECORDED.get(label) : undefined;
  if (recorded) return { shape: recorded.shape, panelCategory: label };
  return LEGACY_RESTORED.get(finding.category);
}

/**
 * 校正・メモパネルの［直す］1手で本文へ当ててよい指摘か（設計書6.96.5。
 * 作者の裁定 2026-10-03「［直す］1手で本文が直る」）。
 *
 * **本文の置き換えの形で、修正案があるものだけ。** 矛盾・逸脱は直し方を
 * 作者が決めるので当てる道が無く、推敲には修正案の無い指摘がある
 * （提案パネルでも［適用］を出さない——`proposalPanelHtml.ts` の `hasFix`）。
 * 当てられないものは、これまでどおり提案パネルへ渡す。
 */
export function findingAppliesDirectly(finding: {
  category: FindingCategory;
  label?: string;
  suggestion: string;
}): boolean {
  return (
    findingRestoreOf(finding)?.shape === "item" && finding.suggestion !== ""
  );
}

/**
 * 残す1件の中身（提案パネルの形から、残す形への中継ぎ）。
 *
 * **記録するときも、判断を足すときも、ここを通す。** 番号（`id`）は
 * 中身から決まるので、片方が別の形で組むと**同じ指摘に別の番号が付き、
 * 退けた記録がどこにも効かなくなる**。
 */
export interface FindingDraft {
  /** 本文のありか（絶対パス。作品の外なら、そのままの形） */
  filePath: string;
  /** 検知したときの行番号（1始まり） */
  line: number;
  /** 本文に実在するはずの原文 */
  original: string;
  /** 置き換える範囲。無い指摘もある（矛盾など） */
  target: string;
  /** `Finding.targetOffset`。あるときだけ番号に混ざる（`findingId`） */
  targetOffset?: number;
  /** `Finding.lineAtDetection`。**番号には混ぜない** */
  lineAtDetection?: string;
  /** 置き換えた後。無い指摘もある */
  suggestion: string;
  /** なぜ挙げたか */
  message: string;
  category: FindingCategory;
  /** 記録したときの分類名（提案パネルのタブ名）。**戻し先はこれで決まる** */
  label: string;
  /** 左右に並べる指摘（矛盾・逸脱）。置き換えの指摘は持たない */
  compared?: FindingComparison;
  /**
   * どのAIが出した指摘か（設計書6.49.7）。**番号には混ぜない**
   * （`findingIdOf` は見ない）——同じ直しを別のモデルが出しても同じ指摘である
   */
  producer?: FindingProducer;
  /** 外から置いた指摘の出どころ（`Finding.origin`）。**番号には混ぜない** */
  origin?: FindingOrigin;
  /** 置いたときの本文の指紋（`Finding.fingerprint`） */
  fingerprint?: FindingFingerprint;
  /** 事実の照合の食い違いの中身（`Finding.fact`）。**番号には混ぜない** */
  fact?: FactContradictionMark;
}

/**
 * 左右に並べる指摘（矛盾・逸脱）の、残す1件の中身。**残さない分類なら `undefined`**。
 *
 * **提案パネル（`findingDraftOf` の矛盾の枝）と、提案パネルへ渡す前に
 * 「もう退けた番号か」を引く矛盾検知（事実の照合。設計書6.88.8）が同じものを通す。**
 * 番号は `original`（＝引用）・`target`・`suggestion`・分類から決まるので、
 * 片方だけ別に組むと、退けた記録が検知の側で効かなくなる。
 * `message`・`compared` は番号に入らない（呼ぶ側が要る分だけ渡す）。
 */
export function contradictionFindingDraft(
  label: string,
  row: {
    filePath: string;
    line: number;
    excerpt: string;
    message: string;
    compared?: FindingComparison;
    fact?: FactContradictionMark;
  }
): FindingDraft | undefined {
  const category = findingCategoryOf(label);
  if (!category) return undefined;
  return {
    filePath: row.filePath,
    line: row.line,
    original: row.excerpt,
    // 矛盾・逸脱は直し方を出さない。**空のまま残す**（無い値を作らない）
    target: "",
    suggestion: "",
    message: row.message,
    category,
    label,
    compared: row.compared,
    ...(row.fact ? { fact: row.fact } : {}),
  };
}

/**
 * 矛盾検知（事実の照合）の1件の、置き場での番号（設計書6.88.8）。
 *
 * 提案パネルがその行の［無視］で書く判断の番号と同じ値になる（どちらも
 * `contradictionFindingDraft` → `findingIdOf` を通す）。**行番号は番号に入らない**
 * ——本文の行がずれても、画面の行の番号（`f:チャンク:行:並び`）が変わっても同じ値になる。
 */
export function factContradictionFindingId(
  workFolder: string,
  issue: { filePath: string; line: number; excerpt: string }
): string | undefined {
  const draft = contradictionFindingDraft(FACT_CONTRADICTION_CATEGORY, {
    filePath: issue.filePath,
    line: issue.line,
    excerpt: issue.excerpt,
    // 番号に入らない。要るのは記録するときだけ
    message: "",
  });
  return draft && findingIdOf(workFolder, draft);
}

/**
 * 左右に並べる指摘（矛盾・逸脱）を、置き場の `message` に入れる1文にする。
 *
 * **提案パネル（`describeContradiction`）と、外から指摘を置く道
 * （MCP `novel.propose` の `kind: "finding"`）が同じものを通す。** 写しを
 * 置くと、同じ指摘が2通りの文で残る。
 */
export function describeComparison(compared: FindingComparison): string {
  const sentence = `${compared.leftLabel}：${compared.left}／${compared.rightLabel}：${compared.right}`;
  return compared.note ? `${sentence}（補足：${compared.note}）` : sentence;
}

/**
 * `Finding.file` の表記を決める——**作品フォルダーからの相対パス、区切りは `/`**。
 *
 * **ここがずれると全件が黙って消える。** 位置の探し直し
 * （`locateFindings`）は、渡された本文の `Map` をこの表記で引く。
 * 記録する側と画面側が別々に作ると、Windows の `\` と `/` が混ざるだけで
 * 1件も一致しなくなり、しかも**エラーにはならない**（「本文をまだ見て
 * いない」と区別が付かないため、黙って並ばないだけになる）。
 */
export function findingFileKey(workFolder: string, filePath: string): string {
  // 既に相対で渡されたものを、いまの作業フォルダー基準で解決し直さない
  const relative = path.isAbsolute(filePath)
    ? path.relative(workFolder, filePath)
    : filePath;
  return relative.split("\\").join("/");
}

/** `Finding.file` から、いまの手元のありかへ戻す */
export function findingFilePath(workFolder: string, file: string): string {
  return path.isAbsolute(file) ? file : path.join(workFolder, file);
}

/**
 * その指摘の番号。**記録する前でも、記録した後でも同じ値になる。**
 *
 * 判断（採った・退けた）はこの番号を指すので、適用したあとに
 * 呼び出し側が指摘の中身から作り直せる必要がある。
 */
export function findingIdOf(workFolder: string, draft: FindingDraft): string {
  return findingId(
    findingFileKey(workFolder, draft.filePath),
    draft.original,
    draft.target,
    draft.suggestion,
    draft.category,
    draft.label,
    draft.targetOffset
  );
}

/**
 * 1件を組む。**原文がいまの本文に無ければ組まない**（`undefined`）。
 *
 * 探し直しの鍵は原文である（6.96.3）。本文に無いものを残しても、
 * 開くたびに `locateFindings` が捨てるだけなので、置き場が太るだけ損である。
 * AIが本文に無い引用を返すことは実際にあるので、ここで濾す
 * （実装ルール3。**AIの出力を信用しない**）。
 *
 * @param text いまの本文（そのファイルの全文）
 * @param time 検知した時刻（ISO 8601）。**期限の起点**なので、
 *   1回の検知でまとめて同じ値を渡す
 */
export function buildFinding(
  workFolder: string,
  draft: FindingDraft,
  text: string,
  time: string
): Finding | undefined {
  // 検知したときの行がもう動いていることもある。**本文のほうから決め直す**
  const line = relocateQuote(text, draft.original, draft.line);
  if (line === undefined) return undefined;
  const file = findingFileKey(workFolder, draft.filePath);
  return {
    id: findingIdOf(workFolder, draft),
    time,
    file,
    hintLine: line,
    original: draft.original,
    target: draft.target,
    // 無い鍵は書かない（置き場の行を今までと同じ形に保つ）
    ...(draft.targetOffset === undefined ? {} : { targetOffset: draft.targetOffset }),
    ...(draft.lineAtDetection === undefined ? {} : { lineAtDetection: draft.lineAtDetection }),
    suggestion: draft.suggestion,
    before: neighborOf(text, line, -1),
    after: neighborOf(text, line, +1),
    message: draft.message,
    category: draft.category,
    label: draft.label,
    compared: draft.compared,
    producer: draft.producer,
    // 中のAIの指摘は持たない。**無い鍵は書かない**（置き場の行を太らせない）
    ...(draft.origin ? { origin: draft.origin } : {}),
    ...(draft.fingerprint ? { fingerprint: draft.fingerprint } : {}),
    ...(draft.fact ? { fact: draft.fact } : {}),
  };
}

/**
 * その行の、前（`-1`）か後ろ（`+1`）の**中身のある1行**。
 *
 * **1行でよい。** 探し直す側（`relocateQuote` の `narrowByContext`）は
 * 「前は最後の1行、後ろは最初の1行」しか見ないので、それ以上を持っても
 * 置き場が太るだけである。
 *
 * 空行は飛ばす。原稿は段落の間に空行を挟む形なので、隣をそのまま採ると
 * 空文字になり、**どの候補にも合ってしまって絞れない**。
 */
export function neighborOf(text: string, line: number, step: -1 | 1): string {
  const lines = text.split(/\r\n|\r|\n/u);
  for (let at = line - 1 + step; at >= 0 && at < lines.length; at += step) {
    if (lines[at].trim().length > 0) return lines[at];
  }
  return "";
}

/**
 * その文の行が本文の何行目か（1始まり）。同じ文の行が2つ以上あるときは、検知したときの前後の行が
 * いちばん多く合う1行だけを返す。**決まらなければ `undefined`**——行番号の近さでは決めず、記録した
 * 行番号にも同じ文の行があって、前後の片方しか合わない行と食い違うときも決めない
 */
export function lineAmongTwins(
  text: string,
  lineText: string,
  finding: Pick<Finding, "before" | "after" | "hintLine">
): number | undefined {
  const twins = text.split("\n").flatMap((line, index) => (line === lineText ? [index + 1] : []));
  if (twins.length < 2) return twins[0];
  // 片方だけ空なのは、話の頭か終わりの行だったということ。両方とも空なら手がかりが無い
  if (finding.before === "" && finding.after === "") return undefined;
  const scores = twins.map(
    (line) =>
      Number(neighborOf(text, line, -1) === finding.before) + Number(neighborOf(text, line, 1) === finding.after)
  );
  const best = Math.max(...scores);
  if (best === 0 || scores.indexOf(best) !== scores.lastIndexOf(best)) return undefined;
  const found = twins[scores.indexOf(best)];
  return best < 2 && found !== finding.hintLine && twins.includes(finding.hintLine) ? undefined : found;
}

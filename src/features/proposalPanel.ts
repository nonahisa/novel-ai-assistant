import * as vscode from "vscode";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import * as path from "../core/paths";
import { WorkEntry } from "../models/types";
import {
  readTextFile,
  sameFilePath,
  writeTextFilePreservingFormat,
  type WriteTextFileResult,
} from "../core/textFile";
import { runBodyEdit, runSerialized } from "../core/ledgerQueue";
import { appendAiActionLog } from "../core/typoIssueHistory";
import { dismissKey, TypoDismissedHistory } from "../core/typoIssueHistory";
import { parseEpisodeFileName } from "../core/episodeParser";
import type { TypoCheckIssue } from "./checkTypos";
import type { AcceptedContradiction as ContradictionIssue } from "../core/contradictionValidation";
import type {
  LocationContradictionIssue,
  LocationRecordIssue,
} from "../core/locationConsistency";
import type { DeviationIssue } from "./checkDeviations";
// 分類名（タブ）の定義は core が持つ。写しを作らない（設計書6.88）
import { FACT_CONTRADICTION_CATEGORY } from "../core/factContradiction";
import { buildProposalPanelHtml } from "../views/proposalPanelHtml";
import { diffChars, type DiffSegment } from "../core/inlineDiff";
import type { DiffEntry } from "../core/characterDiff";
import { KeepWordStore } from "../core/keepWordStore";
import { validateKeepWord } from "../models/keepWord";
// 「なぜ読みにくいか」の一文。外から指摘を置く道（MCP）も同じものを通す
import { proposalDetail } from "../core/proofreadValidation";
import { manualActor, recordEdit } from "../core/actorContext";
import { noteTypoDecision, noteTypoUndone } from "./typoLearning";
import { editHistoryFile } from "../core/editHistoryFormat";
import { isEditorMode } from "../core/actorContext";
import { ProposalStore } from "../core/proposalStore";
import { proposalId } from "../models/proposal";
import { normalizeFile } from "../models/fileLock";
import { tryGitUserName } from "../core/gitAttribution";
import {
  acceptProposal,
  confirmNotUnderReview,
  rejectProposal,
} from "./reviewProposals";
import { editorLoginForProposal } from "./editingSite";
// 指摘を数日残す（設計書6.96）。**配線はこのファイルの1か所だけ**
// （`replaceContents`）。検知ごとに写しを作ると、検知を足した人が
// 記録を忘れる形になる
import {
  contradictionFindingDraft,
  describeComparison,
  findingCategoryOf,
  findingIdOf,
  type FindingDraft,
  findingFilePath,
  lineAmongTwins,
  neighborOf,
} from "../core/findingSource";
import {
  type FindingApplyOutcome,
  applyFindingToText,
  carriedAimOf,
  type CarriedAim,
  carryFindingOverEdit,
  type LineEdit,
} from "../core/findingApply";
import {
  SAME_LINE_OVERLAP_REASON,
  carriedAimStands,
  carryAroundDetection,
  LINE_CHANGED_NOTE,
  AMBIGUOUS_AI_REASON,
  unsureAimReason,
  sessionLineEdits,
} from "../core/lineEditJournal";
import {
  canCheckFixedInText,
  rowStateInText,
  isQuoteGoneFromText,
  rowHoldsOtherPlace,
  type RowNeighbors,
} from "../core/findingFixedInText";
import {
  recordFindingDecision,
  recordLineEdit,
  recordFindings,
} from "./findingRecorder";
// **判断のあと、シーンメモの横の一覧にも効かせる**（設計書6.96.5）。
// あちらは本文の保存でしか読み直さないので、知らせないと片方だけ残る
import { refreshSceneMemoFindings, SCENE_MEMO_VIEW_TYPE } from "./sceneMemoPanel";
import { OPEN_SCENE_MEMOS_COMMAND } from "../core/sceneMemo";
import { isCommandAllowed } from "../core/editorMode";
import type { Finding, FindingProducer, FindingStatus, FindingView } from "../models/finding";
import {
  FINDING_FIXED_BY_AUTHOR_NOTE,
  FINDING_INTENTIONAL_NOTE,
  isIntentionalDecision,
} from "../models/finding";
import {
  ALLOWED_FACT_CONTRADICTIONS_FILE,
  allowedFactContradictionSides,
  allowedFactContradictionTitle,
  describeAllowedReach,
  type FactContradictionMark,
} from "../models/allowedFactContradiction";
import { AllowedFactContradictionStore } from "../core/allowedFactContradictionStore";
import { FindingStore } from "./findingStore";
// 「当てたもの」の行を、押した時点の本文で探し直す（作者の裁定 2026-10-04）
import { appliedPlaceOf, locateAppliedFinding } from "../core/appliedFindings";
import { aimAfterUndo } from "../core/findingEdits";
// 作者が採った・退けたを、指摘を出したモデルごとに数える（設計書6.49.7）
import {
  recordVerdictSubject,
  verdictFeatureOf,
  type VerdictStatus,
} from "../core/verdictTally";
import { appendVerdict } from "./verdictStore";
import {
  countIncoming,
  describeBadgeTooltip,
  foldSameFindings,
  isRemaining,
  mergeProposals,
  prepareDetected,
  aimKeyOf,
  renumberColliding,
  samePlace,
  sameAim,
  summarizeCategories,
  type CategorySummary,
  type IncomingCount,
  type WorkSummary,
  type AimedProposal,
} from "../core/proposalBuckets";
// **型だけを取る。** `AIRegistry` の実体は呼び出し側（extension.ts）が
// 作ったものを受け取るので、ここで束に取り込む必要がない
import type { AIRegistry } from "../ai/registry";
import { confirmLocalAiDestination, confirmPaidUsage } from "./aiConnectivity";
import {
  recheckProposal,
  type RecheckItem,
  type RecheckOutcome,
} from "./recheckProposal";
import { logFailure, logLine, logStep, useLogFile, workLog } from "../core/logger";
import { UTF8_CONVERT_HINT, asSentence } from "../core/utf8ConvertHint";
import { offerUtf8Conversion } from "./utf8ConvertOffer";
import {
  batchVerbFromLabel,
  describeRecordUpdateBatchLog,
} from "../core/recordUpdateLog";
import { MOVE_DESTINATION_KEY_PREFIX } from "../core/pendingNarratorMoves";
import {
  askNotationAdvice,
  describeNotationAdvice,
} from "./notationAdvice";
import type { NotationAdviceGroup } from "../prompts/notationAdvice";
import { carryAppliedPosition, locateAppliedSuggestion } from "../core/proposalUndo";
import { describeTargetOrdinal, originalStartIn, targetOffsetIn } from "../models/targetOffset";
// 飛び先の行は、指摘が持つ行番号ではなく引用から決め直す（設計書6.11）
import { relocateQuote } from "../core/relocateQuote";
import { readMemoMarkers } from "../core/memoMarkerStore";
import { arrivalLineOf } from "../core/proposalLineShift";
import { revealTextLocation } from "./revealLocation";
import { columnOfWebviewPanel } from "./editorColumn";
import { whenNoticePicked } from "../views/notify";
import { reloadOpenDocumentAfterWrite } from "./reloadAfterWrite";
import { openInDefaultEditor } from "../views/openDocument";
import { notifyDone } from "../views/notify";
// バックアップとの違い（設計書6.99.7）。分類名は記録の見出しと同じものを使う
import { BACKUP_DIFF_RECORD_KIND } from "../core/backupMerge";
import {
  bulkApprovalDetail,
  externalBulkTargets,
  hasExternalPending,
} from "../core/bulkApproval";
import {
  applyLineBlock,
  invertLineBlock,
  shiftedStartLine,
  type BackupHunkProposal,
  type LineBlock,
} from "../core/backupHunks";
import { createNonce } from "../core/webviewNonce";
import { IJI_DOKUN_CHOICES_FILE, IjiDokunChoiceStore } from "../core/ijiDokunChoiceStore";
import { ijiDokunGroupById } from "../core/ijiDokunTable";
import { localDateKey } from "../core/localDate";

/**
 * 提案パネル（誤字脱字）。
 *
 * **エディターの右の列に開く**（`reveal`。作者の指示、2026-09-23）。
 * シーンメモと同じ置き方で、本文を編集しながら横で見る。
 *
 * かつては出力・デバッグコンソールと同じ下段の領域（`WebviewViewProvider`）
 * だけに出していた。「下の提案等は混乱しそう」との指示で、**下段は既定で
 * 出さない**（設定 `novelai.proposals.showInBottomPanel` を入れれば出る）。
 * 下段の面も同じクラスが受け持ち、中身は1つだけ持って両方へ送る。
 *
 * 設計書6.11は誤字脱字／推敲／逸脱・間延び／矛盾を同じパネルに
 * タブ分けで統合する設計。ビューIDとコンテナ名は既にその前提で
 * 分類ごとに分けて出す（6.11.3で、分類を切り替えられるようにした）。
 */

export const PROPOSALS_VIEW_ID = "novelai.proposalsView";

/** エディターの列に開く提案パネルの種類（`createWebviewPanel` の viewType） */
export const PROPOSALS_PANEL_TYPE = "novelai.proposals";

/**
 * 提案パネルを右の列に開くコマンド（2026-09-23）。
 *
 * **パネルの中からも、このコマンドを通して開く。** 画面を開く処理を直に
 * 呼ぶと、結果を出すだけの試験まで画面の代役を用意することになる。
 * 引数 `{ preserveFocus: true }` で、フォーカスを奪わずに出す。
 *
 * **検知が終わったときに開くのは、校正・メモパネルに並ばない種類だけ**
 * （作者の裁定 2026-10-04。`showsInFindingsView`）。誤字脱字などは
 * 校正・メモパネル（`OPEN_SCENE_MEMOS_COMMAND`）のほうを開く。
 */
export const OPEN_PROPOSALS_COMMAND = "novelai.openProposals";

/**
 * 単話プロットの判定の分類名（設計書6.36.3）。
 *
 * **2つに分ける。** 分類は差し替えなので、同じ名前に載せると
 * 「本文と照合」を掛けた瞬間に「設計を検査」の結果が消える。
 * 見る場面も違う（書く前／書いたあと）。
 */
export const EPISODE_PLOT_CATEGORY = "単話プロット";
export const EPISODE_PLOT_CONTRAST_CATEGORY = "単話プロットと本文";

/**
 * 画面へ送る直前に、違うところと「再チェックできるか」を添える。
 *
 * **修正案の無い指摘がある**（推敲の「長すぎる文」など）。そのときは
 * 比べる相手がいないので、違うところは添えない。
 *
 * **再チェックは、修正案の有無に関わらず出す。** 作者は誤字脱字の指摘も
 * 手で書き直すし、修正案どおりに直すとも限らない（作者の依頼、2026-08-27）。
 * 出さないのは編集部からの提案だけで、あちらは承認・却下という別の
 * 片付け方を持っている。
 */
function forView(item: ProposalViewItem, category: string): ProposalViewItem {
  const shown: ProposalViewItem = {
    ...item,
    // **バックアップとの違いは再チェックしない**（設計書6.99.7）。AIの指摘
    // ではなく、2つの原稿の突き合わせなので、AIに訊き直すものが無い
    canRecheck: !item.proposalId && !item.lineBlock,
    fixedMark: fixedMarkOf(item),
    ordinalLabel: describeTargetOrdinal(item) || undefined,
  };
  const aimNote = aimNoteOf(item, category);
  if (aimNote) shown.recheckNote = [aimNote, item.recheckNote].filter(Boolean).join(" ");
  if (item.lineBlock) {
    // 1行を1行へ置き換えるときだけ、違うところを塗る（字下げの違いなど）。
    // 行の増減は、行ごと並べるほうが読める
    const block = item.lineBlock;
    return block.local.length === 1 && block.replacement.length === 1
      ? { ...shown, diff: diffChars(block.local[0], block.replacement[0]) }
      : shown;
  }
  if (!item.suggestion) return shown;
  return { ...shown, diff: diffChars(item.target, item.suggestion) };
}

/**
 * 断りの文の決め手（どの検知の指摘か）。置き場から戻した行は、理由の欄が分類名だけで、検知の理由は
 * `detail` にある
 */
function aimSourceOf(item: ProposalViewItem, category: string) {
  return {
    label: category,
    note: item.reason === category && item.detail ? item.detail : item.reason,
    original: item.original,
    target: item.target,
    carriedLine: item.carriedLine,
  };
}

/** まだ決めていない行のうち、押しても当てられないと分かっているものに添える文 */
function aimNoteOf(item: ProposalViewItem, category: string): string {
  if (item.status !== "pending") return "";
  if (item.targetOffset === -1) {
    return unsureAimReason(aimSourceOf(item, category), "もう一度検知してください。");
  }
  return item.lineChanged ? LINE_CHANGED_NOTE : "";
}

/**
 * 矛盾・プロット逸脱を、画面へ送る直前に整える。
 *
 * **こちらは常に再チェックを出す。** 矛盾も逸脱も作者へ直に出す指摘で、
 * 編集部の提案のような別の片付け方（承認・却下）を持たない。
 * それでも `forView` と同じく**送る直前に決める**——保存すると、
 * 出し分けの規則が変わったときに古い値を抱えた指摘が残る。
 *
 * 作者の依頼（2026-08-27）：「誤字をなおした後、再確認したい」。
 * 矛盾は「設定の『プラム』と本文の『プリム様』が食い違う」のように、
 * **直し方を作者が決める**指摘なので、直したかどうかは確かめるしかない。
 */
function contradictionForView(
  item: ContradictionViewItem
): ContradictionViewItem {
  // **出さないと決めた指摘だけを外す**（単話プロットの判定。設計書6.36.3）
  return {
    ...item,
    canRecheck: item.allowRecheck !== false,
    fixedMark: fixedMarkOf(item),
  };
}

/**
 * 灰色の行の出どころ（作者の知らせ 2026-12-06。設計書6.96.5）。
 *
 * - `text`：引いた文が本文から無くなった（保存のたびの照らし直しが決める。置き場に書かない）
 * - `author`：作者が［直した］を押した（作者の判断。置き場に判断の行を足す）
 * - `intentional`：作者が［これは意図的］を押した（事実の照合。容認リストへ入れる。6.88.8）
 *
 * どちらも消さずに灰色で一覧の下へ寄せ、［元に戻す］と［再チェック］を添える。
 * 再チェックの解消（P-23）の `resolved` は印を持たないので、今までどおり一覧から外れる
 */
export type FixedMark = "text" | "author" | "intentional";

export function fixedMarkOf(row: {
  status: string;
  fixedInText?: boolean;
  fixedByAuthor?: boolean;
  intentional?: boolean;
}): FixedMark | undefined {
  if (row.status === "dismissed" && row.intentional) return "intentional";
  if (row.status !== "resolved") return undefined;
  if (row.fixedByAuthor) return "author";
  if (row.fixedInText) return "text";
  return undefined;
}

/**
 * 灰色の行を一覧の下へ寄せる（作者の選んだ形 2026-12-06）。**並びは安定**で、
 * 灰色どうし・それ以外どうしの順は変えない。画面へ送る写しだけを並べ替え、
 * 持っている配列（行の位置で引く処理がある）は動かさない
 */
function greyLast<T extends { fixedMark?: FixedMark }>(rows: T[]): T[] {
  return [
    ...rows.filter((row) => row.fixedMark === undefined),
    ...rows.filter((row) => row.fixedMark !== undefined),
  ];
}

/**
 * 場所の位置関係の機械照合（設計書6.93.4）の1件を、矛盾の行にする。
 *
 * - **再チェックを出さない。** 再チェックは本文だけを読み直して AI に問うので、
 *   照らした物差し（設定資料の位置関係）が渡らない——確かめたことにならない
 * - **「伏線として登録」を出さない。** 2つの記述の食い違いで、後の展開への
 *   示唆ではない（事実の照合と同じ）
 * - **修正案を持たない。** どちらの記述が正しいかは作者にしか決められない
 * - 見出しは「もう一方の記述では」「この箇所では」。両方とも本文から抜いた関係なので、
 *   「設定では」と書くと作者は資料のほうを疑いに行ってしまう。「先の」とも書かない
 *   ——範囲で絞ったときは、飛ぶ先が先の話の記述になることがある
 */
export function locationContradictionView(
  issue: LocationContradictionIssue,
  index: number
): ContradictionViewItem {
  return {
    id: `l:${issue.kind}:${path.basename(issue.filePath)}:${issue.line}:${index}`,
    filePath: issue.filePath,
    fileName: path.basename(issue.filePath),
    // 本文のチャンクから出た指摘ではないので、指紋は持たない
    chunkHash: "",
    line: issue.line,
    excerpt: issue.excerpt,
    category: issue.category,
    settingSays: issue.settingSays,
    textSays: issue.textSays,
    note: issue.note,
    confidence: issue.confidence,
    status: "pending",
    canRegisterForeshadow: false,
    leftLabel: "もう一方の記述では",
    rightLabel: "この箇所では",
    openTarget: "settings",
    allowRecheck: false,
  };
}

/** 位置関係の照合が出した行か（AIの指摘と分けて入れ替えるときに使う） */
export function isLocationCheckRow(item: { id: string }): boolean {
  return item.id.startsWith("l:") || item.id.startsWith("lr:");
}

/**
 * 本文に置けない位置関係の食い違いを、「場所の資料を開く」行にする
 * （設計書6.93.9 の順6）。
 *
 * - **押すと、その場所の資料を設定資料パネルで開く**（`recordLink`）。行番号は
 *   持たないので、見出しも「N行目」にしない
 * - 照らす相手のボタンは出さない（開く先が同じ資料になり、同じボタンが2つ並ぶ）
 * - 再チェック・伏線として登録は、本文に置ける行と同じ理由で出さない
 * - 見出しは「一方の記録では」「もう一方の記録では」。どちらも作者が書いた関係で、
 *   本文の行ではない
 */
export function locationRecordView(
  issue: LocationRecordIssue,
  index: number
): ContradictionViewItem {
  return {
    id: `lr:${issue.kind}:${issue.locationId}:${index}`,
    filePath: issue.filePath,
    fileName: path.basename(issue.filePath),
    chunkHash: "",
    line: 1,
    excerpt: issue.summary,
    category: "場所",
    settingSays: issue.settingSays,
    textSays: issue.textSays,
    note:
      `${issue.summary}。どちらの記述にも本文の根拠が無いため、本文の行には置けません。` +
      "AIを使わず、設定資料の位置関係を照合しました。",
    confidence: "high",
    status: "pending",
    canRegisterForeshadow: false,
    leftLabel: "もう一方の記録では",
    rightLabel: "この資料では",
    openTarget: "none",
    allowRecheck: false,
    jumpLabel: "場所の資料を開く",
    headLabel: `${issue.locationName}（場所の資料）`,
    recordLink: { kind: "location", id: issue.locationId },
  };
}

export interface ProposalViewItem {
  id: string;
  filePath: string;
  fileName: string;
  chunkHash: string;
  line: number;
  original: string;
  target: string;
  /**
   * 原文の中で直す語が始まる位置。無ければ最初に出る語（`models/targetOffset.ts`）。
   * **`original` を差し替えるときは必ず一緒に移す**
   */
  targetOffset?: number;
  /** 検知したときの行（`models/targetOffset.ts`）。**`original` と必ず一緒に移す** */
  lineAtDetection?: string;
  suggestion: string;
  reason: string;
  /**
   * なぜ読みにくいのか（推敲）。
   *
   * **`reason` は種類の一語しか入っていない**（冗長・同語反復・係り受け・
   * 長文）。それだけでは、何と何の話なのかが分からない
   * （2026-08-22、作者の指摘）。AIの説明か、種類ごとの決まり文句が入る。
   */
  detail?: string;
  confidence: "high" | "medium" | "low";
  /**
   * いまの扱い。
   *
   * `"resolved"` は**作者が本文を書き直して片付いた**もの（P-23）。
   * 「適用した」でも「見送った」でもないので分ける——適用は拡張機能が
   * 本文を書き換えたことを、見送りは直さないと決めたことを意味する。
   */
  status: "pending" | "applied" | "failed" | "dismissed" | "resolved";
  statusDetail?: string;
  /**
   * 再チェックした結果（P-23）。
   *
   * **`statusDetail` とは分ける。** あちらは適用に失敗した理由で、画面では
   * 赤く出る。こちらは「確かめた結果」であって不具合ではない。
   */
  recheckNote?: string;
  /**
   * 作者が本文を自分で直したのを、見張りの照らし直しが見つけて `"resolved"` に
   * した印（作者の知らせ 2026-11-27。設計書6.96.5。`noteManuscriptEdited`）。
   *
   * **再チェック（P-23）の解消と分ける。** あちらは作者が押してAIが確かめた
   * 結末で、こちらは本文だけで決めた状態である。いまの本文で決まるものなので、
   * 作者が元へ戻せば一覧へ戻す——その戻す相手を、この印で見分ける。
   * 置き場（`findings.jsonl`）には書かない（画面の印だけ）。
   */
  fixedInText?: boolean;
  /**
   * 灰色の行で作者が［元に戻す］を押した印（作者の知らせ 2026-12-06。設計書6.96.5）。
   * 原文はまだ本文に無いので、立てないと次の保存でまた灰色へ戻る。画面の印だけ
   */
  fixUndone?: boolean;
  /**
   * 位置の欄のある行で、指摘が出たあとに行が書き換わった印（直す語はまだ残っている）。
   * 灰色の「直した」にはせず、検知し直すよう添える。画面の印だけ（設計書6.8.9）
   */
  lineChanged?: boolean;
  /** 画面へ送る直前に決める「この行の何番目か」（位置の欄のある行だけ）。保存はしない */
  ordinalLabel?: string;
  /** 画面へ送る直前に決める灰色の印（`fixedMarkOf`）。保存はしない */
  fixedMark?: FixedMark;
  /**
   * 同じ行の別の指摘をこのパネルの［適用］／［戻す］で書き換えたとき、この指摘の
   * 原文を写し直せなかった印（設計書6.96.5。`carrySameLineFindings`）。
   *
   * 原文が本文から消えたのは**作者の手ではなくパネルの書き換え**なので、見張りの
   * 照らし直しで「本文で直された」として外さない（Bの誤字は本文に残っている）。
   * 押せば［適用］が、原文が本文に在っても止める（前に同じ句ができて、当たる所が前へ
   * ずれていることがある）。画面の印だけ
   */
  originalBrokenByApply?: boolean;
  /**
   * 置き場から戻した行の、検知した時刻（置き場の `time`。`primeFindings.toItem` が入れる）。
   * 同じ行の控えのうち、これより後のものだけをたどる（設計書6.96.5）。検知したばかりの
   * 行には無く、そのときは原文が在る限り控えを引かない
   */
  detectedAt?: string;
  /**
   * 検知したときの前後の行。同じ文が2か所にあり、指した側だけを作者が消したのを見分ける
   * （設計書6.96.3）。無い行（記録が済む前・編集者の提案など）は、今までどおり原文だけで照らす
   */
  beside?: RowNeighbors;
  /**
   * 再チェックの最中か。**押した手応えを返すために要る。**
   * AIの応答は数秒〜数十秒かかるので、無反応だと壊れたようにしか見えない。
   */
  busy?: boolean;
  /**
   * 「再チェック」を出すか。**画面へ送る直前に決める**（`forView`）ので、
   * 保存はしない
   */
  canRecheck?: boolean;
  /**
   * `target` のどこが `suggestion` で変わるか、区間に分けたもの。
   *
   * **画面で「違うところだけ」を塗るために使う。** 計算は拡張機能側で
   * 行う。WebView の中に書くと単体テストが書けないためで、`postItems`
   * で送るたびに作り直す（保存はしない）。
   */
  diff?: DiffSegment[];
  /**
   * 編集部の提案として来たものなら、その番号。
   *
   * **提案は本文への適用だけで終わらない。** 採ったか見送ったかを
   * 提案の側にも書き戻す必要がある（設計書5.6）。
   */
  proposalId?: string;
  /**
   * 編集部の提案を出した時刻（台帳の `time`）。採るとき `acceptProposal` へ渡し、同じ行の
   * 控えをたどる起点にする（設計書6.96.5）。無ければ行を作った時刻（`detectedAt`）を渡す
   */
  proposalTime?: string;
  /**
   * 数日残す置き場（設計書6.96）での番号。**置き場から戻したものだけが持つ。**
   *
   * 検知が出した指摘の番号は `チャンク:行:並び` なので、置き場の番号は
   * 中身から作り直せる（`findingIdOf`）。ところが**戻したものは、作られた
   * ときの決まりで番号が付いている**——番号の作り方をあとから変えると、
   * 作り直した番号が置き場の行と噛み合わず、**採った・退けたがどこにも
   * 効かなくなる**（画面では静かに元へ戻るだけなので、気づけない）。
   * 分かっているなら、それを使う。
   */
  findingId?: string;
  /**
   * どの表記ゆれの組から出た指摘か（設計書6.73）。
   *
   * **表記ゆれの指摘だけが持つ。** 「AIに訊く」を出すかどうかも、AIへ
   * 渡す材料も、これ1つで決まる——分類名で分岐すると、材料の無い指摘に
   * ボタンだけ出る形（押しても何も起きない口）が作れてしまう。
   */
  notation?: NotationAdviceGroup;
  /**
   * どの異字同訓の組の、どの字への指摘か（設計書6.9.4）。
   *
   * **異字同訓の指摘だけが持つ。** ［この字で通す］を出すかどうかは、これの有無で
   * 決める（`notation` と同じ考え）。置き場から戻した古い指摘は持たないので、
   * ボタンも出ない
   */
  ijiDokun?: { groupId: string; kanji: string };
  /**
   * AIの答え（P-33）。**指摘の下に出すだけで、本文には何もしない。**
   * 訊けなかったときは、その理由がここへ入る（指摘は残す）。
   */
  adviceNote?: string;
  /**
   * AIへ問い合わせている最中か。**押した手応えを返し、二度押しを止める。**
   * 再チェックの `busy` とは分ける——同じ行で走る別の問いなので、
   * どちらが動いているのかが画面の言葉で分かるようにする。
   */
  askingAdvice?: boolean;
  /**
   * 適用したとき、修正案が行の何文字目に入ったか（0始まり。設計書6.8.12）。
   *
   * **「戻す」で、同じ文が2度出てくる行を1つに決めるために要る。**
   * 適用後の文脈で探しても2か所に当たることがあり、そのときの
   * 最後の手がかりがこれである。適用したときにしか分からない値なので、
   * 書き込みに成功した時点で控える。
   */
  appliedAt?: number;
  /** 当てた直後の行ぜんたい（`core/proposalUndo.ts`）。`appliedAt` と一緒に移す・落とす。保存しない */
  appliedLine?: string;
  /**
   * 置き場の書き換えの控えから写した指摘の、写した後の行（`FindingView.carriedLine`）。押したときの行が
   * これと違えば、離れた所への書き足しのときだけ当てる（`carriedAimStands`）。保存しない
   */
  carriedLine?: string;
  /** 当てたときの前後の行。`appliedLine` と同じ文の行がほかにもあるとき、取り違えないため。保存しない */
  appliedBeside?: { before: string; after: string };
  /**
   * 複数行の置き換え（バックアップとの違い。設計書6.99.7、作者の裁定 2026-09-23）。
   *
   * **ほかの提案は「1行の中の `target` を `suggestion` へ」の形**で、段落の
   * 増減を表せない。これを持つ提案だけは、ファイルの `startLine` 行目から
   * `local` の行を `replacement` の行へ置き換える（`local` が空なら足すだけ、
   * `replacement` が空なら消すだけ）。`target`／`suggestion` には表示と記録の
   * ために行を改行で繋いだものを入れておくが、**適用はこちらだけを見る。**
   *
   * ## 提案を作ってから原稿が変わったら当てない
   *
   * `expectedHash` は提案を作ったときのファイルのハッシュで、当てる直前の
   * ファイルと違えば止める（実装ルール1）。**同じファイルの別の箇所を
   * この一覧から当てたときだけ**、書いた結果のハッシュへ付け替え、行の
   * ずれも直す（`noteBlockWritten`）——そうしないと、1か所採った瞬間に
   * 同じ話の残りが全部「原稿が変わった」で止まる。
   */
  lineBlock?: {
    startLine: number;
    local: string[];
    replacement: string[];
    expectedHash: string;
  };
  /**
   * どのAIが出した指摘か（設計書6.49.7）。**届いたときに `replaceContents` が
   * 付ける**（置き場から戻したものは、残しておいた値を持って来る）。
   * 無ければ採った・退けたを数えない。
   */
  producedBy?: FindingProducer;
  /**
   * 外から置かれた指摘の出どころ（「外部AI（claude-code・モデル名）」。2026-10-01）。
   * **置き場から戻したものだけが持つ**（`primeFindings.ts` が付ける）。行の見出しに札で出す
   */
  originLabel?: string;
  /**
   * 外から置かれた指摘への添え書き（置いたあとで原稿が変わった、など。設計書5.4.4）。
   * **赤で出さない**——当てられないという意味ではなく、確かめてほしいという意味
   */
  originNote?: string;
}

/**
 * 矛盾の1件（設計書6.10.1）。
 *
 * **`suggestion` を持たない。** 誤字脱字と違い、設定と本文のどちらが
 * 正しいかは作者にしか決められないので、置き換える案を出さない。
 */
export interface ContradictionViewItem {
  id: string;
  /**
   * 数日残す置き場（設計書6.96）での番号。**置き場から戻したものだけが持つ。**
   *
   * 検知が出した指摘の番号は `チャンク:行:並び` なので、置き場の番号は
   * 中身から作り直せる（`findingIdOf`）。ところが**戻したものは、作られた
   * ときの決まりで番号が付いている**——番号の作り方をあとから変えると、
   * 作り直した番号が置き場の行と噛み合わず、**採った・退けたがどこにも
   * 効かなくなる**（画面では静かに元へ戻るだけなので、気づけない）。
   * 分かっているなら、それを使う。
   */
  findingId?: string;
  filePath: string;
  fileName: string;
  chunkHash: string;
  line: number;
  excerpt: string;
  category: string;
  settingSays: string;
  textSays: string;
  note: string;
  confidence: "high" | "medium" | "low";
  /**
   * いまの扱い。
   *
   * `"resolved"` は**作者が本文を書き直して片付いた**もの（P-23）。
   * 「無視した」とは分ける——あちらは「この食い違いは矛盾ではない」という
   * 判断で、こちらは「食い違いは本物だったが、もう直した」である。
   */
  status: "pending" | "dismissed" | "resolved";
  /**
   * 引いた文（`excerpt`）が本文から無くなったのを、保存のたびの照らし直しが見つけて
   * 灰色にした印（作者の知らせ 2026-12-06「矛盾部分を書き換えましたが、パネルから
   * 消えません」。設計書6.96.5）。`ProposalViewItem.fixedInText` と同じ扱いで、
   * いまの本文で決まる状態（引用が戻れば未処理へ戻す）。置き場には書かない
   */
  fixedInText?: boolean;
  /**
   * 作者が［直した］を押した印（設計書6.96.5）。**作者の判断**なので置き場へ判断の行
   * （`accepted`＋`FINDING_FIXED_BY_AUTHOR_NOTE`）を足し、照らし直しでも検知の
   * やり直しでも戻さない（実装ルール2）。戻すのは［元に戻す］と再チェックの「まだ当てはまる」だけ
   */
  fixedByAuthor?: boolean;
  /**
   * 事実の照合の食い違いの中身（設計書6.88.8）。**事実の照合の行だけが持つ。**
   * ［これは意図的］を出すかどうかは、これの有無で決める
   */
  fact?: FactContradictionMark;
  /**
   * 作者が［これは意図的］を押した印。状態は `dismissed`（退けた）で、残りには数えない。
   * 灰色で残し、［元に戻す］で一覧からも外せるようにする
   */
  intentional?: boolean;
  /** `ProposalViewItem.fixUndone` と同じ */
  fixUndone?: boolean;
  /** 画面へ送る直前に決める灰色の印（`fixedMarkOf`）。保存はしない */
  fixedMark?: FixedMark;
  /**
   * 再チェックした結果（P-23）。誤字脱字側の `recheckNote` と同じもので、
   * 画面でも同じ `.recheck-note` に出す
   */
  recheckNote?: string;
  /**
   * 再チェックの最中か。**押した手応えを返すために要る。**
   * AIの応答は数秒〜数十秒かかるので、無反応だと壊れたようにしか見えない。
   */
  busy?: boolean;
  /**
   * 「再チェック」を出すか。**画面へ送る直前に決める**
   * （`contradictionForView`）ので、保存はしない
   */
  canRecheck?: boolean;
  /**
   * 「無視しました」の代わりに出す言葉。
   *
   * **片付いた理由が1つではない**（設計書6.35.4）。「この食い違いは
   * 矛盾ではない」で見送ったのか、「これは伏線だった」ので台帳へ移したのかは
   * 別のことである。状態そのものは `dismissed` のまま（＝片付いた）にして、
   * 理由だけを添える。印を増やすと、片付いたかどうかを見る側が全部の
   * 印を知っていなければならなくなる。
   */
  dismissReason?: string;
  /**
   * 「伏線として登録」を出すか（設計書6.35.4）。
   *
   * **矛盾にだけ出す。** プロット逸脱は「プロットと本文の食い違い」であって
   * 「後の展開への示唆」ではないので、伏線の台帳へ入れる意味がない。
   */
  canRegisterForeshadow?: boolean;
  /**
   * 並べる2つの見出し。
   *
   * **矛盾とプロット逸脱で言葉が違う**（設定では／本文では、
   * プロットでは／この話では）。同じ描画を使い回すために持たせる。
   */
  leftLabel: string;
  rightLabel: string;
  /**
   * 「設定資料を見る」の代わりに何を開くか。
   *
   * `"file"` は `openPath` のファイルを開く（単話プロット。設計書6.36.3）。
   * `"none"` はボタンごと出さない——**押しても何も起きない口を作らない。**
   */
  openTarget: "settings" | "plot" | "file" | "none";
  /** `openTarget` が `"file"` のときに開くファイル */
  openPath?: string;
  /**
   * 本文の代わりに開く資料（設計書6.93.9 の順6）。**持っていれば「本文を見る」の
   * 代わりにこの資料を設定資料パネルで開く。** 根拠も話数も無い位置関係の
   * 食い違い（作者が書いた関係どうし）は、飛ぶ先の本文が無い
   */
  recordLink?: { kind: "location"; id: string };
  /**
   * 見出しの「〈ファイル名〉 N行目」の代わりに出す言葉。本文の行を持たない行
   * （`recordLink`）で、行番号を出さないために使う
   */
  headLabel?: string;
  /** 相手側を開くボタンの言葉。無ければ `openTarget` から決める */
  openLabel?: string;
  /**
   * 「本文を見る」の代わりに出す言葉。
   *
   * 単話プロットの検査（P-27）は本文を見ていないので、飛ぶ先は
   * 単話プロットそのものである。**「本文を見る」と書いてプロットが
   * 開いては、押した作者が戸惑う。**
   */
  jumpLabel?: string;
  /**
   * 「再チェック」を出してよいか（**既定は出す**）。
   *
   * 単話プロットの判定（6.36.3）では出さない。再チェックは本文だけを
   * 読み直して問うので、**物差し（箇条書き）が渡らない**——確かめた
   * ことにならないのに、確かめたように見える。
   */
  allowRecheck?: boolean;
  /** どのAIが出した指摘か（設計書6.49.7。`ProposalViewItem.producedBy` と同じ） */
  producedBy?: FindingProducer;
  /** 外から置かれた指摘の出どころ（`ProposalViewItem.originLabel` と同じ） */
  originLabel?: string;
  /** 外から置かれた指摘への添え書き（`ProposalViewItem.originNote` と同じ） */
  originNote?: string;
}

/**
 * 矛盾から伏線を作るときに渡すもの（設計書6.35.4）。
 *
 * **パネルは伏線の保存を知らない。** 保存の手順は呼び出し側
 * （`extension.ts` が `features/foreshadows.ts` を繋ぐ）が持ち、
 * ここは「何を写すか」だけを決める。設定資料の更新で
 * `applyRecordUpdate` を外から渡しているのと同じ形である。
 */
export interface ForeshadowFromContradiction {
  /** 伏線の短い名 */
  label: string;
  /** 何を示唆しているか。矛盾の内容を写す */
  note: string;
  /** 張った話数。ファイル名から読めなければ null（推測で埋めない） */
  chapter: number | null;
  /** 本文の逐語引用 */
  quote: string;
}

export type RegisterForeshadow = (
  source: ForeshadowFromContradiction
) => Promise<{ ok: boolean; reason?: string }>;

/**
 * 校正・メモパネルから当てた・戻した結末（設計書6.96.5）。
 *
 * `reason` の無い失敗は、作者が確認の窓で止めたとき（言い直さない）。
 * `detail` は済んだときの添え書き（編集者モードの「提案として送りました」など）。
 */
export type FindingFixOutcome =
  | { ok: true; detail?: string }
  | { ok: false; reason?: string };

/**
 * 「当てたもの」の1件（作者の裁定 2026-10-04。設計書6.96.5・6.115）。
 *
 * 置き場で「採った」になっている指摘のうち、いまの本文に当てた形で残っているもの。
 * 組み立ては `features/primeFindings.ts` の `primeAppliedFindings`。
 *
 * **未処理の一覧（`items`）には混ぜない。** 混ぜると、タブの件数・「済」の印・
 * ［一覧を空にする］の出し方が変わる。［戻す］を押したときだけ、その分類の一覧へ
 * 「適用済み」の行として置き、既存の［戻す］（`undoIssue`）を通す。
 */
export interface AppliedFindingRow {
  /** 置き場の1件（位置を押した時点で探し直すために持つ） */
  finding: FindingView;
  /** 戻すときに通す分類（タブの名前） */
  panelCategory: string;
  /** 誰がどこで当てたか（「出先で当てた」など。覚え書きで分かる範囲） */
  appliedBy: string;
  /** 当てた時刻（判断の行の `time`） */
  appliedTime: string;
  /** 一覧へ置くときの行。`status` は "applied"、`line` は読み込んだときの位置 */
  item: ProposalViewItem;
  /** 戻せなかった理由。**押して断られたときだけ**入る */
  note?: string;
  /** 戻している最中か（二度押しを止め、押した手応えを返す） */
  busy?: boolean;
}

/** 「当てたもの」の1件を、画面へ送る形 */
interface AppliedViewRow {
  findingId: string;
  fileName: string;
  line: number;
  target: string;
  suggestion: string;
  appliedBy: string;
  note?: string;
  busy?: boolean;
}

/**
 * 再チェックが触るところだけを取り出した形（P-23）。
 *
 * **誤字脱字の指摘と矛盾では、持っている項目が違う**（あちらは置き換え、
 * こちらは食い違い）。共通なのは「どのファイルの何行目か」と「いま何を
 * しているか」だけなので、そこだけを受け取って処理を1本にまとめる。
 * 2本に分けると、片方だけ直る。
 */
interface RecheckTarget {
  filePath: string;
  fileName: string;
  line: number;
  /**
   * **ここへ書き込むのは `"resolved"` と、灰色の行を戻す `"pending"` だけ。**
   * 誤字脱字側の広い型で受けているので「適用済み」なども入れられてしまうが、
   * 立てない（矛盾には適用という道が無い）。
   */
  status: ProposalViewItem["status"];
  recheckNote?: string;
  busy?: boolean;
  /** 灰色の印（設計書6.96.5。2026-12-06）。再チェックの結末で外す */
  fixedInText?: boolean;
  fixedByAuthor?: boolean;
  fixUndone?: boolean;
}

/**
 * 設定資料の更新の1件（設計書5.6）。
 *
 * **本文の置き換えとは形が違う。** 行と文字ではなく、レコードと項目である。
 * それでも**作者への提案であることは同じ**なので、同じパネルに出す。
 * 提案の窓口が2つあると、片方を見落とす。
 */
/** 設定資料の1項目が、どう変わるか */
export interface RecordChangePart {
  /** 項目名（「紹介」「性別」など） */
  label: string;
  before: string;
  after: string;
  /** 違うところ。`before` を `after` にするための区間の並び */
  diff: DiffSegment[];
  /**
   * 1つずつ落とせる値（作者の依頼、2026-09-12）。
   *
   * **名前の並ぶ3項目（呼称・関係・別名）だけが持つ。** 「中神隼人→
   * ハヤブサ先生・先生・センパイ」のうち1つだけが違うとき、レコードごと
   * 見送るか間違ったまま反映するかの二択になっていた。
   * 無ければ、更新案の側はこれまでどおり塗り分けて出す。
   */
  entries?: DiffEntry[];
}

export interface RecordUpdateViewItem {
  id: string;
  /** 何のレコードか（人物名など） */
  name: string;
  /** 何が変わるか。1行ずつの説明 */
  changes: string[];
  /**
   * 同じ内容を「項目・前・後」に分けたもの。
   *
   * **紹介文のように長い項目は、変わるのがひと言だけのことが多い。**
   * 前後をまるごと並べると、どこが変わるのか目で追えない（作者の指摘）。
   * ここがあれば、画面は違うところだけを塗る。
   * 無ければ `changes` をそのまま並べる（古い作りへ落ちる）。
   */
  changeParts?: RecordChangePart[];
  /** どこから来た提案か */
  source: string;
  /**
   * 出どころの印（`PendingUpdateSource`。設計書6.87.18）。
   *
   * **「外部AIの提案をまとめて確かめる」は、画面の文言（`source`）ではなく
   * この印で見分ける。** 文言で見分けると、言い回しを直した日に黙って効かなくなる
   */
  origin?: string;
  status: "pending" | "applied" | "failed" | "dismissed";
  statusDetail?: string;
  /**
   * 「反映する」の代わりに出す言葉（設計書6.35.2・6.35.3）。
   *
   * **押した結果が何になるかで呼び名が変わる。** 設定資料なら「反映する」だが、
   * 伏線の候補は「登録」、回収の候補は「回収済みにする」である。
   * 同じ描画を使い回すために持たせる（無ければこれまでどおり「反映する」）。
   */
  applyLabel?: string;
  /**
   * どのAIが出した案か（設計書6.49.7）。**伏線の候補・回収の候補だけが持つ**
   * （`verdictFeatureOf` が数える分類）。設定資料の更新は承認待ちのファイルから
   * 読み直すことがあり、出したAIを後から確かめられないので付けない。
   * `source`（どの話から来たか）・`origin`（外部AIか）とは別の話である。
   */
  producedBy?: FindingProducer;
  /**
   * 移し先を選ぶ欄（語り手の取り違えの移す案だけが持つ。設計書6.5.12、0.102.3）。
   *
   * 画面は候補と「外すだけ」を並べた選び口を出し、選んだものを ✕ の印と同じ
   * 鍵の並びに `moveTo:` の頭で載せて送る（`MOVE_DESTINATION_KEY_PREFIX`）。
   * `selected` は既定の移し先——名指しできた案だけ入り、**選ぶ案は null**
   * （既定では選ばない。選ぶまで「反映する」は押せない）。
   */
  moveChoice?: {
    options: Array<{ id: string; name: string }>;
    selected: string | null;
  };
}

type OutgoingMessage = IssuesMessage | RunningMessage;

/**
 * 検知の進み具合（作者の報告、2026-08-29）。
 *
 * 「下に動いているときのチャンク数がでないですね」——相談から誤字脱字を
 * 実行し、結果が出る下段の提案パネルを見て待っていたが、進み具合が
 * そこに出なかった。**右下の通知には出ているが、見ているのはこちらである。**
 *
 * `done` が `total` に届いても、この報せだけでは終わったことにならない
 * （検証・後片付けが残る）。**終わりは必ず `runningDone` か `issues` で
 * 消す**——「3/12」が出たまま残るのが、いちばん困る形である。
 */
type RunningMessage = {
  type: "running" | "runningDone";
  /** 何をしているか（「誤字脱字を検知」）。文の側で「〜しています」を足す */
  label: string;
  done: number;
  total: number;
  /** 数えている単位。話ごとに送る検知では「話」になる */
  unit: string;
  /**
   * 処理済みで飛ばした数（作者の指摘、2026-09-06）。
   *
   * **分母はAIへ送る数だけにした**ので、7チャンクのうち6件がキャッシュに
   * 当たった実行は「1/1」と出る。飛ばした数を添えないと、本文の量に対して
   * 分母が小さすぎて「一部しか見ていないのでは」と読める。0なら添えない
   */
  skipped: number;
  /**
   * 残り時間の見当（「およそ4時間30分」。設計書6.8.19）。
   *
   * **作者が見ているのは、結果が出る場所である。** ステータスバーだけに
   * 出しても、パネルを見て待っている作者には届かない。まだ言えないうちは
   * 空文字——**当てずっぽうは入れない。**
   */
  remaining: string;
  /**
   * どの作品の検知か。
   *
   * **書庫では、いま見ているのと別の作品を走らせられる**（作品Aの結果を
   * 読みながら、作品Bを検知する）。以前はそれを画面へ出さずに捨てていたので、
   * **2作品目では進みが一切出なかった**（作者の報告「下に動いているときの
   * チャンク数がでない」が、1作品目でしか直っていなかった）。
   * 作品名を添えて出せば、見えている件数と関係のない数だとすぐ分かる。
   */
  workTitle: string;
};

type IssuesMessage = {
  type: "issues";
  workTitle: string;
  /**
   * いま表示している作品のid。
   *
   * **スクロール位置を保つ判定に使う**（0.22.24の積み残し）。別作品の
   * 結果が届いて描き直されるたびに先頭へ戻っていた。題名は同名の作品が
   * ありうるので、判定はidで行う。
   */
  workId: string;
  /** パネルの見出し。誤字脱字か表記ゆれか矛盾かで変わる */
  category: string;
  items: Array<
    ProposalViewItem | ContradictionViewItem | RecordUpdateViewItem
  >;
  /** 「まとめて適用」を出すか。矛盾では出さない */
  canApplyAll: boolean;
  /**
   * 「外部AIの提案をまとめて確かめる」を出すか（設計書6.87.18）。
   * 設定資料の更新に、外部AIから来た未判断の案があるときだけ
   */
  canApproveExternal: boolean;
  /**
   * 持っている分類の一覧（設計書6.11.3）。
   *
   * **切り替えて見るために要る。** 検知を走らせても前の結果は消えないので、
   * どこに何件残っているかを出して、戻れるようにする。
   */
  categories: CategorySummary[];
  /**
   * 結果を持っている作品の一覧（設計書6.11.3）。
   *
   * **2つ以上あるときだけ中身が入る。** 1作品しか無ければ選ぶものが無く、
   * 下段の狭い画面を取るだけになる。
   */
  works: WorkSummary[];
  /**
   * 「当てたもの」（作者の裁定 2026-10-04）。未処理の一覧の下の折り畳んだ欄に出す。
   * **どの分類のタブを見ていても同じもの**（その作品の分）を出す。空なら欄ごと隠す
   */
  applied: AppliedViewRow[];
  /** 欄の見出し（「当てたもの（直近3日）」） */
  appliedTitle: string;
};

/**
 * レコードごとの「落とす葉の鍵」（設計書6.32）。
 *
 * **まとめて適用のときに、画面から届く。** 1件ずつの「反映する」は
 * `apply` の `dropKeys` で1レコード分だけを運ぶが、まとめて適用は
 * 画面に出ている全レコードぶんを一度に運ぶ必要がある。
 */
interface RecordDropKeys {
  id: string;
  dropKeys: string[];
}

/**
 * 更新を1件反映した結果。
 *
 * `dropped` は**実際に落とした葉の数**。鍵の数ではない——作者が付けた印が
 * レコード側に見つからないこともあるので、数えるのは保存する側である。
 * **黙って落としたことにしない**（CLAUDE.md 規則2）ために、
 * まとめて適用の完了の知らせへも出す。
 */
interface RecordApplyOutcome {
  ok: boolean;
  reason?: string;
  dropped?: number;
}

type IncomingMessage =
  | { type: "jump"; id: string }
  /**
   * 反映する。
   *
   * `dropKeys` は、設定資料の更新で作者が ✕ を付けた葉の鍵
   * （設計書6.32）。**承認待ちのファイルは書き換えず**、保存の直前に
   * メモリの上で落とす。
   */
  | { type: "apply"; id: string; dropKeys?: string[] }
  | { type: "undo"; id: string }
  /** 「当てたもの」の［戻す］（作者の裁定 2026-10-04）。置き場での番号で指す */
  | { type: "undoApplied"; findingId: string }
  | { type: "dismiss"; id: string }
  | { type: "keepWord"; id: string }
  /** 異字同訓の［この字で通す］（設計書6.9.4） */
  | { type: "keepIjiDokunKanji"; id: string }
  | { type: "openSettings"; id: string }
  /** その食い違いは矛盾ではなく伏線だった（設計書6.35.4） */
  | { type: "registerForeshadow"; id: string }
  /** どちらの表記に揃えるかをAIに訊く（設計書6.73） */
  | { type: "askNotation"; id: string }
  /** 作者が本文を手で書き直したあと、その指摘が解消したかを確かめる */
  | { type: "recheck"; id: string }
  /** ［直した］——作者が自分で直したと印を付ける（矛盾・逸脱。2026-12-06） */
  | { type: "markFixed"; id: string }
  /** 灰色の行の［元に戻す］（2026-12-06） */
  | { type: "unmarkFixed"; id: string }
  /** 事実の照合の［これは意図的］（設計書6.88.8） */
  | { type: "markIntentional"; id: string }
  /**
   * まとめて適用する。
   *
   * **`drops` を欠かさない。** 添えなかったころ、作者が ✕ を付けたあと
   * まとめて押すと印が効かず、落としたはずの値が黙って入った（0.50.1）
   */
  | { type: "applyAll"; drops?: RecordDropKeys[] }
  /**
   * 外部AIの提案だけをまとめて確かめて承認する（設計書6.87.18）。
   * `drops` は「まとめて適用」と同じ（✕ を付けた葉を落とす）
   */
  | { type: "approveExternal"; drops?: RecordDropKeys[] }
  /** 別の分類へ切り替える */
  | { type: "selectCategory"; category: string }
  /** 別の作品へ切り替える（適用・見送りは表示中の作品にしか効かないため） */
  | { type: "switchWork"; workId: string }
  /** いま見ている分類を空にする */
  | { type: "clearCategory" }
  /**
   * 画面の script が読み込み終わった（設計書6.11.6）。
   *
   * **面は作者の知らないところで組み直される**（窓の大きさを変える、
   * 下段のタブを行き来する）。組み直しの直後に送ったものは、script が
   * まだ無いので誰も受け取らない。**読み込めた側から声をかけてもらい、
   * そこで送り直す。**
   */
  | { type: "ready" };

/** 押した画面が出していた作品と分類（`IssuesMessage` で送った値が返ってくる） */
interface RowSource {
  workId?: string;
  category?: string;
}

/** 画面の行に添え、押されたときに返ってくる印（`ProposalPanel.pressedRow`） */
interface RowStamp {
  rowKey?: number;
  rowAim?: string;
}

/** 1行を指す操作の知らせ */
type RowMessage = RowStamp & Extract<
  IncomingMessage,
  {
    type:
      | "apply"
      | "undo"
      | "keepWord"
      | "keepIjiDokunKanji"
      | "dismiss"
      | "openSettings"
      | "registerForeshadow"
      | "askNotation"
      | "recheck"
      | "markFixed"
      | "unmarkFixed"
      | "markIntentional";
  }
>;

/** 校正・メモパネルで押された置き場の1件と、いまの行 */
type PointedFinding = Finding & { line: number };

/** 操作を掛ける作品と分類。**いま画面に出しているものと同じとは限らない** */
interface RowScope {
  readonly work: WorkEntry;
  readonly category: string;
}

/**
 * 1つの分類が持つもの。
 *
 * **3つを混ぜない。** 適用の処理が誤字脱字の形を前提にしており、
 * 混ぜると矛盾を「適用」しようとして壊れる。
 */
interface CategoryBucket {
  items: ProposalViewItem[];
  contradictions: ContradictionViewItem[];
  recordUpdates: RecordUpdateViewItem[];
  applyRecordUpdate?: (
    id: string,
    /** 作者が ✕ を付けた葉の鍵（設計書6.32） */
    dropKeys?: string[]
  ) => Promise<RecordApplyOutcome>;
  /**
   * 更新を見送る処理（承認待ちから片付ける）。**apply と必ず対にする。**
   * これが無かったころ、「見送る」は押しても黙って何も起きなかった
   * （dismissIssue が本文の指摘しか探さず、素通りしていた。作者の報告、2026-08-28）
   */
  dismissRecordUpdate?: (id: string) => Promise<{ ok: boolean; reason?: string }>;
  /** 矛盾を伏線として台帳へ入れる処理（設計書6.35.4）。矛盾の段だけが持つ */
  registerForeshadow?: RegisterForeshadow;
}

function emptyBucket(): CategoryBucket {
  return { items: [], contradictions: [], recordUpdates: [] };
}

/**
 * 1つの作品が持つもの（設計書6.11.3）。
 *
 * **作品ごとに分ける。** 誤字脱字を2つの作品で同時に走らせると、あとから
 * 届いたほうが画面を奪い、**見ている途中の作品の指摘を全部捨てていた**
 * （2026-08-27、作者の指摘）。届いた結果はその作品の段へ入れるだけにして、
 * 画面は作者が選んだときにだけ移す。
 *
 * 作品の情報を一緒に持つのは、**題名と直近の分類を別の入れ物にすると
 * 同期が漏れるため**（一覧を空にしたときに片方だけ残る）。
 */
interface WorkBuckets {
  /** いちばん新しい作品の情報（題名は作者が変えることがある） */
  work: WorkEntry;
  /**
   * 分類ごとの置き場。
   *
   * `Map` は入れた順を保つので、タブの並びは**走らせた順**になる。
   */
  categories: Map<string, CategoryBucket>;
  /**
   * 直近に見ていた分類。
   *
   * **作品を切り替えて戻ったとき、続きから見せる。** 毎回先頭の分類へ
   * 戻ると、どこまで見たかを作者が数え直すことになる。
   */
  lastCategory?: string;
}

/** その作品の全分類で、まだ手を付けていない件数 */
function countRemaining(
  categories: ReadonlyMap<string, CategoryBucket>
): number {
  let total = 0;
  for (const bucket of categories.values()) {
    total += [
      ...bucket.items,
      ...bucket.contradictions,
      ...bucket.recordUpdates,
    ].filter(isRemaining).length;
  }
  return total;
}

export class ProposalPanel implements vscode.WebviewViewProvider {
  /** 下段の面。**既定では出さない**（設定 `novelai.proposals.showInBottomPanel`） */
  private view: vscode.WebviewView | undefined;
  /** エディターの右の列に開いた面（既定の置き場。`reveal`） */
  private editorPanel: vscode.WebviewPanel | undefined;
  private work: WorkEntry | undefined;
  private items: ProposalViewItem[] = [];
  /**
   * 矛盾の指摘。誤字脱字とは別に持つ。
   *
   * **同じ配列へ混ぜない。** 適用・まとめて適用の処理が誤字脱字の形を
   * 前提にしており、混ぜると矛盾を「適用」しようとして壊れる。
   */
  private contradictions: ContradictionViewItem[] = [];
  /**
   * 設定資料の更新。**本文の置き換えとは処理がまるごと違う**ので、
   * 同じ配列へ混ぜない（矛盾を別に持つのと同じ理由）
   */
  private recordUpdates: RecordUpdateViewItem[] = [];
  /** 更新を反映する処理。呼び出し側から渡してもらう */
  private applyRecordUpdate:
    | ((id: string, dropKeys?: string[]) => Promise<RecordApplyOutcome>)
    | undefined;
  /** 更新を見送る処理（承認待ちから片付ける）。apply と対 */
  private dismissRecordUpdate:
    | ((id: string) => Promise<{ ok: boolean; reason?: string }>)
    | undefined;
  /**
   * 矛盾を伏線として台帳へ入れる処理（設計書6.35.4）。
   * **パネルは保存の手順を知らない**ので、呼び出し側から渡してもらう
   */
  private registerForeshadow: RegisterForeshadow | undefined;
  private category = "誤字脱字";
  /**
   * 作品ごと・分類ごとの置き場（設計書6.11.3）。
   *
   * **上の4つは「いま出している分」で、こちらが控えである。**
   * 既存の処理はすべて `this.items` などを直に触るので、切り替えのたびに
   * 入れ替える形にした。配列そのものを共有しているため、1件を適用した
   * ときの状態の変化は、控えの側にもそのまま残る。
   *
   * **作品でも段を分ける。** 別の作品の結果が届いても、いま見ている作品の
   * 指摘は控えに残り続ける（2026-08-27）。
   */
  private buckets = new Map<string, WorkBuckets>();
  /**
   * 「当てたもの」（作者の裁定 2026-10-04）。作品ごと。**`buckets` とは別に持つ**——
   * 未処理の一覧の件数やタブを変えないため。開くたびに置き場から読み直す
   * （`primeAppliedFindings`）。`days` は欄の見出しに出す日数（0 なら無期限）
   */
  private applied: Array<{
    work: WorkEntry;
    rows: AppliedFindingRow[];
    days: number;
  }> = [];
  /**
   * 有料AIの確認を取ったモデル（P-23）。
   *
   * **このパネルを開いている間に一度だけ確認する。** 再チェックは1件ずつ
   * 押す操作なので、毎回モーダルが出ると確かめる気が失せる。かといって
   * 一度も出さないと、知らないうちに料金が積み上がる。
   * モデルを覚えるのは、**切り替えたら確認を取り直す**ため。
   */
  private paidConfirmedFor: string | undefined;
  /**
   * ［直した］の行の再チェック（本文が変わっていなくても AI を呼ぶ）で確認を取ったモデル。
   * 普通の再チェックの確認とは別に持つ（2026-12-06。設計書6.96.5）。交互に押しても
   * 取り直さないよう、普通の側の控えとは分ける
   */
  private paidConfirmedForForce: string | undefined;
  /**
   * 答えを待っている「別の作品の結果」の知らせ（作品の鍵ごと。作者の裁定
   * 2026-10-17）。`category` は［表示する］で出す分類で、同じ作品の結果が
   * 続けて届いたら最後の分類へ差し替える（知らせは重ねない）。
   */
  private pendingOffers = new Map<string, { category: string }>();
  /** 面が読み込み終わったら示す行（`focusContradiction`） */
  private focusRowId: string | undefined;
  /**
   * 本文の照らし直し（`noteManuscriptEdited`）が走っている作品の鍵と、
   * 走っている最中にまた知らせが来た作品の鍵。**照らしを重ねない**——
   * 読み込みの途中で次の知らせが来ても、終わってから1回だけやり直す
   */
  private fixCheckRunning = new Set<string>();
  private fixCheckAgain = new Set<string>();
  /**
   * 本文の変化の知らせの番号（作品の鍵ごと。動作の高速化、2026-11-27）。
   * `all` は道の無い知らせ（作品ぜんたい）、`files` は知らせに乗って届いた
   * ファイルごとの番号。知らせが来た**その場で**進める（照らしの途中に届いた
   * 知らせも、次の回で取りこぼさない）
   */
  private fixCheckGenerations = new Map<string, FixCheckGenerations>();
  /**
   * 行ごとに、最後に照らし終えたときの番号と行・原文。番号が今と同じなら、
   * その行のファイルはそれから変わっていないので照らし直さない。
   * **照らせたときだけ付ける**（読めなかった・空に見えた・まだ照らしていない
   * 行は、次の知らせで照らす）
   */
  private fixCheckStamps = new WeakMap<
    ProposalViewItem | ContradictionViewItem,
    FixCheckStamp
  >();
  /**
   * 照らし直しで、引いた文が本文に在ると一度でも確かめた矛盾の行（設計書6.96.5）。
   * 検知の段で引用を本文と照らしていない行（事実の照合は資料の書き方を引くことがある）は、
   * ここに入るまで灰色にしない——作者が触っていないのに、最初の保存で灰色になるのを防ぐ
   */
  private quoteSeenInText = new WeakSet<ContradictionViewItem>();

  /**
   * @param ai 再チェック（P-23）で使う。**渡されなければ
   *   「再チェック」を押したときにAI未設定として断る。** 検知の結果を
   *   出すだけなら要らないので、必須にはしていない
   */
  /**
   * @param onCountsChanged 反映で承認待ちの件数が変わったときに呼ぶ。
   * メニューの印（更新分を反映 残りN）はコマンド実行時にしか数え直されず、
   * **パネルから全部反映しても印が残る**不具合があった（作者の報告、2026-08-27）
   */
  /**
   * @param revealInManuscript 原稿エディタで開いて、その行を示す口
   * （作者の依頼、2026-08-28）。**引き受けられたときだけ true を返す**——
   * 素のエディタで書いている作者まで、勝手に縦書きの画面へ移さないため。
   * パネルは原稿エディタの都合（どの向きで開くか・画面が動き出したか）を
   * 知らなくてよいので、判断ごと外へ出してある。
   */
  /**
   * @param loadPending 開いたときに、溜まっている承認待ちを読み込む口
   *   （0.45.0）。**パネルは置き場所を知らない**ので、外から渡してもらう。
   *   押して初めて出る作りだったころ、ツリーの印が「未反映の更新 37件」と
   *   言っているのにパネルは「まだ検知結果がありません」と出ており、
   *   印を見て開いた作者には消えたように読めた（実機、2026-09-11）
   */
  constructor(
    private readonly ai?: AIRegistry,
    private readonly onCountsChanged?: () => void,
    private readonly revealInManuscript?: (
      filePath: string,
      line: number
    ) => Promise<boolean>,
    private readonly loadPending?: (
      panel: ProposalPanel
    ) => void | Promise<void>
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const nonce = createNonce();
    webviewView.webview.html = buildProposalPanelHtml(
      nonce,
      webviewView.webview.cspSource
    );
    // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
    listenForFocusWithoutPointer(webviewView.webview, "提案パネル");
    webviewView.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message as IncomingMessage);
    });
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) this.view = undefined;
    });
    // 開いたときに、既にある結果（先に検知が終わっていた場合）を反映する
    this.postItems();
    // **溜まっている承認待ちも読む**（0.45.0）。**待たない**——
    // 作品の数だけディスクを読むので、待つと画面が出るまで固まる
    void this.loadPending?.(this);
  }

  /**
   * 検知の結果を、その分類へ足す（設計書6.11.3）。
   *
   * **消さずに足す。** 以前はパネルの中身を丸ごと入れ替えており、
   * 誤字脱字を1件ずつ見ている途中で推敲を実行すると、**適用済み・
   * 見送り済みの判断も、まだ見ていない指摘も、すべて失われていた**
   * （2026-08-22、作者の指摘）。
   *
   * 分類ごとに置き場を持ち、切り替えて見る。同じ分類をもう一度
   * 走らせたときは、作者の判断が入っているものを残して足す
   * （`core/proposalBuckets.ts`）。
   *
   * **入れ替えは、ここ1か所に集める。** 以前は表示口ごとに「他の入れ物を
   * 空にする」処理を書いており、5つのうち4つが `recordUpdates` を
   * 空にし忘れていた（2026-08-21）。入れ物を増やしたときに書き忘れる形の
   * 失敗なので、口を1つにしてある。
   *
   * ## 別の作品の結果が届いても、画面は奪わない
   *
   * 以前は、届いた作品が表示中と違うと**表示中の作品の指摘を全部捨てて**
   * 届いた作品へ切り替えていた。そのため、2つの作品で同時に誤字脱字を
   * 走らせると、提案を1件ずつ確認している最中に画面が入れ替わり、
   * それまでの判断ごと消えた（2026-08-27、作者の指摘）。
   *
   * 捨てていた理由は「作品が変われば前の指摘は開けない」だったが、これは
   * 誤りだった。指摘はファイルの絶対パスを持っており、前の作品のファイルも
   * そのまま開ける。**届いた結果はその作品の段へ入れるだけにして、
   * 画面を移すかどうかは作者に選ばせる。**
   */
  private replaceContents(
    work: WorkEntry,
    category: string,
    contents: {
      items?: ProposalViewItem[];
      contradictions?: ContradictionViewItem[];
      recordUpdates?: RecordUpdateViewItem[];
      applyRecordUpdate?: (
        id: string,
        dropKeys?: string[]
      ) => Promise<RecordApplyOutcome>;
      dismissRecordUpdate?: (
        id: string
      ) => Promise<{ ok: boolean; reason?: string }>;
      registerForeshadow?: RegisterForeshadow;
    },
    /**
     * `quiet` なら、前面化も「届きました」の知らせも出さない（0.45.0）。
     * **置き場へ入れて描き直すところまでは同じ**——出し方だけが違う
     *
     * `restored` は、置き場から読み直したものを戻しただけという印
     * （設計書6.96.4）。**残し直さない**——残し直すと `time` が今日に
     * なって期限が数え直され、**三日で消えるはずの指摘が永久に残る。**
     */
    options: {
      quiet?: boolean;
      restored?: boolean;
      /**
       * 表示中の作品と違っても、届いた作品へ移る（作者が押した命令から呼ぶとき）。
       * 検知の結果は画面を奪わない決まりだが、作者が「この作品の提案を見る」と
       * 押したときは、移らないと押した意味が無い
       */
      takeOver?: boolean;
    } = {}
  ): IncomingCount {
    /*
      **指摘を残すのは、ここ1か所だけ**（設計書6.96）。

      検知の口は6つ以上あり、増え続ける。各 `check*.ts` へ同じ記録処理を
      写すと、**検知を足した人が記録を忘れる**——しかも忘れたことは
      画面に出ない（残らないだけ）。提案パネルへ渡る道はここ1本に
      絞れているので、ここで残す。

      **待たない。** ディスクを読み書きするあいだ、作者が見ている指摘の
      表示を止める理由がない。失敗しても検知は止めない（記録側が
      受け止めて記録へ落とす）。
    */
    /*
      書き終えたあとに、校正・メモパネルを**開く**か、開いていれば**読み直すだけ**か。
      決めるのはこの関数の下のほう（同じ作品か・静かに届いたか）なので、ここでは
      箱だけ用意し、書き終えた時点（約束の `then`）で中を見る。`then` は必ずこの
      関数を抜けたあとに走るので、下で決めた値が間に合う
    */
    const afterRecorded: { open: boolean } = { open: false };
    /*
      **行を作った時刻を持たせる**（設計書6.96.5）。検知したばかりの行も、取り込みや［採る］が
      同じ行に当てた書き換えを控えからたどれるように（置き場から戻した行は検知の時刻を持つ）
    */
    const madeAt = new Date().toISOString();
    for (const item of contents.items ?? []) item.detectedAt ??= madeAt;
    if (!options.restored) {
      this.stampProducer(category, [
        ...(contents.items ?? []),
        ...(contents.contradictions ?? []),
        ...(contents.recordUpdates ?? []),
      ]);
      const recorded = [
        ...(contents.items ?? []),
        ...(contents.contradictions ?? []),
      ].flatMap((row) => {
        const draft = findingDraftOf(category, row);
        return draft === undefined ? [] : [{ row, draft }];
      });
      const drafts = recorded.map(({ draft }) => draft);
      /*
        **書き終えてから、開いている校正・メモパネルへ知らせる**（作者の報告、
        2026-10-03。設計書6.96.7）。パネルは置き場を読んで指摘を並べるが、
        知らせる口が判断のあとにしか無く、開いたまま検知しても並ばなかった
        （閉じて開き直すと並んだ）。**書く前に知らせると、読み直しても空のまま**
        なので、記録の約束が済んでから呼ぶ。`recordFindings` は失敗を内側で
        受け止めて返るので、失敗しても読み直しは走る（並ぶものが無いだけ）。

        **検知が終わって開くときも、書き終えてから開く**（作者の裁定 2026-10-04）。
        先に開くと置き場がまだ空で、今回の指摘が並ばない。開けば読み直しも済む
        （既に開いていれば `revealAndReload`）ので、読み直しは重ねない
      */
      void recordFindings(work, drafts)
        .then((built) => {
          recorded.forEach(({ row }, index) => {
            const finding = built[index];
            // 原文が記録した行に在るときだけ控える（探し直して別の行へ移した物は、この行の隣ではない）
            if (finding && "suggestion" in row && finding.hintLine === row.line) {
              row.beside = { before: finding.before, after: finding.after };
            }
          });
          return afterRecorded.open
            ? this.openFindingsView(work, true)
            : refreshSceneMemoFindings(work.id);
        })
        .catch((error: unknown) =>
          // 読み直せなくても検知は止めない。理由はログへ
          workLog(work.folderPath).line(
            `校正・メモパネル：指摘を書いたあとの読み直し（または開く）に失敗しました（${
              error instanceof Error ? error.message : String(error)
            }）。`
          )
        );
    }

    // **表示中の作品の作業を、先に控えへ戻す。** 届いたのがどちらの作品でも通す
    this.stashCurrent();

    const entry = this.workBucketsOf(work);
    const bucket = entry.categories.get(category) ?? emptyBucket();

    /*
      **番号の作り方が違うだけの同じ指摘を、先に畳む**（設計書6.96.4）。

      置き場から戻した指摘の番号は中身から作った `f…`、検知が出す番号は
      `チャンク:行:並び` である。`mergeProposals` は番号で突き合わせるので、
      このままだと**戻した指摘ともう一度検知した指摘が二重に並ぶ**。

      見分けの拠り所は「置き場での番号」1つだけにする（`findingIdOf`）。
      **残すのは検知したてのほう**——戻した指摘はチャンクのハッシュを
      持たず、再チェックへ渡せない。逆に置き場から戻す側（`restored`）が
      呼んだときは、既に画面にある検知の結果を守る。
    */
    const identityOf = (
      item: ProposalViewItem | ContradictionViewItem
    ): string[] => identitiesOfRow(work.folderPath, category, item);
    const foldOptions = { keepIncoming: !options.restored };
    // 同じ語が並ぶ行を当ててから検知し直しても、残りが落ちない・前の行と二重にならないように
    const prepared = options.restored
      ? {
          existing: bucket.items,
          incoming: renumberColliding(bucket.items, contents.items ?? []),
        }
      : prepareDetected(bucket.items, contents.items ?? []);
    const foldedItems = foldSameFindings(
      prepared.existing,
      prepared.incoming,
      identityOf,
      foldOptions
    );
    const foldedContradictions = foldSameFindings(
      bucket.contradictions,
      contents.contradictions ?? [],
      identityOf,
      foldOptions
    );
    /** 畳んだあとに残った、今回届いたぶん（件数もこちらで数える） */
    const arrivedItems = foldedItems.incoming;
    const arrivedContradictions = foldedContradictions.incoming;

    const before = bucket.items;
    bucket.items = this.keepPressed(
      before,
      mergeProposals(foldedItems.existing, foldedItems.incoming)
    );
    bucket.contradictions = mergeProposals(
      foldedContradictions.existing,
      foldedContradictions.incoming
    );
    bucket.recordUpdates = mergeProposals(
      bucket.recordUpdates,
      contents.recordUpdates ?? []
    );
    // **今回届いたぶんが、一覧に何件残ったかを数える**（設計書6.8）。
    // 完了通知はこの数を「指摘 N件」と言う。検知が返した件数をそのまま
    // 言うと、前に適用済み・解消済みだったものまで数えて、パネルの
    // 見出しと食い違う（2026-09-06、作者の報告）
    const arrivedCount = [
      countIncoming(bucket.items, arrivedItems),
      countIncoming(bucket.contradictions, arrivedContradictions),
      countIncoming(bucket.recordUpdates, contents.recordUpdates ?? []),
    ].reduce(
      (sum, count) => ({
        remaining: sum.remaining + count.remaining,
        handled: sum.handled + count.handled,
      }),
      { remaining: 0, handled: 0 }
    );
    // 反映の手順は、いちばん新しく渡されたものを使う（古い閉包を握らない）
    if (contents.applyRecordUpdate) {
      bucket.applyRecordUpdate = contents.applyRecordUpdate;
    }
    if (contents.dismissRecordUpdate) {
      bucket.dismissRecordUpdate = contents.dismissRecordUpdate;
    }
    if (contents.registerForeshadow) {
      bucket.registerForeshadow = contents.registerForeshadow;
    }
    entry.categories.set(category, bucket);

    // まだ何も出していないとき、または同じ作品なら、これまでどおり前面へ
    // 上で表示中の作品を控えへ戻してあるので、`takeOver` で移っても作業は消えない
    if (
      !this.work ||
      this.keyOf(this.work) === this.keyOf(work) ||
      options.takeOver
    ) {
      this.work = work;
      /*
        **静かに届いたものは、作者が見ている分類を奪わない**（0.45.2）。

        開いたときの読み込み（`primePendingRecordUpdates`）は作者が押した
        操作ではない。推敲を1件ずつ見ている最中に「設定資料の更新」へ
        画面が移ると、どこまで見たか分からなくなる。**別の作品の結果が
        届いても画面は奪わない**のと同じ考え方を、同じ作品の中にも通す。

        ただし**まだ何も出していないときは、そのまま出す**——溜まっている
        承認待ちを開いた瞬間に見せるのが 0.45.0 の狙いで、ここを塞ぐと
        「まだ検知結果がありません」に戻ってしまう。
      */
      const showing =
        this.items.length > 0 ||
        this.contradictions.length > 0 ||
        this.recordUpdates.length > 0;
      if (options.quiet && showing && this.category !== category) {
        // タブの件数は増やす（届いたことは分かるようにする）
        this.postItems();
        return arrivedCount;
      }
      // **中身は今までどおり追う**——上の［提案パネル］や「提案パネルを開く」で開いたときに、
      // この分類が出ているように
      this.activate(category);
      if (!options.quiet) {
        /*
          **校正・メモパネルに並ぶ種類は、そちらを開く**（作者の裁定 2026-10-04。
          報告「Ctrl+Alt+T が終わると提案パネルが開く」）。指摘は校正・メモパネルに
          位置順で並び（6.96.5）、提案パネルは校正・メモパネルの上の［提案パネル］などから今までどおり開ける。
          開くのは指摘を書き終えてから（上の `afterRecorded`）。
          置き場へ書かない（`restored`）ときは、待つものが無いのでその場で開く
        */
        if (this.showsInFindingsView(category)) {
          if (options.restored) void this.openFindingsView(work, true);
          else afterRecorded.open = true;
        } else {
          // **書いている手からフォーカスを奪わない**（右の列に出すだけ）
          void vscode.commands.executeCommand(OPEN_PROPOSALS_COMMAND, {
            preserveFocus: true,
          });
        }
      }
      return arrivedCount;
    }

    // **画面には触らない。** 切り替え口の一覧だけ作り直し、届いたことは通知で伝える
    this.postItems();
    // 開いたときの読み込みでは、届いたことを知らせない（作者は押していない）
    if (options.quiet) return arrivedCount;
    /*
      **同じ作品の知らせは1つにまとめる**（作者の裁定 2026-10-17）。答えていない
      知らせがあるうちは新しく出さず、押したときに出す分類だけを差し替える。
      続けて走らせると、右下が同じ作品の知らせで埋まって、ほかの知らせが
      読めなくなるため。件数は「作品」欄の数で分かる
    */
    const offerKey = this.keyOf(work);
    const pending = this.pendingOffers.get(offerKey);
    if (pending) {
      pending.category = category;
      return arrivedCount;
    }
    const offer = { category };
    this.pendingOffers.set(offerKey, offer);
    // **答えを待たない。** 待つと、検知を終えた側の処理が作者の返事まで止まる
    whenNoticePicked(
      vscode.window.showInformationMessage(
        arrivalNoticeText(work.title, category, arrivedCount.remaining),
        "表示する"
      ),
      (answer) => {
        // 押しても閉じても、この知らせは片づいた。次に届いたら新しく知らせる
        if (this.pendingOffers.get(offerKey) === offer) {
          this.pendingOffers.delete(offerKey);
        }
        if (answer === "表示する") this.showOffered(work, offer.category);
      },
      { label: "提案パネルの作品の切り替え", workFolder: work.folderPath }
    );
    return arrivedCount;
  }

  /**
   * 別の作品の知らせで［表示する］が押されたとき、その作品へ移る。
   *
   * **押されたときだけ移る**（作者の裁定 2026-10-17「奪わないまま、知らせに
   * 切り替えのボタン」）。届いただけでは `replaceContents` は画面に触らない。
   */
  private showOffered(work: WorkEntry, category: string): void {
    // 答えるまでの間に、作者がその一覧を空にしていることがある
    const entry = this.buckets.get(this.keyOf(work));
    if (!entry?.categories.has(category)) return;

    this.stashCurrent();
    this.work = entry.work;
    this.activate(category);
    // 作者が「表示する」を押したので、フォーカスごと移す。校正・メモパネルに
    // 並ぶ種類はそちらを開く（作者の裁定 2026-10-04。作品ごとに1枚なので、
    // いま見ている作品の校正・メモパネルは奪わない）。指摘はふつう答えを待つ
    // あいだに書き終えており、間に合わなくても、書き終えたときの読み直し
    // （`refreshSceneMemoFindings`）で開いているパネルに並ぶ
    if (this.showsInFindingsView(category)) {
      void this.openFindingsView(entry.work, false);
      return;
    }
    void vscode.commands.executeCommand(OPEN_PROPOSALS_COMMAND);
  }

  /**
   * 検知が終わったときに開くのが、校正・メモパネルか（作者の裁定 2026-10-04）。
   *
   * **校正・メモパネルに並ぶ種類＝置き場へ残す種類**（`findingCategoryOf`。
   * `core/findingSource.ts` の表1つ）。並ばない種類（設定資料の更新・名前の
   * 付け替え・単話プロット・編集部からの提案・バックアップとの違い）は、
   * 開いても見るものが無いので今までどおり提案パネルを開く。ここに分類名の
   * 一覧を写すと、検知を足したときに開く先だけが古くなる。
   *
   * **編集者モードでは開かない。** 校正・メモパネルの［済み］は本文のメモ行を
   * 消すので、編集者モードでは使えない画面である（`core/editorMode.ts`）。
   * そこへ開こうとすると「使えません」が出るだけなので、提案パネルのままにする。
   */
  private showsInFindingsView(category: string): boolean {
    return (
      findingCategoryOf(category) !== undefined &&
      // モードは `isEditorMode` から読む（このファイルが前から使う口。単体テストの
      // 多くがこの口だけを差し替えている）
      isCommandAllowed(OPEN_SCENE_MEMOS_COMMAND, isEditorMode() ? "editor" : "author")
    );
  }

  /**
   * その作品の校正・メモパネルを開く（既に開いていれば前に出して読み直す）。
   * **コマンドを通す**——画面を開く処理を直に呼ぶと、ここの試験まで画面の代役を
   * 用意することになる（`OPEN_PROPOSALS_COMMAND` と同じ考え）。
   */
  private async openFindingsView(
    work: WorkEntry,
    preserveFocus: boolean
  ): Promise<void> {
    await vscode.commands.executeCommand(
      OPEN_SCENE_MEMOS_COMMAND,
      { type: "work", work },
      { preserveFocus }
    );
  }

  /** その作品の置き場（無ければ作る）。題名はいちばん新しいものへ揃える */
  /**
   * 置き場のキー。**id ではなく作品フォルダー**で引く（0.40.7）。
   *
   * 同じ作品でも id が変わる経路がある（登録し直し・書庫の子作品）。
   * id で引くと、設定資料の更新を出したあとの推敲が**別の作品の結果**と
   * 見なされ、「表示する」の知らせだけ出て一覧もタブも印も変わらなかった
   * （実機、2026-09-07）。フォルダーなら同じ作品は必ず同じ場所へ落ちる
   */
  private keyOf(work: WorkEntry): string {
    // 比べ方は登録簿の重複の見方と同じ（`isSameFolder`。2026-09-24）
    for (const [key, entry] of this.buckets) {
      if (path.isSameFolder(entry.work.folderPath, work.folderPath)) {
        return key;
      }
    }
    // 初めて見る作品は id で置く（画面へ送る `workId` もこの値）
    return work.id;
  }

  private workBucketsOf(work: WorkEntry): WorkBuckets {
    const found = this.buckets.get(this.keyOf(work));
    if (found) {
      found.work = work;
      return found;
    }
    const created: WorkBuckets = { work, categories: new Map() };
    this.buckets.set(this.keyOf(work), created);
    return created;
  }

  /** いま表示している作品の、分類ごとの置き場（まだ何も無ければ空） */
  private currentCategories(): Map<string, CategoryBucket> {
    const entry = this.work ? this.buckets.get(this.keyOf(this.work)) : undefined;
    return entry?.categories ?? new Map();
  }

  /**
   * いま画面に出している分の状態を、置き場へ書き戻す。
   *
   * **配列は同じものを共有しているが、`applyRecordUpdate` は別**なので、
   * ここで揃える。切り替えのたびに必ず通す。
   */
  private stashCurrent(): void {
    const work = this.work;
    if (!work) return;
    const entry = this.buckets.get(this.keyOf(work));
    if (this.items.length === 0 &&
        this.contradictions.length === 0 &&
        this.recordUpdates.length === 0 &&
        !entry?.categories.has(this.category)) {
      return;
    }
    this.workBucketsOf(work).categories.set(this.category, {
      items: this.items,
      contradictions: this.contradictions,
      recordUpdates: this.recordUpdates,
      applyRecordUpdate: this.applyRecordUpdate,
      dismissRecordUpdate: this.dismissRecordUpdate,
      registerForeshadow: this.registerForeshadow,
    });
  }

  /**
   * シーンメモの横で見送られた指摘を、この一覧からも下げる（設計書6.96.5）。
   *
   * **同じ指摘は2つの画面に出る。** 片方で片付けたものがもう片方に残ると、
   * 作者は同じものを二度読む。**置き場への追記は呼んだ側が済ませている**
   * ので、ここは画面の印を付け替えるだけである（本文にも置き場にも触らない）。
   *
   * 見分けは**置き場での番号**（`findingIdOf`）でする。画面の番号は検知が
   * 付けた `チャンク:行:並び` で、置き場の番号とは別物だからである。
   *
   * **作者の判断が入っている行は触らない。** 適用済みを見送りにすると、
   * 戻す（undo）先が消える。
   */
  noteFindingDismissed(work: WorkEntry, findingId: string): void {
    this.stashCurrent();
    const entry = this.buckets.get(this.keyOf(work));
    if (!entry) return;
    let changed = false;
    for (const [category, bucket] of entry.categories) {
      const rows: Array<ProposalViewItem | ContradictionViewItem> = [
        ...bucket.items,
        ...bucket.contradictions,
      ];
      for (const row of rows) {
        if (row.status !== "pending") continue;
        const identities = identitiesOfRow(work.folderPath, category, row);
        if (!identities.includes(findingId)) continue;
        row.status = "dismissed";
        changed = true;
      }
    }
    if (changed) this.postItems();
  }

  /**
   * 作品の本文が変わったら、まだ手を付けていない指摘を照らし直す（作者の知らせ
   * 2026-11-27「誤字脱字を直接書き換えるとパネルから消えない」。設計書6.96.5）。
   *
   * 呼ぶのは作品フォルダーの見張り（`WorkFolderWatchers`。500ms まとめてから
   * 作品ごとに1回）。VS Code の素のエディターの保存も、原稿エディターの書き込みも
   * ここへ届く。
   *
   * - 原文が本文のどこにも無くなった指摘は、`"resolved"`＋`fixedInText` にする
   *   （灰色の「直した」で一覧の下に残り、残りの件数は減る。2026-12-06 から矛盾・逸脱の
   *   引いた文も照らす）。**見送り（作者の判断）とは混ぜない**
   * - 外したあとに原文が戻っていれば、未処理へ戻す（いまの本文で決まる状態にする。
   *   保存の途中を読み違えても、次の知らせで直る）
   * - **本文には書かない**（実装ルール1）。置き場へも判断の行を足さない——
   *   見張りのたびに同期されるファイルが変わり、作業ツリーが汚れる。
   *   校正・メモパネルは、置き場から読み直すときに同じ探し直しで落とす
   *
   * 照らすのは、まだ手を付けていない指摘を持つファイルだけ。読めなければ
   * ログに残して、そのファイルを飛ばす（ほかのファイルは照らす）。
   *
   * **知らせに乗って届いたファイルだけを照らし直す**（動作の高速化、2026-11-27）。
   * 1話を保存するたびに、指摘のある全話を読み直していた。照らし終えたあと変わって
   * いないファイルの行は、照らしても判断が同じなので飛ばす。道の無い知らせでは
   * 今までどおり全部を照らす。まだ一度も照らせていない行は、どの知らせでも照らす。
   *
   * @param changedFiles 変わったファイル（見張りが 500ms のあいだに受けた道）。
   *   空・省略・URI の道を含むときは作品ぜんたいの知らせとして扱う
   */
  async noteManuscriptEdited(
    work: WorkEntry,
    changedFiles?: readonly string[]
  ): Promise<void> {
    const key = path.normalizeForComparison(work.folderPath);
    this.noteFixCheckChanges(key, changedFiles);
    if (this.fixCheckRunning.has(key)) {
      this.fixCheckAgain.add(key);
      return;
    }
    this.fixCheckRunning.add(key);
    try {
      do {
        this.fixCheckAgain.delete(key);
        await this.recheckRowsAgainstText(work);
      } while (this.fixCheckAgain.has(key));
    } finally {
      this.fixCheckRunning.delete(key);
    }
  }

  /** 知らせの番号を進める（`noteManuscriptEdited`）。照らす前に、届いたその場で呼ぶ */
  private noteFixCheckChanges(
    key: string,
    changedFiles: readonly string[] | undefined
  ): void {
    let generations = this.fixCheckGenerations.get(key);
    if (!generations) {
      generations = { all: 0, files: new Map() };
      this.fixCheckGenerations.set(key, generations);
    }
    /*
      **道の分からない知らせは、作品ぜんたいの知らせにする。** URI の場所
      （ブラウザ版・vscode-vfs）は道の表し方が行の道と揃う保証が無いので、
      取り違えて照らし漏らすより、全部を照らすほうへ倒す
    */
    if (
      !changedFiles ||
      changedFiles.length === 0 ||
      changedFiles.some((filePath) => path.isUriString(filePath))
    ) {
      generations.all += 1;
      return;
    }
    for (const filePath of changedFiles) {
      const fileKey = path.normalizeForComparison(filePath);
      generations.files.set(fileKey, (generations.files.get(fileKey) ?? 0) + 1);
    }
  }

  private async recheckRowsAgainstText(work: WorkEntry): Promise<void> {
    this.stashCurrent();
    const entry = this.buckets.get(this.keyOf(work));
    if (!entry) return;
    const generations = this.fixCheckGenerations.get(
      path.normalizeForComparison(work.folderPath)
    ) ?? { all: 0, files: new Map<string, number>() };

    /*
      **矛盾・逸脱の行も照らす**（作者の知らせ 2026-12-06「矛盾部分を書き換えましたが、
      パネルから消えません」）。置き換えの行は原文、矛盾の行は引いた文（`excerpt`）で照らす
    */
    const byFile = new Map<
      string,
      { items: ProposalViewItem[]; contradictions: ContradictionViewItem[] }
    >();
    const isFresh = (
      row: ProposalViewItem | ContradictionViewItem,
      quote: string
    ): boolean => {
      const fileKey = path.normalizeForComparison(row.filePath);
      // 照らし終えたあと、そのファイルの知らせが来ていない行は飛ばす
      const stamp = this.fixCheckStamps.get(row);
      return Boolean(
        stamp &&
          stamp.all === generations.all &&
          stamp.file === (generations.files.get(fileKey) ?? 0) &&
          stamp.line === row.line &&
          stamp.original === quote
      );
    };
    const groupOf = (filePath: string) => {
      const fileKey = path.normalizeForComparison(filePath);
      let group = byFile.get(fileKey);
      if (!group) {
        group = { items: [], contradictions: [] };
        byFile.set(fileKey, group);
      }
      return group;
    };
    /** 行 → 分類（写し直したとき、置き場での番号を控えるため） */
    const categoryOfRow = new Map<ProposalViewItem, string>();
    for (const [category, bucket] of entry.categories) {
      for (const row of bucket.items) {
        if (!isFixCheckTarget(row) || isFresh(row, row.original)) continue;
        groupOf(row.filePath).items.push(row);
        categoryOfRow.set(row, category);
      }
      for (const row of bucket.contradictions) {
        if (!isContradictionFixCheckTarget(row) || isFresh(row, row.excerpt)) continue;
        groupOf(row.filePath).contradictions.push(row);
      }
    }

    let changed = false;
    for (const [fileKey, group] of byFile) {
      const rows = group.items;
      const filePath = (rows[0] ?? group.contradictions[0]).filePath;
      // **読む前に番号を控える。** 読んでいる間に届いた知らせは、次の回で照らす
      const all = generations.all;
      const file = generations.files.get(fileKey) ?? 0;
      let text: string;
      try {
        text = (await readTextFile(filePath)).text;
      } catch (error) {
        workLog(work.folderPath).line(
          `提案パネル：本文で直されたかの照らし直しで、読めないファイルを飛ばしました（${filePath}・${
            error instanceof Error ? error.message : String(error)
          }）。`
        );
        continue;
      }
      if (!canCheckFixedInText(text)) continue;
      // **区切るのはファイルごとに1回**（指摘ごとに全文を区切り直さない）
      const lines = text.split("\n");
      for (const row of rows) {
        // 読み込みを待つあいだに、作者が［適用］や［見送る］を押していることがある
        if (!isFixCheckTarget(row)) continue;
        const message = [row.reason, row.detail].filter(Boolean).join("：");
        const state = rowStateInText(text, { ...row, message }, lines);
        let fixed = state === "lost";
        // 行ぜんたいで照らす行：行は書き換わったが、直す語は残っている（「直した」ではない）
        let lineChanged = state === "changed";
        if ((fixed || lineChanged) && row.status !== "resolved") {
          /*
            **このパソコンが同じ行に当てた直しで原文が消えたなら、作者が直したのではない**
            （設計書6.96.5）。編集者の提案の［採る］・取り込みの［直す］は、この一覧の
            写し直し（`carrySameLineFindings`）を通らないので、控えから写す
          */
          const carried = carryAroundDetection(
            sessionLineEdits,
            row.filePath,
            {
              ...carriedAimOf(row),
              target: row.target,
              line: row.line,
            },
            row.detectedAt,
            text,
            false
          );
          if (carried.kind === "carried") {
            if (!row.findingId) {
              row.findingId = identitiesOfRow(work.folderPath, categoryOfRow.get(row) ?? "", row)[0];
            }
            Object.assign(row, carriedAimOf(carried), { carriedLine: undefined });
            fixed = false;
            lineChanged = false;
          } else if (carried.kind === "broken") {
            row.originalBrokenByApply = true;
            continue;
          }
        }
        this.fixCheckStamps.set(row, { all, file, line: row.line, original: row.original });
        if ((row.lineChanged ?? false) !== lineChanged) {
          row.lineChanged = lineChanged || undefined;
          changed = true;
        }
        if (row.status === "resolved") {
          if (fixed) continue;
          row.status = "pending";
          row.fixedInText = undefined;
          changed = true;
        } else if (fixed) {
          row.status = "resolved";
          row.fixedInText = true;
          // 前に当て損ねた理由（赤い文）は、直された今は当てはまらない
          row.statusDetail = undefined;
          changed = true;
        }
      }
      for (const row of group.contradictions) {
        if (!isContradictionFixCheckTarget(row)) continue;
        const gone = isQuoteGoneFromText(text, row.excerpt, row.line);
        this.fixCheckStamps.set(row, { all, file, line: row.line, original: row.excerpt });
        if (!gone) {
          this.quoteSeenInText.add(row);
          if (row.status === "resolved") {
            row.status = "pending";
            row.fixedInText = undefined;
            changed = true;
          }
          continue;
        }
        if (row.status === "resolved") continue;
        // 引用を本文と照らしてから並べた行か、照らし直しで一度は本文に在った行だけ
        if (!quoteCheckedAtDetection(row) && !this.quoteSeenInText.has(row)) continue;
        row.status = "resolved";
        row.fixedInText = true;
        changed = true;
      }
    }
    if (changed) this.postItems();
  }

  /**
   * このパネルの［適用］／［戻す］で1行を書き換えたあと、同じ行のまだ手を付けて
   * いない指摘の原文を、書き換えた後の行へ写し直す（設計書6.96.5。同じ文に指摘が
   * 2つあると、片方を当てたとき、もう片方の原文が本文から消える）。
   *
   * - 写せた → 原文を差し替える。押せばそのまま当たる。**置き場での番号は写す前の
   *   ものを控える**——番号は原文から作るので、差し替えると採った・見送ったの記録が
   *   置き場の行と噛み合わなくなる
   * - 写せない → `originalBrokenByApply` を立てて残す（黙って外さない）。押せば
   *   ［適用］の照らしが「位置を特定できません」で止める
   * - 前に写せなかった行は、書き換えた後の行に原文が戻っていれば印を外す
   *   （Aを戻したとき）
   *
   * 当て終えた行は、［戻す］の手がかりだけを同じ書き換えで写す（`carryAppliedPosition`）。**行番号では
   * なく、当てた直後の行の文で見分ける**——作者が上に行を足すと、同じ行番号に別の行が来ている。
   *
   * 作者が手で直したときの照らし直し（`recheckRowsAgainstText`）はここを通らない。
   * 計算は `carryFindingOverEdit`（書き換えた位置から決め、探し直さない）。
   */
  private carrySameLineFindings(
    work: WorkEntry,
    edited: ProposalViewItem,
    linesBefore: readonly string[],
    edit: LineEdit
  ): void {
    const lineBefore = linesBefore[edited.line - 1];
    if (lineBefore === undefined) return;
    const twin = linesBefore.filter((other) => other === lineBefore).length > 1;
    this.stashCurrent();
    const entry = this.buckets.get(this.keyOf(work));
    if (!entry) return;
    const lineAfter =
      lineBefore.slice(0, edit.at) +
      edit.inserted +
      lineBefore.slice(edit.at + edit.removed.length);
    const fileKey = path.normalizeForComparison(edited.filePath);
    for (const [category, bucket] of entry.categories) {
      for (const row of bucket.items) {
        if (row === edited) continue;
        if (row.status === "applied") {
          if (row.appliedLine !== lineBefore) continue;
          if (path.normalizeForComparison(row.filePath) !== fileKey) continue;
          // 同じ文の行がほかにもあるなら、行番号も同じものだけ（写さなければ、［戻す］は断るだけ）
          if (twin && row.line !== edited.line) continue;
          // 原文を差し替えることがあるので、番号は先に控える（番号は原文から作るため）
          if (!row.findingId) {
            row.findingId = identitiesOfRow(work.folderPath, category, row)[0];
          }
          carryAppliedPosition(row, lineBefore, lineAfter, edit);
          continue;
        }
        if (row.line !== edited.line) continue;
        if (row.status !== "pending" && row.status !== "failed") continue;
        if (row.busy || row.proposalId || row.lineBlock) continue;
        if (path.normalizeForComparison(row.filePath) !== fileKey) continue;
        if (row.carriedLine === lineBefore) row.carriedLine = lineAfter;
        if (row.originalBrokenByApply) {
          if (originalStartIn(lineAfter, row) !== -1) row.originalBrokenByApply = undefined;
          continue;
        }
        const carried = carryFindingOverEdit(lineBefore, edit, row);
        if (carried.kind === "untouched") continue;
        if (carried.kind === "broken") {
          row.originalBrokenByApply = true;
          continue;
        }
        if (!row.findingId) {
          row.findingId = identitiesOfRow(work.folderPath, category, row)[0];
        }
        Object.assign(row, carriedAimOf(carried));
      }
    }
  }

  /**
   * 校正・メモパネルの［直す］——置き場の1件を、**［適用］と同じ関数**で本文へ当てる
   * （設計書6.96.5。作者の裁定 2026-10-03「［直す］1手で本文が直る」）。
   *
   * 行は呼ぶ側（`primeFindings.applyFindingFromMemo`）が先にこの一覧へ置いてある。
   * ここで写しの適用処理を書かず `applyIssue` を呼ぶので、検算・競合マーカーの
   * 関門・校閲ロック・`writeTextFilePreservingFormat`・適用後の読み直し・
   * 採否の記録（置き場の判断の行と `history/ai-verdicts.jsonl`）がそのまま揃う。
   *
   * **画面は前へ出さない**（1手で済ませる裁定）。行は［適用］を押したときと同じく
   * 「適用済み・［戻す］」になり、残り件数から外れる。
   */
  async applyFinding(
    work: WorkEntry,
    category: string,
    finding: PointedFinding,
    /**
     * 行を一覧へ置く。**順番が来てから呼ぶ**——前の操作の途中で置くと、処理中の行が新しい行に
     * 入れ替わり、印が付かない。結果を返したら、当てずにそれを返す
     */
    place?: () => Promise<FindingFixOutcome | undefined>
  ): Promise<FindingFixOutcome> {
    return this.inTurn(async () => {
      const stopped = await place?.();
      if (stopped) return stopped;
      return this.runOnFindingRow({ work, category }, finding, "applied", (row) =>
        this.applyIssue({ work, category }, row)
      );
    });
  }

  /**
   * 本文の指摘への操作を、押した順に1つずつ通す（設計書6.96.5）。
   *
   * 行に印が付くのは本文への書き込みと記録が済んだあとなので、途中で同じ行の2度めが動き出すと
   * もう一度当たる。順に通せば、2度めが動くときには印が付いていて何もしない。**別の行の操作は
   * 捨てずに順番を待つ**（「作業中」の印で弾くと、続けて押した次の行が黙って捨てられる）。
   * 前の操作が失敗・例外で終わっても、次は動く
   */
  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    return runSerialized(this.turnKey, task);
  }

  /** 順番待ち・処理中の行（同じ行を2度押せば2つ入る） */
  private readonly pressed = new Set<{ readonly item: ProposalViewItem }>();

  /**
   * 検知の結果で並びが差し替わっても、**順番待ち・処理中の行は、その行のまま残す**（設計書6.96.5）。
   *
   * まだ決めていない行は、届いた新しい行に置き換わる。押した行と指す所が同じなら中身だけを移し、
   * 行そのもの（と、済んだときに付く印）は残す。指す所の同じ行が無ければ何もしない——順番が来た
   * とき、並びに無いので当てずに理由を出す（番号は「チャンク:行:並び」で、別の指摘が同じ番号を持つ）
   */
  private keepPressed(
    before: readonly ProposalViewItem[],
    after: ProposalViewItem[]
  ): ProposalViewItem[] {
    const merged = [...after];
    for (const item of new Set([...this.pressed].map((entry) => entry.item))) {
      if (!before.includes(item) || merged.includes(item)) continue;
      const at = merged.findIndex((row) => isRemaining(row) && sameAim(row, item));
      if (at >= 0) merged[at] = Object.assign(item, merged[at]);
    }
    return merged;
  }

  /** その行の操作を、順番を待って動かす。待つあいだに並びから消えていたら、何もせず理由を出す */
  private async onPressed(
    scope: RowScope,
    item: ProposalViewItem,
    task: () => Promise<void>
  ): Promise<void> {
    const entry = { item };
    this.pressed.add(entry);
    try {
      await this.inTurn(async () => {
        if (this.bucketAt(scope).items.includes(item)) await task();
        else notifyRowGone(item);
      });
    } finally {
      this.pressed.delete(entry);
    }
  }

  /** 行ごとの通し番号。並びが変わっても、画面の行と手元の行を結び付ける */
  private readonly rowKeys = new WeakMap<object, number>();
  private lastRowKey = 0;

  private rowKeyOf(row: ProposalViewItem | ContradictionViewItem): number {
    let key = this.rowKeys.get(row);
    if (key === undefined) {
      key = this.lastRowKey += 1;
      this.rowKeys.set(row, key);
    }
    return key;
  }

  /** 画面へ送る行に、押されたときに照らす印を付ける */
  private stamped<T extends ProposalViewItem | ContradictionViewItem>(
    row: ProposalViewItem | ContradictionViewItem,
    shown: T
  ): T & RowStamp {
    return { ...shown, rowKey: this.rowKeyOf(row), rowAim: rowAimOf(row) };
  }

  /**
   * 押された行を引く。**画面の行と同じ行か、指す所が同じ行だけを返す**——描き直す前の画面で押すと、
   * 同じ番号が別の指摘を指していることがある。印の無い知らせ（試験など）は番号だけで引く
   */
  private pressedRow<T extends ProposalViewItem | ContradictionViewItem>(
    rows: readonly T[],
    message: RowMessage
  ): T | undefined {
    const { id, rowKey, rowAim } = message;
    if (rowKey === undefined) return rows.find((row) => row.id === id);
    return (
      rows.find((row) => this.rowKeyOf(row) === rowKey) ??
      rows.find((row) => row.id === id && rowAimOf(row) === rowAim) ??
      rows.find((row) => rowAimOf(row) === rowAim)
    );
  }

  /** 知らせの行がある作品と分類。**画面が出していたほう**で、いま手元が出しているものではない */
  private scopeOf(message: object): RowScope | undefined {
    const { workId, category } = message as RowSource;
    const entry = workId === undefined ? undefined : this.buckets.get(workId);
    if (entry && category !== undefined) return { work: entry.work, category };
    return this.work && { work: this.work, category: this.category };
  }

  private readonly turnKey = `proposalPanel:${(panelCount += 1)}`;

  /** 処理中の行（設定資料の更新・矛盾など、本文の指摘でない行）の番号 */
  private readonly busyRows = new Set<string>();

  /**
   * 画面の行への操作。本文の指摘は順番を待ち、押したときの作品・分類・行で動かす。**いま画面に
   * 出しているものは見も動かしもしない**——順番待ちのあいだに作者が別のタブを開いても押した行に効き、
   * 裏の処理が開いたタブを差し替えて、そこで押した操作を取りこぼすこともない。設定資料の更新は、
   * 同じ行の2度めだけを止める（反映の途中で作者に訊くことがあり、ほかの行まで待たせられないため）
   */
  private async onRow(scope: RowScope, message: RowMessage): Promise<void> {
    const { id } = message;
    const bucket = this.bucketAt(scope);
    const item = this.pressedRow(bucket.items, message);
    const contradiction = this.pressedRow(bucket.contradictions, message);
    const update = bucket.recordUpdates.find((row) => row.id === id);
    if (!item && !contradiction && !update) {
      // **押しても何も起きない、を黙って起こさない**
      notifyRowGone();
      return;
    }
    switch (message.type) {
      case "askNotation":
        if (item) await this.askNotationFor(scope, item);
        return;
      case "recheck": {
        const row = item ?? contradiction;
        if (row) await this.recheckIssue(scope, row);
        return;
      }
      case "unmarkFixed": {
        const row = contradiction ?? item;
        if (row) await this.unmarkFixed(scope, row);
        return;
      }
      case "openSettings":
        if (contradiction) await this.openSettingsFor(scope, contradiction);
        return;
      case "registerForeshadow":
        // 登録を待つあいだの2度めで、伏線が2つできないように
        if (contradiction) {
          await this.once(JSON.stringify([scope.work.id, scope.category, id]), () =>
            this.registerForeshadowFor(scope, contradiction)
          );
        }
        return;
      case "markFixed":
        if (contradiction) await this.markFixed(scope, contradiction);
        return;
      case "markIntentional":
        if (contradiction) await this.markIntentionalRow(scope, contradiction);
        return;
    }
    if (item) {
      await this.onPressed(scope, item, () => this.onItem(scope, item, message.type));
      return;
    }
    if (contradiction && message.type === "dismiss") {
      await this.dismissContradiction(scope, contradiction);
      return;
    }
    if (update) {
      const { type } = message;
      if (type !== "apply" && type !== "dismiss") return;
      await this.once(JSON.stringify([scope.work.id, scope.category, id]), async () => {
        if (type === "dismiss") await this.dismissUpdate(scope, update);
        else await this.applyRecordUpdateById(scope, id, message.dropKeys);
      });
    }
  }

  /** 本文の指摘1件への操作（順番が来てから呼ぶ） */
  private async onItem(
    scope: RowScope,
    item: ProposalViewItem,
    type: RowMessage["type"]
  ): Promise<void> {
    if (type === "apply") await this.applyIssue(scope, item);
    else if (type === "undo") await this.undoIssue(scope, item);
    else if (type === "dismiss") await this.dismissIssue(scope, item);
    else if (type === "keepWord") await this.keepWord(scope, item);
    else if (type === "keepIjiDokunKanji") await this.keepIjiDokunKanji(scope, item);
  }

  /** 同じ鍵の操作が動いているあいだの2度めを止める */
  private async once(key: string, task: () => Promise<void>): Promise<void> {
    if (this.busyRows.has(key)) return;
    this.busyRows.add(key);
    try {
      await task();
    } finally {
      this.busyRows.delete(key);
    }
  }

  /**
   * 校正・メモパネルの［戻す］——当てた1件を、提案パネルの［戻す］と同じ関数で戻す
   * （設計書6.96.5）。
   *
   * 既に提案パネルの側で戻してあれば、何もせずに「戻っている」と返す。
   */
  async undoFinding(
    work: WorkEntry,
    category: string,
    finding: PointedFinding
  ): Promise<FindingFixOutcome> {
    return this.inTurn(() =>
      this.runOnFindingRow({ work, category }, finding, "pending", (row) =>
        this.undoIssue({ work, category }, row)
      )
    );
  }

  /**
   * その作品・その分類の一覧で、置き場の番号に当たる行へ `run` を掛ける。
   *
   * **画面に出している作品と分類は動かさない**（`onRow` と同じ）。記録の鍵は渡した分類から作る。
   *
   * **行は番号ではなく置き場での番号（`identitiesOfRow`）で探す。** 同じ指摘が
   * 検知の結果として既に並んでいれば、置いた行は畳まれて検知の行が残る
   * （`foldSameFindings`）。
   *
   * **番号の合う行が2つ以上あるときは、指す所で選ぶ**（`rowPointedBy`）。番号は原文から作るので、
   * 同じ語が並ぶ行を当てて検知し直し、戻すと、別の語の行が同じ番号になる。
   */
  private async runOnFindingRow(
    scope: RowScope,
    finding: PointedFinding,
    wanted: "applied" | "pending",
    run: (row: ProposalViewItem) => Promise<void>
  ): Promise<FindingFixOutcome> {
    const row = this.rowPointedBy(scope, finding, wanted);
    if (row === "alreadyDone") return { ok: true };
    if (!row) {
      return {
        ok: false,
        reason: "この指摘が提案の一覧に見つかりませんでした。もう一度検知をやり直してください。",
      };
    }
    const held = { item: row };
    this.pressed.add(held);
    try {
      await run(row);
    } finally {
      this.pressed.delete(held);
    }
    if (row.status === wanted) {
      if (wanted === "applied") this.appliedFromMemo.set(memoKey(scope, finding), row);
      return row.statusDetail
        ? { ok: true, detail: row.statusDetail }
        : { ok: true };
    }
    // 理由が無いのは、作者が確認の窓で止めたとき（校閲ロック）。言い直さない
    return row.statusDetail
      ? { ok: false, reason: row.statusDetail }
      : { ok: false };
  }

  /** 校正・メモパネルの［直す］で当てた行。そちらの［戻す］は、番号でなくこの行を戻す */
  private readonly appliedFromMemo = new Map<string, ProposalViewItem>();

  /**
   * 置き場の指摘が指している行。決められなければ `undefined`（**隣の行へは倒さない**）
   */
  private rowPointedBy(
    scope: RowScope,
    finding: PointedFinding,
    wanted: "applied" | "pending"
  ): ProposalViewItem | "alreadyDone" | undefined {
    const rows = this.bucketAt(scope).items.filter((item) =>
      identitiesOfRow(scope.work.folderPath, scope.category, item).includes(finding.id)
    );
    // 当てるのはまだ当てていない行、戻すのは当てた行。**もう済んでいれば何もしない**
    const open = rows.filter((item) =>
      wanted === "applied" ? item.status !== "applied" : item.status === "applied"
    );
    if (wanted === "pending") {
      const applied = this.appliedFromMemo.get(memoKey(scope, finding));
      if (applied && open.includes(applied)) return applied;
    }
    const aim: AimedProposal = {
      id: finding.id,
      status: "pending",
      filePath: findingFilePath(scope.work.folderPath, finding.file),
      line: finding.line,
      original: finding.original,
      target: finding.target,
      targetOffset: finding.targetOffset,
      lineAtDetection: finding.lineAtDetection,
      suggestion: finding.suggestion,
    };
    const pointed = open.find(
      (item) =>
        path.isSamePath(item.filePath, aim.filePath ?? "") &&
        samePlace({ ...item, filePath: aim.filePath }, aim)
    );
    if (pointed) return pointed;
    /*
      指す所の同じ行が無い。番号の合う行が1つだけなら、その行（同じ行の別の直しを写して、原文だけが
      替わっていることがある）。2つ以上あれば、どれかは決められない
    */
    if (rows.length === 1) return open[0] ?? "alreadyDone";
    return open.length === 0 && rows.length > 0 ? "alreadyDone" : undefined;
  }

  /** 画面に出している分類か */
  private displays(scope: RowScope): boolean {
    return (
      this.work !== undefined &&
      this.category === scope.category &&
      this.keyOf(this.work) === this.keyOf(scope.work)
    );
  }

  /**
   * その作品・その分類の中身。**使うたびに引く**（`await` をまたいで持たない）——検知の結果が
   * 届くと、並びは新しい配列へ差し替わる。無ければ空（足しても置き場には入らない。足すなら
   * `ensureBucket`）
   */
  private bucketAt(scope: RowScope): CategoryBucket {
    this.stashCurrent();
    return (
      this.buckets.get(this.keyOf(scope.work))?.categories.get(scope.category) ?? emptyBucket()
    );
  }

  /** その分類の中身。無ければ作る（行を足すとき） */
  private ensureBucket(scope: RowScope): CategoryBucket {
    this.stashCurrent();
    const { categories } = this.workBucketsOf(scope.work);
    if (!categories.has(scope.category)) {
      categories.set(scope.category, emptyBucket());
      // 出している分類なら、手元の配列も同じものにする
      if (this.displays(scope)) this.activate(scope.category);
    }
    return this.bucketAt(scope);
  }

  /**
   * 「当てたもの」を差し替える（作者の裁定 2026-10-04。`primeAppliedFindings` が呼ぶ）。
   *
   * **未処理の一覧には触らない。** 見出しの件数・タブ・印はそのまま
   * （折り畳んだ欄の中身だけが変わる）。
   *
   * @param days 欄の見出しに出す日数（指摘の期限の設定と同じ。0 なら無期限）
   */
  setAppliedFindings(
    work: WorkEntry,
    rows: AppliedFindingRow[],
    days: number
  ): void {
    const entry = this.appliedEntryOf(work);
    if (entry) {
      entry.work = work;
      entry.rows = rows;
      entry.days = days;
    } else {
      this.applied.push({ work, rows, days });
    }
    this.postItems();
  }

  /** その作品の「当てたもの」（同じ作品かは作品フォルダーで見る。`keyOf` と同じ理由） */
  private appliedEntryOf(
    work: WorkEntry
  ): { work: WorkEntry; rows: AppliedFindingRow[]; days: number } | undefined {
    return this.applied.find((entry) =>
      path.isSameFolder(entry.work.folderPath, work.folderPath)
    );
  }

  /**
   * いま「当てたもの」の欄に出す作品。表示中の作品があればその作品、
   * 何も出していなければ「当てたもの」を持つ最初の作品
   * （未処理が1件も無くても、当てたものは戻せるようにする）。
   */
  private appliedShownEntry():
    | { work: WorkEntry; rows: AppliedFindingRow[]; days: number }
    | undefined {
    if (this.work) return this.appliedEntryOf(this.work);
    return this.applied.find((entry) => entry.rows.length > 0);
  }

  /**
   * 欄に並べる行。**この起動のうちに一覧で当てた行（「適用済み・［戻す］」で
   * 一覧に出ているもの）は外す**——同じものに［戻す］が2つ並ぶと、どちらを
   * 押せばよいか迷う。一覧の行のほうが当てた位置（`appliedAt`）を持っていて確かである。
   */
  private appliedRowsToShow(entry: {
    work: WorkEntry;
    rows: AppliedFindingRow[];
  }): AppliedFindingRow[] {
    const shownAsApplied = new Set<string>();
    const workBuckets = this.buckets.get(this.keyOf(entry.work));
    const isCurrent =
      this.work !== undefined && this.keyOf(this.work) === this.keyOf(entry.work);
    const lists: Array<[string, ProposalViewItem[]]> = [];
    for (const [category, bucket] of workBuckets?.categories ?? []) {
      lists.push([category, bucket.items]);
    }
    // 表示中の分は手元の配列も見る（控えへ書き戻す前の瞬間がある。`countByCategory` と同じ）
    if (isCurrent) lists.push([this.category, this.items]);
    for (const [category, items] of lists) {
      for (const item of items) {
        if (item.status !== "applied") continue;
        for (const id of identitiesOfRow(entry.work.folderPath, category, item)) {
          shownAsApplied.add(id);
        }
      }
    }
    return entry.rows.filter((row) => !shownAsApplied.has(row.finding.id));
  }

  /**
   * 「当てたもの」の［戻す］（作者の裁定 2026-10-04）。
   *
   * **既存の［戻す］（`undoIssue`）を通す。** その分類の一覧へ「適用済み」の行として
   * 置いてから呼ぶので、校閲ロックの確認・`locateAppliedSuggestion` での位置決め・
   * `writeTextFilePreservingFormat` での書き戻し・置き場への「戻した」の行・
   * 採った数の取り消し・編集履歴が、一覧の［戻す］と同じに残る。
   *
   * - 押した時点の本文で行を探し直す（読み込んでから押すまでに書き足されていることがある）
   * - **戻せたら**、行は一覧に「未処理」で残り（既存の［戻す］と同じく、もう一度当てられる）、
   *   この欄からは外す
   * - **戻せなかったら、何もしない**（実装ルール1）。一覧へ置いた行は引き上げ、理由を
   *   この欄の行に出す
   */
  private async undoAppliedFinding(
    entry: { work: WorkEntry; rows: AppliedFindingRow[] },
    findingId: string
  ): Promise<void> {
    const row = entry.rows.find((candidate) => candidate.finding.id === findingId);
    if (!row || row.busy) return;
    const work = entry.work;
    row.busy = true;
    row.note = undefined;
    this.postItems();
    try {
      let text: string;
      try {
        text = (await readTextFile(row.item.filePath)).text;
      } catch {
        row.note = "本文を読み込めませんでした。";
        return;
      }
      // 欄を読んだあとに同じ行のほかの直しを当てていれば、当てた所の控えが新しくなっている
      const latest = (await new FindingStore(work).load()).find((view) => view.id === findingId);
      // 同じ番号が、検知し直しで別の語の未処理に替わっていることがある。当てたままのものだけを重ねる
      if (latest?.status === "accepted" && latest.applied) {
        row.finding = latest;
        row.item = {
          ...row.item,
          ...carriedAimOf(latest),
          appliedAt: undefined,
          appliedLine: undefined,
          ...appliedPlaceOf(latest),
        };
      }
      const line = locateAppliedFinding(row.finding, text);
      if (line === undefined) {
        row.note = describeUndoFailure("missing");
        return;
      }
      const outcome = await this.undoStoredRow(work, row, line);
      if (outcome.ok) {
        entry.rows = entry.rows.filter((candidate) => candidate !== row);
        return;
      }
      // 理由が無いのは、作者が校閲ロックの確認で止めたとき。言い直さない
      row.note = outcome.reason;
    } finally {
      row.busy = false;
      this.postItems();
    }
  }

  /**
   * 「当てたもの」の1件を、その分類の一覧へ「適用済み」で置いて `undoIssue` を通す。
   *
   * **同じ指摘の行が一覧に既にあれば、その行を使う**（二重に並べない）。
   * 戻せなかったときは、置いた行を引き上げる（既にあった行は元の状態へ戻す）。
   * 置くために作った分類・作品の段も、空なら片づける——押して断られただけで
   * タブや作品の切り替え口が増えると、何かが届いたように見える。
   */
  private async undoStoredRow(
    work: WorkEntry,
    row: AppliedFindingRow,
    line: number
  ): Promise<FindingFixOutcome> {
    const category = row.panelCategory;
    const hadWork = this.buckets.has(this.keyOf(work));
    const hadCategory =
      this.buckets.get(this.keyOf(work))?.categories.has(category) ?? false;

    const scope: RowScope = { work, category };
    const bucket = this.ensureBucket(scope);
    // 番号が同じでも、指す所の違う行（当てたあとに検知し直した残り）は使わない
    const existing = bucket.items.find(
      (item) =>
        identitiesOfRow(work.folderPath, category, item).includes(row.finding.id) &&
        (item.status === "applied" || sameAim(item, { ...row.item, line: item.line }))
    );
    let target: ProposalViewItem;
    let takeBack: () => void;
    if (existing) {
      const before = {
        status: existing.status,
        line: existing.line,
        statusDetail: existing.statusDetail,
        appliedAt: existing.appliedAt,
        appliedLine: existing.appliedLine,
      };
      existing.status = "applied";
      existing.line = line;
      existing.statusDetail = undefined;
      target = existing;
      takeBack = () => Object.assign(existing, before);
    } else {
      target = { ...row.item, line, status: "applied" };
      while (bucket.items.some((item) => item.id === target.id)) target.id += "#";
      bucket.items.push(target);
      takeBack = () => {
        const { items } = this.bucketAt(scope);
        const at = items.indexOf(target);
        if (at >= 0) items.splice(at, 1);
      };
    }
    await this.undoIssue(scope, target);
    if (target.status === "pending") {
      // 作者が何も出していなければ、戻した行をそのまま出す
      if (!this.work) {
        this.work = work;
        this.activate(category);
      }
      return { ok: true };
    }
    const reason = target.statusDetail;
    takeBack();
    this.dropEmptyBuckets(work, category, hadWork, hadCategory);
    return reason ? { ok: false, reason } : { ok: false };
  }

  /** 置くために作った分類・作品の段が空なら片づける（`undoStoredRow` の後始末） */
  private dropEmptyBuckets(
    work: WorkEntry,
    category: string,
    hadWork: boolean,
    hadCategory: boolean
  ): void {
    const key = this.keyOf(work);
    const entry = this.buckets.get(key);
    if (!entry) return;
    const bucket = entry.categories.get(category);
    const empty = (b: CategoryBucket) =>
      b.items.length === 0 &&
      b.contradictions.length === 0 &&
      b.recordUpdates.length === 0;
    if (!hadCategory && bucket && empty(bucket)) entry.categories.delete(category);
    if (hadWork || entry.categories.size > 0) {
      // いま出している分類を消したなら、残っている分類へ移る
      if (this.work && this.keyOf(this.work) === key && !entry.categories.has(this.category)) {
        const next = [...entry.categories.keys()][0];
        if (next) this.activate(next);
      }
      return;
    }
    this.buckets.delete(key);
    if (this.work && this.keyOf(this.work) === key) {
      // 作者は何も出していなかった。開いたときの空の画面へ戻す
      this.work = undefined;
      this.items = [];
      this.contradictions = [];
      this.recordUpdates = [];
      this.applyRecordUpdate = undefined;
      this.dismissRecordUpdate = undefined;
      this.registerForeshadow = undefined;
    }
  }

  /** その分類を画面に出す（表示中の作品の中で） */
  private activate(category: string): void {
    const entry = this.work ? this.buckets.get(this.keyOf(this.work)) : undefined;
    const bucket = entry?.categories.get(category) ?? emptyBucket();
    this.category = category;
    // 作品を切り替えて戻ったとき、続きから見せるために覚えておく
    if (entry) entry.lastCategory = category;
    this.items = bucket.items;
    this.contradictions = bucket.contradictions;
    this.recordUpdates = bucket.recordUpdates;
    this.applyRecordUpdate = bucket.applyRecordUpdate;
    this.dismissRecordUpdate = bucket.dismissRecordUpdate;
    this.registerForeshadow = bucket.registerForeshadow;
    this.postItems();
  }

  /**
   * 別の作品へ移る（画面の切り替え口から）。
   *
   * **適用・見送りは表示中の作品にしか効かない。** 別の作品の指摘に手を
   * 付けるには、まずここで移ってもらう。
   */
  private switchWork(workId: string): void {
    if (this.work && workId === this.keyOf(this.work)) return;
    const entry = this.buckets.get(workId);
    if (!entry) return;
    this.stashCurrent();
    this.work = entry.work;
    this.activate(this.categoryToShow(entry));
  }

  /**
   * その作品で最初に出す分類。
   *
   * **直近に見ていたものへ戻す。** 無ければ、その作品が持っている先頭
   * （＝いちばん先に走らせた分類）。
   */
  private categoryToShow(entry: WorkBuckets): string {
    if (entry.lastCategory && entry.categories.has(entry.lastCategory)) {
      return entry.lastCategory;
    }
    return [...entry.categories.keys()][0] ?? this.category;
  }

  /**
   * 検知の進み具合を、このパネルに出す（作者の報告、2026-08-29）。
   *
   * 「下に動いているときのチャンク数がでないですね」。結果が出る場所で
   * 待っているのだから、進み具合もそこに出ていなければならない。
   * **右下の通知は今までどおり出す**（片方に寄せない）。
   *
   * 出す場所は画面側が決める。一覧が空なら中央、前の結果が出ているときは
   * 見出しの横に小さく——**読んでいる指摘の場所を奪わない**ため。
   *
   * @param work どの作品の検知か。**表示中と違っても出す**——作品名を
   *   添えるので、見えている件数と関係のない数だとすぐ分かる。以前は
   *   ここで捨てていたため、書庫で2作品目を走らせると進みが一切出なかった
   * @param unit 数えている単位。話ごとに送る検知（プロット逸脱）は「話」
   */
  showRunning(
    work: WorkEntry,
    label: string,
    done: number,
    total: number,
    unit = "チャンク",
    skipped = 0,
    remaining = ""
  ): void {
    this.post({
      type: "running",
      label,
      done,
      total,
      unit,
      skipped,
      remaining,
      // **題名を出すのは、別の作品の結果を映しているときだけ。**
      // まだ何も出していないときや、同じ作品の検知では、何の数字かは
      // 見れば分かる——毎回題名が付くと、かえって読みにくい
      workTitle:
        this.work && this.keyOf(this.work) !== this.keyOf(work) ? work.title : "",
    });
  }

  /**
   * 進み具合の表示を消す。
   *
   * **中止しても失敗しても必ず通す**（呼び出し側の `finally`）。
   * 結果が届けば画面側が消すが、中止・失敗のときは結果が来ない。
   * 「3/12」が出たまま残るのが、いちばん困る形である。
   */
  finishRunning(): void {
    this.post({
      type: "runningDone",
      label: "",
      done: 0,
      total: 0,
      unit: "",
      skipped: 0,
      remaining: "",
      workTitle: "",
    });
  }

  /** 画面へ送る（開いていなければ何もしない。右の列と下段の両方へ） */
  private post(message: OutgoingMessage): void {
    for (const webview of this.webviews()) void webview.postMessage(message);
  }

  /**
   * いま開いている画面。**右の列（`WebviewPanel`）と下段（`WebviewView`）の
   * 2つがありうる**——下段は設定で出したときだけ（既定では出さない）。
   * 中身はこのクラスが1つだけ持っているので、両方へ同じものを送る。
   */
  private webviews(): vscode.Webview[] {
    const list: vscode.Webview[] = [];
    if (this.editorPanel) list.push(this.editorPanel.webview);
    if (this.view) list.push(this.view.webview);
    return list;
  }

  /**
   * 提案パネルを**エディターの右の列**に開く（作者の指示、2026-09-23）。
   *
   * 「提案パネルは右側のメモを基準とし、下の提案等は混乱しそうなので
   * 最小化しましょう」。これまでは下段（出力・ターミナルと同じ領域）の
   * `WebviewView` だけで、VS Code の通知（右下）と重なる場所に
   * 「まとめて適用」が来ていた（通知を押そうとして、先に消えた通知の
   * 下のボタンを押しかけた。2回）。
   *
   * **置き方はシーンメモにそろえる**（`sceneMemoPanel.ts`：
   * `ViewColumn.Beside`、`retainContextWhenHidden`）。シーンメモが開いて
   * いれば、その列へ重ねる——右の列を基準にするという指示どおり、
   * 右に列を増やし続けない。
   *
   * **既に開いていれば、作者が置いた列から動かさない。**
   *
   * @param preserveFocus 結果が届いて自動で開くときは true（書いている
   *   手からフォーカスを奪わない）。作者が押して開くときは false
   */
  reveal(options: { preserveFocus?: boolean } = {}): void {
    const preserveFocus = options.preserveFocus ?? false;
    if (this.editorPanel) {
      this.editorPanel.reveal(this.editorPanel.viewColumn, preserveFocus);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      PROPOSALS_PANEL_TYPE,
      "提案",
      {
        viewColumn: columnOfWebviewPanel(SCENE_MEMO_VIEW_TYPE) ?? vscode.ViewColumn.Beside,
        preserveFocus,
      },
      // **隠れても中身を捨てない。** 捨てると、タブを戻すたびに一覧・
      // 開いた詳細・スクロール位置が最初からになる（下段と同じ扱い）
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.editorPanel = panel;
    panel.webview.html = buildProposalPanelHtml(createNonce(), panel.webview.cspSource);
    listenForFocusWithoutPointer(panel.webview, "提案パネル");
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message as IncomingMessage);
    });
    panel.onDidDispose(() => {
      if (this.editorPanel === panel) this.editorPanel = undefined;
    });
    // 開いたときに、既にある結果と承認待ちを出す（下段の `resolveWebviewView` と同じ）
    this.postItems();
    void this.loadPending?.(this);
  }

  /**
   * その作品の提案パネルを前に出す（校正・メモパネルの［提案パネル］から。
   * 作者の実機 2026-11-02）。
   *
   * `reveal()` だけでは、前に見ていた作品のまま開く——「たゆたう鉛 - 実験用」の
   * 校正・メモパネルから押して「たゆたう鉛_確認用」が出た。**作品を切り替えてから
   * 前に出す。** 切り替えは `switchWork`・`inCategory` と同じく、いま出している分を
   * 控えへ戻してから移るので、もう一方の作品の作業は消えない。
   *
   * まだ結果の無い作品でも切り替える（控えの置き場は作らない）。前の作品の
   * 指摘を、押した作品のものとして見せないため。
   */
  revealFor(work: WorkEntry, options: { preserveFocus?: boolean } = {}): void {
    if (!this.work || this.keyOf(this.work) !== this.keyOf(work)) {
      this.stashCurrent();
      const entry = this.buckets.get(this.keyOf(work));
      if (entry) {
        entry.work = work;
        this.work = entry.work;
        this.activate(this.categoryToShow(entry));
      } else {
        this.work = work;
        this.activate(this.category);
      }
    }
    this.reveal(options);
  }

  /** 右の列の提案パネルが前面でフォーカスを持っているか（適用後に戻すため） */
  private editorPanelFocused(): boolean {
    return this.editorPanel?.active === true;
  }

  /**
   * 適用のあと本文を読み直したら、フォーカスを提案パネルへ戻す。
   *
   * 読み直し（`reloadOpenDocumentAfterWrite`）は、本文の列を前へ出さないと効かない
   * （VS Code の読み直しは**前面の列**の本文に掛かる）。右の列の提案パネルから
   * 押したとき、そのままだと次の「適用」を押す前にパネルを押し直すことになる。
   * 原稿エディターで開いているときは、素のエディターを開かずに原稿エディターの
   * タブを前へ出して読み直す（0.97.7。`reloadAfterWrite.ts`）。
   */
  private async reloadAfterApply(filePath: string): Promise<void> {
    const focused = this.editorPanelFocused();
    await reloadOpenDocumentAfterWrite(filePath, this.work);
    if (focused && this.editorPanel) {
      this.editorPanel.reveal(this.editorPanel.viewColumn, false);
    }
  }

  /**
   * `checkTypos` / `checkProofread` / `checkNotation` の結果を出す。
   *
   * @returns 今回届いたぶんのうち、一覧に残った件数と、既に片付いていた件数。
   * **完了通知はこれを使って「指摘 N件」と言う**（設計書6.8）——検知が
   * 返した件数をそのまま言うと、パネルの見出しと食い違う
   */
  showResults(
    work: WorkEntry,
    /**
     * 推敲は `explanation`（なぜ読みにくいか）を持つ。誤字脱字は持たない。
     * 表記ゆれは `notation`（どの組から出たか。設計書6.73）を持つ
     */
    issues: Array<
      TypoCheckIssue & {
        explanation?: string;
        notation?: NotationAdviceGroup;
        ijiDokun?: { groupId: string; kanji: string };
      }
    >,
    category = "誤字脱字"
  ): IncomingCount {
    const items: ProposalViewItem[] = issues.map((issue, index) => ({
      id: `${issue.chunkHash}:${issue.line}:${index}`,
      filePath: issue.filePath,
      fileName: path.basename(issue.filePath),
      chunkHash: issue.chunkHash,
      line: issue.line,
      original: issue.original,
      target: issue.target,
      ...(issue.targetOffset === undefined ? {} : { targetOffset: issue.targetOffset }),
      ...(issue.lineAtDetection === undefined ? {} : { lineAtDetection: issue.lineAtDetection }),
      suggestion: issue.suggestion,
      reason: issue.reason,
      detail: proposalDetail(issue),
      confidence: issue.confidence,
      status: "pending",
      // 表記ゆれだけが持つ（設計書6.73）。あれば「AIに訊く」を出す
      notation: issue.notation,
      // 異字同訓だけが持つ（設計書6.9.4）。あれば［この字で通す］を出す
      ...(issue.ijiDokun ? { ijiDokun: issue.ijiDokun } : {}),
    }));
    return this.replaceContents(work, category, { items });
  }

  /**
   * バックアップとの本文の違いを、1か所ずつ提案として並べる（設計書6.99.7。
   * 作者の裁定、2026-09-23）。
   *
   * **採るかどうかは作者が箇所ごとに選ぶ。** どちらが新しいかは機械には
   * 分からないので、まとめて適用の口は出さない（`postItems`）。
   *
   * 番号は「ファイル・行・並び」から作る。同じバックアップをもう一度落として
   * 同じ違いが届いたら、まだ手を付けていない行はそのまま入れ替わる
   * （`mergeProposals`）。
   *
   * @param proposals ファイルは絶対パス（`backupDrop.ts` が作品フォルダーと繋ぐ）
   */
  showBackupDiffs(
    work: WorkEntry,
    proposals: ReadonlyArray<BackupHunkProposal & { readonly filePath: string }>
  ): IncomingCount {
    const items: ProposalViewItem[] = proposals.map((proposal, index) => {
      const target = proposal.local.join("\n");
      const suggestion = proposal.backup.join("\n");
      return {
        id: `b:${proposal.relPath}:${proposal.startLine}:${index}`,
        filePath: proposal.filePath,
        fileName: path.basename(proposal.filePath),
        // チャンクの指紋は持たない（AIの検知ではない）
        chunkHash: "",
        line: proposal.startLine,
        original: target,
        target,
        suggestion,
        reason: proposal.episodeLabel,
        detail: describeBlockKind(proposal.local.length, proposal.backup.length),
        // **確信度は無い**（機械の見立てではなく、2つの原稿の違いそのもの）。
        // 画面にも出さない。「低」にしないのは、まとめて適用の件数から
        // 外れた理由を「確信度が低い」と言わないため（まとめて適用は別に止める）
        confidence: "medium",
        status: "pending",
        lineBlock: {
          startLine: proposal.startLine,
          local: [...proposal.local],
          replacement: [...proposal.backup],
          expectedHash: proposal.fileHash,
        },
      };
    });
    return this.replaceContents(work, BACKUP_DIFF_RECORD_KIND, { items });
  }

  /**
   * 矛盾の結果を差し替えて表示する。
   *
   * **適用の口を持たせない。** 設定と本文のどちらが正しいかは
   * 作者にしか決められないので、見に行く先を出すだけにする。
   */
  showContradictions(
    work: WorkEntry,
    issues: ContradictionIssue[],
    /**
     * 「伏線として登録」を押されたときの保存（設計書6.35.4）。
     *
     * **渡されなければボタンを出さない。** 押しても何も起きない口を
     * 作らないため（「見送る」が黙って素通りしていた失敗と同じ形）。
     */
    registerForeshadow?: RegisterForeshadow,
    /**
     * 場所の位置関係の機械照合（設計書6.93.4）。**同じ「矛盾」の分類へ、
     * 同じ1回の差し替えで並べる**——分類の中身は呼ぶたびに差し替わるので、
     * 別に呼ぶと先に並べた AI の指摘が消える
     */
    locationIssues: readonly LocationContradictionIssue[] = [],
    /** 本文に置けない位置関係の食い違い（「場所の資料を開く」行。設計書6.93.9 の順6） */
    locationRecordIssues: readonly LocationRecordIssue[] = []
  ): IncomingCount {
    const locationItems: ContradictionViewItem[] = [
      ...locationIssues.map((issue, index) => locationContradictionView(issue, index)),
      ...locationRecordIssues.map((issue, index) => locationRecordView(issue, index)),
    ];
    const contradictions: ContradictionViewItem[] = issues.map((issue, index) => ({
      id: `c:${issue.chunkHash}:${issue.line}:${index}`,
      filePath: issue.filePath,
      fileName: path.basename(issue.filePath),
      chunkHash: issue.chunkHash,
      line: issue.line,
      excerpt: issue.excerpt,
      category: issue.category,
      settingSays: issue.settingSays,
      textSays: issue.textSays,
      note: issue.note,
      confidence: issue.confidence,
      status: "pending",
      // **矛盾が実は伏線だった、という道を残す**（設計書6.35.4）。
      // プロット逸脱には付けない（`showDeviations` を参照）
      canRegisterForeshadow: Boolean(registerForeshadow),
      leftLabel: "設定では",
      rightLabel: "本文では",
      openTarget: "settings",
    }));
    const counts = this.replaceContents(work, "矛盾", {
      // 機械の指摘は AI の指摘のあとへ。AI の指摘の番号（並び）を動かさない
      contradictions: [...contradictions, ...locationItems],
      registerForeshadow,
    });
    this.openForRecordRows(work, locationRecordIssues.length);
    return counts;
  }

  /**
   * 「場所の資料を開く」行が1件でもあれば、提案パネルも開く（作者の裁定 2026-10-10）。
   *
   * 「矛盾」は校正・メモパネルのほうが開くが、この行は本文の位置を持たないので
   * そちらに並ばない（`findingDraftOf`）。開かないと作者が見つけられない。
   * 書いている手から焦点は奪わない。校正・メモパネルを使わない設定のときは、
   * `replaceContents` が既に提案パネルを開いているので重ねない。
   * 別の作品を見ているときも開かない（その作品の結果は通知で知らせてある）
   */
  private openForRecordRows(work: WorkEntry, recordRows: number): void {
    if (recordRows === 0) return;
    if (!this.work || this.keyOf(this.work) !== this.keyOf(work)) return;
    if (!this.showsInFindingsView("矛盾")) return;
    void vscode.commands.executeCommand(OPEN_PROPOSALS_COMMAND, { preserveFocus: true });
  }

  /**
   * 場所の位置関係の照合だけを、単独で並べる（設計書6.93.9 の順6。AIを使わない）。
   *
   * **AI の指摘は消さない。** 同じ「矛盾」の分類に入れるが、`replaceContents` は
   * 手を付けていない行を残して足す作りなので、AI の指摘はそのまま残る。
   *
   * **前回の照合の行のうち、まだ手を付けていないものは先に外す。** 照合は作品
   * 全体の台帳を毎回読み直すので、今回出なかった食い違いは資料を直して消えた
   * ものである。残すと、直したのに行が残り続ける。作者が「無視」した行は
   * 作者の判断なので残す（同じ食い違いがまた届いても、無視のまま）。
   *
   * @param recordIssues 本文に置けない食い違い（「場所の資料を開く」行）
   */
  showLocationContradictions(
    work: WorkEntry,
    issues: readonly LocationContradictionIssue[],
    recordIssues: readonly LocationRecordIssue[],
    /**
     * `quiet` なら、届いたことを知らせず画面も開かない（略図の赤い線から
     * 呼ぶとき。続けて `focusContradiction` がこのパネルを開いて行を示す）
     */
    options: { quiet?: boolean } = {}
  ): IncomingCount {
    // 画面に出している分を置き場へ戻してから外す。**配列は同じものを
    // 共有しているので、詰め直しは同じ配列の中で行う**（入れ替えると、
    // 画面側が古い配列を握ったまま次の書き戻しで元へ戻してしまう）
    this.stashCurrent();
    const bucket = this.workBucketsOf(work).categories.get("矛盾");
    if (bucket) {
      const kept = bucket.contradictions.filter(
        (item) => !(isLocationCheckRow(item) && item.status === "pending")
      );
      bucket.contradictions.splice(0, bucket.contradictions.length, ...kept);
    }
    const counts = this.replaceContents(
      work,
      "矛盾",
      {
        contradictions: [
          ...issues.map((issue, index) => locationContradictionView(issue, index)),
          ...recordIssues.map((issue, index) => locationRecordView(issue, index)),
        ],
      },
      { quiet: options.quiet }
    );
    if (!options.quiet) this.openForRecordRows(work, recordIssues.length);
    return counts;
  }

  /**
   * 「矛盾」の1行を示す（場所の略図の赤い線から。設計書6.93.10）。
   *
   * このパネルを開いて「矛盾」へ切り替え、行を画面の真ん中へ寄せて一瞬
   * 囲み、本文の同じ所（本文の行を持たない行なら場所の資料）を開く——
   * 行の「本文を見る」を押したのと同じ道を通す。
   *
   * @returns 行が見つかったか
   */
  async focusContradiction(work: WorkEntry, id: string): Promise<boolean> {
    const entry = this.buckets.get(this.keyOf(work));
    if (!entry?.categories.get("矛盾")?.contradictions.some((item) => item.id === id)) {
      return false;
    }
    if (!this.work || this.keyOf(this.work) !== this.keyOf(work)) {
      this.stashCurrent();
      this.work = entry.work;
    } else {
      this.stashCurrent();
    }
    this.activate("矛盾");
    /*
      **本文を先に開き、そのあとで提案パネルを前に出す**（作者の裁定 2026-10-10）。
      逆の順だと、本文が提案パネルと同じ列に開いてパネルを後ろへ隠す。
      本文は開いてその行を示してあるので、タブを押せばすぐ見られる
    */
    await this.jumpTo({ work, category: "矛盾" }, id);
    // 面が今から開くなら、読み込み終わり（"ready"）でもう一度送る
    this.focusRowId = id;
    this.reveal({ preserveFocus: true });
    for (const webview of this.webviews()) {
      void webview.postMessage({ type: "focusRow", id });
    }
    return true;
  }

  /**
   * 矛盾検知（事実の照合。設計書6.88）の結果を差し替えて表示する。
   *
   * **P-12 の「矛盾」とは別のタブに出す。** 作者の裁定で両方を
   * しばらく並行させる（6.88.9）ので、同じタブへ混ぜると
   * どちらの道が何を見つけたのかを見比べられない。
   *
   * 矛盾と同じく**適用の口を持たせない。** どちらが正しいかは作者に
   * しか決められない。「伏線として登録」も付けない——この道の候補は
   * 機械が挙げた食い違いで、**後の展開への示唆ではない**。
   */
  showFactContradictions(
    work: WorkEntry,
    issues: ReadonlyArray<{
      filePath: string;
      line: number;
      chunkHash: string;
      excerpt: string;
      category: string;
      settingSays: string;
      textSays: string;
      note: string;
      confidence: "high" | "medium" | "low";
      fact?: FactContradictionMark;
    }>
  ): IncomingCount {
    this.reopenIntentionalRows(work, issues);
    const contradictions: ContradictionViewItem[] = issues.map(
      (issue, index) => ({
        id: `f:${issue.chunkHash}:${issue.line}:${index}`,
        filePath: issue.filePath,
        fileName: path.basename(issue.filePath),
        chunkHash: issue.chunkHash,
        line: issue.line,
        excerpt: issue.excerpt,
        category: issue.category,
        settingSays: issue.settingSays,
        textSays: issue.textSays,
        note: issue.note,
        confidence: issue.confidence,
        status: "pending",
        // **「前」「あと」で並べる。** 突き合わせているのは設定資料と本文では
        // なく、**本文から抜いた2つの事実**である（片方が資料のこともある）。
        // 「設定では」と書くと、作者は資料のほうを疑いに行ってしまう
        leftLabel: "前では",
        rightLabel: "あとでは",
        openTarget: "settings",
        // **再チェックは出さない。** あちらは本文だけを読み直して問うので、
        // 機械が組んだ物差し（事実の列）が渡らない——確かめたことにならない
        allowRecheck: false,
        ...(issue.fact ? { fact: issue.fact } : {}),
      })
    );
    return this.replaceContents(work, FACT_CONTRADICTION_CATEGORY, {
      contradictions,
    });
  }

  /**
   * 灰色の「意図的」の行が、また検知に挙がったら未処理へ戻す（設計書6.88.8）。
   *
   * 登録してあるものは検知の側で落ちるので、挙がったのは作者が「指摘対象外管理」から
   * 外したからである。行の番号が同じだと `mergeProposals` が前の印を残すので、ここで外す
   */
  private reopenIntentionalRows(
    work: WorkEntry,
    issues: ReadonlyArray<{ fact?: FactContradictionMark }>
  ): void {
    const arrived = new Set(issues.map((issue) => issue.fact?.key));
    for (const row of this.factRowsOf(work)) {
      if (!row.intentional || !row.fact || !arrived.has(row.fact.key)) continue;
      row.status = "pending";
      row.intentional = undefined;
    }
  }

  /** その作品の、事実の照合の行（いま出していない作品・分類でも） */
  private factRowsOf(work: WorkEntry): ContradictionViewItem[] {
    this.stashCurrent();
    return (
      this.buckets.get(this.keyOf(work))?.categories.get(FACT_CONTRADICTION_CATEGORY)
        ?.contradictions ?? []
    );
  }

  /**
   * ［これは意図的］——その食い違いを容認リスト（`設定/allowed_fact_contradictions.json`）へ
   * 入れ、この指摘も片付ける（設計書6.88.8）。提案パネルと校正・メモパネルの両方がここを通す。
   *
   * **一覧へ書けてから片付ける。** 逆にすると、書けなかったときに指摘だけが消え、次の
   * 実行でまた出る。
   *
   * **採った・退けたの数（6.49.7）には入れない**——食い違いは本物で、作者がそう書いた
   * だけなので、「指摘が外れた」ではない（伏線として登録と同じ）
   */
  async markIntentional(
    work: WorkEntry,
    finding: {
      fact: FactContradictionMark;
      filePath: string;
      line: number;
      excerpt: string;
      /** 置き場での番号が分かっていれば、それ（置き場から戻した行） */
      findingId?: string;
    }
  ): Promise<FindingFixOutcome> {
    const { fact } = finding;
    try {
      await new AllowedFactContradictionStore(work).record({
        ...fact,
        decidedAt: new Date().toISOString(),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      workLog(work.folderPath).failure("意図的な食い違いの登録", {
        食い違い: allowedFactContradictionTitle(fact),
        理由: reason,
      });
      return { ok: false, reason };
    }

    const rows = this.factRowsOf(work);
    for (const row of rows) {
      if (row.status !== "pending" || row.fact?.key !== fact.key) continue;
      row.status = "dismissed";
      row.intentional = true;
    }
    this.postItems();

    const detail = allowedFactContradictionSides(fact);
    await appendAiActionLog(work, {
      category: "contradiction",
      action: "dismissed",
      file: path.basename(finding.filePath),
      filePath: finding.filePath,
      line: finding.line,
      target: finding.excerpt,
      suggestion: detail,
    });
    await recordEdit(work, {
      actor: manualActor(),
      action: "事実の照合の食い違いを「意図的」にした",
      file: editHistoryFile(work.folderPath, finding.filePath),
      detail: `${allowedFactContradictionTitle(fact)}：${detail}`,
    });

    const draft = contradictionFindingDraft(FACT_CONTRADICTION_CATEGORY, {
      filePath: finding.filePath,
      line: finding.line,
      excerpt: finding.excerpt,
      message: "",
      fact,
    });
    if (draft) {
      const id = finding.findingId ?? findingIdOf(work.folderPath, draft);
      /*
        **同じ行に別の食い違いが残っていれば、置き場には「退けた」と書かない。**
        置き場の番号は引用だけから作るので2つは同じ番号になり、書くと残りの1件まで
        校正・メモパネルから隠れる。代わりに残りの1件を記録し直し、あちらに並ぶ中身を
        そちらへ替える
      */
      const twin = rows.find(
        (row) =>
          row.status === "pending" &&
          identitiesOfRow(work.folderPath, FACT_CONTRADICTION_CATEGORY, row).includes(id)
      );
      const twinDraft = twin && findingDraftOf(FACT_CONTRADICTION_CATEGORY, twin);
      if (twinDraft) await recordFindings(work, [twinDraft]);
      else if (!(await this.decidedByAuthor(work, id))) {
        await recordFindingDecision(work, draft, "dismissed", FINDING_INTENTIONAL_NOTE, id);
      }
    }
    await refreshSceneMemoFindings(work.id);
    return {
      ok: true,
      detail:
        `「${allowedFactContradictionTitle(fact)}」の食い違いを意図的として登録しました。` +
        `${describeAllowedReach(fact)}（設定/${ALLOWED_FACT_CONTRADICTIONS_FILE}）`,
    };
  }

  /**
   * その番号に、作者の［見送る］［直した］が付いているか（［これは意図的］の判断は除く）。
   *
   * 同じ行の別の食い違いは置き場の番号が同じなので、［これは意図的］やその取り消しの行を
   * 上から足すと、もう片方への判断を打ち消してしまう（番号で見るのは最後の1行だけ）
   */
  private async decidedByAuthor(work: WorkEntry, id: string): Promise<boolean> {
    const latest = await new FindingStore(work).latestDecision(id);
    return latest !== undefined && latest.status !== "pending" && !isIntentionalDecision(latest);
  }

  /** 提案パネルの［これは意図的］ */
  private async markIntentionalRow(scope: RowScope, row: ContradictionViewItem): Promise<void> {
    if (!row.fact || row.busy || row.status !== "pending") return;
    // 書き終わるまで、二度押しと［見送る］を止める
    row.busy = true;
    this.postItems();
    let outcome: FindingFixOutcome;
    try {
      outcome = await this.markIntentional(scope.work, {
        fact: row.fact,
        filePath: row.filePath,
        line: row.line,
        excerpt: row.excerpt,
        findingId: row.findingId,
      });
    } finally {
      row.busy = false;
      this.postItems();
    }
    if (outcome.ok) notifyDone(outcome.detail ?? "意図的な食い違いとして登録しました。");
    else void vscode.window.showErrorMessage(outcome.reason ?? "登録できませんでした。");
  }

  /**
   * 灰色の「意図的」の［元に戻す］。容認リストから外し、未処理へ戻す。
   * **外せなければ灰色のまま**——画面だけ戻すと、次の実行では出ないままになる
   */
  private async unmarkIntentional(work: WorkEntry, row: ContradictionViewItem): Promise<void> {
    if (!row.fact) return;
    row.busy = true;
    this.postItems();
    try {
      await new AllowedFactContradictionStore(work).remove(row.fact.key);
      row.status = "pending";
      row.intentional = undefined;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      workLog(work.folderPath).failure("意図的な食い違いの取り消し", { 理由: reason });
      void vscode.window.showErrorMessage(reason);
      return;
    } finally {
      row.busy = false;
      this.postItems();
    }
    const draft = findingDraftOf(FACT_CONTRADICTION_CATEGORY, row);
    const id = draft && (row.findingId ?? findingIdOf(work.folderPath, draft));
    if (draft && id && !(await this.decidedByAuthor(work, id))) {
      await recordFindingDecision(work, draft, "pending", "", id);
      // 同じ行の別の食い違いと番号が重なっていると、置き場の最後の行はそちらの中身のことが
      // ある。戻したこの1件を記録し直して、校正・メモパネルにもこちらを並べる
      await recordFindings(work, [draft]);
    }
    await refreshSceneMemoFindings(work.id);
  }

  /**
   * プロット逸脱・間延びの結果を差し替えて表示する。
   *
   * 矛盾と同じく**適用の口を持たせない。** プロットと本文のどちらが
   * 正しいかは作者にしか決められない（**プロットのほうが古いこともある**）。
   */
  showDeviations(work: WorkEntry, issues: DeviationIssue[]): void {
    const contradictions: ContradictionViewItem[] = issues.map((issue, index) => ({
      id: `d:${issue.chunkHash}:${issue.lineStart}:${index}`,
      filePath: issue.filePath,
      fileName: path.basename(issue.filePath),
      chunkHash: issue.chunkHash,
      line: issue.lineStart,
      excerpt: issue.excerpt,
      category: issue.type,
      settingSays: issue.plotReference,
      textSays: issue.reason,
      // 範囲は補足に出す。行番号だけでは、どこまでの話か分からない
      note:
        issue.lineEnd > issue.lineStart
          ? `${issue.lineStart}〜${issue.lineEnd}行目`
          : "",
      confidence: issue.confidence,
      status: "pending",
      leftLabel: "プロットでは",
      rightLabel: "この話では",
      openTarget: "plot",
    }));
    this.replaceContents(work, "プロット逸脱", { contradictions });
  }

  /**
   * 単話プロットの検査（P-27）の結果を出す（設計書6.36.3）。
   *
   * **適用の口も、修正案も無い。** 単話プロットは作者が書くもので、
   * AIに直させない（6.36.2）。飛ぶ先は本文ではなく**単話プロットの
   * その行**なので、押すボタンの名前もそちらに揃える。
   */
  showEpisodePlotFindings(
    work: WorkEntry,
    plotPath: string,
    findings: ReadonlyArray<{
      item: string;
      line: number;
      kind: string;
      reason: string;
    }>
  ): void {
    const contradictions: ContradictionViewItem[] = findings.map(
      (finding, index) => ({
        id: `ep:${finding.line}:${index}`,
        filePath: plotPath,
        fileName: path.basename(plotPath),
        // 本文のチャンクではないので、指紋は持たない
        chunkHash: "",
        line: finding.line,
        excerpt: finding.item,
        category: finding.kind,
        settingSays: finding.kind,
        textSays: finding.reason,
        note: "",
        // **AIの見立てに強弱を付けさせていない。** 付けさせると、
        // その値ごと信じることになる（種別だけで足りる指摘である）
        confidence: "medium",
        status: "pending",
        leftLabel: "見立て",
        rightLabel: "理由",
        jumpLabel: "単話プロットを開く",
        openTarget: "none",
        allowRecheck: false,
      })
    );
    this.replaceContents(work, EPISODE_PLOT_CATEGORY, { contradictions });
  }

  /**
   * 単話プロットと本文の照合（P-28）の結果を出す（設計書6.36.3）。
   *
   * **プロット逸脱の隣の形。** どちらが正しいかは作者にしか決められない
   * （**箇条書きのほうが古いこともある**）ので、適用の口を持たせず、
   * 「本文を見る」と「単話プロットを開く」の2つだけを出す。
   */
  showEpisodePlotContrast(
    work: WorkEntry,
    plotPath: string,
    episodePath: string,
    findings: ReadonlyArray<{
      kind: string;
      plotItem: string | null;
      plotLine: number | null;
      excerpt: string | null;
      line: number | null;
      /** 順序の食い違いの相手（1.1）。ほかの種別では null */
      swappedItem?: string | null;
      swappedExcerpt?: string | null;
      swappedLine?: number | null;
      reason: string;
    }>
  ): void {
    const contradictions: ContradictionViewItem[] = findings.map(
      (finding, index) => ({
        id: `ec:${finding.line ?? finding.plotLine ?? 0}:${index}`,
        filePath: episodePath,
        fileName: path.basename(episodePath),
        chunkHash: "",
        // 本文を指していない指摘（出来事の欠落）は、話の頭へ飛ばす
        line: finding.line ?? 1,
        // **引用が無いときは、箇条書きのほうを見出しに出す。**
        // 空欄を出すと、何の指摘なのか分からない
        excerpt: finding.excerpt ?? finding.plotItem ?? "",
        category: finding.kind,
        // **順序の食い違いは、入れ替わった2行を並べて見せる。** 1行だけでは
        // 「何と比べて前なのか」が作者に分からない（コードが照らしたのも2行の組）
        settingSays: finding.swappedItem
          ? `${finding.plotItem ?? ""}（入れ替わった相手：${finding.swappedItem}）`
          : (finding.plotItem ?? "（該当する項目はありません）"),
        textSays: finding.reason,
        note: episodePlotContrastNote(finding),
        confidence: "medium",
        status: "pending",
        leftLabel: "箇条書きでは",
        rightLabel: "この話では",
        openTarget: "file",
        openPath: plotPath,
        openLabel: "単話プロットを開く",
        allowRecheck: false,
      })
    );
    this.replaceContents(work, EPISODE_PLOT_CONTRAST_CATEGORY, {
      contradictions,
    });
  }

  /**
   * 編集部からの提案を表示する（設計書5.6）。
   *
   * **誤字脱字の指摘と形が同じ**なので、適用・無視の道をそのまま使える。
   * 本文を書き換える処理を新しく作らない。
   */
  showProposals(work: WorkEntry, items: ProposalViewItem[]): void {
    /*
      **作者が押した命令なので、ほかの作品を見ていてもこの作品へ移る**
      （作者の判断 2026-11-01「編集部の提案を見る」）。移らないと「表示する」の
      知らせがもう1枚出るだけで、押したのに並ばないように見える
    */
    this.replaceContents(
      work,
      EDITOR_PROPOSALS_CATEGORY,
      { items: resolveProposalFiles(work, items) },
      { takeOver: true }
    );
  }

  /**
   * 台帳（`proposals.jsonl`）に残っている未決の編集部の提案を、静かに戻す
   * （作者の実機 2026-11-01。設計書5.6.11）。
   *
   * **選び欄はパネルが手元に持つ段だけを並べる。** 開いたときに台帳から戻さないと、
   * 同期で届いた提案の作品が、窓を読み込み直したあと選び欄から消えていた。
   * 戻し方は残した指摘と同じ（`showRestoredFindings`）：前面化も知らせも出さず、
   * 置き場へ残し直さない。
   */
  showRestoredProposals(work: WorkEntry, items: ProposalViewItem[]): void {
    this.replaceContents(
      work,
      EDITOR_PROPOSALS_CATEGORY,
      { items: resolveProposalFiles(work, items) },
      { quiet: true, restored: true }
    );
  }

  /**
   * 置き場に残っていた指摘を戻す（設計書6.96.4）。
   *
   * **残し直さない。** `time` を今日に書き換えると期限が数え直され、
   * 三日で消えるはずの指摘が開くたびに延命してしまう。
   *
   * **静かに出す。** 作者が押した操作ではないので、前面化も
   * 「届きました」の知らせも出さない（`primePendingRecordUpdates` と
   * 同じ作法）。
   *
   * 組み立てそのものは `features/primeFindings.ts` が持つ——パネルは
   * 置き場のことを知らないままにしておく（承認待ちの読み込みと同じ形）。
   */
  showRestoredFindings(
    work: WorkEntry,
    category: string,
    contents: {
      items?: ProposalViewItem[];
      contradictions?: ContradictionViewItem[];
    }
  ): void {
    this.replaceContents(work, category, contents, {
      quiet: true,
      restored: true,
    });
  }

  /**
   * 設定資料の更新を表示する（設計書5.6）。
   *
   * **提案の窓口を1つにする。** 本文の直しは提案パネル、設定資料の更新は
   * 別のダイアログ、では作者が片方を見落とす。
   */
  showRecordUpdates(
    work: WorkEntry,
    items: RecordUpdateViewItem[],
    apply: (
      id: string,
      /** 作者が ✕ を付けた葉の鍵（設計書6.32） */
      dropKeys?: string[]
    ) => Promise<RecordApplyOutcome>,
    /** 見送る（承認待ちから片付ける）。渡さないと「見送る」は押せても効かない */
    dismiss: (id: string) => Promise<{ ok: boolean; reason?: string }>,
    /**
     * どの分類として出すか。
     *
     * **本文の置き換えではない提案は、みなこの形に載る**（設計書6.35.2）。
     * 伏線の候補・回収の候補も「1件ずつ承認して保存する」点は設定資料の
     * 更新と同じなので、描画と適用の道をそのまま使い、見出しだけを変える。
     */
    category: string | undefined = "設定資料の更新",
    /**
     * `quiet` なら**画面を前へ出さず、知らせも出さない**（0.45.0）。
     * 開いたときに溜まっている分を読み込む経路のためにある——作者が自分で
     * 開いた場面で前面化や「届きました」を出すと、押していない操作の
     * 結果に見える
     */
    options: { quiet?: boolean } = {}
  ): void {
    this.replaceContents(
      work,
      category ?? "設定資料の更新",
      {
        recordUpdates: items,
        applyRecordUpdate: apply,
        dismissRecordUpdate: dismiss,
      },
      options
    );
  }

  /**
   * 未処理が残っていることを、パネルのタブに出す（設計書6.8.13）。
   *
   * **開いていないと残りに気づけない**（作者の指摘、2026-08-21）。
   * 提案パネルは下段にあり、他のタブ（ターミナル・出力）へ切り替えると
   * 見えなくなる。**問題タブと同じように、数を出す。**
   *
   * ## 数えるのは「まだ手を付けていないもの」だけ
   *
   * 適用したものと見送ったものは、作者の判断が済んでいる。
   * **失敗したものは残りに数える。** 手を付けたが片付いていない。
   *
   * ## 0件のときは印を消す
   *
   * 残っていないのに数字が出ていると、見に行っても何も無い。
   */
  /**
   * 分類ごとの件数を数える。
   *
   * **いま出している分は、控えではなく手元の配列から数える。** 切り替えの
   * たびに書き戻してはいるが、1件を適用した直後のように書き戻す前の
   * 瞬間があるため、そこだけは手元を見る。
   */
  private countByCategory(): Map<string, { remaining: number; total: number }> {
    const counts = new Map<string, { remaining: number; total: number }>();
    // **数えるのは表示中の作品の分だけ。** 別の作品の残りは切り替え口に出す
    const categories = this.currentCategories();
    const seen = new Set([...categories.keys(), this.category]);
    for (const name of seen) {
      const bucket =
        name === this.category
          ? {
              items: this.items,
              contradictions: this.contradictions,
              recordUpdates: this.recordUpdates,
            }
          : (categories.get(name) ?? emptyBucket());
      const all = [
        ...bucket.items,
        ...bucket.contradictions,
        ...bucket.recordUpdates,
      ];
      counts.set(name, {
        remaining: all.filter(isRemaining).length,
        total: all.length,
      });
    }
    return counts;
  }

  /**
   * その作品・その分類で、まだ手を付けていない件数（設計書6.37.3）。
   *
   * **名前の付け替えが「資料も直す」の前に使う。** 本文の置き換えを
   * 残したまま資料だけ直すと、本文と資料が食い違ったまま残る。
   * 数を出してから決めてもらう。
   */
  remainingIn(work: WorkEntry, category: string): number {
    const workId = this.keyOf(work);
    // 表示中の分は手元の配列から数える（`countByCategory` と同じ理由。
    // 1件を適用した直後は、まだ控えへ書き戻していない瞬間がある）
    if (this.work && this.keyOf(this.work) === workId && this.category === category) {
      return [
        ...this.items,
        ...this.contradictions,
        ...this.recordUpdates,
      ].filter(isRemaining).length;
    }
    const bucket = this.buckets.get(workId)?.categories.get(category);
    if (!bucket) return 0;
    return [
      ...bucket.items,
      ...bucket.contradictions,
      ...bucket.recordUpdates,
    ].filter(isRemaining).length;
  }

  private updateBadge(
    summaries: readonly CategorySummary[],
    remaining: number
  ): void {
    // 右の列の面にはタブの数字（バッジ）が無いので、題名に残りを出す
    if (this.editorPanel) {
      this.editorPanel.title = remaining > 0 ? `提案（${remaining}）` : "提案";
    }
    if (!this.view) return;
    if (remaining > 0) {
      this.view.badge = {
        value: remaining,
        tooltip: describeBadgeTooltip(summaries),
      };
      return;
    }

    /*
      **消すときは、いったん0を置いてから外す**（作者の報告
      「永久に消えない1」、2026-09-06）。

      VS Code は、その面（`WebviewView`）へ**最後に書いた値と同じ**なら、
      代入をタブまで伝えない。そして面は、パネルを切り替えて開き直すたびに
      作り直され、**「前に何を書いたか」の記憶は空から始まる**——なのに
      タブの数字は前のまま残っている。

      この状態で「残り0件」を書くと、`undefined` は「前と同じ」と見なされて
      握りつぶされ、タブの ❶ が二度と消えない。「一覧を空にする」を押しても
      書く値はやはり `undefined` なので、作者からは永久に消えないものに見える。

      0を挟めば、どちらの経路でも必ず「変わった」と伝わる。0と undefined は
      同じ代入の中で続けて書くので、途中の0が画面に出ることはない。
    */
    this.view.badge = { value: 0, tooltip: describeBadgeTooltip(summaries) };
    this.view.badge = undefined;
  }

  /**
   * 切り替え口に並べる作品。
   *
   * **表示中の作品だけは手元の配列から数える**（`countByCategory` と同じ理由。
   * 1件を適用した直後は、まだ控えへ書き戻していない瞬間がある）。
   */
  private summarizeWorks(currentRemaining: number): WorkSummary[] {
    return [...this.buckets].map(([id, entry]) => ({
      id,
      title: entry.work.title,
      remaining:
        this.work !== undefined && id === this.keyOf(this.work)
          ? currentRemaining
          : countRemaining(entry.categories),
      active: this.work !== undefined && id === this.keyOf(this.work),
    }));
  }

  private postItems(): void {
    const summaries = summarizeCategories(
      this.countByCategory(),
      this.category
    );
    const remaining = summaries.reduce(
      (total, summary) => total + summary.remaining,
      0
    );
    this.updateBadge(summaries, remaining);
    if (this.webviews().length === 0) return;
    const works = this.summarizeWorks(remaining);
    const contradictionMode = this.contradictions.length > 0;
    const updateMode = this.recordUpdates.length > 0;
    const message: IssuesMessage = {
      type: "issues",
      workTitle: this.work?.title ?? "",
      workId: this.work ? this.keyOf(this.work) : "",
      category: this.category,
      items: updateMode
        ? this.recordUpdates
        : contradictionMode
          ? greyLast(this.contradictions.map((row) => this.stamped(row, contradictionForView(row))))
          : greyLast(this.items.map((item) => this.stamped(item, forView(item, this.category)))),
      // 設定資料の更新は、まとめて反映できる（1件ずつだと19話ぶんで手が止まる）
      // **バックアップとの違いには出さない**（設計書6.99.7）。1か所ずつ選ぶもの
      // **異字同訓にも出さない**（設計書6.9.4）。報告は「一つの参考」で、作者の
      // 書き分けを否定しない。1か所ずつ作者が見て決める提案なので、一斉には替えない
      canApplyAll:
        !contradictionMode &&
        !this.items.some((item) => item.lineBlock) &&
        this.category !== "異字同訓",
      canApproveExternal: updateMode && hasExternalPending(this.recordUpdates),
      // **1つしか無いときはタブを出さない。** 選ぶものが無いのに
      // 場所だけ取ると、下段の狭い画面がさらに狭くなる
      categories: summaries.length > 1 ? summaries : [],
      // 作品の切り替え口も同じ（1作品なら、これまでと同じ見た目のまま）
      works: works.length > 1 ? works : [],
      ...this.appliedForView(),
    };
    for (const webview of this.webviews()) void webview.postMessage(message);
  }

  /** 「当てたもの」の欄に送る中身（作者の裁定 2026-10-04） */
  private appliedForView(): { applied: AppliedViewRow[]; appliedTitle: string } {
    const entry = this.appliedShownEntry();
    if (!entry) return { applied: [], appliedTitle: "" };
    return {
      applied: this.appliedRowsToShow(entry).map((row) => ({
        findingId: row.finding.id,
        fileName: row.item.fileName,
        line: row.item.line,
        target: row.item.target,
        suggestion: row.item.suggestion,
        appliedBy: row.appliedBy,
        note: row.note,
        busy: row.busy,
      })),
      appliedTitle:
        entry.days > 0 ? `当てたもの（直近${entry.days}日）` : "当てたもの（期限なし）",
    };
  }

  /**
   * 矛盾を無視する。
   *
   * **記録も誤字脱字とは分ける。** あちらは「この置き換えは要らない」で、
   * こちらは「この食い違いは矛盾ではない（意図した変化である）」という
   * 別の意味の判断である。
   */
  private async dismissContradiction(
    scope: RowScope,
    item: ContradictionViewItem
  ): Promise<void> {
    if (item.status !== "pending") return;
    const { work } = scope;
    item.status = "dismissed";
    this.postItems();

    await appendAiActionLog(work, {
      category: "contradiction",
      action: "dismissed",
      file: item.fileName,
      filePath: item.filePath,
      line: item.line,
      target: item.excerpt,
      // 「設定／本文」と決め打ちしない。プロット逸脱を無視したとき
      // 「設定」と記録されてしまう（見出しは leftLabel/rightLabel が正しい）
      suggestion: describeContradiction(item),
    });
    await this.rememberDecision(scope, item, "dismissed");
  }

  /**
   * ［直した］——作者が自分で直したと印を付ける（作者の選んだ形 2026-12-06。設計書6.96.5）。
   *
   * 矛盾・逸脱は、設定資料の側や引いた文の外を直すと、引いた文が本文に残って
   * 照らし直しでは灰色にならない。直したかどうかは作者にしか分からないので、作者が
   * 押して灰色にする。**作者の判断なので置き場へ判断の行を足す**（`accepted`＋
   * `FINDING_FIXED_BY_AUTHOR_NOTE`）。照らし直しと検知のやり直しはこの印を戻さない
   */
  private async markFixed(scope: RowScope, row: ContradictionViewItem): Promise<void> {
    if (row.busy) return;
    if (row.status !== "pending") return;
    row.status = "resolved";
    row.fixedByAuthor = true;
    row.fixedInText = undefined;
    row.fixUndone = undefined;
    this.postItems();
    /*
      **採った率（6.49.7）には数えない**（2026-12-06）。［直した］は「作者が自分で直した」で、
      「提案を本文へ当てた（採用）」ではない。数えると、作者の当たり率が実際とずれる
    */
    await this.rememberDecision(scope, row, "accepted", FINDING_FIXED_BY_AUTHOR_NOTE, false);
  }

  /**
   * 灰色の行の［元に戻す］（作者の選んだ形 2026-12-06。設計書6.96.5）。
   *
   * - 作者の［直した］：置き場へ「戻した」（`pending`）の行を足す（適用の［戻す］と同じ打ち消し方）
   * - 照らし直しの灰色：引いた文はまだ本文に無いので、`fixUndone` を立てて次の保存で
   *   また灰色へ戻らないようにする。置き場には書かない（灰色にしたときも書いていない）
   */
  private async unmarkFixed(
    scope: RowScope,
    row: ProposalViewItem | ContradictionViewItem
  ): Promise<void> {
    if (row.busy || fixedMarkOf(row) === undefined) return;
    const contradiction = "excerpt" in row ? row : undefined;
    if (contradiction?.intentional) {
      await this.unmarkIntentional(scope.work, contradiction);
      return;
    }
    const byAuthor = contradiction?.fixedByAuthor === true;
    row.status = "pending";
    row.fixedInText = undefined;
    if (contradiction) contradiction.fixedByAuthor = undefined;
    if (!byAuthor) row.fixUndone = true;
    this.postItems();
    // ［直した］を数えていないので、打ち消しの「取り消し」も数えない
    if (byAuthor) await this.rememberDecision(scope, row, "pending", "", false);
  }

  /**
   * その食い違いは矛盾ではなく伏線だった、として台帳へ移す（設計書6.35.4）。
   *
   * **作者が押した時点で承認済みなので、その場で保存してよい。**
   * 検知結果の自動保存は禁じているが、ここは作者の操作そのものである。
   *
   * 保存できてから片付ける。**順序を逆にしない**——先に片付けると、
   * 保存に失敗したときに矛盾も伏線も残らない。
   */
  private async registerForeshadowFor(scope: RowScope, item: ContradictionViewItem): Promise<void> {
    if (item.status !== "pending") return;

    const { registerForeshadow } = this.bucketAt(scope);
    if (!registerForeshadow) {
      // 押したのに無反応だと「壊れている」としか見えない
      void vscode.window.showWarningMessage(
        "伏線の登録を実行できませんでした。矛盾検知をやり直してください。"
      );
      return;
    }

    const { work } = scope;
    const outcome = await registerForeshadow({
      label: foreshadowLabelOf(item),
      note: describeContradiction(item),
      // ファイル名から話数を読む。読めなければ null のまま（推測で埋めない）
      chapter: parseEpisodeFileName(item.fileName).chapterStart,
      quote: item.excerpt,
    });

    if (!outcome.ok) {
      void vscode.window.showWarningMessage(
        `伏線として登録できませんでした。${outcome.reason ?? ""}`.trim()
      );
      return;
    }

    // 片付いたことは「無視」と同じ状態で表す。**理由だけを分ける**
    item.status = "dismissed";
    item.dismissReason = "伏線として登録しました";
    this.postItems();

    await appendAiActionLog(work, {
      category: "contradiction",
      // **「無視した」とは別に記録する。** あとで一覧を見た作者が、
      // 消えた指摘の行方をたどれるようにする
      action: "foreshadowed",
      file: item.fileName,
      filePath: item.filePath,
      line: item.line,
      target: item.excerpt,
      suggestion: describeContradiction(item),
    });
    // **片付いたことは残す。** 残さないと、次に開いたときに置き場から
    // 同じ食い違いが戻ってきて、伏線へ移したはずのものをまた見ることになる
    await this.rememberDecision(
      scope,
      item,
      "dismissed",
      "伏線として登録した",
      // 採ったとも退けたとも数えない（6.49.7）
      false
    );

    notifyDone("伏線として登録しました（伏線の一覧で確認できます）。");
  }

  /**
   * どちらの表記に揃えるかをAIに訊く（P-33、設計書6.73）。
   *
   * **答えは指摘の下に出すだけで、本文には何もしない。** 揃えるかどうかも、
   * どう直すかも作者が決める（同じ行の「適用」「今後直さない」がそのまま使える）。
   *
   * **訊けなかったことを、黙って終わらせない。** 押したのに無反応だと
   * 「壊れている」としか見えないので、理由をその指摘の下へ書く。
   * ただし作者が自分で断ったとき（有料の確認・未設定・繋がらない）は
   * 何も書かない——ダイアログで既に伝わっており、断ったのに失敗したように見える。
   *
   * **答えは、待ち終えてから引き直したほうへ書く**（0.32.6のレビュー）。
   * 数十秒待つあいだに同じ分類の検知がもう一度走ると、`replaceContents` が
   * まだ手を付けていない指摘を新しい中身へ置き換え、`this.items` ごと
   * 差し替わる。掴んだままの参照へ書くと、答えは捨てられた側に付いて
   * 画面には何も出ない。**idは決定的**なので引き直せる。
   */
  private async askNotationFor(scope: RowScope, item: ProposalViewItem): Promise<void> {
    const { id } = item;
    // 材料が無ければ口も出していない（押しても何も起きない道を作らない）
    if (!item.notation) return;
    // 二重に押されても、1回だけ走らせる
    if (item.askingAdvice) return;
    const { work } = scope;
    const group = item.notation;

    item.askingAdvice = true;
    this.postItems();
    try {
      const outcome = await askNotationAdvice({
        work,
        registry: this.ai,
        group,
      });
      if (outcome.kind === "cancelled") return;

      // ここから先は、いま画面に出ているほうへ書く（上の注釈）
      const current = this.bucketAt(scope).items.find((entry) => entry.id === id);
      // 差し替えのあとに消えていることもある（作者が見送った等）。
      // 行き先が無いなら、書かずに終える——無い相手を作り直さない
      if (!current) return;

      if (outcome.kind === "failed") {
        current.adviceNote = outcome.reason;
        return;
      }

      current.adviceNote = describeNotationAdvice(outcome.advice);
      // **何を訊いて何が返ったかを残す**（「伏線として登録」と同じ流儀）。
      // 本文は書き換えていないので、適用とは別の印で記録する
      await appendAiActionLog(work, {
        category: "typo",
        action: "asked",
        file: current.fileName,
        filePath: current.filePath,
        line: current.line,
        target: group.label,
        suggestion: current.adviceNote,
      });
    } finally {
      // **必ず戻す。** 途中で失敗しても、押せないままの行を残さない。
      // 掴んだままの参照と、引き直したほうの**両方**を下ろす——差し替えで
      // 新しく来た指摘は `askingAdvice` を持たないが、差し替えが
      // 起きなかったときは同じ物なので、二度書いても害はない
      item.askingAdvice = false;
      const current = this.bucketAt(scope).items.find((entry) => entry.id === id);
      if (current) current.askingAdvice = false;
      this.postItems();
    }
  }

  /**
   * 照らした相手側を開く。**本文だけを直す道を示さないため。**
   *
   * 矛盾なら設定資料、プロット逸脱ならプロット、単話プロットの照合なら
   * その話の単話プロット（設計書6.36.3）。
   */
  private async openSettingsFor(scope: RowScope, item: ContradictionViewItem): Promise<void> {
    if (item.openTarget === "none") return;
    if (item.openTarget === "file") {
      // **ファイルを直に開く。** 単話プロットには「開くコマンド」が無く、
      // どの話かはこの指摘だけが知っている
      if (item.openPath) await openInDefaultEditor(item.openPath);
      return;
    }

    const ref = { type: "work", work: scope.work };
    await vscode.commands.executeCommand(
      item.openTarget === "plot"
        ? "novelai.createPlot"
        : "novelai.openSettingsPanel",
      ref
    );
  }

  /**
   * 分類の提案を最後の1件まで決め終えたときに呼ぶ口（作者の判断 2026-11-01）。
   *
   * 人物名の付け替えは、本文の置き換えを決め終えたその場で資料への反映を訊く
   * （`extension.ts`）。**パネルは付け替えの待ちを知らない**ので、どの分類が
   * 終わったかだけを渡し、訊くかどうかは受け手が決める。
   */
  setOnCategorySettled(
    listener: ((work: WorkEntry, category: string) => void) | undefined
  ): void {
    this.onCategorySettled = listener;
  }

  private onCategorySettled: ((work: WorkEntry, category: string) => void) | undefined;

  /** 残りのあるうちに決める操作が押され、まだ「決め終えた」と合図していない作品×分類 */
  private readonly unsettled = new Set<string>();

  /**
   * 面からの知らせを受ける。**決める操作（適用・見送り・まとめて適用）だけ**、
   * その前後で分類の残りを数え、残りが0になったら合図する。
   *
   * 決める操作に絞るのは、開き直し・分類の選び直しで鳴らさないため（同じ問いを
   * 何度も出さない）。適用に失敗した提案は残りに数える（`isRemaining`）ので、
   * 当たらなかった置き換えを残したまま「決め終えた」とは言わない。
   */
  private async receive(message: IncomingMessage): Promise<void> {
    const decides =
      message.type === "apply" ||
      message.type === "dismiss" ||
      message.type === "applyAll" ||
      message.type === "markFixed" ||
      message.type === "markIntentional";
    const { work, category } = this.scopeOf(message) ?? {};
    const key = work ? JSON.stringify([this.keyOf(work), category]) : "";
    const before = decides && work ? this.remainingIn(work, category ?? "") : 0;
    if (before > 0) this.unsettled.add(key);
    await this.handleMessage(message);
    if (!decides || !work || category === undefined || before === 0) return;
    if (this.remainingIn(work, category) !== 0) return;
    // 最後の1件の2度押しは、どちらも「残りのあるうちに押した」ことになる。鳴らすのは先に済んだ1回だけ
    if (!this.unsettled.delete(key)) return;
    try {
      this.onCategorySettled?.(work, category);
    } catch (error) {
      // 受け手の失敗で、済んだ適用を失敗に見せない。記録だけ残す
      workLog(work.folderPath).failure("提案パネル：決め終えたときの合図", {
        分類: category,
        理由: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleMessage(message: IncomingMessage): Promise<void> {
    const scope = this.scopeOf(message);
    switch (message.type) {
      case "jump":
        if (scope) await this.jumpTo(scope, message.id);
        return;
      case "undoApplied": {
        // どの作品の欄かは押したときに決める（待つあいだに作者が別の作品へ移ることがある）
        const entry = this.appliedShownEntry();
        if (entry) await this.inTurn(() => this.undoAppliedFinding(entry, message.findingId));
        return;
      }
      case "applyAll":
        if (!scope) return;
        if (this.bucketAt(scope).recordUpdates.length > 0) {
          await this.once(JSON.stringify([scope.work.id, scope.category, "applyAll"]), () =>
            this.applyVisible(scope, message.drops)
          );
        } else {
          await this.inTurn(() => this.applyVisible(scope, message.drops));
        }
        return;
      case "approveExternal":
        if (scope) await this.approveExternalRecordUpdates(scope, message.drops);
        return;
      case "apply":
      case "undo":
      case "keepWord":
      case "keepIjiDokunKanji":
      case "dismiss":
      case "openSettings":
      case "registerForeshadow":
      case "askNotation":
      case "recheck":
      case "markFixed":
      case "unmarkFixed":
      case "markIntentional":
        if (scope) await this.onRow(scope, message);
        return;
      case "selectCategory":
        this.switchTo(message.category);
        return;
      case "switchWork":
        this.switchWork(message.workId);
        return;
      case "clearCategory":
        await this.clearCurrentCategory();
        return;
      case "ready":
        // 組み直された面へ、いまの中身を送り直す（設計書6.11.6）
        this.postItems();
        // 開いた直後に示すはずだった行も送り直す（開く前に送ったものは捨てられる）
        if (this.focusRowId) {
          const id = this.focusRowId;
          this.focusRowId = undefined;
          for (const webview of this.webviews()) {
            void webview.postMessage({ type: "focusRow", id });
          }
        }
        return;
    }
  }

  /** タブを押されたとき。控えへ書き戻してから入れ替える */
  private switchTo(category: string): void {
    if (category === this.category) return;
    if (!this.currentCategories().has(category)) return;
    this.stashCurrent();
    this.activate(category);
  }

  /**
   * いま見ている分類を空にする。
   *
   * **足していく作りなので、片付ける口が要る。** 全部に手を付け終えても、
   * 済んだものは薄くなって残り続ける。**確認してから消す**——見送ったものは
   * ともかく、まだ見ていないものが混じっていることがある。
   */
  private async clearCurrentCategory(): Promise<void> {
    const { category } = this;
    const scope = this.work && { work: this.work, category };
    const remaining =
      this.items.filter(isRemaining).length +
      this.contradictions.filter(isRemaining).length +
      this.recordUpdates.filter(isRemaining).length;

    const answer = await vscode.window.showWarningMessage(
      `「${category}」の一覧を空にしますか？`,
      {
        modal: true,
        detail:
          remaining > 0
            ? `未処理のものが${remaining}件あります。\n本文は書き換わりません（一覧から消えるだけです）。`
            : "本文は書き換わりません（一覧から消えるだけです）。",
      },
      "空にする"
    );
    if (answer !== "空にする") return;

    // 答えを待つあいだに検知の結果が届くと、画面は別の分類へ移っている。空にするのは訊いた分類
    if (scope && !this.displays(scope)) {
      this.stashCurrent();
      this.buckets.get(this.keyOf(scope.work))?.categories.delete(category);
      this.postItems();
      return;
    }
    const entry = this.work ? this.buckets.get(this.keyOf(this.work)) : undefined;
    entry?.categories.delete(this.category);
    this.items = [];
    this.contradictions = [];
    this.recordUpdates = [];
    this.applyRecordUpdate = undefined;
    this.dismissRecordUpdate = undefined;

    // 同じ作品に残っている分類があれば、そちらへ移る
    const next = entry ? [...entry.categories.keys()][0] : undefined;
    if (next) {
      this.activate(next);
      return;
    }

    // **空になった作品は、切り替え口から外す。** 選べるのに何も無い作品が
    // 並んでいると、押してみるまで空だと分からない
    if (entry && this.work) this.buckets.delete(this.keyOf(this.work));
    const other = [...this.buckets.values()][0];
    if (other) {
      this.work = other.work;
      this.activate(this.categoryToShow(other));
      return;
    }
    this.postItems();
  }

  private async jumpTo(scope: RowScope, id: string): Promise<void> {
    // 矛盾も同じ「その行へ飛ぶ」を使う。**両方から探す**
    const proposal = this.bucketAt(scope).items.find((entry) => entry.id === id);
    const contradiction = this.bucketAt(scope).contradictions.find((entry) => entry.id === id);
    const item: { filePath: string; line: number } | undefined =
      proposal ?? contradiction;
    if (!item) {
      // **押しても何も起きない、を黙って起こさない**（作者の報告、2026-08-29）。
      // 一覧の描き直しと押した瞬間がすれ違うと、ここへ来ることがある
      // 作品のログファイルへ残す（49 の指摘、2026-09-08）
      useLogFile(scope.work.folderPath);
      logLine(`提案パネル：飛び先の指摘が見つかりませんでした（id: ${id}）。`);
      return;
    }

    // **本文の行を持たない行は、資料を開く**（設計書6.93.9 の順6）。設定資料
    // パネルを開く口はコマンドを通す——パネルを直に読み込むと、互いに読み合う
    if (contradiction?.recordLink) {
      await vscode.commands.executeCommand(
        "novelai.openSettingsPanel",
        { type: "work", work: scope.work },
        contradiction.recordLink
      );
      return;
    }

    /*
      **原稿エディタで書いているなら、その画面のまま示す**（作者の依頼、
      2026-08-28）。素のエディタが横に開くと、書いていた面から目を離すことに
      なる。引き受けられなかったとき（素のエディタで書いている・原稿を
      開けなかった）だけ、これまでどおり素のエディタを開く。

      **手順は `revealLocation.ts` に置いてある。** 名前の点検の「登場箇所」
      （設計書6.37.4）も同じ道を通すので、ここに書き下すと2本に分かれる。
    */
    await revealTextLocation(
      item.filePath,
      // **行番号は、1件当てた瞬間に古くなる**（作者の報告、2026-09-12）。
      // 飛ぶ直前に、いまの本文から引用を探し直す
      await this.lineToReveal(
        scope,
        item.filePath,
        item.line,
        // 引用の在り処は種類で違う（推敲・誤字脱字は `original`、矛盾は
        // `excerpt`）。どちらも「本文に実在する逐語引用」である。
        // **バックアップとの違いは探し直さない**——複数行の引用は1行ずつの
        // 照合に掛からず、行はこの一覧で当てるたびに直してある
        (proposal?.lineBlock ? "" : proposal?.original) ??
          contradiction?.excerpt ??
          ""
      ),
      this.revealInManuscript,
      "提案パネル",
      scope.work
    );
  }

  /**
   * 飛び先の行を決める（設計書6.11）。
   *
   * **引用が見つからなくても飛べなくならない。** 記録された行へ落として
   * ログに1行残す——黙って落とすと「押しても違う所へ行く」の手がかりが消える。
   *
   * @param recordedLine 検知したときの行番号（1始まり）
   * @param quote 本文に実在するはずの引用。空なら探さない
   */
  private async lineToReveal(
    scope: RowScope,
    filePath: string,
    recordedLine: number,
    quote: string
  ): Promise<number> {
    // 引用を持たない指摘（プロット逸脱の一部など）は、これまでどおり
    if (!quote.trim()) return recordedLine;

    // **記録の直前に書き先を向ける**（`revealLocation.ts` と同じ）。ほかの
    // 機能が別の作品へ向け直していることがあるので、覚えずに毎回向ける
    useLogFile(scope.work.folderPath);

    try {
      // **生の `fs` を使わない。** 文字コードと改行の判定を通さないと、
      // Shift_JIS の原稿で行がずれる（CLAUDE.md 規則1・7）
      const file = await readTextFile(filePath);
      const found = relocateQuote(file.text, quote, recordedLine);
      if (found !== undefined) return found;
      logStep(
        `提案パネル：引用が見つからないので、記録された行へ飛びました（${filePath} ${recordedLine}行目）。`
      );
    } catch (error) {
      logStep(
        `提案パネル：本文を読めなかったので、記録された行へ飛びました（${filePath} ${recordedLine}行目：${
          error instanceof Error ? error.message : String(error)
        }）。`
      );
    }
    return recordedLine;
  }

  /**
   * 表示中（無視・失敗以外）の指摘のうち、high/medium confidence のものだけを
   * まとめて適用する。既定では画面に出さず、作者が確認ダイアログを経てから呼ぶ。
   */
  private async applyVisible(
    scope: RowScope,
    /** 画面で ✕ を付けた葉（レコードごと。設計書6.32） */
    drops?: readonly RecordDropKeys[]
  ): Promise<void> {
    // **設定資料の更新も「まとめて」の対象である。**
    // ここを見ていなかったため、更新の一覧で押しても何も起きなかった
    // （2026-08-19、作者が実機で発見）
    if (this.bucketAt(scope).recordUpdates.length > 0) {
      await this.applyAllRecordUpdates(scope, drops);
      return;
    }
    // 異字同訓は1件ずつ（画面にも口を出さない。`canApplyAll`）。古い画面から届いても当てない
    if (scope.category === "異字同訓") {
      void vscode.window.showInformationMessage(
        "異字同訓の提案は1件ずつ確認して適用してください（意図した書き分けかもしれないため）。"
      );
      return;
    }

    const pending = this.bucketAt(scope).items.filter((item) => item.status === "pending");
    const targets = pending.filter(
      // **修正案の無い指摘は掴まない**（推敲）。適用しても何も起きない。
      // **バックアップとの違いも掴まない**（設計書6.99.7）——どちらが新しいかは
      // 機械には分からないので、1か所ずつ作者が選ぶ（作者の裁定）
      (item) =>
        item.confidence !== "low" &&
        Boolean(item.suggestion) &&
        !item.lineBlock &&
        // どの語か決められない指摘も掴まない。当てれば必ず断る
        item.targetOffset !== -1
    );

    // **黙って何もしない、をやめる。**
    // 押したのに無反応だと「壊れている」としか見えない
    if (targets.length === 0) {
      void vscode.window.showInformationMessage(
        this.describeNoTarget(pending)
      );
      return;
    }

    const confirm = await vscode.window.showWarningMessage(
      `確信度「高」「中」の指摘 ${targets.length} 件をまとめて適用します。` +
        "作者による個別確認なしに本文が書き換わります。",
      { modal: true },
      "適用する"
    );
    if (confirm !== "適用する") return;

    const held = targets.map((item) => ({ item }));
    for (const entry of held) this.pressed.add(entry);
    try {
      for (const item of targets) {
        // 確認の窓や前の1件を待つあいだに、検知し直しで並びから消えた行は当てない
        if (this.bucketAt(scope).items.includes(item)) await this.applyIssue(scope, item);
      }
    } finally {
      for (const entry of held) this.pressed.delete(entry);
    }

    // **終わったことを伝える。** 何件入って何件入らなかったのかが
    // 分からないと、作者は一覧を上から数え直すことになる
    const applied = targets.filter((item) => item.status === "applied").length;
    void vscode.window.showInformationMessage(
      applied === targets.length
        ? `${applied}件を適用しました。`
        : `${applied}/${targets.length}件を適用しました。` +
            (targets.every((item) => this.bucketAt(scope).items.includes(item))
              ? "残りは一覧に理由が出ています。"
              : "適用しなかったものは、一覧に理由が出ているか、一覧が新しい検知の結果に替わっています。")
    );
  }

  /**
   * まとめて適用できるものが無い理由。
   *
   * **「ありません」だけでは、作者は何をすればよいか分からない。**
   * 推敲は修正案の無い指摘が多く、そのときは1件ずつ見るしかない。
   */
  private describeNoTarget(pending: readonly ProposalViewItem[]): string {
    if (pending.length === 0) {
      return "まとめて適用できる指摘がありません（未処理の指摘がありません）。";
    }
    const blocks = pending.filter((item) => item.lineBlock).length;
    const low = pending.filter(
      (item) => !item.lineBlock && item.confidence === "low"
    ).length;
    const noFix = pending.filter(
      (item) => !item.lineBlock && !item.suggestion
    ).length;

    const reasons: string[] = [];
    if (blocks > 0) {
      reasons.push(
        `${blocks}件はバックアップとの違いです（どちらを採るかは1か所ずつ選んでください）`
      );
    }
    if (noFix > 0) {
      reasons.push(
        `${noFix}件は修正案がありません（直し方は作者が決めるものです）`
      );
    }
    if (low > 0) reasons.push(`${low}件は確信度が「低」です`);
    const unsure = pending.filter((item) => item.targetOffset === -1).length;
    if (unsure > 0) reasons.push(`${unsure}件は直す字がどれか決められません`);

    return (
      "まとめて適用できる指摘がありません。" +
      (reasons.length > 0 ? reasons.join("。") + "。" : "") +
      "1件ずつご確認ください。"
    );
  }

  /**
   * 設定資料の更新をまとめて反映する。
   *
   * **1件ずつの「反映する」と同じく、✕ の印を見る**（0.50.1）。
   * 見ていなかったころ、作者が印を付けたあとまとめて押すと、
   * 落としたはずの値が黙って入った（CLAUDE.md 規則2に反する）。
   */
  private async applyAllRecordUpdates(
    scope: RowScope,
    /** 画面で ✕ を付けた葉（レコードごと。設計書6.32） */
    drops?: readonly RecordDropKeys[]
  ): Promise<void> {
    const actionable = this.bucketAt(scope).recordUpdates.filter(
      (entry) => entry.status === "pending" || entry.status === "failed"
    );
    // **移し先を選んでいない移す案は、反映へ回さない**（0.102.4。設計書6.5.12）。
    // 回すと「移し先を選んでください」で失敗の印が付き、知らせの件数とも
    // 押した数とも合わない。行は承認待ちのまま残し、知らせで数を分けて言う
    const keysOf = (id: string) => drops?.find((entry) => entry.id === id)?.dropKeys;
    const unchosenMoves = actionable.filter((entry) =>
      isMoveDestinationUnchosen(entry, keysOf(entry.id))
    ).length;
    const targets = actionable.filter(
      (entry) => !isMoveDestinationUnchosen(entry, keysOf(entry.id))
    );
    if (targets.length === 0) {
      void vscode.window.showInformationMessage(
        "反映できる更新がありません。" +
          (unchosenMoves > 0
            ? `移し先を選んでいない移す案 ${unchosenMoves}件は、移し先を選んでから反映してください。`
            : "")
      );
      return;
    }
    // **押した結果が何になるかで、確認の言葉も変わる**（設計書6.35.2）。
    // 伏線の候補に「作者が確定させた記述が書き換わります」と出すと、
    // 何が起きるのかを取り違えたまま押させることになる
    const label = targets[0].applyLabel ?? "反映する";
    const confirm = await vscode.window.showWarningMessage(
      `${targets.length}件をまとめて${conjugate(label, "します")}。`,
      {
        modal: true,
        detail:
          (targets[0].applyLabel
            ? ""
            : "作者が確定させた記述が書き換わります。 ") +
          "内容は一覧に出ています。1件ずつ見てから決めることもできます。",
      },
      label
    );
    if (confirm !== label) return;

    // **落とした件数を数えながら反映する。** 鍵の数ではなく、
    // 保存の直前に実際に落ちた数を積む（レコード側に見つからない鍵もある）
    let dropped = 0;
    for (const target of targets) {
      const outcome = await this.applyRecordUpdateById(scope, target.id, keysOf(target.id));
      dropped += outcome.dropped;
    }
    const applied = this.bucketAt(scope).recordUpdates.filter(
      (entry) => entry.status === "applied"
    ).length;
    // 今回押したうちで入らなかった数（前に1件ずつ失敗した行は数えない）
    const failed = targets.filter(
      (target) =>
        this.bucketAt(scope).recordUpdates.find((entry) => entry.id === target.id)?.status === "failed"
    ).length;
    // **件数の1行を作品のログへ**（0.101.13）。1件ずつの行は反映の口
    // （`applyPendingUpdates.ts` の `showInPanel` など）が書く。まとめの輪は
    // ここにしか無いので、何件のうち何件入ったかはここで書く
    this.logBatch(scope, targets, batchVerbFromLabel(targets[0].applyLabel), dropped);
    // **黙って落としたことにしない**（CLAUDE.md 規則2）。
    // 1件ずつのときと同じ「◯ 件を落と…」の形で添える
    void vscode.window.showInformationMessage(
      `${applied}件を${conjugate(label, "しました")}` +
        (dropped > 0 ? `（${dropped} 件を落としました）` : "") +
        "。" +
        // 失敗と、選んでいないので回さなかった案は、別の数として言う（0.102.4）
        (failed > 0
          ? `${label.endsWith("する") ? label.slice(0, -2) : label}できなかった ${failed}件は、一覧に理由が出ています。`
          : "") +
        (unchosenMoves > 0
          ? `移し先を選んでいない移す案 ${unchosenMoves}件は残しました。`
          : "")
    );
  }

  /**
   * 外部AIの提案だけを、まとめて確かめて承認する（設計書6.87.18）。
   *
   * **束ねる側では何も迂回しない。** 1件ずつの「反映する」と同じ
   * `applyRecordUpdateById` へ流すので、作者のデータの保護（`authorNotes`・
   * `autoGenerated: false`・`authorLocked`・6.18 の話数の扱い）はそのまま効く。
   * ✕ を付けた葉も同じく落とす。
   *
   * **押す前に中身を見せる。** 名前と理由を1件ずつ並べたモーダルを出し、
   * 「承認する」を押したときだけ進める。
   */
  private async approveExternalRecordUpdates(
    scope: RowScope,
    drops?: readonly RecordDropKeys[]
  ): Promise<void> {
    const targets = externalBulkTargets(this.bucketAt(scope).recordUpdates);
    if (targets.length === 0) {
      void vscode.window.showInformationMessage(
        "外部AIからの、まだ判断していない提案はありません。"
      );
      return;
    }
    const approve = "承認する";
    const confirm = await vscode.window.showWarningMessage(
      `外部AIからの提案 ${targets.length} 件を、まとめて承認しますか？`,
      {
        modal: true,
        detail:
          `${bulkApprovalDetail(targets)}\n\n` +
          "作者が書いたメモや、作者が固定した呼び方は変わりません（1件ずつ反映するときと同じ守りが効きます）。" +
          "差分は一覧で1件ずつ確認できます。✕ を付けた項目は除外します。",
      },
      approve
    );
    if (confirm !== approve) return;

    let dropped = 0;
    for (const target of targets) {
      const keys = drops?.find((entry) => entry.id === target.id)?.dropKeys;
      const outcome = await this.applyRecordUpdateById(scope, target.id, keys);
      dropped += outcome.dropped;
    }
    const applied = targets.filter(
      (target) =>
        this.bucketAt(scope).recordUpdates.find((entry) => entry.id === target.id)?.status ===
        "applied"
    ).length;
    this.logBatch(scope, targets, "承認", dropped, `${scope.category}（外部AIから）`);
    // **黙って落としたことにしない**（CLAUDE.md 規則2）。入らなかった分も言う
    void vscode.window.showInformationMessage(
      `外部AIからの提案を ${applied}/${targets.length} 件承認しました` +
        (dropped > 0 ? `（${dropped} 件を落としました）` : "") +
        (applied < targets.length ? "。残りは一覧に理由が出ています。" : "。")
    );
  }

  /**
   * まとめて押したときの件数の1行を、作品のログへ残す（0.101.13）。
   *
   * **数えるのは今回押した分だけ。** 前に1件ずつ反映した行まで数えると、
   * 「6/4件」のような読めない行になる。
   */
  private logBatch(
    scope: RowScope,
    targets: readonly RecordUpdateViewItem[],
    verb: string,
    dropped: number,
    category: string = scope.category
  ): void {
    const statusOf = (id: string) =>
      this.bucketAt(scope).recordUpdates.find((entry) => entry.id === id)?.status;
    const applied = targets.filter((target) => statusOf(target.id) === "applied").length;
    const failed = targets.filter((target) => statusOf(target.id) === "failed").length;
    // **記録の直前に書き先を向ける**（ほかの機能が別の作品へ向け直していることがある）
    useLogFile(scope.work.folderPath);
    logLine(
      describeRecordUpdateBatchLog({
        category,
        verb,
        applied,
        total: targets.length,
        failed,
        dropped,
        via: "提案パネル",
      })
    );
  }

  /**
   * 設定資料の更新を1件反映する。
   *
   * **1件ずつの「反映する」もまとめて適用も、ここを通す。** 別々に書いて
   * いたころ、まとめて適用だけが ✕ の印を素通りさせていた（0.50.1）。
   *
   * `handled` は「設定資料の更新として扱った」の意味。本文の指摘は
   * ここでは扱わないので、`applyIssue` が続きを引き受ける。
   */
  private async applyRecordUpdateById(
    scope: RowScope,
    id: string,
    dropKeys?: string[]
  ): Promise<{ handled: boolean; dropped: number }> {
    const update = this.bucketAt(scope).recordUpdates.find((entry) => entry.id === id);
    const { applyRecordUpdate } = this.bucketAt(scope);
    if (!update || !applyRecordUpdate) {
      return { handled: false, dropped: 0 };
    }
    if (update.status === "applied") return { handled: true, dropped: 0 };

    const outcome = await applyRecordUpdate(id, dropKeys);
    this.markUpdate(
      scope,
      id,
      outcome.ok ? "applied" : "failed",
      outcome.ok ? undefined : outcome.reason
    );
    // 承認待ちが1件減ったので、メニューの印を数え直してもらう
    if (outcome.ok) this.onCountsChanged?.();
    // 伏線の候補を登録した・回収済みにした（設計書6.49.7。出したAIが
    // 付いているものだけ数えるので、設定資料の更新は数えない）
    if (outcome.ok) {
      await this.countVerdict(scope, update, "accepted");
    }
    return { handled: true, dropped: outcome.dropped ?? 0 };
  }

  private async applyIssue(
    scope: RowScope,
    item: ProposalViewItem
  ): Promise<void> {
    if (item.status === "applied" || item.status === "dismissed") return;
    const { work } = scope;

    // バックアップとの違い（複数行の置き換え。設計書6.99.7）は別の道を通る
    if (item.lineBlock) {
      await runBodyEdit(item.filePath, () => this.writeLineBlock(scope, item, "apply"));
      return;
    }

    /*
      **編集部の「意見だけ」の提案は、［読んだ］で片づける**（作者の指示 2026-11-01）。
      本文には触らないので、校閲中かどうかも確かめない。下の「修正案が無い」の
      案内へ落とすと、採る道が無いまま未決に残り続ける
    */
    if (item.proposalId && !item.suggestion && !isEditorMode()) {
      const outcome = await acceptProposal(work, {
        id: item.proposalId,
        file: path.relative(work.folderPath, item.filePath),
        line: item.line,
        original: item.original,
        target: item.target,
        targetOffset: item.targetOffset,
        suggestion: "",
        time: item.proposalTime ?? item.detectedAt,
      });
      this.markStatus(
        item,
        outcome.ok ? "applied" : "failed",
        outcome.ok ? "意見を読みました（本文は変えていません）。" : outcome.reason
      );
      return;
    }

    // **修正案の無い指摘は、本文を書き換えない**（作者の裁定 2026-10-17。A23）。
    // 画面は［適用］を出さないが、押す口が届けば空の修正案で文を消していた
    // （推敲の冗長で、26b の10件中6件が修正案なしで通る）。まとめて適用と
    // 同じく対象にしない。状態は未処理のまま残す（作者が直し方を決める）
    if (!item.suggestion) {
      void vscode.window.showInformationMessage(
        "この指摘には修正案がありません。直し方は作者が決めてください（［本文を見る］で該当箇所を開けます）。"
      );
      return;
    }

    // **編集者モードでは本文を書き換えない。提案として置く**（設計書5.6）。
    // 作者の意向に反して勝手に書き換えられることが、構造として起きない。
    // **競合も起きない。** 編集部が触るのは提案のファイルだけである
    if (isEditorMode()) {
      // どの語か決められない行は、作者へ送っても当てられない。送る前に断る
      if (targetOffsetIn(item) === -1) {
        const reason = this.unsureTargetReason(scope, item);
        this.markStatus(
          item,
          "failed",
          // 編集者は本文を直せない。直す所を自分で選べる「修正提案」へ向ける
          reason === AMBIGUOUS_AI_REASON
            ? "直す字がこの文に2つ以上あり、どれか決められません。本文で直す箇所を選んで「修正提案」で送ってください。"
            : reason
        );
        return;
      }
      await this.proposeIssue(scope, item);
      return;
    }

    // 編集部が校閲中のファイルは、作者も触らない（設計書5.6）。
    // 触ると、届いた提案が本文と合わなくなる
    if (!(await this.confirmNotLocked(item.filePath, work))) return;

    // **提案は、本文への適用と「採った」の記録が対になる**（設計書5.6）
    if (item.proposalId) {
      const outcome = await acceptProposal(work, {
        id: item.proposalId,
        file: path.relative(work.folderPath, item.filePath),
        line: item.line,
        original: item.original,
        target: item.target,
        targetOffset: item.targetOffset,
        suggestion: item.suggestion,
        // 同じ行の控えをたどる起点（6.96.5）。台帳の時刻が無ければ行を作った時刻
        time: item.proposalTime ?? item.detectedAt,
      });
      if (!outcome.ok) {
        this.markStatus(item, "failed", outcome.reason);
        return;
      }
      this.markStatus(item, "applied", "提案を採り入れました。");
      await this.reloadAfterApply(item.filePath);
      return;
    }

    // どの語か決められない行は、本文が変わっていても同じ理由で断る（「もう一度検知」と言わないため）
    if (item.targetOffset === -1) {
      this.markStatus(item, "failed", this.unsureTargetReason(scope, item));
      return;
    }
    await runBodyEdit(item.filePath, () => this.writeIssue(scope, item));
  }

  /** 指摘1件を本文へ当てる（`applyIssue` の続き。読むところから `runBodyEdit` の中で走る） */
  private async writeIssue(scope: RowScope, item: ProposalViewItem): Promise<void> {
    const { work } = scope;
    let file;
    try {
      file = await readTextFile(item.filePath);
    } catch {
      this.markStatus(item, "failed", "本文を読み込めませんでした。");
      return;
    }

    // 検知からここまでの間に本文が変わっている可能性がある。
    // 該当行に original がまだ実在するかを再確認してから書き換える。
    // **当て方の計算は `core/findingApply.ts`**（MCP の取り込み 6.115 も同じものを通る）
    /*
      **同じ行の別の直しで写せなかった行は、原文が本文に在っても当てない**（設計書6.96.5）。
      前に同じ句ができて、最初に見つかる所が検知した所より前へずれていることがある
    */
    if (item.originalBrokenByApply) {
      this.markStatus(item, "failed", SAME_LINE_OVERLAP_REASON);
      return;
    }
    // 行がずれて、作者が残した側の同じ文が来ていることがある（`rowHoldsOtherPlace`）
    let applied: FindingApplyOutcome =
      carriedAimStands(item, file.text, item.line) && !rowHoldsOtherPlace(file.text, item)
      ? applyFindingToText(file.text, item)
      : { kind: "originalMissing" };
    /** 控えから写した原文（書き込みが通ってから行へ移す） */
    let carriedAim: CarriedAim | undefined;
    /*
      **同じ行の別の直し（編集者の提案・校正・メモパネルの［直す］・取り込み）を控えから
      たどる**（設計書6.96.5。探し直さない）。この行の控えだけ、検知より後のものだけ
    */
    // 起点は検知（行を作った）時刻。余裕つき・余裕なしの両方で引く（`carryAroundDetection`）
    const journalQuery = {
      ...carriedAimOf(item),
      target: item.target,
      line: item.line,
    };
    if (applied.kind === "originalMissing") {
      // 原文が消えた：写せたら写した原文で当てる。置き場から戻した行は、ディスクの元の原文のまま来る
      const carried = carryAroundDetection(
        sessionLineEdits,
        item.filePath,
        journalQuery,
        item.detectedAt,
        file.text,
        false
      );
      if (carried.kind === "carried") {
        const retried = applyFindingToText(file.text, {
          ...item,
          ...carriedAimOf(carried),
        });
        if (retried.kind === "applied") {
          carriedAim = carried;
          applied = retried;
        }
      } else if (carried.kind === "broken") {
        this.markStatus(item, "failed", SAME_LINE_OVERLAP_REASON);
        return;
      }
    } else if (applied.kind === "applied" && item.detectedAt !== undefined) {
      /*
        原文はまだ在る：検知より後に同じ行を書き換えていて、当たる所が前へずれたなら止める。
        検知した時刻の分からない行は引かない——検知より前の控えをたどると、偽の「重なり」で
        正しい指摘を止めてしまう
      */
      const checked = carryAroundDetection(
        sessionLineEdits,
        item.filePath,
        journalQuery,
        item.detectedAt,
        file.text,
        true
      );
      if (checked.kind === "broken") {
        this.markStatus(item, "failed", SAME_LINE_OVERLAP_REASON);
        return;
      }
    }
    if (applied.kind === "originalMissing") {
      this.markStatus(
        item,
        "failed",
        "本文が変更されているため、この指摘の位置を特定できませんでした。" +
          `もう一度「${scope.category}を検知」をやり直してください。`
      );
      return;
    }
    if (applied.kind === "targetMissing") {
      this.markStatus(item, "failed", this.unsureTargetReason(scope, item));
      return;
    }
    const absoluteTargetIndex = applied.at;

    // 書き戻しの記録（Shift_JIS の字の置き換えなど）を作品の actions.log へ向ける。命令の入口で
    // 書き先が外れたあとに［適用］が押されると、保管庫のログへ行っていた（2026-11-13 画面テストで見つけた）
    useLogFile(work.folderPath);
    const result = await writeTextFilePreservingFormat(
      item.filePath,
      applied.text,
      file,
      file.hash
    );
    if (!result.ok) {
      this.markStatus(item, "failed", describeWriteFailure(result));
      offerUtf8ConversionOnEncodingError(result, item.filePath, work.folderPath);
      return;
    }
    if (carriedAim !== undefined) {
      // 書き込みが通ってから移す。置き場での番号は写す前の原文で控える（番号は原文から作るため）
      if (!item.findingId) {
        item.findingId = identitiesOfRow(work.folderPath, scope.category, item)[0];
      }
      Object.assign(item, carriedAimOf(carriedAim));
    }

    // **読み直しを待つ前に写す。** 見張りの照らし直しに先を越されると、同じ文の
    // 指摘が「本文で直された」として外れる（設計書6.96.5）
    const appliedEdit = {
      at: absoluteTargetIndex,
      removed: item.target,
      inserted: item.suggestion,
    };
    const appliedLineBefore = file.text.split("\n")[item.line - 1];
    // 置き場・台帳から読み直す画面（校正・メモパネル・編集者の提案）のために控える
    if (appliedLineBefore !== undefined) {
      sessionLineEdits.record(item.filePath, item.line, appliedLineBefore, appliedEdit);
    }
    this.carrySameLineFindings(work, item, file.text.split("\n"), appliedEdit);
    const appliedId = identitiesOfRow(work.folderPath, scope.category, item)[0];
    const edited = await recordLineEdit(work, item.filePath, {
      textBefore: file.text,
      line: item.line,
      edit: appliedEdit,
      ...(appliedId === undefined ? {} : { by: { id: appliedId, act: "applied" } }),
    });

    await this.reloadAfterApply(item.filePath);

    // **戻すときの手がかりとして、入れた場所を控える**（設計書6.8.12）。
    // 同じ文がその行に2度あると、文脈だけでは戻す先が決まらない
    item.appliedAt = absoluteTargetIndex;
    item.appliedLine = applied.text.split("\n")[item.line - 1];
    item.appliedBeside = {
      before: neighborOf(file.text, item.line, -1),
      after: neighborOf(file.text, item.line, 1),
    };
    this.markStatus(item, "applied");
    // **同期される編集履歴にも残す**（設計書5.6）。
    // ai_actions.log は .gitignore で同期から外れているので、
    // これだけでは作者にも編集部にも互いの操作が見えない。
    // AIの提案を人が承諾して反映したものなので、種別は "ai"
    await recordEdit(work, {
      actor: "ai",
      action: `${scope.category}の指摘を反映した`,
      // 名前だけにしない（ほかの章の同じ名前の話と取り違える。0.130.4）
      file: editHistoryFile(work.folderPath, item.filePath),
      detail: `${item.line}行 「${item.target}」→「${item.suggestion}」`,
    });
    await appendAiActionLog(work, {
      category: "typo",
      action: "applied",
      file: item.fileName,
      filePath: item.filePath,
      line: item.line,
      target: item.target,
      suggestion: item.suggestion,
    });
    // **本文へ当てたあとに残す**（設計書6.96.4）。記録は本文に触らないので、
    // 先に書くと「採った」と残っているのに本文が直っていない形ができる
    await this.rememberDecision(scope, item, "accepted", "", true, edited);
    if (scope.category === "誤字脱字") {
      await noteTypoDecision({
        work,
        id: appliedId,
        decision: "applied",
        producer: item.producedBy,
        finding: { ...item, line: item.line },
        source: { text: file.text, at: absoluteTargetIndex },
      });
    }
  }

  private unsureTargetReason(scope: RowScope, item: ProposalViewItem): string {
    if (item.originalBrokenByApply) return SAME_LINE_OVERLAP_REASON;
    return unsureAimReason(
      aimSourceOf(item, scope.category),
      `もう一度「${scope.category}を検知」をやり直してください。`
    );
  }

  /**
   * バックアップとの違い1か所を、原稿へ当てる／当てたのを戻す（設計書6.99.7）。
   *
   * ## 通す安全策（実装ルール1）
   *
   * - 書き込みは `writeTextFilePreservingFormat` だけ（退避 → 新規作成、
   *   文字コードと改行の保持、変わった行だけの置き換え）
   * - **提案を作ってから原稿が変わっていたら当てない**（ハッシュの照合）。
   *   AIの指摘と違い、行の中の語を探し直して当てにいくことはしない——
   *   段落ごと入れ替える提案を、ずれた場所へ当てると原稿が壊れる
   * - 当てる直前に、その行が提案を作ったときの手元の行と同じかも見る
   *   （`applyLineBlock`）
   *
   * 「戻す」は同じ道の逆向きで、条件も同じ（当てたあとで原稿が変わって
   * いたら戻さない。回復先 `.novelai-recovery` には当てる前の原稿が残る）。
   */
  private async writeLineBlock(
    scope: RowScope,
    item: ProposalViewItem,
    direction: "apply" | "undo"
  ): Promise<void> {
    const { work } = scope;
    const block = item.lineBlock;
    if (!block) return;
    // 失敗しても、印は押す前のままにする（当てられなかった／戻せなかった）
    const stay = direction === "apply" ? "failed" : "applied";

    // **編集部は原稿を書き換えない**（設計書5.6）。取り込みの側で断っているが、
    // 一覧が残ったまま編集者モードへ切り替えることはある
    if (isEditorMode()) {
      this.markStatus(
        item,
        stay,
        "編集者モードでは、原稿を書き換えません（作者の環境で選んでください）。"
      );
      return;
    }
    if (!(await this.confirmNotLocked(item.filePath, work))) return;

    let file;
    try {
      file = await readTextFile(item.filePath);
    } catch {
      this.markStatus(item, stay, "原稿を読み込めませんでした。");
      return;
    }

    if (file.hash !== block.expectedHash) {
      this.markStatus(
        item,
        stay,
        direction === "apply"
          ? "違いを並べたあとで原稿が変わっているため、適用しませんでした。" +
              "バックアップをもう一度相談パネルへ落とすと、いまの原稿と比べ直します。"
          : "適用したあとで原稿が変わっているため、戻しませんでした。" +
              "適用する前の原稿は回復用の場所（.novelai-recovery）に残っています。"
      );
      return;
    }

    const asBlock: LineBlock = {
      startLine: block.startLine,
      local: block.local,
      replacement: block.replacement,
    };
    const step = direction === "apply" ? asBlock : invertLineBlock(asBlock);
    const next = applyLineBlock(file.text, step);
    if (next === null) {
      this.markStatus(
        item,
        stay,
        "原稿のその行が、違いを並べたときと合わないため、書き換えませんでした。"
      );
      return;
    }

    const result = await writeTextFilePreservingFormat(
      item.filePath,
      next,
      file,
      file.hash
    );
    if (!result.ok) {
      this.markStatus(item, stay, describeWriteFailure(result));
      offerUtf8ConversionOnEncodingError(result, item.filePath, work.folderPath);
      return;
    }

    await this.reloadAfterApply(item.filePath);
    await this.noteBlockWritten(scope, item, step, next);
    this.markStatus(item, direction === "apply" ? "applied" : "pending");

    // **同期される編集履歴にも残す**（設計書5.6）。AIの提案ではなく、
    // 作者が2つの原稿から選んだものなので、種別は "author"
    await recordEdit(work, {
      actor: "author",
      action:
        direction === "apply"
          ? "バックアップとの違いを採った"
          : "バックアップとの違いを採ったのを戻した",
      file: editHistoryFile(work.folderPath, item.filePath),
      detail:
        `${item.reason} ${block.startLine}行目から` +
        `（手元${block.local.length}行→バックアップ${block.replacement.length}行）`,
    });
  }

  /**
   * この一覧から1か所を書いたあと、同じファイルの残りの提案を直す。
   *
   * - **行のずれ**：後ろにある箇所は、増減した行の数だけずらす
   * - **照合の相手**：書いた結果のハッシュへ付け替える。付け替えないと、
   *   1か所採った瞬間に同じ話の残りが全部「原稿が変わった」で止まる
   *
   * **書いた直後に読み直し、中身が書いたものと同じときだけ付け替える。**
   * そのあいだに外で書き換えられていたら、残りは照合で止まるほうが正しい。
   */
  private async noteBlockWritten(
    scope: RowScope,
    written: ProposalViewItem,
    step: LineBlock,
    writtenText: string
  ): Promise<void> {
    let hash: string | undefined;
    try {
      const reread = await readTextFile(written.filePath);
      const same = (text: string) => text.replace(/\n+$/, "");
      if (same(reread.text) === same(writtenText)) hash = reread.hash;
    } catch {
      // 読み直せなければ付け替えない（残りは照合で止まる）
    }
    for (const other of this.bucketAt(scope).items) {
      const block = other.lineBlock;
      if (!block || !sameFilePath(other.filePath, written.filePath)) continue;
      if (other !== written) {
        block.startLine = shiftedStartLine(block.startLine, step);
        other.line = block.startLine;
      }
      if (hash) block.expectedHash = hash;
    }
  }

  /**
   * 届いた指摘に、出したAIを付ける（設計書6.49.7）。
   *
   * **いまの割当を引く。** 検知は同じ機能の鍵で同じ割当を引いて走っており、チャンクの覚え（キャッシュ）の鍵にも
   * プロバイダとモデルが入っているので、届いた指摘はこのモデルが出した
   * ものである。検知の口ごとに受け渡しを足すと、口を足した人が書き忘れる
   * ——提案パネルへ渡る道はここ1本なので、ここで付ける。
   *
   * **残る穴**：検知の最中に作者が割当を替えると、替えた先のモデルの手柄になる。
   *
   * 数えない分類（`verdictFeatureOf` が `undefined`）と、既に付いているもの
   * （置き場から戻したもの）には触らない。
   */
  private stampProducer(
    category: string,
    rows: ReadonlyArray<
      ProposalViewItem | ContradictionViewItem | RecordUpdateViewItem
    >
  ): void {
    const feature = verdictFeatureOf(category);
    if (!feature || !this.ai || rows.length === 0) return;
    const resolved = this.ai.resolve(feature);
    if (!resolved?.provider.id || !resolved.model) return;
    const producer: FindingProducer = {
      providerId: resolved.provider.id,
      model: resolved.model,
    };
    for (const row of rows) {
      if (!row.producedBy) row.producedBy = producer;
    }
  }

  /**
   * 採った・退けたを1件数える（設計書6.49.7）。
   *
   * **編集者モードでは数えない。** 編集部は本文を書き換えず提案として置く
   * （適用が「採った」にならない）のに、見送りは「退けた」として残るので、
   * 数えると退けた側へ偏る。そもそも「作者が採った率」である。
   */
  private async countVerdict(
    scope: RowScope,
    row: ProposalViewItem | ContradictionViewItem | RecordUpdateViewItem,
    status: VerdictStatus
  ): Promise<void> {
    if (isEditorMode()) return;
    const { work } = scope;
    const producer = row.producedBy;
    const feature = verdictFeatureOf(scope.category);
    if (!producer || !feature) return;
    const subject = verdictSubjectOf(work.folderPath, scope.category, row);
    if (!subject) return;
    await appendVerdict(work, {
      time: new Date().toISOString(),
      subject,
      providerId: producer.providerId,
      model: producer.model,
      feature,
      status,
    });
  }

  /**
   * 作者の判断を、数日残す置き場へ足す（設計書6.96.4）。
   *
   * **追記するだけで、本文にも台帳にも触らない。** 採る・退けるの中身は
   * 種類ごとの道（本文の書き換え・見送りの記録・承認待ちの片付け）が
   * 既に済ませており、ここはその結末を控えるだけである（6.11.1 の
   * 「3つの形を同じ道へ流さない」を壊さないため）。
   */
  private async rememberDecision(
    scope: RowScope,
    item: ProposalViewItem | ContradictionViewItem,
    /** **`pending` は「戻した」** ——判断そのものを取り消す（6.96.4） */
    status: FindingStatus,
    note = "",
    /**
     * 採った・退けたの数（6.49.7）に入れるか。**矛盾を伏線として登録した
     * ときだけ `false`**——「矛盾ではない」でも「指摘が当たった」でもなく、
     * 意図した違和感だったという別の判断なので、どちらにも数えない
     */
    countAsVerdict = true,
    /** 当てた書き換えの控えを残したか（`FindingDecision.edited`） */
    edited = false
  ): Promise<void> {
    const { work } = scope;
    if (countAsVerdict) {
      await this.countVerdict(
        scope,
        item,
        status === "accepted"
          ? "accepted"
          : status === "dismissed"
            ? "dismissed"
            : "retracted"
      );
    }
    const draft = findingDraftOf(scope.category, item);
    if (!draft) return;
    await recordFindingDecision(work, draft, status, note, item.findingId, edited);
    // **もう片方の画面にも効かせる**（設計書6.96.5）。同じ指摘はシーンメモの
    // 横にも並んでおり、判断してもあちらは本文の保存でしか読み直さない
    await refreshSceneMemoFindings(work.id);
  }

  /**
   * 適用した直しを、元の語へ戻す（設計書6.8.12）。
   *
   * **適用したあとに気が変わることがある**（作者の指摘、2026-08-21）。
   * 直した箇所を1件ずつ元へ戻せるようにする。
   *
   * ## 適用の鏡像にする
   *
   * 置き換える向きが逆なだけで、**通す安全策は同じ**である。
   *
   * - 書き戻す直前に本文を読み直し、**修正案がその行にまだ実在するか**を確かめる
   * - 読み込み時のハッシュと突き合わせてから書く（外で直されていたら中止）
   * - 文字コードと改行はそのまま保つ
   *
   * **作者が手で直したあとなら、戻さない。** 修正案が見つからなければ
   * それは既に別の文になっているということで、機械が判断してよい話ではない。
   *
   * ## ファイルまるごとは戻さない
   *
   * 回復先（`.novelai-recovery/`）には適用前のファイルが残っているが、
   * **まるごと戻すと、そのあと作者が別の箇所へ書いた分まで消える。**
   * 行の中のその1か所だけを戻す。
   */
  private async undoIssue(scope: RowScope, item: ProposalViewItem): Promise<void> {
    if (item.status !== "applied") return;
    const { work } = scope;

    if (item.lineBlock) {
      await runBodyEdit(item.filePath, () => this.writeLineBlock(scope, item, "undo"));
      return;
    }

    // 編集部が校閲中のファイルは、作者も触らない（適用と同じ）
    if (!(await this.confirmNotLocked(item.filePath, work))) return;
    await runBodyEdit(item.filePath, () => this.writeUndo(scope, item));
  }

  /** 当てた1件を本文から戻す（`undoIssue` の続き。読むところから `runBodyEdit` の中で走る） */
  private async writeUndo(scope: RowScope, item: ProposalViewItem): Promise<void> {
    const { work } = scope;
    let file;
    try {
      file = await readTextFile(item.filePath);
    } catch {
      this.markStatus(item, "applied", "本文を読み込めませんでした。");
      return;
    }

    const lines = file.text.split("\n");
    const lineIndex = item.line - 1;
    const lineText = lines[lineIndex];

    // **修正案の文字列だけで探さない**（実機で見つかった不具合、2026-09-06）。
    // 修正案がありふれた語だと、同じ行の**指摘より前**にある関係のない箇所を
    // 書き換えていた。適用側と同じ強さ——前後の文脈込み——で位置を決める
    if (lineText === undefined) {
      this.markStatus(item, "applied", describeUndoFailure("missing"));
      return;
    }
    // 当てた行がほかの所へ動いている。この行番号に来た別の行の、たまたま同じ字を戻さない
    if (
      item.appliedLine !== undefined &&
      lineText !== item.appliedLine &&
      lines.includes(item.appliedLine)
    ) {
      this.markStatus(item, "applied", describeUndoFailure("missing"));
      return;
    }
    // 同じ文の行がほかにもある（作者が同じ文を書き足した・上の行が同じ文になった）。前後の行で決まるときだけ戻す
    if (
      lines.filter((other) => other === item.appliedLine).length > 1 &&
      lineAmongTwins(file.text, lineText, {
        ...(item.appliedBeside ?? { before: "", after: "" }),
        hintLine: item.line,
      }) !== item.line
    ) {
      this.markStatus(
        item,
        "applied",
        "同じ文の行がほかにもあり、どの行を戻せばよいか決められませんでした。本文を直接お直しください。"
      );
      return;
    }
    const located = locateAppliedSuggestion(lineText, item);
    if (located.kind !== "found") {
      this.markStatus(item, "applied", describeUndoFailure(located.kind));
      return;
    }

    const at = located.at;
    lines[lineIndex] =
      lineText.slice(0, at) +
      item.target +
      lineText.slice(at + item.suggestion.length);

    const result = await writeTextFilePreservingFormat(
      item.filePath,
      lines.join("\n"),
      file,
      file.hash
    );
    if (!result.ok) {
      this.markStatus(item, "applied", describeWriteFailure(result));
      offerUtf8ConversionOnEncodingError(result, item.filePath, work.folderPath);
      return;
    }

    // 当てたときと逆向きに写す（当てたときに写した同じ文の指摘が、戻した本文で外れないように）
    const undoneEdit = { at, removed: item.suggestion, inserted: item.target };
    sessionLineEdits.record(item.filePath, item.line, lineText, undoneEdit);
    this.carrySameLineFindings(work, item, file.text.split("\n"), undoneEdit);
    /*
      **戻したあとの行で、指す所を決め直す。** 間に同じ行のほかの直しが入っていると、検知したときの
      行とは違う。決め直さないと、戻した指摘をもう一度当てるときに「書き換えられています」で断る
    */
    const storedId = identitiesOfRow(work.folderPath, scope.category, item)[0];
    const undoneAim = aimAfterUndo(item, lines[lineIndex], at);
    if (storedId !== undefined) item.findingId = storedId;
    if (!item.proposalId) Object.assign(item, carriedAimOf(undoneAim));
    await recordLineEdit(work, item.filePath, {
      textBefore: file.text,
      line: item.line,
      edit: undoneEdit,
      ...(storedId === undefined ? {} : { by: { id: storedId, act: "undone" } }),
    });

    await this.reloadAfterApply(item.filePath);

    // **もう一度適用できる状態に戻す。** 戻したあとで考え直すこともある。
    // 適用の記録は、もう当てにならないので落とす
    item.appliedAt = undefined;
    item.appliedLine = undefined;
    this.markStatus(item, "pending");

    /*
      **置き場の「採った」も取り消す**（設計書6.96.4）。ここを書かないと、
      本文は元へ戻っているのに置き場には「採った」が残り、その指摘は
      シーンメモの横にも提案の一覧にも二度と出てこない。追記しかしない
      作りなので、**打ち消す行を足す**（前の行は書き換えない）。
    */
    await this.rememberDecision(scope, item, "pending", "適用を戻した");
    if (scope.category === "誤字脱字") await noteTypoUndone(work, storedId);

    // 編集者の提案を戻したときは、採ったときと同じく出した編集者の GitHub 名を書き写す
    // （設計書5.7.5.9。git の名前は書かない。名前が分からなければ今までの言い方）
    const editorLogin = item.proposalId
      ? await editorLoginForProposal(work, item.proposalId).catch(() => undefined)
      : undefined;
    await recordEdit(work, {
      actor: "author",
      action: editorLogin
        ? `編集者 ${editorLogin} の提案の反映を戻した`
        : `${scope.category}の反映を戻した`,
      ...(editorLogin ? { editorLogin } : {}),
      file: editHistoryFile(work.folderPath, item.filePath),
      detail: `${item.line}行 「${item.suggestion}」→「${item.target}」`,
    });
    await appendAiActionLog(work, {
      category: "typo",
      action: "reverted",
      file: item.fileName,
      filePath: item.filePath,
      line: item.line,
      target: item.target,
      suggestion: item.suggestion,
    });
  }

  /**
   * 作者が本文を手で書き直したあと、その指摘が解消したかを確かめる
   * （P-23）。
   *
   * 作者の依頼（2026-08-27）：「なおし方を作者が決める系のものは『再チェック』
   * ボタンを追加してください。なおして解消されたか確認したいです」
   * 「誤字脱字の提案パネルでも、違うそうじゃないという提案がきます。
   * 手書きで書き直して解消したか確認したいです」。
   *
   * ## 安い順に確かめる
   *
   * 1. **引用がまだそのまま在るか**を照合する（無料）。在れば直し忘れである
   * 2. 変わっていたら、該当箇所の前後だけを添えてAIに1問だけ聞く
   *
   * 検知をやり直しても分かるが、あちらは作品まるごとを何十チャンクにも
   * 割って走らせる。**1件のために全部を走らせ直すのは高い。**
   *
   * ## 判定は、この1件にしか及ぼさない
   *
   * 解消と分かっても、片付けるのはこの指摘だけである。**似た指摘まで
   * まとめて消さない**——同じ語でも話ごとに事情が違う。
   *
   * ## 矛盾・プロット逸脱も同じ道を通す
   *
   * 作者の依頼（2026-08-27）：「誤字をなおした後、再確認したい」。
   * 矛盾は描画が別（`ContradictionViewItem`）だが、**確かめることは同じ**
   * なので、渡す形（`RecheckItem`）へ寄せてから1本の処理へ入れる。
   */
  private async recheckIssue(
    scope: RowScope,
    row: ProposalViewItem | ContradictionViewItem
  ): Promise<void> {
    if ("original" in row) {
      const item = row;
      // **編集部からの提案には出さない。** あちらは承認・却下という別の
      // 片付け方を持っており、結果を提案の側へ書き戻す必要もある
      if (item.proposalId) return;
      if (!item.original.includes(item.target)) {
        // 断りの文を本文の語としてAIへ送らない（本当の語が分かっていれば、決められない行でも訊ける）
        void vscode.window.showWarningMessage(
          "どの語を指すか決められない指摘のため、再チェックできません。もう一度検知してください。"
        );
        return;
      }
      await this.runRecheck(
        scope,
        item,
        {
          line: item.line,
          original: item.original,
          target: item.target,
          suggestion: item.suggestion,
          reason: [item.reason, item.detail].filter(Boolean).join("："),
        },
        {
          category: "typo",
          target: item.target,
          suggestion: item.suggestion,
        }
      );
      return;
    }

    const contradiction = row;
    await this.runRecheck(
      scope,
      contradiction,
      {
        line: contradiction.line,
        // **引用は1つしか無い。** 矛盾は「行の中のこの語」ではなく
        // 「この場面がこう書かれている」という指摘なので、抜粋がそのまま
        // 問題とされた範囲でもある
        original: contradiction.excerpt,
        target: contradiction.excerpt,
        // **置き換える案が無い。** どちらが正しいかは作者にしか決められない
        suggestion: "",
        reason: describeContradiction(contradiction),
      },
      {
        category: "contradiction",
        target: contradiction.excerpt,
        suggestion: describeContradiction(contradiction),
      }
    );
  }

  /**
   * 1件を確かめる本体（誤字脱字・推敲・表記ゆれ・矛盾・プロット逸脱で共通）。
   *
   * @param target 画面の状態を書き換える先（指摘そのもの）
   * @param item AIへ渡す形。指摘の種類ごとの組み立ては呼び出し側で済ませる
   * @param log 作業記録へ残す中身
   */
  private async runRecheck(
    scope: RowScope,
    target: RecheckTarget,
    item: RecheckItem,
    log: {
      category: "typo" | "contradiction";
      target: string;
      suggestion: string;
    }
  ): Promise<void> {
    // 二重に押されても、1回だけ走らせる
    if (target.busy) return;
    // **作品と分類は、押された行のもの。** AIの答えを待つ間に作者がタブや作品を切り替える
    // ことがあり、画面に出しているほうを見に行くと、別の分類の名前でAIに問い合わせることになる
    const { work, category } = scope;

    // プロンプトは分類共通の1本だが、**割当はいま見ている指摘の分類に従う**。
    // 誤字脱字を無料AIに割り当てた作者が、誤字の再チェックだけ矛盾検知の
    // （有料の）AIで動いては驚く。`log.category` は "typo" | "contradiction" で、
    // そのまま割当のキーになる
    const resolved = this.ai?.resolve(log.category);
    if (!resolved) {
      void vscode.window.showWarningMessage(
        "AIが設定されていません。メニューの「環境設定 → AI → AI設定」から設定してください。"
      );
      return;
    }

    // **手元のAIの宛先が PC の外なら、送る前に確かめる**（設計書6.78の17）。料金の確認は
    // 有料のAIのときだけなので、そちらに任せると無料の手元のAIは素通りする
    if (!(await confirmLocalAiDestination(resolved.provider.id))) return;

    /*
      **作者が［直した］を押した行は、引いた文が残っていても AI に見直させる**
      （作者の選んだ形 2026-12-06「押したときだけ AI に、まだ矛盾しているかを見直させる」）。
      引いた文の外や設定資料の側を直した作者に「本文がまだ変わっていません」と返しても、
      押した意味にならない。照らし直しの灰色は引いた文がもう無いので、今までの道のまま
    */
    const force = target.fixedByAuthor === true;

    // **プロバイダとモデルの組で覚える。** 同じモデル名を持つ別のAIへ
    // 割当が変わったとき、モデル名だけでは切り替わりを見落とす。
    // ［直した］の行（`force`）は鍵を分ける——普通の再チェックで承知したのは
    // 「書き直されていなければ AI は呼ばない」確認なので、それで素通りさせない
    const paidKey = `${resolved.provider.id}:${resolved.model}`;
    const confirmedFor = force ? this.paidConfirmedForForce : this.paidConfirmedFor;
    if (resolved.provider.isPaid && confirmedFor !== paidKey) {
      const ok = await confirmPaidUsage(resolved.provider, {
        actionLabel: "指摘の再チェック",
        remember: { id: force ? "ai.paid.proposalPanelForce" : "ai.paid.proposalPanel" },
        model: resolved.model,
        calls: 1,
        sends: "指摘1件の箇所の前後と、元の指摘",
        more: force
          ? [
              "その1件についてAIへ1回だけ問い合わせます。",
              "（この確認は、このパネルで一度だけです）",
            ]
          : [
              "本文が書き直されていれば、その1件についてAIへ1回だけ問い合わせます。",
              "書き直されていなければ、AIは呼びません。",
              "（この確認は、このパネルで一度だけです）",
            ],
      });
      if (!ok) return;
      if (force) this.paidConfirmedForForce = paidKey;
      else this.paidConfirmedFor = paidKey;
    }

    this.setBusy(target, true);
    try {
      let file;
      try {
        file = await readTextFile(target.filePath);
      } catch {
        this.noteRecheck(target, "本文を読み込めませんでした。");
        return;
      }

      const outcome = await recheckProposal({
        provider: resolved.provider,
        model: resolved.model,
        workFolder: work.folderPath,
        category,
        fileName: target.fileName,
        content: file.text,
        item,
        force,
      });
      await this.applyRecheckOutcome(scope, target, outcome, log);
    } finally {
      // **必ず戻す。** 途中で失敗しても、押せないままの行を残さない
      this.setBusy(target, false);
    }
  }

  /** 再チェックの結果を、画面と記録へ反映する */
  private async applyRecheckOutcome(
    scope: RowScope,
    target: RecheckTarget,
    outcome: RecheckOutcome,
    log: {
      category: "typo" | "contradiction";
      target: string;
      suggestion: string;
    }
  ): Promise<void> {
    const { work } = scope;
    const note = describeRecheckNote(outcome);
    // **AIの答えを待つ間に、ほかの操作が書き先を変えている**ことがある。
    // 記録（失敗・解消・作業記録）の直前に、この作品へ向け直す（0.81.4）
    useLogFile(work.folderPath);

    if (outcome.kind === "unchanged") {
      // ここに来るのは、AIを呼ばずに済んだ場合である（引用がそのまま残って
      // いた）。**直し忘れは、その場で分かるのがいちばん役に立つ**
      this.noteRecheck(target, note);
      void vscode.window.showInformationMessage(
        `${target.fileName} ${target.line}行目は、まだ書き直されていません。`
      );
      return;
    }

    if (outcome.kind === "failed") {
      // **指摘は残す。** 通信の失敗や応答の崩れで、本物の指摘を消さない
      this.noteRecheck(target, note);
      logFailure("指摘の再チェック", {
        ファイル: target.fileName,
        行: String(target.line),
        詳細: outcome.detail ?? outcome.reason,
      });
      void vscode.window.showWarningMessage(
        `再チェックできませんでした：${outcome.reason}`
      );
      return;
    }

    if (outcome.kind === "unresolved") {
      /*
        **灰色の行で「まだ当てはまる」なら、未処理へ戻す**（作者の選んだ形 2026-12-06）。
        作者が押して訊いた答えなので、［直した］の判断も打ち消す（置き場へ「戻した」の行）。
        照らし直しの灰色は引いた文がまだ無いので、次の保存で灰色へ戻らない印を立てる
      */
      const wasGrey = fixedMarkOf(target) !== undefined;
      const byAuthor = target.fixedByAuthor === true;
      if (wasGrey) {
        target.status = "pending";
        target.fixedInText = undefined;
        target.fixedByAuthor = undefined;
        if (!byAuthor) target.fixUndone = true;
      }
      this.noteRecheck(target, note);
      const row = this.bucketAt(scope).contradictions.find((entry) => entry === target);
      if (byAuthor && row) await this.rememberDecision(scope, row, "pending", "", false);
      return;
    }

    // 解消。**一覧から外すのはこの1件だけ**で、本文には何も書かない
    // ［直した］の行は採った率に入れない（置き場には［直した］の覚え書きが残ったままで、
    // 「作者が自分で直した」を「採用」と混ぜない。2026-12-06）
    const countedAlready = target.fixedByAuthor === true;
    target.status = "resolved";
    target.recheckNote = note;
    // 灰色の印を外す（印の無い `resolved` は、再チェックの解消として一覧から外れる）
    target.fixedInText = undefined;
    target.fixedByAuthor = undefined;
    this.postItems();
    notifyDone(
      `解消を確認しました（${target.fileName} ${target.line}行目）。` +
        "一覧から外します。"
    );
    await appendAiActionLog(work, {
      category: log.category,
      action: "resolved",
      file: target.fileName,
      filePath: target.filePath,
      line: target.line,
      target: log.target,
      suggestion: log.suggestion,
    });
    /*
      **手で直して片付いたものは「採った」に数える**（設計書6.49.7）。
      作者が本文を書き直したということは、指摘が当たっていたということで
      ある。矛盾・逸脱は「適用」の道が無いので、数えなければ採った側が
      いつまでも0件になる。
    */
    const row = [...this.bucketAt(scope).items, ...this.bucketAt(scope).contradictions].find(
      (entry) => entry === target
    );
    if (row && !countedAlready) await this.countVerdict(scope, row, "accepted");
  }

  /** 再チェックの結果を書き添える（状態は変えない） */
  private noteRecheck(target: RecheckTarget, note: string): void {
    target.recheckNote = note;
    this.postItems();
  }

  /** 再チェック中かどうかを画面へ伝える */
  private setBusy(target: RecheckTarget, busy: boolean): void {
    target.busy = busy;
    this.postItems();
  }

  /**
   * この語を「今後直さない」として登録する。
   *
   * **方言・口癖は固有名詞の辞書では守れない。** 作者の10作品で測ったところ、
   * 設定資料を抽出して固有名詞113語を渡してもなお「はよ」→「早く」、
   * 「急いどるんやろ？」→「急いでるんやろ？」が出た（2026-08-17）。
   * **作者が名指しで守るしかない。**
   *
   * 登録したうえで、この指摘は無視したものとして畳む。
   */
  private async keepWord(scope: RowScope, item: ProposalViewItem): Promise<void> {
    const { work } = scope;

    // どの語か決められない行の `target` は、本文の語でなく断りの文のことがある
    const problem =
      !item.original.includes(item.target)
        ? "どの語を指すか決められない指摘のため、直さない語に登録できません。もう一度検知してください。"
        : validateKeepWord(item.target);
    if (problem) {
      void vscode.window.showWarningMessage(problem);
      return;
    }

    try {
      const added = await new KeepWordStore(work).add(
        item.target,
        `「${item.suggestion}」への指摘を断った（${item.fileName}）`
      );
      void vscode.window.showInformationMessage(
        added
          ? `「${item.target}」を今後直しません。` +
              "設定/keep_words.json に記録しました。"
          : `「${item.target}」は既に登録されています。`
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error)
      );
      return;
    }

    await recordEdit(work, {
      actor: manualActor(),
      action: "「直さない語」に登録した",
      file: editHistoryFile(work.folderPath, item.filePath),
      detail: item.target,
    });
    await this.dismissIssue(scope, item);
  }

  /**
   * 異字同訓の［この字で通す］（作者の答え 2026-12-06 の B。設計書6.9.4）。
   *
   * その作品では、その組（訓）のその字への提案を今後出さない。控えは
   * `設定/iji_dokun_choices.json`（作者が書いたデータとして扱い、自動で消さない）。
   * **「直さない語」（keep_words.json）には入れない**——あちらは部分一致で誤字脱字・推敲・
   * 表記ゆれにも効いてしまう。
   *
   * 押した指摘と、一覧に残っている同じ組・同じ字の指摘をまとめて畳む（見送りと同じ扱い）。
   */
  private async keepIjiDokunKanji(scope: RowScope, item: ProposalViewItem): Promise<void> {
    if (!item.ijiDokun) return;
    const { work } = scope;
    const { groupId, kanji } = item.ijiDokun;
    const group = ijiDokunGroupById(groupId);
    if (!group) return;

    try {
      const added = await new IjiDokunChoiceStore(work).record({
        group: groupId,
        kanji,
        reading: group.reading,
        decidedAt: localDateKey(),
      });
      void vscode.window.showInformationMessage(
        (added
          ? `この作品では、「${group.reading}」を「${kanji}」で通します。`
          : `「${group.reading}」の「${kanji}」は既に通す字に入っています。`) +
          `設定/${IJI_DOKUN_CHOICES_FILE} に記録しました。`
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error)
      );
      return;
    }

    await recordEdit(work, {
      actor: manualActor(),
      action: "異字同訓で「この字で通す」にした",
      file: editHistoryFile(work.folderPath, item.filePath),
      detail: `${group.reading}：${kanji}`,
    });
    const same = this.bucketAt(scope).items.filter(
      (entry) =>
        entry.ijiDokun?.groupId === groupId &&
        entry.ijiDokun.kanji === kanji &&
        (entry.status === "pending" || entry.status === "failed")
    );
    for (const entry of same) await this.dismissIssue(scope, entry);
  }

  /**
   * 本文を書き換えず、提案として置く（編集者モード）。
   *
   * **作者に届くのは「こう直したい」という申し出だけ。**
   * 採るかどうかは作者が決める。
   */
  private async proposeIssue(
    scope: RowScope,
    item: ProposalViewItem
  ): Promise<void> {
    const { work } = scope;
    // 区切り文字と大文字小文字を揃える（ロックの照合と同じ規則を使う）
    const relative = normalizeFile(
      path.relative(work.folderPath, item.filePath)
    );
    const proposer = (await tryGitUserName(work.folderPath)) ?? "";
    const saved = await savedLineOf(work, item.filePath, item.line, item.original);
    /*
      **同じ語が並ぶ行で、検知のあとに行が変わっていたら送らない**（6.8.9）。送ると、変わったあとの
      行を「届いたときの行」として持つので、作者の側では見分けられず、次の語へ当たる
    */
    if (item.lineAtDetection !== undefined && saved.lineText !== item.lineAtDetection) {
      this.markStatus(item, "failed", LINE_CHANGED_NOTE);
      return;
    }

    try {
      await new ProposalStore(work).propose([
        {
          id: proposalId(relative, item.line, item.target, item.suggestion, item.targetOffset),
          time: new Date().toISOString(),
          proposer,
          file: relative,
          line: item.line,
          original: item.original,
          target: item.target,
          ...(item.targetOffset === undefined ? {} : { targetOffset: item.targetOffset }),
          suggestion: item.suggestion,
          /*
            置き場から開き直した行の理由は分類名だけで、検知の理由は detail にある。
            作者に「誤字脱字」としか届かないと、何を直すのか分からず、どの検査の指摘かも
            見分けられない（core/windowedTarget.ts）
          */
          reason: item.reason === scope.category && item.detail ? item.detail : item.reason,
          category: scope.category,
          ...saved,
        },
      ]);
    } catch (error) {
      this.markStatus(
        item,
        "failed",
        `提案を書き出せませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return;
    }

    this.markStatus(item, "applied", "提案として作者へ送信しました。");
    await recordEdit(work, {
      actor: "editor",
      action: `${scope.category}の修正を提案した`,
      // 名前だけにしない（ほかの章の同じ名前の話と取り違える。0.130.4）
      file: editHistoryFile(work.folderPath, item.filePath),
      detail: `${item.line}行 「${item.target}」→「${item.suggestion}」`,
    });
  }

  /**
   * 編集部が校閲中でないかを確かめる。
   *
   * **中身は `reviewProposals.ts` の `confirmNotUnderReview`**（2026-11-08 に外へ出した）。
   * 校正・メモパネルの［採る］（編集者の提案）も同じ関門を通るので、写しを置かない。
   */
  private async confirmNotLocked(
    filePath: string,
    work: WorkEntry
  ): Promise<boolean> {
    return confirmNotUnderReview(work, filePath);
  }

  /**
   * 設定資料の更新を見送る。見送り＝承認待ちから片付けるので、反映と同じく呼び出し側の処理を
   * 通す。**ここへ来る道が無かったころ**、「見送る」が押しても黙って何も起きなかった（2026-08-28）
   */
  private async dismissUpdate(scope: RowScope, update: RecordUpdateViewItem): Promise<void> {
    if (update.status !== "pending" && update.status !== "failed") return;
    const { dismissRecordUpdate } = this.bucketAt(scope);
    if (!dismissRecordUpdate) {
      this.markStatus(update, "failed", "見送りを実行できませんでした。");
      return;
    }
    const outcome = await dismissRecordUpdate(update.id);
    this.markUpdate(scope, update.id, outcome.ok ? "dismissed" : "failed", outcome.ok ? undefined : outcome.reason);
    // 承認待ちが1件減ったので、メニューの印を数え直してもらう
    if (!outcome.ok) return;
    this.onCountsChanged?.();
    await this.countVerdict(scope, update, "dismissed");
  }

  /** 本文の指摘を見送る */
  private async dismissIssue(scope: RowScope, item: ProposalViewItem): Promise<void> {
    // もう決めた行（当てたすぐあとに届いた見送り・2度押し）には何もしない
    if (!isRemaining(item)) return;
    const { work } = scope;

    /*
      **バックアップとの違いは、見送っても何も記録しない**（設計書6.99.7）。
      誤字脱字の「無視」の記録（`TypoDismissedHistory`）へ入れると、
      誤字脱字の検知が同じ語を二度と指摘しなくなる——関係の無い機能に効く。
    */
    if (item.lineBlock) {
      this.markStatus(item, "dismissed");
      return;
    }

    if (item.proposalId) {
      // **提案を見送ったことは、編集部にも伝わる必要がある**
      try {
        await rejectProposal(
          work,
          item.proposalId,
          editHistoryFile(work.folderPath, item.filePath)
        );
      } catch (error) {
        this.markStatus(item, "failed", error instanceof Error ? error.message : String(error));
        return;
      }
      this.markStatus(item, "dismissed");
      return;
    }
    await new TypoDismissedHistory(work).add([
      dismissKey(item.filePath, item),
    ]);
    this.markStatus(item, "dismissed");
    await appendAiActionLog(work, {
      category: "typo",
      action: "dismissed",
      file: item.fileName,
      filePath: item.filePath,
      line: item.line,
      target: item.target,
      suggestion: item.suggestion,
    });
    await this.rememberDecision(scope, item, "dismissed");
    if (scope.category === "誤字脱字") {
      await noteTypoDecision({
        work,
        id: identitiesOfRow(work.folderPath, scope.category, item)[0],
        decision: "dismissed",
        producer: item.producedBy,
        finding: item,
        source: { filePath: item.filePath },
      });
    }
  }

  /**
   * 行に印を付ける。**番号ではなく行そのものを受け取る**——番号で引き直すと、待つあいだに作者が
   * 別のタブを開いたとき、本文は直ったのに行が未処理のまま残る。
   *
   * **再チェックの `"resolved"` はここを通さない。** 設定資料の更新には無い印なので、両方へ書ける
   * 印だけを受け取る（`resolved` は `applyRecheckOutcome` が直に立てる）
   */
  private markStatus(
    row: ProposalViewItem | RecordUpdateViewItem,
    status: RecordUpdateViewItem["status"],
    detail?: string
  ): void {
    row.status = status;
    row.statusDetail = detail;
    this.postItems();
  }

  /**
   * 設定資料の更新に印を付ける。反映を待つあいだに同じ更新が届き直すと行は差し替わるので、番号
   * （承認待ちのファイルの道で、同じ更新なら同じ）でいまの行を引く
   */
  private markUpdate(
    scope: RowScope,
    id: string,
    status: RecordUpdateViewItem["status"],
    detail?: string
  ): void {
    const row = this.bucketAt(scope).recordUpdates.find((entry) => entry.id === id);
    if (row) this.markStatus(row, status, detail);
  }
}

/**
 * 本文で直されたかを照らす行か（`noteManuscriptEdited`）。
 *
 * - **まだ手を付けていない行**（未処理・当て損ね）と、照らし直しが外した行だけ。
 *   適用・見送り・再チェックの解消は作者の操作の結末なので触らない
 * - 編集部の提案（`proposalId`）は台帳と対になっているので外さない（見送りの
 *   送り返しが届かなくなる）。バックアップとの違い（`lineBlock`）は複数行の
 *   置き換えで、原文の形が違う
 * - 再チェックの最中の行は、その結末を待つ
 */
/** 本文の変化の知らせの番号（`ProposalPanel.fixCheckGenerations`） */
interface FixCheckGenerations {
  all: number;
  files: Map<string, number>;
}

/**
 * 1行を最後に照らし終えたときの控え（`ProposalPanel.fixCheckStamps`）。
 * 行と原文も控えるのは、照らしたあとに行が付け替わったら照らし直すため
 */
interface FixCheckStamp {
  readonly all: number;
  readonly file: number;
  readonly line: number;
  readonly original: string;
}

function isFixCheckTarget(row: ProposalViewItem): boolean {
  if (row.busy || row.proposalId || row.lineBlock) return false;
  // パネルの書き換えで原文が消えた行は、作者が直したのではない（6.96.5）
  if (row.originalBrokenByApply) return false;
  // 作者が灰色を［元に戻す］した行は、作者の判断を照らし直しで覆さない（2026-12-06）
  if (row.fixUndone) return false;
  // **印でなく状態で分ける。** 外した行へ校正・メモパネルの［直す］が届くと、
  // ［適用］の道が「当て損ね」に戻す（印は立ったまま）。印で分けると、その行は
  // 二度と照らされず、赤い行のまま残りの件数に数えられ続ける
  if (row.status === "resolved") return row.fixedInText === true;
  return row.status === "pending" || row.status === "failed";
}

/**
 * 本文で直されたかを照らす矛盾・逸脱の行か（作者の知らせ 2026-12-06。設計書6.96.5）。
 *
 * - 未処理の行と、照らし直しが灰色にした行だけ。見送り・再チェックの解消・作者の［直した］は
 *   作者の操作の結末なので触らない（実装ルール2）
 * - 本文の行を持たない行（場所の資料を開く行）と、場所の位置関係の機械照合の行は外す。
 *   引いているのは資料の関係で、本文の引用ではない
 * - 単話プロットの判定（`ep:`）は本文でなく単話プロットを引くので外す
 * - 再チェックの最中の行は、その結末を待つ
 */
function isContradictionFixCheckTarget(row: ContradictionViewItem): boolean {
  if (row.busy || row.recordLink || isLocationCheckRow(row)) return false;
  if (row.id.startsWith("ep:")) return false;
  if (row.fixUndone || row.fixedByAuthor) return false;
  if (row.status === "resolved") return row.fixedInText === true;
  return row.status === "pending";
}

/**
 * 並べる前に、引いた文が本文に在ると確かめてある行か。
 *
 * 矛盾（`c:`）と逸脱（`d:`）は検知の段で引用を本文と照らして落としている
 * （`contradictionValidation`・`deviationValidation` の `excerpt_not_found`）。置き場から
 * 戻した行（`findingId`）は開くときの探し直し（`locateFindings`）を通っている。
 * それ以外（事実の照合など）は、照らし直しで一度は在ったと分かるまで灰色にしない
 */
function quoteCheckedAtDetection(row: ContradictionViewItem): boolean {
  return (
    row.findingId !== undefined || row.id.startsWith("c:") || row.id.startsWith("d:")
  );
}

/**
 * 書けない字で止めたときは、パネルの状態欄の文に加えて、［UTF-8 に変換する］の知らせを出す
 * （作者の指示 2026-11-09「知らせる時は、原稿の文字コード変換を案内してください」。状態欄にはボタンを置けない）
 */
function offerUtf8ConversionOnEncodingError(
  result: Extract<WriteTextFileResult, { ok: false }>,
  filePath: string,
  workFolder: string | undefined
): void {
  if (result.reason !== "encoding_error") return;
  offerUtf8Conversion(describeWriteFailure(result), filePath, { workFolder });
}

function describeWriteFailure(
  result: Extract<WriteTextFileResult, { ok: false }>
): string {
  switch (result.reason) {
    case "modified_externally":
      return "本文が読み込み後に変更されています。もう一度検知をやり直してください。";
    case "conflict_markers":
      return "本文にGitの競合マーカーが含まれているため、適用できません。";
    case "unsaved_changes":
      return "エディターに未保存の変更があります。保存してから適用してください。";
    case "encoding_error":
      // 文字コード変換の案内を添える（作者の指示 2026-11-09）。ボタンは失敗を受けた所が別の知らせで出す
      return `この文字コードで表現できない文字が含まれているため、適用できません。${asSentence(result.detail)}${UTF8_CONVERT_HINT}`;
    case "path_conflict":
      return (
        "保存先が競合しました。" + (result.detail ? `（${result.detail}）` : "")
      );
    default:
      return "適用に失敗しました。";
  }
}

/** バックアップとの違いの種類（行を足す・消す・置き換える）を短く言う */
function describeBlockKind(localLines: number, backupLines: number): string {
  if (localLines === 0) return `バックアップにだけある${backupLines}行を足します`;
  if (backupLines === 0) return `手元にだけある${localLines}行を消します`;
  return `手元の${localLines}行を、バックアップの${backupLines}行に置き換えます`;
}

/**
 * 「戻す」で位置が決まらなかったときの言葉（設計書6.8.12）。
 *
 * **理由ごとに、作者が次にすることが違う。** 書き換えられた行は手で直す
 * しかないが、同じ文が2度ある行は「どちらか分からない」だけなので、
 * そう伝える。
 */
function describeUndoFailure(kind: "missing" | "ambiguous" | "broken"): string {
  switch (kind) {
    case "ambiguous":
      return (
        "この行には同じ文が複数あり、どこを戻せばよいか決められませんでした。" +
        "本文を直接お直しください。"
      );
    case "broken":
      return "指摘の位置を特定できませんでした。";
    default:
      return (
        "この行はそのあと書き換えられているため、戻せませんでした。" +
        "本文を直接お直しください。"
      );
  }
}

function memoKey(scope: RowScope, finding: PointedFinding): string {
  return JSON.stringify([path.normalizeForComparison(scope.work.folderPath), scope.category, finding.id]);
}

/** 行の指す所の指紋。矛盾・逸脱は、引いた文と左右の中身で見る */
function rowAimOf(row: ProposalViewItem | ContradictionViewItem): string {
  return "original" in row
    ? aimKeyOf(row)
    : JSON.stringify([row.filePath, row.line, row.excerpt, row.settingSays, row.textSays]);
}

/** 押した行が並びに無く、何もしなかったことを知らせる。**押したのに無反応、を作らない** */
function notifyRowGone(item?: ProposalViewItem): void {
  const what = item
    ? item.suggestion
      ? `「${item.target}」→「${item.suggestion}」`
      : `「${item.original}」への指摘`
    : "押した指摘";
  void vscode.window.showWarningMessage(
    `${what}は、一覧が新しい検知の結果に替わって見当たらないため、何もしませんでした。いまの一覧を確認して、もう一度お試しください。`
  );
}

/** 作ったパネルの数（順番待ちの鎖をパネルごとに分ける） */
let panelCount = 0;

/**
 * 提案として置くときの、保存してある本文のその行（台帳の `lineText`）と、その行より上の
 * メモでない行の数（確かめ用の `bodyLineAt`・移す用の `bodyLine`。その作品のメモの印で数える）。
 * 設計書6.96.5。
 *
 * 読めない・その行に原文が無い（検知のあとで本文が変わった）ときは、どれも持たせない——違う文を
 * 持たせると、採る側がその文の行を探しに行く。ほかの決まり（同じ文の行が話に2つ以上なら
 * `bodyLine` だけ持たせない・メモの印が読めないときは数を2つとも持たせない）は core の
 * `arrivalLineOf`（手で書く提案・モバイル版と同じ）。持たせなければ今までどおり行番号で照らす
 */
async function savedLineOf(
  work: WorkEntry,
  filePath: string,
  line: number,
  original: string
): Promise<{ lineText?: string; bodyLine?: number; bodyLineAt?: number }> {
  let text: string;
  try {
    text = (await readTextFile(filePath)).text;
  } catch {
    return {};
  }
  const lineText = text.split("\n")[line - 1];
  if (lineText === undefined || original === "" || !lineText.includes(original)) return {};
  return arrivalLineOf(text, line, await readMemoMarkers(work).catch(() => undefined));
}

/**
 * 別の作品の結果が届いたときの知らせの文（作者の裁定 2026-10-17）。
 *
 * **作品名と機能名を出す。** どの作品のどの検知が終わったかが分からないと、
 * ［表示する］を押すかどうか決められない。校正・メモパネルに並ぶ種類
 * （`findingCategoryOf`）は作者が走らせた検知なので「〜の検知が終わりました」、
 * それ以外（設定資料の更新・編集部からの提案など）は「届きました」と言う。
 * 件数は一覧に残った数（`IncomingCount.remaining`）——完了の知らせと同じ数え方。
 */
export function arrivalNoticeText(
  workTitle: string,
  category: string,
  remaining: number
): string {
  if (findingCategoryOf(category) === undefined) {
    return `「${workTitle}」の${category}が届きました（${remaining}件）`;
  }
  // 推敲と異字同訓は「検知」ではない（提案）ので、機能の名前のまま言う
  const feature =
    category === "推敲" || category === "異字同訓" ? category : `${category}の検知`;
  return `「${workTitle}」の${feature}が終わりました（${remaining}件）`;
}

/**
 * ボタンの言葉を、文の中で使える形にする。
 *
 * 「登録」「反映する」「回収済みにする」が混ざるので、**文の側で活用させる。**
 * ボタンの言葉をそのまま文へ埋めると「反映するました」になる。
 */
export function conjugate(label: string, tail: "します" | "しました"): string {
  return label.endsWith("する") ? label.slice(0, -2) + tail : label + tail;
}

/**
 * 移し先を選んでいない移す案か（0.102.4。設計書6.5.12）。
 *
 * 画面の選び（`moveTo:` の鍵）も既定の移し先（名指しできた案）も無ければ、
 * 反映しても `destinationFromKeys` が「移し先を選んでください」で断る。
 * ［まとめて適用］はこれを反映へ回さず、失敗と分けて数える。
 * 「外すだけ」（`moveTo:-`）は選んだものとして扱う。
 */
export function isMoveDestinationUnchosen(
  item: Pick<RecordUpdateViewItem, "moveChoice">,
  dropKeys: readonly string[] | undefined
): boolean {
  if (!item.moveChoice || item.moveChoice.selected) return false;
  return !(dropKeys ?? []).some((key) => key.startsWith(MOVE_DESTINATION_KEY_PREFIX));
}

/**
 * 再チェックした時刻（HH:mm）。
 *
 * **いつ確かめたのかが要る。** 作者は本文を何度も直すので、時刻が無いと
 * 補足に出ている結果が「さっき直す前のもの」なのか分からない。
 * 日付までは出さない——同じ日に何度も押す使い方が前提である。
 */
function clockLabel(now = new Date()): string {
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * 再チェックの結果を、補足に添える一文へ変える（P-23）。
 *
 * **誤字脱字も矛盾も、同じ言い方にする。** 指摘の種類ごとに文を書き分けると、
 * 言い回しを直したときに片方だけが直る。
 */
function describeRecheckNote(
  outcome: RecheckOutcome,
  at = clockLabel()
): string {
  switch (outcome.kind) {
    case "unchanged":
      return `再チェック（${at}）：本文がまだ変わっていません（同じ文のままです）。`;
    case "failed":
      return `再チェック（${at}）：${outcome.reason}`;
    case "unresolved":
      return `再チェック（${at}）：まだ当てはまります。${outcome.reason}`.trim();
    case "resolved":
      return `再チェック（${at}）：解消を確認しました。${outcome.reason}`.trim();
  }
}

/**
 * 矛盾・プロット逸脱の中身を、1つの文にまとめる（再チェックでAIへ渡す）。
 *
 * **見出しは持ち回りのものを使う。** 矛盾は「設定では／本文では」、
 * プロット逸脱は「プロットでは／この話では」で言葉が違う。ここを決め打ちに
 * すると、逸脱の指摘が「設定では」と読める文でAIへ届く。
 *
 * 補足（逸脱の行範囲など）は、あれば後ろへ添える。
 */
function describeContradiction(item: ContradictionViewItem): string {
  // 組み方は core に1つだけ（外から指摘を置く道も同じ文で残す）
  return describeComparison({
    leftLabel: item.leftLabel,
    left: item.settingSays,
    rightLabel: item.rightLabel,
    right: item.textSays,
    note: item.note,
  });
}

/**
 * 画面に並ぶ1件を、数日残す形へ写す（設計書6.96）。
 *
 * **残さないものは `undefined` を返す。** 何を残さないかと、その理由は
 * `core/findingSource.ts` の表が持つ。
 *
 * ## 記録するときと、判断を足すときで同じものを通す
 *
 * 指摘の番号は中身から決まる（`findingIdOf`）。適用したあとに別の形で
 * 組み直すと**同じ指摘に別の番号が付き、採った記録がどこにも効かない**。
 */
/**
 * 画面に並ぶ1件の、**置き場での番号**（設計書6.96.4）。
 *
 * 画面の番号（`id`）は検知が付けた `チャンク:行:並び` で、置き場の番号
 * （`f…`）とは別物である。**同じ指摘かどうかを見分けるのは、いつもこちら。**
 *
 * **2つ返ることがある。** 置き場から戻した行は残っていた番号を持ち、
 * 検知の結果は中身から作り直した番号を名乗る。番号の作り方をあとから
 * 変えると、しばらくは同じ指摘が2通りの番号で呼ばれる——どちらで呼ばれても
 * 同じものと分かるように、両方を出す。残さない種類（設定資料の更新など）は
 * 空になる。
 */
/** 編集部の提案を入れる分類（命令で並べるときも、台帳から戻すときも同じ段へ） */
const EDITOR_PROPOSALS_CATEGORY = "編集者からの提案";

/** 提案のファイルは作品フォルダーからの相対パス。開くには作品の場所と繋ぐ */
function resolveProposalFiles(
  work: WorkEntry,
  items: readonly ProposalViewItem[]
): ProposalViewItem[] {
  return items.map((item) => ({
    ...item,
    filePath: path.isAbsolute(item.filePath)
      ? item.filePath
      : path.join(work.folderPath, item.filePath),
  }));
}

function identitiesOfRow(
  workFolder: string,
  category: string,
  item: ProposalViewItem | ContradictionViewItem
): string[] {
  const identities: string[] = [];
  if (item.findingId) identities.push(item.findingId);
  const draft = findingDraftOf(category, item);
  if (draft) {
    const recomputed = findingIdOf(workFolder, draft);
    if (!identities.includes(recomputed)) identities.push(recomputed);
  }
  return identities;
}

function findingDraftOf(
  category: string,
  item: ProposalViewItem | ContradictionViewItem
): FindingDraft | undefined {
  const kind = findingCategoryOf(category);
  if (!kind) return undefined;

  // 誤字脱字の形は `original` を、矛盾の形は `excerpt` を持つ
  if ("original" in item) {
    /*
      **編集部からの提案は残さない**（設計書5.6.1.1）。あれは
      `proposals.jsonl` に既に永続しており、採った・見送ったの記録も
      そちらへ書き戻す。ここでもう1つ置き場を持つと、2つの記録が
      食い違ったときにどちらが正しいのか決められない。
    */
    if (item.proposalId) return undefined;
    return {
      filePath: item.filePath,
      line: item.line,
      original: item.original,
      target: item.target,
      targetOffset: item.targetOffset,
      lineAtDetection: item.lineAtDetection,
      suggestion: item.suggestion,
      // **`reason` は種類の一語しか入っていない**（冗長・係り受けなど）。
      // 説明があれば添える（画面に出ているものと同じ材料にする）
      message: [item.reason, item.detail].filter(Boolean).join("："),
      category: kind,
      label: category,
      // 出したAI（設計書6.49.7）。置き場から戻して採ったときにも数えられるように
      producer: item.producedBy,
    };
  }

  /*
    **本文の行を持たない行は残さない**（設計書6.93.9 の順6）。置き場は本文の位置で
    並べる校正・メモパネルが読むので、場所の資料（JSON）を指す行が混ざると、
    本文に無い所を指す指摘になる。照合は台帳から毎回作り直せるので、残さなくても
    失うものが無い
  */
  if (item.recordLink) return undefined;
  /*
    **番号の材料は core の1か所で組む**（`contradictionFindingDraft`）。矛盾検知（事実の照合）は
    パネルへ渡す前に同じ関数で番号を作り、退けた指摘を判定へ送らない（設計書6.88.8）
  */
  const draft = contradictionFindingDraft(category, {
    filePath: item.filePath,
    line: item.line,
    excerpt: item.excerpt,
    message: describeContradiction(item),
    /*
      **左右を分けたまま残す**（設計書6.88.9）。見出しは分類ごとに違い
      （「設定では／本文では」と「プロットでは／この話では」）、組み上がった
      1文からは割り戻せない——本文に「／」が現れると割れ方が狂う。
    */
    compared: {
      leftLabel: item.leftLabel,
      left: item.settingSays,
      rightLabel: item.rightLabel,
      right: item.textSays,
      note: item.note,
    },
    fact: item.fact,
  });
  return draft && { ...draft, producer: item.producedBy };
}

/**
 * 採った・退けたの記録（設計書6.49.7）で、その1件を指す番号。
 *
 * **本文の指摘は、置き場の番号と同じものを使う**（`identitiesOfRow` の先頭）。
 * 置き場から戻した指摘と検知し直した指摘が同じ番号になるので、
 * 採ってから戻したときに正しく打ち消せる。
 *
 * 伏線の候補（設定資料の更新と同じ形）は置き場の番号を持たないので、
 * 中身から作る。画面の番号（`f:チャンク:並び`）は並びに依り、
 * 同じ候補を2回検知すると別の番号になるので使わない。
 */
function verdictSubjectOf(
  workFolder: string,
  category: string,
  row: ProposalViewItem | ContradictionViewItem | RecordUpdateViewItem
): string | undefined {
  if ("changes" in row) {
    return recordVerdictSubject(category, row.name, row.changes);
  }
  return identitiesOfRow(workFolder, category, row)[0];
}

/** 伏線の短い名に使う長さ。一覧の見出しになるので、長いと折り返す */
const FORESHADOW_LABEL_MAX = 20;

/**
 * 矛盾の1件から、伏線の短い名を決める（設計書6.35.4）。
 *
 * **本文の側を採る。** 伏線になりうるのは「設定と違うことが書かれている」
 * その記述のほうであって、設定に書いてある値ではない。
 * 本文の側が空なら引用へ落ちる（引用は検証済みで必ず入っている）。
 */
function foreshadowLabelOf(item: ContradictionViewItem): string {
  const source = item.textSays.trim() || item.excerpt.trim();
  if (!source) return "矛盾から登録した伏線";
  return source.length > FORESHADOW_LABEL_MAX
    ? `${source.slice(0, FORESHADOW_LABEL_MAX)}…`
    : source;
}

/**
 * 単話プロットと本文の照合（P-28）の1件に添える注記。
 *
 * **札（種別）ごとに、作者が見る場所を言う。**
 *   - 出来事の欠落：本文に場面が無いので、飛び先が話の先頭であることを断る
 *   - 主筋の改変（1.3）：場面はあるが、結果・決断が箇条書きと違う。
 *     「どちらが正しい」とは言わない（箇条書きのほうが古いこともある）
 *   - 順序の食い違い：入れ替わった相手の場面が分かっていれば、その場所
 */
function episodePlotContrastNote(finding: {
  kind: string;
  excerpt: string | null;
  swappedExcerpt?: string | null;
  swappedLine?: number | null;
}): string {
  if (finding.excerpt === null) {
    return finding.kind === "主筋の改変"
      ? "逆になった場面は示されていません（飛び先は話の先頭です）"
      : "本文には見当たりません（飛び先は話の先頭です）";
  }
  if (finding.swappedExcerpt) {
    return `相手の場面（${finding.swappedLine ?? "?"}行目）：${finding.swappedExcerpt}`;
  }
  if (finding.kind === "主筋の改変") {
    return "場面はありますが、結果や決断が箇条書きと逆になっています";
  }
  return "";
}

// 「まだ手を付けていないか」の判定は `core/proposalBuckets.ts` にある
// （分類ごとの件数を数えるのにも使うため、VS Codeに依らない側へ置いた）

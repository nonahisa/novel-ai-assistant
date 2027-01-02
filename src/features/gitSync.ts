import * as vscode from "vscode";
import { DRIVE_WORK_GIT_SKIP, driveWorkGitRefusal } from "../core/driveDestination";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
// 場所の比べ方は `paths` の1か所に任せる（2026-09-23。以前はこのファイルの
// 末尾に同じ正規化の写しがあり、`process.platform` を素で読んでいた）
import { normalizeForComparison } from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { WorkRegistry } from "../core/workRegistry";
import { bodyChangePaths } from "../core/manuscriptChangePaths";
import { isPendingInboxPath } from "../core/outboxInbox";
import { countPendingInboxRecords } from "./importOutboxInbox";
import {
  changedFilesBetween,
  fastForwardKeepingEdits,
  fetchRemote,
  headCommit,
  describeAutoCrlfRisk,
  pullFastForward,
  readAutoCrlf,
  rewritesLineEndings,
  push,
  createSyncStatusBatch,
  readRepoRoot,
  readSyncStatus,
  runGit,
  type DivergenceConflicts,
  type GitCommandRunner,
  type GitSyncStatus,
  type SyncStatusBatch,
} from "../core/git";
import { classifyConflicts, readDivergenceConflicts } from "../core/divergenceScan";
import { listFileNames } from "../core/conflictFile";
import {
  countTrackableFiles,
  describeNetworkFailure,
  hasCommitIdentity,
} from "../core/gitSetup";
import {
  logFailure,
  logStep,
  showLog,
  useLogFile,
} from "../core/logger";
import { buildSyncTarget, describeCompanions } from "../core/syncTarget";
import { findMissingWorksAt, noticeMissingWorks } from "./missingWorksNotice";
import { isPostingLedgerPath } from "../core/postingStoryShift";
import { isWorkFolderPresent } from "../core/workFolderPresence";

/**
 * 受け取るだけの口で、GitHub で変わったファイルを手元でも直していたときの答え（受け取りの呼び出し側が出す）。
 * 記録を増やさない口なので、合わせるのは「保存・同期」に任せる。機械の記録だけが重なったときは、
 * 作者が直したファイルの名前としては出さない
 */
export function describeReceiveOverlap(files: readonly string[]): string {
  const classified = classifyConflicts(files);
  const authored = [...classified.manuscripts, ...classified.settings];
  if (authored.length > 0 && authored.every(isPostingLedgerPath)) {
    return `投稿の記録を2台の話の並びに合わせる必要があるため、GitHub からは受信しませんでした。「${saveAndSyncLabel()}」を押すと合わせます。`;
  }
  // ファイルの一覧が空なのは、調べられなかったとき。そのときは記録だけとは言わない
  if (files.length > 0 && authored.length === 0) {
    return (
      "自動で書かれる記録（字数や編集の履歴など）が、もう1台とこのパソコンの両方で変わっているため、GitHub からは受信しませんでした。" +
      `「${saveAndSyncLabel()}」を押すと合わせます。`
    );
  }
  return (
    "GitHub で変わったファイルを、このパソコンでも直しているため" +
    (authored.length > 0 ? `（${listFileNames(authored)}）` : "") +
    `、GitHub からは受信しませんでした。「${saveAndSyncLabel()}」を押すと、2台の直しを合わせます。`
  );
}

/** 作品のフォルダーが見つからず、受け取らなかったときの答え（受け取りの呼び出し側が出す） */
const MISSING_WORKS_RECEIVE_SKIP =
  "同じリポジトリに、フォルダーが見つからない作品があるため、GitHub からは受信しませんでした。";
import { rescueEditorGitignore } from "./editorGitignoreRescue";
import { withProgress } from "../views/progress";
import { isEditorMode } from "../core/actorContext";
import { canRunProcesses } from "../core/runtime";
import { globalFetchTroubleMemory } from "./fetchTroubleMemory";
import { globalPushRejections } from "./pushRejectionMemory";
import { checkDeletionBeforeSend, commitAllAsking, forgetSentDeletions } from "./massDeletionAsk";
import { parkStrandedDraft } from "./strandedDraftNotice";
import { workLearningAfterPush } from "./workLearningHooks";
import { describeTooLargeToSend, findLargeFilesToSend } from "../core/gitLargeFiles";
import { indexLockedText, noReasonText } from "../core/gitFailureReason";
import { worksTouchedByPaths } from "../core/syncAllPlan";
import {
  IGNORE_LARGE_FILES_LABEL,
  ignoreLargeFiles,
  stopIfTooLargeToRecord,
} from "./largeFilesIgnore";

// ツリーのバッジ用は core/gitSyncStatusText.ts へ切り出した。
// このファイルは静的importするだけでNode専用（node:child_process）を
// 巻き込むため、そちらを import しているファイルまで巻き込む（設計書5.8.5）
export {
  describeSyncBadge,
  describeSyncTooltip,
} from "../core/gitSyncStatusText";
import {
  alignToRepository,
  canSaveAndSync,
  describeSyncStatusBar,
  divergenceLine,
  isStaleRead,
  isWarning,
  rootKey,
} from "../core/gitSyncStatusText";
// 判定は core へ移した（2026-10-05）。ここから読んでいる所のために出し直す
export { isWarning } from "../core/gitSyncStatusText";
import {
  buildGitSyncMenuEntries,
  CHOOSE_TEXT_TO_KEEP,
  describeStoppedByConflict,
  describeSyncMenuChecking,
  describeSyncMenuStatus,
  gitSyncLogEntry,
  gitSyncMenuTitle,
} from "../core/gitSyncMenuText";
import { showLoadingPicker } from "../views/loadingPicker";
import {
  conflictFixHint,
  describeIgnoredCollision,
  IDENTITY_MISSING_HINT,
  PULL_INTERRUPTED,
  SAVE_AND_SYNC_COMMAND,
  saveAndSyncLabel,
} from "../core/syncEntryNames";
import type { ReceiveOutcome } from "./gitSyncStub";
import { cancelItem } from "../views/dialogs";
import {
  canRecordChanges,
  nextSetupStep,
  recordChanges,
  runSetupStep,
} from "./gitOnboarding";
import { confirmRun, notifyDone, whenNoticePicked } from "../views/notify";
import { FolderWatchHub } from "./folderWatchHub";
import { readAutoResendSettings } from "./autoResend";
import { isUnderFolder } from "../core/folderWatchMatch";

/**
 * 取りに行ける作品か。
 *
 * Gitを使わずに書いている作品や、リモートを設定していない作品では
 * `git fetch` は必ず失敗する。**直しようのない失敗を毎回ログへ残すと、
 * 本当の失敗が埋もれる。** 作者は進み具合を見るためにログを開く。
 *
 * `no_upstream`（`push -u` がまだ）は取りに行ってよい。
 * リモート自体はあるので、他の環境の分を取得できる。
 */
/** 「記録してから取り込む」のボタン文言。文と揃えるため、ここだけが持つ */
export const RECORD_THEN_PULL = "記録してから取り込む";

/**
 * 未記録の変更があって取り込めなかったときの知らせ（設計書5.5.18）。
 *
 * **止めているのは、書きかけを巻き込まないため**である。取り込みは
 * 作業中のファイルを別の環境の版で上書きしうるので、gitは未記録の
 * 変更があると先へ進まない。ここまでは今までどおり。
 *
 * **その場で記録できるようにする**（作者の指摘「もう少し手軽に
 * できないですか」2026-09-10）。記録は**手元に残るだけで、外へは出ない**
 * ——送信は別の操作なので、押しても書きかけがGitHubへ上がることはない。
 * 「すべて同期」は前から同じ順（記録 → 取り込み → 送信）で動いており、
 * **単独の「取り込む」だけが行き止まりになっていた。**
 *
 * 文だけを純粋関数にしてあるのは、画面を出さずに言い回しを試験できるように
 * するためである（`gitSync.test.ts`）。
 */
export function describeDirtyPull(title: string, autoResend: boolean): string {
  return (
    `「${title}」に未記録の変更があるため取り込みませんでした。` +
    "書きかけの原稿を守るためです。" +
    `「${RECORD_THEN_PULL}」を押すと、いまの状態をこのパソコンの履歴へ残してから` +
    "取り込みます" +
    // **送り直しが入っていれば、記録した分は数分のうちに送られる**（2026-10-11）。
    // 記録は「送っていない記録」になり、取り込んだあとは相手より遅れてもいない
    // ので、`autoResend` が拾う。「送りません」と書くと事実と違う
    (autoResend
      ? "（記録した変更は、取り込んだあと数分以内に自動でGitHubへ送信します）。"
      : "（記録はこのパソコンにだけ残り、GitHubへは送信しません）。")
  );
}

/**
 * 記録の前に早送りを試した結果（設計書5.5.18）。
 *
 * 画面に出す文言は呼び出し側が決める。**ここは「何が起きたか」だけを返す**
 * ——知らせ方（ステータスバーか、止めて問うか）は場面で変わるためである。
 */
export type PreRecordPull =
  /** 早送りで取り込めた。分岐は生まれていない */
  | { kind: "pulled"; behind: number }
  /** GitHub で変わったファイルを、手元でも記録せずに直している。**何も書き換えていない** */
  | { kind: "overlapped"; files: string[] }
  /** 手元で同期から外してあるファイルが上書きされる。**何も書き換えていない。記録へも合流へも進まない** */
  | { kind: "ignored_files"; files: string[] }
  /** 取り込んだら、食い違ったままのファイルがあった（別の git が割り込んだときの最後の守り） */
  | { kind: "conflicted" }
  /** 早送りが途中で切れた。git がまだ書き換えているかもしれないので、**記録へも合流へも進まない** */
  | { kind: "interrupted"; detail: string }
  /** 早送りを試したが通らなかった。従来の道（記録 → 取り込み）へ落とす */
  | { kind: "fast_forward_failed"; detail: string }
  /** 既に分かれている。記録してもしなくても合流になる */
  | { kind: "diverged"; behind: number; ahead: number }
  /** 遅れていない、または追跡していない。することが無い */
  | { kind: "skipped" };

/**
 * 未記録の変更を記録する**前に**、早送りで取り込めるなら取り込む。
 *
 * **分岐は、遅れている側が先にコミットした瞬間に生まれる。**
 * 「取り込む前の自動保存」を先に走らせると、21件遅れていただけの置き場が
 * その1件で「25件先・21件遅れ」になり、合流で衝突を1件ずつ選ぶことになる
 * （2026-09-11、作者のノートPC）。**早送りできるうちに取り込めば、
 * 分岐そのものが生まれない。**
 *
 * `status` は呼び出し側が渡す。ahead/behind は fetch のあとでないと
 * 当てにならないので、**取りに行くかどうかの判断は呼び出し側に置き**、
 * 同じ操作の中で二度 fetch しないようにしている。
 *
 * **「すべて同期」（`syncAllWorks.ts`）も記録 → 取り込みの順で動いており、
 * 同じ穴がある。** そちらも同じ関数を呼ぶ（`syncAllWorks.ts` の `runPlan`。写しを作らない）。
 */
export async function pullBeforeRecording(
  root: string,
  status: GitSyncStatus,
  run: GitCommandRunner
): Promise<PreRecordPull> {
  // 残っていると、この早送りのあとに git が古い書きかけを原稿へ当て直す
  await parkStrandedDraft(root, run);
  if (status.kind !== "tracked" || status.behind === 0) {
    return { kind: "skipped" };
  }
  // 既に分かれているなら、早送りは必ず失敗する。試すだけ回線を使う
  if (status.ahead > 0) {
    return { kind: "diverged", behind: status.behind, ahead: status.ahead };
  }

  const result = await fastForwardKeepingEdits(root, run);
  if (result.ok) return { kind: "pulled", behind: status.behind };
  if (result.failure.kind === "conflicted") return { kind: "conflicted" };
  if (
    result.failure.kind === "overlapped" ||
    result.failure.kind === "interrupted" ||
    result.failure.kind === "ignored_files"
  ) {
    return result.failure;
  }

  // 食い違ったままのファイルがあるなら、従来の道（記録 → 取り込み）へ落とさない。
  // `git add -A` が競合マーカーごと記録してしまう（CLAUDE.md「作者の原稿を壊さない」）
  const after = await readSyncStatus(root, run);
  if (after.kind === "tracked" && after.unmerged > 0) {
    return { kind: "conflicted" };
  }

  return {
    kind: "fast_forward_failed",
    detail:
      result.failure.kind === "failed"
        ? result.failure.detail
        : "取り込めませんでした（取り込みの途中で、両方に変更ができました）",
  };
}

export function canFetch(status: GitSyncStatus): boolean {
  return (
    status.kind === "tracked" ||
    status.kind === "no_upstream" ||
    status.kind === "detached"
  );
}

/**
 * GitHub同期の見張り（設計書5.5.1）。
 *
 * 競合は「二人の意見がぶつかった」のではなく「同期を忘れて二重に書いた」
 * 事故なので、正しい対応は解決ではなく**予防**である。
 * 分岐が起きるのは「pullせずに書き始めた瞬間」なので、書く前に気づかせる。
 *
 * **自動で走るのは fetch だけ**（取得のみでローカルを変更しない）。
 * 取り込みと送信は必ず作者がボタンを押したときに実行する。
 * 自動pullは執筆中の原稿を巻き込みうるし、自動pushは書きかけの文章を
 * 外部へ送ってしまう。どちらも取り消しにくい。
 *
 * **例外が1つある——記録済みで送れていない分の送り直し**（作者の裁定、
 * 2026-10-01。`autoResend.ts`）。送るのは作者が一度「送る」と決めて
 * 記録まで済ませた分だけで、書きかけ（未記録）は出ていかない。
 * 取り込みと合流は、いまも作者が押したときだけである。
 */

/** 自動fetchの最小間隔の既定値（分） */
const DEFAULT_AUTO_FETCH_INTERVAL_MINUTES = 10;

/**
 * これ以上のファイルが一度に入れ替わったら、資料の作り直しを勧める。
 *
 * 1〜2件なら作者は今そのファイルを取り込んだところで分かっている。
 * 毎回勧めると、読まずに閉じる癖がついて意味を失う。
 */
const FILE_CHANGE_NOTICE_THRESHOLD = 5;

/**
 * 作品フォルダーの変化を見てから、状態を作り直すまでの待ち（設計書6.15.1）。
 *
 * **続けて保存しても1回にまとめる。** 原稿エディタは保存のたびに書くので、
 * 1文字ごとに `git status` を走らせると、書いている最中に負荷がかかる。
 */
const FOLDER_REFRESH_DEBOUNCE_MS = 2000;

/** 確かめ中の札の文（`setChecking`） */
export const SYNC_CHECKING_STATUS_TEXT = "$(sync~spin) 同期を確かめています…";

/** 確かめている間、警告の札の後ろに添える文（警告は隠さない） */
export const SYNC_CHECKING_SUFFIX = "（確かめています…）";

/** 確かめ中の札を出すまで待つ時間。すぐ終わる点検で札をちらつかせない */
export const SYNC_CHECKING_SHOW_DELAY_MS = 1000;

/**
 * 兄弟の新しい読みに負けた作品を、その場で読み直す回数の上限（2026-10-15）。
 *
 * 負けるのは「後から始めた兄弟の読みが先に返った」ときだけなので、ふつうは
 * 1回で揃う。保存が続いて負け続けるときは、置き場ごとの待ちへ回す
 * （その場で重ねると git が並ぶ）。
 */
const MAX_STALE_REREADS = 2;

/**
 * その変化で「送っていないもの」の数が変わりうるか（設計書6.15.1）。
 *
 * **記録と統計は保存のたびに書かれる。** そこで作り直しを回すと、
 * 作り直しが自分でログを書いて自分を起こす堂々巡りになる。
 * `.git/` の中もgit自身が書き換えるので見ない。
 */
export function affectsSyncStatus(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return !/(^|\/)(\.git|\.aiwriter\/logs|\.aiwriter\/stats)(\/|$)/.test(
    normalized
  );
}

export interface GitSyncOptions {
  /** テスト用。実際のgit実行を差し替える */
  run?: GitCommandRunner;
  /**
   * 作品フォルダーの見張りを分け合う先（残課題 C2、0.84.4）。製品では
   * `extension.ts` が共有の1つを渡す。省くと自前の1つを持つ（試験用）
   */
  folderWatchHub?: FolderWatchHub;
  /**
   * git でそろえない作品か（送り先が Google ドライブの作品。設計書5.10.9）。真なら取り込み・
   * 受け取り・送信をせず、未取得の知らせも出さない（1つの作品で GitHub と併用しない）
   */
  isGitDisabled?: (work: WorkEntry) => boolean;
}

/**
 * 一巡（`refreshAll`・`refreshFolderGroup`・`refreshRoot` の兄弟のループ）の
 * あいだだけ使う入れ物。置き場ぜんぶの読みと、一巡で共有する読みの番号
 * （`GitSyncMonitor.startRefreshBatch` の理由）。
 */
export interface RefreshBatch {
  reads: SyncStatusBatch;
  sequence: number;
}

/**
 * 設定資料の見張りを、取り込みのあいだ止める（設計書5.5.18）。
 *
 * 作者の指摘（2026-09-10）：「同期時、設定資料の変更で再読み込みを
 * ポップアップさせていませんか？」。**gitが書いたファイルも外部変更として
 * 拾ってしまう**ので、取り込むたびに「拡張機能の外で変更されました」が出る。
 * 誰が書いたかは監視の側からは分からないので、**こちらが書いている間だけ
 * 黙らせる**。返ってくる関数を呼ぶと再開する。
 */
export type SettingsWatchPause = (work?: WorkEntry) => () => void;

/** まとめた「ファイルが更新されました」の1件ぶん */
export interface FileChangeNotice {
  work: WorkEntry;
  files: string[];
}

export class GitSyncMonitor implements vscode.Disposable {
  private readonly statuses = new Map<string, GitSyncStatus>();
  private readonly lastFetchAt = new Map<string, number>();
  /** 未取得を知らせた作品。同じ通知を何度も出さない */
  private readonly notified = new Set<string>();
  private readonly statusBar: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  /** 直前に見たHEAD。Gitの操作でファイルが入れ替わったのを見つけるのに使う */
  private readonly lastHead = new Map<string, string>();
  private readonly filesChanged = new vscode.EventEmitter<{
    work: WorkEntry;
    files: string[];
  }>();

  /**
   * 分かれている置き場の、机上の衝突判定の控え。
   *
   * **一覧を描くたびに `merge-tree` を走らせない。** 書庫では1つの置き場に
   * 11作品が入っており、作品ごとに走らせると描き直しが目に見えて遅くなる
   * （5.5.17で同じ失敗をしている）。ahead/behind と上流が変わるまで使い回す。
   */
  private readonly conflictCache = new Map<
    string,
    { key: string; conflicts?: DivergenceConflicts }
  >();

  /** 取り込みのあいだ、設定資料の見張りを止める仕掛け（設計書5.5.18） */
  private settingsPause: SettingsWatchPause | undefined;

  /**
   * 作品フォルダーの見張りの受け取り口（設計書6.15.1）。作品ごとに1つずつ持つ。
   *
   * **置き場全体を1本で見張れない。** 作品フォルダーはワークスペースに
   * 入っていないことがあり、そのときワークスペース基準の見張りは何も拾わない。
   *
   * 見張りそのものは `FolderWatchHub` が作品フォルダーごとに1本だけ張り、
   * 本文・設定資料の見張りと分け合う（残課題 C2、0.84.4）。
   */
  private readonly folderWatchers = new Map<string, vscode.Disposable>();
  private readonly folderWatchHub: FolderWatchHub;
  private readonly ownsFolderWatchHub: boolean;

  /**
   * 作り直しを待っているタイマー。**置き場ごとに1本**（設計書6.15.1）。
   *
   * 0.74.1 では作品ごとに1本持っていたが、書庫（1つの置き場に複数の作品）
   * では印が変わらなかった。**`dirty` は `git status` が置き場ぜんぶを
   * 数えた値**なので、同じ置き場の作品はみな同じ数を持つ。しかも
   * ステータスバーは `gitSyncStatusText.ts` の `uniqueByRoot` で
   * **置き場ごとに最初に来る作品の状態だけ**を使う。末尾の作品だけ
   * 作り直しても、表示が見ているのは古いままの先頭の作品になる。
   */
  private readonly folderRefreshTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  /**
   * いま状態を作り直している作品。
   *
   * 取り込みや送信の最中にもファイルは入れ替わるので、見張りが同じ作品の
   * 作り直しを重ねて走らせないための印。重なりそうなら待ち直す。
   */
  private readonly refreshing = new Set<string>();

  /** 登録されたばかりで、まだ状態を読んでいない作品（`readNewWorks`） */
  private readonly newWorks = new Set<string>();
  private newWorksTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * 数え直しの通し番号と、受け取った読みの番号（設計書6.15.1。2026-10-05）。
   *
   * **始めた順に返るとは限らない。** 記録の途中で始まった読みが、記録の
   * あとの読みより遅れて返ると、古い数が画面を上書きする。作品ごとと
   * 置き場ごとの両方で見る——兄弟の作品の新しい読みが、置き場ぜんぶの数を
   * すでに揃えているためである（`alignToRepository`）。
   */
  private readSequence = 0;
  private readonly acceptedByWork = new Map<string, number>();
  private readonly acceptedByRoot = new Map<string, number>();

  /**
   * すべて同期のあいだ、ファイル更新の知らせをためる場所。
   *
   * **置き場ごとに出すと、11作品ぶん同じ問いが並ぶ。** ためて最後に1回出す
   */
  private fileNotices: FileChangeNotice[] | undefined;

  /** 状態が変わったとき。ツリーの作り直しに使う */
  readonly onDidChange = this.changed.event;

  private readonly repositoryChanged = new vscode.EventEmitter<void>();
  /**
   * 置き場の中身が git で入れ替わったかもしれないとき（2026-10-30、母艦のレビュー）。
   * `extension.ts` がメニューの印（承認待ちの件数など）を全部数え直すのに使う。
   * `onDidChange` は状態を読むたびに起きるので、印の数え直しには使わない
   */
  readonly onDidChangeRepositoryContents = this.repositoryChanged.event;

  /** `GitSyncMonitorLike.notifyRepositoryChanged` の説明 */
  notifyRepositoryChanged(): void {
    this.repositoryChanged.fire();
  }

  /**
   * Gitの操作（pull / checkout / merge）でファイルが入れ替わったとき。
   * 走査結果と用語の索引を作り直すのに使う（設計書5.5.8）。
   */
  readonly onDidChangeFiles = this.filesChanged.event;

  constructor(
    private readonly registry: WorkRegistry,
    private readonly options: GitSyncOptions = {}
  ) {
    this.ownsFolderWatchHub = !options.folderWatchHub;
    this.folderWatchHub = options.folderWatchHub ?? new FolderWatchHub();

    // 設計書は「エディタ上部に警告バーを常時表示」としているが、
    // 拡張機能からエディタ上部へバーを出すAPIは無い。
    // 通知は消えてしまうので、消えずに残る場所としてステータスバーを使う
    // （進捗表示を通知からステータスバーへ移したのと同じ理由）。
    this.statusBar = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      101
    );
    // **押したら「保存・同期」と同じ流れにする**（作者の判断 2026-11-01）。
    // 以前は手当ての要る置き場の一覧（作品ごとの「同期」の入口）を出していたが、
    // 同期の入口を1つにまとめたので、ここも同じ1つへ渡す。状態を見て要る段だけを
    // 進めるので、選ばせる一覧は要らない
    this.statusBar.command = {
      title: saveAndSyncLabel(),
      command: SAVE_AND_SYNC_COMMAND,
    };
    this.disposables.push(this.statusBar);

    // 本文を開いた時点で、その作品の状態を確かめる。
    // 「書き始める前」に気づかせるのが目的なので、開いた瞬間に見る
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (!editor) return;
        const work = this.findWork(editor.document.uri.fsPath);
        if (!work) return;
        void this.refresh(work, { fetch: true, notify: true });
      })
    );

    // **窓に焦点が戻ったら、GitHub の新しい分を取りに行く**（作者の依頼 2026-11-30
    // 「拡張機能版も同じ動作が可能にしてください」。モバイル版とそろえた。設計書5.5）。
    // 取りに行くだけで取り込まない（`fetchOnFocus`）
    this.disposables.push(
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) void this.fetchOnFocus();
      })
    );

    // **保存しただけでも印を更新する**（設計書6.15.1。実機確認 2026-09-21）。
    // 以前の契機は起動時・同期の操作のあと・エディタの切り替えだけだった。
    // 自前の原稿エディタはWebViewで、保存は `workspace.fs.writeFile` なので
    // `onDidSaveTextDocument` も `onDidChangeActiveTextEditor` も飛ばない。
    // その結果、1文字書いて保存しても「未記録 N」は次に起動するまで増えず、
    // 「送っていないものがあれば出しっぱなし」という約束が守れていなかった。
    this.syncFolderWatchers();
    this.disposables.push(
      this.registry.onDidChange(() => this.readNewWorks(this.syncFolderWatchers()))
    );
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    for (const watcher of this.folderWatchers.values()) watcher.dispose();
    this.folderWatchers.clear();
    if (this.ownsFolderWatchHub) this.folderWatchHub.dispose();
    for (const timer of this.folderRefreshTimers.values()) clearTimeout(timer);
    this.folderRefreshTimers.clear();
    if (this.newWorksTimer) clearTimeout(this.newWorksTimer);
    if (this.checkingTimer) clearTimeout(this.checkingTimer);
    this.changed.dispose();
    this.filesChanged.dispose();
    this.repositoryChanged.dispose();
    this.checkingChanged.dispose();
  }

  /**
   * 登録されている作品に合わせて、フォルダーの見張りを増減させる。
   *
   * 見張りは `FolderWatchHub` が張る（`workFolderWatch.ts` と同じ1本を
   * 分け合う）。以前の glob は `**` と `/` と `*` を続けた「下のすべて」で、
   * ハブは根の下のものしか配らないので、条件は「すべて受け取る」でよい。
   *
   * @returns 新しく見張り始めた作品の ID
   */
  private syncFolderWatchers(): string[] {
    const added: string[] = [];
    const wanted = new Map(
      this.registry
        .list()
        .map((work) => [path.normalizeForComparison(work.folderPath), work])
    );
    // **待ちのタイマーはここで消さない。** 置き場ごとに1本なので、
    // 登録を外した作品のために消すと、同じ置き場の他の作品の待ちまで
    // 止めてしまう。タイマーが切れたときに登録簿から取り直すので、
    // 外れた作品は自然に対象から落ちる
    for (const [key, watcher] of this.folderWatchers) {
      if (wanted.has(key)) continue;
      watcher.dispose();
      this.folderWatchers.delete(key);
    }
    for (const [key, work] of wanted) {
      if (this.folderWatchers.has(key)) continue;
      // 見張りを張れない環境では、ハブが何も配らない。これまでどおりの
      // 契機（起動時・同期後・エディタの切り替え）だけで動く。印が遅れる
      // だけで壊れはしない
      const subscription = this.folderWatchHub.subscribe({
        root: work.folderPath,
        accepts: (filePath) => isUnderFolder(work.folderPath, filePath),
        onEvent: (_kind, _uri, filePath) => {
          if (!affectsSyncStatus(filePath)) return;
          this.scheduleFolderRefresh(work.id);
        },
      });
      this.folderWatchers.set(key, subscription);
      added.push(work.id);
    }
    return added;
  }

  /**
   * あとから登録した作品の状態を、1度だけ読む（1.37.1）。
   *
   * 起動の点検（`refreshAll`・`runStartupHandoff`）は、そのとき登録済みの作品しか見ない。
   * 読まないと、次にファイルが変わるまで控えが空のまま残り、原稿エディターの右端が
   * ［保存・同期］にならず、一覧の印も出ない（2026-12-30、ノートPCの画面テストで毎回）。
   *
   * まとめて登録したときに git が並ばないよう、1本の待ちにためて順に読む。手元だけで読む
   */
  private readNewWorks(workIds: readonly string[]): void {
    if (workIds.length === 0) return;
    for (const id of workIds) this.newWorks.add(id);
    if (this.newWorksTimer) clearTimeout(this.newWorksTimer);
    this.newWorksTimer = setTimeout(() => {
      this.newWorksTimer = undefined;
      const ids = [...this.newWorks];
      this.newWorks.clear();
      void (async () => {
        const batch = this.startRefreshBatch();
        for (const id of ids) {
          // 待つ間に登録を外した・もう読めている作品は読まない
          const work = this.registry.get(id);
          if (!work || this.statuses.has(id)) continue;
          await this.refresh(work, { fetch: false, notify: false }, batch);
        }
      })().catch((error: unknown) =>
        logFailure("登録した作品の同期の状態の読み込み", {
          詳細: error instanceof Error ? error.message : String(error),
        })
      );
    }, FOLDER_REFRESH_DEBOUNCE_MS);
  }

  /**
   * ファイルの変化を受けて、少し待ってから状態を作り直す。
   *
   * **待ちは置き場ごとに1本**（`folderRefreshTimers` の理由）。書庫では
   * 同じ置き場の作品が続けて保存されるので、作品ごとに待つとgitを
   * 何本も同時に起こすことになる。
   */
  private scheduleFolderRefresh(workId: string): void {
    // 登録簿から取り直す。題や場所が変わっていれば新しいほうで見る
    const work = this.registry.get(workId);
    if (!work) return;
    const key = this.refreshGroupKey(work);
    const waiting = this.folderRefreshTimers.get(key);
    if (waiting) clearTimeout(waiting);
    this.folderRefreshTimers.set(
      key,
      setTimeout(() => {
        this.folderRefreshTimers.delete(key);
        void this.refreshFolderGroup(key, workId);
      }, FOLDER_REFRESH_DEBOUNCE_MS)
    );
  }

  /**
   * 同じ置き場の作品を、まとめて作り直す（設計書6.15.1）。
   *
   * **順に待ちながら回す。** 書庫には11作品が入ることがあり、まとめて
   * `git status` を起こすと、書いている最中にgitが何本も並ぶ。
   * `updateStatusBar` は `refresh` の中で呼ばれるので、ここでは触らない。
   */
  private async refreshFolderGroup(key: string, workId: string): Promise<void> {
    const works = this.worksInRefreshGroup(key, workId);
    const first = works[0];
    if (!first) return;
    // 取り込みや送信の最中なら重ねず、もう一度待ち直す。
    // **この見張りはネットへ出ないし、知らせも出さない**——
    // 印が変わるだけなので、作者の操作を邪魔しない
    // **git を書き換える操作（記録・取り込み・送信）の最中も待ち直す**
    // （2026-10-05）。途中の状態を数えても、操作の終わりに置き場ぜんぶを
    // 数え直す（`refreshRoot`）ので無駄になるうえ、古い数が残る元になる
    if (
      this.operating > 0 ||
      works.some((work) => this.refreshing.has(work.id))
    ) {
      this.scheduleFolderRefresh(first.id);
      return;
    }
    // 同じ置き場の作品なので、置き場ぜんぶの読みを一巡のあいだ使い回す
    const batch = this.startRefreshBatch();
    for (const work of works) {
      await this.refresh(work, { fetch: false, notify: false }, batch);
    }
  }

  /**
   * 一巡ぶんの使い回し（2026-10-29 の測定）。**番号は一巡で1つ**にする。
   *
   * 使い回す置き場ぜんぶの数は、一巡の**最初の作品を読んだ時点**のもの。
   * 作品ごとに新しい番号を取ると、「番号は3作品目の開始、中身は1作品目の
   * 開始」になり、途中で割り込んだ新しい読み（記録のあとの数え直しなど）に
   * 番号で勝って古い数を書いてしまう（2026-10-05「未記録9」と同じ形）。
   * 一巡の作品がみな同じ番号を持てば、割り込んだ読みに負け、負けた作品は
   * 使い回しなしで読み直す（`rereadAfterSiblingWon`）。
   * 同じ番号どうしは負けにならない（`isStaleRead` は「より大きい」で比べる）。
   */
  private startRefreshBatch(): RefreshBatch {
    return { reads: createSyncStatusBatch(), sequence: ++this.readSequence };
  }

  /**
   * その作品の待ちをまとめる鍵。**置き場の根**を使う。
   *
   * 根は `uniqueByRoot`（表示側）が使っている鍵と同じものなので、
   * これで揃えれば「表示が見ている作品」も必ず作り直される。
   * **まだ状態が無い作品**（起動直後）は根が分からないので、作品
   * フォルダーを鍵にしておく。あとで状態が付けば根で揃う。
   */
  private refreshGroupKey(work: WorkEntry): string {
    const status = this.statuses.get(work.id);
    if (status && "root" in status) return normalizeForComparison(status.root);
    return normalizeForComparison(work.folderPath);
  }

  /** その鍵の置き場に属する、登録済みの作品 */
  private worksInRefreshGroup(key: string, workId: string): WorkEntry[] {
    const works = this.registry.list().filter((work) => {
      const status = this.statuses.get(work.id);
      // **状態があるなら、根がいちばん確かである。** 置き場の中に
      // 別の置き場が入れ子になっていても取り違えない
      if (status && "root" in status) {
        return normalizeForComparison(status.root) === key;
      }
      // まだ状態が無い作品は、その置き場の下にあれば仲間とみなす
      return (
        normalizeForComparison(work.folderPath) === key ||
        path.isPathInside(key, work.folderPath)
      );
    });
    if (works.length > 0) return works;
    // 置き場がまだ分からない段階。変わった作品だけを見る
    const work = this.registry.get(workId);
    return work ? [work] : [];
  }

  statusFor(workId: string): GitSyncStatus | undefined {
    return this.statuses.get(workId);
  }

  /** 確かめ中の札を出しているか（`setChecking`。書庫の見出しも同じ印を見る） */
  private checkingShown = false;
  private checkingTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly checkingChanged = new vscode.EventEmitter<void>();
  /**
   * 確かめ中の札を出した・下ろしたとき（書庫の見出しの描き直しに使う）。
   *
   * **`onDidChange` とは分ける。** `onDidChange` の受け手の1つ（未送信の印の付け直し
   * `refreshUnsentMark`）は、状態がまだ無いと「送り残しなし」と読んで印を消す。
   * 点検の最中に撃つと、前回の「送らずに閉じた」印を消してしまう
   */
  readonly onDidChangeChecking = this.checkingChanged.event;

  /**
   * 開いたときの点検が走っているあいだ、札に「確かめています」を出す（`extension.ts`）。
   *
   * **少し待ってから出す。** 同期を使わない作者では点検がすぐ終わるので、出すと
   * 起動のたびに札が一瞬ちらつく。待つ間に終われば何も出さない。
   * 点検の順序・排他（`isSyncBusy`・`whileOperating`）には関わらない。表示だけ
   */
  setChecking(checking: boolean): void {
    if (this.checkingTimer) {
      clearTimeout(this.checkingTimer);
      this.checkingTimer = undefined;
    }
    if (checking) {
      if (this.checkingShown) return;
      this.checkingTimer = setTimeout(() => {
        this.checkingTimer = undefined;
        this.checkingShown = true;
        this.updateStatusBar();
        this.checkingChanged.fire();
      }, SYNC_CHECKING_SHOW_DELAY_MS);
      return;
    }
    if (!this.checkingShown) return;
    this.checkingShown = false;
    this.updateStatusBar();
    this.checkingChanged.fire();
  }

  /** 確かめ中の札を出しているか */
  isChecking(): boolean {
    return this.checkingShown;
  }

  /**
   * 登録済みの作品を、外から見えるようにする。
   *
   * **同じ置き場に何作品入っているかを数えるのに要る**（設計書5.7.9）。
   * 登録簿そのものを渡すと、この層の外から書き換えられてしまう。
   */
  knownWorks(): WorkEntry[] {
    return this.registry.list();
  }

  /** 起動時に全作品を一度確かめる */
  async refreshAll(options: { fetch: boolean }): Promise<void> {
    // 書庫では、置き場ぜんぶの数（status 全体・remote・枝・上流・rev-list 全体）を
    // 作品の数だけ読み直していた（2026-10-29 の測定）。一巡のあいだ使い回す
    const batch = this.startRefreshBatch();
    for (const work of this.registry.list()) {
      await this.refresh(work, { fetch: options.fetch, notify: false }, batch);
    }
  }

  /**
   * 1作品の状態を更新する。
   *
   * `fetch` を立てても、間隔を空けずに何度も取りには行かない。
   * エディタを切り替えるたびにネットワークへ出ると、
   * 回線の遅い環境で操作が重くなる。
   */
  async refresh(
    work: WorkEntry,
    options: { fetch: boolean; notify: boolean },
    /** 内部用。一巡の使い回し（`startRefreshBatch`）。外からは渡さない */
    batch?: RefreshBatch
  ): Promise<GitSyncStatus> {
    // **走行中の印を立てる**（設計書6.15.1）。フォルダーの見張りは、
    // 取り込みの最中に入れ替わるファイルでも起きるので、重ならないよう
    // 見張り側がこの印を見て待ち直す
    this.refreshing.add(work.id);
    // 番号は**読み始める前に**取る。返ってきた順ではなく始めた順で新旧を決める。
    // 一巡の中なら、一巡を始めたときの番号（使い回す数を読み始めた時点）
    const sequence = batch?.sequence ?? ++this.readSequence;
    try {
      return await this.runRefresh(work, options, sequence, 0, batch);
    } finally {
      this.refreshing.delete(work.id);
    }
  }

  /**
   * その作品と、同じ置き場の作品をみな数え直す（設計書6.15.1。2026-10-05）。
   *
   * **git を書き換える操作（記録・取り込み・送信・合流）の終わりと、
   * 「状態を確認」はこれを使う。** 1作品だけ数え直すと、兄弟の作品の
   * 「その作品のぶん」（一覧の印）が古いまま残る。置き場ぜんぶの数は
   * `refresh` が兄弟へ写すので、ステータスバーは1作品の読みでも揃う。
   *
   * 押した作品だけ `options` どおり（取りに行く・知らせる）に読み、
   * 兄弟は手元だけで読む（同じ置き場を二度取りに行かない）。
   */
  async refreshRoot(
    work: WorkEntry,
    options: { fetch: boolean; notify: boolean }
  ): Promise<GitSyncStatus> {
    const status = await this.refresh(work, options);
    const key = this.refreshGroupKey(work);
    // 兄弟は置き場ぜんぶの読みを使い回す。**押した作品の読み（取り寄せつき）の
    // あとに作る**——取り寄せ前の読みを使い回さないため
    const batch = this.startRefreshBatch();
    for (const sibling of this.worksInRefreshGroup(key, work.id)) {
      if (sibling.id === work.id) continue;
      await this.refresh(sibling, { fetch: false, notify: false }, batch);
    }
    return this.statuses.get(work.id) ?? status;
  }

  /**
   * git を書き換える操作のあいだ、見張りの数え直しと自動の送り直しを
   * 控えさせる（`isOperating`）。取り込み・送信は自前で数えており、
   * 「変更を記録」（`gitOnboarding.ts` の `recordChanges`）はこれで囲む。
   */
  async whileOperating<T>(operation: () => Promise<T>): Promise<T> {
    this.operating += 1;
    try {
      return await operation();
    } finally {
      this.operating -= 1;
    }
  }

  private async runRefresh(
    work: WorkEntry,
    options: { fetch: boolean; notify: boolean },
    sequence: number,
    staleRetries = 0,
    batch?: RefreshBatch
  ): Promise<GitSyncStatus> {
    // **取りに行く前に、取りに行ける作品かを確かめる。**
    // Gitを使わずに書いている作品でもfetchを試みていたため、
    // 起動のたびに「fatal: not a git repository」が失敗として記録されていた。
    // 作者は進み具合を見るためにログを開くので、
    // 直しようのない失敗が混ざると、本当の失敗が埋もれる。
    // この確認はローカルのgitに聞くだけでネットワークには出ない
    let status = await readSyncStatus(work.folderPath, this.options.run, batch?.reads);

    if (
      options.fetch &&
      canFetch(status) &&
      this.shouldAutoFetch(work)
    ) {
      this.lastFetchAt.set(work.id, Date.now());
      const result = await fetchRemote(work.folderPath, this.options.run);
      if (!result.ok) {
        // オフラインでの執筆は普通にあるので、失敗しても通知しない。
        // ただし黙って消すと原因にたどり着けないためログには残す
        // **記録の直前に書き先を向ける**（0.43.3 と同じ）。向けないと
        // 出力チャンネル止まりで、VS Code を閉じると消える
        useLogFile(work.folderPath);
        logFailure("Gitのfetchに失敗", {
          作品: work.title,
          詳細: result.detail ?? "（詳細なし）",
        });
        // **編集者モードでは、作者が連携を解除した／置き場が消えた見込みだけ知らせる**
        // （設計書5.7.5.4。作者の決定 2026-11-07）。見分けは GitHub の API で行い、
        // 作品ごとに10分に1回まで・同じ作品で1回だけ。数え直しを API の返事で待たせない
        if (isEditorMode()) {
          const run = this.options.run;
          void import("./editorFetchTrouble.js")
            .then((trouble) => trouble.noticeAutoFetchFailure(work, run ? { run } : {}))
            .catch((error: unknown) => {
              useLogFile(work.folderPath);
              logFailure("自動の取りに行きの失敗の見分け", {
                作品: work.title,
                詳細: error instanceof Error ? error.message : String(error),
              });
            });
        }
      } else if (isEditorMode()) {
        // 届いたら忘れる。次にまた届かなくなったら、また知らせる
        void globalFetchTroubleMemory.clear(work.id);
      }
      // 取り込んだぶんを反映するので読み直す。**一巡で覚えた取り寄せ前の
      // 読みは捨てる**（上流の位置が変わり、遅れの数が古くなる）
      if ("root" in status) batch?.reads.forget(status.root);
      status = await readSyncStatus(work.folderPath, this.options.run, batch?.reads);
    }

    // **分かれているなら、同じ箇所の衝突が何件あるかまで数える**（設計書5.5.18）。
    // 「分かれています」だけでは、身構えるべきか作者に分からない
    status = await this.withConflicts(status);

    // **後から始めた読みが先に受け取られていれば、この読みは捨てる**
    // （2026-10-05、作者の報告「未記録９がふえました」）。記録の途中の数が
    // 記録のあとの数を上書きしないようにする
    const key = "root" in status ? rootKey(status.root) : undefined;
    if (isStaleRead(this.acceptedByWork.get(work.id), sequence)) {
      // 同じ作品のもっと新しい読みが入っている。その作品のぶんも新しいので捨ててよい
      return this.statuses.get(work.id) ?? status;
    }
    if (key !== undefined && isStaleRead(this.acceptedByRoot.get(key), sequence)) {
      // **兄弟の新しい読みに負けたときは、捨てたうえで読み直す**（2026-10-15）。
      // 置き場ぜんぶの数は兄弟の読みから `alignSiblings` で揃っているが、
      // この作品のぶん（`…Here`）はどこからも入らない。捨てるだけだと
      // 「ステータスバーは未記録 1、一覧のこの作品の行だけ印なし」が残った
      // （画面テスト librarySyncRecord の1件目がノートPCで落ちた形）。
      //
      // 兄弟の読みの `git status` から作品ごとに振り分けることはしない。
      // パスを自分で切り分けることになり（日本語のパスは引用符で囲まれ、
      // 改名は2つのパスを持つ。`readWorkingTree` の理由と同じ）、
      // コミットの数（`aheadHere`・`behindHere`）はそこから出せない。
      // 新しい番号で git に読ませるほうが確かである
      return this.rereadAfterSiblingWon(work, status, staleRetries);
    }
    this.acceptedByWork.set(work.id, sequence);
    if (key !== undefined) this.acceptedByRoot.set(key, sequence);

    this.statuses.set(work.id, status);
    this.alignSiblings(work, status);
    this.updateStatusBar();
    this.changed.fire();

    await this.detectGitFileChanges(work, status);
    if (options.notify) this.notifyIfBehind(work, status);
    return status;
  }

  /**
   * 兄弟の新しい読みに負けて捨てた作品を、新しい番号で読み直す（2026-10-15）。
   *
   * **読み直しは手元だけ・知らせなし。** 取りに行くのも知らせるのも、
   * 捨てた読み（または兄弟の読み）が済ませている。
   *
   * **読み直しも、さらに後の兄弟の読みに負けることがある**（書庫で保存が
   * 続くとき）。その場で何度も重ねると git が並ぶので、回数に上限を置き、
   * 超えたら置き場ごとの待ち（`scheduleFolderRefresh`）へ回す。待ちが切れれば
   * 同じ置き場の作品を順に読むので、作品のぶんはそこで揃う。
   */
  private async rereadAfterSiblingWon(
    work: WorkEntry,
    discarded: GitSyncStatus,
    staleRetries: number
  ): Promise<GitSyncStatus> {
    if (staleRetries >= MAX_STALE_REREADS) {
      this.scheduleFolderRefresh(work.id);
      return this.statuses.get(work.id) ?? discarded;
    }
    return this.runRefresh(
      work,
      { fetch: false, notify: false },
      ++this.readSequence,
      staleRetries + 1
    );
  }

  /**
   * 同じ置き場の兄弟の控えへ、置き場ぜんぶの数を写す（2026-10-05）。
   *
   * ステータスバー（`uniqueByRoot`）・押したときの候補（`listSyncTargets`）・
   * 「送らずに閉じた」印（`summarizeUnsent`）は、どれも置き場ごとに
   * **1作品の控えだけ**を見る。1作品だけ数え直して兄弟を古いまま残すと、
   * 古い兄弟が代表になり「git status は0件なのに未記録 9」が出た。
   * 写すのはここ1か所にして、見る側を1つずつ直さない。
   */
  private alignSiblings(work: WorkEntry, fresh: GitSyncStatus): void {
    if (!("root" in fresh)) return;
    for (const [id, old] of this.statuses) {
      if (id === work.id) continue;
      const aligned = alignToRepository(old, fresh);
      if (aligned !== old) this.statuses.set(id, aligned);
    }
  }

  /**
   * 分かれている置き場に、同じ箇所の衝突の件数を添える（設計書5.5.18）。
   *
   * **`merge-tree` はローカルだけで完結する**ので、ネットワークには出ない。
   * 落ちたら黙って件数無しにする——これは表示のための数字であって、
   * 取れないことは同期を止める理由にならない（古いgitには `--write-tree` が無い）。
   */
  private async withConflicts(status: GitSyncStatus): Promise<GitSyncStatus> {
    if (status.kind !== "tracked") return status;
    if (status.ahead === 0 || status.behind === 0) {
      this.conflictCache.delete(status.root);
      return status;
    }

    const key = `${status.upstream}|${status.ahead}|${status.behind}`;
    const cached = this.conflictCache.get(status.root);
    if (cached?.key === key) {
      return cached.conflicts
        ? { ...status, conflicts: cached.conflicts }
        : status;
    }

    const conflicts = await readDivergenceConflicts(
      status.root,
      status.upstream,
      this.options.run ?? runGit
    );
    this.conflictCache.set(status.root, { key, conflicts });
    return conflicts ? { ...status, conflicts } : status;
  }

  /**
   * 設定資料の見張りを止める仕掛けを受け取る（設計書5.5.18）。
   *
   * **組み立ての順番の都合で、あとから渡す。** 見張りは登録簿より後に
   * 作られるので、この見張り役の作成時にはまだ存在しない。
   */
  setSettingsPause(pause: SettingsWatchPause | undefined): void {
    this.settingsPause = pause;
  }

  /**
   * ファイル更新の知らせを、終わるまでためる（設計書5.5.18）。
   *
   * 返ってきた関数を呼ぶと、**まとめて1回だけ**出す。
   */
  beginBatchedFileNotices(): () => Promise<void> {
    this.fileNotices = [];
    return async () => {
      const batch = this.fileNotices ?? [];
      this.fileNotices = undefined;
      await showBatchedFileChanges(batch);
    };
  }

  /**
   * Gitの操作でファイルが入れ替わったかを見る（設計書5.5.8）。
   *
   * 拡張機能からの取り込みだけでなく、**別のGitクライアントでの
   * pull / checkout / merge も拾う。** 作者は出先でスマートフォンから
   * 操作することもあるので、こちらの操作だけを見ていては足りない。
   *
   * 何が変わったかはgitに聞く。全ファイルのハッシュを取り直すより速く、
   * 削除・改名も正確に分かる。
   */
  private async detectGitFileChanges(
    work: WorkEntry,
    status: GitSyncStatus
  ): Promise<void> {
    if (status.kind === "git_missing" || status.kind === "not_a_repo") return;

    const head = await headCommit(work.folderPath, this.options.run);
    if (!head) return;

    const previous = this.lastHead.get(work.id);
    this.lastHead.set(work.id, head);
    // 初回は比較相手がいない。ここで通知すると起動のたびに出てしまう
    if (!previous || previous === head) return;

    const changed = await changedFilesBetween(
      work.folderPath,
      previous,
      head,
      this.options.run
    );
    /*
      **本文だけを数える**（作者の実機報告、2026-09-15。設計書5.5.8）。
      それまでは `git diff` の全ファイルを数えており、**執筆量の記録
      （`.aiwriter/stats/`）まで「本文」と呼んでいた**——何も触っていないのに
      「13作品で本文が更新されました（合計169件）」と出る原因のひとつ。

      この知らせは「抽出をやり直すと増えた内容を取り込める」と続くので、
      **本文が増えたときにだけ意味がある。**
    */
    /*
      **出先の原稿箱が届いたら知らせる**（設計書6.115「GitHub 経由」）。本文の数え方とは
      別に見る——箱は本文ではないが、作者が待っているものである。自動では取り込まない
      （本文を書き換えるので、押すのは作者）
    */
    // 受け取るだけの最中（原稿箱の取り込みの前）は出さない。このあと箱を読むので、
    // 出すと押しても「取り込み待ちはありません」になる（`receive`）
    if (changed.some(isPendingInboxPath)) this.inboxArrived(work);

    const files = bodyChangePaths(changed);
    if (files.length === 0) return;

    this.filesChanged.fire({ work, files });
    await this.notifyFilesChanged(work, files);
  }

  /**
   * 入れ替わったファイルを知らせる。
   *
   * **AI処理は自動で実行しない。** 費用と時間がかかるので、
   * 実行するかは作者が決める（設計書5.5.8）。
   */
  private async notifyFilesChanged(
    work: WorkEntry,
    files: string[]
  ): Promise<void> {
    // **すべて同期の最中は、置き場ごとに出さない**（設計書5.5.18）。
    // 11作品ぶん同じ問いが並ぶと、読まずに閉じる癖がつく
    if (this.fileNotices) {
      this.fileNotices.push({ work, files });
      return;
    }

    // 1〜2件なら本人が今取り込んだ直後で分かっているので黙っている。
    // まとめて入れ替わったときだけ、資料の作り直しを勧める
    if (files.length < FILE_CHANGE_NOTICE_THRESHOLD) return;

    // **ボタンが押されるのを待たない**（ノートPCの実機、2026-09-23。
    // 抽出の完了の知らせと同じ直し）。取り込みの最中に出るので、待つと
    // 知らせを閉じるまで同期の「動いている」札を持ったままになる
    whenNoticePicked(
      vscode.window.showInformationMessage(
        `「${work.title}」で ${files.length} 件のファイルが更新されました。` +
          "設定資料の抽出をやり直すと、増えた内容を取り込めます。",
        "設定資料を抽出",
        "後で"
      ),
      async (action) => {
        if (action !== "設定資料を抽出") return;
        // **どの作品かは、この知らせが既に名指ししている**（作者の報告、
        // 2026-08-30）。引数無しで呼ぶと作品選択からやり直させることになり、
        // 「〈作品名〉で更新されました」と言った直後に同じことを訊ねる形になる
        await vscode.commands.executeCommand("novelai.extractSettings", {
          type: "work",
          work,
        });
      },
      { label: "同期のあとの資料の案内", workFolder: work.folderPath }
    );
  }

  /**
   * 「原稿箱に N件届いています［取り込む］」を出す。**待たない**（同期の札を持ったまま
   * にしない。上の知らせと同じ）。数えるのはこの作品の受け取り箱だけ——書庫では、
   * ほかの作品の箱が届いても、ここは0件になって黙る
   */
  private notifyInbox(work: WorkEntry): void {
    void countPendingInboxRecords(work).then((count) => {
      if (count === 0) return;
      const IMPORT = "取り込む";
      whenNoticePicked(
        vscode.window.showInformationMessage(
          `「${work.title}」の原稿箱に ${count}件届いています。`,
          IMPORT
        ),
        async (action) => {
          if (action !== IMPORT) return;
          await vscode.commands.executeCommand("novelai.importOutboxInbox", {
            type: "work",
            work,
          });
        },
        { label: "原稿箱が届いた知らせ", workFolder: work.folderPath }
      );
    });
  }

  /** 走っている「窓に戻ったときの取りに行き」。重ねて走らせない */
  private focusFetch: Promise<number> | undefined;

  /**
   * 窓に焦点が戻ったとき、登録済みの作品の置き場から GitHub の新しい分を取ってくる
   * （設計書5.5。作者の依頼 2026-11-30。モバイル版の autoFetch とそろえた）。
   *
   * **取りに行く（fetch）だけで、取り込み（merge・pull）はしない。** 本文を開いたときの
   * 自動取得と同じで、原稿には触れない（実装ルール1）。取ったあとは印が描き直される
   * （`runRefresh` が `onDidChange` を鳴らす）。
   *
   * - **間引きはいまの自動取得と同じもの**（`novelai.git.autoFetch`・
   *   `autoFetchIntervalMinutes`・`lastFetchAt`）。行き来のたびに回線へ出ない。
   *   間引くときは git も起こさない（控えを読んで決める）
   * - **置き場ごとに1回。** 書庫では1つの置き場に何作品も入るので、作品ごとに取りに
   *   行かない。置き場のどれかの作品が最近取りに行っていれば、その置き場は見送る
   * - **対象は控えが「取りに行ける」作品だけ**（`canFetch`）。git を使っていない作品・
   *   まだ状態の無い作品・Google ドライブの作品（5.10.9）は触らない
   * - **編集者モードでは走らせない**（依頼の範囲は作者の環境。編集者モードの取りに行きの
   *   失敗は GitHub の API で見分けており、焦点のたびにその問い合わせを増やさない）。
   *   ブラウザ版も走らせない（git の子プロセスが無い。5.8）
   * - **取り込み・送信の最中は見送る**（同じ置き場へ git を2本走らせない）
   * - 失敗しても知らせない。ログにだけ残す（オフラインの執筆は普通にある）
   *
   * 返り値は取りに行った置き場の数（テスト用）。
   */
  async fetchOnFocus(): Promise<number> {
    if (this.focusFetch) return 0;
    if (!canRunProcesses() || isEditorMode()) return 0;
    const config = vscode.workspace.getConfiguration("novelai");
    if (!config.get<boolean>("git.autoFetch", true)) return 0;
    if (this.operating > 0) return 0;
    const running = this.runFocusFetch();
    this.focusFetch = running;
    try {
      return await running;
    } catch (error) {
      // 焦点の見張りは `void` で呼ぶので、投げても誰も受け止めない。ログにだけ残す
      logFailure("窓に戻ったときの取りに行き", {
        詳細: error instanceof Error ? error.message : String(error),
      });
      return 0;
    } finally {
      this.focusFetch = undefined;
    }
  }

  private async runFocusFetch(): Promise<number> {
    const groups = new Map<string, WorkEntry[]>();
    for (const work of this.registry.list()) {
      if (this.options.isGitDisabled?.(work)) continue;
      const status = this.statuses.get(work.id);
      if (!status || !canFetch(status)) continue;
      const key = this.refreshGroupKey(work);
      const group = groups.get(key);
      if (group) group.push(work);
      else groups.set(key, [work]);
    }
    let fetched = 0;
    // **置き場ごとに順に回す。** まとめて起こすと、戻った直後に git が何本も並ぶ
    for (const works of groups.values()) {
      if (works.some((work) => this.fetchedRecently(work))) continue;
      // 途中で作者が取り込み・送信を始めたら、残りは次に戻ったときに回す
      if (this.operating > 0) break;
      const first = works[0];
      if (!first) continue;
      try {
        await this.refreshRoot(first, { fetch: true, notify: false });
        fetched += 1;
      } catch (error) {
        useLogFile(first.folderPath);
        logFailure("窓に戻ったときの取りに行き", {
          作品: first.title,
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return fetched;
  }

  /** 自動fetchしてよいか。設定と最小間隔で決める */
  private shouldAutoFetch(work: WorkEntry): boolean {
    const config = vscode.workspace.getConfiguration("novelai");
    if (!config.get<boolean>("git.autoFetch", true)) return false;
    return !this.fetchedRecently(work);
  }

  /**
   * 直前のfetchがまだ新しいか。
   *
   * **`shouldAutoFetch` の裏返しではない。** あちらは設定で自動fetchを
   * 切っていると false を返すが、切っていることと「たった今取りに行った」
   * ことは別である。取りに行くかどうかの判断（作者の操作が起点の場面）は
   * 設定に関わらず、この「新しさ」だけで決める。
   */
  private fetchedRecently(work: WorkEntry): boolean {
    const last = this.lastFetchAt.get(work.id);
    if (last === undefined) return false;
    return Date.now() - last < this.autoFetchIntervalMinutes() * 60_000;
  }

  /** 自動fetchの最小間隔（分）。設定の誤りは既定値へ丸める */
  private autoFetchIntervalMinutes(): number {
    const configured = vscode.workspace
      .getConfiguration("novelai")
      .get<number>(
        "git.autoFetchIntervalMinutes",
        DEFAULT_AUTO_FETCH_INTERVAL_MINUTES
      );
    // 0や負値を渡されても毎回取りに行かせない。
    // 設定の誤りで回線を叩き続ける状態を作らないため
    return Number.isFinite(configured) && configured >= 1
      ? configured
      : DEFAULT_AUTO_FETCH_INTERVAL_MINUTES;
  }

  /**
   * 未取得があれば知らせる。
   *
   * 同じ作品について繰り返し出さない。エディタを切り替えるたびに
   * 同じ通知が出ると、読まずに閉じる癖がついて意味を失う。
   * 取り込めば印を消すので、次に遅れたときはまた出る。
   *
   * **ボタンの答えを待たない**（2026-10-11、0.103.9）。数え直しは走るあいだ
   * `refreshing` の印を立て、フォルダーの見張りはその印を見て待ち直す。
   * 作者が知らせを押さずに置くと、その作品の数え直しが止まったままになる。
   */
  private notifyIfBehind(work: WorkEntry, status: GitSyncStatus): void {
    // Google ドライブの作品は git から取り込まないので、未取得を知らせない
    if (this.options.isGitDisabled?.(work)) return;
    if (status.kind !== "tracked" || status.behind === 0) {
      this.notified.delete(work.id);
      return;
    }
    if (this.notified.has(work.id)) return;
    this.notified.add(work.id);

    whenNoticePicked(
      vscode.window.showWarningMessage(
        `「${work.title}」に別の環境での変更が未取得です（${status.behind}件）。` +
          "取り込んでから執筆することをおすすめします。",
        "取り込む",
        "このまま開く"
      ),
      async (action) => {
        if (action === "取り込む") await this.pull(work);
      },
      { label: "未取得の知らせ", workFolder: work.folderPath }
    );
  }

  /**
   * 改行が書き換わりうることを、作品ごとに一度だけ伝える。
   *
   * **止める手立ては無い**（gitの書き換えはこちらの管轄外）。起きうることを
   * 知らせて、気になるなら設定を変えられることまで伝える。
   *
   * **読めなくても黙って進む。** gitが無い・設定が無いのは異常ではない。
   */
  private async warnAutoCrlfOnce(work: WorkEntry): Promise<void> {
    if (this.autoCrlfWarned.has(work.id)) return;
    this.autoCrlfWarned.add(work.id);

    let setting: string | undefined;
    try {
      setting = await readAutoCrlf(work.folderPath, this.options.run);
    } catch {
      return;
    }
    if (!rewritesLineEndings(setting)) return;

    useLogFile(work.folderPath);
    logFailure("取り込みで改行が変わる可能性", {
      作品: work.title,
      設定: `core.autocrlf=${setting}`,
    });
    const answer = await vscode.window.showWarningMessage(
      `「${work.title}」の取り込みで、改行コードが変わることがあります。`,
      { detail: describeAutoCrlfRisk(), modal: true },
      "このまま取り込む",
      "設定の直し方をコピー"
    );
    if (answer === "設定の直し方をコピー") {
      await vscode.env.clipboard.writeText("git config core.autocrlf false");
      notifyDone(
        "コマンドをクリップボードへコピーしました。" +
          "作品のフォルダーでターミナルを開いて貼り付けてください。"
      );
    }
  }

  /** 一度伝えた作品。**取り込むたびに出すと、消せない表示になる** */
  private readonly autoCrlfWarned = new Set<string>();

  /** Google ドライブの作品なら理由を出して true（git を呼ばない。設計書5.10.9） */
  private refuseIfDriveWork(work: WorkEntry): boolean {
    if (!this.options.isGitDisabled?.(work)) return false;
    void vscode.window.showInformationMessage(driveWorkGitRefusal(work.title));
    return true;
  }

  /**
   * 取り込む（作者の操作が起点）。
   *
   * 未記録の変更が残っていて取り込めないときは、［記録してから取り込む］を
   * 訊いて**答えを待たずに `false` で戻る**（2026-10-11、0.103.5）。押されたら
   * `recordThenPull` が改めて旗を立てて続ける。
   */
  async pull(work: WorkEntry): Promise<boolean> {
    return await this.countedPull(work, () => this.runPull(work, false));
  }

  /**
   * 受け取るだけ（`GitSyncMonitorLike.receive` の説明）。原稿箱の取り込みの前などで使う
   * （作者の判断 2026-11-01。同期の入口を「保存・同期」1つにまとめたので、受け取りの
   * 手順も1つにする）。
   *
   * - **問いを出さない。** `pull` は未記録の変更があると［記録してから取り込む］を訊いて
   *   すぐ戻るので、呼び出し側の「受け取れなかった」と問いが並んでいた。ここは記録の前の
   *   早送り（`pullBeforeRecording`。書きかけには触らない）で受け取り、記録はしない。
   *   GitHub で変わったファイルを手元でも直していたら、受け取らずに「保存・同期」へ案内する
   * - **分かれている・残す文が決まっていない置き場には触らない。** 合わせるのは「保存・同期」
   * - **受け取りの最中は「原稿箱に N件届いています」を出さない**（`quietInbox`）。原稿箱の
   *   取り込みがこのあと箱を読むので、出すと押しても「取り込み待ちはありません」になる
   * - **取りに行くのは自前で、必ず1回**（2026-11-02）。数え直し（`refresh` の `fetch`）に
   *   任せていたときは、(1) 取りに行きの失敗がログに残るだけで捨てられ、読み直した遅れが
   *   0件なので「受け取るものは無い」になり、(2) 数え直しの間引き（直前に取りに行ったか・
   *   自動の取りに行きの設定）を通るので、裏で取りに行った直後（素のエディターで話を開いた・
   *   起動した）に押すと、取りに行かずに「無い」と答えた。どちらも原稿箱の知らせで
   *   「GitHub の最新も受け取りました」になった（画面テスト outboxInboxReceiveFirst）。
   *   作者が「受け取る」を押した場面なので、間引きも設定も見ない（`statusBeforeRecording` と
   *   同じ考え。あちらは記録の前の判断なので、新しい控えがあれば使う）
   */
  async receive(work: WorkEntry): Promise<ReceiveOutcome> {
    if (this.options.isGitDisabled?.(work)) return { kind: "skipped", reason: DRIVE_WORK_GIT_SKIP };
    const run = this.options.run ?? runGit;
    this.quietInbox += 1;
    try {
      // **押した作品そのもののフォルダーが無ければ、先に止める**（2026-11-14。設計書5.5.14）。
      // 無いフォルダーでは git が起動せず、状態が「Git が入っていない」と読まれて事実と違う
      // 理由を返していた。同じ置き場のほかの作品が無いだけなら、受け取るものがあるときに下で見る
      if (!(await isWorkFolderPresent(work.folderPath))) {
        await this.stopIfWorksMissing(work, run);
        return { kind: "skipped", reason: MISSING_WORKS_RECEIVE_SKIP };
      }

      // 先に手元だけで読み、取りに行ける作品かを確かめる（同期していない作品で
      // 取りに行くと、直しようのない失敗がログに並ぶ。`runRefresh` の冒頭と同じ理由）
      const local = await this.refresh(work, { fetch: false, notify: false });
      if (local.kind === "tracked") {
        const fetched = await fetchRemote(work.folderPath, run);
        this.lastFetchAt.set(work.id, Date.now());
        if (!fetched.ok) {
          // **エラー文から原因を当てない**（実装ルール5）。git の文はログへだけ残す
          useLogFile(work.folderPath);
          logFailure("受け取りの前のGitのfetchに失敗", {
            作品: work.title,
            詳細: fetched.detail ?? "（詳細なし）",
          });
          return {
            kind: "failed",
            reason: "GitHub から受信できませんでした（詳しくはログにあります）。",
          };
        }
      }
      // 取り寄せたぶんを反映して読み直す（取りに行かなかった作品は手元の読みのまま）
      const status =
        local.kind === "tracked"
          ? await this.refresh(work, { fetch: false, notify: false })
          : local;
      if (status.kind === "not_a_repo" || status.kind === "no_remote") {
        return {
          kind: "skipped",
          reason: "この作品は GitHub と同期していないため、GitHub からは受信しませんでした。",
        };
      }
      if (status.kind !== "tracked") {
        return {
          kind: "skipped",
          reason: `GitHub からは受信しませんでした（${describeSyncMenuStatus(status)}）。`,
        };
      }
      if (status.unmerged > 0) {
        return {
          kind: "skipped",
          reason:
            "どちらの文を残すか決まっていない原稿があるため、GitHub からは受信しませんでした。" +
            conflictFixHint(true),
        };
      }
      if (status.behind === 0) return { kind: "nothing" };
      if (status.ahead > 0) {
        return {
          kind: "skipped",
          reason:
            "このパソコンと GitHub の両方で書き換えがあるため、ここでは受信しませんでした。" +
            `「${saveAndSyncLabel()}」を押すと、合わせて送信します。`,
        };
      }

      // **同じ置き場に、フォルダーが無い作品があれば受け取らない**（2026-11-14。設計書5.5.14。
      // 取り込みと同じ理由）。受け取るものがあるときだけ見る——無ければ git は書かない
      if (await this.stopIfWorksMissing(work, run)) {
        return { kind: "skipped", reason: MISSING_WORKS_RECEIVE_SKIP };
      }

      let result: PreRecordPull | undefined;
      await this.countedPull(work, async () => {
        const resume = this.settingsPause?.(work);
        try {
          result = await withProgress("GitHub の変更を受信しています…", () =>
            pullBeforeRecording(work.folderPath, status, run)
          );
        } finally {
          resume?.();
        }
        return result.kind === "pulled";
      });
      if (!result) return { kind: "failed", reason: "GitHub から受信できませんでした。" };
      switch (result.kind) {
        case "pulled":
          this.lastFetchAt.set(work.id, Date.now());
          this.notified.delete(work.id);
          useLogFile(work.folderPath);
          logStep(`受け取った（${work.title}／${result.behind}件）`);
          return { kind: "received", behind: result.behind };
        case "overlapped":
          // 受け取るだけの口なので、記録を増やして合わせることはしない（まだ何も書き換えていない）
          useLogFile(work.folderPath);
          logStep(
            `受け取らなかった：GitHub で変わったファイルを手元でも直している（${work.title}／` +
              `${result.files.join("、") || "調べられませんでした"}）`
          );
          return { kind: "skipped", reason: describeReceiveOverlap(result.files), next: "saveAndSync" };
        case "conflicted":
          useLogFile(work.folderPath);
          logFailure("受け取ったあと、食い違ったままのファイルがある", { 作品: work.title });
          return { kind: "conflicted" };
        case "ignored_files":
          useLogFile(work.folderPath);
          logFailure("受け取らなかった：同期から外してあるファイルが上書きされる", {
            作品: work.title,
            ファイル: result.files.join("、"),
          });
          return { kind: "failed", reason: describeIgnoredCollision(result.files) };
        case "interrupted":
          useLogFile(work.folderPath);
          logFailure("受け取りの早送りが途中で切れた", { 作品: work.title, 詳細: result.detail });
          return { kind: "failed", reason: PULL_INTERRUPTED };
        case "fast_forward_failed":
          useLogFile(work.folderPath);
          logFailure("受け取りの早送りに失敗", { 作品: work.title, 詳細: result.detail });
          return {
            kind: "failed",
            reason:
              "GitHub から受信できませんでした" +
              `（${describeNetworkFailure(result.detail) ?? "詳しくはログにあります"}）。`,
          };
        case "diverged":
        case "skipped":
          return { kind: "nothing" };
      }
    } finally {
      this.quietInbox -= 1;
    }
  }

  /** 受け取るだけの最中か（「原稿箱に N件届いています」を出さない） */
  private quietInbox = 0;

  /** 原稿箱が届いたとき。受け取るだけの最中は黙る（`receive`） */
  private inboxArrived(work: WorkEntry): void {
    if (this.quietInbox > 0) return;
    this.notifyInbox(work);
  }

  /**
   * 未記録の変更を記録してから、もう一度だけ取り込む（問いの答えから呼ぶ）。
   *
   * **記録 → 取り込みの往復は1回まで**にする（`runPull` に `afterRecording` を
   * 渡す）。記録しても `dirty` が消えないとき（`.gitignore` で追えないもの、
   * 権限で書けないもの）に、同じ問いを延々と出さないためである。
   */
  private async recordThenPull(work: WorkEntry): Promise<boolean> {
    return await this.countedPull(work, async () => {
      if (!(await this.recordBeforePull(work))) return false;
      return await this.runPull(work, true);
    });
  }

  /**
   * 取り込みの旗を立てて `operation` を走らせ、終わりに置き場ぜんぶを数え直す。
   *
   * **記録も旗の中で行う。** 記録は git commit を書くので、送り直しと重ねない。
   * 送り直しが走っていれば、それが終わるのを待ってから始める。
   */
  private async countedPull(
    work: WorkEntry,
    operation: () => Promise<boolean>
  ): Promise<boolean> {
    // 走っている間は自動の送り直しを控えさせる（`isOperating`）
    this.operating += 1;
    try {
      await this.waitBeforeOperation();
      return await operation();
    } finally {
      // **成否にかかわらず、終わりに1回だけ置き場ぜんぶを数え直す**
      // （2026-10-05）。途中で「取り込む前の自動保存」を記録してから
      // 取り込みが失敗で終わると、コミットは済んでいるのに古い「未記録」が
      // 残っていた。git の中しか変わらないので、見張りの合図も来ない
      try {
        await this.refreshRoot(work, { fetch: false, notify: false });
      } catch {
        // 数え直しの失敗で取り込みの結果を覆さない（次の契機で読み直す）
      }
      this.operating -= 1;
      // 取り込みで承認待ちや設定資料が届いたかもしれない（メニューの印の数え直し）
      this.notifyRepositoryChanged();
    }
  }

  /**
   * 取り込みや送信が走っているか（設計書6.15.1、自動の送り直し）。
   *
   * **コマンドの札だけでは足りない。** 「未取得です」の知らせの［取り込む］は
   * コマンドを通らずにここの `pull` を呼ぶので、札を見ても走っていることが
   * 分からない。同じ置き場へ git を2本走らせないために、ここでも数える。
   */
  isOperating(): boolean {
    return this.operating > 0;
  }

  /** いま走っている取り込み・送信の数（入れ子の呼び直しも数える） */
  private operating = 0;

  /**
   * 取り込み・送信の前に待つもの（自動の送り直しの試行。設計書6.15.1）。
   *
   * **組み立ての順番の都合で、あとから渡す。** 送り直しの係は見張りを
   * 受け取って作られるので、見張りの作成時にはまだ存在しない。
   */
  private beforeOperation: (() => Promise<unknown>) | undefined;

  setBeforeOperation(wait: (() => Promise<unknown>) | undefined): void {
    this.beforeOperation = wait;
  }

  /** 待つものがあれば待つ。**待てなくても操作は止めない** */
  private async waitBeforeOperation(): Promise<void> {
    try {
      await this.beforeOperation?.();
    } catch {
      // 待ちの失敗で作者の操作を止めない（待つ側がログを残す）
    }
  }

  private async runPull(
    work: WorkEntry,
    afterRecording: boolean
  ): Promise<boolean> {
    if (this.refuseIfDriveWork(work)) return false;
    // **同じ置き場に、フォルダーが無い作品があれば取り込まない**（2026-11-14。設計書5.5.14）。
    // 取り込むと、見えない作品のフォルダーへ git が書き戻して作り直すことがある
    if (await this.stopIfWorksMissing(work, this.options.run ?? runGit)) return false;

    // **取り込みで改行が書き換わりうることを、先に伝える**（設計書5.5.1）
    await this.warnAutoCrlfOnce(work);

    // **取り込みのあいだ、設定資料の見張りを止める**（設計書5.5.18）。
    // gitが書いたファイルも外部変更として拾うので、止めないと
    // 取り込むたびに「拡張機能の外で変更されました」が出る
    const resume = this.settingsPause?.(work);
    let result: Awaited<ReturnType<typeof pullFastForward>>;
    try {
      useLogFile(work.folderPath);
      await parkStrandedDraft(work.folderPath, this.options.run ?? runGit);
      result = await withProgress("別の環境の変更を取り込んでいます…", () =>
        pullFastForward(work.folderPath, this.options.run)
      );
    } finally {
      resume?.();
    }

    if (result.ok) {
      this.notified.delete(work.id);
      // 数え直しは `pull` の終わりで1回だけ行う（成否にかかわらず）
      vscode.window.showInformationMessage(
        `「${work.title}」に別の環境の変更を取り込みました。`
      );
      return true;
    }

    if (result.failure.kind === "dirty" || result.failure.kind === "failed") {
      // 大小だけ違う名前の話が2つあると、記録しても「変わった」が残り続ける。わけと抜け方を言う（受付 T0113）
      const { describeCaseClash } = await import("./resolveDivergence.js");
      const clash = await describeCaseClash(
        (await readRepoRoot(work.folderPath, this.options.run)) ?? work.folderPath,
        result.failure.kind,
        this.options.run ?? runGit
      );
      if (clash) {
        void vscode.window.showWarningMessage(`「${work.title}」：${clash}`);
        return false;
      }
    }

    if (result.failure.kind === "dirty") {
      // 記録したのにまだ未記録が残るなら、押しても同じ結果になる。
      // **同じ問いを二度出さない**——理由を添えて終わる
      if (afterRecording) {
        vscode.window.showWarningMessage(
          `「${work.title}」に未記録の変更が残っているため取り込めませんでした。` +
            "変更を元に戻すか、内容を確認してから、もう一度実行してください。"
        );
        return false;
      }
      // **答えを待たずに戻る**（2026-10-11、0.103.5）。待つと、作者が押さずに
      // ベルへ畳んだ間じゅう取り込みの旗（`isOperating`）と、取り込みの
      // コマンドの札（「同期の操作が走っている」）が立ったままになり、
      // 自動の送り直しが見送り続ける（0.103.2 の開いたときの点検と同じ形）。
      // 押されたら、改めて旗を立てて記録 → 取り込みへ進む
      whenNoticePicked(
        vscode.window.showWarningMessage(
          describeDirtyPull(work.title, readAutoResendSettings().enabled !== false),
          RECORD_THEN_PULL,
          "閉じる"
        ),
        async (answer) => {
          if (answer === RECORD_THEN_PULL) await this.recordThenPull(work);
        },
        { label: "取り込む前の記録の問い", workFolder: work.folderPath }
      );
      return false;
    }

    if (result.failure.kind === "diverged") {
      // **知らせて終わりにしない**（設計書5.5.18）。作者の言葉では
      // 「競合がぜんぜん消えません」——別のコマンドへ案内するだけでは、
      // そこが行き止まりになっていた。**その場で合わせにいく**
      return await this.foldDiverged(work);
    }

    if (result.failure.kind === "ignored_files") {
      this.noticeIgnoredCollision(work, result.failure.files);
      return false;
    }

    useLogFile(work.folderPath);
    logFailure("Gitの取り込みに失敗", {
      作品: work.title,
      詳細: result.failure.detail,
    });
    // つながらないだけなのか、設定が違うのかで、次にやることが変わる
    const reason = describeNetworkFailure(result.failure.detail);
    // **ボタンを待たない**（2026-10-11）。待つと、作者が閉じるまで
    // 「取り込み中」と数えたままになり、自動の送り直しが控え続ける
    whenNoticePicked(
      vscode.window.showErrorMessage(
        `「${work.title}」の取り込みに失敗しました。${reason ? `
${reason}` : ""}`,
        "ログを表示",
        "閉じる"
      ),
      (action) => {
        if (action === "ログを表示") showLog();
      },
      { label: "取り込みの失敗の案内", workFolder: work.folderPath }
    );
    return false;
  }

  /**
   * 同じ置き場（書庫）に、フォルダーが見つからない登録済みの作品があれば、知らせて止める
   * （2026-11-14 の作者の実データ。「すべて同期」の `work_missing` と同じ決まり。設計書5.5.14）。
   *
   * 記録は `git add -A` で置き場ぜんぶを入れるので、押した作品が在っても、移した・外れた
   * ドライブの作品の削除まで記録される。知らせのボタンは既存の「作品の登録を解除」へ渡す。
   * **ボタンの答えは待たない**（ここは取り込みの旗の中。`whenNoticePicked`）
   *
   * @returns 止めたか
   */
  private async stopIfWorksMissing(
    work: WorkEntry,
    run: GitCommandRunner
  ): Promise<boolean> {
    const works = this.registry.list();
    const gone = await findMissingWorksAt(work.folderPath, works, run);
    if (gone.length === 0) return false;
    // 押した作品そのものが無ければ、記録係が保管庫のログへ回す（無い作品のフォルダーは作らない）。
    // 知らせの失敗の書き先は、同じ置き場の在る作品
    useLogFile(work.folderPath);
    const present = buildSyncTarget(
      (await readRepoRoot(work.folderPath, run)) ?? work.folderPath,
      works
    ).works.find((one) => !gone.some((missing) => missing.id === one.id));
    noticeMissingWorks(present?.folderPath, gone);
    return true;
  }

  /**
   * 取り込む前に、いまの状態を手元の履歴へ残す（設計書5.5.18）。
   *
   * **手順は `resolveDivergence.ts` の `foldDivergence` と同じ**にする。
   * あちらも「合わせる前の自動保存」として同じことをしており、
   * 二通りのやり方があると、片方だけ直したときに食い違う。
   *
   * **ただし「記録の前に早送りで取り込む」判断は、こちらにしか要らない。**
   * `foldDivergence` は ahead も behind も立っている置き場でしか呼ばれず
   * （`resolveDivergence` は分かれていなければ「同期でそのまま取り込めます」と
   * 返し、`foldDiverged` は取り込みが `diverged` で止まったときだけ呼ぶ）、
   * その時点で分岐は既にある。早送りできる場面が無いので、写しは作らない。
   *
   * @returns 記録できて、取り込みへ進んでよいか
   */
  private async recordBeforePull(work: WorkEntry): Promise<boolean> {
    const run = this.options.run ?? runGit;
    const root = work.folderPath;

    // **同じ置き場に、フォルダーが無い作品があれば記録しない**（2026-11-14。「すべて同期」と同じ決まり）
    if (await this.stopIfWorksMissing(work, run)) return false;

    // **編集者へ渡した写しでは、拡張機能が足した `.gitignore` の行を先に戻す**
    // （`editorGitignoreRescue.ts`）。戻さずに記録すると作者へ送られ、作者の側が
    // `!.aiwriter/cache/` を足し直して往復する
    await rescueEditorGitignore(root, [root], run);

    // **記録より先に、早送りできるうちに取り込む**（設計書5.5.18）。
    // 名前の確認より前に置くのは、ここで引き返す場面でも遅れは解消して
    // おきたいためである（記録できなくても、取り込みは作者の得になる）
    if (!(await this.fastForwardBeforeRecording(work, run))) return false;

    // **名前が無いと git commit は必ず失敗する。** 初めてGitを使う作者が
    // 必ずここで詰まるので、先に確かめて次の一手を示す
    if (!(await hasCommitIdentity(root, run))) {
      vscode.window.showWarningMessage(IDENTITY_MISSING_HINT);
      return false;
    }

    // **GitHub に送れない大きさのファイルがあれば記録しない**（設計書5.5.21。「すべて同期」と同じ）
    if (
      await stopIfTooLargeToRecord(root, run, {
        step: "取り込む前の記録",
        subject: work.title,
        logFields: { 作品: work.title },
        logFolder: work.folderPath,
        works: [work],
        label: "大きすぎるファイルの案内",
      })
    ) {
      return false;
    }
    const pending = await countTrackableFiles(root, run);
    const committed = await withProgress("未記録の変更を記録しています…", () =>
      commitAllAsking(root, `取り込む前の自動保存（${pending}件）`, run, "record")
    );
    if (!committed.ok) {
      useLogFile(work.folderPath);
      logFailure("取り込む前の記録に失敗", {
        作品: work.title,
        詳細: committed.detail ?? "",
      });
      if (committed.undecided) {
        // 「記録できませんでした」だけでは、わけも次に押す所も分からない
        // 書庫では、残す文の決まっていない話が、押した作品とは別の作品にあることがある
        const top = (await readRepoRoot(root, run)) ?? root;
        await this.askToChooseText(worksTouchedByPaths(top, this.registry.list(), committed.undecided).at(-1) ?? work, committed.detail);
        return false;
      }
      // **ボタンを待たない**（2026-10-11、0.103.5）。ここは取り込みの旗
      // （`isOperating`）の中なので、待つと作者が閉じるまで送り直しが控え続ける
      whenNoticePicked(
        vscode.window.showErrorMessage(
          committed.stopped && committed.detail
            ? `「${work.title}」：${committed.detail}`
            : `「${work.title}」の変更を記録できませんでした。${indexLockedText(committed.detail) ?? ""}`,
          "ログを表示",
          "閉じる"
        ),
        (action) => {
          if (action === "ログを表示") showLog();
        },
        { label: "取り込む前の記録の失敗の案内", workFolder: work.folderPath }
      );
      return false;
    }
    return true;
  }

  /** 残す文が決まっていないので止めたと知らせ、その場のボタンで選ぶ画面を開く */
  private async askToChooseText(
    work: WorkEntry,
    /** 記録しなかったわけ（`commitAll` の答え） */
    reason?: string
  ): Promise<void> {
    // **押す所をその場に出す**（作者の判断 2026-11-01、洗い出しの3）。以前の文は
    // 一覧に出ない項目（「GitHub の書き換えを受け取る」）を指していた
    const text = describeStoppedByConflict(work.title, reason);
    const answer = await vscode.window.showWarningMessage(
      text.message,
      { modal: true, detail: text.detail },
      CHOOSE_TEXT_TO_KEEP,
      "ログを表示"
    );
    if (answer === CHOOSE_TEXT_TO_KEEP) {
      await vscode.commands.executeCommand("novelai.resolveConflicts", {
        type: "work",
        work,
      });
    } else if (answer === "ログを表示") {
      showLog();
    }
  }

  /**
   * 記録の前に、早送りで取り込めるなら取り込む（設計書5.5.18）。
   *
   * **作者への確認は挟まない。** 「取り込む」を押した時点で意思は示されて
   * おり、ここは同じ操作の途中の一手である。知らせもモーダルにしない
   * ——押した本人が見ているので、ステータスバーで足りる。
   *
   * @returns 記録へ進んでよいか
   */
  private async fastForwardBeforeRecording(
    work: WorkEntry,
    run: GitCommandRunner
  ): Promise<boolean> {
    const status = await this.statusBeforeRecording(work);

    // **gitが書いたファイルも外部変更として拾う**ので、書いている間は
    // 設定資料の見張りを止める（取り込み本体と同じ理由。設計書5.5.18）
    const resume = this.settingsPause?.(work);
    let result: PreRecordPull;
    try {
      result = await withProgress("GitHubの変更を先に取り込んでいます…", () =>
        pullBeforeRecording(work.folderPath, status, run)
      );
    } finally {
      resume?.();
    }

    switch (result.kind) {
      case "pulled":
        // pullはfetchも済ませている。直後にもう一度取りに行かせない
        this.lastFetchAt.set(work.id, Date.now());
        this.notified.delete(work.id);
        useLogFile(work.folderPath);
        logStep(
          `記録の前に早送りで取り込んだ（${work.title}／${result.behind}件）`
        );
        vscode.window.setStatusBarMessage(
          `GitHub の ${result.behind}件を先に取り込みました`,
          5000
        );
        return true;

      case "conflicted":
        // 食い違ったままのファイルがある（別の git が割り込んだとき）。
        // **ここで記録へ進ませない**——競合マーカーごとコミットしてしまう
        useLogFile(work.folderPath);
        logFailure("記録の前の早送りのあと、食い違ったままのファイルがある", {
          作品: work.title,
        });
        await this.askToChooseText(work);
        return false;

      case "overlapped":
        // GitHub で変わったファイルを手元でも直している。まだ何も書き換えていない。
        // **記録してから、分かれたときと同じ合流の道で合わせる**（残す文はそこで訊く。設計書5.5.18 ①）
        useLogFile(work.folderPath);
        logStep(
          `記録の前の取り込み：GitHub で変わったファイルを手元でも直しているので、記録してから合わせる` +
            `（${work.title}／${result.files.join("、") || "調べられませんでした"}）`
        );
        vscode.window.setStatusBarMessage(
          "もう1台で直したファイルを、このパソコンでも直しています。記録してから合わせます",
          5000
        );
        return true;

      case "ignored_files":
        this.noticeIgnoredCollision(work, result.files);
        return false;

      case "interrupted":
        // git がまだ書き換えているかもしれない。**ここで記録すると、途中の中身が混ざる**
        useLogFile(work.folderPath);
        logFailure("記録の前の早送りが途中で切れた", { 作品: work.title, 詳細: result.detail });
        void vscode.window.showWarningMessage(PULL_INTERRUPTED);
        return false;

      case "fast_forward_failed":
        // 早送りできなかっただけ。**従来の道（記録 → 取り込み）へ落ちる**
        useLogFile(work.folderPath);
        logFailure("記録の前の早送りに失敗", {
          作品: work.title,
          詳細: result.detail,
        });
        return true;

      case "diverged":
        // **記録する前に、合流になると伝える**（設計書5.5.18）。
        // ここへ来るのはこの操作で一度きりなので、重ねて出ることはない
        vscode.window.setStatusBarMessage(
          `GitHub に ${result.behind}件、このパソコンに ${result.ahead}件。取り込むと、両方の変更を合わせます`,
          5000
        );
        return true;

      case "skipped":
        return true;
    }
  }

  /** 同期から外してあるファイルが上書きされるので止めたと知らせる。答えは待たない（取り込みの旗の中） */
  private noticeIgnoredCollision(work: WorkEntry, files: readonly string[]): void {
    useLogFile(work.folderPath);
    logFailure("取り込まなかった：同期から外してあるファイルが上書きされる", {
      作品: work.title,
      ファイル: files.join("、"),
    });
    void vscode.window.showWarningMessage(`「${work.title}」：${describeIgnoredCollision(files)}`);
  }

  /**
   * 早送りできるかを決めるための状態。
   *
   * **ahead/behind は、リモートを取りに行ったあとでないと当てにならない。**
   * 直前の自動fetchがまだ新しければその控えを使い、古ければ**1度だけ**
   * 取りに行く（同じ操作の中で二度fetchしない）。
   *
   * 取りに行けなくても止めない——手元が知っている範囲で判断する。
   * 古い控えで「遅れていない」と読めば従来どおりに進むだけで、
   * いまより悪くはならない。
   */
  private async statusBeforeRecording(work: WorkEntry): Promise<GitSyncStatus> {
    const cached = this.statuses.get(work.id);
    if (cached && this.fetchedRecently(work)) return cached;

    const fetched = await fetchRemote(work.folderPath, this.options.run);
    this.lastFetchAt.set(work.id, Date.now());
    if (!fetched.ok) {
      useLogFile(work.folderPath);
      logFailure("記録の前のfetchに失敗", {
        作品: work.title,
        詳細: fetched.detail ?? "（詳細なし）",
      });
    }
    return await readSyncStatus(work.folderPath, this.options.run);
  }

  /**
   * 分かれた分を、その場で合わせる（設計書5.5.18）。
   *
   * **確認は挟まない。** 取り込みのボタンを押した時点で「別の環境の分を
   * 入れる」という意思は示されており、そこからもう一度問うと
   * 「もう少し手軽にできないですか」（作者、2026-09-10）に答えられない。
   * 戻せるように退避の枝は今までどおり作る。
   */
  private async foldDiverged(work: WorkEntry): Promise<boolean> {
    // 合わせる本体（`foldDivergence`）は、合わせる前に未記録の変更を記録する（`git add -A`）
    if (await this.stopIfWorksMissing(work, this.options.run ?? runGit)) return false;
    const status = await readSyncStatus(work.folderPath, this.options.run);
    if (status.kind !== "tracked") return false;
    const label = buildSyncTarget(status.root, this.registry.list()).label;

    const { foldDivergence, describeFoldSuccess, describeFoldFailureNotice } =
      await import("./resolveDivergence.js");
    const resume = this.settingsPause?.();
    let result: Awaited<ReturnType<typeof foldDivergence>>;
    try {
      result = await withProgress(
        "2台の原稿を同期しています…",
        (progress) =>
          foldDivergence(
            { registry: this.registry, run: this.options.run },
            { root: status.root, label, upstream: status.upstream },
            { progress }
          )
      );
    } finally {
      resume?.();
    }

    if (!result.ok) {
      useLogFile(work.folderPath);
      const notice = describeFoldFailureNotice(work.title, result);
      if (notice.kind === "stopped") {
        // **作者が選ぶ画面を閉じてやめただけなら、失敗の窓にしない**（2026-10-13 夜
        // 「窓が消えてから再度窓を開けない」）。原稿は元のまま・続け方を1つ示す
        logStep(`分岐を合わせるのを、作者が途中でやめた（${work.title}。全部元へ戻した）`);
        await vscode.window.showInformationMessage(notice.message, {
          modal: true,
          detail: notice.detail,
        });
        return false;
      }
      logFailure("分岐を合わせられなかった", {
        作品: work.title,
        詳細: result.reason,
      });
      const action = await vscode.window.showWarningMessage(
        notice.message,
        { modal: true, detail: notice.detail },
        ...(result.tooLarge ? [IGNORE_LARGE_FILES_LABEL] : []),
        "ログを表示"
      );
      if (action === IGNORE_LARGE_FILES_LABEL && result.tooLarge) {
        await ignoreLargeFiles(result.tooLarge.root, result.tooLarge.files, [work]);
      }
      if (action === "ログを表示") showLog();
      return false;
    }

    this.notified.delete(work.id);
    // 数え直しは `pull` の終わりで1回だけ行う（ここは `runPull` からしか呼ばれない）
    useLogFile(work.folderPath);
    logStep(
      `同期の中で分岐を合わせた（${label}／取り込み ${result.incoming}件` +
        `／設定資料 ${result.settingsAutoResolved.length}件` +
        `／一括で新しいほう ${result.settingsBulkResolved}件` +
        `／作者が選んだ ${result.manuscriptConflicts.length}件）`
    );
    // **件数を必ず出す**（作者の指摘：「件数が出ない」）
    vscode.window.showInformationMessage(
      // 題の「」は文を組む側が付ける
      describeFoldSuccess(work.title, result, {
        sending: false,
        autoResend: readAutoResendSettings().enabled !== false,
      })
    );
    return true;
  }

  /** 送信する（作者の操作が起点） */
  async push(work: WorkEntry): Promise<boolean> {
    this.operating += 1;
    try {
      await this.waitBeforeOperation();
      return await this.runPush(work);
    } finally {
      this.operating -= 1;
    }
  }

  private async runPush(work: WorkEntry): Promise<boolean> {
    if (this.refuseIfDriveWork(work)) return false;
    // **同じ置き場に、フォルダーが無い作品があれば送らない**（2026-11-14。設計書5.5.14）。
    // 送ると、止めた置き場の古い記録（移した作品の削除を含みうる）が GitHub に載る。確認の前に止める。
    // 状態を読むより先に見る——押した作品そのものが無いと状態が読めず、何も言わずに終わっていた
    if (await this.stopIfWorksMissing(work, this.options.run ?? runGit)) return false;

    const status =
      this.statuses.get(work.id) ??
      (await this.refresh(work, { fetch: false, notify: false }));
    if (status.kind !== "tracked") return false;

    // 送信は外部（GitHub）へ出る操作なので、件数を見せてから確認する。
    // **同じ置き場の他の作品も一緒に出ていく**（設計書5.7.9）。作品名が
    // 1つしか出ていないと「これだけが送られる」と読めるので、名前を挙げる
    const companions = describeCompanions(
      buildSyncTarget(status.root, this.registry.list()),
      work
    );
    const confirmed = await confirmRun(
      `「${work.title}」のコミット ${status.ahead} 件を ${status.upstream} へ送信します。` +
        (companions ? `\n${companions}` : ""),
      "送信する",
      // **外（GitHub）へ出たものは引っ込められない**ので警告の顔で訊く（0.35.4）
      { kind: "warning" }
    );
    if (!confirmed) return false;

    // 送る記録に GitHub に送れない大きさのファイルがあれば送らない（設計書5.5.21。「すべて同期」と同じ）
    const sendRun = this.options.run ?? runGit;
    const unsendable = await findLargeFilesToSend(status.root, "@{u}", sendRun);
    const rejectedText =
      unsendable.length > 0 ? describeTooLargeToSend(unsendable) : undefined;
    // 記録済みの分に、まとめて消えた形があれば訊く（設計書5.5.22。「すべて同期」と同じ）
    const stopped = rejectedText ? undefined : await checkDeletionBeforeSend(status.root, sendRun, true);
    if (stopped) {
      useLogFile(work.folderPath);
      logFailure("送信：消えた物が多いので送らなかった", { 作品: work.title, 詳細: stopped.reason });
      if (stopped.lasting) {
        globalPushRejections.remember(status.root, await headCommit(status.root, sendRun), stopped.reason);
      }
      void vscode.window.showWarningMessage(`「${work.title}」：${stopped.reason}`);
      return false;
    }
    // 前に自動の道で止めた覚えを外す。残すと、［消して送る］と答えたあと回線が無くて送れなかった分を、
    // 自動の送り直しが送らない（断られれば、下でまた覚える）
    if (!rejectedText) globalPushRejections.forget(status.root);
    const result = rejectedText
      ? { ok: false as const, rejected: true, detail: rejectedText, reason: rejectedText }
      : await withProgress("この環境の変更を送信しています…", () =>
          push(work.folderPath, this.options.run)
        );
    if (result.ok) {
      globalPushRejections.forget(status.root);
      await forgetSentDeletions(status.root, sendRun);
      await workLearningAfterPush(status.root);
      await this.refreshRoot(work, { fetch: false, notify: false });
      vscode.window.showInformationMessage(
        `「${work.title}」の変更を送信しました。`
      );
      return true;
    }

    useLogFile(work.folderPath);
    logFailure("Gitの送信に失敗", {
      作品: work.title,
      詳細: result.detail ?? "（詳細なし）",
    });
    // **断られたなら、断りの文をそのまま見せる**（設計書5.5.21。原因は当てない）。
    // 自動の送り直しが同じ記録で試し直さないよう覚える
    const refused = result.rejected
      ? rejectedText ??
        `GitHub への送信が拒否されました。\n${result.reason ?? noReasonText(undefined)}`
      : undefined;
    if (refused) {
      globalPushRejections.remember(status.root, await headCommit(status.root, sendRun), refused);
    }
    const reason = describeNetworkFailure(result.detail);
    // **ボタンを待たない**（2026-10-11）。待つと、作者が閉じるまで
    // 「送信中」と数えたままになり、回線が戻っても自動の送り直しが控え続ける
    whenNoticePicked(
      vscode.window.showErrorMessage(
        refused
          ? `「${work.title}」：${refused}`
          : `「${work.title}」の送信に失敗しました。` +
          (reason
            ? `
${reason}`
            : "別の環境の変更が先に送信されている場合は、先に取り込んでください。"),
        "ログを表示",
        "閉じる"
      ),
      (action) => {
        if (action === "ログを表示") showLog();
      },
      { label: "送信の失敗の案内", workFolder: work.folderPath }
    );
    return false;
  }

  /**
   * ステータスバーの表示を作り直す。
   *
   * **送っていないものが1つでもあれば、出しっぱなしにする**（設計書6.15.1）。
   * 作者の指示（2026-09-21）：閉じる前に目に入るようにするため。
   * 「送っていない」には**記録していない変更**も含む——記録も送信もして
   * いない原稿は、別の機械からは存在しないのと同じである。
   *
   * 何も残っていないときは何も出さない。常に出していると、
   * 出ていること自体が普通になり、警告として働かなくなる。
   */
  private updateStatusBar(): void {
    const warnings = this.registry
      .list()
      .map((work) => ({ work, status: this.statuses.get(work.id) }))
      .filter(
        (entry): entry is { work: WorkEntry; status: GitSyncStatus } =>
          entry.status !== undefined
      )
      .filter(({ status }) => isWarning(status));

    // **文言の組み立ては `core/gitSyncStatusText.ts` に置いた**（2026-09-21）。
    // 置き場ごとに1回だけ数える所を、テストで見張れるようにするため。
    // ここに残すのは、画面へ当てる（色・ホバー・出す／隠す）ところだけ
    const text = describeSyncStatusBar(warnings);
    /*
      **確かめている間は、そう出す**（作者の要望 2026-12-05。設計書6.15.1）。
      これまでは開いたときの点検が終わるまで札が隠れたままで、「確かめ中」と
      「異常なし」が同じ見た目だった。押したときの行き先は変えない（保存・同期）。
      **警告は隠さない**（原稿が外へ届いていないことの知らせは、確かめの最中でも消さない）。
      控えに警告があれば警告のまま文の後ろに「（確かめています…）」を添え、
      「同期を確かめています…」だけを出すのは警告が無いときに限る
    */
    if (!text) {
      if (this.checkingShown) {
        this.statusBar.text = SYNC_CHECKING_STATUS_TEXT;
        this.statusBar.backgroundColor = undefined;
        this.statusBar.tooltip = "GitHub との同期の状態を確認しています";
        this.statusBar.show();
        return;
      }
      this.statusBar.hide();
      return;
    }

    this.statusBar.text = this.checkingShown ? `${text}${SYNC_CHECKING_SUFFIX}` : text;
    this.statusBar.backgroundColor = new vscode.ThemeColor(
      "statusBarItem.warningBackground"
    );
    this.statusBar.tooltip = new vscode.MarkdownString(
      [
        "**GitHubとの同期**",
        "",
        ...warnings.map(({ work, status }) => describeForTooltip(work, status)),
        "",
        ...(this.checkingShown ? ["いまの状態を確認しています。", ""] : []),
        "押すと操作を選べます。",
      ].join("\n")
    );
    this.statusBar.show();
  }

  /** 開いているファイルが属する作品を探す */
  private findWork(filePath: string): WorkEntry | undefined {
    // 深い作品フォルダを先に見て、入れ子の場合に内側を選ぶ
    return [...this.registry.list()]
      .sort((a, b) => b.folderPath.length - a.folderPath.length)
      .find((work) => path.isPathInside(work.folderPath, filePath));
  }
}

/**
 * まとめて入れ替わったファイルの知らせ（設計書5.5.18）。
 *
 * **すべて同期のときは、置き場ごとに出さない。** 書庫では11作品ぶん同じ問いが
 * 並び、読まずに閉じる癖がつく。**最後に1回、合計で出す。**
 *
 * 出すほどでもない件数（しきい値未満）なら `undefined`。
 */
export function describeBatchedFileChanges(
  entries: readonly FileChangeNotice[]
): string | undefined {
  const byWork = new Map<string, { title: string; count: number }>();
  for (const entry of entries) {
    const found = byWork.get(entry.work.id);
    if (found) found.count += entry.files.length;
    else byWork.set(entry.work.id, { title: entry.work.title, count: entry.files.length });
  }

  const total = [...byWork.values()].reduce((sum, one) => sum + one.count, 0);
  if (total < FILE_CHANGE_NOTICE_THRESHOLD) return undefined;

  if (byWork.size === 1) {
    const only = [...byWork.values()][0];
    return (
      `「${only.title}」で ${only.count} 件のファイルが更新されました。` +
      "設定資料の抽出をやり直すと、増えた内容を取り込めます。"
    );
  }
  return (
    `${byWork.size}作品で本文が更新されました（合計 ${total}件）。` +
    "設定資料の抽出をやり直すと、増えた内容を取り込めます。"
  );
}

/** まとめた知らせを出し、押されたら抽出へ渡す */
async function showBatchedFileChanges(
  entries: readonly FileChangeNotice[]
): Promise<void> {
  const message = describeBatchedFileChanges(entries);
  if (!message) return;

  // **ボタンが押されるのを待たない**（ノートPCの実機、2026-09-23）。
  // すべて同期の終わりに出るので、待つと知らせを閉じるまで
  // 「作品をすべて同期」の「動いている」札を持ったままになる
  whenNoticePicked(
    vscode.window.showInformationMessage(
      message,
      "設定資料を抽出",
      // **「すべてあとで」を置く**（作者の指示、2026-09-10）。
      // 1つずつ閉じさせない
      "すべてあとで"
    ),
    async (action) => {
      if (action !== "設定資料を抽出") return;

      const works = [
        ...new Map(entries.map((one) => [one.work.id, one.work])).values(),
      ];
      const work = works.length === 1 ? works[0] : await pickWork(works);
      if (!work) return;
      await vscode.commands.executeCommand("novelai.extractSettings", {
        type: "work",
        work,
      });
    },
    // 複数の作品にまたがる知らせなので、失敗の記録は保管庫へ
    { label: "同期のあとの資料の案内" }
  );
}

/** 更新のあった作品から1つ選ばせる。**取りやめる道を必ず置く**（6.17.2） */
async function pickWork(
  works: readonly WorkEntry[]
): Promise<WorkEntry | undefined> {
  const items: Array<vscode.QuickPickItem & { work: WorkEntry }> = works.map(
    (work) => ({ label: work.title, work })
  );
  const picked = await showQuickPickKeepingFocus(
    [...items, cancelItem()],
    { title: "設定資料を抽出する作品", placeHolder: "作品を選んでください" }
  );
  return picked && "work" in picked ? picked.work : undefined;
}

function describeForTooltip(work: WorkEntry, status: GitSyncStatus): string {
  if (status.kind !== "tracked") return `- ${work.title}`;
  const parts: string[] = [];
  // 分かれているときは件数の並びではなく、そう読める文にする（設計書5.5.18）
  const diverged = divergenceLine(status);
  if (diverged) parts.push(diverged);
  else {
    if (status.behind > 0) parts.push(`別の環境の変更が未取得 ${status.behind}件`);
    if (status.ahead > 0) parts.push(`この環境の変更が未送信 ${status.ahead}件`);
  }
  // **記録していない変更も出す**（設計書6.15.1）。記録も送信もしていない
  // 原稿は、別の機械からは存在しないのと同じである
  if (status.dirty > 0) parts.push(`まだ記録していない変更 ${status.dirty}件`);
  if (status.unmerged > 0) parts.push(`残す文が決まっていないファイル ${status.unmerged}件`);
  return `- **${work.title}**（${status.branch}）: ${parts.join(" / ")}`;
}


/**
 * 状態を1文で説明する。
 *
 * リポジトリでない・リモートが無いのは**異常ではない**ので、警告にはしない。
 * ただし**そこから抜け出す道は示す。** 状態だけを伝えていた頃は、
 * 作者が次に何をすればよいか分からず、同期機能に触れないままだった。
 */
export function describeStatus(status: GitSyncStatus): string {
  switch (status.kind) {
    case "git_missing":
      return "gitコマンドが見つかりません。Gitを導入すると同期の状態を確認できます。";
    case "not_a_repo":
      return "まだGitで管理していません。「Gitで管理を始める」から始められます。";
    case "no_remote":
      return "送り先（GitHubのリポジトリ）が未設定です。「GitHubのリポジトリとつなぐ」から設定できます。";
    case "detached":
      return "特定のコミットを直接開いています（ブランチ上にありません）。";
    case "no_upstream":
      return `ブランチ「${status.branch}」はまだ送信していません。「はじめて送信する」から送信できます。`;
    case "tracked": {
      const parts: string[] = [];
      // **分かれているときは、そう書く**（設計書5.5.18）。
      // 「未取得3 / 未送信2」だけでは、分かれていることも、
      // 解決が要るかどうかも読み取れなかった（作者の指摘、2026-09-10）
      const diverged = divergenceLine(status);
      if (diverged) parts.push(diverged);
      else {
        if (status.behind > 0) parts.push(`未取得 ${status.behind}件`);
        if (status.ahead > 0) parts.push(`未送信 ${status.ahead}件`);
      }
      if (status.unmerged > 0) parts.push(`残す文が決まっていないファイル ${status.unmerged}件`);
      if (status.dirty > 0) parts.push(`未コミットの変更 ${status.dirty}件`);
      if (parts.length === 0) return `${status.branch}: 同期が取れています。`;
      return `${status.branch}: ${parts.join(" / ")}`;
    }
    case "failed":
      return "同期の状態を確認できませんでした。";
  }
}

/** ステータスバーを押したときの操作選択 */
export async function showGitSyncActions(
  monitor: GitSyncMonitor,
  work: WorkEntry
): Promise<void> {
  type MenuItem = vscode.QuickPickItem & { action: string };
  /*
    **一覧は GitHub の様子を取りに行くのを待たずに開く**（作者の要望 2026-12-05。設計書6.15.1）。
    取りに行くのは最大30秒（`core/git.ts`）で、その間は押しても何も起きないように見えていた。
    取りに行くのは窓と並べて走らせ、窓を閉じても止めない——読んだ結果は見張りの控えに入り、
    ステータスバーの札と一覧の印の更新に使われる
  */
  const previous = monitor.statusFor(work.id);
  const reading = monitor.refresh(work, { fetch: true, notify: false }).catch(
    (error: unknown): GitSyncStatus => {
      logFailure("同期の一覧を開くときの状態の確かめ", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
      return { kind: "failed", detail: "状態を読み込めませんでした" };
    }
  );
  /** 取りに行ったあとの状態。**届くまでは undefined**（その間に出す行は状態に依らない） */
  let status: GitSyncStatus | undefined;

  const picked = await showLoadingPicker<MenuItem>(
    {
      title: gitSyncMenuTitle(work.title),
      placeholder: describeSyncMenuChecking(previous),
      /*
        **確かめている間に出すのは［記録を見る］と「取りやめる」だけ。**［取り込む］［送る］・
        保存・同期・履歴に残す・準備の一手は、どれも取りに行ったあとの状態で決まる。
        前回の控えで出すと、分かれたことに気づかないまま押させてしまう（原稿を守る決まり）
      */
      items: [gitSyncLogEntry()],
      busy: true,
      // **ほかの窓へ移っても閉じない**（実機確認リスト「0.102.7 の画面の見直し」の
      // 【不具合】、2026-10-13 夜）。そろえる流れの入口なので、選ぶ画面と同じにそろえる
      ignoreFocusOut: true,
    },
    async (picker) => {
      const read = await reading;
      status = read;
      picker.update({
        items: buildMenuItems(read),
        busy: false,
        placeholder: describeSyncMenuStatus(read),
      });
    }
  );
  if (!picked) return;
  if (picked.action === "log") {
    showLog();
    return;
  }
  // ここへ来る行は、状態が届いて並べ直したあとにしか出ていない
  if (!status) return;

  function buildMenuItems(read: GitSyncStatus): MenuItem[] {
    const items: MenuItem[] = [];
    // まだ同期を始めていない作品には、次の一手を先頭に出す。
    // 状態を伝えるだけでは、作者はそこから抜け出せない
    const setup = nextSetupStep(read);
    if (setup) {
      items.push({ ...setup, action: "setup" });
    }

    // **文は作者の裁定「案A」（2026-10-13 夜）。** 開発の言葉（main・分かれています・
    // 衝突・退避の枝・未コミット・リモート／ローカル）を出さない。文と並びは
    // `core/gitSyncMenuText.ts`（単体テストで文を見張る）。
    //
    // **送れるなら「保存してそろえる」を先頭に置く**（作者の報告、2026-10-10。設計書6.15.1）。
    // 置き場1つだけを記録して送る道は持たない——記録→取り込み→送信の手順を
    // 2つ持つと片方だけ直して食い違うので、既存の「保存・同期」へ渡す。
    // 記録する手段（履歴に残す）は、GitHubを使わない作者には唯一の使い道になる
    items.push(
      ...buildGitSyncMenuEntries(read, {
        canSaveAndSync: canSaveAndSync(read),
        canRecord: canRecordChanges(read),
      })
    );
    return items;
  }

  if (picked.action === "saveAndSync") {
    await vscode.commands.executeCommand("novelai.saveAndSync");
    return;
  }
  if (picked.action === "commit") {
    // **記録は置き場まるごとに効く**（`git add -A` はリポジトリ全体を見る）。
    // 作品名だけを出すと、その作品だけが記録されると読めてしまう
    const target = buildSyncTarget(
      "root" in status && status.root ? status.root : work.folderPath,
      monitor.knownWorks()
    );
    // **記録のあいだは見張りの数え直しを待たせ、終わったら置き場ぜんぶを
    // 数え直す**（作者の報告、2026-10-05「未記録９がふえました」）。
    // 押した作品だけ数え直すと、同じ置き場の兄弟に古い数が残っていた。
    // 記録しなかった（取りやめ・何も無かった）ときも数え直す——画面の数が
    // 古いことに作者が気づいて押した場合があるため
    await monitor.whileOperating(() => recordChanges(target));
    await monitor.refreshRoot(work, { fetch: false, notify: false });
    return;
  }
  if (picked.action === "setup") {
    // **どこを1つの置き場にするかを先に決める**（設計書5.7.9）。
    // 隣に作品が並んでいれば、まとめる側を先に出して選んでもらう
    const { resolveSyncTarget } = await import("./resolveSyncTarget.js");
    const target = await resolveSyncTarget(work, monitor.knownWorks());
    if (!target) return;
    // 置き場が作品フォルダーと違うなら、状態もそちらで見直す
    // 同じ場所かは登録簿の重複の見方と同じ比べ方で見る（2026-09-24）。
    // 文字列の完全一致だと、末尾の区切りだけ違う同じ場所で状態を読み直していた
    const scoped =
      path.isSameFolder(target.folderPath, work.folderPath)
        ? status
        : await readSyncStatus(target.folderPath);
    // 1手進むごとに状態が変わるので、続けて次の一手を出す
    if (await monitor.whileOperating(() => runSetupStep(target, scoped))) {
      await monitor.refreshRoot(work, { fetch: false, notify: false });
      await showGitSyncActions(monitor, work);
    }
    return;
  }
  if (picked.action === "pull") {
    await monitor.pull(work);
    await collectEditorInboxAfterSync(monitor);
  } else if (picked.action === "push") {
    await monitor.push(work);
    await collectEditorInboxAfterSync(monitor);
  } else if (picked.action === "refresh") {
    // 作者が「数を確かめたい」と押す所なので、置き場ぜんぶを読み直す。
    // 1作品だけでは、知らせは「同期が取れています」なのにステータスバーは
    // 「未記録 9」のまま、という食い違いが出た（2026-10-05）
    await monitor.refreshRoot(work, { fetch: true, notify: false });
    // 一覧の状態の行と同じ文で知らせる（案A。開発の言葉を出さない）
    vscode.window.showInformationMessage(
      `${work.title}：${describeSyncMenuStatus(
        monitor.statusFor(work.id) ?? status
      )}。`
    );
  } else if (picked.action === "log") showLog();
}

/**
 * 同期のあとに、編集部から届いた提案を取り込む（作者の裁定、2026-10-28）。
 *
 * 編集用リポジトリは書庫の同期の対象に入っていないので、別口で取り寄せる。
 * **失敗しても本来の同期は終わっている。** 例外は外へ出さず、ログへ残す。
 * Node（git）を使う部品は動的 import で読む（実装ルール7）。
 */
async function collectEditorInboxAfterSync(
  monitor: GitSyncMonitor
): Promise<void> {
  try {
    const automation = await import("./editingAutomation.js");
    await automation.collectEditorInboxQuietly(monitor.knownWorks());
  } catch (error) {
    logFailure("同期のあとの編集者の提案の取り込み", {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
}

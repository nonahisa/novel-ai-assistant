import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { WorkRegistry } from "../core/workRegistry";
import {
  fetchRemote,
  isAutoWrittenLine,
  fastForwardToMerge,
  settleLearningFiles,
  keepSideOfConflict,
  LEDGER_MAX_OUTPUT,
  parseStatusPorcelainPaths,
  readSyncStatus,
  readUnmergedStages,
  runGit,
  settleAsIs,
  settleAsRemoved,
  showStage,
  WORKTREE_WRITE_TIMEOUT_MS,
  type DivergenceConflicts,
  type GitCommandRunner,
} from "../core/git";
import { describeNameClash, readBlockingTwins, readTwinPlan, renameInFolder, shareText, TWINS_NOT_SETTLED, type TwinPlan } from "../core/caseTwins";
import { IGNORED_CHECK_FAILED, readIgnoredCollisions } from "../core/ignoredCollisions";
import { atomicWriteFile } from "../core/atomicWrite";
import { mergeProposalJsonl } from "../core/editingRepo";
import { countTrackableFiles, hasCommitIdentity } from "../core/gitSetup";
import { commitAllAsking } from "./massDeletionAsk";
import { parkStrandedDraft } from "./strandedDraftNotice";
import { indexLockedText } from "../core/gitFailureReason";
import {
  describeTooLargeToRecord,
  findLargeFilesToRecord,
  type LargeFile,
} from "../core/gitLargeFiles";
import { IGNORE_LARGE_FILES_LABEL, ignoreLargeFiles } from "./largeFilesIgnore";
import { buildSyncTarget, worksInside } from "../core/syncTarget";
import { describeSavedWhileChoosing } from "../core/syncAllPlan";
import {
  describeMergePreview,
  isAppendOnlyPath,
  isAutoWrittenPath,
  mergeTreeArgs,
  parseMergeTree,
  type MergePreview,
} from "../core/mergePreview";
import {
  classifyConflicts,
  readUndecidedSettings,
  type ConflictWalkStart,
} from "../core/divergenceScan";
import {
  decideSettingsConflict,
  type SettingsConflictDecision,
} from "../core/settingsConflictRule";
import {
  containsConflictMarkers,
  describeGuardFailure,
  guardResult,
  unexpectedChanges,
} from "../core/mergeGuard";
import { describeKeepBoth, keepBothExample } from "../core/conflictFile";
import { GIT_END_PATTERN, GIT_START_PATTERN, hasMarkerLines } from "../core/conflictMarkers";
import { isWorkConfigPath } from "../core/workConfigMerge";
import { planPostings } from "../core/postingLedgerGit";
import { POSTINGS_MERGED } from "../core/postingLedgerMerge";
import { placeMergedSettings, placePostings, POSTINGS_NOT_SETTLED, settlePostingsBeforeRecord } from "./postingPlace";
import { isNotFound } from "../core/fileRead";
import { isLearningPath } from "../core/imeWorkLearningPaths";
import {
  logFailure,
  logStep,
  showLog,
  useLogFile,
} from "../core/logger";
import { withCancellableProgress } from "../views/progress";
import type { WalkConflictsResult } from "./resolveConflicts";
import { noticeMissingWorks } from "./missingWorksNotice";
import { findMissingWorks } from "../core/workFolderPresence";
import { readAutoResendSettings } from "./autoResend";
import { isEditorMode } from "../core/actorContext";
import {
  conflictFixHint,
  describeIgnoredCollision,
  finishReviewLabel,
  IDENTITY_MISSING_HINT,
  saveAndSyncLabel,
} from "../core/syncEntryNames";

/**
 * 送るときに押す所の1文（作者の判断 2026-11-01）。
 *
 * **編集者モードでは「保存・同期」は受け取るだけ**なので、「送るときは『保存・同期』を」
 * と言うと押しても送れない。編集者が作者へ送るのは「校閲終了・返却」だけ。
 */
export function describeHowToSend(editor: boolean): string {
  return editor
    ? `作者へ届けるときは「${finishReviewLabel()}」を押してください。`
    : `送信するときは「${saveAndSyncLabel()}」を押してください。`;
}

/**
 * 分岐したときに、畳めるものは畳む（設計書5.5.16／5.5.18）。
 *
 * 作者の指示（2026-08-26）：「重なっていないなら、マージは自動で行ってください」。
 * 作者の指示（2026-09-10）：「設定資料ファイルは作者が書き換えた部分が変わって
 * いなければ、時系列的に新しいほうに自動で合わせてください。本文も同じ個所の
 * 衝突がなければ、自動で合流させる」「別れた分をあわせるは何のためにある
 * 処理ですか？もう少し手軽にできないですか」。
 *
 * ## これまでは行き止まりだった
 *
 * 別のPCとこちらの両方で書き進めると分岐する。取り込みは早送りできるときだけ
 * 行う決まりなので（5.5.1）、拡張機能は
 * 「Gitのクライアントで見比べてから解決してください」としか言えなかった。
 * **プログラマでない作者に、それは手渡せる道ではない。**
 *
 * 5.5.16で「分かれた分を合わせる」（いまの「分岐合流」）を足したが、**作者のものが1件でも衝突したら
 * 畳まない**という決まりのため、実際の置き場では毎回そこで止まっていた。
 * 作者の言葉では「競合がぜんぜん消えません」。**安全側の設計が、そのまま
 * 行き止まりになっていた。**
 *
 * ## いまの決まり（5.5.18）
 *
 * 1. **自動生成物** → この端末の側を残す（作り直せるもの）
 * 1'. **追記型**（履歴・提案・ロック） → **両方の行を残す**。
 *    行が混ざっただけなので、どちらかを選ぶ必要が無い（`core/editHistory.ts`）
 * 2. **設定資料のJSON** → `core/settingsConflictRule.ts` の規則で決める
 *    （作者が書いた部分が同じなら、時系列で新しいほうへ）
 * 3. **決まらなかった設定資料と、本文** → 作者に1件ずつ選んでもらう。
 *    **同じ箇所を両方で書き換えたものだけ**がここに来る（別の箇所は
 *    gitが合流済み）
 *
 * ## 畳む前後で守ること（5.5.16から変えない）
 *
 * 1. **未記録の変更を先に記録する**（汚れているとマージを始められない）
 * 2. **退避の枝を作る**（確定したあとに戻したくなることがある）
 * 3. `--no-commit` で畳み、**確定する前に検査する**
 * 4. 検査：競合マーカーが残っていないか／**取り込んでいないファイルが
 *    変わっていないか**（`core.autocrlf` が効く経路。目では気づけない）
 * 5. 1つでも落ちたら `merge --abort` で戻す
 *
 * **送信はこの関数からはしない。** 同期の中から呼ばれたときは、合流のあとに
 * 呼び出し側が送信の手順へ進む（5.5.1の「外へ出る操作は作者の操作を起点に」は
 * 同期のボタンが起点になっているので守られている）。
 */

export interface ResolveDivergenceDeps {
  registry: WorkRegistry;
  run?: GitCommandRunner;
  /** 済んだあとに状態表示を作り直す */
  monitor?: { refreshAll(options: { fetch: boolean }): Promise<void> };
}

/** 指紋を取る対象。**作者が書くもの**だけを見る */
const WATCHED_EXTENSIONS = [".txt", ".md", ".json", ".jsonl"];

/**
 * 記録の書き先を、その置き場の作品のログへ向ける（0.45.0）。
 *
 * **合わせる相手は「置き場」であって作品ではない。** 1つのリポジトリに
 * 複数の作品が入る（設計書5.7.9）ので、代表として先頭の作品のログへ書く。
 * 登録済みの作品が無い置き場では向けない（書き先が無い）。
 *
 * この先で呼ぶ `reportFold` は置き場しか受け取らないが、ここを通ったあとの
 * 書き先をそのまま使うので、向け直す必要はない。
 */
function useRootLog(deps: ResolveDivergenceDeps, root: string): void {
  const work = worksInside(deps.registry.list(), root)[0];
  if (work) useLogFile(work.folderPath);
}

/** 合わせる相手の置き場 */
export interface FoldTarget {
  root: string;
  label: string;
  upstream: string;
}

/** 規則で決めた1件 */
export interface SettingsResolution {
  file: string;
  /**
   * `merged` は、両側の変更を項目ごとに合わせた中身を置いた
   * （同じ資料を引き継いでいて、変えた項目が重ならなかった。案3、2026-10-01）
   */
  side: "ours" | "theirs" | "merged";
  reason: string;
}

export type FoldOutcome =
  | {
      ok: true;
      /** 退避の枝の名前 */
      backup: string;
      /** 取り込んだファイル数 */
      incoming: number;
      /** 規則で揃えた設定資料 */
      settingsAutoResolved: SettingsResolution[];
      /**
       * 見比べの入口で「全部、新しいほうを採る」を押して片づいた設定資料の件数。
       *
       * **作者が1件ずつ選んだ分と混ぜない**（2026-09-11）。混ぜると、
       * 13件を一括で寄せただけなのに「お選びいただきました」と知らせてしまう
       */
      settingsBulkResolved: number;
      /**
       * 訊かずに片づけた機械の記録（字数・履歴・承認待ちなど）の件数。これがあるときに
       * 「衝突はありませんでした」と言い切らないための数
       */
      machineRecords?: number;
      /** 作者が1件ずつ選んだファイル。**訊いた回数と同じ数**（別々の名前に変えた1組は、片方の名前だけを入れる） */
      manuscriptConflicts: string[];
      /**
       * 「両方とも残す」で作った別ファイル（置き場からの道）。
       * 選ぶ一覧には名前を出さないので、済んだあとの知らせで名前を出す
       */
      sideFiles?: string[];
      /** 残す文を選んでいる間に保存されて、まだ記録していないファイル（置き場の根からの道） */
      unrecorded?: string[];
    }
  | {
      ok: false;
      reason: string;
      authored?: string[];
      /**
       * 作者が選ぶ画面を閉じて（取りやめて）やめた（2026-10-13 夜）。
       * 失敗の窓ではなく「途中でやめました。続けるには…」の知らせにする
       * （`describeFoldFailureNotice`）
       */
      stoppedByAuthor?: boolean;
      /**
       * 合わせる前の形へ戻しきれなかった。「原稿は元のままです」と言わないための印
       */
      notRestored?: boolean;
      /**
       * GitHub に送れない大きさで記録を止めたときの、まだ git に入っていないファイル
       * （設計書5.5.21）。あれば失敗の窓に［.gitignore に足す］を出す
       */
      tooLarge?: { root: string; files: LargeFile[] };
      /** 手元で同期から外してあるファイルが上書きされるので止めた（`reason` に名前と直し方がある） */
      ignoredFiles?: string[];
      /** 大小・濁点だけ違う名前で止めた。どちらの文を残すか選んでも同じわけで止まるので、選ぶ画面へ案内しない */
      nothingToChoose?: boolean;
    };

/**
 * 作者が1件ずつ選ぶところ。
 *
 * **差し替えられる形にしてある。** 本物のgitで規則の分岐を確かめるには、
 * 画面を出さずに答えを決められる必要がある（試験でしか使わない）。
 */
export type ConflictWalker = (input: {
  root: string;
  label: string;
  files: string[];
  run: GitCommandRunner;
  /** 確認の窓で選んだ始め方。あれば入口の窓を出さない（案2） */
  start?: ConflictWalkStart;
}) => Promise<WalkConflictsResult>;

export interface FoldOptions {
  progress?: { report(value: { message?: string }): void };
  walk?: ConflictWalker;
  /**
   * 作者に選んでもらうものが残ったときに、どうするか（既定は `"walk"`）。
   *
   * `"stop"` は**選ぶ画面を開かずに、合わせるのをやめて元へ戻す。**
   * 開いたときの点検（`handoffSync.ts`）が使う。作者が何も押していないのに
   * 選ぶ画面が出るのは、「重なったら止めて訊く」（設計書6.15.1）に届かない。
   * 点検は名前でしか重なりを見ないので、名前を変えたファイルは
   * 「重ならない」と判断したまま、実際に合わせるとぶつかることがある
   */
  authorChoice?: "walk" | "stop";
  /**
   * 作者が押していない自動の経路（開いたときの点検）から呼ぶか。
   *
   * **自動の経路では記録（コミット）しない**（設計書6.15.1）。真のときは
   * 「合わせる前の自動保存」をしない。点検は執筆量の記録（`.aiwriter/stats/`）
   * を未記録に数えないので、統計だけが変わった置き場ではここまで来る
   * （残課題 F6）。統計は未記録のまま合わせ、次に作者が記録するときに入る。
   * 統計のほかに未記録があれば、合わせずに断る（点検が手前で止めているはずで、
   * ここへ来たら状態が変わったということ）
   */
  automatic?: boolean;
  /**
   * 見比べの始め方（作者の裁定、2026-10-01 案2）。
   *
   * 確認の窓（［同期する］・［合わせる］）で先に選んでもらったものを、
   * 見比べ（`walk`）へそのまま渡す。**入口の窓を続けて出さないため。**
   * 渡さなければ、これまでどおり入口の窓で訊く
   */
  start?: ConflictWalkStart;
}

export async function resolveDivergence(
  deps: ResolveDivergenceDeps,
  work?: WorkEntry
): Promise<void> {
  const run = deps.run ?? runGit;
  const target = await pickTarget(deps, work, run);
  if (!target) return;

  const { root, label } = target;
  useRootLog(deps, root);

  /*
    **同じ置き場に、フォルダーが無い作品があれば合わせない**（2026-11-14。「すべて同期」と
    同じ決まり。設計書5.5.14）。合わせる前の自動保存（`foldDivergence`）が `git add -A` で
    移した作品の削除まで記録し、合流も作業木へ書き戻す。取りに行く前に止める（窓を待たせない）。
    作品1つの同期から合わせる道（`gitSync.ts` の `foldDiverged`）は、あちらで先に止めている
  */
  const inside = worksInside(deps.registry.list(), root);
  const gone = await findMissingWorks(inside);
  if (gone.length > 0) {
    noticeMissingWorks(inside.find((one) => !gone.includes(one))?.folderPath, gone);
    return;
  }

  const outcome = await withCancellableProgress(
    "2台の原稿を確認しています…",
    async (progress, token) => {
      progress.report({ message: "もう1台の変更を、GitHubから受信しています…" });
      await fetchRemote(root, run);
      if (token.isCancellationRequested) return undefined;

      const status = await readSyncStatus(root, run);
      if (status.kind !== "tracked") return { kind: "not_tracked" as const };
      if (status.ahead === 0 || status.behind === 0) {
        return { kind: "not_diverged" as const, ahead: status.ahead, behind: status.behind };
      }

      progress.report({ message: "同期できるかを確認しています…" });
      const preview = parseMergeTree(
        await run(mergeTreeArgs("HEAD", status.upstream), root, 60_000)
      );
      // 規則で決まらない設定資料があるか（案2）。確認の窓のボタンが変わる。
      // 調べられなければ undefined（設定資料は全部、選ぶ側に数える）
      const undecidedSettings =
        preview.kind === "unsupported" || preview.kind === "failed"
          ? undefined
          : await readUndecidedSettings(
              root,
              status.upstream,
              classifyConflicts(preview.conflicts).settings,
              run
            );
      return { kind: "ready" as const, status, preview, undecidedSettings };
    }
  );
  if (!outcome) return;

  if (outcome.kind === "not_tracked") {
    void vscode.window.showInformationMessage(
      `「${label}」は、GitHubと接続していません。`
    );
    return;
  }
  if (outcome.kind === "not_diverged") {
    void vscode.window.showInformationMessage(describeNotDiverged({ label, ...outcome, editor: isEditorMode() }));
    return;
  }

  const { status, preview, undecidedSettings } = outcome;
  if (preview.kind === "unsupported" || preview.kind === "failed") {
    void vscode.window.showWarningMessage(describeMergePreview(preview));
    logFailure("分岐の判定に失敗", { 置き場: label, 詳細: preview.detail ?? "" });
    return;
  }

  // **作者のものが衝突していても、もう行き止まりにしない**（設計書5.5.18）。
  // 何が起きるかを先に見せ、押されたら1件ずつ選んでもらう。
  // **選び方もこの窓で訊く**（案2、2026-10-01）——見比べの入口の窓を続けて出さない
  // 窓の文（送るか送らないか）を事実に合わせるため、送り直しの設定を読む
  // （既定は入っている。読めない値は既定どおり「送る」側に数える——
  // 送らないと言って送るほうが、作者にとって悪い食い違いなので）
  const autoResend = readAutoResendSettings().enabled !== false;
  const start = await confirm(
    label,
    status.behind,
    status.ahead,
    preview,
    undecidedSettings,
    autoResend
  );
  if (!start) return;

  const result = await withCancellableProgress(
    "2台の原稿を同期しています…",
    async (progress) =>
      foldDivergence(
        deps,
        { root, label, upstream: status.upstream },
        { progress, start }
      )
  );
  if (!result) return;

  await reportFold(deps, label, result, { sending: false, autoResend, editor: isEditorMode() });
}

/**
 * 分かれていない（進みか遅れのどちらかが0）ときの知らせ。**片方だけ進んでいるのは「そろっている」ではない**
 * ——受け取っていない・送っていない原稿があるのに「作業は要りません」と言っていた
 */
export function describeNotDiverged(input: { label: string; ahead: number; behind: number; editor: boolean }): string {
  if (input.behind > 0) {
    return (
      `「${input.label}」には、もう1台での変更のうち、このパソコンに未取り込みのものがあります。` +
      `「${saveAndSyncLabel()}」を押すと取り込みます。`
    );
  }
  if (input.ahead > 0) {
    return `「${input.label}」には、GitHub へ未送信の変更があります。${describeHowToSend(input.editor)}`;
  }
  return (
    `「${input.label}」は、2台の原稿が同期済みです（操作は必要ありません）。` +
    // 編集者モードの「保存・同期」は受け取るだけ（作者の判断 2026-11-01）
    (input.editor
      ? `受信は「${saveAndSyncLabel()}」、作者への送信は「${finishReviewLabel()}」でできます。`
      : `送信と取り込みは「${saveAndSyncLabel()}」でできます。`)
  );
}

/** どの置き場を畳むか。作品が指定されなければ、登録の先頭から根をたどる */
async function pickTarget(
  deps: ResolveDivergenceDeps,
  work: WorkEntry | undefined,
  run: GitCommandRunner
): Promise<{ root: string; label: string } | undefined> {
  const works = deps.registry.list();
  if (works.length === 0) {
    void vscode.window.showInformationMessage("登録されている作品がありません。");
    return undefined;
  }

  const chosen = work ?? works[0];
  const status = await readSyncStatus(chosen.folderPath, run);
  const root = "root" in status && status.root ? status.root : chosen.folderPath;
  return { root, label: buildSyncTarget(root, works).label };
}

/**
 * 押す前に見せる文面を組む。
 *
 * **画面から切り離してある**——出るかどうかは実機でしか見られないが、
 * 「取り込む件数」「こちらに残る件数」「作者が選ぶ件数」が本当に入って
 * いるかは、ここだけを呼べば機械で確かめられる。
 */
export function describeDivergenceConfirm(input: {
  label: string;
  behind: number;
  ahead: number;
  autoWritten: number;
  /** 追記型（履歴・提案・ロック）の件数。**両方の行を残す** */
  appendOnly?: number;
  /** 規則で揃える見込みの設定資料の件数 */
  settings?: number;
  /**
   * 規則で決まらず、作者が選ぶ見込みの設定資料の件数（案2、2026-10-01）。
   * 1件以上なら、窓に選び方のボタン（新しいほうへ／1件ずつ）を並べる
   */
  settingsToChoose?: number;
  /** 作者が1件ずつ選ぶことになる本文の件数 */
  manuscripts?: number;
  /**
   * 自動の送り直し（`novelai.git.autoResend`）が入っているか。
   *
   * **そろえたあと、送り直しが数分のうちに GitHub へ送る**（そろえた記録は
   * 「送っていない記録」になり、相手より遅れてもいないため）。
   * 2026-10-11、窓に「GitHubへは送信しません」と書いてあったのに、
   * 1分後に送られていた（作者の実機確認）。**窓の文は事実に合わせる**
   */
  autoResend: boolean;
  /**
   * 「両方とも残す」で作られる別ファイルの名前の例（`keepBothExample`）。
   * 選ぶ原稿があるときだけ、何が起きるかを例つきで添える（作者、2026-10-13 夜
   * 「どうやって統合するかわからない」）
   */
  sideExample?: string;
  /** 編集者モードか。送る所の案内を「校閲終了・返却」へ分ける（`describeHowToSend`） */
  editor?: boolean;
}): { message: string; detail: string; buttons: string[] } {
  const label = `「${input.label}」`;
  const toChoose = input.settingsToChoose ?? 0;
  const manuscripts = input.manuscripts ?? 0;
  // **窓に出すのは、作者が判断に使うことだけ**（作者の裁定、2026-10-11）。
  // 自動で書かれるもの・履歴・設定資料の内訳は作品のログへ回す
  // （`describeDivergenceBreakdown`）。ここに並べると、読む所が分からない
  const lines = ["もう1台の変更を取り込み、このパソコンの変更も残します。"];
  if (manuscripts > 0) {
    lines.push(
      `同じ箇所を両方で変更した原稿が ${manuscripts}件あります。` +
        "このあと両方の文を並べて表示します。残すほうを選んでください。"
    );
    lines.push(describeKeepBoth(input.sideExample));
  }
  if (toChoose > 0) {
    // ボタンが3つに増える理由が分かるように、これだけは窓に残す
    lines.push(
      `作者が書いた項目が両方で違う設定資料が ${toChoose}件あります。` +
        "下のボタンで決め方を選んでください。" +
        "「新しいほうへ」は資料を丸ごと新しいほうにするため、古い側のメモも失われます。"
    );
  }
  lines.push(
    input.autoResend
      ? "同期が終わると、数分以内に自動でGitHubへ送信します。"
      : `GitHubへは送信しません。${describeHowToSend(input.editor ?? false)}`
  );

  return {
    message: input.autoResend
      ? `${label}：2台の原稿を同期して、GitHubへ送信します。`
      : `${label}：2台の原稿を同期します。`,
    detail:
      `${lines.join("\n")}\n\n` +
      "途中で中止すれば、原稿は元のままです。同期したあとでも、同期する前の状態へ戻せます。",
    buttons: toChoose > 0 ? [MERGE_NEWEST, MERGE_ONE_BY_ONE] : [MERGE],
  };
}

/**
 * 確認の窓から外した内訳を、作品のログへ1行で残す文（作者の裁定、2026-10-11）。
 *
 * **黙って片方へ寄せたことにしない**（5.5.18）ために、窓から外しても
 * どこかには残す。開発側が「何がどう片づく見込みだったか」を追えるように。
 */
export function describeDivergenceBreakdown(input: {
  label: string;
  behind: number;
  ahead: number;
  autoWritten: number;
  appendOnly?: number;
  settings?: number;
  settingsToChoose?: number;
  manuscripts?: number;
}): string {
  return (
    `同期する前の見込み（${input.label}／もう1台の記録 ${input.behind}件・` +
    `このパソコンの記録 ${input.ahead}件／自動で書かれるもの ${input.autoWritten}件は` +
    `このパソコンの側／追記型 ${input.appendOnly ?? 0}件は両方の行／` +
    `設定資料 ${input.settings ?? 0}件（作者が選ぶ ${input.settingsToChoose ?? 0}件）／` +
    `作者が選ぶ原稿 ${input.manuscripts ?? 0}件）`
  );
}

/** 確認の窓のボタン。**押された文字で分けるので、定数を1か所に置く** */
const MERGE = "そろえる";
const MERGE_NEWEST = "そろえる（設定資料は新しいほうへ）";
const MERGE_ONE_BY_ONE = "そろえる（1件ずつ選ぶ）";

/** 押されたボタンを見比べの始め方へ。押さずに閉じたら undefined（合わせない） */
function mergeChoiceOf(answer: string | undefined): ConflictWalkStart | undefined {
  if (answer === MERGE_NEWEST) return "newest";
  if (answer === MERGE_ONE_BY_ONE) return "oneByOne";
  if (answer === MERGE) return "manuscriptsOnly";
  return undefined;
}

/**
 * 押す前に、何が起きるかを見せる。**選び方もここで訊く**（案2、2026-10-01）。
 * 押さずに閉じたら undefined（合わせない）
 */
async function confirm(
  label: string,
  behind: number,
  ahead: number,
  preview: MergePreview,
  undecidedSettings: readonly string[] | undefined,
  autoResend: boolean
): Promise<ConflictWalkStart | undefined> {
  const classified = classifyConflicts(preview.conflicts);
  const counts = {
    label,
    behind,
    ahead,
    autoWritten: classified.autoWritten.length,
    appendOnly: classified.appendOnly.length,
    settings: classified.settings.length,
    // 調べられなかったら全部を選ぶ側に数える（安全な側）
    settingsToChoose: (undecidedSettings ?? classified.settings).length,
    manuscripts: classified.manuscripts.length,
  };
  logStep(describeDivergenceBreakdown(counts));
  const text = describeDivergenceConfirm({
    ...counts,
    autoResend,
    sideExample: keepBothExample(classified.manuscripts, new Date()),
    editor: isEditorMode(),
  });
  const answer = await vscode.window.showInformationMessage(
    text.message,
    { modal: true, detail: text.detail },
    ...text.buttons
  );
  return mergeChoiceOf(answer);
}

/**
 * 実際に畳む。**検査に1つでも落ちたら戻す**
 *
 * **画面の確認は挟まない。** 同期の流れの中から呼ぶためである
 * （作者の指示、2026-09-10：「もう少し手軽にできないですか」）。
 * 作者に選んでもらうところ（`walk`）だけは、性質上どうしても画面が要る。
 */
export async function foldDivergence(
  deps: ResolveDivergenceDeps,
  target: FoldTarget,
  options: FoldOptions = {}
): Promise<FoldOutcome> {
  const overwritten = new Map<string, Uint8Array>();
  const outcome = await foldChecked(deps, target, options, overwritten);
  // 合流の途中で戻しきれなかった所へは書かない
  if (!outcome.ok && !outcome.notRestored) await putBackIgnored(target.root, overwritten);
  return outcome;
}

/**
 * 合わせるのをやめたとき、同期から外してあるファイルを元の中身へ戻す。`merge --abort` は、合流が置いた
 * ファイルを消すので、「上書きされてよい」と通したもの（中身が同じ・作り直せる）が手元から無くなる
 */
async function putBackIgnored(root: string, before: ReadonlyMap<string, Uint8Array>): Promise<void> {
  for (const [file, bytes] of before) {
    const at = paths.join(root, file);
    try {
      if (await isPresent(at)) continue;
      await vscode.workspace.fs.createDirectory(paths.toUri(paths.dirname(at)));
      await vscode.workspace.fs.writeFile(paths.toUri(at), bytes);
    } catch (error) {
      logFailure("合わせるのをやめたあと、同期から外してあるファイルを戻せなかった", {
        ファイル: file,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

async function foldChecked(
  deps: ResolveDivergenceDeps,
  target: FoldTarget,
  options: FoldOptions,
  /** 上書きされてよいと通したファイルの、合わせる前の中身（控える先） */
  overwritten: Map<string, Uint8Array>
): Promise<FoldOutcome> {
  const run = deps.run ?? runGit;
  const { root, label, upstream } = target;
  useRootLog(deps, root);
  const report = (message: string) => options.progress?.report({ message });
  // 残っていると、合わせた記録のあとに git が古い書きかけを原稿へ当て直す
  await parkStrandedDraft(root, run);

  // **自動の経路では、統計のほかに未記録があれば合わせない。** 書きかけを
  // 履歴へ入れないため（6.15.1）。退避の枝を作る前に見る（断るなら枝は要らない）
  if (options.automatic) {
    const authored = await countAuthoredPending(root, run);
    if (authored === undefined || authored > 0) {
      return {
        ok: false,
        reason:
          authored === undefined
            ? "作業ツリーの状態を読み込めなかったため、自動では合わせませんでした。"
            : `記録していない変更が${authored}件あるため、自動では合わせませんでした。`,
      };
    }
  }

  // **記録してから枝を作る**（作者の裁定、2026-10-25 夜）。枝を先に作ると、
  // 枝は書きかけの無い状態を指し、枝から戻したときに書きかけが消えて見える
  report("未記録の変更を記録しています…");
  // 自動の経路では記録しない（上で、残っているのは統計だけだと確かめてある）
  const pending = options.automatic ? 0 : await countTrackableFiles(root, run);
  if (pending > 0) {
    if (!(await hasCommitIdentity(root, run))) {
      return {
        ok: false,
        reason: IDENTITY_MISSING_HINT,
      };
    }
    // **GitHub に送れない大きさのファイルがあれば記録しない**（設計書5.5.21）。控えのブランチを
    // 作る前に止める（断るならブランチは要らない）。ログには道とバイト数を残す
    const large = await findLargeFilesToRecord(root, run);
    if (large.files.length > 0) {
      logFailure("合わせる前の自動保存：GitHub に送れない大きさのファイルがあるので記録しなかった", {
        置き場: label,
        ファイル: large.files.map((one) => `${one.path}（${one.size}バイト）`).join("、"),
      });
      const untracked = large.files.filter((one) => one.untracked);
      return {
        ok: false,
        reason: describeTooLargeToRecord(large.files),
        ...(untracked.length > 0 ? { tooLarge: { root: large.root, files: untracked } } : {}),
      };
    }
    // ここへ来るのは作者が押した道だけ（自動の経路は上で記録を飛ばす）なので、まとめて消えた形は訊ける
    const committed = await commitAllAsking(
      root,
      `合わせる前の自動保存（${pending}件）`,
      run,
      "record"
    );
    if (!committed.ok) {
      if (committed.stopped && committed.detail) return { ok: false, reason: committed.detail };
      logFailure("合わせる前の自動保存ができなかった", { 置き場: label, 詳細: committed.detail ?? "" });
      return { ok: false, reason: indexLockedText(committed.detail) ?? describeNotStarted("このパソコンで直した内容を記録できなかった") };
    }
  }

  report("同期する前のバックアップを作成しています…");
  const backup = backupBranchName();
  const branched = await run(["branch", backup], root, 15_000);
  if (branched.code !== 0) {
    logFailure("そろえる前の控えのブランチを作れなかった", { 置き場: label, 詳細: (branched.stderr || branched.stdout).trim() });
    return {
      ok: false,
      reason: indexLockedText(branched.stderr) ?? describeNotStarted("同期する前のバックアップを作成できなかった"),
    };
  }

  /*
    **前の合流が、残す文を決め終わったあと、記録の前で止まっていることがある**（食い違ったまま止まった
    置き場から［残す文を選ぶ］で抜けたとき）。そのまま次の合流を始めると git が断り、戻すと選んだ文が
    無かったことになる。先に記録して終わらせる
  */
  if (!options.automatic && (await isMerging(root, run)) && (await unmergedFiles(root, run)).length === 0) {
    // git が行で黙って合わせた投稿の記録は、この道でも話の並びに合わせる
    if (!(await settlePostingsBeforeRecord(root, run))) return { ok: false, reason: POSTINGS_NOT_SETTLED };
    const concluded = await run(["commit", "--no-edit"], root, 60_000);
    if (concluded.code !== 0) return notRecorded(label, concluded);
  }

  report("原稿の状態を記録しています…");
  const before = await fingerprints(root, run);

  // 外してあるファイルの確かめは、合流のすぐ前に置く（間にできたファイルは、git が断らずに上書きする）。
  // **ここで先頭の記録を1回だけ決め、確かめと合流の両方に使う。** 名前（origin/main）で渡すと、
  // 間に取り寄せが入ったとき、確かめていない記録が入る
  const resolvedTarget = await run(["rev-parse", "-q", "--verify", `${upstream}^{commit}`], root, 15_000);
  const incomingCommit = resolvedTarget.stdout.trim();
  // git は、同期から外してあるファイルを合流で黙って上書きする
  const ignored =
    resolvedTarget.code === 0 && incomingCommit !== ""
      ? await readIgnoredCollisions(root, incomingCommit, "merge", run)
      : undefined;
  if (ignored === undefined || ignored.stop.length > 0) {
    await dropUnusedBackup(root, backup, run);
    if (ignored === undefined && resolvedTarget.code === 0 && (await hasNoCommonStart(root, incomingCommit, run))) {
      return { ok: false, reason: NO_COMMON_START };
    }
    return ignored === undefined
      ? { ok: false, reason: `${IGNORED_CHECK_FAILED}。もう一度お試しください。` }
      : { ok: false, reason: describeIgnoredCollision(ignored.stop), ignoredFiles: ignored.stop };
  }
  for (const file of ignored.passed) {
    const bytes = await readBytes(paths.join(root, file));
    if (bytes) overwritten.set(file, bytes);
  }

  // 大文字と小文字だけが違う名前の片方が消えて届くと、git は残るほうの話のファイルまで消す（受付 T0113）
  const plan = await readTwinPlan(root, incomingCommit, "merge", run);
  if (plan?.clash) {
    await dropUnusedBackup(root, backup, run);
    return { ok: false, reason: describeNameClash(plan.clash), nothingToChoose: true };
  }
  if (!plan) {
    await dropUnusedBackup(root, backup, run);
    return { ok: false, reason: `${TWINS_NOT_SETTLED}。`, nothingToChoose: true };
  }
  if (plan.drop.length > 0 || plan.arrive.length > 0) return await mergeAsPlanned(deps, { root, label, upstream, incoming: incomingCommit, backup }, plan, options);

  report("同期しています…");
  // 学習した文字変換の記録が手元で変わっていると、git が合流ごと断る。元に戻しておく
  await settleLearningFiles(root, run);
  // **確定させずに畳む。** 検査に落ちたときに戻せるようにするため
  const merged = await run(
    // 作者の設定（merge.autoStash）で、合わせている間に保存した文が退避されないようにする（早送りと同じ）
    [
      "-c",
      "merge.autoStash=false",
      "merge",
      "--no-commit",
      "--no-ff",
      // 番号で渡すので、履歴の件名は名前で書く
      "-m",
      `Merge remote-tracking branch '${upstream}'`,
      incomingCommit,
    ],
    root,
    WORKTREE_WRITE_TIMEOUT_MS
  );
  if (merged.code < 0) {
    // 時間切れ・異常終了。止まったのは外側の git だけで、中の git がまだ書き換えていることがある。
    // **戻しにも行かない**（書き換えと戻しがぶつかる）
    logFailure("合わせる git が途中で切れた", { 置き場: label, 詳細: (merged.stderr || merged.stdout).trim() });
    return {
      ok: false,
      reason: describeMergeCut(),
      notRestored: true,
    };
  }

  if (merged.code === 0 && !(await isMerging(root, run))) {
    // 合わせるものがもう無い（上で前の合流を記録し終えて、もう1台の分がすべて入った）
    return {
      ok: true,
      backup,
      incoming: 0,
      settingsAutoResolved: [],
      settingsBulkResolved: 0,
      manuscriptConflicts: [],
    };
  }

  await shareText(plan, run);

  // 規則で戻したファイル。**触ってよい側に数える**——
  // gitが書き戻すときに改行の自動変換が入るため、中身が同じでも
  // バイトは変わりうる（実際に試験で捕まえた）
  const resolved: string[] = [];
  const settingsAutoResolved: SettingsResolution[] = [];
  let manuscriptConflicts: string[] = [];
  let settingsBulkResolved = 0;
  let machineRecords = 0;
  // 「両方とも残す」で作った別ファイル。**記録の直前まで git へ足さない**（下）
  let sideFiles: string[] = [];
  /** 選ぶ窓の間に作者が手を入れ、控えへ写したファイル。このあと戻したときに、控えの場所を言う */
  let kept: string[] = [];
  /** 選ぶ窓を出す直前と、閉じた直後の指紋。窓を出さなければ無い */
  let choosing: { opened: Map<string, string>; closed: Map<string, string> } | undefined;

  // 話数で呼ぶ作品の投稿の記録は、残す文が全部決まってから合わせる（印がどの話の物かは、話の並びで決まる）
  const postings = await planPostings(root, incomingCommit, run);
  if (!postings) return await abort(root, run, "投稿の記録と話の並びを確認できませんでした。もう一度お試しください");
  const later = new Set(postings.map((job) => job.file));

  const unresolved = await unmergedFiles(root, run);
  if (unresolved.length === 0 && merged.code !== 0) {
    // git の英語の文は画面に出さず、ログへ（実装ルール5）。原因は当てず、次にできることを1つ言う
    logFailure("合わせられなかった", { 置き場: label, 詳細: (merged.stderr || merged.stdout).trim() });
    const twins = await findNamesOnOneFile(root, incomingCommit, run);
    const same = await readBlockingTwins(root, run);
    const blocking = same && describeNameClash(same);
    const locked = indexLockedText(merged.stderr);
    const named = (twins && describeNamesOnOneFile(twins)) ?? blocking;
    if (!locked && named) return { ...(await abort(root, run, named)), nothingToChoose: true };
    return await abort(
      root,
      run,
      locked ??
        "もう1台の直しを取り込めませんでした（詳しくはログにあります）。" +
          "ほかのアプリで原稿を開いていれば閉じてから、もう一度お試しください"
    );
  }

  if (unresolved.length > 0) {
    report("食い違いを処理しています…");
    await keepWorkConfigReadable(root, unresolved, run);
    const waiting = await settleRemovedByBoth(root, unresolved, run);
    // ここで片づけた分も、合流が触ってよいもの（改行を変える設定の git は、置き直すと改行が変わる）
    resolved.push(...unresolved.filter((file) => !waiting.includes(file)));
    const classified = classifyConflicts(waiting.filter((file) => !later.has(file)));

    // 1・2. 規則で決まるもの（自動で書かれるもの・追記型の記録・設定資料）
    const settled = await settleByRule(root, classified, run);
    resolved.push(...settled.resolved);
    settingsAutoResolved.push(...settled.settings);
    machineRecords = settled.resolved.length - settled.settings.length;
    if (settled.failed) return await abort(root, run, settled.failed);
    const undecided = settled.undecided;

    // 3. 残りは作者が選ぶ。**同じ箇所を両方で書き換えたものだけ**が来る
    const forAuthor = [...undecided, ...classified.manuscripts];
    if (forAuthor.length > 0 && options.authorChoice === "stop") {
      // **選ぶ画面は、作者が押したときだけ開く。** ここでは合わせるのを
      // やめて戻し、何が残ったかだけを返す（知らせと口は呼び出し側が出す）
      const undone = await undoMerge(root, run);
      if (!undone.restored) return describeNotUndone(undone, forAuthor);
      await dropUnusedBackup(root, backup, run);
      return {
        ok: false,
        reason: describeAuthoredStop(forAuthor) + describeEditedWhileChoosing(undone.kept),
        authored: forAuthor,
      };
    }
    if (forAuthor.length > 0) {
      const walk = options.walk ?? defaultWalk;
      // 後回しの投稿の記録も、まだ決まっていない（やめると合わせる前へ戻る）ので一緒に見る
      const watched = [...forAuthor, ...later];
      const shown = await hashesOf(root, watched);
      const opened = await fingerprints(root, run);
      let walked: WalkConflictsResult;
      try {
        walked = await walk({
          root,
          label,
          files: forAuthor,
          run,
          start: options.start,
        });
      } catch (error) {
        const keepEdited = () => keepEditedWhileChoosing(root, watched, shown, []);
        const edited = await keepEdited();
        if (edited.failed.length > 0) return notRestoredToKeep(edited.failed, forAuthor, edited.kept);
        return await abort(
          root,
          run,
          `見比べの途中で問題が起きました: ${
            error instanceof Error ? error.message : String(error)
          }`,
          edited.kept,
          keepEdited
        );
      }
      if (walked.aborted) {
        // **途中でやめたら全部戻す作りは変えない**（原稿が半分だけ入れ替わった
        // 状態を作らない）。作者がやめたときは、続け方を知らせで示す
        const decided = [...walked.resolved, ...walked.bulkResolved];
        const keepEdited = () => keepEditedWhileChoosing(root, watched, shown, decided);
        const edited = await keepEdited();
        const copied = [...(walked.kept ?? []), ...edited.kept];
        if (edited.failed.length > 0) return notRestoredToKeep(edited.failed, forAuthor, copied);
        const undone = await undoMerge(root, run, keepEdited);
        if (!undone.restored) return describeNotUndone(undone, forAuthor, copied);
        copied.push(...undone.kept);
        if (walked.unavailable) {
          return {
            ok: false,
            reason: describeAuthoredStop(forAuthor) + describeEditedWhileChoosing(copied),
            authored: forAuthor,
          };
        }
        return {
          ok: false,
          reason: describeFoldStopped(forAuthor) + describeEditedWhileChoosing(copied),
          authored: forAuthor,
          stoppedByAuthor: true,
        };
      }
      // 検査の白紙は「触ってよい側」なので、**一括で寄せた分もここへ足す**。
      // 落とすと、gitが書き戻したときの改行の違いだけで検査が落ちる
      resolved.push(...walked.resolved, ...walked.bulkResolved);
      // 2台で別々の名前に変えた話は、2つの名前を1回で訊く。知らせの件数も1件にする
      const secondNames = new Set(walked.secondNames ?? []);
      manuscriptConflicts = walked.resolved.filter((file) => !secondNames.has(file));
      settingsBulkResolved = walked.bulkResolved.length;
      sideFiles = [...(walked.sideFiles ?? [])];
      kept = [...(walked.kept ?? [])];
      choosing = { opened, closed: await fingerprints(root, run) };
    }

    // 選び終わっても未解決が残っているなら、こちらの読み違いである。
    // **中途半端に確定した状態で記録しない**
    const left = (await unmergedFiles(root, run)).filter((file) => !later.has(file));
    if (left.length > 0) {
      logFailure("合わせたあとも、決まっていないファイルが残った", { 置き場: label, ファイル: left.join("、") });
      const twins = await findCaseTwins(root, left, incomingCommit, run);
      if (twins) return { ...(await abort(root, run, describeNamesOnOneFile(twins), kept)), nothingToChoose: true };
      return await abort(
        root,
        run,
        `まだ解決できていないファイルが残っています：${left.slice(0, 3).join("、")}。もう一度お試しください`,
        kept
      );
    }
  }

  if (postings.length > 0) {
    report("投稿の記録を、話の並びに合わせています…");
    const settled = await placePostings(root, postings, sideFiles, run);
    if (settled.failed) return await abort(root, run, `${settled.failed} を合わせられませんでした`, kept);
    resolved.push(...settled.changed);
    settingsAutoResolved.push(...settled.changed.map((file) => ({ file, side: "merged" as const, reason: POSTINGS_MERGED })));
  }

  report("取り込んだ中身を確認しています…");
  const incoming = await stagedFiles(root, run);
  // 印つきのまま記録されて届いた追記型の記録は、印の行だけ落として両方の行を
  // 残す。**衝突にはならないので上の片づけを通らず**、検査で毎回止まっていた。
  // 追記型に限るので、原稿や設定資料の印はこれまでどおり下の検査が止める
  const cleaned = await cleanAppendOnlyMarkers(root, incoming, run);
  if (cleaned === undefined) {
    return await abort(root, run, "競合の印が残った記録を処理できませんでした", kept);
  }
  if (cleaned.length > 0) {
    resolved.push(...cleaned);
    logStep(
      `競合の印つきで届いた追記型の記録 ${cleaned.length}件は、印の行を落として両方の行を残しました`
    );
  }
  // 自動の道では、印つきの本文を作者の見ていない所で原稿へ入れない（前からの決まり）。押した道は、
  // 前から GitHub にあった印では止めない（`markersFromThisMerge`）
  const marked = await filesWithMarkers(root, incoming);
  const markers = options.automatic ? marked : await markersFromThisMerge(root, incomingCommit, marked, run);
  const after = await fingerprints(root, run);
  // **選ぶ窓が出ている間の変化は見ない。** その間に git が触るのは、作者に訊いたファイルだけ（`resolved` に入る）で、
  // ほかの変化は作者がほかの話を保存したもの。混ぜて見ると、関係ない話を1つ保存しただけで選んだ分が全部戻る。
  // git が書き換えうる窓の前と後は、今までどおり見る
  const expected = [...incoming, ...resolved];
  const guard = guardResult(
    markers,
    choosing
      ? [...new Set([...unexpectedChanges(before, choosing.opened, expected), ...unexpectedChanges(choosing.closed, after, expected)])]
      : unexpectedChanges(before, after, expected)
  );

  if (!guard.ok) {
    const undone = await undoMerge(root, run);
    if (!undone.restored) return describeNotUndone(undone, undefined, kept);
    return {
      ok: false,
      reason:
        "合わせた内容に問題が見つかったため、元に戻しました。\n" +
        describeGuardFailure(guard) +
        describeEditedWhileChoosing([...kept, ...undone.kept]),
    };
  }

  // 「両方とも残す」の別ファイルを、そろえた記録へ一緒に入れる
  // （作者の裁定、2026-10-11「一緒に送る」。もう1台でも写しが読めるように）。
  // **検査のあと・記録の直前に足す。** 選んだ直後に索引へ入れると、途中で
  // やめたときの `merge --abort` が索引ごと戻し、写しが作業ツリーから消えうる
  // （`resolveDivergence.test.ts` の裏づけの試験）。新しいファイルなので
  // 検査の指紋（追跡しているファイルだけ）には入っておらず、検査を乱さない
  if (sideFiles.length > 0) {
    const added = await run(["add", "--", ...sideFiles], root, 15_000);
    if (added.code !== 0) {
      logFailure("両方とも残した別ファイルを記録に足せなかった", { 置き場: label, 詳細: (added.stderr || added.stdout).trim() });
      return await abort(
        root,
        run,
        "まだ GitHub へは送信していません。両方とも残した別ファイルを記録に入れられませんでした（詳しくはログにあります）。" +
          `少し待ってから、もう一度「${saveAndSyncLabel()}」を押してください`,
        kept
      );
    }
    logStep(`両方とも残した別ファイル ${sideFiles.length}件を記録に入れます：${sideFiles.join("、")}`);
  }

  report("記録しています…");
  const committed = await run(["commit", "--no-edit"], root, 60_000);
  if (committed.code !== 0) return notRecorded(label, committed);
  // 選ぶ窓が出ている間に保存した話は、この記録に入っていない。「済ませました」だけだと、送れたと読まれる
  const unrecorded = choosing ? await readUnrecorded(root, run) : [];

  await deps.monitor?.refreshAll({ fetch: false });
  return {
    ok: true,
    backup,
    ...(unrecorded.length > 0 ? { unrecorded } : {}),
    incoming: incoming.length,
    settingsAutoResolved,
    settingsBulkResolved,
    machineRecords,
    manuscriptConflicts,
    sideFiles,
  };
}

/**
 * 大小だけ違う名前の片方が、合流で消える回（受付 T0113）。**git に合流させず、先に計算した結果へ早送りする。**
 *
 * 合流は索引が記録と違うと断られるので、消える名前だけを外して任せることができない。外したことを記録してから合わせると、
 * git は「こちらが消した」と読み、よく似た話や名前の変わった話を食い違いに数え、やめたときに残る話を消す。
 *
 * 食い違いが一緒にある・投稿の記録を話の並びに合わせる・古い git で計算できない回は、何にも触らずに止めて案内する
 */
async function mergeAsPlanned(
  deps: ResolveDivergenceDeps,
  target: { root: string; label: string; upstream: string; incoming: string; backup: string },
  plan: TwinPlan,
  options: FoldOptions
): Promise<FoldOutcome> {
  const run = deps.run ?? runGit;
  const { root, label, upstream, incoming, backup } = target;
  const stop = async (reason: string, more: { nothingToChoose?: boolean } = {}): Promise<FoldOutcome> => {
    await dropUnusedBackup(root, backup, run);
    return { ok: false, reason, ...more };
  };
  const postings = await planPostings(root, incoming, run);
  if (!postings) return await stop("投稿の記録と話の並びを調べられませんでした。もう一度お試しください。");
  if (plan.dropped && (!plan.after?.id || plan.after.asked.size > 0 || postings.length > 0)) {
    return await stop(describeNameClash(plan.dropped), { nothingToChoose: true });
  }

  const made = await run(
    ["commit-tree", plan.after?.id ?? "", "-p", "HEAD", "-p", incoming, "-m", `Merge remote-tracking branch '${upstream}'`],
    root,
    60_000
  );
  const merge = made.stdout.trim();
  const changed = await run(["diff-tree", "-r", "-z", "--name-only", "--no-renames", "HEAD", merge], root, 30_000);
  if (made.code !== 0 || changed.code !== 0) {
    logFailure("先に計算した合流を記録にできなかった", { 置き場: label, 詳細: (made.stderr || changed.stderr).trim() });
    return await stop(describeNotStarted("合わせた記録を作れなかった"));
  }
  if (options.automatic) {
    // 自動の道では、印つきの本文を作者の見ていない所で原稿へ入れない
    const marked = await run(["diff-tree", "-r", "--name-only", "--no-textconv", `-G${GIT_START_PATTERN}`, "HEAD", merge], root, 30_000);
    if (marked.code !== 0 || marked.stdout.trim() !== "") return await stop(describeNotStarted("競合の印が残った話が届いている"));
  }

  // 学習した文字変換の記録が手元で変わっていると、git が早送りごと断る。元に戻しておく（`foldChecked` と同じ）
  await settleLearningFiles(root, run);
  const moved = await fastForwardToMerge(root, merge, run, plan);
  if (moved.code !== 0) {
    logFailure("先に計算した合流へ進められなかった", { 置き場: label, 詳細: (moved.stderr || moved.stdout).trim() });
    if (moved.code < 0) return { ok: false, reason: describeMergeCut(), notRestored: true };
    return await stop(
      indexLockedText(moved.stderr) ??
        "もう1台の直しを取り込めませんでした（詳しくはログにあります）。" +
          "ほかのアプリで原稿を開いていれば閉じてから、もう一度お試しください。"
    );
  }
  await deps.monitor?.refreshAll({ fetch: false });
  return {
    ok: true,
    backup,
    incoming: changed.stdout.split("\u0000").filter((name) => name !== "").length,
    settingsAutoResolved: [],
    settingsBulkResolved: 0,
    manuscriptConflicts: [],
  };
}

function describeMergeCut(): string {
  return (
    "もう1台の直しを合わせる途中で停止しました。GitHub へは送信していません。" +
    "このパソコンの文は、合わせる前に記録してあります。\n" +
    `少し待ってから、もう一度「${saveAndSyncLabel()}」を押してください。`
  );
}

/** 合わせるのを始めずに止めたときの文。**届いていないことを先に**、次にすることを1つ */
function describeNotStarted(why: string): string {
  return (
    `まだ GitHub へは送信していません。${why}ため、同期を始めずに中止しました（詳しくはログにあります）。` +
    `少し待ってから、もう一度「${saveAndSyncLabel()}」を押してください。`
  );
}

/**
 * このパソコンの記録と GitHub の記録が、はじめから別に作られているか（分かれ目が無い）。調べられなければ false。
 * git は合わせるのを断るので、何度押しても進まない
 */
async function hasNoCommonStart(root: string, incomingCommit: string, run: GitCommandRunner): Promise<boolean> {
  // 1は「分かれ目が無い」。ほかの失敗とは別の番号で返る
  return (await run(["merge-base", "HEAD", incomingCommit], root, 15_000)).code === 1;
}

const NO_COMMON_START =
  "まだ GitHub へは送信していません。このパソコンの記録と GitHub の記録は、はじめから別に作られたものであるため、" +
  "もう一度操作しても、合わせられません。" +
  "GitHub の原稿は、「GitHubから追加」で別のフォルダーへ追加して、このパソコンの原稿と見比べてください。";

/**
 * 決まらずに残ったファイルのうち、2台の記録で大文字と小文字だけが違う名前になっているもの。片方の名前だけが残ることも
 * あるので、残ったファイルどうしでなく、2つの記録の名前を見る。無ければ undefined（ふつうの知らせになるだけ）
 */
async function findCaseTwins(
  root: string,
  files: readonly string[],
  incomingCommit: string,
  run: GitCommandRunner
): Promise<{ here: string; there: string } | undefined> {
  const wanted = new Set(files.map((file) => file.toLowerCase()));
  const namesIn = async (commit: string): Promise<Map<string, string>> =>
    new Map(
      [...(await readNames(root, commit, run))]
        .filter((name) => wanted.has(name.toLowerCase()))
        .map((name) => [name.toLowerCase(), name])
    );
  const [mine, theirs] = [await namesIn("HEAD"), await namesIn(incomingCommit)];
  for (const [key, here] of mine) {
    const there = theirs.get(key);
    if (there !== undefined && there !== here) return { here, there };
  }
  return undefined;
}

/** その記録に在るファイルの名前。調べられなければ空 */
async function readNames(root: string, commit: string, run: GitCommandRunner): Promise<Set<string>> {
  const listed = await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit], root, 30_000);
  return new Set(listed.code === 0 ? listed.stdout.split("\u0000").filter((name) => name !== "") : []);
}

/** 合わせた記録のあとに残っている、作者の書いたもの（置き場の根からの道）。調べられなければ空 */
async function readUnrecorded(root: string, run: GitCommandRunner): Promise<string[]> {
  const status = await run(["status", "--porcelain", "-z", "--untracked-files=all"], root, 15_000);
  if (status.code !== 0) return [];
  return parseStatusPorcelainPaths(status.stdout).filter((file) => !isMachineRecord(file));
}

/**
 * 作者が書いた未記録の変更の数。**拡張機能が自動で書く統計は数えない**
 * （点検の `parseStatusPorcelain` と同じ線引き。`isAutoWrittenLine`）。
 * 状態を読めなければ undefined（数えられないものを0と言わない）。
 */
async function countAuthoredPending(
  root: string,
  run: GitCommandRunner
): Promise<number | undefined> {
  const result = await run(
    ["status", "--porcelain", "--untracked-files=all"],
    root,
    15_000
  );
  if (result.code !== 0) return undefined;
  return result.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0 && !isAutoWrittenLine(line)).length;
}

/**
 * 選ぶ文が2つ無いものを片づけ、残りを返す。
 *
 * - **どちらのパソコンにももう無い名前**（2台で同じ話を別々の名前に変えたときの、元の名前）は外す。
 *   選ぶ文がどちらの側にも無いので、訊いても答えられず、そこで止まり続ける
 * - **片方が新しく足したファイル**は、訊かずに残す。この PC でフォルダーの名前を変えたあと、もう1台が旧い
 *   名前のフォルダーへ足すと、git は食い違いとして渡してくる。「この PC で消した」と読むと、新しい話や
 *   字数の記録が消える（2026-12-24）。「消した」と言えるのは、分かれる前（1番の版）にあったときだけ
 *
 * 2台で別々の名前に変えた話は、新しい名前どうしも「片方だけが足した」形になる。1組と分かったものは作者に訊く
 * 側へ回す。**1組と言えないものは、「片方を消す」を選べる形で訊かずに、それぞれが記録した中身へ戻して両方残す**
 * ——同じ話が2つ並ぶほうが、消えるよりよい（2026-12-25。番号のずらし方が2台で違うと、第1話が消えて送られた）。
 */
export async function settleRemovedByBoth(
  root: string,
  files: readonly string[],
  run: GitCommandRunner
): Promise<string[]> {
  const stages = await readUnmergedStages(root, run);
  // 祖先の版しか無い・片方の版しか無いと**分かった**ときだけ片づける。調べられなければ、そのまま残す
  const isGone = (file: string): boolean => {
    const known = stages?.get(file);
    return known !== undefined && known.has(1) && !known.has(2) && !known.has(3);
  };
  const isAdded = (file: string): boolean => {
    const known = stages?.get(file);
    return known !== undefined && !known.has(1) && known.has(2) !== known.has(3);
  };
  const { findRenamedApart } = await import("./renamedApart.js");
  const pairs = await findRenamedApart(root, files.filter(isAdded), run);
  // どちらかが自動で書かれる名前（字数の記録など）なら、1組と扱わず、下で両方とも残す。組に残すと、git が2台の中身を
  // 印つきで入れたまま片側として置かれ、検査で毎回止まる（フォルダーごと2台で別々の名前に変えた形。2026-12-26）。
  // **片方の名前だけを組から外さない**——残った1件だけを訊くことになり、「この話は消えます」のほうの答えだけが通る
  const isPaired = (file: string): boolean =>
    pairs.some(
      ({ here, there }) => (here === file || there === file) && !isAutoWrittenPath(here) && !isAutoWrittenPath(there)
    );
  const incoming = await readIncomingRef(root, run);
  const left: string[] = [];
  for (const file of files) {
    if (isGone(file)) {
      // もう無いはずの名前のファイルが在れば、止まっている間に作者が書いたもの。控えへ写してから外す
      if (await isPresent(paths.join(root, file))) {
        const { keepRecoveryCopy } = await import("./resolveConflicts.js");
        if (!(await keepRecoveryCopy(paths.join(root, file)))) {
          left.push(file);
          continue;
        }
      }
      if (!(await settleAsRemoved(root, file, run)).ok) left.push(file);
      continue;
    }
    const known = stages?.get(file);
    if (!known || !isAdded(file) || isPaired(file) || (await sharesFile(root, file, files))) {
      left.push(file);
      continue;
    }
    if (!(await settleAdded(root, file, known.has(2) ? 2 : 3, incoming, run))) {
      left.push(file);
      continue;
    }
    logStep(`片方のパソコンで新しく足されたファイルを、そのまま残しました：${file}`);
  }
  return left;
}

/** 取り込んでいる途中の、もう片方の記録。合流でなければ、付け替え（rebase）・写し（cherry-pick）の相手 */
async function readIncomingRef(root: string, run: GitCommandRunner): Promise<string | undefined> {
  for (const ref of ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD"]) {
    if ((await run(["rev-parse", "--verify", "-q", ref], root, 15_000)).code === 0) return ref;
  }
  return undefined;
}

/**
 * 片方だけにあるファイルを、訊かずに残す。残せなければ false（作者に訊く側へ）。
 *
 * git がここへ別の話の中身を混ぜていることがある（名前の変更の取り違え・番号のずらし方の違い）。混ざっていて、作者が
 * 手を入れていなければ、その側で記録した中身へ戻す。**2台の文が印つきで入ったままのものは、どんなわけでも残さない。**
 */
async function settleAdded(
  root: string,
  file: string,
  stage: 2 | 3,
  incoming: string | undefined,
  run: GitCommandRunner
): Promise<boolean> {
  const at = paths.join(root, file);
  const present = await isPresent(at);
  const idOf = async (version: string): Promise<string | undefined> => {
    const found = await run(["rev-parse", "--verify", "-q", version], root, 15_000);
    return found.code === 0 ? found.stdout.trim() : undefined;
  };
  const merged = await idOf(`:${stage}:${file}`);
  // **文字にして比べない。** 文字コードを読み違えると、どの全角も同じ「読めない字」になり、手直しを見落とす。
  // git の番号で比べる（改行の変換は git が揃える）。調べられなければ、手が入っているとみなす
  const hashed = present ? await run(["hash-object", "--", file], root, 15_000) : undefined;
  const untouched = merged !== undefined && (!present || (hashed?.code === 0 && hashed.stdout.trim() === merged));
  const version = stage === 2 ? `HEAD:${file}` : incoming && `${incoming}:${file}`;
  const recorded = version ? await idOf(version) : undefined;
  const isMarked = async (): Promise<boolean> => {
    const args = ["grep", "-q", "-a", "-E", `${GIT_START_PATTERN}|${GIT_END_PATTERN}`];
    const where = `:(top,literal)${file}`;
    // こちらから読めないファイルでも、git に探させれば分かる。無いと分かったときだけ「無い」とする
    if (present) return (await run([...args, "--", where], root, 15_000)).code !== 1;
    const text = await showStage(root, file, stage, run);
    return text === undefined || hasMarkerLines(text);
  };

  if (untouched && version && recorded !== undefined && recorded !== merged) {
    // 印が無く合わさった話は戻さない。2台の離れた直しが、ここにだけ両方入っていることがある。資料の JSON は、
    // 別の人物の欄が混ざっていても印が付かないので、**同じ資料どうしを合わせたと番号（id）で言えるときだけ**残す
    const { isSameRecordMerged, restoreVersion } = await import("./renamedApart.js");
    const isJson = file.toLowerCase().endsWith(".json");
    const mixed = isJson && !(incoming === "MERGE_HEAD" && (await isSameRecordMerged(root, file, stage, run)));
    if (mixed || (await isMarked())) {
      return (await restoreVersion(root, version, file, run)).ok;
    }
  }
  // その側の記録のとおりなら、印が入っていても、前からそう記録されていたもの
  if (!(untouched && recorded === merged) && (await isMarked())) return false;
  // 途中で止まった置き場では、作者がもう書き足していることがある（印の無い、ふつうの話に見える）。
  // ファイルがあれば版を書き戻さず、いまの中身のまま決める
  return present
    ? (await settleAsIs(root, file, run)).ok
    : keepSideOfConflict(root, file, stage === 2 ? "ours" : "theirs", run);
}

/**
 * 大文字と小文字だけが違い、ディスクの上では1つのファイルになる名前の組（このパソコンの記録・もう1台の記録）。
 *
 * git は、全角の英字の大小だけが違う2つの名前を別のファイルと見て、2つ目を置けずに合流ごとやめる。git の文からは
 * わけを当てず、2つの記録の名前を比べて決める。調べられなければ undefined（ふつうの知らせになるだけ）。
 * **半角の大小だけの違いは数えない**——git が同じファイルと見抜いて合わせるので、止まったわけは別にある
 */
async function findNamesOnOneFile(
  root: string,
  incomingCommit: string,
  run: GitCommandRunner
): Promise<{ here: string; there: string } | undefined> {
  const { isSameFile } = await import("../core/ignoredCollisions.js");
  const [mine, theirs] = [await readNames(root, "HEAD", run), await readNames(root, incomingCommit, run)];
  const lowerAscii = (name: string): string => name.replace(/[A-Z]/g, (one) => one.toLowerCase());
  const onlyHere = new Map([...mine].filter((one) => !theirs.has(one)).map((one) => [one.toLowerCase(), one]));
  for (const there of theirs) {
    const here = mine.has(there) ? undefined : onlyHere.get(there.toLowerCase());
    if (here === undefined || lowerAscii(here) === lowerAscii(there)) continue;
    if (await isSameFile(paths.join(root, here), paths.join(root, there))) return { here, there };
  }
  return undefined;
}

/**
 * 取り込めなかったわけが、全角の英字の大小だけの改名なら、その文を返す。早送りの取り込みでも同じ形で git が断る
 * （Windows・Mac では、届いた名前がもう在るように見える）
 */
export async function describeCaseClash(root: string, kind: string, run: GitCommandRunner): Promise<string | undefined> {
  const plan = await readTwinPlan(root, "@{u}", "merge", run);
  if (plan?.clash) return describeNameClash(plan.clash);
  // 記録しても「変わった」が残るときだけ。回線の失敗などに、名前の話を出さない
  const same = kind === "dirty" ? await readBlockingTwins(root, run) : undefined;
  if (same) return describeNameClash(same);
  const twins = await findNamesOnOneFile(root, "@{u}", run);
  return twins && `まだ取り込んでいません。${describeNamesOnOneFile(twins)}。`;
}

function describeNamesOnOneFile({ here, there }: { here: string; there: string }): string {
  // 違うのがフォルダーの名前だけなら、そのフォルダーまでの道で言う（変えるのは中の話ではない）
  const [mineParts, theirParts] = [here.split("/"), there.split("/")];
  const at = mineParts.findIndex((part, index) => part !== theirParts[index]);
  const inFolder = at >= 0 && at < mineParts.length - 1;
  const [mine, theirs] = inFolder
    ? [mineParts.slice(0, at + 1).join("/"), theirParts.slice(0, at + 1).join("/")]
    : [baseNameOf(here), baseNameOf(there)];
  return (
    `大文字と小文字だけが違う${inFolder ? "フォルダーの" : ""}名前（このパソコンは「${mine}」、もう1台は「${theirs}」）があり、両方を保存できないため、もう1台の直しを取り込めませんでした。` +
    // 「もう1台と同じ名前に」とは言わない。大小だけを変えても git は前の名前が残っていると見て、1度では進まない
    renameInFolder("このパソコンのほう")
  );
}

/** 大文字と小文字だけ違う名前で、ディスクの上では1つのファイルを指しているもの。別々に決めると、片方の文が消える */
async function sharesFile(root: string, file: string, others: readonly string[]): Promise<boolean> {
  const { isSameFile } = await import("../core/ignoredCollisions.js");
  for (const other of others) {
    if (other === file || other.toLowerCase() !== file.toLowerCase()) continue;
    if (await isSameFile(paths.join(root, file), paths.join(root, other))) return true;
  }
  return false;
}

/** 規則で片づけた結果（`settleByRule`） */
export interface RuleSettlement {
  /** 確定したファイル（途中で止まっても、そこまでの分） */
  resolved: string[];
  /** そのうち、規則で決めた設定資料 */
  settings: SettingsResolution[];
  /** 規則で決まらなかった設定資料。作者が選ぶ */
  undecided: string[];
  /** 確定できずに止まったわけ */
  failed?: string;
}

/**
 * 食い違ったファイルのうち、**規則で決まるもの**を確定させる（設計書5.5.18 の表）。作者のもの（本文など）には触らない。
 *
 * 合流の途中（`foldDivergence`）と、食い違ったまま止まった置き場から抜けるとき（`resolveConflicts.ts`）で、
 * **同じ決まりを使う。**
 *
 * `fromStash` は、退避した書きかけを戻すときの食い違い（作者やほかの道具が git を直に使ったとき）。
 * 索引の2番と3番の向きが合流と逆で、3番がこのパソコンの文になる。
 */
export async function settleByRule(
  root: string,
  classified: Pick<DivergenceConflicts, "autoWritten" | "appendOnly" | "settings">,
  run: GitCommandRunner,
  options: { fromStash?: boolean } = {}
): Promise<RuleSettlement> {
  const outcome: RuleSettlement = { resolved: [], settings: [], undecided: [] };
  /** このパソコン（ours）・もう1台（theirs）を、git の側の呼び名へ直す */
  const gitSide = (side: "ours" | "theirs"): "ours" | "theirs" =>
    options.fromStash ? (side === "ours" ? "theirs" : "ours") : side;

  // 1. 自動で書かれるもの。**作り直せるので、この端末の側を残す**。この端末で消してあったなら、消したまま
  // （書き戻す版が無いので `checkout` は断られ、毎回ここで止まって同期が進まなくなる）
  const stages = classified.autoWritten.length > 0 ? await readUnmergedStages(root, run) : undefined;
  for (const file of classified.autoWritten) {
    const known = stages?.get(file);
    // 学習した文字変換の記録は、もう1台の側を残す（消してあれば消す。設計書5.5.23）。作者には訊かない
    if (isLearningPath(file)) {
      const theirs = gitSide("theirs");
      const absent = known !== undefined && !known.has(theirs === "theirs" ? 3 : 2);
      const settled = absent
        ? (await settleAsRemoved(root, file, run)).ok
        : await keepSideOfConflict(root, file, theirs, run);
      if (!settled) return { ...outcome, failed: `${file} を確定できませんでした` };
      outcome.resolved.push(file);
      continue;
    }
    const absentHere = known !== undefined && !known.has(options.fromStash ? 3 : 2);
    // 「消した」と読むのは、2台が分かれる前にあったものだけ。無かったものは、もう1台が新しく足した
    const kept =
      absentHere && known.has(1)
        ? (await settleAsRemoved(root, file, run)).ok
        : await keepSideOfConflict(root, file, gitSide(absentHere ? "theirs" : "ours"), run);
    if (!kept) {
      return { ...outcome, failed: `${file} を確定できませんでした` };
    }
    outcome.resolved.push(file);
  }

  // 1'. 追記型（履歴・提案・ロック）。**どちらも捨てず、両方の行を残す**。
  // 片側を残すと、もう片方の環境で書かれた記録がそこで消える
  // （`core/editHistory.ts`）。作者に訊いても答えは「両方」しか無い
  for (const file of classified.appendOnly) {
    if (!(await mergeAppendOnly(root, file, run))) {
      return { ...outcome, failed: `${file} の行を混ぜられませんでした` };
    }
    outcome.resolved.push(file);
  }
  if (classified.appendOnly.length > 0) {
    logStep(
      `追記型の記録 ${classified.appendOnly.length}件は、両方の行を残しました`
    );
  }

  // 2. 設定資料のJSON。規則で決める（設計書5.5.18）
  for (const file of classified.settings) {
    const decision = await decideForFile(root, file, run, options.fromStash ?? false);
    if (decision.side === "conflict") {
      outcome.undecided.push(file);
      continue;
    }
    const settled =
      decision.side === "merged"
        ? await placeMergedSettings(root, file, decision.text, run)
        : await keepSideOfConflict(root, file, gitSide(decision.side), run);
    if (!settled) return { ...outcome, failed: `${file} を確定できませんでした` };
    outcome.resolved.push(file);
    outcome.settings.push({
      file,
      side: decision.side,
      reason: decision.reason,
    });
    // **黙って片方へ寄せたことにしない。** どちらを採ったかを1行ずつ残す
    logStep(
      `設定資料の衝突：${file} → ` +
        `${
          decision.side === "ours"
            ? "こちら"
            : decision.side === "theirs"
              ? "別環境"
              : "両方を合わせた"
        }（${decision.reason}）`
    );
  }
  return outcome;
}

/**
 * 食い違った作品の設定のファイルを、**食い違いの印が入った形のまま置かない**。このパソコンの中身を置き、
 * git の索引は食い違ったままにする（見比べも確定も、索引の版を使う）。
 *
 * 作者に訊いている間は、何分も続くことがある。印が入ったままだと、その間は作品の設定を読めず、本文の置き場を
 * 変えてある作品でも既定の置き場を見に行く機能があり、作品の種類は「決めていない」と覚えられて同期のあとも
 * 戻らない（2026-12-24）。やめたときは `merge --abort` が、置いた中身ごと合わせる前へ戻す。
 *
 * 置けなくても止めない（前と同じく、印の入った形で訊くだけ）。食い違ったまま止まった置き場から抜けるときは
 * 呼ばない——作者が手で直した中身かもしれない
 */
async function keepWorkConfigReadable(
  root: string,
  unresolved: readonly string[],
  run: GitCommandRunner
): Promise<void> {
  const configs = unresolved.filter(isWorkConfigPath);
  if (configs.length === 0) return;
  const stages = await readUnmergedStages(root, run);
  for (const file of configs) {
    // 片方で消した・片方にしか無い形には、印が入らない
    if (!stages?.get(file)?.has(2) || !stages.get(file)?.has(3)) continue;
    const placed = await run(["checkout", "--ours", "--", file], root, 15_000);
    if (placed.code !== 0) {
      logFailure("訊く間の作品の設定を、読める形で置けなかった", {
        ファイル: file,
        詳細: (placed.stderr || placed.stdout).trim(),
      });
    }
  }
}

/** 既定の見比べ。**画面が要るので、使うときだけ読み込む** */
const defaultWalk: ConflictWalker = async ({ root, label, files, run, start }) => {
  const { walkConflicts } = await import("./resolveConflicts.js");
  return walkConflicts(
    { id: root, title: label, folderPath: root },
    files,
    { run, start }
  );
};

/** 索引の3つの版を読んで、どちらを残すか決める */
async function decideForFile(
  root: string,
  file: string,
  run: GitCommandRunner,
  fromStash: boolean
): Promise<SettingsConflictDecision> {
  const base = await showStage(root, file, 1, run);
  const ours = await showStage(root, file, fromStash ? 3 : 2, run);
  const theirs = await showStage(root, file, fromStash ? 2 : 3, run);
  if (ours === undefined || theirs === undefined) {
    // 片方にしか無い（追加と削除がぶつかった）。**中身を比べられない**
    return {
      side: "conflict",
      reason: "片方の内容がありません",
    };
  }
  let baseUnreadable = false;
  if (base === undefined) {
    // 分かれる前の版が**無い**（両方で新しく作った）のと、**読めない**（時間切れ・大きすぎる）のは違う。
    // 読めないのを「無い」と読むと、片方で外した件が、足した件として黙って戻る。言えないときも読めない側に置く
    const known = (await readUnmergedStages(root, run))?.get(file);
    baseUnreadable = known === undefined || known.has(1);
  }
  return decideSettingsConflict({ path: file, base, baseUnreadable, ours, theirs });
}

/**
 * 追記型の記録を、**両方の行を残す形**で確定させる。
 *
 * 1行1件の追記しかしないので、分岐で起きるのは「行が混ざった」だけである
 * （`core/editHistory.ts`）。混ぜるのは `mergeProposalJsonl`——提案を混ぜる
 * のに既に使っている純粋関数で、同じ行は `lineKey` で1つに畳み、gitが
 * 残した競合マーカーの行は落とす。**写しを作らずに、そちらへ任せる。**
 *
 * ここだけは `atomicWriteFile` を通さない。索引から書き戻すのではなく
 * **その場で組んだ中身を置く**ので、gitに任せる経路が無い。相手は
 * `.aiwriter/` の下の機械の記録であって原稿ではないため、
 * `writeTextFilePreservingFormat`（退避→新規作成）の対象でもない。
 * 巻き戻したいときは、この関数の外側の `merge --abort` と退避の枝が効く。
 */
async function mergeAppendOnly(
  root: string,
  file: string,
  run: GitCommandRunner
): Promise<boolean> {
  const ours = await showStage(root, file, 2, run, LEDGER_MAX_OUTPUT);
  const theirs = await showStage(root, file, 3, run, LEDGER_MAX_OUTPUT);
  if (ours === undefined || theirs === undefined) {
    // 版が在るのに読めなかったのを「片方にしか無い」と読むと、その側の行が落ちる
    const known = (await readUnmergedStages(root, run))?.get(file);
    if (!known || (ours === undefined && known.has(2)) || (theirs === undefined && known.has(3))) return false;
  }
  // 片方にしか無い（追加と削除がぶつかった）。**消さずに、ある側を残す**
  const text =
    ours !== undefined && theirs !== undefined
      ? mergeProposalJsonl(ours, theirs).text
      : ours ?? theirs;
  if (text === undefined) return false;
  // 食い違ってから確定するまでの間にも、製品は行を書き足している。いまのファイルにしか無い行を落とさない
  // （印の行は `mergeProposalJsonl` が落とす）
  const working = await readBytes(paths.join(root, file));
  if (!working && (await isPresent(paths.join(root, file)))) return false;
  const kept = working ? mergeProposalJsonl(text, new TextDecoder().decode(working)).text : text;

  try {
    await vscode.workspace.fs.writeFile(
      paths.toUri(paths.join(root, file)),
      new TextEncoder().encode(kept)
    );
  } catch (error) {
    logFailure("追記型の記録を混ぜられなかった", {
      ファイル: file,
      詳細: error instanceof Error ? error.message : String(error),
    });
    return false;
  }

  const added = await run(["add", "--", file], root, 15_000);
  return added.code === 0;
}

/**
 * 取り込んだファイルのうち、**追記型の記録で競合の印が残っているもの**を
 * 印の行だけ落として書き戻す。片づけたファイル名を返し、失敗なら undefined。
 *
 * 別の道具（VS Code のソース管理など）で合わせたときに印が残ったまま
 * 記録され、それが届く形がある。追記型なので、印に挟まれた両側の行は
 * どちらも正しい記録であり、落とすのは印の行だけでよい（`mergeProposalJsonl`）。
 * 書き戻し方は `mergeAppendOnly` と同じ（機械の記録なので、原稿用の経路は通さない）。
 */
async function cleanAppendOnlyMarkers(
  root: string,
  incoming: readonly string[],
  run: GitCommandRunner
): Promise<string[] | undefined> {
  const cleaned: string[] = [];
  for (const file of incoming.filter(isAppendOnlyPath)) {
    const bytes = await readBytes(paths.join(root, file));
    if (!bytes) continue;
    const text = new TextDecoder().decode(bytes);
    if (!containsConflictMarkers(text)) continue;
    try {
      await vscode.workspace.fs.writeFile(
        paths.toUri(paths.join(root, file)),
        new TextEncoder().encode(mergeProposalJsonl(text, "").text)
      );
    } catch (error) {
      logFailure("競合の印が残った記録を片づけられなかった", {
        ファイル: file,
        詳細: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    const added = await run(["add", "--", file], root, 15_000);
    if (added.code !== 0) return undefined;
    cleaned.push(file);
  }
  return cleaned;
}

/**
 * 使わなかった退避の枝を消す。
 *
 * **開いたときの点検は、作者が合わせるまで毎回同じ所で止まる。** そのたびに
 * 枝が1本ずつ増えると、戻したいときにどれが本物か分からなくなる。
 *
 * **消すのは、先頭が枝と同じ位置のときだけ**（`branch -d` なので、先頭に
 * 含まれていない枝は git が消さない）。枝は合わせる前の自動保存を記録した
 * あとに作る（2026-10-25 夜）ので、合わせるのをやめて戻した直後は先頭と同じ
 * 位置にあり、ここで消える。書きかけは先頭の記録に残っているので失われない。
 */
async function dropUnusedBackup(
  root: string,
  backup: string,
  run: GitCommandRunner
): Promise<void> {
  const head = await run(["rev-parse", "HEAD"], root, 15_000);
  const saved = await run(["rev-parse", backup], root, 15_000);
  if (head.code !== 0 || saved.code !== 0) return;
  if (head.stdout.trim() !== saved.stdout.trim()) return;
  const dropped = await run(["branch", "-d", backup], root, 15_000);
  if (dropped.code !== 0) {
    // 消せなくても害は無い（枝が1本残るだけ）。理由だけ残す
    logFailure("使わなかった退避の枝を消せなかった", {
      枝: backup,
      詳細: (dropped.stderr || dropped.stdout).trim(),
    });
  }
}

/** 途中でやめる。**原稿を元へ戻してから理由を返す** */
async function abort(
  root: string,
  run: GitCommandRunner,
  reason: string,
  /** 作者が手を入れた文を控えへ写したファイル（`describeEditedWhileChoosing`） */
  kept: readonly string[] = [],
  keepEdited?: () => Promise<{ kept: string[]; failed: string[] }>
): Promise<Extract<FoldOutcome, { ok: false }>> {
  const undone = await undoMerge(root, run, keepEdited);
  if (!undone.restored) return describeNotUndone(undone, undefined, kept);
  return { ok: false, reason: `${reason.replace(/。$/, "")}。元に戻しました。${describeEditedWhileChoosing([...kept, ...undone.kept])}` };
}

interface UndoneMerge {
  restored: boolean;
  /** 戻すと消えるので、控えへ写した話 */
  kept: string[];
  /** 控えを写せなかった話。あれば、戻さずに止めている */
  failed: string[];
}

/** 戻さなかった・戻せなかったときの答え */
function describeNotUndone(
  undone: UndoneMerge,
  authored?: string[],
  kept: readonly string[] = []
): Extract<FoldOutcome, { ok: false }> {
  const copied = [...kept, ...undone.kept];
  return undone.failed.length > 0
    ? notRestoredToKeep(undone.failed, authored, copied)
    : notRestored(authored, copied);
}

/**
 * 合わせるのをやめて、合わせる前の形へ戻す。**戻ったかどうかを返す。**
 *
 * `merge --abort` は断られることがある（ほかのアプリがファイルを掴んでいるなど）。返り値を見ずに
 * 「元に戻しました」と言うと、途中まで入れ替わった原稿を、作者は元の原稿だと思って書き続ける。
 *
 * **もう1台の分が入ったファイルを、そのあとで書き換えていると、git は戻すのを断る。** 残す文を選んでいる間に
 * 原稿を保存すれば、編集の記録が書き足されるだけでもそうなる。先に書き換えを控えてから戻す（2026-12-27）
 */
async function undoMerge(
  root: string,
  run: GitCommandRunner,
  /** まだ決まっていない話の書き換えを控える。git は、これらは断らずに戻すので、**戻す直前にもう一度見る** */
  keepEdited?: () => Promise<{ kept: string[]; failed: string[] }>
): Promise<UndoneMerge> {
  if (await isMerging(root, run)) {
    const edited = await setAsideEdits(root, run);
    if (edited.failed.length === 0 && keepEdited) {
      const again = await keepEdited();
      edited.kept.push(...again.kept);
      edited.failed.push(...again.failed);
    }
    if (edited.failed.length > 0) return { restored: false, kept: edited.kept, failed: edited.failed };
    const aborted = await run(["merge", "--abort"], root, WORKTREE_WRITE_TIMEOUT_MS);
    if (aborted.code !== 0) {
      logFailure("合わせる前の形へ戻せなかった", { 詳細: (aborted.stderr || aborted.stdout).trim() });
      return { restored: false, kept: edited.kept, failed: [] };
    }
    await putBackMachineRecords(root, edited.records);
    return { restored: true, kept: edited.kept, failed: [] };
  }
  // 合流が始まる前に断られた。途中まで書き換わっていないかを見る（始める前は、記録していない変更は無い）
  const status = await run(["status", "--porcelain", "--untracked-files=no"], root, 15_000);
  const changed = status.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !isAutoWrittenLine(line));
  if (status.code === 0 && changed.length === 0) return { restored: true, kept: [], failed: [] };
  logFailure("合わせる前の形に戻っていない", { 詳細: status.code === 0 ? changed.join(" / ") : status.stderr.trim() });
  return { restored: false, kept: [], failed: [] };
}

/** 製品が書き足す記録の、戻す前の中身 */
interface MachineRecordEdit {
  file: string;
  bytes: Uint8Array;
  /** 書き足す前（合わせた直後）の中身 */
  merged: string;
}

/**
 * もう1台の分が入ったあとで書き換わったファイルを、戻しても失われない所へ移す。
 *
 * 作者の原稿・設定資料は控え（`.novelai-recovery`）へ写す。1件でも写せなければ戻さない。製品が書き足す記録は、
 * 作者の文ではないので控えにも知らせにも出さず、戻したあとに書き足す。まだ決まっていない話は入れない
 * （`keepEditedWhileChoosing` が見る）。もう1台の分が入っていないファイルは、git が書き換えごと残すので触らない
 */
async function setAsideEdits(
  root: string,
  run: GitCommandRunner
): Promise<{ kept: string[]; failed: string[]; records: MachineRecordEdit[] }> {
  const outcome: { kept: string[]; failed: string[]; records: MachineRecordEdit[] } = { kept: [], failed: [], records: [] };
  const listed = await run(["diff", "--name-only", "--no-renames", "-z"], root, 30_000);
  if (listed.code !== 0) return outcome;
  const rewritten = new Set(listed.stdout.split("\u0000").filter((name) => name !== ""));
  // もう1台が消した・名前を変えた話を、元の名前で保存し直した形。索引に無いので、上の一覧には出ない
  const dropped = await run(["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=D", "-z"], root, 30_000);
  const gone = new Set(dropped.code === 0 ? dropped.stdout.split("\u0000").filter((name) => name !== "") : []);
  if (rewritten.size === 0 && gone.size === 0) return outcome;
  const unsettled = new Set(await unmergedFiles(root, run));
  const files = (await stagedFiles(root, run)).filter(
    (file) => (rewritten.has(file) || gone.has(file)) && !unsettled.has(file)
  );
  if (files.length === 0) return outcome;
  const { keepRecoveryCopy } = await import("./resolveConflicts.js");
  for (const file of files) {
    const at = paths.join(root, file);
    // 消した話には、控える文が無い（git は断らずに戻す）
    if (!(await isPresent(at))) continue;
    const machine = isMachineRecord(file);
    const merged = !machine
      ? undefined
      : gone.has(file)
        ? { code: 0, stdout: "" }
        : await run(["show", `:${file}`], root, 15_000, { maxOutput: LEDGER_MAX_OUTPUT });
    for (let tries = 0; ; tries++) {
      const bytes = await readBytes(at);
      const held = merged ? bytes !== undefined && merged.code === 0 : bytes !== undefined && (await keepRecoveryCopy(at));
      // 「書き換えていない」形にすると、git は戻すのを断らない。**控えたあとの書き換えを巻き込まないよう**、
      // 足したあとで控えた中身のままかを見る。このあとの書き換えは、git が見つけて戻すのを断る
      // もう1台が同期から外した（.gitignore に足した）話でも足せるように、-f を付ける
      const added = held ? await run(["add", "-f", "--", file], root, 15_000) : undefined;
      if (!bytes || !held || added?.code !== 0 || tries >= 3) {
        // 記録のほうは、作者の文を失う話ではない。書き換えたままにしておけば、git が戻すのを断って止まる
        if (!machine) outcome.failed.push(file);
        break;
      }
      const now = await readBytes(at);
      if (!now || (await quickHash(now)) !== (await quickHash(bytes))) continue;
      if (merged) outcome.records.push({ file, bytes, merged: merged.stdout });
      else outcome.kept.push(file);
      break;
    }
  }
  return outcome;
}

/** 戻したあと、選んでいる間に製品が書き足した分を記録へ戻す。戻せなくても、原稿は元の形に戻っている */
async function putBackMachineRecords(root: string, records: readonly MachineRecordEdit[]): Promise<void> {
  for (const { file, bytes, merged } of records) {
    const at = paths.join(root, file);
    try {
      let next = bytes;
      if (isAppendOnlyPath(file)) {
        // もう1台の行は入れない。次に合わせるときに、また入ってくる
        const known = new Set(merged.split(/\r?\n/));
        const written = new TextDecoder().decode(bytes).split(/\r?\n/).filter((line) => !known.has(line));
        const now = (await isPresent(at)) ? new TextDecoder().decode(await vscode.workspace.fs.readFile(paths.toUri(at))) : "";
        const joined = mergeProposalJsonl(now, written.join("\n"));
        if (joined.added === 0) continue;
        next = new TextEncoder().encode(joined.text);
      }
      await vscode.workspace.fs.createDirectory(paths.toUri(paths.dirname(at)));
      await atomicWriteFile(at, next);
    } catch (error) {
      logFailure("合わせるのをやめたあと、書き足した記録を戻せなかった", {
        ファイル: file,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** 合流の途中か */
async function isMerging(root: string, run: GitCommandRunner): Promise<boolean> {
  return (await run(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root, 15_000)).code === 0;
}

/**
 * 2台の直しは合わせ終わっていて、記録だけができなかったときの答え。
 * **戻すと選び直しになるので、そのまま残す**
 */
function notRecorded(
  label: string,
  failed: { stdout: string; stderr: string }
): Extract<FoldOutcome, { ok: false }> {
  logFailure("合わせた分を記録できなかった", {
    置き場: label,
    詳細: (failed.stderr || failed.stdout).trim(),
  });
  return {
    ok: false,
    reason:
      "2台の直しは合わせましたが、まだ記録していません（詳しくはログにあります）。" +
      `もう一度「${saveAndSyncLabel()}」を押すと、記録して送信します。`,
    notRestored: true,
  };
}

/** 手で入れた文の控えを写せなかったときの答え。**戻すとその文が消えるので、戻さずに止める** */
function notRestoredToKeep(
  failed: readonly string[],
  authored: string[] | undefined,
  /** 控えを写せたほうのファイル */
  kept: readonly string[]
): Extract<FoldOutcome, { ok: false }> {
  return {
    ok: false,
    reason:
      `選んでいる間に手で入力した文（${failed.map(baseNameOf).join("、")}）のバックアップを保存できなかったため、元の状態へ戻さずに中止しました。` +
      "その文は、いまの原稿に入ったままです。GitHub へは送信していません。\n" +
      // 食い違ったまま止まっているので、押しても合わせる画面には進まない。選ぶ画面へ行く道を言う
      `先にディスクの空き容量を確認してください。${conflictFixHint(true)}` +
      describeEditedWhileChoosing(kept),
    ...(authored ? { authored } : {}),
    notRestored: true,
  };
}

/** 戻しきれなかったときの答え。**何が残っているかと、次に押す所を言う** */
function notRestored(
  authored?: string[],
  /** 作者が手を入れた文を控えへ写したファイル（`describeEditedWhileChoosing`） */
  kept: readonly string[] = []
): Extract<FoldOutcome, { ok: false }> {
  return {
    ok: false,
    reason:
      "2台の直しを合わせるのを途中で中止しましたが、元の状態へ完全には戻せませんでした。" +
      "もう1台の直しの一部が、このパソコンのファイルに入っていることがあります。" +
      "このパソコンの文は、合わせる前に記録してあるため、失われていません。\n" +
      `ほかのアプリで原稿を開いていれば閉じてから、もう一度「${saveAndSyncLabel()}」を押してください。` +
      describeEditedWhileChoosing(kept),
    ...(authored ? { authored } : {}),
    notRestored: true,
  };
}

/**
 * 作者が選ばずにやめたときの知らせ。
 *
 * **次にどうすれば続きへ行けるかまで書く。** 「戻しました」だけだと、
 * 作者は同じところへ戻ってくる道を持たない。
 */
export function describeAuthoredStop(files: readonly string[]): string {
  const listed = files.slice(0, 5).map((file) => baseNameOf(file));
  const more = files.length > 5 ? `、ほか${files.length - 5}件` : "";
  // **「続きから選べます」とは言わない**（2026-10-11）。やめると `merge --abort`
  // で全部戻るので、次は最初から選び直しになる。事実と違う約束をしていた
  return (
    `同じ箇所を両方で変更した原稿・設定資料が ${files.length}件あります` +
    `（${listed.join("、")}${more}）。` +
    "同期を中止して、元のままにしました。" +
    "もう一度同期すると、最初から選び直せます。"
  );
}

/**
 * 続けるときに押す所（作者、2026-10-13 夜「窓が消えてから再度窓を開けない」）。
 *
 * **次の一手は1つだけ示す。** 同期の入口は「保存・同期」1つにまとめた（作者の判断
 * 2026-11-01）。2台で分かれている間は、押せばその中で合わせる画面へ進む
 * （`syncAllWorks.ts` の `foldHere`）。やめると全部戻るので、押せば最初から選び直しになる
 */
export function resumeFoldStep(): string {
  return (
    `続けるには、もう一度「${saveAndSyncLabel()}」を押してください（2台の変更を合わせる画面へ進みます）。` +
    "選択は最初からになります。"
  );
}

/** 作者が選ぶ画面を閉じて（取りやめて）やめたときの理由（知らせの詳しい文） */
export function describeFoldStopped(files: readonly string[]): string {
  const listed = files.slice(0, 5).map((file) => baseNameOf(file));
  const more = files.length > 5 ? `、ほか${files.length - 5}件` : "";
  return (
    `同じ箇所を両方で変更した原稿・設定資料が ${files.length}件あります` +
    `（${listed.join("、")}${more}）。\n\n` +
    resumeFoldStep()
  );
}

/**
 * そろえられなかったときに出す窓の中身。
 *
 * **作者がやめただけなら、失敗の窓にしない**（2026-10-13 夜）。「そろえられません
 * でした」と赤い窓で出すと、何か壊れたように読める。原稿が元のままであることと、
 * 続け方を1つ示す。
 */
export function describeFoldFailureNotice(
  label: string,
  result: Extract<FoldOutcome, { ok: false }>
): { kind: "stopped" | "failed"; message: string; detail: string } {
  if (result.stoppedByAuthor) {
    return {
      kind: "stopped",
      message: "同期を途中で中止しました。原稿は元のままです。",
      detail: result.reason,
    };
  }
  return {
    kind: "failed",
    message: `「${label}」の2台の原稿を同期できませんでした。`,
    detail: result.notRestored ? result.reason : `${result.reason}\n\n原稿は元のままです。`,
  };
}

/**
 * 合わせた結果の知らせ（設計書5.5.18）。
 *
 * 作者の指摘（2026-09-10）：「競合解決があるかないかわからない。件数が出ない」。
 * **何件をどう片づけたかを、必ず数字で出す。**
 *
 * **一括で寄せた分と、1件ずつ選んだ分は分けて言う**（2026-09-11）。
 * 13件を「全部、新しいほうを採る」で片づけたのに
 * 「お選びいただきました」と出ていた。**やっていないことを、やったと言わない。**
 */
export function describeFoldSuccess(
  label: string,
  result: Extract<FoldOutcome, { ok: true }>,
  options: {
    /** この知らせのすぐあとに、呼び出し側が送る（同期の流れの中） */
    sending: boolean;
    /**
     * 自動の送り直しが入っているか。**そろえた記録は数分のうちに送られる**
     * （2026-10-11、「送りません」と書いた1分後に送られていた）
     */
    autoResend?: boolean;
    /** 編集者モードか。送る所の案内を「校閲終了・返却」へ分ける */
    editor?: boolean;
  } = { sending: false }
): string {
  const parts = [`もう1台から取り込んだファイル ${result.incoming}件`];
  if (result.settingsAutoResolved.length > 0) {
    // 両方の変更を項目ごとに合わせた分（案3）。**片方へ寄せたとは言わない**。
    // どちらの側を採ったかの内訳は、1件ずつ作品のログに残してある
    const merged = result.settingsAutoResolved.filter(
      (one) => one.side === "merged"
    ).length;
    parts.push(
      `設定資料など ${result.settingsAutoResolved.length}件は自動で合わせました` +
        (merged > 0 ? `（うち両方の変更を合わせた ${merged}件）` : "")
    );
  }
  if (result.settingsBulkResolved > 0) {
    parts.push(`設定資料 ${result.settingsBulkResolved}件は、まとめて新しいほうを採りました`);
  }
  // **作者が1件ずつ選んだ分だけを数える**（一括で寄せた分を混ぜない。2026-09-11）
  if (result.manuscriptConflicts.length > 0) {
    parts.push(`選択していただいた原稿 ${result.manuscriptConflicts.length}件`);
  }
  // 「両方とも残す」の別ファイルの名前は、選ぶ一覧には出していない（幅に
  // 収まらず文が切れた。2026-10-11）。どこを読めばよいかをここで示す
  const sideNames = (result.sideFiles ?? []).map((one) =>
    one.slice(one.lastIndexOf("/") + 1)
  );
  const sideNote =
    sideNames.length > 0
      ? `もう1台の文は、同じフォルダーの「${sideNames.join("」「")}」に残しました` +
        "（原稿はこのパソコンの文です。あとで読み比べて直せます）。"
      : "";
  // **別のファイルも GitHub へ行くと書く**（作者、2026-10-13 夜）。別のファイルは
  // そろえた記録に入れてある（`foldDivergence` が記録の直前に足す）ので、
  // 原稿と同じ送り方で一緒に送られる
  const withSide = sideNames.length > 0 ? "（別のファイルも一緒に送信します）" : "";
  const sendNote = options.sending
    ? `続けてGitHubへ送信します${withSide}。`
    : options.autoResend
      ? `数分以内に自動でGitHubへ送信します${withSide}。`
      : options.editor
        ? `作者へは「${finishReviewLabel()}」で送信します${withSide}。`
        : `GitHubへは「${saveAndSyncLabel()}」で送信します${withSide}。`;
  return (
    // 届いていないことを先に書く
    describeSavedWhileChoosing(result.unrecorded ?? []) +
    `「${label}」の2台の原稿を同期しました（${parts.join("／")}）。` +
    sideNote +
    sendNote +
    `同期する前に戻したいときは、バックアップ「${result.backup}」から戻せます。`
  );
}

/** 済んだあとの知らせ（「分かれた分を合わせる」から呼ぶとき） */
async function reportFold(
  deps: ResolveDivergenceDeps,
  label: string,
  result: FoldOutcome,
  options: { sending: boolean; autoResend: boolean; editor?: boolean }
): Promise<void> {
  if (!result.ok) {
    const notice = describeFoldFailureNotice(label, result);
    if (notice.kind === "stopped") {
      // 作者がやめただけ。失敗としては残さず、やめたことだけ記録に1行
      logStep(`分岐を合わせるのを、作者が途中でやめた（${label}。全部元へ戻した）`);
      await vscode.window.showInformationMessage(notice.message, {
        modal: true,
        detail: notice.detail,
      });
      return;
    }
    logFailure("分岐を合わせられなかった", { 置き場: label, 詳細: result.reason });
    const action = await vscode.window.showErrorMessage(
      notice.message,
      { modal: true, detail: notice.detail },
      ...(result.tooLarge ? [IGNORE_LARGE_FILES_LABEL] : []),
      "ログを表示"
    );
    if (action === IGNORE_LARGE_FILES_LABEL && result.tooLarge) {
      await ignoreLargeFiles(
        result.tooLarge.root,
        result.tooLarge.files,
        deps.registry.list(),
        "もう一度お試しください。"
      );
    }
    if (action === "ログを表示") showLog();
    return;
  }

  logStep(
    `分岐を合わせた（${label}／取り込み ${result.incoming}件` +
      `／設定資料 ${result.settingsAutoResolved.length}件` +
      `／一括で新しいほう ${result.settingsBulkResolved}件` +
      `／作者が選んだ ${result.manuscriptConflicts.length}件）`
  );
  await deps.monitor?.refreshAll({ fetch: false });
  void vscode.window.showInformationMessage(
    describeFoldSuccess(label, result, options)
  );
}

/** 退避の枝の名前。**日付で分かるようにする** */
function backupBranchName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `backup/${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-合わせる前`
  );
}

/** まだ解決していないファイル */
async function unmergedFiles(
  root: string,
  run: GitCommandRunner
): Promise<string[]> {
  const result = await run(
    ["diff", "--name-only", "--diff-filter=U", "-z"],
    root,
    15_000
  );
  if (result.code !== 0) return [];
  return [
    ...new Set(result.stdout.split("\u0000").filter((name) => name !== "")),
  ];
}

/** 畳んだ結果として入ったファイル。名前が変わったものは、元の名前も入れる（無くなったのも合流の結果） */
async function stagedFiles(
  root: string,
  run: GitCommandRunner
): Promise<string[]> {
  const result = await run(
    ["diff", "--cached", "--name-only", "--no-renames", "-z"],
    root,
    30_000
  );
  if (result.code !== 0) return [];
  return result.stdout.split("\u0000").filter((name) => name !== "");
}

/**
 * 追跡している文章ファイルの指紋。
 *
 * **中身をそのまま読んで数える。** gitに聞くと改行の自動変換が入った後の姿を
 * 答えるので、**まさに確かめたい変化が見えなくなる**。
 */
async function fingerprints(
  root: string,
  run: GitCommandRunner
): Promise<Map<string, string>> {
  const listed = await run(["ls-files", "-z"], root, 30_000);
  const files = listed.stdout
    .split("\u0000")
    .filter((name) => name !== "")
    .filter((name) =>
      WATCHED_EXTENSIONS.some((extension) =>
        name.toLowerCase().endsWith(extension)
      )
    )
    // 製品が書き足す機械の記録は見ない。選ぶ窓が出ている間に作者が保存すると、製品が記録を書き足す。
    // それで検査に落ちると、選んだ分まで全部戻ってしまう（2026-12-24）
    .filter((name) => !isMachineRecord(name));

  return hashesOf(root, files);
}

/** 競合マーカーが残っているファイル */
async function filesWithMarkers(
  root: string,
  files: readonly string[]
): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) {
    const bytes = await readBytes(paths.join(root, file));
    if (!bytes) continue;
    // 判定に要るのは行頭の記号だけなので、読めない文字は捨てて構わない
    if (containsConflictMarkers(new TextDecoder().decode(bytes))) found.push(file);
  }
  return found;
}

/**
 * 印の残っているファイルから、**前から印ごと記録されていたもの**を除く。
 *
 * 2026-12-24 までの取り込みは、印の入った原稿を記録して送ることがあった。それが GitHub にあるだけで
 * 止めると、この PC の別の話の直しまで、いつまでも送れない。印の行がどれも合わせる前の版（この PC か
 * GitHub）にあれば、この合流が作った印ではないので通す。印の残った話は `leftMarkers.ts` が知らせる。
 *
 * 片方がフォルダーごと名前を変えていると、git は話を新しいフォルダーへ置き直すので、同じ道には版が無い。
 * **中身が、どちらかの記録に在るファイルとそっくり同じなら**、この合流は何も書き足していないので通す
 */
async function markersFromThisMerge(
  root: string,
  upstream: string,
  files: readonly string[],
  run: GitCommandRunner
): Promise<string[]> {
  const markerLines = (text: string): string[] =>
    text.split("\n").filter((line) => hasMarkerLines(line)).map((line) => line.trimEnd());
  let recorded: Promise<Set<string>> | undefined;
  /** どちらかの記録に、そっくり同じ中身のファイルが在るか。調べられなければ「無い」（検査で止まる側） */
  const isRecordedAsIs = async (file: string): Promise<boolean> => {
    recorded ??= blobsIn(root, ["HEAD", upstream], run);
    const hashed = await run(["hash-object", "--", file], root, 15_000);
    return hashed.code === 0 && (await recorded).has(hashed.stdout.trim());
  };
  const made: string[] = [];
  for (const file of files) {
    const known = new Set<string>();
    for (const version of ["HEAD", upstream]) {
      const found = await run(["show", `${version}:${file}`], root, 15_000);
      if (found.code === 0) for (const line of markerLines(found.stdout)) known.add(line);
    }
    const bytes = await readBytes(paths.join(root, file));
    const isKnown = bytes && markerLines(new TextDecoder().decode(bytes)).every((line) => known.has(line));
    if (!isKnown && !(bytes && (await isRecordedAsIs(file)))) made.push(file);
  }
  return made;
}

/** 記録に在るファイルの中身の番号（git の blob） */
async function blobsIn(root: string, commits: readonly string[], run: GitCommandRunner): Promise<Set<string>> {
  const found = new Set<string>();
  for (const commit of commits) {
    const listed = await run(["ls-tree", "-r", "-z", commit], root, 30_000);
    if (listed.code !== 0) continue;
    // 「モード 種類 番号<タブ>道」
    for (const line of listed.stdout.split("\u0000")) {
      const id = line.split("\t")[0]?.split(" ")[2];
      if (id) found.add(id);
    }
  }
  return found;
}

/** 作者の原稿・設定資料ではなく、製品が自分で書き足す記録か */
function isMachineRecord(file: string): boolean {
  return isAutoWrittenPath(file) || isAppendOnlyPath(file) || /(^|\/)\.aiwriter\/sessions\//.test(file);
}

/** 1度に読むファイルの数。書庫には数千のファイルがあり、1つずつ読むと合わせるたびに何秒も待つ */
const HASH_BATCH = 32;

/**
 * 前後で比べるだけの指紋。`sha256Bytes` は1バイトずつ計算するので、数千のファイルには遅い。
 * 標準の計算（WebCrypto）はブラウザ版の束にも入れられる（`node:crypto` は入れられない）
 */
async function quickHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(digest, (one) => one.toString(16).padStart(2, "0")).join("");
}

/** いまの中身の指紋（置き場の根からの道 → 指紋）。無いファイルは入らない */
async function hashesOf(root: string, files: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (let from = 0; from < files.length; from += HASH_BATCH) {
    const batch = files.slice(from, from + HASH_BATCH);
    const hashes = await Promise.all(
      batch.map(async (file) => {
        const bytes = await readBytes(paths.join(root, file));
        return bytes && (await quickHash(bytes));
      })
    );
    hashes.forEach((hash, index) => {
      if (hash !== undefined) map.set(batch[index], hash);
    });
  }
  return map;
}

/**
 * 残す文を選ぶ窓が出ている間に作者が直して保存した話を、控えへ写す。写せたファイルと、写せなかったファイルを返す。
 *
 * **合わせるのをやめると、まだ決まっていない話は合わせる前の中身へ戻る。** 印の入った原稿はエディターで
 * 開けるので、窓を閉じて手で直すことがある。その文は、まだどの記録にも入っていない。
 * もう決めた話（`decided`）の手直しは、決めたときに選ぶ画面が控えている。
 */
async function keepEditedWhileChoosing(
  root: string,
  asked: readonly string[],
  /** 窓を出す前の指紋。無かった・読めなかった話は入っていない（いま在れば、作者が書いたものとして写す） */
  shown: ReadonlyMap<string, string>,
  decided: readonly string[]
): Promise<{ kept: string[]; failed: string[] }> {
  const files = asked.filter((file) => !decided.includes(file));
  const now = await hashesOf(root, files);
  const edited: string[] = [];
  for (const file of files) {
    const hash = now.get(file);
    // 読めなくなった話は、手を入れたかが分からない。「変わっていない」と決めず、控えを写す側（写せなければ止まる）へ
    if (hash ? shown.get(file) !== hash : await isPresent(paths.join(root, file))) edited.push(file);
  }
  const outcome: { kept: string[]; failed: string[] } = { kept: [], failed: [] };
  if (edited.length === 0) return outcome;
  const { keepRecoveryCopy } = await import("./resolveConflicts.js");
  for (const file of edited) {
    ((await keepRecoveryCopy(paths.join(root, file))) ? outcome.kept : outcome.failed).push(file);
  }
  return outcome;
}

function describeEditedWhileChoosing(files: readonly string[]): string {
  if (files.length === 0) return "";
  return `\n\n選んでいる間に直した文（${[...new Set(files.map(baseNameOf))].join("、")}）は、バックアップ（${[...new Set(files.map(recoveryFolderOf))].join("、")}）に残しました。`;
}

/** 控えの場所（置き場からの道）。戻したあとは話が別のフォルダーに在ることがあるので、「同じフォルダー」と言わない */
function recoveryFolderOf(file: string): string {
  const folder = file.split("/").slice(0, -1).join("/");
  return folder === "" ? ".novelai-recovery" : `${folder}/.novelai-recovery`;
}

async function readBytes(filePath: string): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(paths.toUri(filePath));
  } catch {
    // 消えたファイルは「指紋なし」として扱う。`unexpectedChanges` が拾う
    return undefined;
  }
}

/** そこにファイルが在るか。**読めないだけなら「在る」**（設計書5.5.22。`readBytes` は、どちらも undefined で返す） */
async function isPresent(filePath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.readFile(paths.toUri(filePath));
    return true;
  } catch (error) {
    return !isNotFound(error);
  }
}

/** ファイル名だけを取り出す。**gitは常に `/` 区切りで返す** */
function baseNameOf(filePath: string): string {
  const parts = filePath.split("/");
  return parts[parts.length - 1] || filePath;
}


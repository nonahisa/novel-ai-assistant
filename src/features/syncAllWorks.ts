import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { WorkRegistry } from "../core/workRegistry";
import {
  fetchRemote,
  headCommit,
  pullFastForward,
  push,
  readPendingPaths,
  readRepoRoot,
  readSyncStatus,
  refreshAfterFetch,
  runGit,
  type GitCommandRunner,
} from "../core/git";
import { describeSkippedDriveWorks } from "../core/driveDestination";
import { countBaselineOnlyStats, countTrackableFiles, hasCommitIdentity } from "../core/gitSetup";
import * as paths from "../core/paths";
import { learnRealPlaces } from "../core/realPlace";
import { buildSyncTarget } from "../core/syncTarget";
import {
  readDivergenceConflicts,
  readUndecidedSettings,
  type ConflictWalkStart,
} from "../core/divergenceScan";
import { mapLimit } from "../core/mapLimit";
import { canFetch, pullBeforeRecording } from "./gitSync";
import { describeCaseClash, foldDivergence } from "./resolveDivergence";
import { checkDeletionBeforeSend, commitAllAsking, forgetSentDeletions } from "./massDeletionAsk";
import { noticeLeftDrafts } from "./strandedDraftNotice";
import { describeLeftMarkers, findLeftMarkers, type LeftMarkers } from "./leftMarkers";
import {
  actionablePlans,
  afterCommit,
  describeOutcomes,
  describeSyncConfirm,
  describeMissingWorks,
  describeSyncSkips,
  describeTargetWorks,
  planSyncAll,
  syncChoiceOf,
  syncCommitMessage,
  unregisterMissingWorkLabel,
  worksTouchedByPaths,
  type FoldSummary,
  type SyncTargetOutcome,
  type SyncTargetPlan,
  type SyncTargetState,
} from "../core/syncAllPlan";
import {
  logFailure,
  logStep,
  showLog,
} from "../core/logger";
import { useSyncLog } from "./syncLog";
import { workLearningAfterPush, workLearningAfterSync } from "./workLearningHooks";
import { findMissingWorks } from "../core/workFolderPresence";
import { withCancellableProgress } from "../views/progress";
import { whenNoticePicked } from "../views/notify";
import { CHOOSE_TEXT_TO_KEEP } from "../core/gitSyncMenuText";
import {
  describeIgnoredCollision,
  FINISH_REVIEW_COMMAND,
  finishReviewLabel,
  IDENTITY_MISSING_HINT,
  PULL_INTERRUPTED,
  SETUP_GITHUB_COMMAND,
  setupGithubLabel,
} from "../core/syncEntryNames";
import type { GitSyncMonitorLike } from "./gitSyncStub";
import type { SyncPresave } from "./presaveBeforeSync";
import { describePresaveFailures } from "../core/syncPresave";
import { readAutoResendSettings } from "./autoResend";
import { globalFetchTroubleMemory } from "./fetchTroubleMemory";
import { globalPushRejections } from "./pushRejectionMemory";
import {
  describeTooLargeToRecord,
  describeTooLargeToSend,
  findLargeFilesToRecord,
  findLargeFilesToSend,
} from "../core/gitLargeFiles";
import { indexLockedText, noReasonText } from "../core/gitFailureReason";
import { IGNORE_LARGE_FILES_LABEL, ignoreLargeFiles } from "./largeFilesIgnore";

/**
 * 作品をすべて同期する（設計書5.5.14）。
 *
 * 作者の依頼（2026-08-24）：「作品をすべて同期するを実装してください」。
 *
 * ## 1作品ずつ押さなくてよくする
 *
 * これまでの「GitHubと同期」は1作品ずつだった。作品が増えるほど、
 * 同じ手順を何度も踏むことになる。
 *
 * ## 置き場ごとにまとめる
 *
 * 既定では**1つのリポジトリに複数の作品**が入っている（書庫、5.7）。
 * 作品ごとに回すと同じ置き場を何度も処理し、**送信の確認が作品の数だけ
 * 出る**。置き場を鍵にしてまとめてから動かす。
 *
 * ## 確認は最初に1回だけ
 *
 * 送信は外へ出る操作なので確認が要る（5.5.1）。だが置き場ごとに訊くと、
 * 押しっぱなしの作業になって**読まずに押す**ようになる。
 * **何が起きるかを一覧で見せて、1回だけ訊く。**
 *
 * ## 1つ失敗しても、残りを続ける
 *
 * 置き場ごとに独立している。1つが拒まれても他は同期できるので、
 * **失敗を記録して続け、最後にまとめて報告する**（この作品の他の
 * 一括処理と同じ考え方）。
 */

export interface SyncAllDeps {
  registry: WorkRegistry;
  /** 済んだあとに状態表示を作り直すためだけに使う */
  monitor: GitSyncMonitorLike;
  run?: GitCommandRunner;
  /**
   * 取り込みのあいだ、設定資料の見張りを止める（設計書5.5.18）。
   *
   * gitが書いたファイルも外部変更として拾うため、止めないと
   * 置き場の数だけ「拡張機能の外で変更されました」が出る
   */
  pauseSettingsWatch?: () => () => void;
  /**
   * ファイル更新の知らせをためて、最後に1回だけ出す（設計書5.5.18）。
   *
   * 返ってきた関数を呼ぶと、まとめて出す
   */
  batchFileNotices?: () => () => Promise<void>;
  /**
   * 記録の前に、作品の中の未保存を保存する（設計書5.5.19。作者の裁定 2026-10-04）。
   *
   * 呼び出し側（`extension.ts`・`handoffSync.ts`）が `createSyncPresave()` を渡す。
   * 渡さなければ保存しない（これまでどおり）——ここで VS Code の文書と原稿
   * エディターを直に引くと、手順の試験（`syncAllWorksRun.test.ts`）が
   * 原稿エディターの大きな部品まで読み込むことになるため
   */
  presave?: SyncPresave;
  /**
   * 編集者モードか（作者の判断 2026-11-01）。**編集者の「保存・同期」は受け取るだけ**
   * で、記録も送信もしない（`planSyncTarget`）。呼び出し側（`handoffSync.ts`）が
   * `isEditorMode()` を読んで渡す——ここで設定を読むと、手順の試験が設定の
   * 差し替えに縛られる
   */
  editor?: boolean;
  /**
   * 自動の送り直しが入っているか（作者の裁定 2026-11-03）。送信が届かなかったときに
   * 「自動で送ります」と言ってよいかが決まる。省けば設定（`novelai.git.autoResend`）を読む
   */
  autoResend?: boolean;
  /**
   * 編集者モードで取りに行きが失敗した作品の、受け取れなかった理由の見分け（設計書5.7.5.4）。
   * 省けば GitHub の API で見分ける（`editorFetchTrouble.ts`。動的 import）。試験の差し替え口
   */
  diagnoseFetch?: (work: WorkEntry) => Promise<"revoked" | "offline" | "unknown">;
  /** 見分けた理由の知らせ（試験の差し替え口）。省けば `showFetchTrouble` */
  showFetchTrouble?: (work: WorkEntry, trouble: "revoked" | "offline") => void;
  /** git の同期から外す作品（送り先が Google ドライブの作品。設計書5.10.9） */
  skipWork?: (work: WorkEntry) => boolean;
  /**
   * 外した作品を結果の知らせに書くか（「すべて同期」を直に押したとき。［保存・同期］は
   * ドライブの分を自分で知らせるので書かない）
   */
  noteSkippedWorks?: boolean;
  /**
   * この作品の置き場だけをそろえる（原稿エディターの［保存・同期］。作者の決定 2026-12-28。
   * 設計書6.124.4）。**絞るのは作品ではなく置き場**——送る単位は置き場なので、同じ置き場の
   * ほかの作品は一緒に送られ、確認の窓と結果に今までどおり名前が出る。ほかの置き場は
   * 状態も読まず、報告にも出さない
   */
  onlyWork?: WorkEntry;
}

export async function syncAllWorks(deps: SyncAllDeps): Promise<void> {
  const all = deps.registry.list();
  const only = deps.onlyWork;
  const works = all.filter(
    (work) => !deps.skipWork?.(work) && (only === undefined || work.id === only.id)
  );
  // 絞った作品が登録から外れていた。**全部の同期へは広げない**
  if (only && works.length === 0) return;
  const skippedNote = deps.noteSkippedWorks
    ? describeSkippedDriveWorks(all.filter((work) => deps.skipWork?.(work)).map((work) => work.title))
    : "";
  if (works.length === 0 && all.length > 0) {
    // 全部が Google ドライブの作品。git では何もしない
    if (skippedNote) void vscode.window.showInformationMessage(skippedNote.replace(/^\n+/, ""));
    return;
  }
  if (works.length === 0) {
    void vscode.window.showInformationMessage(
      "登録されている作品がありません。先に作品を追加してください。"
    );
    return;
  }

  const states = await withCancellableProgress(
    "同期の状態を確認しています…",
    async (progress, token) => collectStates(deps, works, progress, token)
  );
  if (!states) return;
  const finished = await syncStates(deps, all, works, states, skippedNote);
  // 学習した文字変換の同期（設計書5.5.23）。記録が公開・共有になっていないかを、同期の報告のあとで見る。
  // 編集者の同期は受信だけなので、何もしない。作者が［キャンセル］した回は、続けて窓を出さない
  if (finished && !deps.editor) {
    await workLearningAfterSync(states.flatMap(({ status }) => (status.kind === "tracked" ? [status.root] : [])));
  }
}

/** 状態を読み終えた置き場を、確かめてから順に同期し、結果を知らせる。作者がやめたら false */
async function syncStates(
  deps: SyncAllDeps,
  all: readonly WorkEntry[],
  works: readonly WorkEntry[],
  states: SyncTargetState[],
  /** 外した作品の一言（Google ドライブの作品。設計書5.10.9） */
  skippedNote: string
): Promise<boolean> {
  const only = deps.onlyWork;
  if (deps.editor) await diagnoseEditorFetchTroubles(deps, states);

  const plans = planSyncAll(states, { editor: deps.editor });
  const doing = actionablePlans(plans);
  if (doing.length === 0) {
    // 書庫に同期するものが無くても、編集部の提案は届いているかもしれない
    await collectEditorInboxAfterSync(works);
    // **受け取れなかった理由が分かった置き場は、その知らせを別に出す**（設計書5.7.5.4）。
    // 「同期するものはありませんでした」で始めると、届いていないことが伝わらない
    // （届いていないことを先に書く。2026-11-03 の決まり）
    showFetchTroubles(deps, plans);
    const rest = plans.filter((plan) => !isFetchTroublePlan(plan));
    const marked = await collectLeftMarkers(deps, plans);
    if (rest.length < plans.length && describeSyncSkips(rest, "after") === "" && marked.length === 0) return true;
    // **止まっている所があれば、次の手をボタンで出す**（作者の判断 2026-11-01）。
    // 「競合が残っています」「送り先が未設定です」と言うだけでは、押す所が
    // メニューから消えた今は行き止まりになる。ボタンの答えは待たない
    const next = nextSteps(rest, [], marked);
    // **止めた置き場があるなら、「同期するものはありませんでした」で始めない**
    // （届いていないことを先に書く。2026-11-03 の決まり。2026-11-14 の作品のフォルダーが無い件）
    const skips = describeSyncSkips(rest, "after");
    whenNoticePicked(
      vscode.window.showInformationMessage(
        (hasMissingWorks(rest)
          ? skips.replace(/^\n+/, "")
          : `同期するものはありませんでした。${skips}${skippedNote}`) + describeLeftMarkers(marked),
        ...next.map((step) => step.label)
      ),
      (picked) => runNextStep(next, picked),
      { label: "保存・同期の次の手" }
    );
    return true;
  }

  const start = await confirm(doing, plans);
  if (!start) return false;

  // **同期の最中は、設定資料の見張りとファイル更新の知らせを黙らせる**
  // （設計書5.5.18）。gitの書き込みで置き場の数だけ問いが並ぶのを防ぐ
  const resumeWatch = deps.pauseSettingsWatch?.();
  const flushNotices = deps.batchFileNotices?.();

  let outcomes: SyncTargetOutcome[] | undefined;
  try {
    outcomes = await withCancellableProgress(
      "作品を同期しています…",
      async (progress, token) => {
        const done: SyncTargetOutcome[] = [];
        for (const [index, plan] of doing.entries()) {
          if (token.isCancellationRequested) break;
          progress.report({
            message: `${describeTargetWorks(plan.target)}（${index + 1}/${
              doing.length
            }）`,
          });
          done.push(await runPlan(deps, plan, progress, start));
        }
        return done;
      }
    );
  } finally {
    resumeWatch?.();
  }
  if (!outcomes) {
    await flushNotices?.();
    return false;
  }

  // 状態表示を作り直す。押したのに件数が古いままだと、通ったのか分からない
  if (only && deps.monitor.refreshRoot) {
    await deps.monitor.refreshRoot(only, { fetch: false, notify: false });
  } else {
    await deps.monitor.refreshAll({ fetch: false });
  }
  // 前のバージョンの取り込みが退避に残した文があれば、1度だけ知らせる（設計書5.5.18 ①）
  for (const { plan } of outcomes) {
    await useSyncLog(plan.target.folderPath, plan.target.works, plan.target.involved);
    await noticeLeftDrafts(plan.target.folderPath, deps.run ?? runGit);
  }
  // ためた「N件のファイルが更新されました」を、ここで1回だけ出す
  await flushNotices?.();

  // 編集部から提案が届いていれば［提案を見る］付きで知らせる（作者の裁定、2026-10-28。
  // 2026-11-01 からパネルは勝手に開かない。編集者モードでは届いた作者の採否を知らせる）。
  // 編集用リポジトリは書庫の同期の対象外なので別口で取り寄せる。
  // **失敗しても同期の報告を止めない**
  await collectEditorInboxAfterSync(works);
  // 取り込みで承認待ちや設定資料が届いたかもしれない（編集部の提案は印の数え手が
  // 見る置き場に入っていないので、合図の理由にしない）。
  // git が書いたファイルは見張りに乗らないことがあるので、メニューの印を数え直させる
  // （2026-10-30、母艦のレビュー）
  deps.monitor.notifyRepositoryChanged?.();

  const marked = await collectLeftMarkers(deps, plans);
  await report(
    outcomes,
    plans,
    deps.autoResend ?? readAutoResendSettings().enabled !== false,
    skippedNote,
    marked
  );
  // ほかの置き場を同期した回でも、届かなかった置き場には［この作品の編集終了］を出す
  showFetchTroubles(deps, plans);
  return true;
}

/**
 * 競合の印ごと記録されてしまった話（`leftMarkers.ts`）。食い違ったまま止まっている置き場は、
 * 「決まっていない」とすでに言っているので見ない。編集者は本文を書けないので知らせない
 */
async function collectLeftMarkers(
  deps: SyncAllDeps,
  plans: readonly SyncTargetPlan[]
): Promise<LeftMarkers[]> {
  if (deps.editor) return [];
  const marked: LeftMarkers[] = [];
  for (const { target, skip } of plans) {
    if (!("root" in target.status) || skip === "unmerged" || skip === "work_missing") continue;
    marked.push(...(await findLeftMarkers(target.folderPath, target.works, deps.run ?? runGit)));
  }
  return marked;
}

/** 受け取れなかった理由が分かった（専用の知らせを出す）置き場か */
function isFetchTroublePlan(plan: SyncTargetPlan): boolean {
  return plan.skip === "fetch_revoked" || plan.skip === "fetch_offline";
}

/** 計画の作品（知らせの題・ボタンの行き先） */
function troubleWorkOf(plan: SyncTargetPlan): WorkEntry | undefined {
  return plan.target.involved?.[0] ?? plan.target.works[0];
}

/** 受け取れなかった理由が分かった置き場ごとに、専用の知らせを出す */
function showFetchTroubles(deps: SyncAllDeps, plans: readonly SyncTargetPlan[]): void {
  for (const plan of plans) {
    if (!isFetchTroublePlan(plan)) continue;
    const work = troubleWorkOf(plan);
    if (!work) continue;
    const trouble = plan.skip === "fetch_revoked" ? "revoked" : "offline";
    if (deps.showFetchTrouble) {
      deps.showFetchTrouble(work, trouble);
      continue;
    }
    void import("./editorFetchTrouble.js")
      .then((module) => module.showFetchTrouble(work, trouble))
      .catch((error: unknown) => {
        logFailure("受け取れなかった理由の知らせ", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

/**
 * 編集者モードで、取りに行けなかった置き場の理由を GitHub の API で見分ける（設計書5.7.5.4。
 * 作者の決定 2026-11-07「分けて知らせる」）。**引くのは失敗した置き場だけ。** 取りに行けた
 * 置き場は、自動の取りに行きの「もう知らせた」の覚えを消す。見分けに失敗しても同期は止めない
 */
async function diagnoseEditorFetchTroubles(
  deps: SyncAllDeps,
  states: SyncTargetState[]
): Promise<void> {
  for (const state of states) {
    const work = state.involved?.[0] ?? state.works[0];
    if (!work) continue;
    try {
      if (!state.fetchFailed) {
        if (state.status.kind === "tracked") {
          for (const one of state.works) await globalFetchTroubleMemory.clear(one.id);
        }
        continue;
      }
      const run = deps.run;
      const diagnose =
        deps.diagnoseFetch ??
        (async (target: WorkEntry) =>
          (await import("./editorFetchTrouble.js")).diagnoseFetchFailure(
            target,
            { auto: false },
            run ? { run } : {}
          ));
      const trouble = await diagnose(work);
      if (trouble === "unknown") continue;
      state.fetchTrouble = trouble;
      // 押した操作で知らせるので、開いたときの自動の取りに行きで重ねない
      if (trouble === "revoked") await globalFetchTroubleMemory.mark(work.id);
    } catch (error) {
      logFailure("受け取れなかった理由の見分け", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** 同期のあとの、編集部の提案の取り込み。例外は外へ出さない */
async function collectEditorInboxAfterSync(
  works: readonly WorkEntry[]
): Promise<void> {
  try {
    const automation = await import("./editingAutomation.js");
    await automation.collectEditorInboxQuietly(works);
  } catch (error) {
    logFailure("同期のあとの編集者の提案の取り込み", {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 置き場ごとの状態読みを同時に走らせる数の上限（作者の裁定 2026-11-05）。
 *
 * ノートPCでは git を1回起こすのに約150〜190ms かかり、置き場を順に読むと
 * 確認の窓まで数秒かかった。4本同時にすると2〜2.5倍速い（実測）。上限なしだと
 * 置き場が多い作者の機械で git が一度に何十本も起き、ディスクを奪い合って
 * かえって遅くなるので、4で止める。
 */
export const STATE_READ_CONCURRENCY = 4;

/** 置き場ごとの状態を集める */
async function collectStates(
  deps: SyncAllDeps,
  allWorks: readonly WorkEntry[],
  progress: { report(value: { message?: string }): void },
  token: vscode.CancellationToken
): Promise<SyncTargetState[]> {
  const states: SyncTargetState[] = [];
  const seen = new Set<string>();
  /** 根は分かるのに状態が読めなかった作品（根の鍵 → 最初の1件）。下の説明 */
  const held = new Map<
    string,
    { work: WorkEntry; root: string; status: SyncTargetState["status"] }
  >();

  // **まず全作品の根だけを（同時に）調べる**（2026-10-29 の測定）。
  // 以前は作品ごとに状態を全部読んでから「同じ置き場はもう見た」と
  // 飛ばしていたので、書庫では作品の数だけ git が並んだ（写しの7作品で、
  // 確認の窓まで git 73回・1.3秒）。根が分かれば、同じ置き場の2作品目
  // からは状態を読まずに済む
  if (token.isCancellationRequested) return states;
  /*
    **フォルダーが無い作品は、git に読ませない**（2026-11-14 の作者の実データ）。
    無いフォルダーを cwd にした git は起動できず、その作品だけが「gitが見つかりません」の
    置き場として報告に出ていた。無い作品は、根の中に入る置き場の `missingWorks` として
    あとで付け、その置き場の同期を止める（`planSyncTarget` の `work_missing`）
  */
  // 1作品に絞った回も、**無い作品は登録の全部から探す**。同じ置き場のほかの作品が
  // 無いまま記録すると、その作品の削除ごと送ってしまう（`work_missing`）
  const missing = await findMissingWorks(
    deps.onlyWork ? deps.registry.list().filter((work) => !deps.skipWork?.(work)) : allWorks
  );
  const missingIds = new Set(missing.map((work) => work.id));
  const works = allWorks.filter((work) => !missingIds.has(work.id));
  const roots = await Promise.all(
    works.map((work) => readRepoRoot(work.folderPath, deps.run))
  );

  // 置き場ごとの最初の作品で、状態を読む。並びは今までと同じ（最初に現れた順）
  const firsts: Array<{
    work: WorkEntry;
    root: string;
    status: SyncTargetState["status"];
  }> = [];
  // **置き場の最初の作品の状態は、先に同時に（上限つきで）読んでおく。**
  // 下のループは今までどおり順に判定する（読みが失敗したときに同じ置き場の次の
  // 作品へ移る分岐が、前の結果に依るため）。先読みしていない作品は、ループの中で読む
  const firstIndexes: number[] = [];
  const planned = new Set<string>();
  for (const [index] of works.entries()) {
    const known = roots[index];
    if (known !== undefined) {
      const key = known.toLowerCase();
      if (planned.has(key)) continue;
      planned.add(key);
    }
    firstIndexes.push(index);
  }
  const prefetched = new Map<number, SyncTargetState["status"]>();
  if (!token.isCancellationRequested) {
    await mapLimit(firstIndexes, STATE_READ_CONCURRENCY, async (index) => {
      if (token.isCancellationRequested) return;
      prefetched.set(
        index,
        await readSyncStatus(works[index].folderPath, deps.run, undefined, roots[index])
      );
    });
  }
  for (const [index, work] of works.entries()) {
    if (token.isCancellationRequested) return states;
    const known = roots[index];
    if (known !== undefined && seen.has(known.toLowerCase())) continue;
    progress.report({ message: work.title });

    // **最初の作品のフォルダーで読む**（今までと同じ）。根で読むと
    // 「その作品のぶん」（`…Here`）の値が変わる
    const status =
      prefetched.get(index) ??
      (await readSyncStatus(work.folderPath, deps.run, undefined, known));
    // リポジトリの根が分かるなら、そこを置き場にする。
    // 根が読めなかった作品は、状態（リポジトリでない・git が無い）の
    // ためにそのフォルダーを置き場として残す。**同じ根の作品を二度処理しない**
    /*
      **根は読めたのに状態の読みが根なしで失敗した作品は、すぐには項目にしない**
      （2026-10-30、母艦の再レビュー）。同じ置き場のほかの作品で読めれば、その
      置き場の項目に入るので、失敗の項目を足すと報告に同じ作品が2回出る。
      最後まで同じ置き場が読めなかったときだけ、失敗の項目として残す
    */
    if (known !== undefined && !("root" in status && status.root)) {
      const heldKey = known.toLowerCase();
      if (!held.has(heldKey)) held.set(heldKey, { work, root: work.folderPath, status });
      continue;
    }
    const root = "root" in status && status.root ? status.root : work.folderPath;
    const key = root.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    /*
      **根の鍵は、この作品の読みで根が読めたときだけ「見た」にする**
      （2026-10-30、母艦のレビュー）。読みが一時的に失敗（根なし）でも
      根の鍵を入れると、同じ置き場のほかの作品がこの回の同期から外れる
    */
    if (known !== undefined && "root" in status && status.root) {
      seen.add(known.toLowerCase());
    }
    firsts.push({ work, root, status });
  }
  // 最後まで同じ置き場が読めなかった作品だけ、失敗の項目として残す（上の \`held\`）
  for (const [heldKey, entry] of held) {
    if (seen.has(heldKey)) continue;
    seen.add(entry.root.toLowerCase());
    firsts.push(entry);
  }

  // **遅れの件数は、リモートを取りに行ったあとでないと当てにならない**
  // （設計書5.5.18）。記録より先に早送りできるかどうかがこの数で決まる
  // ため、取りに行ってから読み直す。**fetchは置き場ごとに1回だけ**——作品ごとに
  // 走らせると、書庫では作品の数だけ回線を使う。
  // **置き場どうしは同時に取りに行く**（回線の待ちを置き場の数だけ重ねない）。
  // 取りに行けなくても止めない。手元が知っている範囲で進めるだけで、
  // いまより悪くはならない
  if (token.isCancellationRequested) return states;
  // 取りに行けなかった置き場は印を残す（2026-11-02）。止めはしないが、ほかにやることが
  // 無いときに「同期は取れています」と言わないため（`SyncTargetState.fetchFailed`）
  const fetchedRoots = await Promise.all(
    firsts.map(async ({ root, status }): Promise<"fetched" | "failed" | "skipped"> => {
      if (!canFetch(status)) return "skipped";
      const fetched = await fetchRemote(root, deps.run);
      if (!fetched.ok) {
        logFailure("すべて同期：状態を調べる前のfetchに失敗", {
          置き場: root,
          詳細: fetched.detail ?? "（詳細なし）",
        });
        return "failed";
      }
      return "fetched";
    })
  );

  // 根を git に訊いていない作品（1作品に絞った回のほかの作品・フォルダーが無い作品）も、
  // 登録の道の書き方の違いで見落とさない
  await learnRealPlaces(
    firsts.map((first) => first.root),
    deps.registry.list().map((entry) => entry.folderPath)
  );

  // **置き場ごとの読み直し・衝突の数え・記録できる件数も、同時に（上限つきで）。**
  // 結果は置き場の並びのまま返る（`mapLimit`）。中止されたら、その置き場から先は足さない
  const built = await mapLimit(
    firsts,
    STATE_READ_CONCURRENCY,
    async (first, index): Promise<SyncTargetState | undefined> => {
      if (token.isCancellationRequested) return undefined;
      const { work, root } = first;
      let status = first.status;
      progress.report({ message: work.title });

      const fetchFailed = fetchedRoots[index] === "failed";
      if (fetchedRoots[index] !== "skipped") {
        // fetch で変わるのは上流の参照と ahead／behind だけ。残りは前に読んだ値を使う
        status = await refreshAfterFetch(status, root, deps.run);
      }
      // **分かれているなら、同じ箇所の衝突の件数まで数える**（設計書5.5.18）。
      // 確認の画面で「選ぶことになるのか」が分かるようにするため
      if (status.kind === "tracked" && status.ahead > 0 && status.behind > 0) {
        const conflicts = await readDivergenceConflicts(
          status.root,
          status.upstream,
          deps.run ?? runGit
        );
        if (conflicts) {
          // **規則で決まらない設定資料があるか**まで見る（案2）。確認の窓に
          // 選び方のボタンを並べるかどうかが、これで決まる
          const undecidedSettings = await readUndecidedSettings(
            status.root,
            status.upstream,
            conflicts.settings,
            deps.run ?? runGit
          );
          status = { ...status, conflicts: { ...conflicts, undecidedSettings } };
        }
      }

      const target = buildSyncTarget(root, deps.registry.list());
      // 記録される件数は、置き場の根で数える
      const trackable =
        status.kind === "not_a_repo" || status.kind === "git_missing"
          ? 0
          : await countTrackableFiles(root, deps.run ?? runGit);
      /*
        **未保存の文書も数える**（設計書5.5.19）。変更が未保存の文書にしか
        無い置き場は、ディスクの件数だけ見ると「同期は取れています」で
        飛ばされ、記録の前の保存までたどり着かない。数えるのは、置き場の根
        ではなく**登録された作品のフォルダーの中**だけ
      */
      const unsaved =
        deps.presave &&
        status.kind !== "not_a_repo" &&
        status.kind !== "git_missing"
          ? deps.presave.countUnsaved(target.works.map((work) => work.folderPath))
          : 0;

      /*
        **字数の記録の基準だけの変更は、記録する理由にしない**（作者の決定 2026-12-05。
        モバイル版と同じ数え方）。`status.dirty` は字数の記録を数えないので、件数との差が
        字数の記録の行。差が無ければ git を余計に呼ばない
      */
      const statsLines = "dirty" in status ? trackable - status.dirty : 0;
      const baselineOnly =
        statsLines > 0
          ? await countBaselineOnlyStats(root, deps.run ?? runGit, (relativePath) => readWorkingText(root, relativePath))
          : 0;

      return {
        folderPath: root,
        label: target.label,
        works: target.works,
        status,
        trackable,
        ...(baselineOnly > 0 ? { baselineOnly } : {}),
        ...(unsaved > 0 ? { unsaved } : {}),
        ...(fetchFailed ? { fetchFailed: true } : {}),
        ...(await involvedWorks(deps, root, target.works, status)),
      };
    }
  );
  for (const state of built) if (state) states.push(state);
  attachMissingWorks(states, missing, deps.onlyWork);
  return states;
}

/** 置き場の根からの道で、作業の木のファイルを文字として読む。読めなければ undefined */
async function readWorkingText(root: string, relativePath: string): Promise<string | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(paths.toUri(`${root.replace(/[\\/]+$/, "")}/${relativePath}`));
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * フォルダーが無い作品を、それが入る置き場へ付ける（`SyncTargetState.missingWorks`）。
 *
 * 置き場の作品（`target.works`）は登録簿から道で決めているので、無い作品も入っている。
 * どの置き場にも入らない作品（作品ごとに分けたリポジトリが丸ごと無い）は、その作品だけの
 * 項目にして同じ理由で知らせる——黙って落とすと、作者は同期されたと読む
 */
function attachMissingWorks(
  states: SyncTargetState[],
  missing: readonly WorkEntry[],
  /** 1作品に絞った回。ほかの置き場の無い作品は、この回の話ではないので言わない */
  onlyWork?: WorkEntry
): void {
  if (missing.length === 0) return;
  const placed = new Set<string>();
  for (const state of states) {
    const inside = state.works.filter((work) =>
      missing.some((gone) => gone.id === work.id)
    );
    if (inside.length === 0) continue;
    state.missingWorks = inside;
    for (const work of inside) placed.add(work.id);
  }
  for (const work of missing) {
    if (placed.has(work.id)) continue;
    if (onlyWork && work.id !== onlyWork.id) continue;
    states.push({
      folderPath: work.folderPath,
      label: work.title,
      works: [work],
      status: { kind: "failed", detail: "作品のフォルダーが見つかりません" },
      trackable: 0,
      missingWorks: [work],
    });
  }
}

/**
 * 書庫の中で、この回に関わる作品を決める（作者の指摘、2026-10-12 夜）。
 *
 * 「書庫の全部作品名がでるのはわかりにくいです。作品名を特定してください」。
 * 確認の窓・進み具合・報告・ログに出す名前を、変わった道が当たる作品と
 * 未保存の文書がある作品に絞る。**git は置き場ごとに数回だけ**呼ぶ
 * （作品ごとには呼ばない。書庫では作品の数だけプロセスが起きる）。
 *
 * 作品が1つの置き場は調べない（名前はその作品に決まっている）。
 * 調べられなければ何も足さない——名前は書庫の名前だけになる。
 */
async function involvedWorks(
  deps: SyncAllDeps,
  root: string,
  works: readonly WorkEntry[],
  status: SyncTargetState["status"]
): Promise<{ involved?: WorkEntry[] }> {
  if (works.length <= 1) return {};
  if (status.kind === "not_a_repo" || status.kind === "git_missing") return {};
  const pending = await readPendingPaths(root, status, deps.run ?? runGit);
  if (!pending) return {};
  const touched = new Set(worksTouchedByPaths(root, works, pending));
  // 未保存の文書は git の道に現れないので、作品ごとに数える（git は呼ばない）
  const presave = deps.presave;
  return {
    involved: works.filter(
      (work) =>
        touched.has(work) ||
        (presave !== undefined && presave.countUnsaved([work.folderPath]) > 0)
    ),
  };
}

/**
 * 何が起きるかを見せて、1回だけ確認する。
 *
 * **選ぶ設定資料があれば、選び方もここで訊く**（作者の裁定、2026-10-01 案2）。
 * 続けて見比べの入口の窓が出ていたのを、この1つにまとめた。
 * 押さずに閉じたら undefined（同期しない）。
 */
async function confirm(
  doing: readonly SyncTargetPlan[],
  all: readonly SyncTargetPlan[]
): Promise<ConflictWalkStart | undefined> {
  const text = describeSyncConfirm(doing, all);
  const answer = await vscode.window.showInformationMessage(
    text.message,
    { modal: true, detail: text.detail },
    ...text.buttons
  );
  return syncChoiceOf(answer);
}

/**
 * 1つの置き場を同期する。
 *
 * **早送りで取り込める分を先に入れてから、記録 → 取り込み → 送信の順に
 * 行う**（設計書5.5.18）。遅れているだけの置き場を先に記録すると、
 * その1件で分岐が生まれてしまうためである。
 *
 * 途中で止まったら、そこで打ち切って理由を返す（続けても同じ理由で
 * 止まるため）。**止めるのはその置き場だけで、他の置き場は続ける。**
 */
async function runPlan(
  deps: SyncAllDeps,
  plan: SyncTargetPlan,
  progress?: { report(value: { message?: string }): void },
  start?: ConflictWalkStart
): Promise<SyncTargetOutcome> {
  const outcome: SyncTargetOutcome = {
    plan,
    committed: false,
    pulled: false,
    pushed: false,
  };
  const cwd = plan.target.folderPath;
  const run = deps.run ?? runGit;
  const name = describeTargetWorks(plan.target);
  /*
    **動かす直前にも、作品のフォルダーがそろっているかを確かめ直す**（2026-11-14）。
    調べてから確認の窓で押されるまでの間に、外付けドライブが外れる・クラウドが
    取り寄せ中に戻ることがある。無ければこの置き場は何もしない（ログも向けない）
  */
  const gone = await findMissingWorks(plan.target.works);
  if (gone.length > 0) {
    outcome.error = describeMissingWorks(gone, "after");
    return outcome;
  }
  /*
    **記録は、その置き場のログファイルへ残す**（0.45.0）。向けないと
    出力チャンネル止まりで、VS Code を閉じると消える。

    書庫なら**書庫のログ**（設計書5.7.9。2026-10-03 までは先頭の作品の
    ログへ紛れていた）。登録済みの作品が無い置き場では向けない（書き先が無い）。
  */
  await useSyncLog(cwd, plan.target.works, plan.target.involved);

  /*
    **記録の前に、作品の中の未保存を保存する**（設計書5.5.19。作者の裁定
    2026-10-04「記録の前に自動で保存する」）。

    **早送りの取り込みより前に置く。** 取り込みの前に、手元で直したファイルと
    GitHub で変わったファイルを突き合わせる。保存していない話は、ここで
    保存しないと突き合わせに入らない。取り込みのあとに保存すると、取り込みで
    変わったファイルへ VS Code の古い下書きを重ねることになり、保存が
    「ディスクの方が新しい」で通らないか、取り込んだ中身を潰す。

    **保存できなかった話があれば、この置き場は止める**（記録も取り込みも
    送信もしない）。黙って古い中身を記録しない。他の置き場は続ける。
  */
  let trackable = plan.target.trackable;
  // 1作品に絞った回は、先に全部を保存していない（`handoffSync.ts` の `syncOnlyWork`）。
  // 記録しない回（受け取るだけ）でも、取り込みの前に同じ置き場の未保存を保存しておく
  if ((plan.commit || deps.onlyWork) && deps.presave) {
    const folders = plan.target.works.map((work) => work.folderPath);
    const presaved = await deps.presave.saveInside(folders);
    if (presaved.failures.length > 0) {
      outcome.error = describePresaveFailures(presaved.failures);
      logFailure("すべて同期：記録の前の保存ができなかった", {
        置き場: name,
        詳細: outcome.error,
      });
      return outcome;
    }
    if (presaved.saved > 0) {
      logStep(`すべて同期：記録の前に保存した（${name}／${presaved.saved}件）`);
      // 記録の説明に書く件数は、保存したあとのディスクで数え直す
      trackable = await countTrackableFiles(cwd, run);
    }
  }

  // **記録より先に、早送りできるうちに取り込む**（設計書5.5.18）。
  // 遅れたまま記録すると、その1件で分岐が生まれる。単独の「同期」と
  // 同じ関数を呼ぶ（`gitSync.ts` の `pullBeforeRecording`。写しを作らない）
  const early = await pullBeforeRecording(cwd, plan.target.status, run);
  if (early.kind === "conflicted") {
    // 食い違ったままのファイルがある（別の git が割り込んだとき）。
    // **この置き場は、記録も取り込みも進めない**——`git add -A` が
    // 競合マーカーごと記録してしまう。他の置き場はそのまま続ける
    outcome.conflicted = true;
    // 直す画面へは報告のボタン（「残す文を選ぶ」）で進む（作者の判断 2026-11-01）
    outcome.error =
      "2台で同じ箇所を直したファイルがあり、どちらの文を残すか決まっていません。まだ記録していません。" +
      `「${CHOOSE_TEXT_TO_KEEP}」を押して、残す文を選んでください。`;
    logFailure("すべて同期：記録の前の早送りのあと、食い違ったままのファイルがある", {
      置き場: name,
    });
    return outcome;
  }
  if (early.kind === "interrupted") {
    // git がまだ書き換えているかもしれない。**記録も送信も合流もしない**（途中の中身が混ざる）
    outcome.error = PULL_INTERRUPTED;
    logFailure("すべて同期：記録の前の早送りが途中で切れた", { 置き場: name, 詳細: early.detail });
    return outcome;
  }
  if (early.kind === "ignored_files") {
    // 記録してから合わせても上書きされる。**何もしないうちに止める**
    outcome.error = describeIgnoredCollision(early.files);
    logFailure("すべて同期：同期から外してあるファイルが上書きされるので、取り込まなかった", {
      置き場: name,
      ファイル: early.files.join("、"),
    });
    return outcome;
  }
  if (early.kind === "pulled") {
    outcome.pulled = true;
    outcome.preRecordPulled = early.behind;
    logStep(`すべて同期：記録の前に早送りで取り込んだ（${name}／${early.behind}件）`);
  }
  if (early.kind === "fast_forward_failed") {
    // 早送りできなかっただけ。**従来の道（記録 → 取り込み）へ落とす**
    logFailure("すべて同期：記録の前の早送りに失敗", {
      置き場: name,
      詳細: early.detail,
    });
  }
  if (early.kind === "overlapped") {
    /*
      **GitHub で変わったファイルを、手元でも記録せずに直している**（2026-12-24）。まだ何も書き換えて
      いない。書きかけを退避して取り込むと、戻すときに食い違って原稿に印が入るので、先に手元を記録して
      から、分かれたときと同じ合流の道（`foldHere`）へ通す。残す文は、そこで訊く
    */
    if (plan.receiveOnly) {
      // 編集者モードは記録しない決まり。分かれたときと同じく「校閲終了・返却」へ案内する
      outcome.diverged = true;
      outcome.error =
        "作者が変えたファイルと、このパソコンにある未返却の提案の記録が重なっているため、受信を中止しました。" +
        `このパソコンの記録はそのまま残っています。「${finishReviewLabel()}」を押すと、同期して作者へ送信します。`;
      logFailure("すべて同期：受け取る分と手元の記録していない変更が重なった", {
        置き場: name,
        ファイル: early.files.join("、") || "（調べられませんでした）",
      });
      return outcome;
    }
    outcome.overlapped = { files: early.files, ...(plan.commit ? {} : { statsOnly: true }) };
    logStep(
      `すべて同期：GitHub で変わったファイルを手元でも直しているので、記録してから合わせる（${name}／` +
        `${early.files.join("、") || "調べられませんでした"}）`
    );
  }
  // `diverged`・`skipped` は、これまでどおり記録から始める

  // 字数の記録の基準だけの変更は、ふだんは記録しない（作者の決定 2026-12-05）。重なったときだけは、
  // 記録しないと取り込みが止まったままになるので記録する
  if (plan.commit || early.kind === "overlapped") {
    // **名前とメールアドレスが無いと、gitはコミットを作れない。**
    // ここで訊くと一括処理が止まるので、案内だけ出して飛ばす
    if (!(await hasCommitIdentity(cwd, run))) {
      outcome.error = IDENTITY_MISSING_HINT;
      return outcome;
    }
    /*
      **GitHub に送れない大きさのファイルがあれば、記録しない**（設計書5.5.21。2026-11-14 の
      作者の実機：722MB の zip が記録に入り、送信が断られ続けた）。記録してからでは作者の手で
      戻しにくい。止めるのはこの置き場だけで、ほかの置き場は続ける。報告に
      ［.gitignore に足す］を出す（押したときだけ足す。ファイルは動かさない・消さない）
    */
    const large = await findLargeFilesToRecord(cwd, run);
    if (large.files.length > 0) {
      outcome.error = describeTooLargeToRecord(large.files);
      // .gitignore で外れるのは、まだ git に入っていないファイルだけ。記録済みのファイルが
      // 大きくなったものは、足しても次の同期で同じく止まるのでボタンを出さない
      const untracked = large.files.filter((one) => one.untracked);
      if (untracked.length > 0) outcome.tooLarge = { root: large.root, files: untracked };
      logFailure("すべて同期：GitHub に送れない大きさのファイルがあるので記録しなかった", {
        置き場: name,
        ファイル: large.files.map((one) => `${one.path}（${one.size}バイト）`).join("、"),
      });
      return outcome;
    }
    const message = syncCommitMessage(trackable, new Date());
    // まとめて消えた形なら、ここで作者に訊く（設計書5.5.22）。断られたらこの置き場だけを止める
    const committed = await commitAllAsking(cwd, message, run, plan.push ? "send" : "record");
    const next = afterCommit(committed);
    if (next.stop) {
      outcome.error = next.error;
      // 画面の理由は絞ってある。**ログには git の文の全文を残す**（実装ルール5）
      logFailure("すべて同期：記録に失敗", {
        置き場: name,
        詳細: committed.detail ?? "（詳細なし）",
        終了コード: committed.code ?? "（不明）",
      });
      return outcome;
    }
    // **記録するものが無いのは失敗ではない。** 止めると、本当に必要な
    // 取り込みと送信まで飛ぶ（それがこの不具合で起きていたことである）
    outcome.committed = next.committed;
    logStep(
      next.committed
        ? `すべて同期：記録（${name}／${trackable}件）`
        : `すべて同期：記録するものは無かった（${name}）`
    );
  }

  // 先に早送りで取り込んだなら、遅れはもう無い。ここでもう一度 pull を
  // 走らせると、同じ置き場で二度回線を使うだけになる
  if (plan.pull && early.kind !== "pulled") {
    const result = await pullFastForward(cwd, deps.run);
    if (!result.ok) {
      // **分かれていても、ここで合わせにいく**（設計書5.5.18）。
      // 「『分かれた分を合わせる』（いまの「分岐合流」）でお試しください」と案内するだけでは、
      // 作者にとってそこが行き止まりだった
      if (result.failure.kind === "diverged") {
        const folded = await foldHere(deps, plan, progress, start);
        if (!folded.ok) {
          outcome.error = folded.reason;
          // 印は［どちらを残すか選ぶ］を出すため。名前を変えるまで進まない止まり方では、選ばせない
          outcome.diverged = !folded.nothingToChoose;
          logFailure("すべて同期：分かれた分を合わせられなかった", {
            置き場: name,
            詳細: outcome.error,
          });
          return outcome;
        }
        outcome.pulled = true;
        outcome.folded = folded.summary;
        logStep(
          `すべて同期：分かれた分を合わせた（${name}／取り込み ${folded.summary.incoming}件` +
            `／設定資料 ${folded.summary.settings}件` +
            `／一括で新しいほう ${folded.summary.settingsNewest ?? 0}件` +
            `／作者が選んだ ${folded.summary.manuscripts}件）`
        );
      } else {
        const detail = result.failure.kind === "failed" ? result.failure.detail : undefined;
        outcome.error =
          result.failure.kind === "ignored_files"
            ? describeIgnoredCollision(result.failure.files)
            : indexLockedText(detail) ??
              (await describeCaseClash(cwd, result.failure.kind, run)) ??
              describePullFailure(result.failure.kind);
        logFailure("すべて同期：取り込みに失敗", {
          置き場: name,
          詳細: detail ?? outcome.error,
        });
        return outcome;
      }
    } else {
      outcome.pulled = true;
      logStep(`すべて同期：取り込み（${name}）`);
    }
  }

  /*
    **送るものが無いなら送らない**（設計書5.5.19）。未保存しか無かった置き場は
    「記録するから送る」で送信が立つが、保存した中身がディスクと同じなら
    記録は空になり、送るものも無い。そこで送ると「送信 1か所」と報告して
    しまう。先へ進んでいた分（ahead）・合わせた分があれば今までどおり送る
  */
  const status = plan.target.status;
  const nothingToSend =
    status.kind === "tracked" &&
    status.ahead === 0 &&
    plan.commit &&
    !outcome.committed &&
    !outcome.folded;
  if (plan.push && !nothingToSend) {
    /*
      **送る記録に上限を超えるファイルが入っていれば、送らない**（設計書5.5.21）。記録の前の
      検査より前にできた記録（作者の書庫がいまこの形）は、ここで止める。送ると GitHub が
      断るうえ、1GB 近い送信は断りの返事より先に時間切れになりうる。記録を取り消すかは
      作者の判断なので、ここでは何も戻さない
    */
    const unsendable = await findLargeFilesToSend(cwd, "@{u}", run);
    if (unsendable.length > 0) {
      outcome.pushRejected = true;
      outcome.error = describeTooLargeToSend(unsendable);
      globalPushRejections.remember(cwd, await headCommit(cwd, run), outcome.error);
      logFailure("すべて同期：送る記録に GitHub に送れない大きさのファイルがあるので送らなかった", {
        置き場: name,
        ファイル: unsendable.map((one) => `${one.path}（${one.size}バイト）`).join("、"),
      });
      return outcome;
    }
    // 記録済みで送っていない分に、まとめて消えた形があれば訊く（設計書5.5.22）。いま記録で答えた分は訊かない
    const stopped = await checkDeletionBeforeSend(cwd, run, true);
    if (stopped) {
      outcome.error = stopped.reason;
      // 作者が送らないと決めた記録を、自動の送り直しが数分後にもう一度知らせない
      if (stopped.lasting) globalPushRejections.remember(cwd, await headCommit(cwd, run), stopped.reason);
      logFailure("すべて同期：消えた物が多いので送らなかった", { 置き場: name, 詳細: stopped.reason });
      return outcome;
    }
    // 前に自動の道で止めた覚えを外す。残すと、［消して送る］と答えたあと回線が無くて送れなかった分を、
    // 自動の送り直しが送らない（断られれば、下でまた覚える）
    globalPushRejections.forget(cwd);
    const result = await push(cwd, deps.run);
    if (!result.ok && result.rejected) {
      /*
        **断られたときは、断りの文をそのまま見せる**（設計書5.5.21）。言い換えない——原因は
        当てない（実装ルール5）。warning・hint の行は外してある（`PushResult.reason`）。
        自動の送り直しが同じ記録で試し直さないよう覚える（作者が押せばまた試す）
      */
      outcome.pushRejected = true;
      outcome.error = `GitHub への送信が拒否されました。\n${
        result.reason ?? noReasonText(undefined)
      }`;
      globalPushRejections.remember(cwd, await headCommit(cwd, run), outcome.error);
      logFailure("すべて同期：送信を断られた", {
        置き場: name,
        詳細: result.detail ?? "（詳細なし）",
      });
      return outcome;
    }
    if (!result.ok) {
      /*
        **届いていない事実だけを言う**（作者の裁定 2026-11-03 夜）。git の文は画面に
        出さずログへ残す——回線が無いのか、拒まれたのかを文から当てない（実装ルール5）。
        作品の数と次に起きることは報告のまとめの文が言う（`describeOutcomes`）
      */
      outcome.pushFailed = true;
      outcome.error = "GitHub へは未送信です（詳しくはログにあります）";
      logFailure("すべて同期：送信に失敗", {
        置き場: name,
        詳細: result.detail ?? "（詳細なし）",
      });
      return outcome;
    }
    outcome.pushed = true;
    globalPushRejections.forget(cwd);
    await forgetSentDeletions(cwd, run);
    logStep(`すべて同期：送信（${name}）`);
    // 学習した文字変換は、原稿が届いたあとに別の記録で足す（設計書5.5.23）。失敗しても原稿の結果は変わらない
    await workLearningAfterPush(cwd);
  }

  return outcome;
}

/**
 * 分かれた分を、この場で合わせる（設計書5.5.18）。
 *
 * **送信の手順はそのまま続く。** 合わせたぶんも `ahead` に載るので、
 * 続けて送信すれば1回の「すべて同期」で片が付く。
 */
async function foldHere(
  deps: SyncAllDeps,
  plan: SyncTargetPlan,
  progress?: { report(value: { message?: string }): void },
  start?: ConflictWalkStart
): Promise<
  { ok: true; summary: FoldSummary } | { ok: false; reason: string; nothingToChoose?: boolean }
> {
  const status = await readSyncStatus(plan.target.folderPath, deps.run);
  if (status.kind !== "tracked") {
    return { ok: false, reason: "同期の状態を読み込めませんでした。" };
  }

  const result = await foldDivergence(
    { registry: deps.registry, run: deps.run },
    {
      root: status.root,
      label: describeTargetWorks(plan.target),
      upstream: status.upstream,
    },
    // 確認の窓で選んだ始め方を渡す。**入口の窓をもう一度出さない**（案2）
    { progress, start }
  );
  if (!result.ok) return { ok: false, reason: result.reason, nothingToChoose: result.nothingToChoose };

  return {
    ok: true,
    summary: {
      incoming: result.incoming,
      // 規則で合わせた分と、作者が「全部、新しいほうを採る」で寄せた分。知らせる言葉が違うので分けて渡す
      settings: result.settingsAutoResolved.length,
      settingsNewest: result.settingsBulkResolved,
      records: result.machineRecords ?? 0,
      manuscripts: result.manuscriptConflicts.length,
      backup: result.backup,
      ...(result.unrecorded ? { unrecorded: result.unrecorded } : {}),
    },
  };
}

function describePullFailure(kind: "dirty" | "failed"): string {
  if (kind === "dirty") {
    return "未記録の変更が残っているため取り込みませんでした。";
  }
  return "取り込めませんでした。";
}

/** 済んだあとの報告 */
async function report(
  outcomes: readonly SyncTargetOutcome[],
  plans: readonly SyncTargetPlan[],
  autoResend: boolean,
  /** 外した作品の一言（Google ドライブの作品。設計書5.10.9） */
  skippedNote = "",
  /** 2台の文が両方入ったままの話 */
  marked: readonly LeftMarkers[] = []
): Promise<void> {
  const failed = outcomes.filter((one) => one.error);
  // 作品のフォルダーが無くて止めた置き場は、済んだことより先に書く（届いていないことを先に。
  // 2026-11-03 の決まり）。ほかの飛ばした理由は今までどおり末尾に添える
  const done = describeOutcomes(outcomes, { autoResend });
  const skips = describeSyncSkips(plans, "after");
  const summary =
    (hasMissingWorks(plans)
      ? `${skips.replace(/^\n+/, "")}\n\n${done}`
      : done + skips + skippedNote) + describeLeftMarkers(marked);
  const next = nextSteps(plans, outcomes, marked);

  if (failed.length === 0) {
    // 通ったうえで、飛ばした所（送り先が無い・競合が残る）があれば次の手を添える。
    // **ボタンの答えは待たない**（`whenNoticePicked`。押さずに置かれても止まらない）
    whenNoticePicked(
      vscode.window.showInformationMessage(
        summary,
        ...next.map((step) => step.label)
      ),
      (picked) => runNextStep(next, picked),
      { label: "保存・同期の次の手" }
    );
    return;
  }

  // **通らなかったものは、置き場ごとに理由を出す。**
  // まとめて「失敗しました」だと、どれをどう直すか分からない
  const detail = failed
    .map((one) => `・${describeTargetWorks(one.plan.target)}：${one.error}`)
    .join("\n");
  // 分岐・食い違いで止まったものがあるなら、**その場から次の手へ行けるようにする**
  const action = await vscode.window.showWarningMessage(
    summary,
    { modal: true, detail },
    ...next.map((step) => step.label),
    "ログを表示"
  );
  if (action === "ログを表示") {
    showLog();
    return;
  }
  await runNextStep(next, action);
}

/** 報告に添える「次の一手」のボタン1つ。命令を開くか、その場で動かす（`run`） */
interface NextStep {
  label: string;
  command?: string;
  work?: WorkEntry;
  run?: () => Promise<void>;
}


/** 分かれたときのボタン。文の言葉と同じにする（`handoffSync.ts` の同じ名前のボタン） */
const CHOOSE_SIDE_TO_KEEP = "どちらを残すか選ぶ";

/**
 * 止まった所ごとに、次に押す所を1つずつ決める（作者の判断 2026-11-01）。
 *
 * 「分岐合流」「競合解決」は詳細メニューから外したので、**その場のボタンで直に開く。**
 * ボタンの字は消えたメニューの名前を使わず、文と同じ言葉にする。
 * 送り先が無い・まだ送っていない置き場は「GitHub初期設定」へ（メニューに残る項目なので
 * 名前は木から引く）。関わる作品が分かっていれば、それを入口にする（書庫の先頭の作品より近い）。
 */
function nextSteps(
  plans: readonly SyncTargetPlan[],
  outcomes: readonly SyncTargetOutcome[],
  marked: readonly LeftMarkers[]
): NextStep[] {
  const workOf = (target: SyncTargetPlan["target"]) =>
    target.involved?.[0] ?? target.works[0];
  const steps: NextStep[] = [];

  // 大きすぎて記録しなかった置き場（最初の1か所ぶん。ほかの置き場は直したあとの同期でまた出る）
  const tooLargeOutcome = outcomes.find((one) => one.tooLarge);
  const tooLarge = tooLargeOutcome?.tooLarge;
  if (tooLargeOutcome && tooLarge) {
    steps.push({
      label: IGNORE_LARGE_FILES_LABEL,
      run: () =>
        ignoreLargeFiles(tooLarge.root, tooLarge.files, tooLargeOutcome.plan.target.works),
    });
  }

  const conflicted =
    outcomes.find((one) => one.conflicted)?.plan.target ??
    plans.find((plan) => plan.skip === "unmerged")?.target;
  if (conflicted) {
    steps.push({
      label: CHOOSE_TEXT_TO_KEEP,
      command: "novelai.resolveConflicts",
      work: workOf(conflicted),
    });
  } else if (marked.length > 0) {
    // 先頭の1作品ぶん。ほかの作品は、次に押したときにまた出る
    steps.push({
      label: CHOOSE_TEXT_TO_KEEP,
      command: "novelai.resolveConflicts",
      work: marked[0].work,
    });
  }

  // 編集者モードで分かれた置き場は、計画の段で外す（`planReceiveOnly` の
  // `editor_diverged`）ので結果を持たない。結果だけを見ていると、知らせにボタンが
  // 1つも付かなかった（0.122.0 の実機確認の項目）。結果を先に見て、無ければ計画から拾う
  // ——両方から足すと、同じ［校閲終了・返却］が2つ並ぶ
  const divergedPlan =
    outcomes.find((one) => one.diverged)?.plan ??
    plans.find((plan) => plan.skip === "editor_diverged");
  const diverged = divergedPlan?.target;
  if (divergedPlan && diverged) {
    // **編集者モード（受け取るだけ）では合わせる画面へ渡さない**（作者の判断
    // 2026-11-02）。合わせるのは作者で、編集者は「校閲終了・返却」で返す
    steps.push(
      divergedPlan.receiveOnly
        ? {
            label: finishReviewLabel(),
            command: FINISH_REVIEW_COMMAND,
            work: workOf(diverged),
          }
        : {
            label: CHOOSE_SIDE_TO_KEEP,
            command: "novelai.resolveDivergence",
            work: workOf(diverged),
          }
    );
  }

  // 編集者モードでは出さない（送り先を作るのは作者の仕事。`planReceiveOnly`）
  const unsent = plans.find(
    (plan) =>
      !plan.receiveOnly && (plan.skip === "no_remote" || plan.skip === "no_upstream")
  )?.target;
  if (unsent) {
    steps.push({
      label: setupGithubLabel(),
      command: SETUP_GITHUB_COMMAND,
      work: workOf(unsent),
    });
  }

  // 作品のフォルダーが無くて止めた置き場は、既存の「作品の登録を解除」へ（確認の窓が出る。
  // フォルダーとファイルは消さない）。ボタンは先頭の1作品ぶん。2作品目からは文のとおり
  // 作品一覧の右クリックで外す（知らせのボタンを作品の数だけ並べると読めなくなる）
  const gone = plans.find((plan) => plan.skip === "work_missing")?.target.missingWorks?.[0];
  if (gone) {
    steps.push({
      label: unregisterMissingWorkLabel(gone),
      command: "novelai.removeWork",
      work: gone,
    });
  }
  return steps;
}

/** 作品のフォルダーが無くて止めた置き場があるか */
function hasMissingWorks(plans: readonly SyncTargetPlan[]): boolean {
  return plans.some((plan) => plan.skip === "work_missing");
}

async function runNextStep(
  steps: readonly NextStep[],
  picked: string | undefined
): Promise<void> {
  const step = steps.find((one) => one.label === picked);
  if (!step) return;
  if (step.run) {
    await step.run();
    return;
  }
  if (!step.command) return;
  await vscode.commands.executeCommand(
    step.command,
    step.work ? { type: "work", work: step.work } : undefined
  );
}

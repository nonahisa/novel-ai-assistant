import { hasUnsavedEdits } from "../core/documentDirty";
import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { WorkRegistry } from "../core/workRegistry";
import {
  changedFilesEachSide,
  fetchRemote,
  headCommit,
  pullFastForward,
  push,
  readRepoRoot,
  readSyncStatus,
  refreshAfterFetch,
  runGit,
  type GitCommandRunner,
  type GitSyncStatus,
} from "../core/git";
import {
  orderStartupTargets,
  overlapForAuthor,
  overlappingChangedFiles,
  planHandoff,
  type HandoffAction,
} from "../core/handoffPlan";
import {
  clearUnsentMark,
  describeUnsentMark,
  readUnsentMark,
  summarizeUnsent,
  writeUnsentMark,
  type UnsentMarkStorage,
} from "../core/unsentMark";
import { buildSyncTarget } from "../core/syncTarget";
import { rescueEditorGitignore } from "./editorGitignoreRescue";
import { logFailure, logStep, showLog } from "../core/logger";
import { useSyncLog } from "./syncLog";
import { workLearningAfterPush } from "./workLearningHooks";
import { noticeMissingWorksOnce } from "./missingWorksNotice";
import { findMissingWorks } from "../core/workFolderPresence";
import { readMachineName } from "./windowCard";
import { whenNoticePicked } from "../views/notify";
import { isEditorMode } from "../core/actorContext";
import { describeTooLargeToSend, findLargeFilesToSend } from "../core/gitLargeFiles";
import { globalPushRejections } from "./pushRejectionMemory";
import { checkDeletionBeforeSend, forgetSentDeletions } from "./massDeletionAsk";
import { noticeLeftDrafts, parkStrandedDraft } from "./strandedDraftNotice";
import {
  describeIgnoredCollisionBriefly,
  FINISH_REVIEW_COMMAND,
  finishReviewLabel,
  saveAndSyncLabel,
} from "../core/syncEntryNames";
import type { GitSyncMonitorLike } from "./gitSyncStub";
import type { SyncPresave } from "./presaveBeforeSync";
import { describePresaveFailures } from "../core/syncPresave";

/**
 * 機械を行き来しても原稿が食い違わないようにする（設計書6.15.1）。
 *
 * 作者の指示（2026-09-21）——
 *
 * > 開くときと閉じたときで、動きがあれば同期、あとは保存ボタン
 * > （ファイル保存と同期）を作りましょう。
 * > あとは通信や電池が切れて版がズレた時等の対応もあると嬉しいです
 *
 * ここが持つのは3つ。
 *
 * 1. **開いたときの点検**（`runStartupHandoff`）
 * 2. **保存ボタン**（`saveAndSyncAll`。保存 → 記録 → 送信）
 * 3. **「送らずに閉じた」印**の付け外し（`refreshUnsentMark` / `noticeBeforeClose`）
 *
 * **ブラウザ版では動かない**（gitの子プロセスが要る）。呼び出し側
 * （`extension.ts`）が `canRunProcesses()` を見てから動的importする。
 */

export interface HandoffDeps {
  registry: WorkRegistry;
  /** 済んだあとに状態表示を作り直す／取り込み・送信の本体を借りる */
  monitor: GitSyncMonitorLike;
  /** 「送らずに閉じた」印の置き場（`globalState`） */
  storage: UnsentMarkStorage;
  run?: GitCommandRunner;
  /**
   * 取り込みのあいだ、設定資料の見張りを止める（設計書5.5.18）。
   * gitが書いたファイルも外部変更として拾うため
   */
  pauseSettingsWatch?: () => () => void;
  /** 「すべて同期」の記録の前の保存（設計書5.5.19）。保存ボタンから同期へ渡す */
  presave?: SyncPresave;
  /**
   * git の同期から外す作品（送り先が Google ドライブの作品。設計書5.10.9）。開いたときの点検・
   * 「送らずに閉じた」印・保存ボタンの git の分のどれにも入れない
   */
  skipWork?: (work: WorkEntry) => boolean;
}

/** 置き場1つぶんの、点検の材料 */
interface HandoffTarget {
  root: string;
  label: string;
  works: WorkEntry[];
  status: GitSyncStatus;
  pending: boolean;
}

/** 点検した結果、その置き場で起きたこと */
interface HandoffOutcome {
  label: string;
  action: HandoffAction;
  /** 実際に通ったか。止めた／できなかったものは false */
  done: boolean;
  /** 通らなかった理由（ログと知らせに出す） */
  detail?: string;
  /** 点検した置き場（点検のあとに作り直す対象を絞るのに使う） */
  target: HandoffTarget;
  /**
   * 「何もしなかった」ときだけ、点検の最後に読んだ状態。見張りの持つ状態と同じなら、
   * その置き場は作り直さない（`refreshAfterInspection`）
   */
  settled?: GitSyncStatus;
}

/**
 * VS Code を開いた時点で点検する（設計書6.15.1の①）。
 *
 * ## なぜ「本文を開いたとき」では足りないのか
 *
 * これまでの点検は `onDidChangeActiveTextEditor`（本文を開いた時点）だった。
 * **作品を開く前に取りこぼしへ気づけない**——前回、送らずに閉じていたことに
 * 気づくのは、書き始めたあとになる。
 *
 * ## 開いた瞬間に全部取りに行かない
 *
 * 作品が何十もあると、開いた瞬間に全部 fetch すると遅い。
 *
 * - **置き場（リポジトリ）ごとに1回**にする。書庫では11作品が同じ置き場に
 *   入っており、作品ごとに取りに行くと11回とも同じ結果になる
 * - **手元に送り残しのある置き場を先に見る**（`orderStartupTargets`）。
 *   取りこぼしが起きるのは、書いたのに送っていない置き場である
 * - **上限を超えたぶんは、あとに回す。** 漏れたものは本文を開いたときの
 *   点検が今までどおり拾う
 *
 * **await しない前提で呼ばれる**（起動を待たせない）。中で落ちても
 * 拡張機能の起動は止めない。
 */
export async function runStartupHandoff(deps: HandoffDeps): Promise<void> {
  // **印は、何かする前に読む。** この先の点検で付け直されるので、
  // あとから読むと「前回」かどうかが分からなくなる
  const previous = readUnsentMark(deps.storage);

  const targets = await collectTargets(deps);
  const { checked, deferred } = orderStartupTargets(targets);

  const outcomes: HandoffOutcome[] = [];
  /*
    **fetch だけを、置き場ごとに同時に走らせる**（設計書6.15.1。2026-11-28）。
    1つずつ取りに行くと、中央13秒・最大20秒かかっていた。待ち時間のほとんどは
    GitHub との往復で、置き場（リポジトリ）が違えば互いにぶつからない。

    **取りに行ったあとの動き（取り込み・送信・記録）は、置き場の順に1つずつ。**
    記録の書き先（`useSyncLog`）は全体で1つなので、同時に動かすと行が別の置き場の
    ログへ紛れる。記録の行の並びも、1つずつのころと同じ置き場の順になる。
    置き場は `collectTargets` が根で1つにまとめてあるので、同じリポジトリへ
    2本の fetch が同時に走ることは無い
  */
  const live: HandoffTarget[] = [];
  for (const target of checked) {
    try {
      if (await skipIfWorksMissing(deps, target)) continue;
      live.push(target);
    } catch (error) {
      await useSyncLog(target.root, target.works);
      logFailure("開いたときの点検で例外", {
        置き場: target.label,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const fetches = new Map(
    live.map((target) => [target, prefetch(target, deps.run)] as const)
  );
  for (const target of live) {
    try {
      outcomes.push(await handleTarget(deps, target, await fetches.get(target)));
      // 前のバージョンの取り込みが退避に残した文があれば、1度だけ知らせる（設計書5.5.18 ①）
      await noticeLeftDrafts(target.root, deps.run ?? runGit);
    } catch (error) {
      // **1つ落ちても、残りは点検する**（この作品の一括処理と同じ考え方）
      await useSyncLog(target.root, target.works);
      logFailure("開いたときの点検で例外", {
        置き場: target.label,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 点検で状態が変わっているので、一覧とステータスバーを作り直す。
  // **ここでは取りに行かない**（たった今取ってきたばかりである）
  await refreshAfterInspection(deps, targets, outcomes);
  await refreshUnsentMark(deps);
  // 点検で取り込んだときだけ、承認待ちや設定資料が届いたかもしれないと知らせる
  // （メニューの印の数え直し。起動直後の数えは点検より先に走っている）。
  // 送っただけ・何もしなかった回は、印に効くものが変わっていない（2026-10-30、母艦の再レビュー）
  if (
    outcomes.some(
      (outcome) =>
        outcome.done && (outcome.action.kind === "take" || outcome.action.kind === "fold")
    )
  ) {
    deps.monitor.notifyRepositoryChanged?.();
  }

  await reportStartup(deps, previous, outcomes, deferred.length);
}

/**
 * 点検のあとに、見張りの持つ状態を作り直す対象を絞る（2026-11-05）。
 *
 * それまでは全作品を丸ごと作り直していた（書庫で作品7つなら、置き場ぜんぶの読み5本＋
 * 作品ごと3本で20本超）。点検は置き場ごとに最後の状態を読んでいるので、
 *
 * - 「何もしなかった」置き場で、**見張りがすでに同じ状態を持っている**なら、
 *   作り直しても同じ答えになるので省く
 * - 動かした置き場（取り込み・送信・合わせた）、止めた置き場、点検しなかった置き場
 *   （上限を超えたぶん・途中で落ちたもの）、見張りがまだ状態を持っていない置き場は、
 *   これまでどおり読み直す（作業木が変わっている）。置き場の中の兄弟の作品は
 *   `refreshRoot` がまとめて読む
 *
 * **迷ったら読み直す側へ倒す**。見張りに `refreshRoot` が無い（代役）、または
 * 省ける置き場が1つも無いときは、これまでと同じ `refreshAll` を呼ぶ。
 * 見張りの状態は点検とは別に、ファイルの見張りが書くたびに追いつく。
 */
async function refreshAfterInspection(
  deps: HandoffDeps,
  targets: readonly HandoffTarget[],
  outcomes: readonly HandoffOutcome[]
): Promise<void> {
  const monitor = deps.monitor;
  const settledIds = new Set<string>();
  for (const outcome of outcomes) {
    const settled = outcome.settled;
    if (!settled) continue;
    const same = outcome.target.works.every((work) => {
      const held = monitor.statusFor(work.id);
      return held !== undefined && sameRootState(held, settled);
    });
    if (same) for (const work of outcome.target.works) settledIds.add(work.id);
  }
  if (!monitor.refreshRoot || settledIds.size === 0) {
    await monitor.refreshAll({ fetch: false });
    return;
  }

  const options = { fetch: false, notify: false };
  const done = new Set<string>(settledIds);
  // 置き場ごとに1回（先頭の作品で。兄弟は `refreshRoot` が同じ一巡で読む）
  for (const target of targets) {
    if (target.works.every((work) => done.has(work.id))) continue;
    await monitor.refreshRoot(target.works[0], options);
    for (const work of target.works) done.add(work.id);
  }
  // どの置き場にも入らなかった作品（リポジトリでない・git が無いなど）
  for (const work of deps.registry.list()) {
    if (done.has(work.id)) continue;
    await monitor.refresh(work, options);
  }
}

/**
 * 置き場ぜんぶの値（作品ごとの `…Here` は除く）が同じか。
 * **知らない形・失敗は「違う」とする**（読み直す側へ倒す）
 */
function sameRootState(held: GitSyncStatus, fresh: GitSyncStatus): boolean {
  if (held.kind !== fresh.kind) return false;
  switch (fresh.kind) {
    case "tracked": {
      const other = held as typeof fresh;
      return (
        other.root === fresh.root &&
        other.branch === fresh.branch &&
        other.upstream === fresh.upstream &&
        other.ahead === fresh.ahead &&
        other.behind === fresh.behind &&
        other.dirty === fresh.dirty &&
        other.unmerged === fresh.unmerged
      );
    }
    case "no_upstream": {
      const other = held as typeof fresh;
      return (
        other.root === fresh.root && other.branch === fresh.branch && other.dirty === fresh.dirty
      );
    }
    case "no_remote": {
      const other = held as typeof fresh;
      return other.root === fresh.root && other.dirty === fresh.dirty;
    }
    default:
      return false;
  }
}

/** 置き場ごとにまとめる。**ここではまだネットワークに出ない** */
async function collectTargets(deps: HandoffDeps): Promise<HandoffTarget[]> {
  const works = gitWorks(deps);
  const byRoot = new Map<string, HandoffTarget>();
  /** 根を先に調べた作品の、根 → 状態を読んだ置き場（同じ置き場を二度読まない） */
  const targetOfRoot = new Map<string, HandoffTarget>();

  // **まず全作品の根だけを（同時に）調べる**（2026-10-29 の測定）。
  // 以前は作品ごとに状態を全部読んでから置き場でまとめていたので、
  // 書庫では作品の数だけ git が並んだ。状態は置き場ごとに最初の作品で1回だけ読む
  const roots = await Promise.all(
    works.map((work) => readRepoRoot(work.folderPath, deps.run))
  );

  for (const [index, work] of works.entries()) {
    const known = roots[index];
    const already = known !== undefined ? targetOfRoot.get(known) : undefined;
    if (already) {
      already.works.push(work);
      continue;
    }
    // 根は上で調べてあるので、状態読みの最初の「根の確かめ」は省く（2026-11-05）
    const status = await readSyncStatus(work.folderPath, deps.run, undefined, known);
    if (!("root" in status)) continue;
    const found = byRoot.get(status.root);
    if (found) {
      found.works.push(work);
      if (known !== undefined) targetOfRoot.set(known, found);
      continue;
    }
    const ahead = status.kind === "tracked" ? status.ahead : 0;
    const dirty = "dirty" in status ? status.dirty : 0;
    const target: HandoffTarget = {
      root: status.root,
      label: buildSyncTarget(status.root, works).label,
      works: [work],
      status,
      pending: ahead > 0 || dirty > 0,
    };
    byRoot.set(status.root, target);
    if (known !== undefined) targetOfRoot.set(known, target);
  }

  // 置き場の点検（`handleTarget`）は**順に**回す（呼び出し側）。同時にすると、
  // ログの書き先を大域で切り替える `useSyncLog` が置き場どうしで混ざる
  return [...byRoot.values()];
}

/**
 * **同じ置き場に、フォルダーが無い作品があれば、その置き場は取りに行かず・取り込まず・
 * 送らない**（2026-11-14。「すべて同期」と同じ決まり。設計書5.5.14）。飛ばしたら true。
 *
 * 点検は記録しないが、黙って取り込む・送る。取り込むと、見えない作品のフォルダーへ git が
 * 書き戻して作り直すことがあり（作者が移した先と元の場所に作品が2つできる）、送ると
 * 移した作品の削除を記録した分が GitHub に載りうる。
 *
 * 無い作品は根を読めないので、集めた置き場（`target.works`）には入っていない。登録の
 * 全部から、その置き場の中にある作品を拾い直して確かめる。
 *
 * **黙って飛ばさない**：ログには点検のたびに1行、知らせは同じ組につき1回の起動で1回まで
 * （`noticeMissingWorksOnce`。自動の送り直しと共有する）。点検の結果の知らせには載せない
 * （載せると同じことが2つの窓に出る。こちらの窓は［登録を解除］のボタンを持つ）
 */
async function skipIfWorksMissing(
  deps: HandoffDeps,
  target: HandoffTarget
): Promise<boolean> {
  const gone = await findMissingWorks(buildSyncTarget(target.root, deps.registry.list()).works);
  if (gone.length === 0) return false;
  await useSyncLog(target.root, target.works);
  logStep(
    `開いたときの点検：作品のフォルダーが見つからないので、この置き場は取り込み・送信をしなかった` +
      `（${target.label}／見つからない作品：${gone.map((one) => one.title).join("、")}）`
  );
  // 知らせの失敗の書き先は在る作品のフォルダー（無い作品へ書くと親フォルダーごと作り直す）
  const goneIds = new Set(gone.map((one) => one.id));
  noticeMissingWorksOnce(
    target.works.find((one) => !goneIds.has(one.id))?.folderPath,
    gone
  );
  return true;
}

/** fetch の結果。取りに行かない置き場（上流が無いなど）は undefined */
type PrefetchResult = { ok: boolean; detail?: string } | undefined;

/**
 * 置き場1つぶんの fetch を始める（同時に走らせるため、待たずに約束を返す）。
 * **投げない**——落ちても失敗の結果として返し、ほかの置き場の点検を止めない
 */
async function prefetch(
  target: HandoffTarget,
  run: GitCommandRunner | undefined
): Promise<PrefetchResult> {
  if (!canFetchStatus(target.status)) return undefined;
  try {
    return await fetchRemote(target.root, run);
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** 置き場1つを点検して、決まったとおりに動かす（fetch は `prefetch` が済ませてある） */
async function handleTarget(
  deps: HandoffDeps,
  target: HandoffTarget,
  fetched: PrefetchResult
): Promise<HandoffOutcome> {
  const run = deps.run ?? runGit;
  /*
    **記録の書き先は、書く必要が出たときに初めて決める**（2026-11-05。点検が遅くなった件）。
    これまでは置き場に入った時点で、書庫の全作品のログへ向けていた。何もしなかった回は
    1行も書かないのに、共有の書き先だけが全作品（書庫7つなら7ファイル）のまま残り、
    点検と同じ時間帯に走るほかの処理の行が、1行ごとに7ファイルの読み書きになっていた。
    書庫なら書庫の作品のログへ（設計書5.7.9。先頭の作品のログへ紛れさせない）
  */
  let logAimed = false;
  const aimLog = async (): Promise<void> => {
    if (logAimed) return;
    logAimed = true;
    await useSyncLog(target.root, target.works);
  };

  // 取りに行った結果。**失敗しても止めない**——オフラインでの執筆は普通にある
  if (fetched && !fetched.ok) {
    await aimLog();
    logFailure("開いたときの点検でfetchに失敗", {
      置き場: target.label,
      詳細: fetched.detail ?? "（詳細なし）",
    });
  }

  /*
    **編集者へ渡した写しで、拡張機能が足した `.gitignore` の行を先に戻す**（編集者役の実機
    2026-11-01。0.120.0 までの版が足した行が、記録されない未記録の変更として取り込みを
    止め続けていた）。足しただけと言い切れないときは触らず、下の「記録していない変更」で止まる
  */
  const rescued = await rescueEditorGitignore(
    target.root,
    target.works.map((work) => work.folderPath),
    run
  );

  /*
    **fetch のあとは、変わりうるものだけを読み直す**（2026-11-05。全作品同期の確認の窓と同じ）。
    fetch が動かすのは上流の参照と遅れの数だけなので、作業木の数・remote・枝は集めたときの
    値を使う。**例外は `.gitignore` を戻したとき**：作業木が変わったので丸ごと読み直す。
    集めてからここまでに作者が書いた分は、取り込みの手前の守り（`pullFastForward` の
    未記録の確認）と、点検のあとの見張りの作り直しが拾う
  */
  const status =
    rescued === "restored"
      ? await readSyncStatus(target.root, deps.run)
      : await refreshAfterFetch(target.status, target.root, deps.run);
  // 重なりの調べは、分かれているとき（両側に動きがあるとき）だけ失敗を書く
  if (status.kind === "tracked" && status.ahead > 0 && status.behind > 0) await aimLog();
  const overlap = await readOverlap(target.root, status, run);
  const action = planHandoff({
    status,
    overlap,
    unsaved: hasUnsavedInside(target.root),
  });
  // 何もしない回は書かない。動かす・止める回は、以後の行を置き場の作品のログへ
  if (action.kind !== "nothing") await aimLog();

  switch (action.kind) {
    case "nothing":
      return { label: target.label, action, done: true, target, settled: status };
    case "blocked":
      return { label: target.label, action, done: false, target };
    case "take":
      return await takeRemote(deps, target, action);
    case "send":
      return await sendLocal(deps, target, action);
    case "fold":
      return await foldBoth(deps, target, action, status);
    case "ask":
      // **止めて訊く。** ここでは動かさず、報告から競合解決へ渡す
      logStep(
        `分かれていて、同じファイルが両方で変わっている（${target.label}／` +
          `${action.overlap.length}件）`
      );
      return { label: target.label, action, done: false, target };
  }
}

/**
 * 両側で変わったファイルの重なりを調べる。
 *
 * **調べられなかったら「重なっている」側へ倒す**（安全な側）。見落として
 * 自動で混ぜるより、余分に訊くほうがましである。
 */
async function readOverlap(
  root: string,
  status: GitSyncStatus,
  run: GitCommandRunner
): Promise<string[] | undefined> {
  if (status.kind !== "tracked") return undefined;
  if (status.ahead === 0 || status.behind === 0) return undefined;

  const sides = await changedFilesEachSide(root, status.upstream, run);
  if (!sides.ok) {
    logFailure("分かれた両側の変更を調べられなかった", { 置き場: root });
    // 中身は使わないが、**空でない**ことが「訊く」へ倒す合図になる
    return ["（確認できませんでした）"];
  }
  // **自動で片づくものは「重なり」に数えない**（案1、2026-10-01）。
  // 設定資料も外す——合わせる側が規則で決め、作者が選ぶものが出たら
  // 戻して「訊く」に回す（`foldBoth` の `authorChoice: "stop"`）
  return overlapForAuthor(overlappingChangedFiles(sides.local, sides.remote));
}

/** リモートだけ進んでいる。**黙って取る**（作者の裁定） */
async function takeRemote(
  deps: HandoffDeps,
  target: HandoffTarget,
  action: Extract<HandoffAction, { kind: "take" }>
): Promise<HandoffOutcome> {
  const resume = deps.pauseSettingsWatch?.();
  let result: Awaited<ReturnType<typeof pullFastForward>>;
  try {
    await parkStrandedDraft(target.root, deps.run ?? runGit);
    result = await pullFastForward(target.root, deps.run);
  } finally {
    resume?.();
  }

  if (result.ok) {
    logStep(`開いたときに取り込んだ（${target.label}／${action.behind}件）`);
    return { label: target.label, action, done: true, target };
  }
  logFailure("開いたときの取り込みに失敗", {
    置き場: target.label,
    詳細: "detail" in result.failure ? result.failure.detail : result.failure.kind,
  });
  const detail =
    result.failure.kind === "ignored_files"
      ? describeIgnoredCollisionBriefly(result.failure.files)
      : "取り込めませんでした";
  return { label: target.label, action, done: false, detail, target };
}

/** ローカルに溜まっている。**送る**（作者の裁定） */
async function sendLocal(
  deps: HandoffDeps,
  target: HandoffTarget,
  action: Extract<HandoffAction, { kind: "send" }>
): Promise<HandoffOutcome> {
  // **確認は挟まない**（作者の裁定「開いたときに気づき、送る」）。
  // 出ていくのは**既にコミット済みのもの**だけで、作者が「記録」を押した
  // 時点で手は離れている。書きかけ（未記録）は1文字も外へ出ない
  const blocked = await blockedBeforePush(deps, target);
  if (blocked) return { label: target.label, action, done: false, detail: blocked, target };
  const result = await push(target.root, deps.run);
  if (result.ok) {
    await forgetSentDeletions(target.root, deps.run ?? runGit);
    await workLearningAfterPush(target.root);
    logStep(`開いたときに送信した（${target.label}／${action.ahead}件）`);
    return { label: target.label, action, done: true, target };
  }
  logFailure("開いたときの送信に失敗", {
    置き場: target.label,
    詳細: result.detail ?? "（詳細なし）",
  });
  return { label: target.label, action, done: false, detail: "送信できませんでした", target };
}

/**
 * 開いたときの送信の前に、送っても通らないと分かっている置き場を止める（設計書5.5.21）。
 *
 * - 送る記録に GitHub に送れない大きさ（100MB超）のファイルがある。開くたびに1GB 近くを
 *   送ろうとして時間切れになるのを防ぐ
 * - 同じ記録（HEAD）が前に GitHub に断られた（自動の送り直しと同じ覚え）
 * - 記録済みの分に、まとめて消えた形がある（設計書5.5.22）
 *
 * 止めたときは報告に出す文を返す。止めないなら undefined
 */
async function blockedBeforePush(
  deps: HandoffDeps,
  target: HandoffTarget
): Promise<string | undefined> {
  const run = deps.run ?? runGit;
  const head = await headCommit(target.root, run);
  const remembered = globalPushRejections.rejectedReason(target.root, head);
  if (remembered) return remembered;
  const unsendable = await findLargeFilesToSend(target.root, "@{u}", run);
  if (unsendable.length === 0) {
    // 開いたときの点検では訊かない。まとめて消えた形なら送らずに知らせる（設計書5.5.22）
    const stopped = await checkDeletionBeforeSend(target.root, run, false);
    if (!stopped) return undefined;
    if (stopped.lasting) globalPushRejections.remember(target.root, head, stopped.reason);
    logFailure("開いたとき：消えた物が多いか確かめられないので、送らなかった", {
      置き場: target.label,
      詳細: stopped.reason,
    });
    return stopped.reason;
  }
  const text = describeTooLargeToSend(unsendable);
  globalPushRejections.remember(target.root, head, text);
  logFailure("開いたとき：送る記録に GitHub に送れない大きさのファイルがあるので送らなかった", {
    置き場: target.label,
    ファイル: unsendable.map((one) => `${one.path}（${one.size}バイト）`).join("、"),
  });
  return text;
}

/** 両方に動きがあり、ファイルが重ならない。**黙って揃える**（作者の裁定） */
async function foldBoth(
  deps: HandoffDeps,
  target: HandoffTarget,
  action: Extract<HandoffAction, { kind: "fold" }>,
  /**
   * 点検の流れで、ついさっき読んだ状態（2026-11-05）。以前はここで丸ごと読み直していたが、
   * 間にあるのは重なりの調べ（変更ファイル名の取得）だけで、上流の名前は変わらない。
   * 合わせる本体（`foldDivergence`）は、動かす前に未記録の変更を自分で数え直す
   */
  status: GitSyncStatus
): Promise<HandoffOutcome> {
  if (status.kind !== "tracked") {
    return { label: target.label, action, done: false, detail: "状態が変わりました", target };
  }

  const { foldDivergence } = await import("./resolveDivergence.js");
  const resume = deps.pauseSettingsWatch?.();
  let folded: Awaited<ReturnType<typeof foldDivergence>>;
  try {
    folded = await foldDivergence(
      { registry: deps.registry, run: deps.run },
      { root: target.root, label: target.label, upstream: status.upstream },
      // **選ぶ画面は開かない。** 作者は何も押していない（設計書6.15.1）。
      // **記録もしない**——統計だけが変わった置き場で「合わせる前の自動保存」
      // を記録して送っていた（残課題 F6）
      { authorChoice: "stop", automatic: true }
    );
  } finally {
    resume?.();
  }

  if (!folded.ok && folded.authored && folded.authored.length > 0) {
    // 名前の上では重ならなかったが、実際に合わせたらぶつかった
    // （名前を変えたファイルで起きる）。合わせるのはやめて元へ戻してある。
    // **「重なる」と判断したときと同じ扱いにする**——知らせも口も同じにしないと、
    // 作者から見て同じ状況に2通りの答えが出る
    logStep(
      `合わせてみたら、同じ箇所が両方で変わっていた（${target.label}／` +
        `${folded.authored.length}件）。元に戻して止めた`
    );
    const asked: HandoffAction = {
      kind: "ask",
      behind: action.behind,
      ahead: action.ahead,
      dirty: action.dirty,
      overlap: folded.authored,
    };
    return { label: target.label, action: asked, done: false, target };
  }

  if (!folded.ok) {
    logFailure("開いたときに合わせられなかった", {
      置き場: target.label,
      詳細: folded.reason,
    });
    const detail = folded.ignoredFiles ? describeIgnoredCollisionBriefly(folded.ignoredFiles) : "合わせられませんでした";
    return { label: target.label, action, done: false, detail, target };
  }

  // 合わせただけでは手元に溜まったまま。**揃えるとは、送るところまでである**
  const blocked = await blockedBeforePush(deps, target);
  if (blocked) {
    return {
      label: target.label,
      action,
      done: false,
      detail: `合わせましたが、送信しませんでした。${blocked}`,
      target,
    };
  }
  const sent = await push(target.root, deps.run);
  if (!sent.ok) {
    logFailure("合わせたあとの送信に失敗", {
      置き場: target.label,
      詳細: sent.detail ?? "（詳細なし）",
    });
    return { label: target.label, action, done: false, detail: "合わせましたが、送信できませんでした", target };
  }

  await forgetSentDeletions(target.root, deps.run ?? runGit);
  await workLearningAfterPush(target.root);
  logStep(
    `開いたときに合わせて送った（${target.label}／取り込み ${folded.incoming}件）`
  );
  return { label: target.label, action, done: true, target };
}

/**
 * 点検の結果を、**1回だけ**知らせる。
 *
 * **置き場ごとに出さない**（設計書5.5.18）。書庫では同じ問いが並び、
 * 読まずに閉じる癖がつく。
 */
async function reportStartup(
  deps: HandoffDeps,
  previous: ReturnType<typeof readUnsentMark>,
  outcomes: readonly HandoffOutcome[],
  deferred: number
): Promise<void> {
  const lines: string[] = [];
  // **前回のことを先に言う。** 閉じる前の問いは出ないことがあるので、
  // これが受け皿になる（設計書6.15.1）
  if (previous) lines.push(describeUnsentMark(previous));

  const done = outcomes.filter((one) => one.done && one.action.kind !== "nothing");
  const stopped = outcomes.filter((one) => !one.done);
  const needsFold = outcomes.some((one) => one.action.kind === "ask");
  // 「このパソコン（名前）」と名指すため。止めたときだけ読む（ブラウザ版は null）
  const machineName = needsFold ? await readMachineName() : null;
  if (done.length > 0) lines.push(describeDone(done));
  for (const one of stopped) lines.push(describeStopped(one, machineName));

  if (lines.length === 0) return;
  if (deferred > 0) {
    lines.push(
      `他に ${deferred}か所は、開いたときには確認していません（作品を開いたときに確認します）。`
    );
  }

  // **ボタンは文の言葉と同じにする**（作者の裁定、2026-10-11）。それまでの
  // ［分岐合流］は、文の「どちらを残すかお選びください」と結びつかなかった。
  // ログはここで開いても作者の判断の助けにならないので、［あとで］に替えた
  // **編集者モードでは、合わせる画面へ渡さない**（作者の判断 2026-11-02）。
  // 合わせるのは作者の仕事で、編集者は「校閲終了・返却」で提案を返す
  const editor = isEditorMode();
  const buttons = needsFold
    ? [editor ? finishReviewLabel() : CHOOSE_WHICH_TO_KEEP, "あとで"]
    : ["同期する", "ログを表示"];
  // **ボタンが押されるのを待たない**（2026-10-11、作者のノートPC）。
  // 待つと、作者が押さずにベルへ畳んだ間じゅう点検が終わらず、
  // 「点検が走っている」旗が立ったままになる。自動の送り直しはこの旗を
  // 見て控えるので、回線が戻っても20分のあいだ1度も試さなかった
  whenNoticePicked(
    vscode.window.showWarningMessage(lines.join("\n"), ...buttons),
    async (answer) => {
      if (editor && needsFold && answer === finishReviewLabel()) {
        await vscode.commands.executeCommand(FINISH_REVIEW_COMMAND);
      } else if (answer === CHOOSE_WHICH_TO_KEEP) {
        await vscode.commands.executeCommand("novelai.resolveDivergence");
      } else if (answer === "同期する") {
        await vscode.commands.executeCommand("novelai.saveAndSync");
      } else if (answer === "ログを表示") {
        showLog();
      }
    },
    // 複数の置き場にまたがる知らせなので、失敗の記録は保管庫へ
    { label: "開いたときの点検の案内" }
  );
}

/** 済んだことを1行で */
function describeDone(outcomes: readonly HandoffOutcome[]): string {
  const took = outcomes.filter((one) => one.action.kind === "take").length;
  const sent = outcomes.filter((one) => one.action.kind === "send").length;
  const folded = outcomes.filter((one) => one.action.kind === "fold").length;
  const parts: string[] = [];
  if (took > 0) parts.push(`取り込み ${took}か所`);
  if (sent > 0) parts.push(`送信 ${sent}か所`);
  if (folded > 0) parts.push(`合わせて送信 ${folded}か所`);
  return `開いたときの確認で、${parts.join("・")}を完了しました。`;
}

/** 止めたときの知らせのボタン。押された文字で分けるので1か所に置く */
export const CHOOSE_WHICH_TO_KEEP = "どちらを残すか選ぶ";

/**
 * 2台で同じ原稿を書き換えていて止めたときの文（作者の裁定、2026-10-11）。
 *
 * それまでは「分かれていて、同じファイルが両方で変わっています」だった。
 * 作者の実機確認では、**何が起きていて、どのファイルで、選ぶまで何が
 * 止まるのか**が読み取れなかった。
 *
 * 「選ぶまで GitHub へ送りません」は事実と合っている——自動の送り直しは、
 * 相手が先に進んでいる間は送らない（`core/autoResendPlan.ts` の
 * `resendDecision`。`handoffStartup.test.ts` が並べて見張る）。
 */
export function describeAskStop(
  label: string,
  machineName: string | null,
  overlap: readonly string[]
): string {
  const here = machineName ? `このパソコン（${machineName}）` : "このパソコン";
  return (
    `「${label}」を、${here}ともう1台の両方で編集していました。` +
    `同じ原稿の同じ箇所が、両方で変更されています${describeOverlapNames(overlap)}。` +
    "どちらの文を残すか選ぶまで、この作品はGitHubへ送信しません。"
  );
}

/**
 * 重なったファイルの名前を「（1件：A、B ほか N件）」の形にする。
 *
 * **拡張子と置き場の道を落とす。** 作者が見分けるのは話の名前であって、
 * `短編/本文/episode_9999_同期の確認.md` の全体ではない。名前は5件まで。
 * 調べられなかった印（「（調べられませんでした）」）は名前として並べない。
 */
function describeOverlapNames(overlap: readonly string[]): string {
  const names = overlap
    .filter((file) => !file.startsWith("（"))
    .map((file) => {
      const base = file.slice(file.lastIndexOf("/") + 1);
      const dot = base.lastIndexOf(".");
      return dot > 0 ? base.slice(0, dot) : base;
    });
  if (names.length === 0) return "";
  const shown = names.slice(0, 5).join("、");
  const more = names.length > 5 ? ` ほか ${names.length - 5}件` : "";
  return `（${names.length}件：${shown}${more}）`;
}

/** 止めたこと・できなかったことを1行で。**何をすればよいかまで書く** */
function describeStopped(
  outcome: HandoffOutcome,
  machineName: string | null
): string {
  const action = outcome.action;
  if (action.kind === "ask") {
    // 編集者モードは合わせない。押す所を言う（作者の判断 2026-11-02）
    return isEditorMode()
      ? describeAskStop(outcome.label, machineName, action.overlap) +
          `編集者の側では合わせません。「${finishReviewLabel()}」で提案を作者へ返してください。`
      : describeAskStop(outcome.label, machineName, action.overlap);
  }
  if (action.kind === "blocked") {
    switch (action.reason) {
      case "unmerged":
        return `「${outcome.label}」に、どちらの文を残すか決まっていない話があります。先に「残す文を選ぶ」で選んでください。`;
      case "unsaved":
        return (
          `「${outcome.label}」に保存していない原稿があるため、同期していません。` +
          `保存してから「${saveAndSyncLabel()}」を押してください。`
        );
      case "dirty":
        return (
          `「${outcome.label}」に記録していない変更が ${action.dirty}件あります` +
          (action.behind > 0 ? `（もう1台で書いた分 ${action.behind}件も未反映です）` : "") +
          // 編集者モードの「保存・同期」は受け取るだけ（作者の判断 2026-11-01）
          (isEditorMode()
            ? `。作者へは「${finishReviewLabel()}」で送信します。`
            : `。「${saveAndSyncLabel()}」で記録して送信できます。`)
        );
    }
  }
  return `「${outcome.label}」は同期が完了しませんでした（${outcome.detail ?? "詳細なし"}）。`;
}

/**
 * 保存ボタン（設計書6.15.1の②）。**1押しで 保存 → 記録 → 送信。**
 *
 * **既存の「GitHubと同期」との違いは、先に未保存を保存するところ**である。
 * あちらは未保存があると保存を促して止まる（設計書6.15の手順1）。
 * 作者が「送った」と言い切れる口を1つ持つために、ここだけは保存から始める。
 *
 * 記録と送信そのものは「作品をすべて同期」に任せる——**写しを2つ持つと、
 * 片方だけ直したときに手順が食い違う。**
 */
export async function saveAndSyncAll(
  deps: HandoffDeps & {
    batchFileNotices?: () => () => Promise<void>;
    /**
     * 送り先が Google ドライブの作品の「送る → 受け取る」（設計書5.10.9）。保存のあと、
     * git の分の前に1回だけ呼ぶ（git の作品が無くても呼ぶ）
     */
    driveSync?: () => Promise<void>;
    /**
     * この作品の置き場だけをそろえる（原稿エディターの［保存・同期］。作者の決定 2026-12-28
     * 「開いている作品だけ」。設計書6.124.4）。省けば今までどおり全部の作品
     */
    onlyWork?: WorkEntry;
  }
): Promise<void> {
  if (deps.onlyWork) {
    await syncOnlyWork(deps, deps.onlyWork);
    return;
  }
  // **作者が押したときだけ保存する。** 自動の経路（開いたとき・閉じる前）は
  // 保存しない（書いている途中を勝手に確定させない）
  const saved = await vscode.workspace.saveAll(false);
  if (!saved) {
    // 保存できないファイルがあっても、**送れるぶんは送る**。
    // ここで止めると「送った」と言い切れる口が無くなる
    logFailure("保存して同期：保存しきれなかったファイルがある", {});
    const go = await vscode.window.showWarningMessage(
      "保存できなかったファイルがあります。そのまま同期しますか？",
      { modal: true, detail: "保存できていない内容は、同期に含まれません。" },
      "このまま同期する"
    );
    if (go !== "このまま同期する") return;
  }

  await deps.driveSync?.();
  // git でそろえる作品が無ければ（全部が Google ドライブ）、git の分は開かない
  if (deps.skipWork && deps.registry.list().length > 0 && gitWorks(deps).length === 0) {
    await refreshUnsentMark(deps);
    return;
  }

  await syncByGit(deps);
  await refreshUnsentMark(deps);
}

/**
 * 1つの作品の置き場だけをそろえる（原稿エディターの［保存・同期］）。
 *
 * **`saveAll` は使わない。** 開いている全部の文書を保存してしまい、ほかの作品の書きかけまで
 * 確定する。原稿そのものは押したときに保存が済んでいて、同じ置き場に残る未保存は
 * 記録の前の保存（`presave`）が受け持つ
 */
async function syncOnlyWork(
  deps: Parameters<typeof saveAndSyncAll>[0],
  work: WorkEntry
): Promise<void> {
  if (!deps.skipWork?.(work)) {
    await syncByGit(deps, work);
    await refreshUnsentMark(deps);
    return;
  }
  // Google ドライブの作品。ドライブの分は作品の中に未保存があると止まる（`syncOneWork`）。
  // 記録の前の保存を通らないので、ここで作品の中だけを保存する——通さないと、ほかの話が
  // 未保存のとき、何度押しても「保存してから」と止まる
  const presaved = await deps.presave?.saveInside([work.folderPath]);
  if (presaved && presaved.failures.length > 0) {
    const text = describePresaveFailures(
      presaved.failures,
      `「${work.title}」は Google ドライブと同期していません`
    );
    logFailure("保存して同期：ドライブへ送る前の保存ができなかった", { 作品: work.title, 詳細: text });
    void vscode.window.showWarningMessage(text);
    return;
  }
  await deps.driveSync?.();
  await refreshUnsentMark(deps);
}

/** 保存ボタンの git の分。`onlyWork` を渡すと、その作品の置き場だけ */
async function syncByGit(
  deps: Parameters<typeof saveAndSyncAll>[0],
  onlyWork?: WorkEntry
): Promise<void> {
  const { syncAllWorks } = await import("./syncAllWorks.js");
  await syncAllWorks({
    ...(onlyWork ? { onlyWork } : {}),
    skipWork: deps.skipWork,
    registry: deps.registry,
    monitor: deps.monitor,
    run: deps.run,
    pauseSettingsWatch: deps.pauseSettingsWatch,
    batchFileNotices: deps.batchFileNotices,
    /*
      **編集者モードは受け取るだけ**（作者の判断 2026-11-01）。編集者が作者へ送るのは
      「校閲終了・返却」だけにする（記録も送信もしない。`planSyncTarget`）
    */
    editor: isEditorMode(),
    /*
      上の saveAll は全部を保存するが、原稿エディターの画面から届いた便が
      当たり終わるのは待たない。同期の側で、記録の前にもう一度確かめる
    */
    presave: deps.presave,
  });
}

/**
 * 「送らずに閉じた」印を、いまの状態に合わせる（設計書6.15.1）。
 *
 * **付けるのは同期の処理、消すのは送信が通ったときだけ。**
 * `deactivate()` で書こうとすると、そこが待たれない以上**印まで残らない**
 * ことがある。だから**未送信を見つけた時点で先に書いておく。**
 */
export async function refreshUnsentMark(deps: HandoffDeps): Promise<void> {
  const summary = summarizeUnsent(currentEntries(deps), new Date());
  const current = readUnsentMark(deps.storage);

  if (!summary) {
    if (current) await clearUnsentMark(deps.storage);
    return;
  }
  // **中身が同じなら書かない。** 状態が変わるたびに呼ばれるので、
  // 日時だけが違う書き込みで保管庫を叩き続けないようにする
  if (
    current &&
    current.ahead === summary.ahead &&
    current.dirty === summary.dirty &&
    current.labels.join("\0") === summary.labels.join("\0")
  ) {
    return;
  }
  await writeUnsentMark(deps.storage, summary);
}

/**
 * 閉じる前の確認（設計書6.15.1の④）。
 *
 * **確実には動かない。** VS Code は `deactivate()` の非同期の完了を
 * 待ち切らないので、問いが出ないまま閉じることがある。作者はそれを承知の
 * うえで「閉じる前に問いただして」と裁定した。
 *
 * **だから、これを唯一の守りにしない。** 出なかったときの受け皿が
 * 「送らずに閉じた」印と、次に開いたときの点検である。ここでは
 *
 * 1. 印を**もう一度**書く（同期のたびに書いてあるが、閉じ際の数で上書きする）
 * 2. 問いを出す（出れば儲けもの）
 *
 * **gitは呼ばない。** 見張りが持っている控えだけを読む——閉じ際に
 * ネットワークや子プロセスを起こしても、待ってもらえない。
 */
export function noticeBeforeClose(deps: HandoffDeps): void {
  const summary = summarizeUnsent(currentEntries(deps), new Date());
  if (!summary) return;

  // 待たれない前提なので、投げっぱなしにする（await できる相手がいない）
  void writeUnsentMark(deps.storage, summary);
  void vscode.window.showWarningMessage(
    `${describeUnsentMark(summary)}このまま閉じると、別のパソコンでは確認できません。`,
    "保存・同期"
  ).then((answer) => {
    if (answer === "保存・同期") {
      void vscode.commands.executeCommand("novelai.saveAndSync");
    }
  });
}

/** いまの控えを、置き場の名前つきで並べる */
function currentEntries(
  deps: HandoffDeps
): Array<{ label: string; status: GitSyncStatus }> {
  const works = deps.registry.list();
  const entries: Array<{ label: string; status: GitSyncStatus }> = [];
  for (const work of gitWorks(deps)) {
    const status = deps.monitor.statusFor(work.id);
    if (!status || !("root" in status)) continue;
    entries.push({ label: buildSyncTarget(status.root, works).label, status });
  }
  return entries;
}

/** git でそろえる作品（送り先が Google ドライブの作品を除く。設計書5.10.9） */
function gitWorks(deps: HandoffDeps): WorkEntry[] {
  return deps.registry.list().filter((work) => !deps.skipWork?.(work));
}

/** 取りに行ける状態か。`features/gitSync.ts` の `canFetch` と同じ判断 */
function canFetchStatus(status: GitSyncStatus): boolean {
  return (
    status.kind === "tracked" ||
    status.kind === "no_upstream" ||
    status.kind === "detached"
  );
}

/**
 * その置き場に、保存していないエディタがあるか。
 *
 * **保存していない中身はgitから見えない。** このまま記録・送信すると
 * 「送った」はずのものが欠ける（実装ルール1）。
 */
function hasUnsavedInside(root: string): boolean {
  return vscode.workspace.textDocuments.some((document) => {
    if (!hasUnsavedEdits(document)) return false;
    // 名前のないもの（未保存の新規タブ）は、どの置き場にも属さない
    if (document.uri.scheme !== "file") return false;
    return path.isPathInside(root, document.uri.fsPath);
  });
}

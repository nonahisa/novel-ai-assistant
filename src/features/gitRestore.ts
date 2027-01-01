import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
import { readSyncStatus, runGit, type GitCommandRunner } from "../core/git";
import { commitAll } from "../core/gitSetup";
import { parkStrandedDraft } from "./strandedDraftNotice";
import { indexLockedText } from "../core/gitFailureReason";
import { findMissingWorksAt, noticeMissingWorks } from "./missingWorksNotice";
import { describeIgnoredByRestore } from "../core/syncEntryNames";
import {
  HISTORY_LIMIT,
  findIgnoredOverwrites,
  isEmptyPlan,
  listCommits,
  planRestore,
  restoreToCommit,
  type CommitEntry,
  type RestorePlan,
  type RestoreResult,
} from "../core/gitHistory";
import { logFailure, redactSecrets, useLogFile } from "../core/logger";
import { withProgress } from "../views/progress";
import { saveDirtyDocumentsOf } from "./presave";
import { cancelItem } from "../views/dialogs";
import { whenNoticePicked } from "../views/notify";
import { stopIfTooLargeToRecord } from "./largeFilesIgnore";
import { IGNORED_PATHS, ON_USE_IGNORED_PATHS } from "../core/workRegistry";

/**
 * 製品が自分で同期から外す、この機械だけのファイルの決まり。復元では書き戻さず、止めるわけにもしない。
 *
 * **作者が原稿や資料を置きうるフォルダーは入れない。** `exports/` はどの深さの同じ名前にも当たるふつうの名前で、いまの
 * 製品はここへ書かない（書き出し先は `.aiwriter/exports/`）。むかしここに記録していた原稿を、戻さずに失わせてしまう
 */
const MACHINE_RULES: readonly string[] = [...IGNORED_PATHS, ...ON_USE_IGNORED_PATHS].filter((rule) => rule !== "exports/");

/**
 * 過去の版に戻す（設計書5.5.10）。
 *
 * 「昨日の状態に戻したい」は、書き直して失敗したときに必ず出てくる要求である。
 * ただし**戻す操作そのものが原稿を失う原因になってはいけない**ので、
 * 次の順で行う。
 *
 * 1. 今の状態を履歴へ残す（戻したあとで「やっぱり元に」ができる）
 * 2. 選んだ版の中身を書き戻す
 * 3. 戻したことを1つの変更として履歴へ残す
 *
 * `reset --hard` のような、過去を書き換える方法は使わない。
 */
export async function restoreFromHistory(
  work: WorkEntry,
  deps: {
    /** 登録済みの作品すべて（同じ置き場に、フォルダーが無い作品が無いかを見る） */
    works?: readonly WorkEntry[];
    /**
     * 執筆量の数え始めを、いまの原稿に合わせる。執筆量の記録は戻さないので、合わせないと、戻して減った字数を
     * 次の保存が今日の分に数える
     */
    rebaseline?: (work: WorkEntry) => Promise<void>;
    /** 試験で git を差し替える */
    run?: GitCommandRunner;
  } = {}
): Promise<void> {
  const run = deps.run ?? runGit;

  /*
    **同じ置き場に、フォルダーが無い作品があれば戻さない**（2026-11-14。「すべて同期」と
    同じ決まり。設計書5.5.14）。復元の前の自動保存と戻したことの記録は `git add -A` で
    置き場ぜんぶを入れるので、移した作品の削除まで記録される。版を選んでもらう前に止める。
    **状態を読むより先に見る**——押した作品そのもののフォルダーが無いと git が起動せず、
    状態が「Git が入っていない」と読まれて、事実と違う案内が出る
  */
  const gone = await findMissingWorksAt(work.folderPath, deps.works ?? [work], run);
  if (gone.length > 0) {
    const present = (deps.works ?? []).find(
      (one) => !gone.some((missing) => missing.id === one.id)
    );
    // 押した作品が無ければ、記録係が保管庫のログへ回す（無い作品のフォルダーは作らない）
    useLogFile(present?.folderPath ?? work.folderPath);
    noticeMissingWorks(present?.folderPath, gone);
    return;
  }

  const status = await readSyncStatus(work.folderPath, run);
  if (status.kind === "git_missing") {
    vscode.window.showInformationMessage(
      "Gitが見つからないため、以前の状態を読み込めません。" +
        "「GitHubのセットアップ」から導入方法を確認できます。"
    );
    return;
  }
  if (status.kind === "not_a_repo") {
    vscode.window.showInformationMessage(
      `「${work.title}」はまだGitで管理されていないため、以前の状態には戻せません。` +
        "「GitHubのセットアップ」から始められます。"
    );
    return;
  }
  if (status.kind === "failed") {
    // git の生の失敗文には送り先の URL が入る。鍵入りの URL が残っていても知らせへ出さない
    vscode.window.showErrorMessage(`履歴を読み込めませんでした: ${redactSecrets(status.detail)}`);
    return;
  }

  const commits = await withProgress("履歴を読んでいます…", () =>
    listCommits(work.folderPath, undefined, run)
  );
  if (commits.length === 0) {
    vscode.window.showInformationMessage(
      "まだ履歴がありません。一度も送信していない作品は戻せません。"
    );
    return;
  }
  // いちばん新しい記録のあとに変わった分があれば、その記録も戻し先になる（復元の記録に失敗したあとも、ここから元へ戻せる）
  const now = await run(["status", "--porcelain", "--", "."], work.folderPath, 30_000);
  const recorded = now.code === 0 && now.stdout.trim() === "";
  if (commits.length === 1 && recorded) {
    vscode.window.showInformationMessage(
      "履歴が1件しかないため、戻せる状態がありません。"
    );
    return;
  }

  const picked = await pickCommit(work, recorded ? commits.slice(1) : commits);
  if (!picked) return;

  /** いまの原稿を履歴へ残す。残せなければ、わけを知らせて false */
  const keepNow = async (): Promise<boolean> => {
    /*
      **GitHub に送れない大きさのファイルがあれば、戻さない**（設計書5.5.21）。作業木を書き換える
      前に見る。戻したあとの記録（3.）で初めて断ると、原稿は戻ったのに記録が無い
    */
    if (
      await stopIfTooLargeToRecord(work.folderPath, run, {
        step: "復元",
        subject: work.title,
        logFields: { 作品: work.title },
        logFolder: work.folderPath,
        works: deps.works ?? [work],
        label: "大きすぎるファイルの案内",
        // 「記録も送信もしませんでした」だけでは、戻したのかどうかが読めない
        tail: "以前の状態へは戻していません。原稿は変更していません。",
        again: "もう一度お試しください。",
      })
    ) {
      return false;
    }

    // 1. 今の状態を退避する。戻したあとで「やっぱり元に」ができるようにする。
    //    **残すものが無いときは、コミットは作られないが失敗でもない**
    //    （`commitAll` が `nothingToCommit` を返す）。そのまま先へ進む
    // 前の取り込みに取り残された書きかけがあると、下の記録のあとに git が原稿へ当て直す
    useLogFile(work.folderPath);
    await parkStrandedDraft(work.folderPath, run);
    /*
      **変わった分の有無は、始めに読んだ数で決めない。** 一覧や確かめの窓を開いたまま原稿へ戻って書けるので、
      0件と読んだあとに保存された字が、控えの無いまま上書きされていた（2026-12-27）。残している間にも
      自動保存は入るので、残す物が無くなるまで（3回まで）くり返す
    */
    for (let round = 0; round < 3; round++) {
      // 画面にだけある字も、戻す前の原稿として残す。保存できなければ、わけは中で知らせてある
      if (!(await saveDirtyDocumentsOf(work, "復元"))) return false;
      const saved = await withProgress("いまの原稿を履歴へ残しています…", () =>
        commitAll(
          work.folderPath,
          `復元の前に自動保存（${new Date().toLocaleString("ja-JP")}）`,
          run,
          // 消えた話を取り戻しに来た作者を、「まとめて消えた」で止めない（設計書5.5.22）。読めないときは止まる。
          // GitHub へは、送る前の確かめで止まる
          { acceptDeleted: "all", acceptMarkers: true }
        )
      );
      if (!saved.ok) {
        // **記録の直前に書き先を向ける**（0.43.3 と同じ）
        useLogFile(work.folderPath);
        logFailure("復元前の自動保存", {
          作品: work.title,
          詳細: saved.detail ?? "",
        });
        // **ボタンを待たない**（0.103.5）。復元は同期のコマンドの札の中で
        // 走るので、待つと作者が閉じるまで自動の送り直しが控え続ける
        whenNoticePicked(
          vscode.window.showErrorMessage(
            "いまの原稿を履歴へ残せなかったため、復元を中止しました。" +
              "原稿は変更していません。" +
              (saved.stopped && saved.detail ? `\n${saved.detail}` : (indexLockedText(saved.detail) ?? "")),
            "ログを表示",
            "閉じる"
          ),
          async (action) => {
            if (action === "ログを表示") {
              await vscode.commands.executeCommand("novelai.showLog");
            }
          },
          { label: "復元の中止の案内", workFolder: work.folderPath }
        );
        return false;
      }
      if (saved.nothingToCommit) break;
    }
    return true;
  };

  /** 同期から外してあるファイルが上書きされるなら、知らせて true */
  const stoppedForIgnored = async (): Promise<boolean> => {
    const ignored = await findIgnoredOverwrites(work.folderPath, picked.id, run, MACHINE_RULES);
    if (ignored?.length === 0) return false;
    stopForIgnored(work, picked, ignored);
    return true;
  };
  // 同期から外してあるファイルは、戻す前の自動保存にも残らない。**記録も原稿も書かないうちに**見て、上書きする前に止める
  if (await stoppedForIgnored()) return;

  // 変わるものは記録どうしで比べる。記録していない変更を先に残さないと、窓の件数にも、消える話の名前にも入らない
  if (!(await keepNow())) return;

  let plan: RestorePlan;
  try {
    plan = await withProgress("戻すと何が変わるかを確認しています…", () =>
      planRestore(work.folderPath, picked.id, run, MACHINE_RULES)
    );
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("復元で変わるものの調べ", {
      作品: work.title,
      版: picked.shortId,
      詳細: error instanceof Error ? error.message : String(error),
    });
    vscode.window.showErrorMessage(
      "戻すと何が変わるかを確認できなかったため、復元を中止しました。原稿は変更していません。少し待ってから、もう一度お試しください。"
    );
    return;
  }
  if (isEmptyPlan(plan)) {
    vscode.window.showInformationMessage(
      "選んだ時点と今の内容は同じです。戻す必要はありません。"
    );
    return;
  }

  // 自動保存が「同期から外した」を記録して、初めて当たる形がある。窓を出す前にもう一度見る
  if (await stoppedForIgnored()) return;

  const confirmed = await confirmRestore(picked, plan);
  if (!confirmed) return;

  // 2. 選んだ版の中身を書き戻す。残し終えたあとに保存された字があれば書き戻さずに返ってくるので、残すところからやり直す
  const keepAndRestore = async (): Promise<RestoreResult | undefined> => {
    if (!(await keepNow())) return undefined;
    return withProgress("原稿を戻しています…", () =>
      restoreToCommit(work.folderPath, picked.id, plan, run, MACHINE_RULES)
    );
  };
  let restored = await keepAndRestore();
  for (let round = 1; round < 3 && restored?.unrecorded; round++) restored = await keepAndRestore();
  if (!restored) return;
  if (restored.unrecorded) {
    useLogFile(work.folderPath);
    logFailure("復元しなかった：履歴に残していない変更が無くならない", { 作品: work.title, 版: picked.shortId });
    vscode.window.showWarningMessage(
      "戻す直前に原稿が保存されたため、復元を中止しました。原稿は変更していません。書く手を止めてから、もう一度「復元」を押してください。"
    );
    return;
  }
  if (restored.ignored) {
    stopForIgnored(work, picked, restored.ignored);
    return;
  }
  // 原稿が動いていれば（途中で止まった形も）合わせる。戻したことの記録より前に済ませ、記録のあとに変更を残さない
  if (restored.ok || restored.partial || restored.mixed) await deps.rebaseline?.(work);
  if (!restored.ok) {
    useLogFile(work.folderPath);
    logFailure("過去の版への復元", {
      作品: work.title,
      版: picked.shortId,
      詳細: restored.detail ?? "",
    });
    vscode.window.showErrorMessage(
      restored.partial
        ? "復元が途中で止まりました。本文は選んだ時点の内容に戻りましたが、そのあとで書いた話が残っています。" +
            "戻す前の原稿は履歴に残してあります。もう一度「復元」で同じ日時を選ぶと、続きから復元します。" +
            (indexLockedText(restored.detail) ?? "")
        : restored.mixed
          ? "復元が途中で止まりました。選んだ時点の内容に変わった話と、いまの内容のままの話が混ざっています。" +
            "戻す前の原稿は履歴に残してあります。同期する前に、もう一度「復元」で同じ日時を選んでください。" +
            (indexLockedText(restored.detail) ?? "")
          : "復元できませんでした。原稿は、戻す前のままです。" +
            (indexLockedText(restored.detail) ?? restored.detail ?? "")
    );
    return;
  }

  // 3. 戻したことを履歴に残す。残さないと、次の同期で
  //    「大量に変更された」とだけ見え、何が起きたのか分からなくなる
  const noted = await commitAll(
    work.folderPath,
    `${picked.date} の状態に戻した（${picked.shortId}）`,
    run,
    // 消えるファイルは、戻す前の窓で名前を見せてある
    { acceptDeleted: "all", acceptMarkers: true }
  );
  if (!noted.ok) {
    useLogFile(work.folderPath);
    logFailure("復元内容の記録", {
      作品: work.title,
      詳細: noted.detail ?? "",
    });
  }

  // **ボタンを待たない**（0.103.5）。待つと、作者が閉じるまで復元のコマンドの
  // 札（同期の操作が走っている）が立ったままになり、自動の送り直しが控え続ける
  whenNoticePicked(
    noted.ok
      ? vscode.window.showInformationMessage(
          `${picked.date} の状態に戻しました。` +
            "元に戻したい場合は、もう一度「復元」で1つ前の日時を選んでください。",
          "GitHubへ送信",
          "閉じる"
        )
      : // 戻す前の原稿は、いちばん新しい記録として残っている（記録していない変更があるので、一覧に出る）
        vscode.window.showWarningMessage(
          `原稿は ${picked.date} の状態に戻りましたが、戻したことを履歴に残せませんでした。` +
            (noted.stopped && noted.detail ? `\n${noted.detail}\n` : (indexLockedText(noted.detail) ?? "")) +
            "戻す前の原稿は履歴に残っています。元に戻したい場合は、もう一度「復元」を押して、いちばん上の日時を選んでください。",
          "閉じる"
        ),
    async (action) => {
      if (action === "GitHubへ送信") {
        // いま復元した作品を送る。引数無しだと作品選択からやり直させる
        await vscode.commands.executeCommand("novelai.gitPush", {
          type: "work",
          work,
        });
      }
    },
    { label: "復元の完了の案内", workFolder: work.folderPath }
  );
}

/** 同期から外してあるファイルが消えるので戻さなかった（調べられなければ undefined） */
function stopForIgnored(work: WorkEntry, picked: CommitEntry, files: readonly string[] | undefined): void {
  useLogFile(work.folderPath);
  logFailure("復元しなかった：同期から外してあるファイルが上書きされる", {
    作品: work.title,
    版: picked.shortId,
    ファイル: files?.join("、") ?? "（調べられませんでした）",
  });
  void vscode.window.showWarningMessage(
    files
      ? describeIgnoredByRestore(files)
      : "同期から除外しているファイルが消えないかを確認できなかったため、復元を中止しました。原稿は変更していません。少し待ってから、もう一度お試しください。"
  );
}

async function pickCommit(
  work: WorkEntry,
  /** 戻し先。いまの状態と同じ記録は入れない */
  candidates: CommitEntry[]
): Promise<CommitEntry | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...candidates.map((commit) => ({
        label: `$(history) ${commit.date}`,
        description: commit.subject,
        detail: `履歴の番号 ${commit.shortId}`,
        commit,
      })),
      cancelItem(),
    ],
    {
      title: `「${work.title}」をいつの状態に戻しますか？（新しい順に最大${HISTORY_LIMIT}件）`,
      placeHolder: "戻したい日時を選んでください",
      ignoreFocusOut: true,
    }
  );
  return picked && "commit" in picked ? picked.commit : undefined;
}

/**
 * 戻すと何が起きるかを見せて確かめる。
 *
 * **消えるファイルの件数と名前を必ず出す。** 選んだ版より後に書いた話は
 * 無くなるので、ここで気づけないと取り返しがつかない（履歴には残るが、
 * 作者がそれを知らなければ同じことである）。
 */
async function confirmRestore(
  commit: CommitEntry,
  plan: RestorePlan
): Promise<boolean> {
  const lines = [
    `${plan.changed.length} 個のファイルが、その時点の内容に戻ります。`,
  ];
  if (plan.addedSince.length > 0) {
    lines.push(
      `${plan.addedSince.length} 個のファイルが削除されます（その時点より後に作ったもの）:`,
      `  ${sample(plan.addedSince)}`
    );
  }
  if (plan.removedSince.length > 0) {
    lines.push(
      `${plan.removedSince.length} 個のファイルが復活します:`,
      `  ${sample(plan.removedSince)}`
    );
  }
  lines.push(
    "",
    "いまの原稿は、戻す前に履歴へ自動で残します。あとから元に戻せます。"
  );

  const answer = await vscode.window.showWarningMessage(
    `${commit.date} の状態に戻しますか？`,
    { modal: true, detail: lines.join("\n") },
    "戻す"
  );
  return answer === "戻す";
}

/** 名前を出すのは5件まで。長い一覧は確認の妨げになる */
function sample(files: string[]): string {
  const shown = files.slice(0, 5).join("、");
  return files.length > 5 ? `${shown} ほか${files.length - 5}件` : shown;
}

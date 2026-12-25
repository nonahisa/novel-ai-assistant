// ログの書き先：呼ぶ側が向ける——`renumberPrecheck.ts` と同じく、話数の付け替えの前に作品のログへ向けてから使う
import * as vscode from "vscode";
import { mentionsAutoWrittenPath } from "../core/autoWrittenPaths";
import type { GitCommandRunner } from "../core/git";
import { logFailure, useLogFile } from "../core/logger";
import { canRunProcesses } from "../core/runtime";
import type { WorkEntry } from "../models/types";

/**
 * 話数を付け替える前に、もう1台の変更を受け取り終えているかを確かめる（設計書6.67.3。2026-12-25）。
 *
 * もう1台が古い話数のまま抽出・加筆した分は、付け替えたあとに合わさると、登場話や伏線の話数がずれたまま混ざる。
 * **番号からは見分けられず、あとからは直せない。** GitHub に届いている分は、受け取るまで始めない。まだ送られて
 * いない分はこちらから見えないので、確認の窓で言う。
 *
 * git を使っていない作品・ブラウザ版では何もしない（`core/git.ts` は動的に読む）
 */
export async function renumberSyncCheck(
  work: WorkEntry,
  notDone: string,
  runOverride?: GitCommandRunner
): Promise<{ stop?: string; note?: string }> {
  if (!runOverride && !canRunProcesses()) return {};
  const { fetchRemote, readSyncStatus, runGit } = await import("../core/git.js");
  const run = runOverride ?? runGit;
  if ((await readSyncStatus(work.folderPath, run)).kind !== "tracked") return {};
  const fetched = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "ほかのパソコンの変更が届いていないかを確かめています…", cancellable: true },
    (_progress, token) =>
      Promise.race([
        fetchRemote(work.folderPath, run),
        // つながりが悪いと30秒待つ。やめたら、確かめられなかったものとして進む（取り寄せは手元の原稿に触れない）
        new Promise<{ ok: boolean; detail?: string }>((resolve) =>
          token?.onCancellationRequested(() => resolve({ ok: false, detail: "作者が待つのをやめた" }))
        ),
      ])
  );
  const status = await readSyncStatus(work.folderPath, run);
  // 書庫では、ほかの作品だけの遅れでは止めない
  if (status.kind === "tracked" && status.behindHere > 0 && (await arrivesNumbered(work, run))) {
    return {
      stop:
        `${notDone}。ほかのパソコンで書いた変更を、まだ受け取っていないためです。` +
        "先に話数を付け替えると、受け取ったあとに、登場話や伏線の話数がずれて混ざります。" +
        "［保存・同期］を押してから、もう一度お試しください。",
    };
  }
  if (!fetched.ok) {
    useLogFile(work.folderPath);
    logFailure("話数の付け替えの前に GitHub を確かめられなかった", { 詳細: fetched.detail ?? "" });
  }
  return {
    note:
      (fetched.ok ? "" : "ほかのパソコンの変更が届いているかは、確かめられませんでした。\n") +
      "ほかのパソコンに、まだ［保存・同期］していない変更があれば、先にそちらで押してください（古い話数のまま混ざります）。",
  };
}

/** 届いていない変更に、話数で話を指しうるファイルがあるか。執筆の統計だけなら、混ざっても困らない */
async function arrivesNumbered(work: WorkEntry, run: GitCommandRunner): Promise<boolean> {
  const listed = await run(["diff", "--name-only", "-z", "--relative", "HEAD...@{upstream}", "--", "."], work.folderPath, 15_000);
  if (listed.code !== 0) return true;
  return listed.stdout.split("\u0000").some((file) => file !== "" && !mentionsAutoWrittenPath(file));
}

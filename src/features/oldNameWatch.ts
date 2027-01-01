import * as vscode from "vscode";
import * as paths from "../core/paths";
import { fromUri, toUri } from "../core/paths";
import type { WorkEntry } from "../models/types";
import { hasUnsavedEdits } from "../core/documentDirty";
import { workLog } from "../core/logger";
import { oldNameNotice, COMPARE_TWO_FILES, twoFilesNotice } from "../core/noteTitleFileName";

/**
 * 名前を変えたあと、古い名前のファイルが戻っていないかを見る（設計書6.69「記事の題をファイル名へ」の後ろの備え）。
 *
 * 静かな間を置いて変えても、上限を越える保存の参加者・メニューの［ファイル］→［保存］など、見えない保存は残る。
 *
 * **知らせるのは、両方のファイルが今あると確かめられたときだけ。** 作者がすぐに名前を元へ戻すと、
 * 「古い名前」が唯一の原稿になる。そこで片づけるように言うと、原稿を失わせる。
 */

/** 見る時刻。保存の参加者の上限（1.75秒）を過ぎた所まで見る */
const CHECKS_MS = [0, 1000, 4000];

const watches = new Set<{ from: string; to: string; stopped: boolean }>();

/** 名前が変わったと伝えられた回数（元の場所の鍵ごと。時計に頼らずに前後を比べる） */
const renames = new Map<string, number>();

/**
 * この原稿の名前が変わった。前の改名の見張りをやめ、変わったことを覚える。
 *
 * 呼ぶのは、古い名前の面を閉じる改名（F2・サブタイトル案・.md 化・取り込み・記事の題）と、エクスプローラーの
 * 改名。**［前に話を挿入］などの話数の付け替えと、製品の外での改名は通らない**——それらで名前が変わっても、
 * 見張りは両方のファイルがあると確かめてからしか知らせないので、誤った知らせにはならない
 */
export function stopOldNameWatch(filePath: string): void {
  renames.set(paths.pathKeyForComparison(filePath), renameCountOf(filePath) + 1);
  for (const watch of watches) {
    if (paths.isSamePath(watch.to, filePath) || paths.isSamePath(watch.from, filePath)) {
      watch.stopped = true;
    }
  }
}

/** 名前が変わったと伝えられた回数。待つ前と比べて増えていれば、作者が自分で変えたと分かる */
export function renameCountOf(filePath: string): number {
  return renames.get(paths.pathKeyForComparison(filePath)) ?? 0;
}

export async function watchOldName(work: WorkEntry, from: string, to: string): Promise<void> {
  const watch = { from, to, stopped: false };
  watches.add(watch);
  const log = (text: string): void =>
    workLog(work.folderPath).line(`記事の題をファイル名へ：${text}`);
  const names = { oldName: paths.basename(from), newName: paths.basename(to) };
  let waited = 0;
  let toldUnsaved = false;
  try {
    for (const at of CHECKS_MS) {
      if (at > waited) await new Promise((resolve) => setTimeout(resolve, at - waited));
      waited = at;
      if (watch.stopped) return;
      const [old, now] = await Promise.all([timeOf(from), timeOf(to)]);
      // 確かめている間に名前がまた変わったら、見た結果はもう古い
      if (watch.stopped) return;
      if (old === "unknown" || now === "unknown") {
        log("古い名前のファイルが戻っていないかを確かめられませんでした。");
        continue;
      }
      // 新しい名前のほうが無い：名前がまた変わった。残っているほうが唯一の原稿なので、何も言わない
      if (now === undefined) return;
      const unsaved = vscode.workspace.textDocuments.some(
        (document) => paths.isSamePath(fromUri(document.uri), from) && hasUnsavedEdits(document)
      );
      if (old !== undefined) {
        showTwoFiles(work, from, to, old, now, unsaved);
        return;
      }
      if (unsaved && !toldUnsaved) {
        toldUnsaved = true;
        void vscode.window.showWarningMessage(oldNameNotice(names));
      }
    }
  } finally {
    watches.delete(watch);
  }
}

/** 同じ話が2つになっていたら知らせる。**両方が今あると確かめられなければ、何も言わない** */
export async function tellTwoFiles(work: WorkEntry, from: string, to: string, savedToOld = false): Promise<void> {
  const [old, now] = await Promise.all([timeOf(from), timeOf(to)]);
  if (typeof old === "number" && typeof now === "number") showTwoFiles(work, from, to, old, now, false, savedToOld);
}

function showTwoFiles(
  work: WorkEntry,
  from: string,
  to: string,
  old: number,
  now: number,
  unsaved: boolean,
  savedToOld = false
): void {
  const names = { oldName: paths.basename(from), newName: paths.basename(to) };
  workLog(work.folderPath).line(
    `記事の題をファイル名へ：古い名前のファイル「${names.oldName}」が戻っていました（消していません）。`
  );
  void (async () => {
    const text = twoFilesNotice({ ...names, oldTime: clock(old), newTime: clock(now), unsaved, savedToOld });
    if ((await vscode.window.showWarningMessage(text, COMPARE_TWO_FILES)) !== COMPARE_TWO_FILES) return;
    try {
      await vscode.commands.executeCommand(
        "vscode.diff",
        paths.toUri(from),
        paths.toUri(to),
        `${names.oldName} ↔ ${names.newName}`
      );
    } catch (error) {
      // 押すまでの間に片方が消えた・名前が変わった
      workLog(work.folderPath).line(`2つの比較を開けませんでした：${error instanceof Error ? error.message : String(error)}`);
      void vscode.window.showWarningMessage("2つのファイルを並べて開けませんでした。作品一覧で、どちらもあるかを確認してください。");
    }
  })();
}

/** 更新の時刻。無ければ undefined、見られなければ "unknown"（無いとは言えない） */
export async function timeOf(filePath: string): Promise<number | undefined | "unknown"> {
  try {
    return (await vscode.workspace.fs.stat(toUri(filePath))).mtime;
  } catch (error) {
    return (error as { code?: unknown }).code === "FileNotFound" ? undefined : "unknown";
  }
}

function clock(time: number): string {
  return new Date(time).toLocaleString("ja-JP");
}

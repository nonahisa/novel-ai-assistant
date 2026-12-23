import * as vscode from "vscode";
import * as paths from "../core/paths";
import { fromUri, toUri } from "../core/paths";
import type { WorkEntry } from "../models/types";
import { hasUnsavedEdits } from "../core/documentDirty";
import { workLog } from "../core/logger";
import { oldNameNotice, twoFilesNotice } from "../core/noteTitleFileName";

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

/** この原稿の名前がまた変わる・変わった。前の改名の見張りをやめる（どの道の改名でも呼ぶ） */
export function stopOldNameWatch(filePath: string): void {
  for (const watch of watches) {
    if (paths.isSamePath(watch.to, filePath) || paths.isSamePath(watch.from, filePath)) {
      watch.stopped = true;
    }
  }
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
export async function tellTwoFiles(work: WorkEntry, from: string, to: string): Promise<void> {
  const [old, now] = await Promise.all([timeOf(from), timeOf(to)]);
  if (typeof old === "number" && typeof now === "number") showTwoFiles(work, from, to, old, now, false);
}

function showTwoFiles(
  work: WorkEntry,
  from: string,
  to: string,
  old: number,
  now: number,
  unsaved: boolean
): void {
  const names = { oldName: paths.basename(from), newName: paths.basename(to) };
  workLog(work.folderPath).line(
    `記事の題をファイル名へ：古い名前のファイル「${names.oldName}」が戻っていました（消していません）。`
  );
  void vscode.window.showWarningMessage(
    twoFilesNotice({ ...names, oldTime: clock(old), newTime: clock(now), unsaved })
  );
}

/** 更新の時刻。無ければ undefined、見られなければ "unknown"（無いとは言えない） */
async function timeOf(filePath: string): Promise<number | undefined | "unknown"> {
  try {
    return (await vscode.workspace.fs.stat(toUri(filePath))).mtime;
  } catch (error) {
    return (error as { code?: unknown }).code === "FileNotFound" ? undefined : "unknown";
  }
}

function clock(time: number): string {
  return new Date(time).toLocaleString("ja-JP");
}

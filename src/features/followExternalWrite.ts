import * as vscode from "vscode";
import { hasUnsavedEdits } from "../core/documentDirty";
import { logStep, useLogFile } from "../core/logger";
import * as paths from "../core/paths";
import { isInsideAnyFolder } from "../core/syncPresave";
import { readTextFile } from "../core/textFile";
import { canRunProcesses } from "../core/runtime";

/**
 * 同期で書き換わったファイルを、**開いたままの原稿に追い付かせる**（設計書5.10.4）。
 *
 * ふだんは VS Code の見張りが拾って読み直す。ただし起動の直後は、文書を読んだあと・見張りが
 * 動き出す前に受け取りが書くことがあり、原稿は古いまま「保存済み」と出続けた（2026-12-30、
 * 画面の試験 `googleDriveSync`）。そのまま書くと、受け取った文の無い原稿の上に書くことになる。
 *
 * 読み直しの命令（`workbench.action.files.revert`）は前面のタブにしか効かず、タブと焦点を動かす。
 * ここでは中身に触らず**ファイルの更新の時刻だけを進め**、VS Code 自身に読み直させる。
 * 未保存の文書には何もしない（VS Code も読み直さない。保存のときに訊かれる）
 */

const WAIT_MS = 1_000;
const TRIES = 8;

export async function followExternalWrites(
  folder: string,
  options: { sleep?: (ms: number) => Promise<void>; touch?: (filePath: string) => Promise<void> } = {}
): Promise<void> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const touch = options.touch ?? touchFile;
  let stale = await staleDocuments(folder);
  for (let attempt = 1; stale.length > 0 && attempt <= TRIES; attempt++) {
    // まず VS Code が自分で拾うのを待つ（ふだんはここで揃う）
    await sleep(WAIT_MS);
    stale = await staleDocuments(folder);
    // 見張りがまだ動いていなければ、時刻を進めても拾われない。揃うまで繰り返す
    for (const filePath of stale) await touch(filePath).catch(() => undefined);
  }
  if (stale.length === 0) return;
  await sleep(WAIT_MS);
  stale = await staleDocuments(folder);
  if (stale.length === 0) return;
  useLogFile(folder);
  logStep(`開いている原稿が、同期で届いた中身に変わっていません：${stale.join("、")}`);
  void vscode.window.showWarningMessage(
    `開いている${stale.map((filePath) => `「${paths.basename(filePath)}」`).join("")}は、同期で届く前の中身のままです。` +
      "書き足す前に、タブを閉じて開き直してください。"
  );
}

/** 未保存でなく、中身がファイルと違う文書。読めないファイル・文字化けして開いている文書は数えない */
async function staleDocuments(folder: string): Promise<string[]> {
  const out: string[] = [];
  const { scheme } = paths.toUri(folder);
  for (const document of vscode.workspace.textDocuments) {
    if (document.isClosed || hasUnsavedEdits(document)) continue;
    // 差分の片側（git の過去の版など）は、ファイルと違っていて当たり前
    if (document.uri.scheme !== scheme) continue;
    const filePath = paths.fromUri(document.uri);
    if (!isInsideAnyFolder([folder], filePath)) continue;
    const before = document.getText();
    if (before.includes("\uFFFD")) continue;
    const disk = await readTextFile(filePath).catch(() => undefined);
    // 読んでいる間に打った・読み直されたら、次の回に任せる
    if (disk === undefined || hasUnsavedEdits(document) || document.getText() !== before) continue;
    if (sameEol(disk.text) !== sameEol(before)) out.push(filePath);
  }
  return out;
}

/** VS Code は開くときに改行を1種類へ揃えるので、改行の違いは数えない */
function sameEol(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

async function touchFile(filePath: string): Promise<void> {
  if (!canRunProcesses()) return;
  const { utimes } = await import("node:fs/promises");
  const now = new Date();
  await utimes(filePath, now, now);
}

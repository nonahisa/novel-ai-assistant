import { open, readdir, stat } from "node:fs/promises";
import * as path from "../core/paths";
import { environmentVariable, isWindowsHost } from "../core/runtime";
import {
  STRATA_LOG_HEAD_BYTES,
  STRATA_LOG_TAIL_BYTES,
  pickStrataLogFiles,
} from "../core/strataPortDiscovery";

/**
 * Strata のアプリの起動の記録を読む（Node 専用。設計書6.123の「繋ぎ先」）。
 *
 * **ブラウザ版から静的に読まない。** `node:fs` を読むので、呼ぶ側
 * （`ai/strataPortRecovery.ts`）が `canRunProcesses()` を確かめてから動的 import する（実装ルール7）。
 *
 * 読むのは `%LOCALAPPDATA%\Strata\logs` の `desktop-*.log` を、書き換えの新しい順に3つまで。
 * 各ファイルは**頭と末尾の 64KB ずつ**だけ読む（動いているアプリの記録は何千行にもなるが、
 * 港の行は起動直後に1回出るだけ。作者の PC で 648KB・12,628行の記録の7行目だった）。
 *
 * **中身は解釈しない。** 港を読むのは `core/strataPortDiscovery.ts`。
 * 鍵などが書かれていても、ここでは記録へ写さない（読んだ文字列を返すだけ）。
 */

export type StrataLogTexts =
  | { ok: true; texts: string[] }
  | { ok: false; reason: string };

/** 作者の PC の記録の置き場から読む。Windows 以外・置き場が無いときは「見つからない」 */
export async function readStrataDesktopLogs(): Promise<StrataLogTexts> {
  if (!isWindowsHost()) {
    return { ok: false, reason: "Windows 以外では Strata のアプリの記録の保存場所を特定できません。" };
  }
  const localAppData = environmentVariable("LOCALAPPDATA");
  if (!localAppData) {
    return { ok: false, reason: "LOCALAPPDATA が分かりません。" };
  }
  return readStrataLogsIn(path.join(localAppData, "Strata", "logs"));
}

/**
 * 指定のフォルダーの記録を読む（試験で一時フォルダーを渡すために分けた）。
 * 新しい順に並べた中身を返す。1つも読めなければ「見つからない」
 */
export async function readStrataLogsIn(folder: string): Promise<StrataLogTexts> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    return { ok: false, reason: `記録のフォルダーを読み込めません（${codeOf(error)}）。` };
  }

  const entries: { name: string; mtimeMs: number }[] = [];
  for (const name of names) {
    try {
      const info = await stat(path.join(folder, name));
      if (info.isFile()) entries.push({ name, mtimeMs: info.mtimeMs });
    } catch {
      // 読む間に消えた記録は飛ばす
    }
  }

  const picked = pickStrataLogFiles(entries);
  if (picked.length === 0) {
    return { ok: false, reason: "起動の記録（desktop-*.log）がありません。" };
  }

  const texts: string[] = [];
  for (const name of picked) {
    try {
      texts.push(await readHeadAndTail(path.join(folder, name)));
    } catch {
      // 読めない記録（書き込み中のロックなど）は飛ばし、ほかの記録で探す
    }
  }
  if (texts.length === 0) {
    return { ok: false, reason: "起動の記録を読み込めませんでした。" };
  }
  return { ok: true, texts };
}

/** 頭と末尾だけを読む。短ければ全部。間を飛ばしたところは改行でつなぐ（途中の行を混ぜない） */
async function readHeadAndTail(file: string): Promise<string> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size <= STRATA_LOG_HEAD_BYTES + STRATA_LOG_TAIL_BYTES) {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    }
    const head = Buffer.alloc(STRATA_LOG_HEAD_BYTES);
    const headRead = await handle.read(head, 0, STRATA_LOG_HEAD_BYTES, 0);
    const tail = Buffer.alloc(STRATA_LOG_TAIL_BYTES);
    const tailRead = await handle.read(tail, 0, STRATA_LOG_TAIL_BYTES, size - STRATA_LOG_TAIL_BYTES);
    /*
      **切れ目にかかった行は捨てる。** 頭の最後の行が港の途中で切れると
      （`http://127.0.0.1:4783` まで）、別の港として読めてしまう
    */
    const headText = head.subarray(0, headRead.bytesRead).toString("utf8");
    const tailText = tail.subarray(0, tailRead.bytesRead).toString("utf8");
    return `${headText.slice(0, headText.lastIndexOf("\n") + 1)}\n${tailText.slice(tailText.indexOf("\n") + 1)}`;
  } finally {
    await handle.close();
  }
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" ? code : "読めない";
}

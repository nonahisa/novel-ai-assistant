import * as vscode from "vscode";
import * as path from "./paths";
import { canWriteOnDisk, replaceFileIfStillSame } from "./atomicWrite";
import { sha256Bytes } from "./hash";
import { appendLinesBytes, endsMidLine } from "./jsonlAppend";
import { readLedgerBytes } from "./ledgerRead";

/**
 * 1行1件の台帳（編集履歴・提案・校閲中の印・指摘など）へ書く、**ただ1組の口**（設計書5.6）。
 *
 * 前は「全文を読む → 足す → 全文を書き戻す」だった。順番待ち（`ledgerQueue.ts`）は1つの窓の中だけに
 * 効くので、**読んでから書くまでの間に、別の窓や外部のAI（MCP）が足した行が消えた**（2026-12-25）。
 *
 * 順番待ちには載せない（呼び手が、読みから書きまでをまとめて `runSerialized` に通す）
 */

/** ほかのアプリが一瞬つかんでいるときに、書き直すまでの待ち */
const BUSY_DELAYS_MS: readonly number[] = [50, 200];
/** 読んでから置くまでに書き換えられたとき、読み直す回数 */
const CHANGED_RETRIES = 10;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const makeFolder = async (target: string): Promise<void> =>
  vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));

/**
 * 台帳の**末尾へ足す**。手元のディスクなら、読まずに末尾へ1回で書く（ほかの書き手の行に触れようが無い）。
 * ブラウザ版など、末尾へ足す口の無い場所では、今までどおり読んで書き戻す。
 *
 * @param text 足す行（改行で終わる形）。前の行が途中で切れていれば、改行から始める
 */
export async function appendToLedger(target: string, text: string): Promise<void> {
  if (text === "") return;
  await makeFolder(target);
  if (!canWriteOnDisk(target)) {
    await vscode.workspace.fs.writeFile(path.toUri(target), appendLinesBytes(await readLedgerBytes(target), text));
    return;
  }
  const { open } = await import("node:fs/promises");
  for (let attempt = 0; ; attempt++) {
    try {
      // `a+`：読めて、書くときは必ずその時点の末尾へ足される
      const file = await open(target, "a+");
      try {
        const { size } = await file.stat();
        const last = new Uint8Array(1);
        if (size > 0) await file.read(last, 0, 1, size - 1);
        const bytes = new TextEncoder().encode(`${size > 0 && endsMidLine(last) ? "\n" : ""}${text}`);
        // 1回で全部を渡す（`appendFile` は大きい中身を分けて書き、間に別の窓の行が割り込む）
        for (let at = 0; at < bytes.byteLength; ) at += (await file.write(bytes, at, bytes.byteLength - at)).bytesWritten;
      } finally {
        await file.close();
      }
      return;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if ((code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") || attempt >= BUSY_DELAYS_MS.length) {
        throw new Error(
          `記録のファイル（${path.basename(target)}）に保存できませんでした。前の記録は消えていません。` +
            `ほかのソフトで開いていれば閉じてから、もう一度お試しください（${error instanceof Error ? error.message : String(error)}）。`
        );
      }
      await wait(BUSY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * 台帳を、今の中身から作った中身へ替える（もう片方の行を混ぜる・期限切れを片づける）。
 *
 * **置く直前にもう一度照らし、変わっていれば読み直して作り直す。** 後ろへ足しただけなら、足す口を通す
 *
 * @param change 今の中身 → 新しい中身。`undefined` なら何も書かない。**何度も呼ばれる**
 * @returns 書いたか
 */
export async function updateLedger(target: string, change: (current: Uint8Array) => Uint8Array | undefined): Promise<boolean> {
  for (let attempt = 0; attempt < CHANGED_RETRIES; attempt++) {
    const current = await readLedgerBytes(target);
    const next = change(current);
    if (next === undefined) return false;
    // まだ無い台帳も、足すのと同じ
    if (!endsMidLine(current) && startsWith(next, current)) {
      await appendToLedger(target, new TextDecoder("utf-8", { ignoreBOM: true }).decode(next.subarray(current.byteLength)));
      return true;
    }
    const hash = sha256Bytes(current);
    const stillSame = async (): Promise<boolean> => sha256Bytes(await readLedgerBytes(target)) === hash;
    const placed = await replaceFileIfStillSame(target, next, stillSame);
    if (placed === "replaced") return true;
    if (placed === "not_staged") throw new Error(`記録のファイル（${path.basename(target)}）を保存できませんでした（ディスクの空き容量の不足など）。前の記録は消えていません。`);
    if (placed === "unavailable" && (await stillSame())) {
      await vscode.workspace.fs.writeFile(path.toUri(target), next);
      return true;
    }
  }
  throw new Error(`記録のファイル（${path.basename(target)}）が続けて書き換えられているため、保存を中止しました。少し待ってから、もう一度お試しください。`);
}

function startsWith(bytes: Uint8Array, head: Uint8Array): boolean {
  return bytes.byteLength >= head.byteLength && head.every((one, at) => bytes[at] === one);
}

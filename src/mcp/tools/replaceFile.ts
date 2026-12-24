import * as fs from "node:fs";
import * as nodePath from "node:path";
import { hashBytes } from "../../core/hash";
import { randomUuid } from "../../core/runtime";
import { latestRecovery, pruneRecoveries, recoveryPathFor } from "./recoveryFile";

/**
 * MCP（Node の別プロセス）が、在るファイルを新しい中身へ置き換える**ただ1つの口**（設計書5.4）。
 *
 * 製品の側（`core/textFile.ts` の `replaceBodyBytes`・`core/atomicWrite.ts` の `replaceFileIfStillSame`）と
 * 同じ手順。あちらは `vscode` を引くので import できない。
 *
 * 1. 新しい中身を、隣の一時ファイルへ書き切って照らす（空きが足りなければ、元に触れずに止まる）
 * 2. いまの中身を控えへ写す（いちばん新しい控えが同じ中身なら写さない）
 * 3. **置く直前にもう一度**、読んだときの中身のままかを照らす
 * 4. 1回の名前の変更で置き換える
 *
 * **消してから作り直さない。** その間に落ちる・書けないと、話や設定資料がその場所から無くなる
 * （2026-12-24 に再現。拡張機能の側は 1.31.1 で直り、ここだけ残っていた）。ほかのアプリが掴んでいて
 * 置き換えられないときも、消す道へは進まずに止める。
 */
export type ReplaceResult =
  | { ok: true; recoveryPath: string }
  | { ok: false; reason: "modified_externally" | "path_conflict"; detail?: string };

/** 置き換えを断られたときに待つ長さ。読み手の1回の読みは数ミリ秒で終わる（製品の `ONE_STEP_RETRY_MS`） */
const RETRY_MS = 500;
const RETRY_STEP_MS = 50;

export interface ReplaceOptions {
  /**
   * 古い控えを5世代に整えるか。本文だけ true。**設定資料の置き場は、拡張機能の側も控えを整理しない**ので、
   * ここで始めると、溜まっていた作者の前の版をまとめて消す（`core/atomicWrite.ts` の `replaceKeepingRecovery`）
   */
  pruneOldRecoveries: boolean;
}

export function replaceFileKeepingRecovery(
  target: string,
  bytes: Uint8Array,
  expectedHash: string,
  options: ReplaceOptions
): ReplaceResult {
  const stillSame = (): boolean => {
    try {
      return hashBytes(fs.readFileSync(target)) === expectedHash;
    } catch {
      return false; // 消された・動かされた。作り直すと、同じ話が2つになりうる
    }
  };

  const temporary = `${target}.novelai-mcp-${randomUuid()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { flag: "wx" });
    if (hashBytes(fs.readFileSync(temporary)) !== hashBytes(bytes)) throw new Error("最後まで書けていません");
  } catch (error) {
    removeQuietly(temporary);
    return stopped(`新しい内容を書けませんでした（ディスクの空きが足りないなど）。元のままです。${describe(error)}`);
  }

  let recovery: { path: string; fresh: boolean };
  try {
    recovery = keepRecovery(target, expectedHash);
  } catch (error) {
    removeQuietly(temporary);
    if (!stillSame()) return { ok: false, reason: "modified_externally" };
    return stopped(`回復先へコピーできませんでした。元のままです。${describe(error)}`);
  }

  for (let waited = 0; ; waited += RETRY_STEP_MS) {
    if (!stillSame()) {
      // 控えは残す。外で変わる前の、ただ1つの写しになりうる
      removeQuietly(temporary);
      return { ok: false, reason: "modified_externally" };
    }
    try {
      fs.renameSync(temporary, target);
      break;
    } catch (error) {
      // Windows は読み取り専用のファイルの上へ置けない。拡張機能の側は書けるので、合わせる
      if (allowWriting(target)) continue;
      if (waited < RETRY_MS) {
        pause(RETRY_STEP_MS);
        continue;
      }
      removeQuietly(temporary);
      // 元は照らしたまま。いま作った控えは同じ中身の写しなので、残すと前の控えを押し出す
      if (recovery.fresh) removeQuietly(recovery.path);
      return stopped(`ほかのアプリが開いているため、書き換えられませんでした。元のままです。${describe(error)}`);
    }
  }
  if (options.pruneOldRecoveries) pruneRecoveries(target, recovery.path);
  return { ok: true, recoveryPath: recovery.path };
}

/** いまの中身を控えへ写す。いちばん新しい控えが同じ中身なら、それを使う */
function keepRecovery(target: string, expectedHash: string): { path: string; fresh: boolean } {
  const latest = latestRecovery(target);
  if (latest !== undefined) {
    try {
      if (hashBytes(fs.readFileSync(latest)) === expectedHash) return { path: latest, fresh: false };
    } catch {
      // 読めない控えは当てにしない。写す
    }
  }
  const current = fs.readFileSync(target);
  if (hashBytes(current) !== expectedHash) throw new Error("読んだあとに書き換えられました");
  const recoveryPath = recoveryPathFor(target);
  fs.mkdirSync(nodePath.dirname(recoveryPath), { recursive: true });
  // `wx`＝在れば失敗
  fs.writeFileSync(recoveryPath, current, { flag: "wx" });
  if (hashBytes(fs.readFileSync(recoveryPath)) !== expectedHash) {
    removeQuietly(recoveryPath);
    throw new Error("控えを最後まで書けていません");
  }
  return { path: recoveryPath, fresh: true };
}

function stopped(detail: string): ReplaceResult {
  return { ok: false, reason: "path_conflict", detail };
}

function removeQuietly(path: string): void {
  try {
    fs.unlinkSync(path);
  } catch {
    // 自分で作った名前。片づけられなくても、元のファイルには触れていない
  }
}

/** 読み取り専用なら外す。外したときだけ true（もう一度置いてみる） */
function allowWriting(target: string): boolean {
  try {
    const mode = fs.statSync(target).mode;
    if ((mode & 0o200) !== 0) return false;
    fs.chmodSync(target, mode | 0o200);
    return (fs.statSync(target).mode & 0o200) !== 0;
  } catch {
    return false;
  }
}

/** 少し待つ。MCP の書き込みは同期で、ほかの頼みを受けていない */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function describe(error: unknown): string {
  return error instanceof Error ? `（${error.message}）` : "";
}

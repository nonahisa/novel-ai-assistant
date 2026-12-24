import { concatBytes } from "./concatBytes";

/**
 * 1行1件の台帳（提案・鍵・編集履歴の `.jsonl`）へ足す中身を作る、純粋な部分（設計書5.6）。
 *
 * **`vscode` に触らない。** 台帳へ書く口（`proposalStore.ts`・`fileLockStore.ts`・`editHistory.ts`）は
 * `vscode.workspace.fs` を使うので、モバイル版（core・models を取り込む）からは import できない。
 * 足す行の形と、今ある中身へのつなぎ方をここへ置き、両方が同じものを通す（写しを作らない）。
 *
 * 読み書き・鎖（`runSerialized`）・書いたあとの知らせは、書く口の側に残す。
 */

/**
 * 足す行の文字列。1件ずつ `JSON.stringify` し、どの行も改行で終える。
 * 0件なら空（改行だけの行を足して台帳に空行を作らない）
 */
export function jsonlText(records: readonly unknown[]): string {
  if (records.length === 0) return "";
  return records.map((record) => JSON.stringify(record)).join("\n") + "\n";
}

/**
 * 今ある中身が、行の途中で終わっているか（＝足す前に改行が要るか）。
 *
 * 前の書き込みが途中で切れる（電源・同期の途中・空き不足）と、最後の行に改行が無い。そのまま足すと、
 * 切れた行と新しい行がつながり、**いま足した1件まで読めなくなる**（2026-12-24）。
 */
export function endsMidLine(existing: Uint8Array): boolean {
  return existing.byteLength > 0 && existing[existing.byteLength - 1] !== 0x0a;
}

/**
 * 今ある中身のうしろへ、足す字（改行で終わる形）をつないだ中身。行の途中で終わっていれば改行から始める。
 *
 * **今ある中身はバイトのまま残す**（文字へ読み直さない。読み直すと先頭の BOM などが落ち、
 * 足すだけのつもりが前の行まで書き換わる）。切れた行も消さない（読む側が読み飛ばす）。
 */
export function appendLinesBytes(existing: Uint8Array, text: string): Uint8Array {
  if (text === "") return existing;
  return concatBytes(existing, new TextEncoder().encode(`${endsMidLine(existing) ? "\n" : ""}${text}`));
}

/** 今ある中身のうしろへ、1行1件の JSON をつないだ中身 */
export function appendJsonlBytes(existing: Uint8Array, records: readonly unknown[]): Uint8Array {
  return appendLinesBytes(existing, jsonlText(records));
}

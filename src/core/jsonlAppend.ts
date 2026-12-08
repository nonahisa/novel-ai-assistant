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
 * 今ある中身のうしろへ、足す行をつないだ中身。
 *
 * **今ある中身はバイトのまま残す**（文字へ読み直さない。読み直すと先頭の BOM などが落ち、
 * 足すだけのつもりが前の行まで書き換わる）。今ある中身が改行で終わっていなくても補わない
 * （提案・鍵・編集履歴の1件の書き足しは、もとからこの作り）。
 */
export function appendJsonlBytes(existing: Uint8Array, records: readonly unknown[]): Uint8Array {
  const added = new TextEncoder().encode(jsonlText(records));
  const merged = new Uint8Array(existing.byteLength + added.byteLength);
  merged.set(existing, 0);
  merged.set(added, existing.byteLength);
  return merged;
}

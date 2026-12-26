import * as vscode from "vscode";
import * as path from "./paths";
import { concatBytes } from "./concatBytes";
import { readBytesIfExists } from "./ledgerRead";
import { workLog } from "./logger";

/**
 * 作者が読む記録（相談の `chat.md`・送信量の `usage.md`）へ、1件ずつ書き足す。
 *
 * 2つとも「今ある中身を読む → 足す → 全部を書く」を写しで持っており、**読みが1回失敗しただけで、
 * それまでの記録が見出しと新しい1件だけになっていた**（2026-12-24 に再現）。ここに1つ置く。
 *
 * - **無いと分かったときだけ、見出しから始める**（`readBytesIfExists`）
 * - 読めなければ書かずに控え、次に足すときに一緒に書く（操作のログ〈`logger.ts`〉と同じ）
 * - 失敗しても呼び手（相談・抽出）は止めない。書けなかったことは操作のログへ、続けて何度もは残さない
 */
export interface ReadableLog {
  append(entry: { target: string; workFolder: string; header: string; text: string }): void;
  /** 書き終わるのを待つ（試験のため） */
  settled(): Promise<void>;
}

/** 書けずに控えておく件数の上限（書き先ごと）。読めないままなら、古いほうから捨てる */
const MAX_KEPT_ENTRIES = 100;

export function createReadableLog(options: { label: string; maxBytes: number }): ReadableLog {
  /** 書き込みは順番に行う。並行して呼ばれると、読んでから書くまでに相手の1件を落とす */
  let queue: Promise<void> = Promise.resolve();
  const kept = new Map<string, string[]>();
  const told = new Set<string>();

  const write = async (target: string, header: string, entries: readonly string[]): Promise<void> => {
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    const encoder = new TextEncoder();
    const existing = (await readBytesIfExists(target)) ?? encoder.encode(header);
    const addition = encoder.encode(entries.join(""));
    // 上限を超えたら、見出しを作り直して直近のぶんだけ残す（途中で切ると、表や1件の途中から始まる）
    const merged =
      existing.byteLength + addition.byteLength > options.maxBytes
        ? concatBytes(encoder.encode(header), addition)
        : concatBytes(existing, addition);
    await vscode.workspace.fs.writeFile(path.toUri(target), merged);
  };

  return {
    append({ target, workFolder, header, text }) {
      queue = queue.then(async () => {
        const entries = [...(kept.get(target) ?? []), text];
        try {
          await write(target, header, entries);
          kept.delete(target);
          told.delete(target);
        } catch (error) {
          kept.set(target, entries.slice(-MAX_KEPT_ENTRIES));
          if (told.has(target)) return;
          told.add(target);
          workLog(workFolder).failure(`${options.label}を書けなかった（次に足すときに一緒に書く）`, {
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
        // 控えるほうまで失敗しても、列を止めない。止まると、以後の記録が全部、知らせなく書かれなくなる
      }).catch(() => undefined);
    },
    settled: () => queue,
  };
}

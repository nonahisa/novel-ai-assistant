import * as fs from "node:fs";

/** 読み直すまでの待ち（製品の `core/ledgerRead.ts` と同じ）。一瞬つかまれているだけなら、これで通る */
const RETRY_DELAYS_MS: readonly number[] = [50, 200];

/**
 * MCP（Node の別プロセス）が、**書く前に**今の中身を読む口。**無いと分かったときだけ undefined**、
 * ほかの失敗は、少し待って読み直しても続けば投げる。
 *
 * 製品の `core/ledgerRead.ts` の `readBytesIfExists` と同じ決まり（あちらは `vscode` を引くので
 * import できない）。読めないのを「無い」と読むと、台帳を新しい1件だけで上書きし、校閲中の話の
 * 本文を書き換える。
 */
export function readBytesIfExists(target: string): Uint8Array | undefined {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fs.readFileSync(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      if (attempt >= RETRY_DELAYS_MS.length) throw error;
      // MCP の書き込みは同期で、ほかの頼みを受けていない（`replaceFile.ts` と同じ待ち方）
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAYS_MS[attempt]);
    }
  }
}

import type { GitCommandResult } from "../../../src/core/git";

/**
 * 食い違いの確かめ（`pullFastForwardAutostash` のあとと、`commitAll` の直前。2026-12-23）で
 * 走る読むだけの命令。作り物の git に「食い違いは無い」と答えさせ、命令の並びにも数えない。
 *
 * **食い違ったときの動きは、本物の git で見る**（`features/gitSyncRealConflict.test.ts`）。
 * 終了コードを作り物で決めていたために、本物と違う形のまま試験が通っていた。
 */
export function noConflictAnswer(args: readonly string[]): GitCommandResult | undefined {
  const line = args.join(" ");
  return line === "ls-files -u -z" || line === "diff --name-only --diff-filter=U -z"
    ? { code: 0, stdout: "", stderr: "" }
    : undefined;
}

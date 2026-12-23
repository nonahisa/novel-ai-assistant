import type { GitCommandResult } from "../../../src/core/git";

/**
 * 記録・送信の前の確かめで走る、読むだけの命令。作り物の git に「食い違いも、消えた物も無い」と答えさせ、
 * 命令の並びにも数えない。
 *
 * - 食い違い：`pullFastForwardAutostash` のあとと、`commitAll` の直前（2026-12-23）
 * - 消えた物：`commitAll` の前後と、送信の前（`core/recordGuard.ts`。2026-12-24）
 *
 * **食い違ったとき・消えたときの動きは、本物の git で見る**（`features/gitSyncRealConflict.test.ts`・
 * `core/recordGuardRealGit.test.ts`・`features/massDeleteRealGit.test.ts`）。終了コードを作り物で決めていたために、
 * 本物と違う形のまま試験が通っていた。
 */
const NOTHING_FOUND = new Set([
  "ls-files -u -z",
  "diff --name-only --diff-filter=U -z",
  "ls-files --deleted --full-name -z -- :/",
  "diff --name-status -M -z --cached",
  "diff --name-status -M -z @{u}...HEAD",
]);

export function noConflictAnswer(args: readonly string[]): GitCommandResult | undefined {
  return NOTHING_FOUND.has(args.join(" ")) ? { code: 0, stdout: "", stderr: "" } : undefined;
}

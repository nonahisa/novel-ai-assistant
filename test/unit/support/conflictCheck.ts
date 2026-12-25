import type { GitCommandResult } from "../../../src/core/git";

/** 作り物の git が答える、GitHub 側の先頭の記録 */
export const FAKE_UPSTREAM = "0123456789abcdef0123456789abcdef01234567";

/** 消えた物の確かめ */
const NOTHING_GONE = new Set([
  "ls-files --deleted --full-name -z -- :/",
  "-c diff.relative=false diff --name-status -M -z --cached",
  "-c diff.relative=false diff --name-status -M -z @{u}...HEAD",
  // 印の組が増えた話は無い（`findNewMarkers`。`features/recordMarkersRealGit.test.ts` が本物の git で見る）
  "-c diff.relative=false diff --name-status -M -z --cached --no-textconv -G^<<<<<<<+ ",
]);

/**
 * 記録・取り込み・送信の前の確かめで走る、読むだけの命令。作り物の git に「GitHub で変わったファイルと手元の直しは
 * 重なっていない・食い違ったままのファイルは無い・消えた物は無い」と答えさせ、命令の並びにも数えない。
 *
 * - 重なり・食い違い：記録の前の取り込みと、`commitAll` の直前（設計書5.5.18 ①）
 * - 消えた物：`commitAll` の前後と、送信の前（設計書5.5.22。`core/recordGuard.ts`）
 *
 * **重なったとき・食い違ったとき・消えたときの動きは、本物の git で見る**（`features/syncOverlapRealGit.test.ts`・
 * `features/gitSyncRealConflict.test.ts`・`features/massDeleteRealGit.test.ts`・`features/massDeleteOverlap.test.ts`）。
 * 終了コードを作り物で決めていたために、本物と違う形のまま試験が通っていた。
 */
export function noConflictAnswer(args: readonly string[]): GitCommandResult | undefined {
  const ok = (stdout: string): GitCommandResult => ({ code: 0, stdout, stderr: "" });
  const line = args.join(" ");
  if (/^rev-parse -q --verify \S+\^\{commit\}$/.test(line)) return ok(`${FAKE_UPSTREAM}\n`);
  // 合流の結果の形（`core/ignoredCollisions.ts`）。下の diff-tree が「何も届かない」と答える
  if (line.startsWith("merge-tree --write-tree --no-messages -z HEAD ")) return ok(`${FAKE_UPSTREAM}\0`);
  // 前のバージョンに取り残された書きかけは無い（`core/strandedAutostash.ts`）
  if (line === "rev-parse -q --verify MERGE_AUTOSTASH") return { code: 1, stdout: "", stderr: "" };
  if (args[0] === "stash" && args[1] === "list") return ok("");
  if (args[0] === "diff-tree") return ok("");
  if (NOTHING_GONE.has(line)) return ok("");
  if (line === READ_UNMERGED || line === "diff --name-only --diff-filter=U -z") return ok("");
  return undefined;
}

/** 食い違ったままのファイルを訊く命令（`readUnmergedFiles`） */
export const READ_UNMERGED = "ls-files -u -z --full-name -- :/";

/** 記録の前の早送り（`fastForwardKeepingEdits` の3つ目の手） */
export function isFastForward(args: readonly string[]): boolean {
  return args.includes("merge") && args.includes("--ff-only");
}

/** 記録・取り込み・送信の順番を見るための名前。記録の前の早送りも「取り込み」に数える */
export function syncStepOf(args: readonly string[]): "commit" | "pull" | "push" | undefined {
  if (isFastForward(args)) return "pull";
  return args[0] === "commit" || args[0] === "pull" || args[0] === "push" ? args[0] : undefined;
}

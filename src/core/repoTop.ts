import type { GitCommandRunner } from "./git";

const TIMEOUT_MS = 30_000;

/**
 * 置き場の根。読めなければ渡された場所のまま。
 *
 * `git.ts` が使うので、ここは `vscode` を読まないままにする（画面の自動テストと、外から呼ぶ束は `vscode` の無い所で
 * `git.ts` を読む）
 */
export async function readRepoTop(cwd: string, run: GitCommandRunner): Promise<string> {
  const top = await run(["rev-parse", "--show-toplevel"], cwd, TIMEOUT_MS);
  return top.code === 0 && top.stdout.trim() !== "" ? top.stdout.trim() : cwd;
}

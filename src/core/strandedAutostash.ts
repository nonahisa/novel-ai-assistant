import type { GitCommandRunner } from "./git";

/**
 * 前のバージョンの取り込み（`git pull --autostash`）がプロセスごと止まり、書きかけが `.git/MERGE_AUTOSTASH` だけに
 * 取り残された置き場を、安全な形へ移す（設計書5.5.18 ①。2026-12-24）。
 *
 * いまの取り込みは退避をしないので、新しくは作られない。だが残っていると、**git は次の早送りや、ただの記録
 * （commit）のあとに、それを勝手に原稿へ当て直す。** 食い違えば競合の印が入る（git 2.51 で再現）。
 */

const TIMEOUT_MS = 15_000;

/** 移した書きかけ */
export interface StrandedAutostash {
  /** 退避の中身と、いまの原稿が違うファイル（置き場の根からの道） */
  files: string[];
}

/**
 * 取り残された書きかけがあれば、**退避（スタッシュ）の一覧へ移す**。原稿・索引・履歴は変えない。無ければ undefined。
 *
 * 合流の途中（`MERGE_HEAD` がある）では触らない——作者が自分で始めた合流の退避は、git が終わりに戻すもの。
 */
export async function parkStrandedAutostash(
  cwd: string,
  run: GitCommandRunner
): Promise<StrandedAutostash | undefined> {
  const kept = await run(["rev-parse", "-q", "--verify", "MERGE_AUTOSTASH"], cwd, TIMEOUT_MS);
  const id = kept.stdout.trim();
  if (kept.code !== 0 || id === "") return undefined;
  const merging = await run(["rev-parse", "-q", "--verify", "MERGE_HEAD"], cwd, TIMEOUT_MS);
  if (merging.code !== 1) return undefined;

  const names = async (args: string[]): Promise<string[]> => {
    const listed = await run(["diff", "--name-only", "-z", ...args], cwd, TIMEOUT_MS);
    return listed.code === 0 ? listed.stdout.split("\0").filter((one) => one !== "") : [];
  };
  // 退避に入っている直しのうち、いまの原稿にもう同じ中身があるものは知らせない
  const differs = new Set(await names([id]));
  const files = (await names([`${id}^1`, id])).filter((one) => differs.has(one));

  const parked = await run(["merge", "--quit"], cwd, TIMEOUT_MS);
  return parked.code === 0 ? { files } : undefined;
}

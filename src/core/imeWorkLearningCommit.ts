import { WORKTREE_WRITE_TIMEOUT_MS, LEDGER_MAX_OUTPUT, settleLearningFiles, type GitCommandRunner } from "./git";
import { isLearningPath, learningDeviceOf } from "./imeWorkLearningPaths";

/**
 * 学習した文字変換の記録を、**原稿の記録と分けて** GitHub へ運ぶ git の手順（設計書5.5.23）。
 *
 * **送信が通ったあとの先頭（`@{u}`）のすぐ後ろに、学習だけの記録を1つ組んで送る。** 原稿の記録に混ぜると、
 * 記録したあと送れずに時間が空き、その間に公開した・ほかの人を招待したとき、履歴を書き換えずには学習だけを
 * 外せない。この形なら、組んだ記録は送れるまでどのブランチにも載らず、送れなければ捨てられる。
 * 作業の木・いつもの索引・原稿の記録には触らない。
 */

const LOCAL = 15_000;
/** 送信の上限。原稿の送信（`git.ts` の push）と同じ */
const PUSH = 30_000;
const NUL = String.fromCharCode(0);

/** 足す（`text`）か、消す（`undefined`）か。道は置き場の根から */
export type LearningEdit = { path: string; text: string | undefined };

export type LearningPublish =
  | { kind: "pushed"; commit: string }
  /** 中身が同じ・`allow` が断った。何も送っていない */
  | { kind: "unchanged" | "refused" }
  | { kind: "failed"; detail: string };

export interface PublishOptions {
  message: string;
  /** 使い終わった一時の索引を消す口 */
  removeFile: (absolutePath: string) => Promise<void>;
  /** 組み終わって、**送る直前**に訊く。偽なら送らない */
  allow?: () => Promise<boolean>;
}

interface Upstream {
  base: string;
  remote: string;
  branch: string;
}

/** いまのブランチの送り先。読めなければ undefined */
export async function readUpstream(root: string, run: GitCommandRunner): Promise<Upstream | undefined> {
  const line = async (...args: string[]): Promise<string> => {
    const result = await run(args, root, LOCAL);
    return result.code === 0 ? result.stdout.trim() : "";
  };
  const name = await line("symbolic-ref", "--quiet", "--short", "HEAD");
  if (!name) return undefined;
  const remote = await line("config", `branch.${name}.remote`);
  const branch = await line("config", `branch.${name}.merge`);
  const base = await line("rev-parse", "-q", "--verify", "@{upstream}^{commit}");
  return remote && remote !== "." && branch.startsWith("refs/heads/") && base ? { remote, branch, base } : undefined;
}

/** 送り先の URL の全部（読む側と送る側）。1つでも違う所を指していれば、送る先を確かめたことにならない */
export async function readRemoteUrls(root: string, remote: string, run: GitCommandRunner): Promise<string[]> {
  const fetched = await run(["remote", "get-url", "--all", remote], root, LOCAL);
  const pushed = await run(["remote", "get-url", "--push", "--all", remote], root, LOCAL);
  if (fetched.code !== 0 || pushed.code !== 0) return [];
  return [...new Set(`${fetched.stdout}\n${pushed.stdout}`.split(/\r?\n/).map((one) => one.trim()).filter(Boolean))];
}

/** その記録に在る学習の記録（置き場の根からの道と、中身の番号）。読めなければ投げる */
export async function listLearningFiles(
  root: string,
  ref: string,
  run: GitCommandRunner
): Promise<{ path: string; oid: string; device: string }[]> {
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", ref], root, LOCAL, { maxOutput: LEDGER_MAX_OUTPUT });
  if (listed.code !== 0) throw new Error(`学習の記録の一覧を読めませんでした: ${listed.stderr.trim()}`);
  return listed.stdout.split(NUL).flatMap((row) => {
    const [info = "", path = ""] = row.split("\t");
    const [mode = "", type, oid = ""] = info.split(" ");
    if (type !== "blob" || !mode.startsWith("100") || !isLearningPath(path)) return [];
    const device = learningDeviceOf(path.slice(path.lastIndexOf("/") + 1));
    return device ? [{ path, oid, device }] : [];
  });
}

/** 組んで送る。**投げない** */
export async function publishLearning(
  root: string,
  edits: readonly LearningEdit[],
  run: GitCommandRunner,
  options: PublishOptions
): Promise<LearningPublish> {
  // 渡された道が学習の記録でなければ、何もしない（原稿をこの道で送らない）
  if (edits.length === 0 || edits.some((edit) => !isLearningPath(edit.path))) return { kind: "unchanged" };
  let indexFile: string | undefined;
  const must = async (args: string[], extra: { input?: string } = {}): Promise<string> => {
    const result = await run(args, root, WORKTREE_WRITE_TIMEOUT_MS, { ...extra, ...(indexFile ? { indexFile } : {}) });
    if (result.code !== 0) throw new Error(`git ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
    return result.stdout.trim();
  };
  try {
    const upstream = await readUpstream(root, run);
    if (!upstream) return { kind: "failed", detail: "送り先のブランチが分かりません" };
    const rows: string[] = [];
    for (const { path, text } of edits) {
      // 道を渡さないので、改行の自動変換などは通らない。エンジンの書いた字のまま入る
      const oid = text === undefined ? "0".repeat(upstream.base.length) : await must(["hash-object", "-w", "--stdin"], { input: text });
      rows.push(`${text === undefined ? "0" : "100644"} ${oid}\t${path}${NUL}`);
    }
    const gitDir = await must(["rev-parse", "--absolute-git-dir"]);
    indexFile = `${gitDir}/novelai-learning-index-${Date.now()}`;
    await must(["read-tree", upstream.base]);
    await must(["update-index", "-z", "--index-info"], { input: rows.join("") });
    const tree = await must(["write-tree"]);
    if (tree === (await must(["rev-parse", `${upstream.base}^{tree}`]))) return { kind: "unchanged" };
    const commit = await must(["commit-tree", tree, "-p", upstream.base, "-m", options.message]);
    if (options.allow && !(await options.allow())) return { kind: "refused" };
    // 押し付けない。その間にもう1台が送っていれば断られ、次の送信で組み直す
    const sent = await run(["push", "-q", upstream.remote, `${commit}:${upstream.branch}`], root, PUSH);
    if (sent.code !== 0) return { kind: "failed", detail: (sent.stderr || sent.stdout).trim() };
    await followPublished(root, upstream.base, commit, run);
    return { kind: "pushed", commit };
  } catch (error) {
    return { kind: "failed", detail: error instanceof Error ? error.message : String(error) };
  } finally {
    if (indexFile) {
      await options.removeFile(indexFile).catch(() => undefined);
      await options.removeFile(`${indexFile}.lock`).catch(() => undefined);
    }
  }
}

/**
 * 送れた記録へ、手元を早送りする。**手元の先頭が送る前のままのときだけ**（間に記録が増えていれば、次の同期が
 * 合わせる）。変わるのは学習の記録だけなので、書きかけの原稿には当たらない。できなくても、次の同期が取り込む
 */
async function followPublished(root: string, base: string, commit: string, run: GitCommandRunner): Promise<void> {
  const head = await run(["rev-parse", "HEAD"], root, LOCAL);
  if (head.stdout.trim() !== base) return;
  await settleLearningFiles(root, run);
  await run(["-c", "merge.autoStash=false", "merge", "-q", "--ff-only", commit], root, WORKTREE_WRITE_TIMEOUT_MS);
}

/** `.gitignore` で外してある道か（外してあるなら、作者の決めのとおり送らない） */
export async function isLearningIgnored(root: string, path: string, run: GitCommandRunner): Promise<boolean> {
  return (await run(["check-ignore", "-q", "--no-index", "--", path], root, LOCAL)).code !== 1;
}


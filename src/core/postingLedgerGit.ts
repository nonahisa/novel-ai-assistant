import { runGit, type GitCommandRunner } from "./git";
import { canMergePosting, mergePostingLedgers, needsStoryMerge, samePostingLedger, type PostingTexts, type PostingTrees } from "./postingLedgerMerge";
import { isPostingLedgerPath } from "./postingStoryShift";

/**
 * 投稿の記録を、話の並びに合わせて合わせる仕事を、git の合流へつなぐ（設計書5.5.18）。
 *
 * **残す文が全部決まったあと、記録の直前に1回だけ決める。** 印がどの話の物かは、合わせ終わった話の並びが
 * 決まらないと言えない。食い違った記録も、git が行で黙って合わせた記録も、ここで同じ決まりを通す
 */
export interface PostingJob {
  /** 置き場の根からの道 */
  file: string;
  /** 作品のフォルダー（置き場の根からの道。`/` で終わる。根なら空） */
  prefix: string;
  texts: PostingTexts;
  trees: Omit<PostingTrees, "merged">;
}

const TIMEOUT_MS = 30_000;

/** 1行「権限 種類 番号<タブ>道」（`ls-tree`）と「権限 番号 版<タブ>道」（`ls-files -s`）を読む */
function readTree(stdout: string, oidAt: number): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of stdout.split("\u0000")) {
    const tab = line.indexOf("\t");
    const oid = line.slice(0, Math.max(tab, 0)).split(" ")[oidAt];
    if (tab > 0 && oid) files.set(line.slice(tab + 1), oid);
  }
  return files;
}

async function treeOf(root: string, revision: string, run: GitCommandRunner): Promise<Map<string, string> | undefined> {
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", revision], root, TIMEOUT_MS);
  return listed.code === 0 ? readTree(listed.stdout, 2) : undefined;
}

/** 台帳から上へたどって、作品の設定が在る所。無ければ、台帳の2つ上（`設定/投稿状態.json`） */
function workPrefix(file: string, trees: ReadonlyArray<ReadonlyMap<string, string>>): string {
  const parts = file.split("/").slice(0, -1);
  const at = (count: number): string => parts.slice(0, count).map((part) => `${part}/`).join("");
  for (let count = parts.length; count >= 0; count--) {
    if (trees.some((tree) => tree.has(`${at(count)}.aiwriter/config.json`))) return at(count);
  }
  return at(Math.max(parts.length - 1, 0));
}

const inWork = (tree: ReadonlyMap<string, string>, prefix: string): Map<string, string> =>
  new Map([...tree].filter(([name]) => name.startsWith(prefix)).map(([name, oid]) => [name.slice(prefix.length).normalize("NFC"), oid]));

/**
 * この合流で、話の並びに合わせて決める投稿の記録。無ければ空。**何も書かない。**
 *
 * 調べられなければ undefined（呼ぶ側は合流をやめる。黙って git の合わせたままにすると、印が別の話に付く）
 */
export async function planPostings(
  root: string,
  incoming: string,
  run: GitCommandRunner = runGit
): Promise<PostingJob[] | undefined> {
  const [head, theirs] = [await treeOf(root, "HEAD", run), await treeOf(root, incoming, run)];
  if (!head || !theirs) return undefined;
  const ledgers = [...head.keys()].filter((file) => isPostingLedgerPath(file) && theirs.has(file));
  if (ledgers.length === 0) return [];
  const split = await run(["merge-base", "HEAD", incoming], root, TIMEOUT_MS);
  // 1 は、共通の記録が無い（別々に作った置き場）
  if (split.code !== 0 && split.code !== 1) return undefined;
  const from = split.stdout.trim().split("\n")[0] ?? "";
  const base = from === "" ? new Map<string, string>() : await treeOf(root, from, run);
  if (!base) return undefined;

  const read = async (oid: string): Promise<string | undefined> => {
    const shown = await run(["cat-file", "blob", oid], root, TIMEOUT_MS);
    return shown.code === 0 ? shown.stdout : undefined;
  };
  const jobs: PostingJob[] = [];
  for (const file of ledgers) {
    const [baseOid, oursOid, theirsOid] = [base.get(file), head.get(file) as string, theirs.get(file) as string];
    // どちらの PC でも、記録が変わっていない
    if (oursOid === theirsOid && oursOid === baseOid) continue;
    const [baseText, ours, theirsText] = [baseOid === undefined ? undefined : await read(baseOid), await read(oursOid), await read(theirsOid)];
    if (ours === undefined || theirsText === undefined || (baseOid !== undefined && baseText === undefined)) return undefined;
    const prefix = workPrefix(file, [head, theirs]);
    const texts: PostingTexts = {
      path: file.slice(prefix.length),
      ...(baseText === undefined ? {} : { base: baseText }),
      ours,
      theirs: theirsText,
    };
    const trees = { base: inWork(base, prefix), ours: inWork(head, prefix), theirs: inWork(theirs, prefix), read };
    if (needsStoryMerge(texts, trees) && canMergePosting(texts)) jobs.push({ file, prefix, texts, trees });
  }
  return jobs;
}

/** 決めた結果。`failed` は、合わせられずに止まった記録 */
export interface PostingSettlement {
  /** 書き直した記録 */
  changed: string[];
  failed?: string;
}

/**
 * 残す文が全部決まったあとに呼ぶ。合わせた記録を置いて、索引に入れる（`place`）
 *
 * @param sideFiles 「両方とも残す」で作った、まだ索引に入っていない話
 */
export async function settlePostings(
  root: string,
  jobs: readonly PostingJob[],
  options: {
    sideFiles?: readonly string[];
    /** いま置いてある記録（読めなければ undefined） */
    current: (file: string) => Promise<string | undefined>;
    place: (file: string, text: string) => Promise<boolean>;
  },
  run: GitCommandRunner = runGit
): Promise<PostingSettlement> {
  const changed: string[] = [];
  if (jobs.length === 0) return { changed };
  const listed = await run(["ls-files", "-s", "-z", "--full-name", "--", ":/"], root, TIMEOUT_MS);
  if (listed.code !== 0) return { changed, failed: jobs[0].file };
  const waiting = new Set((await unmergedOf(root, run)) ?? jobs.map((job) => job.file));
  const merged = readTree(listed.stdout, 1);
  for (const file of options.sideFiles ?? []) {
    const hashed = await run(["hash-object", "--", file], root, TIMEOUT_MS);
    if (hashed.code !== 0) return { changed, failed: jobs[0].file };
    merged.set(file, hashed.stdout.trim());
  }
  for (const job of jobs) {
    // 食い違ったままの記録には印の行が入っていて、読めない
    const now = waiting.has(job.file) ? undefined : await options.current(job.file);
    const texts = now === undefined ? job.texts : { ...job.texts, now };
    const text = await mergePostingLedgers(texts, { ...job.trees, merged: inWork(merged, job.prefix) });
    if (text === undefined) return { changed, failed: job.file };
    if (now !== undefined && samePostingLedger(now, text)) continue;
    if (!(await options.place(job.file, text))) return { changed, failed: job.file };
    changed.push(job.file);
  }
  return { changed };
}

async function unmergedOf(root: string, run: GitCommandRunner): Promise<string[] | undefined> {
  const listed = await run(["diff", "--name-only", "--diff-filter=U", "--no-relative", "-z"], root, TIMEOUT_MS);
  return listed.code === 0 ? listed.stdout.split("\u0000").filter((name) => name !== "") : undefined;
}

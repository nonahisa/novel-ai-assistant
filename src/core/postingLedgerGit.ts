import { runGit, type GitCommandRunner } from "./git";
import { canMergePosting, EMPTY_POSTING_TEXT, mergePostingLedgers, needsStoryMerge, samePostingLedger, type PostingTexts, type PostingTrees } from "./postingLedgerMerge";
import { isPostingLedgerPath, workFolderOf } from "./postingStoryShift";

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

/** 受け取る上限。並びの一覧（数万ファイル）と、全話を1つにまとめた文が、既定の4MBを越える */
const MAX_OUTPUT = 32 * 1024 * 1024;

/** 同時に起こす git の数。話の多い作品で、何百も一度に起こさない */
const READING = 8;

function limited<T, R>(most: number, work: (input: T) => Promise<R>): (input: T) => Promise<R> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (input) => {
    if (running >= most) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await work(input);
    } finally {
      const next = waiting.shift();
      // 空きは、待っている次の1つへそのまま渡す
      if (next) next();
      else running--;
    }
  };
}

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
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", revision], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  return listed.code === 0 ? readTree(listed.stdout, 2) : undefined;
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
  const ledgers = [...new Set([...head.keys(), ...theirs.keys()])].filter(isPostingLedgerPath);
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
  const stories = new Map<string, Promise<string>>();
  const fetchStory = limited(READING, async (oid: string): Promise<string> => {
    const shown = await run(["cat-file", "blob", oid], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT, asManuscript: true });
    if (shown.code === 0) return shown.stdout;
    // 大きすぎて受け取れない物は、何度やり直しても同じ。話ではないとみて、中身の無い物として比べない
    const size = await run(["cat-file", "-s", oid], root, TIMEOUT_MS);
    if (size.code === 0 && Number(size.stdout.trim()) > MAX_OUTPUT) return "";
    throw new Error(`git から内容を読み込めませんでした（${oid}）`);
  });
  // 同じ中身を何度も訊かない（話の多い作品で、比べる口ごとに読み直すと git を何千回も起こす）
  const readStory = (oid: string): Promise<string> => {
    const made = stories.get(oid) ?? fetchStory(oid);
    stories.set(oid, made);
    return made;
  };
  const jobs: PostingJob[] = [];
  for (const file of ledgers) {
    const [baseOid, oursOid, theirsOid] = [base.get(file), head.get(file), theirs.get(file)];
    // 片方で記録のファイルごと消した
    if (baseOid !== undefined && (oursOid === undefined || theirsOid === undefined)) continue;
    // どちらの PC でも、記録が変わっていない
    if (oursOid === theirsOid && oursOid === baseOid) continue;
    const [baseText, ours, theirsText] = [
      baseOid === undefined ? undefined : await read(baseOid),
      // 片方の PC が初めて記録した。もう片方は、まだ何も記録していない
      oursOid === undefined ? EMPTY_POSTING_TEXT : await read(oursOid),
      theirsOid === undefined ? EMPTY_POSTING_TEXT : await read(theirsOid),
    ];
    if (ours === undefined || theirsText === undefined || (baseOid !== undefined && baseText === undefined)) return undefined;
    const prefix = workFolderOf(file, (name) => head.has(name) || theirs.has(name));
    const texts: PostingTexts = {
      path: file.slice(prefix.length),
      ...(baseText === undefined ? {} : { base: baseText }),
      ours,
      theirs: theirsText,
    };
    const trees = { base: inWork(base, prefix), ours: inWork(head, prefix), theirs: inWork(theirs, prefix), read: readStory };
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
    /** 索引でなく、いま作業中のファイルの並びで見る（このあと `add -A` で全部を記録する道） */
    workingTree?: boolean;
    /** いま置いてある記録（読めなければ undefined） */
    current: (file: string) => Promise<string | undefined>;
    place: (file: string, text: string) => Promise<boolean>;
  },
  run: GitCommandRunner = runGit
): Promise<PostingSettlement> {
  const changed: string[] = [];
  if (jobs.length === 0) return { changed };
  const listed = await run(["ls-files", "-s", "-z", "--full-name", "--", ":/"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (listed.code !== 0) return { changed, failed: jobs[0].file };
  const waiting = new Set((await unmergedOf(root, run)) ?? jobs.map((job) => job.file));
  const merged = readTree(listed.stdout, 1);
  const fresh = [...(options.sideFiles ?? [])];
  const made = new Map<string, string>();
  if (options.workingTree) {
    const touched = await run(["ls-files", "-m", "-d", "-o", "--exclude-standard", "--full-name", "-z", "--", ":/"], root, TIMEOUT_MS);
    const gone = await run(["ls-files", "-d", "--full-name", "-z", "--", ":/"], root, TIMEOUT_MS);
    if (touched.code !== 0 || gone.code !== 0) return { changed, failed: jobs[0].file };
    const removed = new Set(gone.stdout.split("\u0000").filter((name) => name !== ""));
    for (const file of removed) merged.delete(file);
    const names = new Set(touched.stdout.split("\u0000").filter((name) => name !== "" && !removed.has(name)));
    fresh.push(...[...names].filter((name) => /\.(txt|md)$/i.test(name)));
  }
  for (const file of fresh) {
    // まだ索引に無い中身も読めるように、置き場へも書く（記録するときに git がどのみち書くもの）
    const hashed = await run(["hash-object", "-w", "--", file], root, TIMEOUT_MS);
    if (hashed.code !== 0) return { changed, failed: jobs[0].file };
    made.set(file, hashed.stdout.trim());
  }
  for (const [file, oid] of made) merged.set(file, oid);
  for (const job of jobs) {
    // 食い違ったままの記録には印の行が入っていて、読めない
    const now = waiting.has(job.file) ? undefined : await options.current(job.file);
    const texts = now === undefined ? job.texts : { ...job.texts, now };
    let text: string | undefined;
    try {
      text = await mergePostingLedgers(texts, { ...job.trees, merged: inWork(merged, job.prefix) });
    } catch {
      // 話の中身を読めなかった。分からないまま合わせると、正しい印が消えたまま送られる
      return { changed, failed: job.file };
    }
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

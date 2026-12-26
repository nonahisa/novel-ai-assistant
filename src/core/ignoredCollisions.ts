import { lstat, readdir } from "node:fs/promises";
import type { GitCommandResult, GitCommandRunner } from "./git";

/**
 * 取り込むと上書きされる、**手元で同期から外してあるファイル**（`.gitignore` など）を探す（設計書5.5.18 ①）。
 *
 * git は外してあるファイルを「消えてよいもの」とみなし、早送りでも合流でも `reset --hard` でも、何も言わずに
 * 上書きする（合流は `--no-overwrite-ignore` を付けても上書きする。2.51 で確かめた。2026-12-25）。履歴にも
 * 無いので戻せない。
 *
 * **届く道から推し量らず、取り込んだ結果の形そのものと、ディスクに在るものを比べる。** 届いた道の名前だけを
 * 見ていると、手元で名前を変えたフォルダーへ git が置き直す形や、合流では安全で reset では消える形を見落とす。
 *
 * **読むだけで、何も書き換えない。** vscode に依存させない（`git.ts` から使う）。
 */

/** どう取り込むか。結果の形が違う */
export type IncomingMode =
  /** 早送り・`reset --hard`。結果は、届いた記録そのもの */
  | "replace"
  /** 合流。結果は git に訊く（`merge-tree`） */
  | "merge";

export interface IgnoredCollisions {
  /** 上書きさせてはいけないもの（置き場の根からの道）。フォルダーは末尾が `/` */
  stop: string[];
  /** 在るが、上書きされてよいもの（中身が同じ・作り直せる）。合流をやめると手元から消えるので、呼び出し側が戻す */
  passed: string[];
}

/** 調べられなかったときの文 */
export const IGNORED_CHECK_FAILED = "同期から外してあるファイルが上書きされないかを、確かめられませんでした";

const TIMEOUT_MS = 10_000;
/** 合流の結果を作らせる上限（`mergePreview.ts` と同じく、通信はしない） */
const MERGE_TREE_TIMEOUT_MS = 60_000;

/**
 * 上書きされてよいもの。止めても作者には片づけられない。
 * - `.aiwriter` の下の、作り直せる記録（操作ログ・読みの控え・字数）。ほかは作り直せないものもあるので守る
 * - OS が勝手に作り直すもの。止めると、名前を変えてもまた作られて、同期できなくなる
 */
function isDisposable(path: string): boolean {
  if (/(^|\/)(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(path)) return true;
  return /(^|\/)\.aiwriter\/(logs|cache|stats)\//i.test(path);
}

const fieldsOf = (stdout: string): string[] => stdout.split("\0").filter((one) => one !== "");
const keyOf = (path: string): string => path.normalize("NFC").toLowerCase();

interface Incoming {
  path: string;
  id: string;
}

/** 調べられなければ undefined（取り込まないこと） */
export async function readIgnoredCollisions(
  cwd: string,
  target: string,
  mode: IncomingMode,
  run: GitCommandRunner,
  /** 置き場の根からの道の頭（末尾が `/`）。ここの下だけを書き換える操作（1作品の復元）が渡す */
  within = ""
): Promise<IgnoredCollisions | undefined> {
  const all = await readIncomingPaths(cwd, target, mode, run);
  if (all === undefined) return undefined;
  const incoming = all.filter((one) => one.path.startsWith(within));
  const found: IgnoredCollisions = { stop: [], passed: [] };
  if (incoming.length === 0) return found;

  const top = await run(["rev-parse", "--show-toplevel"], cwd, TIMEOUT_MS);
  const root = top.stdout.trim();
  if (top.code !== 0 || root === "") return undefined;
  const present = await findOnDisk(root, incoming);
  if (present === undefined) return undefined;
  if (present.files.size === 0 && present.folders.size === 0) return found;

  // ここから先は、何かが在ったときだけ。git が知っているもの（追跡している・まだ記録していないだけ）は、
  // git 自身か、記録してから合わせる道が守る（`reset` だけは守らない。使うのは作り直せる編集用フォルダーだけ）
  const known = await run(["ls-files", "--cached", "--others", "--exclude-standard", "--full-name", "-z"], root, TIMEOUT_MS);
  if (known.code !== 0) return undefined;
  const exact = new Set(fieldsOf(known.stdout));
  const alike = new Map([...exact].map((path) => [keyOf(path), path]));

  const knows = async (path: string): Promise<boolean> => {
    if (exact.has(path)) return true;
    // 大文字と小文字だけが違う名前は、同じファイルのとき（Windows・Mac）だけ「知っている」とみなす
    const other = alike.get(keyOf(path));
    return other !== undefined && (await isSameFile(`${root}/${path}`, `${root}/${other}`));
  };

  const compare: Incoming[] = [];
  for (const [path, id] of present.files) {
    if (await knows(path)) continue;
    if (isDisposable(path)) found.passed.push(path);
    else if (id === undefined) found.stop.push(path);
    else compare.push({ path, id });
  }
  const same = await sameContents(root, compare, run);
  if (same === undefined) return undefined;
  for (const { path } of compare) (same.has(path) ? found.passed : found.stop).push(path);

  for (const folder of present.folders) {
    // 「ファイル」が、在るフォルダーと同じ名前で届く。git は、外してある中身ごとフォルダーを消す。
    // **中身はディスクから数える。** git に名前で訊くと、大小だけが違う名前（`memo` と `MEMO`）で「何も無い」と答える
    const kept = await findUnknown(root, folder, knows);
    if (kept === undefined) return undefined;
    if (kept === "none") continue;
    (kept === "disposable" ? found.passed : found.stop).push(`${folder}/`);
  }
  return found;
}

/** 取り込むと、`HEAD` に無かった所へ置かれるファイル */
async function readIncomingPaths(
  cwd: string,
  target: string,
  mode: IncomingMode,
  run: GitCommandRunner
): Promise<Incoming[] | undefined> {
  const result = mode === "merge" ? await readMergeResult(cwd, target, run) : { tree: target };
  if (result === undefined) return undefined;
  const added = await run(
    ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=A", "HEAD", result.tree],
    cwd,
    TIMEOUT_MS
  );
  if (added.code !== 0) return undefined;
  // 「:旧モード 新モード 旧ID 新ID 状態」と道が交互に来る
  const fields = fieldsOf(added.stdout);
  const incoming: Incoming[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1];
    if (!result.untouched?.has(path)) incoming.push({ path, id: fields[index].split(" ")[3] ?? "" });
  }
  return incoming;
}

/** 合流の結果の形。作業ツリーにもブランチにも触らない */
async function readMergeResult(
  cwd: string,
  target: string,
  run: GitCommandRunner
): Promise<{ tree: string; untouched?: Set<string> } | undefined> {
  const merged = await run(
    ["merge-tree", "--write-tree", "--no-messages", "-z", "HEAD", target],
    cwd,
    MERGE_TREE_TIMEOUT_MS
  );
  // 食い違いがあると1で終わるが、結果の形は作られている（食い違った版も、置かれる名前で入る）
  const tree = fieldsOf(merged.stdout)[0]?.trim() ?? "";
  if ((merged.code === 0 || merged.code === 1) && /^[0-9a-f]{40,64}$/.test(tree)) return { tree };
  if (!isUnsupported(merged)) return undefined;

  // 古い git（2.38 より前）は結果を作れない。届いた記録から、分かれる前から変わっていない道を除いて代える
  const base = await run(["merge-base", "HEAD", target], cwd, TIMEOUT_MS);
  if (base.code === 1) return { tree: target };
  if (base.code !== 0) return undefined;
  const both = await run(["ls-tree", "-r", "-z", base.stdout.trim()], cwd, TIMEOUT_MS);
  const theirs = await run(["ls-tree", "-r", "-z", target], cwd, TIMEOUT_MS);
  if (both.code !== 0 || theirs.code !== 0) return undefined;
  const before = new Set(fieldsOf(both.stdout));
  return {
    tree: target,
    untouched: new Set(
      fieldsOf(theirs.stdout)
        .filter((line) => before.has(line))
        .map((line) => line.slice(line.indexOf("\t") + 1))
    ),
  };
}

/** その書き方を知らない古い git か */
export function isUnsupported(result: GitCommandResult): boolean {
  return result.code > 1 && /unknown option|usage: git merge-tree|not a git command/i.test(result.stderr);
}

/**
 * 置かれる場所に、いま在るもの。**名前の決まり（大文字小文字・全角）は、ディスクに訊く**のがいちばん確か。
 * 途中の道にファイルが在れば、それも数える（`メモ` が在る所へ `メモ/a.txt` が届くと、`メモ` が消える）。
 */
async function findOnDisk(
  root: string,
  incoming: readonly Incoming[]
): Promise<{ files: Map<string, string | undefined>; folders: Set<string> } | undefined> {
  const files = new Map<string, string | undefined>();
  const folders = new Set<string>();
  const seen = new Map<string, Promise<Kind>>();
  const kindOf = (path: string): Promise<Kind> => {
    const asked = seen.get(path) ?? readKind(`${root}/${path}`);
    seen.set(path, asked);
    return asked;
  };
  try {
    for (const { path, id } of incoming) {
      const parts = path.split("/");
      for (let depth = 1; depth <= parts.length; depth++) {
        const at = parts.slice(0, depth).join("/");
        const kind = await kindOf(at);
        if (kind === "none") break;
        const last = depth === parts.length;
        if (kind === "folder") {
          if (last) folders.add(at);
          continue;
        }
        files.set(at, last ? id : undefined);
        break;
      }
    }
  } catch {
    return undefined;
  }
  return { files, folders };
}

/** フォルダーの中に、git が知らないもの（＝外してあるもの）が在るか。読めなければ undefined */
async function findUnknown(
  root: string,
  folder: string,
  knows: (path: string) => Promise<boolean>
): Promise<"none" | "disposable" | "kept" | undefined> {
  let result: "none" | "disposable" = "none";
  const waiting = [folder];
  try {
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      for (const one of await readdir(`${root}/${at}`, { withFileTypes: true })) {
        const path = `${at}/${one.name}`;
        if (one.isDirectory()) waiting.push(path);
        else if (await knows(path)) continue;
        else if (!isDisposable(path)) return "kept";
        else result = "disposable";
      }
    }
  } catch {
    return undefined;
  }
  return result;
}

type Kind = "none" | "file" | "folder";

async function readKind(path: string): Promise<Kind> {
  try {
    return (await lstat(path)).isDirectory() ? "folder" : "file";
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "none";
    // 「読めない」を「無い」と読まない
    throw error;
  }
}

/** 2つの道が、ディスクの上で同じ1つのファイルか（大小だけ違う名前など） */
export async function isSameFile(one: string, other: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([lstat(one, { bigint: true }), lstat(other, { bigint: true })]);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/** 中身が同じもの。**改行の書き方だけの違いも同じとみなす**（送るときの変換のあと・そのままの、どちらかで合えばよい） */
async function sameContents(
  root: string,
  files: readonly Incoming[],
  run: GitCommandRunner
): Promise<Set<string> | undefined> {
  const same = new Set<string>();
  if (files.length === 0) return same;
  const input = `${files.map((one) => one.path).join("\n")}\n`;
  for (const extra of [[], ["--no-filters"]]) {
    const hashed = await run(["hash-object", ...extra, "--stdin-paths"], root, MERGE_TREE_TIMEOUT_MS, { input });
    const ids = hashed.stdout.split("\n").filter((one) => one !== "");
    if (hashed.code !== 0 || ids.length !== files.length) return undefined;
    files.forEach((one, index) => {
      if (ids[index].trim() === one.id) same.add(one.path);
    });
  }
  return same;
}

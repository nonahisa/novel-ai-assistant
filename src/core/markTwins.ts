import type { GitCommandRunner } from "./git";
import { isSameFile } from "./ignoredCollisions";

/**
 * 濁点を2字で書いた名前（「か」＋濁点。NFD）の話を、「まだ記録していない話」に数えない（受付 T0119）。
 *
 * Mac の git は、ディスクの名前を1字の形（NFC）に直して読む。2字の名前で記録された話があると、同じ1つのファイルなのに
 * 1字の名前を `??`（記録していない）と答え続け、何も書いていないのに「未記録」が残る。
 *
 * `git status` を読む所は十数か所あるので、読む側ではなく、git を呼ぶ口で除く。**同じファイルだと
 * ディスクで確かめられた名前だけを除く**（Windows・Linux では、2つの名前は別々の話でありうる）。
 */

const NUL = String.fromCharCode(0);
const MAX_OUTPUT = 64 * 1024 * 1024;
const UNTRACKED = "?? ";
const composed = (name: string): string => name.normalize("NFC");
const hasMarks = (name: string): boolean => name.normalize("NFD") !== name;
const fieldsOf = (stdout: string): string[] => stdout.split(NUL).filter((one) => one !== "");

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** `-z` を付けない出力の道を読む。日本語などは引用符で囲まれ、1バイトずつ `\343` の形で出る */
export function readQuotedPath(shown: string): string {
  if (!shown.startsWith('"') || !shown.endsWith('"')) return shown;
  const bytes: number[] = [];
  for (const [part, octal, letter] of shown.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/gu)) {
    if (octal !== undefined) bytes.push(parseInt(octal, 8));
    else if (letter !== undefined && ESCAPES[letter] !== undefined) bytes.push(ESCAPES[letter]);
    else bytes.push(...new TextEncoder().encode(letter ?? part));
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

/** `git status --porcelain` の答えから、もう記録にある話の別の書き方を除く。ほかの命令はそのまま通す */
export function withoutMarkTwins(run: GitCommandRunner): GitCommandRunner {
  return async (args, cwd, timeoutMs, options) => {
    const result = await run(args, cwd, timeoutMs, options);
    if (args[0] !== "status" || !args.includes("--porcelain") || result.code !== 0 || options?.asBytes) return result;
    const raw = args.includes("-z");
    const end = raw ? NUL : "\n";
    const pathOf = (row: string): string | undefined => {
      if (!row.startsWith(UNTRACKED)) return undefined;
      const shown = row.slice(UNTRACKED.length);
      return raw ? shown : readQuotedPath(shown);
    };
    const rows = result.stdout.split(end);
    if (!rows.some((row) => hasMarks(pathOf(row) ?? ""))) return result;

    const fresh = await readFresh(cwd, timeoutMs, run);
    if (!fresh) return result;
    const kept = rows.filter((row) => {
      const path = pathOf(row);
      if (path === undefined || !hasMarks(path)) return true;
      // フォルダーごと「記録していない」と出たら、中に新しい話が1つでもあれば残す
      return path.endsWith("/") ? fresh.some((one) => one.startsWith(path)) : fresh.includes(path);
    });
    return { ...result, stdout: kept.join(end) };
  };
}

/** 記録していないファイルのうち、もう記録にある話の別の書き方でないもの。除く物が無い・調べられないなら undefined */
async function readFresh(cwd: string, timeoutMs: number, run: GitCommandRunner): Promise<string[] | undefined> {
  const list = (...kind: string[]) => run(["ls-files", ...kind, "-z", "--full-name", ":/"], cwd, timeoutMs, { maxOutput: MAX_OUTPUT });
  const tracked = await list();
  const spread = new Map(fieldsOf(tracked.stdout).filter((name) => composed(name) !== name).map((name) => [composed(name), name]));
  if (tracked.code !== 0 || spread.size === 0) return undefined;
  const others = await list("--others", "--exclude-standard");
  const top = await run(["rev-parse", "--show-toplevel"], cwd, timeoutMs);
  const root = top.stdout.trim();
  if (others.code !== 0 || top.code !== 0 || root === "") return undefined;
  const fresh: string[] = [];
  for (const name of fieldsOf(others.stdout)) {
    const twin = spread.get(composed(name));
    if (twin === undefined || !(await isSameFile(`${root}/${name}`, `${root}/${twin}`))) fresh.push(name);
  }
  return fresh;
}

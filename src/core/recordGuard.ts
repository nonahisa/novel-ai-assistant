import * as path from "./paths";
import { isAuthoredFile, isConflictSideFile, parseConflicts } from "./conflictFile";
import { GIT_START_PATTERN, hasLongMarkerLines } from "./conflictMarkers";
import { toLf } from "./eolSpace";
import { fileReader, isNotFound } from "./fileRead";
// git を起こす部品は型だけ借りる（`extension.ts` が起動時にここまで読むので、値を借りるとブラウザ版が落ちる）
import type { GitCommandRunner } from "./git";
import { mapLimit } from "./mapLimit";
import { massDeletion, withoutRewritten, type MassDeletion } from "./massDelete";

/**
 * 「読めない」を「消した」と記録・送信しないための守り（設計書5.5.22。2026-12-24）。
 *
 * git は、フォルダーの一覧や調べに失敗したファイルを「消えた」と読むことがあり、そのまま記録して送ると、
 * もう1台の本文も消える。ここは調べるだけで、止める・訊くのは呼び手がする。
 */

const TIMEOUT_MS = 30_000;
/**
 * 道を答えさせる `git diff` の頭。作者の設定（`diff.relative`）が入っていると、答えが呼んだフォルダーの中だけ・
 * そこからの道になり、書庫のほかの作品を見落とす。`--no-relative` は古い git が断るので、設定の側で切る
 */
export const DIFF_WHOLE_REPO: readonly string[] = ["-c", "diff.relative=false", "diff"];

/** 消えたと出た道を調べる stat を同時に走らせる数 */
const STAT_CONCURRENCY = 8;
/** 本文の書き戻しは、退避のあと作り直すあいだ一瞬だけファイルが無い。それが終わるまでの待ち */
const RECHECK_MS = 200;

/** その道がいまどうなっているか。**「無い」と言い切れるときだけ `gone`** */
export type EntryState = "gone" | "present" | "unreadable";
export type EntryStateOf = (absolutePath: string) => Promise<EntryState>;

const defaultStateOf: EntryStateOf = async (absolutePath) => {
  try {
    const stat = await (await fileReader()).stat(absolutePath);
    // 同じ名前のフォルダーに変わったなら、ファイルとしては消えている
    return stat.type === "directory" ? "gone" : "present";
  } catch (error) {
    // ENOTDIR は、途中のフォルダーがファイルに変わった形（ファイルは無い）
    const missing = isNotFound(error) || (error as { code?: unknown } | undefined)?.code === "ENOTDIR";
    return missing ? "gone" : "unreadable";
  }
};

const splitNul = (stdout: string): string[] => stdout.split("\0").filter((one) => one !== "");

/** 調べた結果。`failed` は git が答えなかった（**「無い」と読まないこと**） */
export type Checked<T> = { ok: true; value: T } | { ok: false; detail: string };

/**
 * git は「消えた」と言うが、**本当に無いとは言い切れない**道（置き場の根からの道）。
 *
 * git for Windows は、知らない失敗（回線・ドライブ）を全部「無い」と読むので、消えたという道を
 * 1つずつこちらで調べ直す。書き戻しの最中の一瞬の「無い」を拾わないよう、怪しければ一度だけ待って見直す。
 */
export async function findUnreadablePaths(
  cwd: string,
  run: GitCommandRunner,
  stateOf: EntryStateOf = defaultStateOf,
  /** 見る範囲（git の道の書き方）。省けば置き場ぜんぶ。一部だけを記録する道は、その一部だけを見る */
  scope = ":/"
): Promise<Checked<string[]>> {
  for (let attempt = 0; ; attempt++) {
    const listed = await run(["ls-files", "--deleted", "--full-name", "-z", "--", scope], cwd, TIMEOUT_MS);
    if (listed.code !== 0) return { ok: false, detail: listed.stderr || listed.stdout };
    const deleted = [...new Set(splitNul(listed.stdout))];
    if (deleted.length === 0) return { ok: true, value: [] };
    const root = await readRepoTop(cwd, run);
    const states = await mapLimit(deleted, STAT_CONCURRENCY, (one) => stateOf(path.join(root, one)));
    const doubtful = deleted.filter((_, index) => states[index] !== "gone");
    if (attempt > 0) return { ok: true, value: doubtful };
    await new Promise((resolve) => setTimeout(resolve, RECHECK_MS));
  }
}

/** 置き場の根。読めなければ渡された場所のまま */
export async function readRepoTop(cwd: string, run: GitCommandRunner): Promise<string> {
  const top = await run(["rev-parse", "--show-toplevel"], cwd, TIMEOUT_MS);
  return top.code === 0 && top.stdout.trim() !== "" ? top.stdout.trim() : cwd;
}

/**
 * `git add` の出力から、**一覧を読めなかったフォルダー**のうち、前の記録に中身があるものを拾う。
 *
 * git は一覧に失敗しても警告を出すだけで終了コード0を返し、その中の新しい話を黙って記録から外す。
 * git の文は `LC_ALL=C` で固定してある（`git.ts`）。記録の無いフォルダー（ドライブの根の
 * System Volume Information など）は、今までどおり外して進む——止めると、その置き場は二度と記録できない。
 */
export async function findUnreadableFolders(
  addOutput: string,
  cwd: string,
  run: GitCommandRunner
): Promise<Checked<string[]>> {
  const folders = [...addOutput.matchAll(/^warning: could not open directory '(.+)': (.+)$/gm)]
    // 調べている間に消えたフォルダーは、読めないのではない
    .filter((match) => !/no such file/i.test(match[2]))
    .map((match) => match[1]);
  const found: string[] = [];
  for (const folder of new Set(folders)) {
    const tracked = await run(["ls-files", "-z", "--", `:(top,literal)${folder.replace(/\/$/, "")}`], cwd, TIMEOUT_MS);
    if (tracked.code !== 0) return { ok: false, detail: tracked.stderr || tracked.stdout };
    if (tracked.stdout !== "") found.push(folder);
  }
  return { ok: true, value: found };
}

/** 記録にまとめて消えた物があるか。`staged`＝これから記録する分、`unsent`＝記録済みで送っていない分 */
export type DeletionRange = "staged" | "unsent";

/**
 * 消えた物が多すぎるか（`massDelete.ts`）を、git の差分で調べる。改名・移動は消えたと数えない（`-M`）。
 *
 * `accepted` は、作者が［消して送る］［消して記録］と答えた道。前の記録に無かったものとして数えない
 * ——同じことを二度訊かないため。
 */
export async function findMassDeletion(
  cwd: string,
  run: GitCommandRunner,
  range: DeletionRange,
  accepted: ReadonlySet<string> = new Set()
): Promise<Checked<MassDeletion | undefined>> {
  const compared = range === "staged" ? ["--cached"] : ["@{u}...HEAD"];
  const diff = await run([...DIFF_WHOLE_REPO, "--name-status", "-M", "-z", ...compared], cwd, TIMEOUT_MS);
  if (diff.code !== 0) return { ok: false, detail: diff.stderr || diff.stdout };
  const { deleted, added } = parseNameStatus(diff.stdout);
  const gone = withoutRewritten(deleted, added).filter((one) => !accepted.has(one));
  if (gone.length === 0) return { ok: true, value: undefined };

  let base = "HEAD";
  if (range === "unsent") {
    const merged = await run(["merge-base", "@{u}", "HEAD"], cwd, TIMEOUT_MS);
    if (merged.code !== 0) return { ok: false, detail: merged.stderr || merged.stdout };
    base = merged.stdout.trim();
  }
  const listed = await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", base], cwd, TIMEOUT_MS);
  if (listed.code !== 0) return { ok: false, detail: listed.stderr || listed.stdout };
  const before = splitNul(listed.stdout).filter((one) => !accepted.has(one));
  const found = massDeletion(before, gone);
  if (!found || range === "unsent") return { ok: true, value: found };
  // もう1台が消した分は、受け取っただけで「この PC で消した」ではない。除いてから数え直す
  const theirs = await deletedOnOtherSide(cwd, run);
  const mine = (paths: readonly string[]): string[] => paths.filter((one) => !theirs.has(one));
  return { ok: true, value: massDeletion(mine(before), mine(gone)) };
}

/**
 * 分かれ目のあとに**相手の側が消した**ファイル。合流の途中の記録・途中で切れた取り込みのあとの記録では、索引に
 * 相手の消した分も「消した」と載る。相手がいない（送り先が無い・合流していない）ときは git が断るので空のまま
 * ——数えすぎて訊く側へ倒れるだけ
 */
async function deletedOnOtherSide(cwd: string, run: GitCommandRunner): Promise<Set<string>> {
  const found = new Set<string>();
  for (const side of ["MERGE_HEAD", "@{u}"]) {
    const diff = await run(
      [...DIFF_WHOLE_REPO, "--name-only", "--no-renames", "--diff-filter=D", "-z", `HEAD...${side}`],
      cwd,
      TIMEOUT_MS
    );
    if (diff.code === 0) for (const name of splitNul(diff.stdout)) found.add(name);
  }
  return found;
}

/**
 * これから記録する分で、**競合の印の組が、前の記録より増えている**ファイル（置き場の根からの道）。
 *
 * 合わせる途中で電源が落ちた・ほかの道具で「決まった」ことにした置き場では、印だけが本文に残り、git は
 * 食い違いと言わない。そのまま記録すると、2台の文が両方入った原稿を送ってしまう（設計書5.5.18 ①）。
 * **前から記録されている印では止めない**（止めると、その話を直すまで何も送れない）。もう1台から届いた印も同じ。
 * 新しく足したファイルは比べる相手が無いので、名前の変更が絡んだときの長い印だけを見る（2台で別々の名前に
 * 変えた話は、git には新しいファイルに見える。2026-12-25）。索引へ載せたあと（`add` のあと）に呼ぶ
 */
export async function findNewMarkers(cwd: string, run: GitCommandRunner): Promise<Checked<string[]>> {
  const diff = await run(
    [...DIFF_WHOLE_REPO, "--name-status", "-M", "-z", "--cached", "--no-textconv", `-G${GIT_START_PATTERN}`],
    cwd,
    TIMEOUT_MS
  );
  if (diff.code !== 0) return { ok: false, detail: diff.stderr || diff.stdout };
  const pairs = async (version: string): Promise<number> => {
    const shown = await run(["show", version], cwd, TIMEOUT_MS);
    return shown.code === 0 ? parseConflicts(toLf(shown.stdout)).hunks.length : 0;
  };
  const found: string[] = [];
  const { added, kept } = parseNameStatus(diff.stdout);
  for (const name of added) {
    if (!isAuthoredFile(name) || isConflictSideFile(name)) continue;
    const shown = await run(["show", `:${name}`], cwd, TIMEOUT_MS);
    if (shown.code !== 0 || !hasLongMarkerLines(toLf(shown.stdout))) continue;
    const now = parseConflicts(toLf(shown.stdout)).hunks.length;
    if (now > 0 && now > (await pairs(`MERGE_HEAD:${name}`))) found.push(name);
  }
  for (const { from, to } of kept) {
    if (!isAuthoredFile(to) || isConflictSideFile(to)) continue;
    const now = await pairs(`:${to}`);
    if (now === 0 || now <= (await pairs(`HEAD:${from}`)) || now <= (await pairs(`MERGE_HEAD:${from}`))) continue;
    found.push(to);
  }
  return { ok: true, value: found };
}

/**
 * `git diff --name-status -z` を読む。1件が「状態 NUL 道」、**改名・複写だけは「状態 NUL 元 NUL 先」**。
 * 改名は、消えた・増えたのどちらにも入れない（`kept` に、前の道と今の道で入る）
 */
export function parseNameStatus(stdout: string): {
  deleted: string[];
  added: string[];
  kept: { from: string; to: string }[];
} {
  const fields = splitNul(stdout);
  const deleted: string[] = [];
  const added: string[] = [];
  const kept: { from: string; to: string }[] = [];
  for (let index = 0; index < fields.length; index++) {
    const status = fields[index];
    const name = fields[++index];
    if (name === undefined) break;
    if (/^[RC]/.test(status)) {
      const to = fields[++index];
      if (to !== undefined) kept.push({ from: name, to });
    } else if (status === "D") deleted.push(name);
    else if (status === "A") added.push(name);
    else kept.push({ from: name, to: name });
  }
  return { deleted, added, kept };
}

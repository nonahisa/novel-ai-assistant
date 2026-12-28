import * as path from "./paths";
import { fileReader, isNotFound } from "./fileRead";
import type { GitCommandRunner } from "./git";
import { DIFF_WHOLE_REPO } from "./recordGuard";
import { isStoryPath } from "./massDelete";

/**
 * 製品の取り込みが作った退避（札が「autostash」のもの）に残っている、作者の書きかけ（設計書5.5.18 ①。2026-12-24）。
 *
 * いまの取り込みは退避をしないので、新しくは作られない。残っているのは前のバージョンの分で、2つの場所にある。
 * - **退避（スタッシュ）の一覧**：戻すときに食い違って、原稿へ戻りきらなかったもの
 * - **`.git/MERGE_AUTOSTASH` だけ**：取り込みがプロセスごと止まったもの。一覧には出ず、**git は次の早送りや、ただの
 *   記録（commit）のあとに、それを勝手に原稿へ当て直す。** 食い違えば競合の印が入る（git 2.51 で再現）
 */

const TIMEOUT_MS = 15_000;
const AUTOSTASH_LABEL = "autostash";

const splitNul = (stdout: string): string[] => stdout.split("\0").filter((one) => one !== "");

/**
 * `MERGE_AUTOSTASH` だけに取り残された書きかけがあれば、**退避の一覧へ移す**。原稿・索引・履歴は変えない。
 * 移したら真。
 *
 * 合流の途中（`MERGE_HEAD` がある）では触らない——作者が自分で始めた合流の退避は、git が終わりに戻すもの。
 */
export async function parkStrandedAutostash(cwd: string, run: GitCommandRunner): Promise<boolean> {
  const kept = await run(["rev-parse", "-q", "--verify", "MERGE_AUTOSTASH"], cwd, TIMEOUT_MS);
  if (kept.code !== 0 || kept.stdout.trim() === "") return false;
  const merging = await run(["rev-parse", "-q", "--verify", "MERGE_HEAD"], cwd, TIMEOUT_MS);
  if (merging.code !== 1) return false;
  return (await run(["merge", "--quit"], cwd, TIMEOUT_MS)).code === 0;
}

/**
 * 一覧にある、製品の取り込みが作った退避の番号（記録の名前。新しい順）。作者やほかの道具が作った退避は入れない。
 * 一覧を読めなければ undefined（「無い」と決めない）
 */
export async function listAutostashes(cwd: string, run: GitCommandRunner): Promise<string[] | undefined> {
  const listed = await run(["stash", "list", "-z", "--format=%H %gs"], cwd, TIMEOUT_MS);
  if (listed.code !== 0) return undefined;
  return splitNul(listed.stdout)
    .filter((line) => line.slice(line.indexOf(" ") + 1) === AUTOSTASH_LABEL)
    .map((line) => line.slice(0, line.indexOf(" ")));
}

/**
 * その退避で足された行のうち、今の本文に無いものが残っている話（置き場の根からの道）。**読むだけ。**
 * 使い終わった退避・機械の記録だけの退避なら空。調べられなければ undefined（「無い」と決めない）
 */
export async function storiesLeftInStash(
  cwd: string,
  root: string,
  id: string,
  run: GitCommandRunner
): Promise<string[] | undefined> {
  const changed = await run([...DIFF_WHOLE_REPO, "--name-only", "--no-renames", "-z", `${id}^1`, id], cwd, TIMEOUT_MS);
  if (changed.code !== 0) return undefined;
  const left: string[] = [];
  for (const story of splitNul(changed.stdout).filter(isStoryPath)) {
    const diff = await run(
      // `--text`：UTF-16 の原稿は、付けないと「違う」としか答えない
      ["diff", "-U0", "--text", "--no-color", "--no-ext-diff", "--no-textconv", `${id}^1`, id, "--", `:(top,literal)${story}`],
      cwd,
      TIMEOUT_MS
    );
    if (diff.code !== 0) return undefined;
    let now = "";
    try {
      // BOM は落とさない。git の答えには付いているので、落とすと1行目が「無い」に見える
      now = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await (await fileReader()).readFile(path.join(root, story)));
    } catch (error) {
      if (!isNotFound(error)) return undefined;
    }
    // 行の頭と終わりの空白は比べない。差分の画面も初めの設定では比べないので、知らせても違いが見えない
    const present = new Set(linesOf(now).map((line) => line.trim()));
    // 頭の「+++ b/…」は足した行ではない（最初の「@@」より前にある）
    const body = diff.stdout.slice(Math.max(0, diff.stdout.indexOf("\n@@")));
    const added = linesOf(body).filter((line) => line.startsWith("+")).map((line) => line.slice(1).trim());
    if (added.some((line) => line !== "" && !present.has(line))) left.push(story);
  }
  return left;
}

/** その退避を作った時刻。読めなければ undefined */
export async function autostashTime(cwd: string, id: string, run: GitCommandRunner): Promise<Date | undefined> {
  const shown = await run(["show", "-s", "--format=%ct", id], cwd, TIMEOUT_MS);
  const seconds = Number(shown.stdout.trim());
  return shown.code === 0 && seconds > 0 ? new Date(seconds * 1000) : undefined;
}

/** 改行の形（CRLF・LF）の違いは、違う文とみなさない */
function linesOf(text: string): string[] {
  return text.split(/\r?\n/);
}

// ログの書き先：呼ぶ側が向ける——合流も記録も、置き場の代表の作品のログへ向けてからここへ来る
import * as vscode from "vscode";
import * as paths from "../core/paths";
import { fromLfText, toLf } from "../core/eolSpace";
import type { GitCommandRunner } from "../core/git";
import { detectJsonFileFormat } from "../core/jsonFileFormat";
import { logFailure, logStep } from "../core/logger";
import { planPostings, settlePostings, type PostingJob, type PostingSettlement } from "../core/postingLedgerGit";

/** 規則で合わせた設定資料と投稿の記録を、合流の途中の置き場へ置く（設計書5.5.18） */
export const POSTINGS_MERGED = "2台の投稿の記録を、話の並びに合わせて両方とも残しました";

async function readBytes(filePath: string): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(paths.toUri(filePath));
  } catch {
    return undefined;
  }
}

/** 投稿の記録を、合わせ終わった話の並びに合わせて置く（`core/postingLedgerGit.ts`） */
export async function placePostings(
  root: string,
  jobs: readonly PostingJob[],
  sideFiles: readonly string[],
  run: GitCommandRunner,
  workingTree = false
): Promise<PostingSettlement> {
  const settled = await settlePostings(
    root,
    jobs,
    {
      sideFiles,
      workingTree,
      current: async (file) => {
        const bytes = await readBytes(paths.join(root, file));
        return bytes && new TextDecoder().decode(bytes);
      },
      place: (file, text) => placeMergedSettings(root, file, text, run),
    },
    run
  );
  for (const file of settled.changed) logStep(`投稿の記録：${file} → ${POSTINGS_MERGED}`);
  if (settled.failed) logFailure("投稿の記録を話の並びに合わせられなかった", { 置き場: root, ファイル: settled.failed });
  return settled;
}

/**
 * 止まっていた合流を記録で終わらせる前に、投稿の記録を合わせる（ほかの道具で合流を始めた・合流の途中で
 * VS Code が落ちた）。合流の途中でなければ何もしない。
 *
 * @returns 記録へ進んでよいか
 */
export async function settlePostingsBeforeRecord(root: string, run: GitCommandRunner): Promise<boolean> {
  const merging = await run(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root, 15_000);
  if (merging.code !== 0) return true;
  const waiting = await run(["ls-files", "-u", "-z", "--", ":/"], root, 15_000);
  // 残す文が決まっていなければ、このあとの記録が断る
  if (waiting.code !== 0 || waiting.stdout !== "") return true;
  const jobs = await planPostings(root, "MERGE_HEAD", run);
  return jobs !== undefined && (await placePostings(root, jobs, [], run, true)).failed === undefined;
}

export const POSTINGS_NOT_SETTLED =
  "投稿の記録を話の並びに合わせられなかったため、記録しませんでした（詳しくはログにあります）。もう一度お試しください。";

/**
 * 設定資料の1件を、**両側の変更を項目ごとに合わせた中身**で確定させる
 * （案3、2026-10-01）。
 *
 * 片側を残すとき（`keepSideOfConflict`）は git が索引から書き戻すが、
 * 合わせた中身はどちらの版にも無いので、**その場で組んだものを置いて
 * `git add` する**（`mergeAppendOnly` と同じ形）。
 *
 * **作者のデータを上書きしていないか**——置くのは合流の途中の作業ツリーで、
 * gitが競合の印つきで書いたファイルの上である（作者が書いた版そのものではない）。
 * 中身は `decideSettingsConflict` が「作者の項目を相手の値で書き換えない」
 * 規則で組んだもの。巻き戻したいときは、外側の `merge --abort` と退避の枝が効く。
 *
 * **改行は、いま作業ツリーにあるファイルに合わせる**（`jsonFileFormat.ts` と
 * 同じ考え方）。Windows で git が CRLF にして取り出していれば CRLF で置く——
 * LF で置くと、次に保存したとき全行が差分になる。
 */
export async function placeMergedSettings(
  root: string,
  file: string,
  text: string,
  run: GitCommandRunner
): Promise<boolean> {
  const target = paths.join(root, file);
  const current = await readBytes(target);
  const body = current
    ? fromLfText(toLf(text), detectJsonFileFormat(current).useCrlf)
    : text;
  try {
    await vscode.workspace.fs.writeFile(
      paths.toUri(target),
      new TextEncoder().encode(body)
    );
  } catch (error) {
    logFailure("設定資料の合わせた中身を置けなかった", {
      ファイル: file,
      詳細: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  const added = await run(["add", "--", file], root, 15_000);
  return added.code === 0;
}

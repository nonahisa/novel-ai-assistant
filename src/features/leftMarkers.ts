import type { WorkEntry } from "../models/types";
import { isConflictSideFile, listFileNames, parseConflicts } from "../core/conflictFile";
import { type GitCommandRunner } from "../core/git";
import { logFailure } from "../core/logger";
import * as paths from "../core/paths";
import { worksTouchedByPaths } from "../core/syncAllPlan";
import { readTextFile } from "../core/textFile";
import { useSyncLog } from "./syncLog";

/**
 * 競合の印ごと記録されてしまった話を見つける（設計書5.5.18 ①）。
 *
 * 2026-12-24 までの取り込みは、2台で同じ所を直していると、2台の文が両方入った原稿を記録して送ることが
 * あった。記録し終わっているので git は食い違いと言わず、作者は話を開くまで気づけない。
 * ［保存・同期］の知らせで伝えて、残す文を選ぶ画面へ案内する。**同期は止めない**（止めると抜けられない）。
 */
export interface LeftMarkers {
  work: WorkEntry;
  /** その作品の、2台の文が両方入ったままの話（置き場の根からの道） */
  files: string[];
}

/** git に入っている原稿のうち、印の始まりと終わりがそろって残っているものを、作品ごとに返す */
export async function findLeftMarkers(
  root: string,
  works: readonly WorkEntry[],
  run: GitCommandRunner
): Promise<LeftMarkers[]> {
  // 始まりと終わりの両方がある（--all-match）ファイルだけ。「=======」だけの飾りの線は数えない
  const found = await run(
    ["grep", "--full-name", "-a", "-l", "-z", "--all-match", "-e", "^<<<<<<< ", "-e", "^>>>>>>> ", "--", ":/"],
    root,
    15_000
  );
  // 1 は「無い」。調べられなかったときも同期の知らせは止めない（わけはログへ）
  if (found.code === 1) return [];
  if (found.code !== 0) {
    // 何か所も同期したあとに呼ばれるので、向け先は最後の置き場のまま残っている。この置き場へ向け直す
    await useSyncLog(root, works);
    logFailure("2台の文が両方入ったままの話を調べられなかった", { 置き場: root, 詳細: found.stderr.trim() });
    return [];
  }
  const marked: LeftMarkers[] = [];
  for (const file of found.stdout.split(String.fromCharCode(0))) {
    if (!isAuthoredFile(file) || isConflictSideFile(file)) continue;
    const work = worksTouchedByPaths(root, works, [file]).at(-1);
    if (!work || !(await hasBothTexts(paths.join(root, file)))) continue;
    const known = marked.find((one) => one.work.id === work.id);
    if (known) known.files.push(file);
    else marked.push({ work, files: [file] });
  }
  return marked;
}

/**
 * 作者が困るファイルか：話・設定資料と、作品の設定（`.aiwriter/config.json`。印が残ると作品そのものが
 * 開けない）。ほかの `.aiwriter` の下は、作り直せるか、読むときに印の行を落とす
 */
function isAuthoredFile(file: string): boolean {
  if (/(^|\/)\.aiwriter\/config\.json$/.test(file)) return true;
  return /\.(txt|md|json)$/i.test(file) && !/(^|\/)(\.|_schema\/)/.test(file);
}

async function hasBothTexts(filePath: string): Promise<boolean> {
  try {
    return parseConflicts((await readTextFile(filePath)).text).hunks.length > 0;
  } catch {
    return false;
  }
}

/** 知らせの1文。**どの話に何が起きているかだけを言い、どちらの機械の文かは言わない** */
export function describeLeftMarkers(marked: readonly LeftMarkers[]): string {
  const files = marked.flatMap((one) => one.files);
  if (files.length === 0) return "";
  return (
    `\n\n${listFileNames(files)} に、2台の文が両方入ったままです。` +
    "「残す文を選ぶ」を押すと、並べて選べます（迷ったら「両方とも残す」を選ぶと、どちらも消えません）。"
  );
}

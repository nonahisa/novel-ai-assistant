import { POSTING_FILE } from "../models/posting";

/**
 * 変わったファイル。`how` は、`edited`＝名前はそのままで同じ文を直しただけ・`added`＝新しい中身の新しいファイル・
 * `other`＝消えた・書き換わった・ほかの話の中身が来た
 */
export interface ChangedFile {
  /** 置き場の根からの道（git が言うままの形） */
  file: string;
  how: "edited" | "added" | "other";
}

export const isPostingLedgerPath = (file: string): boolean => file.split("/").at(-1) === POSTING_FILE;

/**
 * 記録のファイルから上へたどって、作品の設定が在る所（`/` で終わる。根なら空）。無ければ、記録の2つ上
 * （`設定/投稿状態.json`）
 */
export function workFolderOf(ledger: string, has: (file: string) => boolean): string {
  const parts = ledger.split("/").slice(0, -1);
  const at = (count: number): string => parts.slice(0, count).map((part) => `${part}/`).join("");
  for (let count = parts.length; count >= 0; count--) {
    if (has(`${at(count)}.aiwriter/config.json`)) return at(count);
  }
  return at(Math.max(parts.length - 1, 0));
}

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf("/") + 1);

/**
 * 早送りで取り込むと、投稿の記録の印が別の話に付くか。**まだ記録していない手元の変更**と、届く変更を、
 * 作品ごとに突き合わせる：片方が記録を変え、もう片方で話の並びが動いた形。
 *
 * git から見れば重なりは無いので、早送りは黙って通る。重なりとして扱い、記録してから合流の道で合わせる。
 * 話を直しただけ・次の話やメモを足しただけなら、並びは動いていない。**足しただけと言うのは、同じフォルダーの
 * 前からの話を1つも変えていないとき**——途中へ差し込めば、そこから後ろの名前の中身が必ず変わる
 *
 * @param workOf 記録のファイル（NFC）から、その作品のフォルダー
 * @returns 記録のファイル（渡された形のまま）
 */
export function postingsAcrossStories(
  mine: readonly ChangedFile[],
  incoming: readonly ChangedFile[],
  workOf: (ledger: string) => string
): string[] {
  const plain = (file: string): string => file.normalize("NFC");
  const shifts = (changes: readonly ChangedFile[], work: string, settings: string): boolean => {
    const stories = changes
      .map((one) => ({ ...one, file: plain(one.file) }))
      // 記録と同じフォルダー（`設定/`）のメモは話ではない。作品の直下に記録を置く作品では、そこに話も在りうる
      .filter(({ file }) => file.startsWith(work) && (settings === work || !file.startsWith(settings)) && /\.(txt|md)$/i.test(file));
    return stories.some(({ file, how }) =>
      how === "other" || (how === "added" && stories.some((one) => one.how !== "added" && folderOf(one.file) === folderOf(file)))
    );
  };
  const crossed = (ledgers: readonly ChangedFile[], others: readonly ChangedFile[]): string[] =>
    ledgers
      .map(({ file }) => file)
      .filter((file) => isPostingLedgerPath(file) && shifts(others, workOf(plain(file)), folderOf(plain(file))));
  return [...new Set([...crossed(mine, incoming), ...crossed(incoming, mine)])];
}

/** 記録の差分（`git diff`）に、投稿か出し直しの印の行が入っているか。1行に詰めた JSON なら、入っているとみる */
export function touchesPostingMarks(diff: string): boolean {
  return /^[-+].*"(?:episodePath|postedAt|revisedAt|siteEpisodeId|importedBaseline|answeredAlone)"/mu.test(diff);
}

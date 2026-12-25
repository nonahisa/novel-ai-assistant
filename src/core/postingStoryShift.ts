import { POSTING_FILE } from "../models/posting";

/** 変わったファイル。`edited` は、名前はそのままで、同じ文を直しただけのもの（書き換わったものは違う） */
export interface ChangedFile {
  /** 置き場の根からの道 */
  file: string;
  edited: boolean;
}

const upTo = (file: string, drop: number): string =>
  file.split("/").slice(0, -drop).map((part) => `${part}/`).join("");

export const isPostingLedgerPath = (file: string): boolean => file.split("/").at(-1) === POSTING_FILE;

/**
 * 早送りで取り込むと、投稿の記録の印が別の話に付くか。**まだ記録していない手元の変更**と、届く変更を、
 * 作品ごとに突き合わせる：片方が記録を変え、もう片方で話の並びが動いた形。
 *
 * git から見れば重なりは無いので、早送りは黙って通る。重なりとして扱い、記録してから合流の道で合わせる。
 * 話を直しただけなら、並びは動いていない
 */
export function postingsAcrossStories(
  mine: readonly ChangedFile[],
  incoming: readonly ChangedFile[]
): string[] {
  const shifts = (changes: readonly ChangedFile[], work: string, settings: string): boolean => {
    // 記録と同じフォルダー（`設定/`）のメモは話ではない
    return changes.some(({ file, edited }) => !edited && file.startsWith(work) && !file.startsWith(settings) && /\.(txt|md)$/i.test(file));
  };
  const crossed = (ledgers: readonly ChangedFile[], others: readonly ChangedFile[]): string[] =>
    ledgers
      .map(({ file }) => file.normalize("NFC"))
      .filter((file) => isPostingLedgerPath(file) && shifts(others, upTo(file, 2), upTo(file, 1)));
  const plain = (changes: readonly ChangedFile[]): readonly ChangedFile[] => changes.map((one) => ({ ...one, file: one.file.normalize("NFC") }));
  return [...new Set([...crossed(plain(mine), plain(incoming)), ...crossed(plain(incoming), plain(mine))])];
}

/** 記録の差分（`git diff`）に、投稿か出し直しの印の行が入っているか。1行に詰めた JSON なら、入っているとみる */
export function touchesPostingMarks(diff: string): boolean {
  return /^[-+].*"(?:episodePath|postedAt|revisedAt|siteEpisodeId|importedBaseline|answeredAlone)"/mu.test(diff);
}

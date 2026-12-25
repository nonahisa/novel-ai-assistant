import { POSTING_FILE } from "../models/posting";

/** 変わったファイル。`edited` は、名前はそのままで中身だけが変わったもの */
export interface ChangedFile {
  /** 置き場の根からの道 */
  file: string;
  edited: boolean;
}

export const isPostingLedgerPath = (file: string): boolean => file.split("/").at(-1) === POSTING_FILE;

/**
 * 早送りで取り込むと、投稿の記録の印が別の話に付くか。**まだ記録していない手元の変更**と、届く変更を、
 * 作品ごとに突き合わせる：片方が記録を変え、もう片方で話の並びが動いた形。
 *
 * git から見れば重なりは無いので、早送りは黙って通る。重なりとして扱い、記録してから合流の道で合わせる。
 * 話を1つ直しただけなら、並びは動いていない（差し込み・削除は名前が増減し、入れ替えは2つ以上が変わる）
 */
export function postingsAcrossStories(
  mine: readonly ChangedFile[],
  incoming: readonly ChangedFile[]
): string[] {
  const shifts = (changes: readonly ChangedFile[], folder: string): boolean => {
    const stories = changes.filter(({ file }) => file.startsWith(folder) && /\.(txt|md)$/i.test(file));
    return stories.length > 1 || stories.some(({ edited }) => !edited);
  };
  const crossed = (ledgers: readonly ChangedFile[], others: readonly ChangedFile[]): string[] =>
    ledgers
      .map(({ file }) => file.normalize("NFC"))
      .filter((file) => isPostingLedgerPath(file) && shifts(others, file.split("/").slice(0, -2).map((part) => `${part}/`).join("")));
  const plain = (changes: readonly ChangedFile[]): readonly ChangedFile[] => changes.map((one) => ({ ...one, file: one.file.normalize("NFC") }));
  return [...new Set([...crossed(plain(mine), plain(incoming)), ...crossed(plain(incoming), plain(mine))])];
}

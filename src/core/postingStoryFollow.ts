import { isPreviousVersionsPath } from "./previousVersions";

/**
 * **話が、別の版でどの名前になったかを、中身で追う**（設計書5.5.18 の「投稿の記録」）。**純粋関数だけ。**
 *
 * 差し込み・入れ替え・改名は本文を変えないので、**1字も違わない中身が、同じフォルダーの話のファイルに1つだけ**
 * 在れば、そこへ動いたと言える。**それ以外は全部「分からない」**——次に書き出すとき1度訊くだけで済む。
 * 取り違えると、公開済みの話が2本出る・別の話の編集画面が開く。
 *
 * 似ている度合いで行き先を探さない（同じ前書きの話・直す前の写しへ移った）。似ている度合いは「その場で
 * 直しただけか」にだけ使う。モバイル版の `postingStoryFollow.ts` と同じ決まり（12-25 に見直しを5回通した形）
 */

/** 作品の中の道（NFC）→ 中身の名前（git の blob など。同じ中身なら同じ字） */
export type StoryTree = ReadonlyMap<string, string>;

/**
 * 話の行き先。`undefined` は分からない。`null` は、行き先は分からないが、その名前には別の話が居る
 */
export type StoryPlace = string | undefined | null;

/** その話だけの行が、これより短ければ追わない（字数） */
const ENOUGH = 40;
/** 並びが動いていないとき、その話だけの行がこれだけ残っていれば、その場で直しただけとみる */
const CLOSE = 0.8;
/** フォルダーの中でその話だけが変わっているとき、その話だけの行がこれだけ残っていれば、大きく書き直しただけとみる */
const REWRITTEN = 0.3;
/** 足された話にこれだけ似た物が在れば、どちらが元の話か決めない */
const SAME = 0.5;
/** ひな形の行かを見るために読む、ほかの話の数 */
const NEIGHBORS = 12;

const linesOf = (text: string): string[] =>
  text.split(/\r\n?|\n/).map((line) => line.trim()).filter((line) => line !== "");
const sizeOf = (lines: readonly string[]): number => lines.reduce((total, line) => total + line.length, 0);
/** `before` の行のうち、`after` に残っている割合（字数で数える） */
const kept = (before: readonly string[], after: readonly string[]): number => {
  const still = new Set(after);
  return before.length === 0 ? 0 : sizeOf(before.filter((line) => still.has(line))) / sizeOf(before);
};
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
/** 話のファイルか（変換前の写しは、同じ中身でも話ではない） */
const isStory = (path: string): boolean =>
  /\.(txt|md)$/i.test(path) && !path.includes(".conflict-") && !isPreviousVersionsPath(path);

/** 1つのフォルダーの、前と後の話の並び */
interface Folder {
  before: Array<[string, string]>;
  after: Array<[string, string]>;
  /** 前の話が、1字も違わずそのまま在り、足された話も無い */
  same: boolean;
  /**
   * 前からの名前が全部残り、前からの中身が別の名前へ動いていない。**動いていない証拠にはならない**——末尾の話の
   * 前へ差し込んでその末尾の話も直すと、元の中身はどこにも無くなる。話ごとに `storyStayer` で見る
   */
  steady: boolean;
}

/** フォルダーごとの並びを比べる口。同じフォルダーは1度だけ比べる */
export function compareFolders(base: StoryTree, other: StoryTree): (path: string) => Folder {
  const known = new Map<string, Folder>();
  return (path) => {
    const folder = folderOf(path);
    const held = known.get(folder);
    if (held) return held;
    const inFolder = (tree: StoryTree) => [...tree].filter(([name]) => folderOf(name) === folder && isStory(name));
    const [before, after] = [inFolder(base), inFolder(other)];
    const now = new Map(after);
    const contents = new Set(after.map(([, oid]) => oid));
    const steady = before.every(([name, oid]) => now.has(name) && (now.get(name) === oid || !contents.has(oid)));
    const made: Folder = {
      before,
      after,
      steady,
      same: steady && before.length === after.length && before.every(([name, oid]) => now.get(name) === oid),
    };
    known.set(folder, made);
    return made;
  };
}

/** 中身を読む。**読めなければ投げる**——読めないことを「分からない」と読むと、正しい印が消えたまま送られる */
export type ReadStory = (oid: string) => Promise<string>;

/** 中身の行を読む口。`own` は、並びの近い話にも在る行を除いた、その話だけの行 */
function lineReader(read: ReadStory) {
  const texts = new Map<string, Promise<string[]>>();
  const linesIn = (oid: string): Promise<string[]> => {
    const held = texts.get(oid);
    if (held) return held;
    const made = read(oid).then(linesOf);
    texts.set(oid, made);
    return made;
  };
  const own = async (path: string, oid: string, before: Folder["before"]): Promise<string[]> => {
    const order = [...before].sort(([a], [b]) => (a < b ? -1 : 1));
    const at = order.findIndex(([name]) => name === path);
    const near = order
      .map(([, one], index) => ({ one, far: Math.abs(index - at) }))
      .filter(({ far }) => far > 0)
      .sort((a, b) => a.far - b.far)
      .slice(0, NEIGHBORS);
    const shared = new Set((await Promise.all(near.map(({ one }) => linesIn(one)))).flat());
    return (await linesIn(oid)).filter((line) => !shared.has(line));
  };
  return { linesIn, own };
}

/**
 * `base` の話 `path` が、`other` でも同じ名前のままか（直しただけか）を返す口。言えなければ false
 */
export function storyStayer(base: StoryTree, other: StoryTree, read: ReadStory): (path: string) => Promise<boolean> {
  const folderAt = compareFolders(base, other);
  const { linesIn, own } = lineReader(read);
  return async (path) => {
    const [was, now] = [base.get(path), other.get(path)];
    if (was === undefined || now === undefined) return false;
    const { before, after, steady } = folderAt(path);
    if (!steady) return false;
    if (was === now) return true;
    const lines = await own(path, was, before);
    if (sizeOf(lines) < ENOUGH) return false;
    const alone = before.length === after.length && before.every(([name, oid]) => name === path || other.get(name) === oid);
    if (kept(lines, await linesIn(now)) < (alone ? REWRITTEN : CLOSE)) return false;
    const added = await Promise.all(after.filter(([name]) => !base.has(name)).map(([, one]) => linesIn(one)));
    return added.every((one) => kept(lines, one) < SAME);
  };
}

/** `base` の話 `path` が、`other` のどの名前になったかを返す口 */
export function storyFollower(base: StoryTree, other: StoryTree, read: ReadStory): (path: string) => Promise<StoryPlace> {
  const folderAt = compareFolders(base, other);
  const { linesIn, own: ownLines } = lineReader(read);

  return async (path) => {
    const { before, after, same, steady } = folderAt(path);
    const oid = base.get(path);
    if (oid === undefined) return undefined;
    if (same) return path;
    const now = other.get(path);
    const count = (list: Folder["before"]) => list.filter(([, one]) => one === oid).length;
    if (count(before) !== 1 || count(after) > 1) return undefined;
    if (now === oid) return path;
    const own = await ownLines(path, oid, before);
    if (sizeOf(own) < ENOUGH) return undefined;
    if (steady) {
      if (now === undefined || kept(own, await linesIn(now)) < CLOSE) return undefined;
      const added = await Promise.all(after.filter(([name]) => !base.has(name)).map(([, one]) => linesIn(one)));
      return added.every((lines) => kept(own, lines) < SAME) ? path : undefined;
    }
    const place = after.find(([, one]) => one === oid);
    if (place) return place[0];
    return now !== undefined && before.some(([, one]) => one === now) ? null : undefined;
  };
}

/** 1行も重ならないか。空の話は、何とも言えない */
export function sharesNoLine(before: string, after: string): boolean {
  const [a, b] = [linesOf(before), linesOf(after)];
  return a.length > 0 && b.length > 0 && kept(a, b) === 0;
}

/** 合本の中の同じ1話か。大半の行が残っていれば、その話を直しただけとみる */
export function isSamePart(before: string, after: string): boolean {
  return kept(linesOf(before), linesOf(after)) >= CLOSE;
}

/** 中身どうしが、同じ話を書き進めた物か（分かれる前の中身が半分より多く残っているか） */
export function isGrownFrom(before: string, after: string): boolean {
  return kept(linesOf(before), linesOf(after)) > SAME;
}

import { parseEpisodeFileName } from "./episodeParser";
import { isPreviousVersionsPath } from "./previousVersions";

/**
 * **話が、別の版でどの名前になったかを、中身で追う**（設計書5.5.18 の「投稿の記録」）。**純粋関数だけ。**
 *
 * 差し込み・入れ替え・改名は本文を変えないので、**1字も違わない中身が、同じフォルダーの話のファイルに1つだけ**
 * 在れば、そこへ動いたと言える。**それ以外は全部「分からない」**——次に書き出すとき1度訊くだけで済む。
 * 取り違えると、公開済みの話が2本出る・別の話の編集画面が開く。
 *
 * 似ている度合いで行き先を探さない（同じ前書きの話・直す前の写しへ移った）。似ている度合いは「その場で
 * 直しただけか」にだけ使い、**しきいで決めず、ほかの話と見比べる**（割合のしきいでは、ふつうに直した話の番号が消えた）。モバイル版の `postingStoryFollow.ts` と同じ決まり（12-25 に見直しを5回通した形）
 */

/** 作品の中の道（NFC）→ 中身の名前（git の blob など。同じ中身なら同じ字） */
export type StoryTree = ReadonlyMap<string, string>;

/**
 * 話の行き先。`undefined` は分からない。`null` は、行き先は分からないが、その名前には別の話が居る
 */
export type StoryPlace = string | undefined | null;

/** その話だけの文が、これより短ければ追わない（字数） */
const ENOUGH = 20;
/** 1字も違わない中身がこれだけ長ければ、ひな形だけの話ではない（ほかの話と見比べずに追う） */
const PLENTY = 1_000;
/** その話だけの文が、同じ名前の話にこれだけも残っていなければ、同じ話とは言わない（別の話でも偶然に重なる分） */
const TRACE = 0.1;
/** これより少ししか残っていなければ、その名前に居るのは別の話とみる */
const NOTHING = 0.02;
/** 切った文がこれより少ない話は、1字の直しで残りが0になる。別の話とは言い切らない */
const FEW = 4;
/** 元の中身がそのまま別の名前に在るとき、同じ名前の話にこれより多く残っていれば、そちらは直す前の写しとみる */
const MOSTLY = 0.5;
/** 同じ名前の話に、ほかのどの話より、これだけ（倍）多く残っていれば、その場で直しただけとみる */
const CLEARLY = 2;
/** 分かれる前の中身がこれより多く残っていれば、同じ話を書き進めた物とみる */
const GROWN = 0.5;
/** ひな形の文かを見るために読む、ほかの話の数 */
const NEIGHBORS = 12;

/**
 * 文を、句読点で細かく切る。**行で切らない**——段落の長い原稿は、誤字を1つ直すだけで段落ぜんぶが
 * 「違う行」になり、直しただけの話を別の話と読んでしまう
 */
const piecesOf = (text: string): string[] =>
  text.split(/[\s、。，．,.！？!?「」『』（）()…―]+/u).filter((piece) => piece !== "");
const sizeOf = (pieces: readonly string[]): number => pieces.reduce((total, piece) => total + piece.length, 0);
/** `before` の文のうち、`after` に残っている割合（字数で数える） */
const kept = (before: readonly string[], after: ReadonlySet<string>): number =>
  before.length === 0 ? 0 : sizeOf(before.filter((piece) => after.has(piece))) / sizeOf(before);
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
/** 話のファイルか（変換前の写しは、同じ中身でも話ではない） */
const isStory = (path: string): boolean =>
  /\.(txt|md)$/i.test(path) && !path.includes(".conflict-") && !isPreviousVersionsPath(path);

/**
 * `place` は、`path` の写しの名前か。差し込みや入れ替えで動いた話は、違う話数の名前になる。元の名前も残っていて、
 * 話数が無い（「丁の旧稿」）・同じ話数（「第4話 - コピー」）の名前なら、直す前の写しを残した物とみる
 */
function isCopyName(path: string, place: string): boolean {
  const chapterOf = (one: string): number | null => parseEpisodeFileName(one.slice(one.lastIndexOf("/") + 1)).chapterStart;
  const chapter = chapterOf(place);
  return chapter === null || chapter === chapterOf(path);
}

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
    const [names, contents] = [new Map(before), new Set(before.map(([, oid]) => oid))];
    // 前からの中身が、前とは違う名前に在れば動いている。同じ中身の下書きが2つ在って片方を直しただけなら、動いていない
    const steady = before.every(([name]) => now.has(name)) && after.every(([name, oid]) => names.get(name) === oid || !contents.has(oid));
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

interface Pieces {
  list: string[];
  set: ReadonlySet<string>;
}

/** 切った文の控え。読む口（1回の合流）ごとに持つ */
const cut = new WeakMap<ReadStory, Map<string, Promise<Pieces>>>();

function piecesIn(read: ReadStory, oid: string): Promise<Pieces> {
  const known = cut.get(read) ?? new Map<string, Promise<Pieces>>();
  cut.set(read, known);
  const made = known.get(oid) ?? read(oid).then((text) => {
    const list = piecesOf(text);
    return { list, set: new Set(list) };
  });
  known.set(oid, made);
  return made;
}

/** 1つの向きの見比べ。`root` は分かれる前の並び（`base` がそれ自身なら無い） */
interface View {
  base: StoryTree;
  other: StoryTree;
  read: ReadStory;
  root?: StoryTree;
}

/**
 * 並びの近い話にも在る文（ひな形・前書き）を除いた、その話だけの文。**分かれる前の話も見る**——同じひな形の
 * 話を片方で消していると、残った話のひな形が「その話だけの文」に見える
 */
async function ownPieces({ base, root, read }: View, path: string, oid: string): Promise<string[]> {
  // その話そのものは、ほかの話に数えない。名前が動いていれば（同じ中身が在る所）そちら、直してあれば同じ名前の所
  const nearIn = (tree: StoryTree): string[] => {
    const folder = folderOf(path);
    const order = [...tree].filter(([name]) => folderOf(name) === folder && isStory(name)).sort(([a], [b]) => (a < b ? -1 : 1));
    const same = order.findIndex(([, one]) => one === oid);
    const at = tree !== base && same >= 0 ? same : order.findIndex(([name]) => name === path);
    return order
      .map(([, one], index) => ({ one, far: Math.abs(index - at) }))
      .filter(({ far }) => far > 0)
      .sort((a, b) => a.far - b.far)
      .slice(0, NEIGHBORS)
      .map(({ one }) => one);
  };
  const near = [...nearIn(base), ...(root === undefined ? [] : nearIn(root))];
  const shared = await Promise.all([...new Set(near)].map((one) => piecesIn(read, one)));
  return (await piecesIn(read, oid)).list.filter((piece) => !shared.some(({ set }) => set.has(piece)));
}

/**
 * 同じ名前の所に残った割合と、ほかの話に残った割合を**見比べる**。割合だけで決めない——大きく直した話は
 * 少ししか残らず、隣へ動いた話は隣に多く残る。`gone` は、その名前に居るのが別の話（文はほかの話が持っているか、
 * どこにも残っていない）
 */
function compareKept(here: number, others: readonly number[]): "here" | "gone" | undefined {
  const most = Math.max(0, ...others);
  if (here >= TRACE && here >= most * CLEARLY) return "here";
  return here < NOTHING || (most >= TRACE && most >= here * CLEARLY) ? "gone" : undefined;
}

/** `base` の話 `path` の文を、`other` の同じ名前の話と、変わった・足された話の、どちらが多く持っているか */
async function whoHolds(view: View, folder: Folder, path: string): Promise<"here" | "gone" | undefined> {
  const { base, other, read } = view;
  const [was, now] = [base.get(path), other.get(path)];
  if (was === undefined) return undefined;
  // 同じ中身の下書きが並んでいれば、入れ替えて直したのか、直しただけかを見分けられない
  if (folder.before.filter(([, oid]) => oid === was).length > 1) return undefined;
  const own = await ownPieces(view, path, was);
  // その話だけの文が足りなければ、ひな形ばかりの話。もともと短いだけ（近くの話と同じ文が無い）なら比べられる
  if (sizeOf(own) < ENOUGH && own.length < (await piecesIn(read, was)).list.length) return undefined;
  const share = async (oid: string): Promise<number> => kept(own, (await piecesIn(read, oid)).set);
  const here = now === undefined ? 0 : await share(now);
  // 1字も違わない中身が別の名前に在る。差し込みで動いたのか、直す前の写しを残して直したのかは、
  // 同じ名前の話に大半が残っているかで分かれる（写しへ印を移すと、元の話が「まだ」に見える）
  const moved = folder.after.find(([name, oid]) => name !== path && oid === was);
  if (moved) {
    if (here > MOSTLY) return "here";
    // 写しを残して、元の話をほとんど書き直した。その名前の話を「別の話」とは言わない
    return here < TRACE && !(now !== undefined && isCopyName(path, moved[0])) ? "gone" : undefined;
  }
  const others = folder.after.filter(([name, oid]) => name !== path && base.get(name) !== oid);
  const answer = compareKept(here, await Promise.all(others.map(([, oid]) => share(oid))));
  return answer === "gone" && own.length < FEW ? undefined : answer;
}

/**
 * `base` の話 `path` が、`other` でも同じ名前のままか（直しただけか）を返す口。言えなければ false。
 *
 * **フォルダーのほかの話が動いていても、その話自身を見比べて決める**——後ろの話の名前を変えただけで、
 * 前の話の番号が消えていた
 */
export function storyStayer(view: View): (path: string) => Promise<boolean> {
  const { base, other } = view;
  const folderAt = compareFolders(base, other);
  return async (path) => {
    const [was, now] = [base.get(path), other.get(path)];
    if (was === undefined || now === undefined) return false;
    const folder = folderAt(path);
    // 同じ中身の下書きが並んでいれば、入れ替わっていても見分けられない
    if (was === now) return folder.steady || folder.before.filter(([, oid]) => oid === was).length === 1;
    return (await whoHolds(view, folder, path)) === "here";
  };
}

/** `other` の `path` に居るのは、`base` のその話ではない別の話か */
export function storyLeaver(view: View): (path: string) => Promise<boolean> {
  const { base, other } = view;
  const folderAt = compareFolders(base, other);
  return async (path) => (await whoHolds(view, folderAt(path), path)) === "gone";
}

/** `base` の話 `path` が、`other` のどの名前になったかを返す口 */
export function storyFollower(view: View): (path: string) => Promise<StoryPlace> {
  const { base, other, read } = view;
  const folderAt = compareFolders(base, other);
  return async (path) => {
    const { before, after, same, steady } = folderAt(path);
    const oid = base.get(path);
    if (oid === undefined) return undefined;
    if (same) return path;
    const now = other.get(path);
    const count = (list: Folder["before"]) => list.filter(([, one]) => one === oid).length;
    if (count(before) !== 1) return undefined;
    // 写しが足されていても、その名前に1字も違わず在るなら、その話はそこに居る
    if (now === oid) return path;
    const held = now === undefined ? "gone" : await whoHolds(view, folderAt(path), path);
    if (held === "here") return path;
    if (steady || count(after) > 1) return undefined;
    const place = after.find(([, one]) => one === oid);
    if (place) {
      if (now !== undefined && isCopyName(path, place[0])) return undefined;
      // 同じ名前の話にも半端に残っている。写しか、動いたのか決めない
      if (held === undefined && sizeOf(await ownPieces(view, path, oid)) >= ENOUGH) return undefined;
      // 短い話は、ひな形だけの下書きかもしれない。ほかの話に無い文が足りなければ追わない
      if (sizeOf((await piecesIn(read, oid)).list) >= PLENTY || sizeOf(await ownPieces(view, path, oid)) >= ENOUGH) return place[0];
      return undefined;
    }
    if (sizeOf(await ownPieces(view, path, oid)) < ENOUGH) return undefined;
    return now !== undefined && before.some(([, one]) => one === now) ? null : undefined;
  };
}

/** 1つのファイルに入った話。鍵（話数か並び）→ 文 */
export type Parts = ReadonlyMap<number, string>;

/**
 * 1つのファイルに入った話が、並びの同じ所にそのまま居るかを返す口。**文は1度だけ切る**——話も印も何百も在ると、
 * 印ごとに切り直して何秒も固まる
 */
export function partStayer(before: Parts, after: Parts): (key: number) => boolean {
  const cutParts = (parts: Parts): Map<number, Pieces> =>
    new Map([...parts].map(([key, text]) => {
      const list = piecesOf(text);
      return [key, { list, set: new Set(list) }] as const;
    }));
  let ready: { was: Map<number, Pieces>; changed: Map<number, Pieces>; seen: Map<string, number> } | undefined;
  const prepare = (): NonNullable<typeof ready> => {
    if (ready) return ready;
    const was = cutParts(before);
    /** その文を持つ話の数 */
    const seen = new Map<string, number>();
    for (const { set } of was.values()) for (const piece of set) seen.set(piece, (seen.get(piece) ?? 0) + 1);
    ready = { was, seen, changed: cutParts(new Map([...after].filter(([key, text]) => before.get(key) !== text))) };
    return ready;
  };
  return (key) => {
    const [was, now] = [before.get(key), after.get(key)];
    if (was === undefined || now === undefined) return false;
    if (was === now) return true;
    const { was: cutBefore, changed, seen } = prepare();
    const own = (cutBefore.get(key)?.list ?? []).filter((piece) => seen.get(piece) === 1);
    if (sizeOf(own) < ENOUGH) return false;
    const share = (one: number): number => kept(own, changed.get(one)?.set ?? new Set());
    return compareKept(share(key), [...changed.keys()].filter((one) => one !== key).map(share)) === "here";
  };
}

/** 中身どうしが、同じ話を書き進めた物か */
export function isGrownFrom(before: string, after: string): boolean {
  return kept(piecesOf(before), new Set(piecesOf(after))) > GROWN;
}

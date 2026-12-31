import { parseEpisodeFileName } from "./episodeParser";
import { isRecord } from "./isRecord";
import { parseRecord, sameValue, stableText } from "./jsonCompare";
import { detectJsonFileFormat, formatJsonForFile } from "./jsonFileFormat";
import { parseCollectedFile } from "./collectedFile";
import { compareFolders, isGrownFrom, partStayer, storyFollower, storyLeaver, storyStayer, type ReadStory, type StoryPlace, type StoryTree } from "./postingStoryFollow";
import { isPostingLedgerPath } from "./postingStoryShift";
import { decideSettingsConflict } from "./settingsConflictRule";
import { foldAddedSites, parsePostingLedger, POSTING_SCHEMA_VERSION, postingEpisodeKey } from "../models/posting";
import { unfoldAddedSites } from "../models/postingAddedSites";

/**
 * **話数で呼ぶ作品の投稿の記録を、2台の話の並びが違っても合わせる**（設計書5.5.18）。**純粋関数だけ。**
 *
 * 記録は話をファイルの名前で指す。片方で話を差し込むと「第4話」が別の話になるので、記録だけを見て合わせると、
 * 印と番号が別の話に付く（公開済みの話が「まだ」に見えて2本目を出させ、［出し直し］は別の話の編集画面を開く）。
 * git が行で黙って合わせた回も同じことが起きる。
 *
 * そこで、**分かれる前・この PC・もう1台の印を、合わせ終わった話の並び（`merged`）へ中身で移し**、同じ話どうしで
 * 3つの版を比べる。どちらの PC で差し込んでも、決まりは1つで済む。
 *
 * **行き先の分からない印**は、元の名前に残して番号と指紋を外し、そのサイトの印の全部に `answeredAlone`
 * （出したことは言えるが、次の話が未公開だという根拠にはしない）を付ける。払うのは、次に書き出すとき1度訊かれることだけ
 */
type Json = Record<string, unknown>;

export interface PostingTrees {
  /** 作品の中の道（NFC）→ 中身の名前 */
  base: StoryTree;
  ours: StoryTree;
  theirs: StoryTree;
  /** 合わせ終わった話の並び（残す文を選び終えたあと） */
  merged: StoryTree;
  read: ReadStory;
  /**
   * 残す文がまだ決まっていない話（ドライブの道だけ。git は全部決まってから合わせる）。あとで別の話の文が
   * 入りうるので、この名前の印は、どの話の物とも決めない
   */
  unsettled?: ReadonlySet<string>;
  /** いま置いてある記録（`now`）の名前が指す並び。合わせ終わった並びと違うときだけ */
  now?: StoryTree;
}

/** ドライブの道だけの決まり */
export interface PostingMergeRules {
  /** 印のほかの欄を決められなければ、この PC の物のままにして、印だけは合わせる（選ぶのを待たない） */
  keepOurRest?: boolean;
  /**
   * 行き先の分からない印が付いたサイト。3台以上を1台ずつ順に合わせるとき、次の回へ渡す——印を外して記録が
   * 空になると、分からない印が在ったこと自体が次の回から見えない
   */
  doubts?: Set<unknown>;
}

/** 合わせて書いたときに、作者へ出す知らせ */
export const POSTINGS_MERGED = "2台の投稿の記録を、話の並びに合わせて両方とも残しました";

export interface PostingTexts {
  /** 作品の中の道 */
  path: string;
  /** 分かれる前の記録。無ければ、2台で別々に作った */
  base?: string;
  ours: string;
  theirs: string;
  /**
   * いま置いてある記録。合流の途中で［投稿しました］を押した分は、どの版にも無くここにだけ在る。
   * 話の名前は、合わせ終わった並びのもの
   */
  now?: string;
}

const EMPTY: Json = { schemaVersion: POSTING_SCHEMA_VERSION, sites: [], posts: [] };
/** まだ何も記録していない PC の記録 */
export const EMPTY_POSTING_TEXT = JSON.stringify(EMPTY);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

function readLedger(text: string): Json | undefined {
  const written = parseRecord(text.replace(/^\ufeff/u, ""));
  if (!written) return undefined;
  try {
    const raw = foldAddedSites(written);
    if (raw.schemaVersion !== POSTING_SCHEMA_VERSION) return undefined;
    parsePostingLedger(raw);
    return raw;
  } catch {
    return undefined;
  }
}

const pathOf = (record: Json): string => String(record.episodePath).normalize("NFC");
/** 1ファイルに何話も入っているうちの1話か */
const isPart = (record: Json): boolean => typeof record.chapter === "number" || typeof record.order === "number";
const keyOf = (record: Json): string =>
  `${String(record.site)}\u0000${postingEpisodeKey(record as never).normalize("NFC")}`;
const alone = (post: Json): Json => ({ ...post, answeredAlone: true });
/** 行き先の分からない印。別の話に付いたままになる番号・貼り込みの札・指紋を外す */
const unplaced = ({ siteEpisodeId: _id, siteEpisodeIdChecked: _checked, postRef: _ref, bodyHash: _body, titleHash: _title, ...post }: Json): Json => alone(post);
const moved = (record: Json, to: string): Json => (to === pathOf(record) ? record : { ...record, episodePath: to });
/** 話の名前のほかは同じか */
const sameButPlace = (a: Json, b: Json): boolean => sameValue({ ...a, episodePath: "" }, { ...b, episodePath: "" });
/** 同じ1回の投稿を指す印か（番号はあとから届くことがある） */
const sameEvent = (a: Json, b: Json): boolean =>
  a.site === b.site &&
  a.postedAt === b.postedAt &&
  a.importedBaseline === b.importedBaseline &&
  (a.siteEpisodeId === undefined || b.siteEpisodeId === undefined || a.siteEpisodeId === b.siteEpisodeId);

/** 話数で呼ぶ名前か（日付は話数ではない） */
const isCounted = (path: string): boolean => parseEpisodeFileName(path.split("/").at(-1) ?? "").chapterStart !== null;
/** 話数で呼ぶ話の記録か（合本の中の1話も） */
export function isCountedRecord(record: Json): boolean {
  return isPart(record) || isCounted(pathOf(record));
}

/** 分かれる前から、足した・無くなった・変わった、話数で呼ぶ話の記録 */
function changedRecords(base: Json, side: Json): Json[] {
  const all = (raw: Json): Json[] => [...listOf(raw.posts), ...listOf(raw.revisions)];
  const missingIn = (from: readonly Json[], other: readonly Json[]): Json[] => {
    const held = new Set(other.map(stableText));
    return from.filter((record) => !held.has(stableText(record)));
  };
  return [...missingIn(all(base), all(side)), ...missingIn(all(side), all(base))];
}

/**
 * 同じ中身の話（ひな形だけの下書き）が並ぶ所で、並びが動いたかもしれないか。
 *
 * 「第2話の前へ1話差し込み、第4話を消した」は、第2〜4話が同じ中身だと、名前も残りの中身も前とそろい、
 * 「第2話を書いた」だけの回と見分けられない。同じ中身の仲間が1つでも変わっていれば、動いたかもしれないとみる
 */
function maybeSlid(base: StoryTree, to: StoryTree, path: string): boolean {
  const own = base.get(path);
  if (own === undefined) return false;
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  return [...base].some(
    ([name, oid]) => oid === own && name !== path && name.slice(0, name.lastIndexOf("/") + 1) === folder && to.get(name) !== oid
  );
}

/**
 * ここで合わせる回か。話数で呼ぶ話の記録を**両方が変えた**か、**片方が変え、もう片方でその話か並びが変わった**とき。
 * それ以外（日付や題で呼ぶ話・片方だけの変更）は、今までの決まり（`ledgerListMerge.ts`）と git の合わせ方で足りる
 */
export function needsStoryMerge(texts: PostingTexts, trees: Omit<PostingTrees, "read" | "merged">): boolean {
  const [base, ours, theirs] = [texts.base === undefined ? EMPTY : readLedger(texts.base), readLedger(texts.ours), readLedger(texts.theirs)];
  if (!base || !ours || !theirs) return false;
  const [allMine, allOther] = [changedRecords(base, ours), changedRecords(base, theirs)];
  const [mine, other] = [allMine.filter(isCountedRecord), allOther.filter(isCountedRecord)];
  if (mine.length > 0 && other.length > 0) return !sameValue(mine.map(stableText).sort(), other.map(stableText).sort());
  const shifted = (records: readonly Json[], from: StoryTree, to: StoryTree): boolean => {
    const at = compareFolders(trees.base, to);
    return records.some((record) => {
      const path = pathOf(record);
      // 日付や題で呼ぶ話はずれない。もう片方で名前が変わった（話数の名前になった）ときだけ見る
      if (!isCountedRecord(record)) return trees.base.has(path) && !to.has(path);
      // 同じ名前の話を、両方で別々に足した
      if (!trees.base.has(path)) return (to.has(path) && to.get(path) !== from.get(path)) || !at(path).steady;
      return to.get(path) !== trees.base.get(path) || !at(path).steady || maybeSlid(trees.base, to, path);
    });
  };
  return shifted(allMine, trees.ours, trees.theirs) || shifted(allOther, trees.theirs, trees.ours);
}

/** 印のほかの欄（投稿先・作品情報・順位など）は、今までの決まりのまま。合わせられなければ undefined */
function mergeRest(path: string, base: Json | undefined, ours: Json, theirs: Json): Json | undefined {
  const bare = ({ nothingPostedYet: _answer, revisions: _revisions, ...rest }: Json): string =>
    JSON.stringify({ ...rest, posts: [] });
  const decision = decideSettingsConflict({
    path,
    ...(base === undefined ? {} : { base: bare(base) }),
    ours: bare(ours),
    theirs: bare(theirs),
  });
  if (decision.side === "conflict") return undefined;
  const picked = parseRecord(decision.side === "merged" ? decision.text : bare(decision.side === "ours" ? ours : theirs));
  return picked && foldAddedSites(picked);
}

/** 印を除いた所まで合わせられるか。合わせられなければ、今までどおり作者が選ぶ */
export function canMergePosting(texts: PostingTexts): boolean {
  return mergeableParts(texts) === "all";
}

/** どこまで合わせられるか。`posts` は、印は合わせられるが、投稿先などのほかの欄は作者が選ぶ。`none` は読めない */
export function mergeableParts(texts: PostingTexts): "all" | "posts" | "none" {
  const base = texts.base === undefined ? undefined : readLedger(texts.base);
  const [ours, theirs] = [readLedger(texts.ours), readLedger(texts.theirs)];
  if (!ours || !theirs || (texts.base !== undefined && !base)) return "none";
  return mergeRest(texts.path, base, ours, theirs) === undefined ? "posts" : "all";
}

const MARK_FIELDS = ["posts", "revisions", "nothingPostedYet"];
/** 印は `marks` の物、ほかの欄（投稿先など）は `rest` の物にした記録。作者が投稿先だけを選ぶときに使う */
export function withPostingRest(marks: string, rest: string): string | undefined {
  const [from, to] = [readLedger(marks), readLedger(rest)];
  if (!from || !to) return undefined;
  const only = (raw: Json, held: boolean): Json => Object.fromEntries(Object.entries(raw).filter(([key]) => MARK_FIELDS.includes(key) === held));
  return formatJsonForFile({ ...only(to, false), ...only(from, true) }, detectJsonFileFormat(new TextEncoder().encode(rest)));
}

/**
 * 同じ中身の記録を持つ2台で、話の並びが違い、記録の名前が別の話を指していないか。
 *
 * 1.37.1 までの同期や、製品の外での改名で起きる。どちらの並びの名前かは言えない
 */
export function namesDisagree(text: string, a: StoryTree, b: StoryTree): boolean {
  const ledger = readLedger(text);
  if (!ledger) return false;
  const at = compareFolders(a, b);
  return listOf(ledger.posts).some((post) => {
    const [mine, other] = [a.get(pathOf(post)), b.get(pathOf(post))];
    return isCountedRecord(post) && mine !== undefined && other !== undefined && mine !== other && !at(pathOf(post)).steady;
  });
}

/**
 * 話の並びを見なくても、**ここで合わせると言える**投稿の記録か（話数で呼ぶ話の記録を、両方が変えた）。
 * 合わせる前の見込み（作者が選ぶ件数）に使う
 */
export function settlesWithStories(texts: PostingTexts): boolean {
  if (!isPostingLedgerPath(texts.path)) return false;
  const none: StoryTree = new Map();
  return needsStoryMerge(texts, { base: none, ours: none, theirs: none }) && canMergePosting(texts);
}

/** 分かれる前から同じ中身の話が2つ以上在ったか（空の下書き・ひな形だけの話）。中身では見分けられない */
const isTwin = (base: StoryTree, oid: string | undefined): boolean =>
  oid !== undefined && [...base.values()].filter((one) => one === oid).length > 1;

/** `side` の話が、合わせ終わった並びのどこに在るか */
function placerOf(side: StoryTree, other: StoryTree, trees: PostingTrees): (record: Json) => Promise<StoryPlace> {
  const { base, merged, read } = trees;
  const otherAt = compareFolders(base, other);
  const settledView = { base: side, other: merged, read, root: base };
  const toMerged = storyFollower(settledView);
  const toOther = storyFollower({ base, other, read });
  const otherStayed = storyStayer({ base, other, read });
  const sideStayed = storyStayer({ base, other: side, read });
  const mergedStayed = storyStayer(settledView);
  const mergedLeft = storyLeaver(settledView);
  const known = new Map<string, Promise<StoryPlace>>();
  const parts = new Map<string, Promise<(key: number) => boolean>>();

  const find = async (path: string): Promise<StoryPlace> => {
    const place = await follow(path);
    const [own, now] = [side.get(path), merged.get(path)];
    if (place !== undefined || own === undefined || now === undefined || own === now) return place;
    // 行き先は決められないが、その名前に在るのは別の話（消した所へ別の話を書いた・隣の話が来た）
    return (await mergedLeft(path)) ? null : undefined;
  };
  const follow = async (path: string): Promise<StoryPlace> => {
    const own = side.get(path);
    const now = merged.get(path);
    // 前から話のファイルが無い記録（消した話・古い名前）。どの話の物でもないので、動かさない
    if (own === undefined) return now === undefined ? path : undefined;
    // 同じ中身の仲間が動いたかもしれないなら、名前がそろっていても、どの話の物か決めない
    if (isCounted(path) && own === base.get(path) && maybeSlid(base, other, path)) return undefined;
    // もう片側で並びが動いていなければ、残っているのはこちらの並び
    if (otherAt(path).steady) {
      if (now === own) return path;
      // もう片側か両方が、その場で直した
      const untouchedHere = own === base.get(path) && !isTwin(base, own);
      if (now !== undefined && (untouchedHere || (await sideStayed(path))) && (await otherStayed(path))) {
        // 残ったのが、もう片側の直しか、両方の直しを合わせた文か（合流の途中で差し込まれた別の話ではないか）
        if (now === other.get(path) || (await mergedStayed(path))) return path;
      }
      // 同じ名前の話を両方で別々に足し、もう片側の話が残った
      if (now !== undefined && !base.has(path) && now === other.get(path)) {
        return (await toMerged(path)) ?? null;
      }
    }
    const place = await toMerged(path);
    // 同じ中身の下書きが並んでいた話は、中身がそのまま残っているときだけ追う（隣の下書きを直した物と見分けられない）
    const twin = isTwin(base, own) || isTwin(base, base.get(path));
    if (typeof place === "string" && twin && merged.get(place) !== own) return undefined;
    if (place !== undefined) return place;
    // こちらで書き進めた話。分かれる前の中身がもう片側でどこへ動いたかを見る（そこにその中身が残っているときだけ）
    const before = base.get(path);
    if (before === undefined) return undefined;
    if (before !== own) {
      if (!isGrownFrom(await read(before), await read(own))) return undefined;
    }
    const went = await toOther(path);
    if (typeof went !== "string") return went;
    return merged.get(went) === other.get(went) ? went : undefined;
  };

  /** 1ファイルの中の1話。同じ番号の所に、同じ話の文が在るときだけ「そのまま」と言う */
  const findPart = async (record: Json): Promise<StoryPlace> => {
    const path = pathOf(record);
    const [own, now] = [side.get(path), merged.get(path)];
    if (own === now) return path;
    if (own === undefined || now === undefined) return undefined;
    const field = typeof record.chapter === "number" ? "chapter" : "order";
    const partsIn = async (oid: string): Promise<Map<number, string>> => {
      const out = new Map<number, string>();
      const twice = new Set<number>();
      for (const one of parseCollectedFile(await read(oid)) ?? []) {
        const key = one[field];
        if (typeof key !== "number") continue;
        if (out.has(key)) twice.add(key);
        out.set(key, one.body);
      }
      // 同じ番号の話が2つ在れば、どちらか言えない
      for (const key of twice) out.delete(key);
      return out;
    };
    const known = `${field}\u0000${path}`;
    const stayed = parts.get(known) ?? Promise.all([partsIn(own), partsIn(now)]).then(([before, after]) => partStayer(before, after));
    parts.set(known, stayed);
    return (await stayed)(record[field] as number) ? path : undefined;
  };

  const waiting = (path: string): boolean => trees.unsettled?.has(path) === true;
  return async (record) => {
    const path = pathOf(record);
    if (waiting(path)) return undefined;
    if (isPart(record)) return findPart(record);
    const held = known.get(path) ?? find(path);
    known.set(path, held);
    const place = await held;
    return typeof place === "string" && waiting(place) ? undefined : place;
  };
}

/** 1台の印を、合わせ終わった並びへ移した物 */
interface PlacedMark {
  /** その PC での印 */
  post: Json;
  place: StoryPlace;
}

/** `a` を `b` より採るか。時刻があとの物。同じなら字の順（どちらの PC でも同じ物を選ぶ） */
const comesLater = (a: Json, b: Json): boolean =>
  a.postedAt === b.postedAt ? stableText(a) > stableText(b) : String(a.postedAt) > String(b.postedAt);

/** 同じ話の印が、両方で変わっている。`doubt` は、次の話の根拠にできない */
function mergeSamePost(base: Json | undefined, ours: Json, theirs: Json): { post: Json; doubt: boolean } {
  if (sameButPlace(ours, theirs)) return { post: theirs, doubt: false };
  if (base && sameButPlace(base, ours)) return { post: theirs, doubt: false };
  if (base && sameButPlace(base, theirs)) return { post: ours, doubt: false };
  // 実際に投稿した印を、「もう出している」の答えより優先する。番号などは、もう片方の分を足す
  if ((ours.importedBaseline === true) !== (theirs.importedBaseline === true)) {
    const [real, answer] = ours.importedBaseline === true ? [theirs, ours] : [ours, theirs];
    const { importedBaseline: _mark, answeredAlone: _alone, ...held } = answer;
    return { post: { ...held, ...real }, doubt: false };
  }
  // どちらの PC で合わせても同じ物になるように、あとの時刻の印を上に重ねる
  const post = comesLater(ours, theirs) ? { ...theirs, ...ours } : { ...ours, ...theirs };
  const differs = ["siteEpisodeId", "postRef"].some(
    (field) => ours[field] !== undefined && theirs[field] !== undefined && !sameValue(ours[field], theirs[field])
  );
  // 「ここまで出した」の印と答えが並んだら、弱いほう（どちらにも印があるときだけ強いまま）
  if ((ours.answeredAlone === true) !== (theirs.answeredAlone === true)) return { post: alone(post), doubt: false };
  return { post, doubt: differs || (ours.postedAt !== theirs.postedAt && ours.importedBaseline !== true) };
}

/**
 * 両方の印を残して合わせた記録。読めない・印のほかの欄を決められないときは undefined（作者が選ぶ）
 */
export async function mergePostingLedgers(texts: PostingTexts, trees: PostingTrees, rules: PostingMergeRules = {}): Promise<string | undefined> {
  const base = texts.base === undefined ? undefined : readLedger(texts.base);
  const [ours, theirs] = [readLedger(texts.ours), readLedger(texts.theirs)];
  if (!ours || !theirs || (texts.base !== undefined && !base)) return undefined;
  const together = mergeRest(texts.path, base, ours, theirs) ?? (rules.keepOurRest ? ours : undefined);
  if (!together) return undefined;
  const now = texts.now === undefined ? undefined : readLedger(texts.now);
  // いま置いてある物が読めなければ、上書きしない（作者が直している途中かもしれない）
  if (texts.now !== undefined && !now) return undefined;
  // 合流の途中で順位や作品情報が書き足されていれば、いま置いてある物を採る
  const fields = ({ posts: _posts, revisions: _revisions, nothingPostedYet: _answer, ...held }: Json): Json => held;
  const written = now !== undefined && ![ours, theirs].some((side) => sameValue(fields(side), fields(now)));
  const rest = written ? fields(now) : together;

  const placeOurs = placerOf(trees.ours, trees.theirs, trees);
  const placeTheirs = placerOf(trees.theirs, trees.ours, trees);
  const placeAll = (posts: readonly Json[], place: (record: Json) => Promise<StoryPlace>): Promise<PlacedMark[]> =>
    Promise.all(posts.map(async (post) => ({ post, place: await place(post) })));
  const was = listOf(base?.posts);
  const mine = await placeAll(listOf(ours.posts), placeOurs);
  const other = await placeAll(listOf(theirs.posts), placeTheirs);

  // 両方が同じ印を同じ名前で持っているのに、並びが違って別の話を指す。どちらが正しいか言えない
  for (const one of mine) {
    const twin = other.find(({ post }) => sameValue(post, one.post));
    if (typeof one.place !== "string" || typeof twin?.place !== "string" || one.place === twin.place) continue;
    if (isPart(one.post)) continue;
    [one.place, twin.place] = [undefined, undefined];
  }

  /** 行き先の分からない印が付いたサイト。そのサイトの印は、どれも次の話の根拠にしない */
  const doubtful = rules.doubts ?? new Set<unknown>();
  /** 前の同期で弱めた印。もう一度の同期で、守りが外れないように弱いままにする */
  const weakened = ({ post }: PlacedMark): boolean => {
    if (post.answeredAlone !== true) return false;
    const before = was.filter((one) => sameEvent(one, post));
    return before.length > 0 ? before.every((one) => one.answeredAlone !== true) : post.importedBaseline !== true;
  };
  for (const mark of [...mine, ...other]) if (weakened(mark)) doubtful.add(mark.post.site);

  const settled = new Map<string, Json>();
  const placedKey = ({ post, place }: PlacedMark): string | undefined =>
    typeof place === "string" ? keyOf(moved(post, place)) : undefined;
  const byKey = (marks: readonly PlacedMark[]): Map<string, PlacedMark> => {
    const out = new Map<string, PlacedMark>();
    for (const mark of marks) {
      const key = placedKey(mark);
      if (key === undefined) continue;
      // 1つの話に印が2つ来た。どちらがその話の物か決められないので、あとの物は分からない側に回す
      if (out.has(key)) mark.place = undefined;
      else out.set(key, mark);
    }
    return out;
  };
  const [mineAt, otherAt] = [byKey(mine), byKey(other)];
  /** 分かれる前から在る印か（話の名前は変わっていてよい） */
  const untouched = (post: Json): boolean => was.some((one) => sameButPlace(one, post));
  /** もう片側に、同じ投稿の印がまだ在るか */
  const heldBy = (marks: readonly PlacedMark[], post: Json): boolean => marks.some((one) => sameEvent(one.post, post));

  const [oursToTheirs, theirsToOurs] = [
    storyFollower({ base: trees.ours, other: trees.theirs, read: trees.read, root: trees.base }),
    storyFollower({ base: trees.theirs, other: trees.ours, read: trees.read, root: trees.base }),
  ];
  /**
   * この印が、もう片側では別の話の名前に付いているだけか。まとめて付けた印は日時もサイトも同じなので、
   * **こちらにも同じ話の印がある物は数えない**——数えると、外した印が隣の話の印を理由に戻る（6.68.11）
   */
  const movedElsewhere = (post: Json, ofOurs: boolean): boolean => {
    const [marks, held] = ofOurs ? [other, mineAt] : [mine, otherAt];
    return marks.some((one) => {
      if (!sameEvent(one.post, post)) return false;
      const key = placedKey(one);
      return key === undefined || !held.has(key);
    });
  };
  /**
   * もう片側が、話は残したまま投稿の印だけを外したか。**話ごと消しただけなら false**——作者がその話を残すと
   * 選べば、公開済みの話が「まだ」に見える
   */
  const takenOff = async (post: Json, place: string, ofOurs: boolean): Promise<boolean> => {
    if (!untouched(post) || movedElsewhere(post, ofOurs)) return false;
    // 残ったのがもう片側の文そのものなら、その文の印は、もう片側の記録が知っている（消した所へ別の話を書いた）
    if (trees.merged.get(place) === (ofOurs ? trees.theirs : trees.ours).get(place)) return true;
    const [from, to] = ofOurs ? [trees.ours, trees.theirs] : [trees.theirs, trees.ours];
    const path = pathOf(post);
    if (from.get(path) === to.get(path)) return true;
    if (isPart(post) || isTwin(trees.base, trees.base.get(path))) return false;
    return typeof (await (ofOurs ? oursToTheirs : theirsToOurs)(path)) === "string";
  };

  // 1. 行き先の分かる印。もう1台の並びの順に置き、この PC だけの印を後ろに足す
  for (const key of new Set([...otherAt.keys(), ...mineAt.keys()])) {
    const [o, t] = [mineAt.get(key), otherAt.get(key)];
    if (o && t) {
      const before = was.find((one) => sameEvent(one, o.post) && sameEvent(one, t.post)) ??
        was.find((one) => sameButPlace(one, o.post) || sameButPlace(one, t.post));
      const { post, doubt } = mergeSamePost(before, o.post, t.post);
      if (doubt) doubtful.add(post.site);
      settled.set(key, moved(post, t.place as string));
      continue;
    }
    const only = (o ?? t) as PlacedMark;
    if (await takenOff(only.post, only.place as string, o !== undefined)) continue;
    settled.set(key, moved(only.post, only.place as string));
  }

  // 2. 行き先の分からない印。分かる印を全部置いてから、空いた名前にだけ置く
  const placed = (): Json[] => [...settled.values()];
  const guessed = new Set<string>();
  for (const [marks, others] of [[other, mine], [mine, other]] as const) {
    for (const { post, place } of marks) {
      if (typeof place === "string") continue;
      if (untouched(post)) {
        // もう片側で話ごと消した印（合わせた並びにも、もう居ない）と、もう片側の同じ印を置けた分は、これで足りている
        if (!heldBy(others, post) && (place === null || !trees.merged.has(pathOf(post)))) continue;
        if (post.siteEpisodeId !== undefined && placed().some((one) => one.siteEpisodeId === post.siteEpisodeId && one.site === post.site)) continue;
      }
      doubtful.add(post.site);
      if (place === null) continue;
      if (post.siteEpisodeId !== undefined && placed().some((one) => one.siteEpisodeId === post.siteEpisodeId && one.site === post.site)) continue;
      const key = keyOf(post);
      const held = settled.get(key);
      const bare = unplaced(post);
      if (held !== undefined && !(guessed.has(key) && comesLater(bare, held))) continue;
      settled.set(key, bare);
      guessed.add(key);
    }
  }
  // 3. 合流の途中で付けた印
  const known = [...was, ...listOf(ours.posts), ...listOf(theirs.posts)];
  const placeNow = trees.now && storyFollower({ base: trees.now, other: trees.merged, read: trees.read, root: trees.base });
  for (const post of listOf(now?.posts)) {
    if (!known.some((one) => sameEvent(one, post))) {
      const place = placeNow === undefined || trees.now?.get(pathOf(post)) === trees.merged.get(pathOf(post)) ? pathOf(post) : await placeNow(pathOf(post));
      if (typeof place === "string") {
        settled.set(keyOf(moved(post, place)), moved(post, place));
        continue;
      }
      doubtful.add(post.site);
      if (place === undefined && !settled.has(keyOf(post))) settled.set(keyOf(post), unplaced(post));
      continue;
    }
    // 前からの印に、合流の途中で番号が届いた。その印の話の名前は、もう動いているかもしれないので、同じ1回の
    // 投稿で探す。まとめて付けた印（日時が同じ）が並んでいれば、どれの番号か決めない
    if (post.siteEpisodeId === undefined || known.some((one) => one.site === post.site && one.siteEpisodeId === post.siteEpisodeId)) continue;
    const same = [...settled].filter(([, one]) => one.siteEpisodeId === undefined && sameEvent(one, post));
    if (same.length === 1) settled.set(same[0][0], { ...same[0][1], siteEpisodeId: post.siteEpisodeId });
  }
  const posts = placed().map((post) => (doubtful.has(post.site) ? alone(post) : post));

  // 出し直しは足すだけの履歴。話の行き先へ移して、両方の分を残す
  const revisions: Json[] = [];
  const add = async (records: readonly Json[], place: (record: Json) => Promise<StoryPlace>): Promise<void> => {
    for (const record of records) {
      const to = await place(record);
      if (to === null) continue;
      const { bodyHash: _body, titleHash: _title, ...bare } = record;
      const one = to === undefined ? bare : moved(record, to);
      if (!revisions.some((held) => sameValue(held, one))) revisions.push(one);
    }
  };
  await add(listOf(theirs.revisions), placeTheirs);
  const wasRevised = listOf(base?.revisions);
  await add(listOf(ours.revisions).filter((one) => !wasRevised.some((held) => sameButPlace(held, one))), placeOurs);

  const revised = [...wasRevised, ...listOf(ours.revisions), ...listOf(theirs.revisions)];
  for (const one of listOf(now?.revisions)) {
    if (revised.some((held) => sameButPlace(held, one))) continue;
    const place = placeNow && !isPart(one) ? await placeNow(pathOf(one)) : pathOf(one);
    if (place !== null) revisions.push(place === undefined ? one : moved(one, place));
  }

  // 「まだ1話も出していない」の答えは、両側が今もそう言い、印の無いサイトだけに残す
  const answerOf = (side: Json): Json | undefined => (isRecord(side.nothingPostedYet) ? side.nothingPostedYet : undefined);
  const sitesOf = (side: Json): unknown[] => {
    const sites = answerOf(side)?.sites;
    return Array.isArray(sites) ? sites : [];
  };
  const quiet = sitesOf(theirs).filter((site) => sitesOf(ours).includes(site) && !posts.some((post) => post.site === site));

  const value: Json = {
    ...rest,
    posts,
    ...(revisions.length > 0 || Array.isArray(ours.revisions) || Array.isArray(theirs.revisions) ? { revisions } : {}),
    ...(quiet.length > 0 ? { nothingPostedYet: { ...answerOf(theirs), sites: quiet } } : {}),
  };
  const text = formatJsonForFile(unfoldAddedSites(value), detectJsonFileFormat(new TextEncoder().encode(texts.ours)));
  return readLedger(text) ? text : undefined;
}

/**
 * 話だけが進んで記録を書けていない間に、作者が記録を直していた分を分ける（`PendingPosting`）。
 *
 * - `ours`：前からの印に、作者の直し（外した・欄を足した）を当てた物。話の名前は前の並びのまま
 * - `added`：新しく付けた印だけの物。話の名前は、付けたときの並び
 *
 * 番号を直した印・番号を付けた印は、番号を外す。その名前に見えていたのは別の話で、どちらの話の番号のつもりかは言えない
 */
export function resumePosting(held: string, current: string): { ours: string; added: string } | undefined {
  const [before, now] = [readLedger(held), readLedger(current)];
  if (!before || !now) return undefined;
  const left = listOf(now.posts);
  const take = (test: (one: Json) => boolean): Json | undefined => {
    const at = left.findIndex(test);
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
  const isSame = (a: Json) => (b: Json): boolean =>
    a.site === b.site && a.postedAt === b.postedAt && a.importedBaseline === b.importedBaseline && a.chapter === b.chapter && a.order === b.order;
  // まとめて付けた印は日時が同じなので、変わっていない物・名前が同じ物から先に組にする
  const olds = listOf(before.posts);
  const pairs = new Map<Json, Json>();
  const rules: ((old: Json) => (one: Json) => boolean)[] = [
    (old) => (one) => sameValue(old, one),
    (old) => (one) => isSame(old)(one) && old.siteEpisodeId !== undefined && old.siteEpisodeId === one.siteEpisodeId,
    (old) => (one) => isSame(old)(one) && pathOf(old) === pathOf(one),
    (old) => isSame(old),
  ];
  for (const rule of rules) {
    for (const old of olds) {
      const found = pairs.has(old) ? undefined : take(rule(old));
      if (found) pairs.set(old, found);
    }
  }
  const posts = olds.flatMap((old) => {
    const found = pairs.get(old);
    if (found === undefined) {
      // 同じ名前の話を新しく投稿した。前の印を外したのではなく、差し込んだ話に付けて、置き場所が重なった
      return left.some((one) => keyOf(one) === keyOf(old)) ? [old] : [];
    }
    return [moved(found.siteEpisodeId !== old.siteEpisodeId ? unplaced(found) : found, pathOf(old))];
  });
  const known = listOf(before.revisions);
  return {
    ours: JSON.stringify({ ...now, posts, ...(before.revisions === undefined ? {} : { revisions: known }) }),
    added: JSON.stringify({ ...now, posts: left, revisions: listOf(now.revisions).filter((one) => !known.some((held) => sameButPlace(held, one))) }),
  };
}

/** 2つの記録が、並びのほかは同じ中身か（書き直さなくてよいか） */
export function samePostingLedger(left: string, right: string): boolean {
  const [a, b] = [readLedger(left), readLedger(right)];
  if (!a || !b) return false;
  const shape = (raw: Json): Json => ({
    ...raw,
    posts: listOf(raw.posts).map(stableText).sort(),
    revisions: listOf(raw.revisions).map(stableText).sort(),
  });
  return sameValue(shape(a), shape(b));
}

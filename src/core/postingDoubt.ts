import type { EpisodeFile } from "../models/types";
import {
  isPosted,
  saidNothingPosted,
  type PostingEpisodeTarget,
  type PostingLedger,
  type PostingRecord,
  type PostingSiteId,
} from "../models/posting";
import { parseEpisodeFileName } from "./episodeParser";
import { episodePathFor } from "./episodePath";

/**
 * 記録に無い話を「まだ出していない」と読んでよいか（1.34.1。設計書6.68.3 の7）。
 *
 * **記録が無いことは、出していない証拠にならない。** この機能より前に出した話・キットを通さずに出した話・
 * 「読者の反応」の登録で足された投稿先は、公開済みでも記録が無い。公開済みの話を新しい話として出すと
 * 取り消せないので、言えないときは呼ぶ側が訊く。
 *
 * **言えるのは1つの形だけ：すぐ前の話を確かに出していて、この話より後ろに記録が無い。** 言えない形を
 * 並べて塞ぐ作りは、足すたびに別の形（紹介だけ公開・上中下・わざと出していない話）で外れた。
 *
 * - 「確かに」は、［投稿しました］の記録と「どの話まで」で引いた線。「もう出している」と答えて付けた記録
 *   （`answeredAlone`）は、その話のことしか言っていないので、次の話の根拠にしない
 * - 最後の記録より手前の抜けは見ない（わざと出していない話が1つあるだけで、毎話訊くことになる）
 * - 話数の読めない話（登場人物紹介・エピローグ）は一覧の最後に来るので、話数のある話の前後には入れない
 */
export type PostingDoubt =
  /** 言える（記録済みの話の次）。もう記録がある話も同じ */
  | "none"
  /** そのサイトの記録が1件も無く、「まだ1話も出していない」とも答えていない */
  | "noRecord"
  /** 言えない */
  | "unsure";

/** 話のファイル（一覧の並びのまま） */
export interface PostingPlace {
  path: string;
  chapter: number | null;
  /** 1ファイルに全話が入っているか */
  collected: boolean;
}

export function postingPlacesOf(
  workFolder: string,
  episodes: readonly Pick<EpisodeFile, "filePath" | "chapterStart" | "chapterEnd" | "collectedCount">[]
): PostingPlace[] {
  return episodes.map((episode) => ({
    path: episodePathFor(workFolder, episode.filePath),
    chapter: episode.chapterEnd ?? episode.chapterStart ?? null,
    collected: typeof episode.collectedCount === "number",
  }));
}

/** 記録の指す話の話数。話数の無い話は null、どの話か分からなければ undefined */
function chapterOfPost(post: PostingRecord, places: readonly PostingPlace[]): number | null | undefined {
  if (typeof post.chapter === "number") return post.chapter;
  if (typeof post.order === "number") return null;
  const place = places.find((entry) => entry.path === post.episodePath);
  if (place) return place.chapter;
  // 名前が変わった・消した・いま読めない話。古い名前から話数が読めれば、それで比べる
  const parsed = parseEpisodeFileName(post.episodePath.split("/").at(-1) ?? "");
  return parsed.chapterEnd ?? parsed.chapterStart ?? undefined;
}

export function postingDoubt(
  ledger: PostingLedger,
  target: PostingEpisodeTarget,
  site: PostingSiteId,
  places: readonly PostingPlace[]
): PostingDoubt {
  if (isPosted(ledger, target, site)) return "none";
  const posts = ledger.posts.filter((post) => post.site === site);
  if (posts.length === 0) return saidNothingPosted(ledger, site) ? "none" : "noRecord";

  const at = places.findIndex((place) => place.path === target.episodePath);
  if (at < 0) return "unsure";
  const proven = posts.filter((post) => !post.answeredAlone);
  const isPart = typeof target.chapter === "number" || typeof target.order === "number";
  const known = isPart
    ? partIsNext(target, posts, proven, places)
    : fileIsNext(at, posts, proven, places);
  return known ? "none" : "unsure";
}

/** 話ごとのファイル（か、話を特定できない合本）が、確かに出した話の次か */
function fileIsNext(
  at: number,
  posts: readonly PostingRecord[],
  proven: readonly PostingRecord[],
  places: readonly PostingPlace[]
): boolean {
  const { path, chapter, collected } = places[at];
  // 合本から範囲を選んで写した回。どの話か分からない
  if (collected && posts.some((post) => post.episodePath === path)) return false;
  const numbered = chapter !== null;
  // 話数の無い話と、話数のある記録は、どちらが先か決められない
  if (!numbered && posts.some((post) => typeof chapterOfPost(post, places) === "number")) return false;

  if (posts.some((post) => mayBeFormerName(post, path, numbered, places))) return false;

  const isAfter = (post: PostingRecord): boolean => {
    const index = places.findIndex((place) => place.path === post.episodePath);
    const held = chapterOfPost(post, places);
    // 話数が同じ話（上・中・下）は、一覧の並びで決める
    if (index >= 0 && !hasPart(post)) return index > at && (!numbered || typeof held === "number");
    // 合本の1話・名前が変わった話。話数でしか比べられない
    return numbered && typeof held === "number" && held >= chapter;
  };
  if (posts.some(isAfter)) return false;

  // 章ごとに第1話へ戻る作品では、一覧に無い記録の話数だけでは、どの章の話か決められない（訊く側へ倒す）
  const chapters = places.flatMap((place) => (place.chapter === null ? [] : [place.chapter]));
  const repeats = new Set(chapters).size < chapters.length;
  const before = places.slice(0, at).filter((place) => (place.chapter !== null) === numbered).at(-1);
  return proven.some((post) => {
    if (before && post.episodePath === before.path && (!hasPart(post) || post.chapter === before.chapter)) return true;
    // 合本の記録と、名前が変わって一覧に無い記録だけは、話数で「すぐ前」とみる。一覧に在る話は、上の
    // 並びで決める（上・中・下の「下」を、第2話の記録で「次」と読まない）
    const offList = hasPart(post) || !places.some((place) => place.path === post.episodePath);
    return numbered && !repeats && offList && before?.chapter !== chapter && chapterOfPost(post, places) === chapter - 1;
  });
}

/** 合本の1話が、確かに出した話の次か */
function partIsNext(
  target: PostingEpisodeTarget,
  posts: readonly PostingRecord[],
  proven: readonly PostingRecord[],
  places: readonly PostingPlace[]
): boolean {
  const chapter = target.chapter ?? null;
  const { order } = target;
  const orderOf = (post: PostingRecord): number | undefined =>
    post.episodePath === target.episodePath && typeof post.order === "number" ? post.order : undefined;
  const isAfter = (post: PostingRecord): boolean => {
    const held = chapterOfPost(post, places);
    const heldOrder = orderOf(post);
    return (
      (chapter !== null && typeof held === "number" && held >= chapter) ||
      (order !== undefined && heldOrder !== undefined && heldOrder >= order)
    );
  };
  if (posts.some(isAfter)) return false;
  return proven.some(
    (post) =>
      (chapter !== null && chapterOfPost(post, places) === chapter - 1) ||
      (order !== undefined && orderOf(post) === order - 1)
  );
}

/**
 * その記録は、この話の前の名前かもしれないか。1台で名前を変えた記事を、もう1台が元の名前のまま投稿すると、
 * 記録は一覧に無い名前を指して残る（2026-12-25）。話数があれば話数で比べるので、ここは話数の読めない
 * 記録だけを見る。**題か日付が重なるときだけ**——消した記事が1つあるだけで毎回訊くことになる
 */
function mayBeFormerName(
  post: PostingRecord,
  path: string,
  numbered: boolean,
  places: readonly PostingPlace[]
): boolean {
  if (hasPart(post) || places.some((place) => place.path === post.episodePath)) return false;
  const former = nameParts(post.episodePath);
  if (former.counted) return false;
  const now = nameParts(path);
  // 日付や話数を付け替えても、題が同じなら同じ記事とみる
  if (former.title !== "" && former.title === now.title) return true;
  if (former.date !== null || now.date !== null) return former.date === now.date;
  return !numbered && former.title !== "" && now.title !== "" && (former.title.includes(now.title) || now.title.includes(former.title));
}

/** ファイル名を、日付・題・話数の有無に分ける */
function nameParts(episodePath: string): { date: string | null; title: string; counted: boolean } {
  const name = episodePath.split("/").at(-1) ?? "";
  const parsed = parseEpisodeFileName(name);
  const counted = parsed.chapterStart !== null;
  const plain = counted || parsed.date !== null ? "" : name.replace(/\.[^.]*$/u, "");
  return { date: parsed.date, title: (parsed.subtitle ?? plain).trim(), counted };
}

function hasPart(post: PostingRecord): boolean {
  return typeof post.chapter === "number" || typeof post.order === "number";
}

/**
 * 「もう出している」と答えたときに、まとめて投稿済みにできる記録漏れ。記録済みの最後の話か、
 * いま訊いている話の、後ろのほうまで。**それより後ろ（まだ出していない話）は入れない**。
 *
 * 話数の重なる作品（章ごとに第1話へ戻る・上中下）では出さない。一覧の並びが出した順とは限らず、
 * まだ出していない話が混ざる
 */
export function postingGaps(
  ledger: PostingLedger,
  target: PostingEpisodeTarget,
  site: PostingSiteId,
  places: readonly PostingPlace[]
): string[] {
  const at = places.findIndex((place) => place.path === target.episodePath);
  if (at < 0 || places[at].collected) return [];
  const numbered = places[at].chapter !== null;
  const chapters = places.flatMap((place) => (place.chapter === null ? [] : [place.chapter]));
  if (numbered && new Set(chapters).size < chapters.length) return [];
  const same = places.filter((place) => (place.chapter !== null) === numbered);
  const posted = same.map((place) => isPosted(ledger, place.path, site));
  const last = Math.max(same.indexOf(places[at]), posted.lastIndexOf(true));
  return same.filter((place, index) => index <= last && !posted[index] && !place.collected).map((place) => place.path);
}

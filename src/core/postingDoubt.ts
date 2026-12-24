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
 * **前後は話数で比べる。** 一覧の並びでは、話数の読めない話（登場人物紹介・エピローグ）が最後に来る。
 * 並びで比べると、それを1つ公開しただけで、ふつうの次の話を出すたびに訊くことになる
 */
export type PostingDoubt =
  /** 言える（記録済みの話の次）。もう記録がある話も同じ */
  | "none"
  /** そのサイトの記録が1件も無く、「まだ1話も出していない」とも答えていない */
  | "noRecord"
  /** 言えない（後ろの話が記録済み・手前に記録の無い話が残る・話数や一覧から決められない） */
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
  const sameFile = posts.filter((post) => post.episodePath === target.episodePath);
  const isPart = typeof target.chapter === "number" || typeof target.order === "number";
  // 合本から範囲を選んで写した回。同じファイルの話が出してあれば、それかもしれない
  if (!isPart && sameFile.length > 0) return "unsure";

  const chapters = posts.map((post) => chapterOfPost(post, places));
  if (chapters.includes(undefined)) return "unsure";
  const numbered = chapters.filter((chapter): chapter is number => typeof chapter === "number");
  const chapter = isPart ? (target.chapter ?? null) : places[at].chapter;

  if (chapter !== null) {
    // 紹介やプロローグの記録だけでは、話数のある話を出したかは分からない
    if (numbered.length === 0) return "unsure";
    const last = Math.max(...numbered);
    if (chapter <= last) return "unsure";
    // 合本は話の一覧をここに持たないので、記録済みの最後の話の次かどうかだけを見る
    if (isPart) return chapter <= last + 1 ? "none" : "unsure";
    return hasUnrecordedBefore(ledger, site, places, (place) => place.chapter !== null && place.chapter < chapter)
      ? "unsure"
      : "none";
  }

  // 話数の無い話（プロローグ・番外）と、話数のある記録は、どちらが先か決められない
  if (numbered.length > 0) return "unsure";
  if (isPart) {
    return sameFile.every((post) => typeof post.order === "number" && post.order < (target.order ?? 0))
      ? "none"
      : "unsure";
  }
  // 話数をまったく使わない作品は、一覧の並びで比べる
  if (posts.some((post) => places.findIndex((place) => place.path === post.episodePath) > at)) return "unsure";
  return hasUnrecordedBefore(ledger, site, places.slice(0, at), () => true) ? "unsure" : "none";
}

function hasUnrecordedBefore(
  ledger: PostingLedger,
  site: PostingSiteId,
  places: readonly PostingPlace[],
  before: (place: PostingPlace) => boolean
): boolean {
  return places.some((place) => !place.collected && before(place) && !isPosted(ledger, place.path, site));
}

/**
 * 「もう出している」と答えたときに、まとめて投稿済みにできる記録漏れ。記録済みの最後の話か、
 * いま訊いている話の、後ろのほうまで。**それより後ろ（まだ出していない話）は入れない**
 */
export function postingGaps(
  ledger: PostingLedger,
  target: PostingEpisodeTarget,
  site: PostingSiteId,
  places: readonly PostingPlace[]
): string[] {
  const at = places.findIndex((place) => place.path === target.episodePath);
  if (at < 0 || places[at].collected) return [];
  const posts = ledger.posts.filter((post) => post.site === site);
  const chapter = places[at].chapter;
  const open = places.filter((place) => !place.collected && !isPosted(ledger, place.path, site));
  if (chapter !== null) {
    const last = Math.max(chapter, ...posts.map((post) => chapterOfPost(post, places) ?? 0));
    return open.filter((place) => place.chapter !== null && place.chapter <= last).map((place) => place.path);
  }
  if (posts.some((post) => typeof chapterOfPost(post, places) === "number")) return [];
  const last = Math.max(at, ...posts.map((post) => places.findIndex((place) => place.path === post.episodePath)));
  return open.filter((place) => places.indexOf(place) <= last).map((place) => place.path);
}

import type { EpisodeFile } from "../models/types";
import {
  isPosted,
  type PostingEpisodeTarget,
  type PostingLedger,
  type PostingSiteId,
} from "../models/posting";
import { episodePathFor } from "./episodePath";
import { postingUnitsOf } from "./postingBodyHash";

/**
 * なろうの割り込みの番号の案（設計書6.79.10）。
 *
 * その話より後ろに、もうなろうへ出した話があるときだけ、「手前にある出した話の数＋1」を案にする。
 * **印を別に持たず、投稿の記録から数える**ので、記録の抜けで違いうる。呼ぶ側は必ず作者に見せる。
 *
 * **前後が決まらない話は数えない・案を出さない。** 番号を間違えると、公開済みの話の並びが変わる。
 * - 話数も日付も無い話（登場人物紹介など）は、一覧では決まって末尾に来る。並びのまま数えると、
 *   ふつうの新しい話を出すたびに「後ろに出した話がある」ことになる
 * - 話数の重なる作品（章ごとに第1話へ戻る・上中下）は、一覧の並びが話の順とは限らない
 *
 * VS Code API には依存しない（合本の本文を読む口は引数で受ける）。
 */
export type InsertAtSuggestion =
  /** 後ろに出した話が無い（ふつうの新しい話） */
  | { kind: "none" }
  | {
      kind: "suggested";
      number: number;
      /** 前後が決まらず、数に入れていない話（もう出しているもの）の数 */
      uncounted: number;
    }
  /** 数えられない。`reason` は画面に出す理由 */
  | { kind: "unknown"; reason: string };

type InsertAtEpisode = Pick<
  EpisodeFile,
  "filePath" | "fileName" | "chapterStart" | "chapterEnd" | "kind" | "date" | "collectedCount" | "hasConflictMarkers"
>;

/** 並びの中の、どこに来る話か */
type Place = "number" | "date" | "edge" | "floating";

function placeOf(episode: InsertAtEpisode): Place {
  if (episode.chapterStart !== null) return "number";
  if (episode.date) return "date";
  // プロローグは先頭、エピローグは本編のあと。話数が無くても前後が決まる
  return episode.kind === "プロローグ" || episode.kind === "エピローグ" ? "edge" : "floating";
}

/** 2つの話の前後を、一覧の並びで決めてよいか */
function comparable(a: Place, b: Place): boolean {
  if (a === "floating" || b === "floating") return false;
  return a === b || a === "edge" || b === "edge";
}

/** 話数の重なる話があるか（合本は、含む話数の幅で見る） */
function numbersOverlap(episodes: readonly InsertAtEpisode[]): boolean {
  const ranges = episodes
    .filter((episode) => episode.chapterStart !== null && placeOf(episode) === "number")
    .map((episode) => [episode.chapterStart ?? 0, episode.chapterEnd ?? episode.chapterStart ?? 0] as const)
    .sort((a, b) => a[0] - b[0]);
  return ranges.some(([start], index) => index > 0 && start <= ranges[index - 1][1]);
}

export async function suggestInsertAt(input: {
  ledger: PostingLedger;
  site: PostingSiteId;
  target: PostingEpisodeTarget;
  /** 話の一覧（走査の並びのまま） */
  episodes: readonly InsertAtEpisode[];
  workFolder: string;
  /** 合本の本文を読む。読めなければ投げる */
  readText: (episode: InsertAtEpisode) => Promise<string>;
}): Promise<InsertAtSuggestion> {
  const { ledger, site, target, episodes } = input;
  const pathOf = (episode: InsertAtEpisode) => episodePathFor(input.workFolder, episode.filePath);
  const own = episodes.find((episode) => pathOf(episode) === target.episodePath);
  if (!own) return { kind: "unknown", reason: "話の一覧に、この話が見つかりません" };
  if (!ledger.posts.some((post) => post.site === site)) return { kind: "none" };

  const place = placeOf(own);
  let before = 0;
  let after = 0;
  let uncounted = 0;
  let passed = false;
  for (const episode of episodes) {
    const path = pathOf(episode);
    if (typeof episode.collectedCount !== "number") {
      if (episode === own) passed = true;
      else if (!isPosted(ledger, path, site)) continue;
      else if (!comparable(place, placeOf(episode))) uncounted++;
      else if (passed) after++;
      else before++;
      continue;
    }

    /*
      合本は中の話ごとに数える（1話ずつ投稿するため）。記録がファイルごと1つ（合本を分ける前の
      記録や基準線）なら、`isPosted` が中の話をどれも「出した」と読む
    */
    if (episode !== own && !ledger.posts.some((post) => post.site === site && post.episodePath === path)) continue;
    if (episode.hasConflictMarkers) {
      return { kind: "unknown", reason: `${episode.fileName} は、どちらの文を残すか決まっていません` };
    }
    let text: string;
    try {
      text = await input.readText(episode);
    } catch {
      return { kind: "unknown", reason: `${episode.fileName} を読み込めませんでした` };
    }
    const units = postingUnitsOf(text, null).units.map((unit): PostingEpisodeTarget => ({
      episodePath: path,
      ...(unit.collected ?? {}),
    }));
    const chapters = units.flatMap((unit) => (typeof unit.chapter === "number" ? [unit.chapter] : []));
    // 話数の同じ話が2つあると、投稿の記録がどちらのものか分からない
    if (new Set(chapters).size < chapters.length) {
      return { kind: "unknown", reason: `${episode.fileName} の中に、話数の同じ話があります` };
    }
    const known = episode === own || comparable(place, placeOf(episode));
    for (const unit of units) {
      if (episode === own && isSameUnit(unit, target)) passed = true;
      else if (!isPosted(ledger, unit, site)) continue;
      else if (!known) uncounted++;
      else if (passed) after++;
      else before++;
    }
    if (episode === own && !passed) return { kind: "unknown", reason: `${episode.fileName} の中に、この話が見つかりません` };
  }

  if (after === 0) {
    return place === "floating" && uncounted > 0
      ? { kind: "unknown", reason: "この話は話数が無く、前後が決まりません" }
      : { kind: "none" };
  }
  if (numbersOverlap(episodes)) return { kind: "unknown", reason: "話数の重なる話があり、話の順が決まりません" };
  return { kind: "suggested", number: before + 1, uncounted };
}

function isSameUnit(unit: PostingEpisodeTarget, target: PostingEpisodeTarget): boolean {
  return typeof target.order === "number" ? unit.order === target.order : unit.chapter === target.chapter;
}

/** 作者が打った番号を読む。全角の数字も受ける */
export function readInsertAtInput(
  text: string
): { kind: "empty" } | { kind: "number"; value: number } | { kind: "problem"; problem: string } {
  const plain = text.normalize("NFKC").trim();
  if (plain === "") return { kind: "empty" };
  const value = /^\d+$/.test(plain) ? Number(plain) : Number.NaN;
  return Number.isSafeInteger(value) && value >= 1
    ? { kind: "number", value }
    : { kind: "problem", problem: "1 以上の数字で入力してください" };
}

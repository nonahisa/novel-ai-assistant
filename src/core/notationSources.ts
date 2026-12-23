import type { EpisodeFile } from "../models/types";
import { episodeBodySources } from "./episodeChunks";
import { episodeUnit, formatChapterLabel } from "./episodeLabel";
import type { NotationEpisode, NotationSource } from "./notationVariants";
import type { WorkFormatKey } from "./workFormat";

/**
 * 表記ゆれ検知へ渡す本文を、話の見出しを付けて集める（設計書6.8.9）。
 *
 * 「何話あたりから書き方が変わったか」は話の並びが正しくて初めて言えるので、
 * **並びの分かる話にだけ `episode` を付ける。** 付かない本文も、組を探す材料には
 * これまでどおり入る。
 */

/** 本文を読んだ1ファイル。**作品の並び（`compareEpisodes`）の順に渡すこと** */
export interface NotationEpisodeText {
  episode: Pick<
    EpisodeFile,
    | "filePath"
    | "kind"
    | "chapterStart"
    | "chapterEnd"
    | "date"
    | "dateSeq"
  >;
  text: string;
}

export function buildNotationSources(
  files: readonly NotationEpisodeText[],
  format?: WorkFormatKey
): NotationSource[] {
  const sources: NotationSource[] = [];
  const episodes: NotationEpisode[] = [];

  for (const { episode, text } of files) {
    const placed = hasKnownPlace(episode);
    // 合本は話ごとに分かれているが、組を探すときは作品全体で数える。
    // **分け方は `core/episodeChunks.ts` に1つだけ置いてある**
    for (const source of episodeBodySources(episode.filePath, text, episode)) {
      // 合本の中の順はファイルの中の順なので、話数が読めない話も並びは確か
      const known = source.insideCollected || placed;
      const label = source.insideCollected
        ? source.chapterStart === null
          ? null
          : episodeUnit(format).label(source.chapterStart)
        : formatChapterLabel(episode, format) || null;
      sources.push({
        filePath: source.filePath,
        body: source.body,
        // 表示・照合に使う行番号は1始まり
        startLine: source.lineOffset + 1,
        ...(known ? { episode: placeEpisode(episodes, label) } : {}),
      });
    }
  }

  dropRepeatedLabels(episodes);
  return sources;
}

/**
 * ファイルの話が、並びの中のどこかに確かに置けるか。
 *
 * 話数も日付も読めないファイルと、番号の無い幕間は、並べ方の都合で後ろへ
 * 回されているだけで、作中のどこに来るかは分からない。数えると
 * 「最後のほうで書き方が変わった」という、無い変化ができる。
 */
function hasKnownPlace(episode: NotationEpisodeText["episode"]): boolean {
  if (episode.date || episode.chapterStart !== null) return true;
  return episode.kind === "プロローグ" || episode.kind === "エピローグ";
}

/**
 * 並びの続きに1話を置く。**同じ見出しが続くときは同じ話**とみなす
 * （1話を前後の2ファイルに分けた形。別々に数えると話の数が水増しされる）
 */
function placeEpisode(
  episodes: NotationEpisode[],
  label: string | null
): NotationEpisode {
  const last = episodes[episodes.length - 1];
  if (last && label !== null && last.label === label) return last;
  const next: NotationEpisode = { order: episodes.length, label };
  episodes.push(next);
  return next;
}

/**
 * 離れた場所に同じ見出しが2つ以上あれば、見出しを消す。
 *
 * 章ごとに話数が1へ戻る合本では「第3話」がいくつもあり、「第3話あたりから」と
 * 言われても、作者にはどの第3話か分からない。
 */
function dropRepeatedLabels(episodes: NotationEpisode[]): void {
  const seen = new Map<string, number>();
  for (const { label } of episodes) {
    if (label !== null) seen.set(label, (seen.get(label) ?? 0) + 1);
  }
  for (const episode of episodes) {
    if (episode.label !== null && (seen.get(episode.label) ?? 0) > 1) {
      episode.label = null;
    }
  }
}

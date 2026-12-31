import { convertForPosting } from "./postingConvert";
import { postingCopyTargetFor } from "./postingCopyTargets";
import type { MemoMarkers } from "./sceneMemo";

/**
 * ネオページの一括インポート用 txt（設計書6.68.9）。
 *
 * 作品の全話を1つの txt にまとめ、ネオページの「作品のインポート」に読める形にする。
 * **原稿は読むだけ。** ここは受け取った文字列を組み立てる純粋な関数だけを持つ
 * （画面と保存は `features/exportNeopageImport.ts`）。VS Code API に依存しない。
 *
 * ## 決まり（ネオページのヘルプ。2026-12-06 に読んだもの）
 *
 * - 話の頭は `【エピソードタイトル】` の行、その次の行が題。
 *   「第1話 題」「01 題」の形も読まれるが、本文の中の行と取り違えやすいので使わない
 * - ルビ・傍点はカクヨムと同じ（`｜親文字《ルビ》`・`《《字》》`）
 * - 漢字のあとの丸括弧にかなだけが入ると、丸括弧でもルビになる。直前に `|` を置くと防げる
 * - 1話10万字まで
 */

/** 話の頭に置く行 */
export const NEOPAGE_EPISODE_MARKER = "【エピソードタイトル】";

/** 1話の上限（字）。ネオページのヘルプの値 */
export const NEOPAGE_EPISODE_CHAR_LIMIT = 100_000;

/** 1話の本文（変換前）と、題を決める手がかり（`bookChaptersOf` の返すもの） */
export interface NeopageSourceEpisode {
  /** 題。無ければ null */
  title: string | null;
  /** 話数の見出し（「第3話」）。読めなければ空文字 */
  numberLabel: string;
  /** 話数と題をつないだ見出し。どちらも無いときはファイル名の形 */
  heading: string;
  /** 原稿の本文（頭書き・後書きは外したもの） */
  body: string;
  /** どのファイルから来たか（知らせに出す） */
  fileName: string;
}

export interface NeopageEpisode {
  title: string;
  /** ネオページの書き方へ直した本文（改行は LF） */
  body: string;
  fileName: string;
  /** 数えた字数（`countNeopageChars`） */
  chars: number;
}

/**
 * 題の行に出す文字。
 *
 * **空にしない。** 題の行が空だと、本文の1行目が題として読まれる。
 * 題が無ければ話数、それも無ければ見出し（ファイル名の形）に倒す。
 */
export function neopageEpisodeTitle(source: Pick<NeopageSourceEpisode, "title" | "numberLabel" | "heading">): string {
  const candidates = [source.title, source.numberLabel, source.heading];
  for (const candidate of candidates) {
    const oneLine = (candidate ?? "").replace(/[\r\n]+/g, " ").trim();
    if (oneLine) return oneLine;
  }
  return "無題";
}

/**
 * 1話の字数。改行は数えず、ルビ・傍点の記号は数える（上げるファイルの中身の字数）。
 * サロゲートペアの字は1字。
 */
export function countNeopageChars(body: string): number {
  return Array.from(body.replace(/\r?\n/g, "")).length;
}

/**
 * 1話を、ネオページの書き方へ直す。
 *
 * 記法とメモ落としは「コピー（投稿サイト用）」のカクヨム向けと同じ変換を通す
 * （`convertForPosting`。ネオページの記法はカクヨムと同じ）。丸括弧の逃がしは
 * 記法を直したあとの本文へ当てる——先に当てると、`{漢字|かんじ}` の中身を見誤る。
 *
 * @returns 本文が空なら null（区切りやメモだけの話）
 */
export function toNeopageEpisode(
  source: NeopageSourceEpisode,
  memoMarkers?: MemoMarkers
): NeopageEpisode | null {
  // 改行をそろえてから変換する。CRLF のまま通すと、前後の空行の落としが `\r` で止まる
  const lf = source.body.replace(/\r\n?/g, "\n");
  const body = convertForPosting(lf, postingCopyTargetFor("neopage"), {
    trimEdges: true,
    memoMarkers,
  }).text;
  if (!body.trim()) return null;
  return {
    title: neopageEpisodeTitle(source),
    body,
    fileName: source.fileName,
    chars: countNeopageChars(body),
  };
}

/** 上限を超える話（あれば書き出しを止める。勝手に分けない） */
export function overLimitEpisodes(episodes: readonly NeopageEpisode[]): NeopageEpisode[] {
  return episodes.filter((episode) => episode.chars > NEOPAGE_EPISODE_CHAR_LIMIT);
}

/**
 * 全話を1つのファイルの中身にする。改行は CRLF（Windows で上げる作者に合わせる）。
 *
 * 話ごとに「`【エピソードタイトル】`／題／本文」。話と話の間は空行1つ。
 * 題と本文の間には空行を置かない（本文の頭の空行として取り込まれないように）。
 * BOM は付けない（呼ぶ側が UTF-8 でそのまま書く）。1行目の印の判定を BOM で崩さないため。
 */
export function buildNeopageImportText(episodes: readonly NeopageEpisode[]): string {
  const lf =
    episodes
      .map((episode) => `${NEOPAGE_EPISODE_MARKER}\n${episode.title}\n${episode.body}`)
      .join("\n\n") + "\n";
  // 改行は最後に1回だけ変える（途中で混ぜると `\r\r\n` ができる）
  return lf.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
}

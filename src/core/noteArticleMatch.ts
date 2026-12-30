import { noteArticleTitleOf } from "./noteCover";
import { extractEpisodeParts } from "./episodeCopy";
import { noteBackupBody } from "./noteBackupHtml";
import { buildNoteHtml, noteImageCandidates } from "./noteEnvelope";
import type { MemoMarkers } from "./memoMarkers";
import { withEmbedLinks, withoutNoteToc } from "./noteLinkGaps";

/**
 * note から届いた記事が、手元で書いた（まだ記事の番号の付いていない）記事と同じかの見当を付ける
 * （母艦の決め 2026-12-24。設計書6.121）。
 *
 * 作者は先に手元で書いてから note に出すので、手元に元の原稿がある記事が多い。番号だけで照らすと、同じ記事が
 * 別のファイルに並び、どちらが本物か分からなくなる。
 *
 * **ここは見当を付けるだけで、決めるのは作者。** 当たったら訊き、当たらなければ新しい記事として置く。
 *
 * VS Code に依存しない。
 */

/** 同じ題か。前後の空白と、全角・半角の違いだけを無視する。**題の無い記事どうしは同じとみなさない** */
export function sameNoteTitle(a: string, b: string): boolean {
  const key = titleKey(a);
  return key !== "" && key === titleKey(b);
}

function titleKey(title: string): string {
  return title.normalize("NFKC").trim();
}

/**
 * 記事の字だけ（記法・画像・空行・題・URL を除いた字）。
 *
 * 記法は、note へ渡す書式つきの本文（`buildNoteHtml`）を通してから外す。手元で書いた記事が note に出るときと
 * 同じ道なので、ルビの書き方・メモの行・目次の目印などの違いが残らない。URL を外すのは、note ではカードになって
 * 字が届かないため
 */
export function noteBodyPlain(text: string, memoMarkers?: MemoMarkers): string {
  const { body } = extractEpisodeParts(text, null);
  // 札を付けた画像は <img> になり、タグと一緒に落ちる（付けないと「【画像：…】」の字が残る）
  const refs = noteImageCandidates(body, memoMarkers).map(() => "x");
  return buildNoteHtml(body, { refs, ...(memoMarkers ? { memoMarkers } : {}) })
    .html.replace(/<[^>]*>/gu, " ")
    .replace(/&quot;/gu, '"')
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&")
    .replace(/https?:\/\/[^\s]+/giu, "")
    .replace(/\s+/gu, "");
}

/**
 * 「ほぼ同じ中身」とみなす近さと、中身で見る本文の長さの下限（字だけにした字数）。
 *
 * 架空の記事で測って決めた（2026-12-24。`noteArticleMatch.test.ts` が同じ組を見張る）：
 * - note へ出して戻した同じ記事（ルビ・記号・改行・画像の違い）は 0.976〜1.000、note の画面で数か所直し、
 *   追記を足したものは 0.900〜
 * - 同じ書き手の別の記事（書き出し・見出し・締めが同じ）は 0.554 まで
 * - 決まり文句に1、2行だけを足した短い回どうしは 0.860（170字ほど）
 *
 * 短い回どうしを拾わない側へ寄せて引き、短い本文は近さで見ない。取りこぼしても、題が同じなら訊ける
 */
export const NOTE_NEAR_LINE = 0.88;
export const NOTE_NEAR_MIN_CHARS = 200;

/** 字の並びの近さ（0〜1）。続く3字の組を数えて、重なりを両方の数で割る（Dice 係数） */
export function noteBodyNearness(a: string, b: string): number {
  const left = triples(a);
  const right = triples(b);
  if (left.total === 0 || right.total === 0) return 0;
  let shared = 0;
  for (const [key, count] of left.counts) shared += Math.min(count, right.counts.get(key) ?? 0);
  return (2 * shared) / (left.total + right.total);
}

function triples(text: string): { counts: Map<string, number>; total: number } {
  const chars = Array.from(text);
  const counts = new Map<string, number>();
  for (let at = 0; at + 3 <= chars.length; at++) {
    const key = chars[at] + chars[at + 1] + chars[at + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { counts, total: Math.max(0, chars.length - 2) };
}

/**
 * 手元の記事を note へ出すと、届いた記事と同じになるか（題も本文も）。
 *
 * 手元で書いた記事は、ルビ・メモの行・画像の置き場が note の側と必ず違うので、字のまま比べると、直していない
 * 記事でも「中身が違う」になり、同じ記事が届くたびに違いを見せることになる。手元の側を note へ出した形にして
 * から比べる。画像のアドレスと、note でカードになって届かない URL だけの行は見ない
 */
export function sameAsSentToNote(
  local: { text: string; fileName: string; memoMarkers?: MemoMarkers },
  arrived: { title: string; body: string }
): boolean {
  if (arrived.title !== "" && !sameNoteTitle(arrived.title, noteArticleTitleOf(local))) return false;
  const { body } = extractEpisodeParts(local.text, null);
  const images = noteImageCandidates(body, local.memoMarkers).map((_image, index) => ({
    ref: String(index + 1),
    url: "https://example.com/image",
  }));
  const { html } = buildNoteHtml(body, {
    refs: images.map((image) => image.ref),
    ...(local.memoMarkers ? { memoMarkers: local.memoMarkers } : {}),
  });
  const back = comparable(arrived.body);
  // 取り込んだままの記事は、書いてある字どうしで合う（下の「note へ出した形」へ直すと、かえって外れる記法がある）
  if (comparable(body.replace(/^\s*#[ \t\u3000]+\S.*(?:\r\n|\r|\n|$)/u, "").replace(/\r\n?/gu, "\n")) === back) return true;
  // 番号つきの始まりは、ヘルパーか note が1に戻して返すことがある（全部1に戻した形とも比べる）
  return [html, html.replace(/<ol start="\d+">/gu, "<ol>")].some((one) =>
    sameAsSent(comparable(noteBackupBody(one, images).text), back)
  );
}

function sameAsSent(sent: string, back: string): boolean {
  // 箇条書きの段は、note が平らにして返すことがある。届いた側に段が1つも無いときだけ、段を見ずに比べる
  // （いつも見ないと、note の画面で段だけを直した記事を「同じ」と言ってしまう）
  return sent === back || (!INDENTED.test(back) && flat(sent) === back);
}

const INDENTED = /^ {2,}(?:- |\d+\. )/mu;

/** 項目と続きの行の字下げを、いちばん外の段のものにした本文 */
function flat(markdown: string): string {
  return markdown.replace(/^ {2,}(?=- |\d+\. )/gmu, "").replace(/^ {2,}/gmu, "  ");
}

function comparable(markdown: string): string {
  // note の目次と、埋め込みの書き方は、画面から取り込んだものとエクスポートとで違う
  return withEmbedLinks(withoutNoteToc(markdown))
    .split("\n")
    .map((line) => line.trimEnd().replace(/^!\[[^\]]*\]\([^)]*\)$/u, "![]()"))
    .filter((line) => line !== "" && !/^https?:\/\/\S+$/iu.test(line))
    .join("\n");
}

export interface NoteArticleMatch {
  sameTitle: boolean;
  near: boolean;
  nearness: number;
}

/** 手元の原稿が、届いた記事と同じかの見当。題も中身も当たらなければ undefined */
export function matchNoteArticle(
  arrived: { title: string; plain: string },
  local: { text: string; fileName: string; memoMarkers?: MemoMarkers }
): NoteArticleMatch | undefined {
  const sameTitle = sameNoteTitle(arrived.title, noteArticleTitleOf(local));
  const plain = noteBodyPlain(local.text, local.memoMarkers);
  const enough = Math.min(plain.length, arrived.plain.length) >= NOTE_NEAR_MIN_CHARS;
  const nearness = noteBodyNearness(arrived.plain, plain);
  const near = enough && nearness >= NOTE_NEAR_LINE;
  return sameTitle || near ? { sameTitle, near, nearness } : undefined;
}

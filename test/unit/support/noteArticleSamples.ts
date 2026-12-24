import { noteBackupBody } from "../../../src/core/noteBackupHtml";
import { buildNoteHtml, noteImageCandidates } from "../../../src/core/noteEnvelope";

/**
 * 「手元で書いた記事」と「note へ出して、ヘルパーで戻ってきた同じ記事」の見本（設計書6.121）。
 * 同じ記事かの見当（`core/noteArticleMatch.ts`）の線を、ここの組を測って決めた。**文はどれも架空。**
 *
 * `REPORTS` は同じ書き手の続き物で、書き出し・見出し・締めの決まり文句がどの回も同じ。いちばん取り違えやすい形
 * として、中身が1、2行しかない回（`THIN_REPORTS`）も置く。
 */

const OPENING =
  "こんにちは。小説を書くための道具を作っています。今週も進みぐあいをお伝えします。感想やご意見は、コメント欄にお気軽にどうぞ。";
const CLOSING =
  "ここまで読んでくださって、ありがとうございました。次の報告は来週の土曜日の予定です。よければスキとフォローをお願いします。";

function report(done: readonly string[], next: string): string {
  return [OPENING, "## 今週やったこと", ...done, "## 来週やること", next, "## おわりに", CLOSING].join("\n\n");
}

export const REPORTS: Readonly<Record<string, string>> = {
  縦書き: report(
    [
      "原稿の画面で、縦書きのときに行の頭がそろわない所を直しました。長い会話が続く場面だと、かっこの位置が半分ずれて見えていて、ずっと気になっていた所です。",
      "// メモ：ここに前後の写真を入れる",
      "![直す前と直したあと](画像/縦書き.png)",
      "原因は、行を数えるときに空の行を{二度|にど}足していたことでした。直したあとで、手元にある短編を三つ開いて、\n頭から終わりまで目で追いました。",
      "- 会話の行の頭をそろえた\n- 空の行の数え方を**一つ**にした",
    ],
    "保存のときに字の数が増えて見えることがあるので、数え方をもう一度見直します。古い原稿を開いて、前の数と比べるつもりです。"
  ),
  辞書: report(
    [
      "辞書に登場人物の名前を入れておくと、打っている途中で候補に出るようにしました。読みを忘れた人物でも、一文字目だけで探せます。",
      "作るあいだにいちばん迷ったのは、候補をいくつ並べるかでした。多すぎると目が迷い、少ないと{目当|めあ}ての名前が出ません。いまは{{七つ}}にしています。",
      "- 名前の候補を七つまで出す\n- 読みの無い名前も探せる",
      "https://example.com/dictionary",
    ],
    "候補の並び順を、最近使った名前から先に出すように変えてみます。使ってみて落ち着かなければ、五十音に戻します。"
  ),
  読み上げ: report(
    [
      "書いた文を{声|こえ}で聞けるようにしました。目で読むと気づかない「の」の続きや、息の長すぎる文が、耳だとすぐに分かります。",
      "声の速さは三つから選べます。ふだんは少し速め、推敲のときはゆっくりが合っていました。",
      "> 自分の文章を人の声で聞くのは、思ったより恥ずかしい。",
      "- 声の速さを選べる\n- 読みちがいをその場で直せる",
    ],
    "人の名前の読みを、辞書と声とで一つにまとめます。同じ名前を二か所に書かずに済むようにするのが目標です。"
  ),
};

/** 決まり文句ばかりで、中身が1、2行の回 */
export const THIN_REPORTS: Readonly<Record<string, string>> = {
  体調: report(["今週は体調を崩して、ほとんど進みませんでした。"], "ゆっくり戻します。"),
  旅行: report(["今週は旅行に出ていて、手を付けられませんでした。"], "帰ってから続けます。"),
};

/** 同じ書き手の、題材の近い随筆 */
export const ESSAYS: Readonly<Record<string, string>> = {
  雨の駅: [
    "雨の日の駅が好きだ。傘をたたむ音と、濡れた靴の音が重なって、いつもより人の気配が近い。",
    "学生のころ、終電を逃して朝まで待合室にいたことがある。自動販売機の明かりだけがついていて、向かいの席では知らない人が文庫本を読んでいた。",
    "ひとことも話さなかったのに、始発が来たとき、その人は小さく会釈をして出ていった。いまでも、{雨|あめ}の匂いがするとあの会釈を思い出す。",
  ].join("\n\n"),
  冬の駅: [
    "冬の朝の駅が好きだ。吐く息が白くて、改札を抜ける人がみんな少しだけ急いで見える。",
    "学生のころ、試験の朝に電車が止まって、ホームで一時間待ったことがある。隣に立っていた人が、何も言わずに温かい缶を一つ差し出してくれた。",
    "名前も聞かずに別れてしまったけれど、いまでも、寒い朝にはあの缶の温かさを思い出す。",
  ].join("\n\n"),
};

/** note へ出してから、ヘルパーで戻ってくるまでに変わる所 */
export type ReturnedChange = "none" | "symbols" | "paragraphs" | "images" | "edited";

/**
 * note へ出して戻ってきた本文（封筒を取り込むときと同じ道で記法にする）。
 *
 * ルビは「潮（しお）」の字に、傍点とメモの行は消え、画像はアドレスに変わる（`buildNoteHtml` がそう出す）。
 */
export function returnedFromNote(local: string, change: ReturnedChange = "none"): string {
  const candidates = noteImageCandidates(local);
  const refs = candidates.map((_image, index) => String(index + 1));
  let html = buildNoteHtml(local, { refs }).html;
  let images = refs.map((ref) => ({ ref, url: `https://assets.st-note.com/${ref}.png` }));
  if (change === "symbols") html = html.replace(/」/gu, "｣").replace(/「/gu, "｢").replace(/ありがとうございました。/gu, "ありがとうございました！");
  // note の画面で Enter を押し直して、段落の中の改行が段落の切れ目になった・段落がつながった
  if (change === "paragraphs") html = html.replace(/<br>/gu, "</p><p>").replace(/<\/p><p>(?=[^<]{0,40}。<)/gu, "<br>");
  // 出すときに note の画面で絵を足した・外した
  if (change === "images") {
    html = html.replace(/<img[^>]*>/gu, "").replace("<h2>来週", '<img data-ref="9"><h2>来週');
    images = [{ ref: "9", url: "https://assets.st-note.com/9.png" }];
  }
  // 出したあとに note の画面で数か所を直した（元の文は手元のまま）
  if (change === "edited") {
    html = html
      .replace("お気軽にどうぞ", "どうぞ")
      .replace("今週も進みぐあいをお伝えします", "今週の進みぐあいです")
      .replace(/いちばん|ずっと|少し/gu, "")
      .replace("</ul>", "</ul><p>（追記）手順の抜けを一つ直しました。教えてくださった方、ありがとうございます。</p>");
  }
  return noteBackupBody(html, images).text;
}

/**
 * 本文どうしを比べる（設計書6.100の下ごしらえ、0.69.10）。
 *
 * ## なぜ「比べる前に文字を揃える」が要るのか
 *
 * 同じ作品のなろう版とアルファポリス版を突き合わせたところ、
 * **そのままでは87話しか一致せず、文字を揃えると105話が一致した**
 * （2026-09-19、実データで測定）。
 *
 * 原因は `～`（全角チルダ U+FF5E）と `〜`（波ダッシュ U+301C）の食い違いで、
 * **Shift_JIS（CP932）を通すと入れ替わる**、日本語の古典的な落とし穴である。
 * Unicode の規格どおりに変換する処理系と、Windows の慣習どおりに変換する
 * 処理系があり、**投稿サイトによってどちらで書き出すかが違う。**
 *
 * 同じ組が他にもある（負符号・双柱・emダッシュ・セント記号など）。
 * **どれも「作者が直した」ものではない**ので、比べる前に揃える。
 *
 * ## 揃えるのは、この組だけである
 *
 * 全角半角や送り仮名まで畳むと、**作者が推敲して直したことまで「同じ」と
 * 言ってしまう**（設計書6.100：「どちらも作者が意図して書いた版である」）。
 * ここで畳むのは、**文字コードの変換で機械が勝手に入れ替える組**に限る。
 *
 * ## いまの使い道と、これからの使い道
 *
 * **「同じ話かどうか」の判定**（取り込みで、話番号が重複したときに中身まで
 * 同じかを見る。`episodeNumberCheck.ts`）と、設計書6.100 の**本文の一致率**
 * （IDの無いバックアップで同じ作品の候補を出す。`backupBodyMatch.ts`）の
 * 両方がここを通す——**写しを作ると、突き合わせの基準が2つになる。**
 *
 * VS Code API には依存しない。
 */

import { SJIS_FALLBACK_PAIRS } from "./sjisFallback";

/**
 * CP932 と Unicode のあいだで入れ替わる組。**左を右へ揃える**（Shift_JIS で書ける側へ寄せる）。
 *
 * **表は `sjisFallback.ts` の1か所にある**（0.148.0）。Shift_JIS の原稿へ書き戻すとき、
 * こちらが黙って左を右へ置き換えるので、比べ方も同じ組を「同じ字」とみなさないと、
 * 自分で書いた版を「作者が直した」と読んでしまう。記号の8組（〜と～・—と―・¥と￥ など）と、
 * Shift_JIS に無い漢字の組（𠮟と叱・剝と剥 など。表外漢字字体表などに根拠のあるもの）の両方を畳む。
 * 旧字（國と国）のように表に無い組は畳まない。
 */
const CP932_VARIANTS: ReadonlyMap<string, string> = new Map(
  SJIS_FALLBACK_PAIRS.map(([from, to]) => [from, to])
);

/** 入れ替わる側をまとめて拾う（1文字ずつ回すより速く、意図も読める。𠮟 はサロゲートなので `u`） */
const CP932_VARIANT_PATTERN = new RegExp(
  `[${[...CP932_VARIANTS.keys()].join("")}]`,
  "gu"
);

/**
 * 比べるために文字を揃える。**原稿には書き戻さない。**
 *
 * ここが返すのは**比較用の影**であって、作者の本文ではない。
 * 戻り値をそのままファイルへ書くと、作者が選んだ字が黙って変わる
 * （実装ルール1・2）。
 *
 * 揃えるもの：
 *
 * 1. CP932 で入れ替わる組（上の表）
 * 2. 改行コード（Shift_JIS 版は CRLF、UTF-8 版は LF で降りてくる）
 * 3. 行末の空白と、前後の空行
 *
 * **途中の空行は残す。** 段落の切れ目は作者が置いたものである。
 */
export function foldTextForComparison(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(CP932_VARIANT_PATTERN, (char) => CP932_VARIANTS.get(char) ?? char)
    // 行末の空白だけを落とす（行頭の字下げは本文の一部なので触らない）
    .replace(/[ \t　]+$/gm, "")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

/**
 * 2つの本文は同じものか。
 *
 * **「同じ」と言えるのは、文字を揃えたうえで一字一句合うときだけ**である。
 * 似ている度合いは下の `bodySimilarity` が受け持つ——取り込みの重複判定は
 * 「**落としても何も失わないか**」を決めるための問いなので、
 * **少しでも違えば違う**と答えなければならない。
 */
export function isSameBodyText(left: string, right: string): boolean {
  return foldTextForComparison(left) === foldTextForComparison(right);
}

/**
 * 一致率で切り出す文字の並びの長さ（連続する4字）。
 *
 * 作り物の台（`backupBodyMatch.test.ts`）で 2〜5字を測って決めた。2字・3字は
 * 「した」「ている」のような言い回しが別の作品どうしでも重なり、別の作品の
 * 最大が 0.33（2字）・0.16（3字）まで上がる。4字では 0.08 に下がり、推敲した
 * 同じ作品の最小（0.47）との間が最も広く開く。5字は別の作品が 0.04 まで
 * 下がるかわりに、言い回しの差し替えに弱くなる。
 */
const SIMILARITY_GRAM = 4;

/**
 * 一致率を出すのに要る、短いほうの本文の字数（空白を除く）。
 *
 * 数行しかない本文どうしでは、決まり文句（「おはよう」）の重なりだけで率が
 * 跳ねる。測れないものは「低い」とも言わずに null を返す。
 */
export const BODY_SIMILARITY_MIN_CHARS = 200;

/**
 * 2つの本文がどれだけ似ているか（0〜1）。測れなければ null（設計書6.100）。
 *
 * 同じ作品かを見分ける**手がかり**に使う。推敲ぶんのずれが常に乗るので、
 * 一字一句の一致（`isSameBodyText`）ではなく、連続する4字の重なり
 * （Dice 係数：両方にある並びの数×2 ÷ 両方の並びの数の和）で測る。
 *
 * - 比べる前に `foldTextForComparison` で揃え、空白と改行をすべて落とす
 *   （サイトごとの段落の空け方・字下げの違いで下げないため。揃え方の基準は
 *   この1か所に置き、写しを作らない）
 * - **短いほうの長さで、両方を頭から切って比べる。** 話の数が違う（片方の
 *   サイトにだけ新しい話がある）ときに、長いほうの余りで率が下がらないため
 * - どこまで比べるか（処理量の柵）は呼ぶ側が渡す本文の長さで決める
 *   （`backupBodyMatch.ts` の `bodyHeadForMatch`）
 */
export function bodySimilarity(left: string, right: string): number | null {
  const a = similarityChars(left);
  const b = similarityChars(right);
  const length = Math.min(a.length, b.length);
  if (length < BODY_SIMILARITY_MIN_CHARS) return null;
  const gramsA = gramsOf(a, length);
  const gramsB = gramsOf(b, length);
  let shared = 0;
  for (const gram of gramsA) if (gramsB.has(gram)) shared++;
  return (2 * shared) / (gramsA.size + gramsB.size);
}

/** 揃えて空白を落とした本文を、1字ずつ（サロゲートを割らずに）並べる */
function similarityChars(text: string): string[] {
  return Array.from(foldTextForComparison(text).replace(/\s+/gu, ""));
}

function gramsOf(chars: readonly string[], length: number): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i + SIMILARITY_GRAM <= length; i++) {
    grams.add(chars.slice(i, i + SIMILARITY_GRAM).join(""));
  }
  return grams;
}

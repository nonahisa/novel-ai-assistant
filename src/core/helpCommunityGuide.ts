/**
 * 「AIに相談」の答えが、作者に見えない資料を指して済ませたときの Discord の案内
 * （作者の答え 2026-12-09「ユーザーが見れない書類を案内した場合は、ディスコードを案内してください」。設計書6.27.9）。
 *
 * 相談へ渡す【使い方の補足】【最近足した機能】と目次は、作者の画面には出ない。
 * 頼み方の文で「名前を出すな」と言っても止まらなかった（2026-12-09 の測りで 105発中 39発）ので、
 * AI の出力は信用せず、コードで見つけて案内を足す（実装ルール3）。
 * **答えの文は消さない・書き換えない**（文が壊れる）。足すだけ。
 * パネルと MCP が同じ関数を通る。
 */
import { OPEN_COMMUNITY_LABEL } from "./community";
import { HELP_FAQ_HEADING, HELP_FEATURES_HEADING } from "./helpMaterials";

/** 末尾に足す1文。ボタン（画面の［Discord を開く］）と同じ名前で書く */
export const COMMUNITY_GUIDE_SENTENCE = `詳しい使い方は、［${OPEN_COMMUNITY_LABEL}］から利用者どうしの場で訊けます。`;

/**
 * 見えない資料を指す言い回し。測りの前置きの数え方（docs/measurements/2026-12-09-chat-help-materials.md）に合わせる。
 * **材料を渡した回だけに掛ける**ので、「目次」は指す形（では・に・によると）に絞る。
 * 「設定資料」は作者の作品の資料なので、頭に「設定」が付くものは拾わない
 */
export const HIDDEN_MATERIAL_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `${HELP_FAQ_HEADING}|${HELP_FEATURES_HEADING}|使い方の補足|最近足した機能`
  ),
  /よくある質問/,
  /目次(?:では|に|によると|を見)/,
  /(?<!設定)(?:参考|説明)資料/,
  /(?<!設定)資料(?:に|には|では)(?:記載|書か|あり)|(?<!設定)資料によると/,
  /機能説明/,
  // 測り2回目で漏れた言い回し（見出しの名前を言い換えて指す形）
  /アップデート情報|補足情報|説明書(?:に|には|では)|マニュアル/,
];

export function pointsAtHiddenMaterial(reply: string): boolean {
  return HIDDEN_MATERIAL_PATTERNS.some((pattern) => pattern.test(reply));
}

/**
 * 材料を渡した回で、答えが見えない資料を指しているときだけ、末尾に Discord の案内を足す。
 * すでに足してあれば（2回目の後処理でも）重ねない
 */
export function appendCommunityGuide(reply: string, helpMaterialsGiven: boolean): string {
  if (!helpMaterialsGiven) return reply;
  if (reply.includes(COMMUNITY_GUIDE_SENTENCE)) return reply;
  if (!pointsAtHiddenMaterial(reply)) return reply;
  return placeGuide(reply);
}

/** 問い（「？」「?」で終わる。閉じ括弧・かぎは読み飛ばす）か */
function endsWithQuestion(text: string): boolean {
  return /[？?][)）」』\s]*$/.test(text);
}

/**
 * 案内を入れる位置を決める。答えの文そのものは変えない（入れる位置だけ）。
 * 答えが問い返しで終わるとき、直後に案内を置くと「誰が誰に訊いているのか」が崩れるので、
 * その問いの前へ独立した段落として入れる。問いで終わらなければ末尾。
 */
function placeGuide(reply: string): string {
  const guide = COMMUNITY_GUIDE_SENTENCE;
  const trimmed = reply.replace(/\s+$/, "");
  if (!endsWithQuestion(trimmed)) return `${reply}\n\n${guide}`;
  const paragraphBreak = trimmed.lastIndexOf("\n\n");
  if (paragraphBreak >= 0) {
    return `${trimmed.slice(0, paragraphBreak)}\n\n${guide}\n\n${trimmed.slice(paragraphBreak + 2)}`;
  }
  // 段落が1つだけ。最後の問いの文の直前で区切れるときだけ区切る（末尾の問い符は文の終わりなので除く）
  const body = trimmed.replace(/[？?][)）」』\s]*$/, "");
  let cut = -1;
  for (const mark of ["。", "！", "!", "？", "?", "\n"]) cut = Math.max(cut, body.lastIndexOf(mark));
  if (cut < 0) return `${reply}\n\n${guide}`;
  return `${trimmed.slice(0, cut + 1)}\n\n${guide}\n\n${trimmed.slice(cut + 1).replace(/^\s+/, "")}`;
}

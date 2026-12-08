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
  return `${reply}\n\n${COMMUNITY_GUIDE_SENTENCE}`;
}

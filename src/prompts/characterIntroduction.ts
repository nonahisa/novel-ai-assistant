import type { IntroductionMaterial } from "../core/characterIntroduction";
import { schemaMaxLength, SUMMARY_MAX_CHARS } from "../core/summaryLimit";

/**
 * P-57 人物の紹介文のまとめ（設計書6.18。作者の答え 2026-12-29、D0176①）。
 *
 * 話ごとの紹介（変化の記録）だけを渡し、「何者か」を1つに書かせる。**本文は渡さない。**
 * 別名も渡さない——いつ明かされたかの記録が無く、絞った資料に正体が漏れる。
 *
 * プロンプトを変更したら version を上げること（上げると、まとめた紹介を作り直す）。
 *
 * 変更履歴
 * - 1.0: 初版
 */
export const CHARACTER_INTRODUCTION_VERSION = "1.0";

/** 書き直しであって創作ではない */
export const CHARACTER_INTRODUCTION_TEMPERATURE = 0.2;

export const CHARACTER_INTRODUCTION_SYSTEM_PROMPT =
  "あなたは、小説の設定資料を整える編集者です。渡された資料に書かれていることだけを使います。" +
  "出力は指定されたJSON形式のみとし、前置き・後書きを含めません。";

/** 書き方の指示。そのまま返ってきた答えを捨てるため、検算にも同じ行を渡す */
export const CHARACTER_INTRODUCTION_RULES: readonly string[] = [
  "立場・仕事・ほかの人物との間柄を先に書き、字数が余ったら、多くの話に出てくる特徴を足してください。",
  "その話だけの行動・持ち物・様子は書かないでください。この人物を初めて知る人が、いつ読んでも分かる説明にしてください。",
  "立場が途中で変わったときは、後の話の立場を書いてください。",
  "話ごとの紹介には、ほかの人物の説明が紛れていることがあります。ほかの話と食い違う説明が1つだけあるときは、使わないでください。",
  "上に書かれていることだけを使い、上の言葉のまま書いてください。推測で足さないでください。",
  "何話のことかは書かないでください。",
  "「です」「ます」を使わず、言い切りの形で書いてください。",
  `名前から書き始めず、${SUMMARY_MAX_CHARS}字以内の1文か2文にしてください。`,
];

export const CHARACTER_INTRODUCTION_SCHEMA = {
  type: "object",
  properties: { introduction: { type: "string", maxLength: schemaMaxLength(SUMMARY_MAX_CHARS) } },
  required: ["introduction"],
} as const;

export function buildCharacterIntroductionPrompt(workTitle: string, material: IntroductionMaterial): string {
  const sources = material.sources
    .map(({ chapters, value }) => `${chapters.length > 0 ? `第${chapters.join("・")}話` : "それ以前"}：${value}`)
    .join("\n");
  return `小説「${workTitle}」の登場人物「${material.name}」が何者かを、1つの紹介文にまとめてください。

【この人物】
名前：${material.name}
性別：${material.gender ?? "分かりません"}

【話ごとの紹介】（話ごとに別々に書かれた短い説明。古い順）
${sources}

【書き方】
${CHARACTER_INTRODUCTION_RULES.map((rule) => `- ${rule}`).join("\n")}`;
}

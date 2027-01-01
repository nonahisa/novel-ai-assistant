import type { PersonalityMaterial } from "../core/personalitySummary";
import { PERSONALITY_SUMMARY_MAX_CHARS, schemaMaxLength, SUMMARY_MAX_CHARS } from "../core/summaryLimit";

/**
 * P-59 人物の性格の要約（設計書6.5.10。作者の答え D0256・D0271）。
 *
 * 話ごとに積んだ性格の記録だけを渡し、短い1つの文にまとめさせる。**本文は渡さない。**
 *
 * プロンプトを変更したら version を上げること（上げると、次の抽出で要約を作り直す）。
 *
 * 変更履歴
 * - 1.0: 初版
 */
export const PERSONALITY_SUMMARY_VERSION = "1.0";

/** 書き直しであって創作ではない */
export const PERSONALITY_SUMMARY_TEMPERATURE = 0.2;

export const PERSONALITY_SUMMARY_SYSTEM_PROMPT =
  "あなたは、小説の設定資料を整える編集者です。渡された資料に書かれていることだけを使います。" +
  "出力は指定されたJSON形式のみとし、前置き・後書きを含めません。";

/** 書き方の指示。そのまま返ってきた答えを捨てるため、検算にも同じ行を渡す */
export const PERSONALITY_SUMMARY_RULES: readonly string[] = [
  "多くの話に出てくる性格を先に書き、似た記録は1つにまとめてください。",
  "食い違って見える記録は、どちらかを捨てずに、どんな相手や場面でそうなるかが書かれていればそれを添えてください。",
  "上に書かれていることだけを使い、上の言葉のまま書いてください。推測で足さないでください。",
  "記録を順に並べず、ひと続きの文にしてください。",
  "何話のことかは書かないでください。",
  "「です」「ます」を使わず、言い切りの形で書いてください。",
  `名前から書き始めず、${SUMMARY_MAX_CHARS}字以内の1文か2文にしてください。`,
];

export const PERSONALITY_SUMMARY_SCHEMA = {
  type: "object",
  properties: { personality: { type: "string", maxLength: schemaMaxLength(PERSONALITY_SUMMARY_MAX_CHARS) } },
  required: ["personality"],
} as const;

export function buildPersonalitySummaryPrompt(workTitle: string, material: PersonalityMaterial): string {
  const facets = material.facets
    .map(({ chapters, value }) => `- ${value}（${chapters.length > 0 ? `${chapters.length}つの話に出てくる` : "出てくる話は不明"}）`)
    .join("\n");
  return `小説「${workTitle}」の登場人物「${material.name}」の性格を、1つの短い文にまとめてください。

【性格の記録】（話ごとに別々に書かれたもの）
${facets}

【書き方】
${PERSONALITY_SUMMARY_RULES.map((rule) => `- ${rule}`).join("\n")}`;
}

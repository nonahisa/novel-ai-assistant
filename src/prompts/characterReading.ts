/**
 * P-16 人物の名前の読みの推定（設計書6.126。作者の答え 2026-12-06「要る」）。
 *
 * ルビで決まらなかった名前だけを、まとめて訊く。本文は送らない。
 *
 * プロンプトを変更したら version を上げること。
 *
 * 変更履歴
 * - 1.0: 初版
 */
export const CHARACTER_READING_VERSION = "1.0";

export const CHARACTER_READING_TEMPERATURE = 0;

/** 1回に訊く名前の数 */
export const CHARACTER_READING_BATCH = 40;

export const CHARACTER_READING_SYSTEM_PROMPT =
  "あなたは、日本語の人名と呼び名の読みに詳しい編集者です。" +
  "出力は指定されたJSON形式のみとし、前置き・後書きを含めません。";

export const CHARACTER_READING_SCHEMA = {
  type: "object",
  properties: {
    readings: {
      type: "array",
      items: {
        type: "object",
        properties: { number: { type: "integer" }, reading: { type: "string", maxLength: 60 } },
        required: ["number", "reading"],
      },
    },
  },
  required: ["readings"],
} as const;

export function buildCharacterReadingPrompt(workTitle: string, names: readonly string[]): string {
  return `小説「${workTitle}」の登場人物の名前と呼び名です。それぞれの読みを、ひらがなで答えてください。

【名前】
${names.map((name, index) => `${index + 1}. ${name}`).join("\n")}

【答え方】
- number には、上の番号を書いてください。すべての番号に答えてください。
- reading には、名前全体の読みを、ひらがなだけで書いてください。
- 読みがいくつもある名前は、いちばんよく使われる読みを1つ書いてください。
- 名前の中のひらがなとカタカナは、そのままの音で読みに入れてください。`;
}

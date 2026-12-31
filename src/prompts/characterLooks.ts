import { LOOK_FIELDS, LOOK_VALUE_MAX_CHARS, type LookKey } from "../core/characterLooks";
import type { MentionExcerpt } from "../core/mentionExcerpts";
import { schemaMaxLength } from "../core/summaryLimit";

/**
 * P-17 人物の外見の細目（設計書6.126。作者の答え 2026-12-06「要る」）。
 *
 * 1人に1回、その人物の名前が出てくる所の抜粋だけを渡し、空いている項目の値と、根拠の引用を書かせる。
 * 値は `checkLooks` が引用と照らし、作者が選んだ物だけを入れる。
 *
 * プロンプトを変更したら version を上げること。
 *
 * 変更履歴
 * - 1.0: 初版
 */
export const CHARACTER_LOOKS_VERSION = "1.0";

export const CHARACTER_LOOKS_TEMPERATURE = 0;

export const CHARACTER_LOOKS_SYSTEM_PROMPT =
  "あなたは、小説の作画資料を整える編集者です。本文に書かれていることだけを使います。" +
  "出力は指定されたJSON形式のみとし、前置き・後書きを含めません。";

export function characterLooksSchema(open: readonly LookKey[]): Record<string, unknown> {
  const item = {
    type: ["object", "null"],
    properties: {
      value: { type: "string", maxLength: schemaMaxLength(LOOK_VALUE_MAX_CHARS) },
      evidence: { type: "string", maxLength: 200 },
    },
    required: ["value", "evidence"],
  };
  return { type: "object", properties: Object.fromEntries(open.map((key) => [key, item])), required: [...open] };
}

export function buildCharacterLooksPrompt(input: {
  workTitle: string;
  name: string;
  aliases: readonly string[];
  excerpts: readonly MentionExcerpt[];
  open: readonly LookKey[];
}): string {
  const fields = LOOK_FIELDS.filter((one) => input.open.includes(one.key));
  return `小説「${input.workTitle}」の登場人物「${input.name}」の外見を、本文から項目ごとに取り出してください。

【この人物】
名前：${input.name}
${input.aliases.length > 0 ? `別の呼び名：${input.aliases.join("、")}\n` : ""}
【本文】（この人物の名前が出てくる所の抜粋）
${input.excerpts.map((one) => `［${one.label}］\n${one.text}`).join("\n\n")}

【取り出す項目】
${fields.map((one) => `- ${one.key}：${one.label}（${one.hint}）`).join("\n")}

【書き方】
- 書いてあるのが「${input.name}」の外見だと、本文から分かるものだけを書いてください。抜粋には、ほかの人物の外見も出てきます。
- 本文に無い項目は null にしてください。推測で埋めないでください。多くの項目が null になるのが普通です。
- value は本文の言葉を使い、${LOOK_VALUE_MAX_CHARS}字以内の短い語句で書いてください。
- evidence には、value の言葉が書いてある一節を、本文からそのまま1か所写してください。
- 汗・涙・表情・けがの直後の様子のような、その場だけのものは書かないでください。
- 服装が場面で変わるときは、いちばん多く出てくる服装を書いてください。`;
}

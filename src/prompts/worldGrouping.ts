import { WORLD_GROUP_MAX_CHARS, type WorldGroupBatch } from "../core/worldGrouping";
import { WORLD_CATEGORY_LABELS } from "../models/world";

/**
 * P-58 世界観の項目のまとまり（設計書6.5.14。作者の答え 2026-12-29、D0176②）。
 *
 * 項目の見出しと内容の頭だけを渡し、同じ題材の項目を番号で組にさせる。**中身は書き直させない。**
 * 見出しの例は書かない——例の形（「○○の制度」）が、そのまま見出しに並んだ（2026-12-30 の測り）。
 *
 * 変更履歴
 * - 1.0: 初版
 */
export const WORLD_GROUPING_VERSION = "1.0";

export const WORLD_GROUPING_TEMPERATURE = 0.2;

export const WORLD_GROUPING_SYSTEM_PROMPT =
  "あなたは、小説の設定資料を整える編集者です。項目を題材ごとに分けるだけで、項目の中身は書き直しません。" +
  "出力は指定されたJSON形式のみとし、前置き・後書きを含めません。";

export const WORLD_GROUPING_SCHEMA = {
  type: "object",
  properties: {
    groups: {
      type: "array",
      items: {
        type: "object",
        properties: {
          heading: { type: "string", maxLength: WORLD_GROUP_MAX_CHARS },
          items: { type: "array", items: { type: "integer" } },
        },
        required: ["heading", "items"],
      },
    },
  },
  required: ["groups"],
} as const;

export function buildWorldGroupingPrompt(workTitle: string, batch: WorldGroupBatch, headings: readonly string[]): string {
  const known =
    headings.length > 0 ? `\n【すでにある見出し】（題材が同じ項目は、ここへ入れてください）\n${headings.join("、")}\n` : "";
  const items = batch.items
    .map((item, index) => `${index + 1}. ${item.name}${item.excerpt ? `：${item.excerpt}` : ""}`)
    .join("\n");
  return `小説「${workTitle}」の世界観の項目のうち、同じ題材を扱うものを、1つの見出しの下にまとめてください。

【分類】${WORLD_CATEGORY_LABELS[batch.category]}
${known}
【項目】
${items}

【まとめ方】
- 見出しは、項目に出てくる言葉を使った短い名詞にしてください（${WORLD_GROUP_MAX_CHARS}字まで）。
- 見出しを読んだだけで、どの項目が入っているかの見当がつくようにしてください。寄せ集めの見出しと、分類の名前と変わらない広い見出しは作らないでください。
- その見出しの題材を説明している項目だけを入れてください。同じ言葉が出てくるだけの項目は入れないでください。
- 1つの見出しに2つ以上の項目を入れてください。仲間のいない項目は、どこにも入れずに残してください。
- 1つの項目は、1つの見出しにだけ入れてください。
- 項目は番号で答えてください。`;
}

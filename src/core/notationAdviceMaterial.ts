import type { NotationVariantGroup } from "./notationVariants";
import {
  NOTATION_ADVICE_EXCERPTS_PER_FORM,
  NOTATION_ADVICE_EXCERPT_MAX_CHARS,
  type NotationAdviceGroup,
} from "../prompts/notationAdvice";

/**
 * 「AIに訊く」へ渡す材料を組み立てる（設計書6.73）。
 *
 * **数と出現例の両方を渡す。** 数だけでは「多いほうに揃える」しか言えず、
 * それはAIに訊くまでもない。出現例があれば、会話文だけ別の書き方をして
 * いる（＝わざと揺らしている）ことも読み取れる。
 *
 * 本文そのものは送らない。**渡すのはこの組に関わる行だけ**である。
 *
 * `features/checkNotation.ts` から移した（1.19.2）。モバイル版が同じ材料で訊けるよう
 * core に置く（写しを持つと、抜粋の数や長さが製品とずれる）。
 */
export function notationMaterial(group: NotationVariantGroup): NotationAdviceGroup {
  return {
    label: group.label,
    forms: group.forms.map((form) => ({
      surface: form.surface,
      count: form.occurrences.length,
      excerpts: form.occurrences
        .slice(0, NOTATION_ADVICE_EXCERPTS_PER_FORM)
        .map((occurrence) =>
          occurrence.lineText.trim().slice(0, NOTATION_ADVICE_EXCERPT_MAX_CHARS)
        )
        .filter(Boolean),
    })),
  };
}

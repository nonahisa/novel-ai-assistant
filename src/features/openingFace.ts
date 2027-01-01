import type { WorkEntry } from "../models/types";
import type { KindAppearanceStore } from "../core/kindAppearance";
import { rememberedFaceOrUnset } from "../core/manuscriptFaceStore";
import { decidedViewTypeFor, manuscriptViewTypeFor } from "../core/manuscriptViewTypes";
import { readWorkKind } from "../core/workKindStore";

/**
 * 話を開くときの入口（viewType）を決める、ただ1つの口（設計書6.25.5「開くときの決め方」）。
 *
 * 作品一覧・新規話・挿入・統計・読み上げ・行への移動が、みなここを通る。**入口を、実際に出す向きに合わせる**——
 * 横書の入口で開いて中身だけ縦にすると、作者が「エディターを再度開く」で「原稿（横書）」を選んでも、VS Code は
 * もう同じ入口だとみなして何もしない（2027-01-01 の作者の声「何回エディター直しても縦書きで出ます」）。
 */

let kindAppearance: Pick<KindAppearanceStore, "of"> | undefined;

/** 種類ごとの記録の置き場を渡す（起動のとき `extension.ts` が1回だけ） */
export function setOpeningKindAppearance(store: Pick<KindAppearanceStore, "of"> | undefined): void {
  kindAppearance = store;
}

/**
 * 作者の選択（作品の記録、無ければ同じ種類で最後に選んだ向き）で決まる入口。どちらも無ければ undefined。
 *
 * @param noteArticle 「はい」と答えたのに作品の設定へ書けなかった回の、その場の答え
 */
export async function decidedOpeningViewType(
  work: WorkEntry,
  filePath: string,
  noteArticle = false
): Promise<string | undefined> {
  const kind = await readWorkKind(work);
  return decidedViewTypeFor({
    filePath,
    kind,
    remembered: noteArticle ? "note" : await rememberedFaceOrUnset(work),
    kindVertical: kindAppearance?.of(kind).vertical,
  });
}

/** 話を開くときの入口。作品の外のファイルは、今までどおりの既定 */
export async function openingViewTypeOf(
  work: WorkEntry | undefined,
  filePath: string,
  noteArticle = false
): Promise<string> {
  if (!work) return manuscriptViewTypeFor(undefined);
  return (await decidedOpeningViewType(work, filePath, noteArticle)) ?? manuscriptViewTypeFor(await readWorkKind(work));
}

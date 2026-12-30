import * as path from "./pathText";

/**
 * 同じ場所の、書き方の違いを読み替える（設計書5.7.9「同じ場所の書き方が違うとき」）。
 *
 * git は置き場の根を**ディスクの本当の道**で返す。作品を短い名前（`USERNA~1`）やリンク越しの
 * 道で登録していると、同じ場所なのに文字が合わず、「同じ置き場のほかの作品」を見落とす
 * ——確かめの窓に名前を出さないまま、その作品の変更も送っていた（2026-12-30）。
 *
 * 覚えるのは `realPlace.ts`（ディスクに訊く）。ここは文字の読み替えだけで、Node を使わない
 * （`syncTarget.ts` はブラウザ版でも読まれる）。**今までの比べ方で合う道には触れない**。
 */
const aliases = new Map<string, { from: string; to: string }>();

export function rememberPlaceAlias(from: string, to: string): void {
  aliases.set(path.folderKeyForComparison(from), { from, to });
}

export function forgetPlaceAlias(from: string): void {
  aliases.delete(path.folderKeyForComparison(from));
}

/** 文字の上で、そのフォルダー自身か、その中か */
export function isTextuallyInside(parent: string, child: string): boolean {
  const base = path.folderKeyForComparison(parent);
  const key = path.folderKeyForComparison(child);
  if (key === base) return true;
  const relative = path.relative(base, key);
  return relative.length > 0 && !path.goesOutside(base, relative);
}

/**
 * 作品のフォルダーを、`root` と同じ書き方にした道。`root` の中に無ければ、もとの道のまま返す
 * （返した道は比べるためだけに使う。読み書きは登録の道で行う）
 */
export function folderSeenFrom(root: string, folder: string): string {
  if (aliases.size === 0 || isTextuallyInside(root, folder)) return folder;
  for (const { from, to } of aliases.values()) {
    if (!isTextuallyInside(from, folder)) continue;
    const rest = path.relative(path.folderKeyForComparison(from), path.folderKeyForComparison(folder));
    const seen = rest.length > 0 ? path.join(to, rest) : to;
    if (isTextuallyInside(root, seen)) return seen;
  }
  return folder;
}

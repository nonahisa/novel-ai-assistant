/**
 * 作品を、最近更新した順に並べる（作者の頼み 2026-12-04「モバイル版拡張機能版同様ですが、
 * 更新したものを上に並べてください」。決まりはモバイル版と揃えた。設計書6.97.8）。
 *
 * 「更新」は、作品の話の本文がいちばん新しく変わった時刻（走査が取る `lastEditedAt`）。
 * **新しい順。時刻が同じもの・分からないものは後ろへ名前の順**（分からないものは
 * いちばん後ろ）。元の配列は変えない。
 */
export function orderByRecentEdit<T>(
  items: readonly T[],
  lastEditedOf: (item: T) => number | undefined,
  nameOf: (item: T) => string
): T[] {
  return [...items].sort((a, b) => {
    const ta = lastEditedOf(a);
    const tb = lastEditedOf(b);
    if (ta !== tb) {
      if (ta === undefined) return 1;
      if (tb === undefined) return -1;
      return tb - ta;
    }
    return nameOf(a).localeCompare(nameOf(b), "ja");
  });
}

/** いくつかの時刻のうち、いちばん新しいもの（書庫の時刻＝中のいちばん新しい作品）。無ければ undefined */
export function newestOf(times: readonly (number | undefined)[]): number | undefined {
  let newest: number | undefined;
  for (const t of times) {
    if (t !== undefined && (newest === undefined || t > newest)) newest = t;
  }
  return newest;
}

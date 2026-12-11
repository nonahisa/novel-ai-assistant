/**
 * 指摘・提案の原文（`original`）の中で、直す語（`target`）がどこから始まるか
 * （設計書6.8.9・6.96.5）。
 *
 * ## なぜ欄が要るか
 *
 * 当てる側は長らく `original.indexOf(target)`——原文の中で**最初に出る**語を替えていた。
 * 表記ゆれと名前の付け替えの原文は、行の中でその1か所だけを指すまで前後へ広げた窓なので、
 * 「よい、よい、よい」の3つめの窓は「、よい、よい」になり、2つめが替わっていた。
 * この行は、行ぜんたいへ広げても「何番目の語か」が決まらない。数で持つしかない。
 *
 * ## 欄は、最初の語と違うときだけ付ける
 *
 * 無ければ今までどおり最初の語。ほとんどの指摘は欄が付かないので、置き場・台帳の行も、
 * 指摘の番号も変わらない。
 *
 * `core`（当てる・戻す・写し直す）と `models`（提案の照らし）の両方が使うので、ここに置く。
 */
export interface TargetInOriginal {
  original: string;
  target: string;
  /** 原文の中で直す語が始まる位置（0始まり）。無ければ、最初に出る語 */
  targetOffset?: number;
}

/**
 * 直す語が原文の中で始まる位置。決められなければ `-1`（＝当てない）。
 *
 * **欄があるのにその位置に語が無いときも `-1`。** 最初に出る語へ倒すと、別の語を書き換える
 * （実装ルール1）。
 */
export function targetOffsetIn(finding: TargetInOriginal): number {
  const { original, target, targetOffset } = finding;
  if (targetOffset === undefined) return original.indexOf(target);
  if (!Number.isInteger(targetOffset) || targetOffset < 0) return -1;
  return original.startsWith(target, targetOffset) ? targetOffset : -1;
}

/** 欄の形にする。最初に出る語なら欄を付けない（`{ ...item, ...targetOffsetField(…) }` で足す） */
export function targetOffsetField(
  original: string,
  target: string,
  offset: number
): { targetOffset?: number } {
  return original.indexOf(target) === offset ? {} : { targetOffset: offset };
}

/**
 * ファイルから読んだ欄。無ければ欄ごと無し。
 *
 * **形の違う値は捨てずに `-1` にする。** 欄ごと捨てると「欄の無い指摘」と同じ扱いになり、
 * 最初に出る語——狙いと違う語——へ当たる。`-1` なら `targetOffsetIn` が当てない。
 */
export function readTargetOffset(value: unknown): { targetOffset?: number } {
  if (value === undefined) return {};
  return {
    targetOffset:
      typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : -1,
  };
}

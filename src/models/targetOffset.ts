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
 * ## 欄のある指摘は、原文が行ぜんたい
 *
 * 同じ語が並ぶ行では、行の一部の窓だと、手前の語が知らない所で替わったときに同じ字が
 * 1つ後ろに残り、次の語へ当たる。欄のある指摘だけ原文を行ぜんたいにし、**行が一字でも
 * 違えば当てない**（`originalStartIn`）。欄の無い指摘は今までどおり、行の中の一部でよい。
 *
 * ## 欄は、最初の語と違うときだけ付ける
 *
 * 無ければ今までどおり最初の語。ほとんどの指摘は欄が付かないので、置き場・台帳の行も、
 * 指摘の番号も変わらない。
 *
 * ## 窓のままの指摘は、同じ語が並ぶ行でだけ、検知したときの行を持つ
 *
 * 欄の付かない1つめ・2つめは窓のまま（番号を変えないため）なので、作者が手で直したあとの行で、
 * 窓と同じ字が次の語の所にあるとそこへ当たる（「よい。よい。」の1つめを手で直したあと）。
 * `lineAtDetection` を持つ指摘も、**行が一字でも違えば当てない**。番号には混ぜない。
 *
 * `core`（当てる・戻す・写し直す）と `models`（提案の照らし）の両方が使うので、ここに置く。
 */
export interface TargetInOriginal {
  original: string;
  target: string;
  /**
   * 原文の中で直す語が始まる位置（0始まり）。無ければ、最初に出る語。
   * `-1` は「どの語か決められない」（並べるが、当てない）
   */
  targetOffset?: number;
  /**
   * 検知したときの行ぜんたい。コードが窓を組む指摘のうち、同じ語が行に2つ以上あるものだけが持つ。
   * 行がこれと違えば当てない。位置の欄のある指摘は原文が行ぜんたいなので持たない。
   * **原文・位置の欄と必ず一緒に移す**
   */
  lineAtDetection?: string;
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

/**
 * 原文がその行のどこから始まるか。行に無ければ `-1`。
 *
 * 欄のある指摘は、行ぜんたいが原文と一字違わず同じときだけ見つかったことにする（上の説明）。
 * 行の頭や終わりに書き足された行も「含む」にはなるが、何番目の語かがずれているので断る。
 */
export function originalStartIn(
  lineText: string,
  finding: Pick<TargetInOriginal, "original" | "targetOffset" | "lineAtDetection"> &
    Partial<Pick<TargetInOriginal, "target">>
): number {
  if (finding.lineAtDetection !== undefined && lineText !== finding.lineAtDetection) return -1;
  // 位置の壊れた欄（`-1`）は、当てる側が「どの語か決められない」で断れるよう、行には在ることにする
  if (finding.targetOffset === undefined || finding.targetOffset < 0) {
    const start = lineText.indexOf(finding.original);
    return start !== -1 && cutsRun(lineText, start, finding) ? -1 : start;
  }
  return lineText === finding.original ? 0 : -1;
}

/** 行ぜんたいが一字違わず同じときだけ当てる指摘か（位置の欄か、検知したときの行を持つ） */
export function comparesWholeLine(
  finding: Pick<TargetInOriginal, "targetOffset" | "lineAtDetection">
): boolean {
  return (
    finding.lineAtDetection !== undefined ||
    (finding.targetOffset !== undefined && finding.targetOffset >= 0)
  );
}

/**
 * 記号の連なり（「……」「――」）の途中から当たっているか。
 *
 * 行の頭・終わりに接する窓は、記号の外側の字を持たない。作者が「…と」を手で「……と」に直すと、
 * 2本めの「…」から先が窓と同じ字になり、当てると「………」に崩れる。窓の端に記号があるときだけ、
 * 行の外側の字も見る（行に同じ記号が1つだけの指摘は、検知したときの行を持たないため）
 */
function cutsRun(
  lineText: string,
  start: number,
  { original, target, targetOffset }: Parameters<typeof originalStartIn>[1]
): boolean {
  if (target === undefined || targetOffset !== undefined || !RUN_CHARS.test(target)) return false;
  const at = original.indexOf(target);
  if (at === -1) return false;
  const joins = (outside: string | undefined, edge: string): boolean =>
    outside !== undefined && RUN_CHARS.test(outside) && (outside === "…") === (edge === "…");
  return (
    (at === 0 && joins(lineText[start - 1], target[0])) ||
    (at + target.length === original.length &&
      joins(lineText[start + original.length], target[target.length - 1]))
  );
}

/** その語が始まる位置をすべて（重なる並びも数える） */
function allStarts(text: string, word: string): number[] {
  const found: number[] = [];
  if (word === "") return found;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) found.push(at);
  return found;
}

/**
 * 窓のままの指摘に添える「検知したときの行」。同じ語が行に2つ以上あるときと、直したあとの形が
 * 行にもうあるときだけ（ほとんどの指摘は付かず、行のほかの所を直しても今までどおり当たる）。
 *
 * 直したあとの形があるのは、1つめを当ててから検知し直した行。控え（`lineEditJournal.ts`）は
 * 検知の少し前の書き換えもたどるので、行が無いと、当てたばかりの1つめと重なったと見て断る
 */
export function detectionLineOf(
  line: string,
  at: number,
  word: string,
  suggestion?: string
): { lineAtDetection?: string } {
  // 直す語そのものに含まれる分（「。」」→「」」）は数えない
  const mixed =
    suggestion !== undefined &&
    suggestion !== "" &&
    (line.slice(0, at).includes(suggestion) || line.slice(at + word.length).includes(suggestion));
  return mixed || allStarts(line, word).length >= 2 ? { lineAtDetection: line } : {};
}

/**
 * ファイルから読んだ「検知したときの行」。**形の違う欄は捨てずに空にする**——どの行とも一致しない
 * ので、当てない側へ倒れる（欄ごと捨てると、次の語へ当たる「欄の無い指摘」に戻る）
 */
export function readLineAtDetection(value: unknown): { lineAtDetection?: string } {
  if (value === undefined) return {};
  return { lineAtDetection: typeof value === "string" ? value : "" };
}

/**
 * AIの指摘が、どの語を直すのか決められないか。
 *
 * AIは原文と直す語だけを返し、何番目かを言わない。直す語が原文に2つ以上ある（「わたしわ行く。」の
 * 「わ→は」）・原文が行に2か所以上あるとき、当てる側は最初のものを替えてしまう。
 * **どれに当てても同じ文になるなら決められる**（「がががる」の「がが→が」）ので、当てた結果で比べる。
 *
 * @param lines 指摘の行として分かっているもの（無ければ原文だけで見る）
 */
export function aimIsAmbiguous(
  finding: { original: string; target: string; suggestion: string },
  lines: readonly string[] = []
): boolean {
  const { original, target, suggestion } = finding;
  if (suggestion === "") return false; // 当てる直しが無い
  const inOriginal = allStarts(original, target);
  const differs = (text: string, starts: readonly number[]): boolean =>
    new Set(
      starts.map((at) => text.slice(0, at) + suggestion + text.slice(at + target.length))
    ).size > 1;
  if (differs(original, inOriginal)) return true;
  return lines.some((line) =>
    differs(line, allStarts(line, original).map((start) => start + (inOriginal[0] ?? 0)))
  );
}

/**
 * 位置の欄のある指摘・提案を、置き場（`findings.jsonl`）・台帳（`proposals.jsonl`）・出先の
 * ページへ書くときに `target` へ入れる文。
 *
 * **1.17.1 までとモバイル版は位置の欄を読まない。** 本当の語を書くと、原文の中で最初に出る語へ
 * 当てて別の語を書き換える。原文に無い文を書いておけば、どの版も「原文の中に直す語が無い」で
 * 断る。古い版が置き場を書き直して欄が落ちても、この文だけが残るので当たらない。
 * 古い版の画面では、直す語の所にこの文が出る
 */
export const STORED_TARGET_PLACEHOLDER = "（新しいバージョンで開いてください）";

/** 古い版が書き直して `targetAt` の落ちた行を読んだとき、画面の直す語の所に出す文 */
const LOST_TARGET = "（もう一度検知してください）";

/** ファイルに書く形の欄（本当の語と、原文の中の位置） */
export interface StoredTargetAt {
  offset: number;
  target: string;
}

/**
 * ファイルへ書く形にする。**欄の無い指摘は、渡されたものをそのまま返す**（書く行は今までと同じ）。
 * 番号（`id`）は書く前に本当の語で作ってあるので、ここでは触らない。
 */
export function toStoredTarget<T extends TargetInOriginal>(
  item: T
): T | (Omit<T, "targetOffset"> & { targetAt: StoredTargetAt }) {
  if (item.targetOffset === undefined) return item;
  const { targetOffset, ...rest } = item;
  return {
    ...rest,
    target: STORED_TARGET_PLACEHOLDER,
    targetAt: { offset: targetOffset, target: item.target },
  };
}

/**
 * ファイルから読んだ直す語と位置。`targetAt` が無ければ `target` をそのまま使う（欄は付けない）。
 *
 * **形の違う `targetAt` は捨てずに、位置を `-1` にする。** 欄ごと捨てると「欄の無い指摘」と
 * 同じ扱いになる。`-1` なら `targetOffsetIn` が当てない。
 */
export function readStoredTarget(record: {
  target?: unknown;
  targetAt?: unknown;
}): { target: string; targetOffset?: number } {
  const plain = typeof record.target === "string" ? record.target : "";
  if (record.targetAt === undefined) {
    return plain === STORED_TARGET_PLACEHOLDER
      ? { target: LOST_TARGET, targetOffset: -1 }
      : { target: plain };
  }
  const stored =
    typeof record.targetAt === "object" && record.targetAt !== null
      ? (record.targetAt as Record<string, unknown>)
      : {};
  const { offset, target } = stored;
  if (typeof target !== "string" || target === "") return { target: plain, targetOffset: -1 };
  return {
    target,
    targetOffset:
      typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : -1,
  };
}

/** 記号の連なり（「…」「―」）。1本の連なりを1つと数える */
const RUN_CHARS = /^[…—―]+$/u;

/** 行の中で、その語が始まる位置をすべて */
function wordStarts(line: string, target: string): number[] {
  if (target === "") return [];
  if (RUN_CHARS.test(target)) {
    // 「……」の中の1本を「…」と数えない
    return [...line.matchAll(/…+|[—―]+/gu)]
      .filter((match) => match[0] === target)
      .map((match) => match.index);
  }
  const found: number[] = [];
  // 重ねて数えない（「ああああ」の「ああ」は2つ）
  for (let at = line.indexOf(target); at !== -1; at = line.indexOf(target, at + target.length)) {
    found.push(at);
  }
  return found;
}

/** 行に、その語がまだ残っているか */
export function wordRemains(line: string, target: string): boolean {
  return wordStarts(line, target).length > 0;
}

/**
 * 画面に添える「この行の何番目か」。位置の欄のある指摘だけ（同じ行に同じ見た目の指摘が並ぶため）。
 * 保存する文（`reason`・`message`）には混ぜない
 */
export function describeTargetOrdinal(finding: TargetInOriginal): string {
  if (finding.targetOffset === undefined || targetOffsetIn(finding) === -1) return "";
  const at = finding.targetOffset;
  const ordinal = wordStarts(finding.original, finding.target).filter((start) => start <= at).length;
  return ordinal > 0 ? `（この行の${ordinal}つめ）` : "";
}

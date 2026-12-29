/**
 * 誤字脱字の学習用データの、1件の形と数え方（作者の答え 2026-12-29。D0150・D0155。設計書6.8.22）。
 *
 * **貯めるだけで、学習はしない。** 追記だけの作りで、元に戻した分は打ち消しの行を足す。
 * 題名とファイル名は残さない。VS Code に依存しない。
 */

/** 前後の段落も直した段落も、1つにつきこの字数まで */
const PARAGRAPH_LIMIT = 200;

/**
 * だれの直しか。今あるのは `ai`（AIの指摘を適用・無視した）だけ。
 * `authorAfterAi`（指摘を見て作者が別の形に直した）と `author`（作者が自分で直した）は、
 * あとで拾うときに今の行と混ざらないよう、先に名前だけ決めてある
 */
export type TypoLearningOrigin = "ai" | "authorAfterAi" | "author";

export interface TypoLearningPair {
  v: 1;
  kind: "pair";
  /** 指摘の番号。打ち消しの行と結ぶ */
  id: string;
  workId: string;
  time: string;
  origin: TypoLearningOrigin;
  decision: "applied" | "dismissed";
  providerId: string;
  model: string;
  target: string;
  suggestion: string;
  /** 直す前の段落と、その中で直す字が始まる所 */
  paragraph: string;
  at: number;
  before: string;
  after: string;
}

export interface TypoLearningUndo {
  v: 1;
  kind: "undo";
  id: string;
  workId: string;
  time: string;
}

export type TypoLearningRow = TypoLearningPair | TypoLearningUndo;

/** 前後1段落（空の行は飛ばす）と、直す前の段落。長い段落は直す字のまわりを残す */
export function typoContext(
  text: string,
  line: number,
  at: number,
  targetLength: number
): Pick<TypoLearningPair, "paragraph" | "at" | "before" | "after"> {
  const lines = text.split(/\r?\n/u);
  const paragraph = lines[line - 1] ?? "";
  const near = (step: -1 | 1): string => {
    for (let index = line - 1 + step; index >= 0 && index < lines.length; index += step) {
      if (lines[index].trim() !== "") return lines[index];
    }
    return "";
  };
  const room = Math.max(0, PARAGRAPH_LIMIT - targetLength);
  const start = splitsPair(
    paragraph,
    paragraph.length <= PARAGRAPH_LIMIT
      ? 0
      : Math.max(0, Math.min(at - Math.floor(room / 2), paragraph.length - PARAGRAPH_LIMIT))
  );
  return {
    paragraph: paragraph.slice(
      start,
      splitsPair(paragraph, Math.min(paragraph.length, start + Math.max(PARAGRAPH_LIMIT, targetLength)))
    ),
    at: at - start,
    // 直す所に近い側を残す
    before: near(-1).slice(splitsPair(near(-1), Math.max(0, near(-1).length - PARAGRAPH_LIMIT))),
    after: near(1).slice(0, splitsPair(near(1), PARAGRAPH_LIMIT)),
  };
}

/** 2つで1字の字（𠮷など）の間で切らない */
function splitsPair(text: string, at: number): number {
  return at > 0 && at < text.length && /[\uD800-\uDBFF]/u.test(text[at - 1]) && /[\uDC00-\uDFFF]/u.test(text[at])
    ? at - 1
    : at;
}

/** ファイルの中身を行ごとに読む。途中で切れた行・知らない形の行は飛ばす（ほかの行は使える） */
export function parseTypoLearning(body: string): TypoLearningRow[] {
  return body.split("\n").flatMap((line): TypoLearningRow[] => {
    if (line.trim() === "") return [];
    try {
      const row = JSON.parse(line) as Partial<TypoLearningRow>;
      return row.v === 1 && typeof row.id === "string" && (row.kind === "pair" || row.kind === "undo")
        ? [row as TypoLearningRow]
        : [];
    } catch {
      return [];
    }
  });
}

/** 打ち消されていない1件ずつ。同じ指摘を決め直していれば、あとの判断だけを数える */
export function standingPairs(rows: readonly TypoLearningRow[]): TypoLearningPair[] {
  const standing = new Map<string, TypoLearningPair>();
  for (const row of rows) {
    const key = `${row.workId}\n${row.id}`;
    if (row.kind === "pair") standing.set(key, row);
    else standing.delete(key);
  }
  return [...standing.values()];
}

/** 「適用 120件・無視 45件（0.2MB）」 */
export function describeTypoLearning(rows: readonly TypoLearningRow[], bytes: number): string {
  const pairs = standingPairs(rows);
  const applied = pairs.filter((pair) => pair.decision === "applied").length;
  const size = bytes < 100_000 ? `${Math.ceil(bytes / 1000)}KB` : `${(bytes / 1_000_000).toFixed(1)}MB`;
  return `適用 ${applied}件・無視 ${pairs.length - applied}件（${size}）`;
}

import * as path from "./pathText";
import { pad2 } from "./pad2";

/**
 * 修行の千本ノック（設計書6.110）の、置き場・ファイル名・先頭の見出し。
 *
 * **修行の1本は話ではない。** 書庫の根そのものを作品として登録していると、走査は書庫の
 * `修行/` の中まで歩く。外している所は `test/unit/cross/practiceExcluded.test.ts` が見張る。
 *
 * ここは vscode に触らない（MCP・走査の純粋な部品からも名前だけを使う）。
 */

/** 書庫（または作者の選んだ場所）の中の置き場 */
export const PRACTICE_DIR = "修行";

/** 修行の記録（1本ごとの時間と字数） */
export const PRACTICE_RECORD_FILE = "記録.json";

/** 修行の型。`opening` は物語の冒頭だけ、`short` は始まりから終わりまで */
export type PracticeKind = "opening" | "short";

export const PRACTICE_KIND_LABELS: Readonly<Record<PracticeKind, string>> = {
  opening: "書き出し",
  short: "短編",
};

/** 型ごとの、選べる時間（分）と既定 */
export const PRACTICE_MINUTES: Readonly<
  Record<PracticeKind, { readonly choices: readonly number[]; readonly initial: number }>
> = {
  opening: { choices: [5, 10, 15], initial: 10 },
  short: { choices: [15, 30, 45, 60], initial: 30 },
};

/** 下の `practiceFileNames` が作る名前の形 */
const PRACTICE_NAME = /^\d{4}-\d{2}-\d{2}_\d{4}_(?:書き出し|短編)_.+\.md$/;

/**
 * その場所が、修行の1本か。
 *
 * **フォルダーの名前と、ファイルの名前の形の両方で決める。** 作者の章フォルダーや作品の名前が
 * 「修行」のことはありうるので、名前だけで外すと、その中の話が一覧から黙って消える。
 * Mac は濁点を分けた字（NFD）で返すことがあるので、組んでから比べる。
 *
 * @param location 絶対の場所でも、作品や置き場からの相対の道でもよい
 */
export function isPracticeFilePath(location: string): boolean {
  const segments = location.split(/[\\/]+/);
  const name = segments[segments.length - 1] ?? "";
  const folder = segments[segments.length - 2] ?? "";
  return folder.normalize("NFC") === PRACTICE_DIR && PRACTICE_NAME.test(name.normalize("NFC"));
}

/** 同じ名前があったときに試す数 */
const NAME_TRIES = 50;

/** ファイル名に使えない字（Windows がいちばん厳しいので、それに合わせる）と制御文字 */
const UNUSABLE_IN_NAME = /[\\/:*?"<>|\p{Cc}]/gu;

/**
 * 1本のファイル名の候補（先頭から試す）。同じ分に同じ題材で2本始めたら、後ろに番号を足す
 * ——**既にあるファイルへは書かない。** 時刻は作者の機械の地方時。
 */
export function practiceFileNames(kind: PracticeKind, theme: string, at: Date): string[] {
  const stamp =
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}_` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`;
  // 末尾の「.」と空白は Windows が黙って落とすので、こちらで落としておく
  const safe = theme.replace(UNUSABLE_IN_NAME, "").replace(/[.\s]+$/u, "").trim() || "お題";
  const stem = `${stamp}_${PRACTICE_KIND_LABELS[kind]}_${safe}`;
  const names = [`${stem}.md`];
  for (let n = 2; n <= NAME_TRIES; n += 1) names.push(`${stem}_${n}.md`);
  return names;
}

/**
 * 先頭に置く見出し（お題・型・時間）。最後の改行のあとから作者が書く。
 *
 * **投稿サイトの頭の欄と同じ形（`【…】` で始まり `【本文】` で終わる）にする。** 字数・読み上げ・
 * 投稿用のコピーは、この形の頭の欄をもとから本文に数えない（`metadataParser.ts`）。
 * 修行だけの外し方を別に作ると、下の欄・［保存］・ステータスバーの字数が食い違う。
 */
export function practiceHeader(input: {
  readonly kind: PracticeKind;
  readonly theme: string;
  readonly constraints: readonly string[];
  readonly minutes: number;
}): string {
  return [
    `【お題】${input.theme}`,
    `${PRACTICE_KIND_LABELS[input.kind]}・${input.minutes}分`,
    ...input.constraints,
    "",
    "【本文】",
    "",
  ].join("\n");
}

/** 記録の置き場（修行の1本と同じフォルダー） */
export function practiceRecordPath(practiceFolder: string): string {
  return path.join(practiceFolder, PRACTICE_RECORD_FILE);
}

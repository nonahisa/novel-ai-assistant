/**
 * 学習した文字変換の記録の置き場（`<作品>/.aiwriter/ime/<端末の番号>.jsonl`。設計書5.5.23。受付 T0057）。
 *
 * 未公開の人物名や短い台詞が入りうるので、**ふつうは無いものとして扱う**——記録（`add -A`）・未送信の数・
 * 競合・編集者へ渡す写し・復元・Google ドライブのどれにも入れない。GitHub へ出るのは、送信のあとに
 * `features/imeWorkLearning.ts` が名指しした、この端末の1ファイルだけ。
 *
 * `git.ts` など起動の道のファイルから読むので、ここは何も import しない
 */
export const LEARNING_DIRECTORY = ".aiwriter/ime/";

/** 記録する・渡すときに外す指定（置き場の根から、どの作品の分も） */
export const LEARNING_EXCLUDE = ":(top,exclude,glob)**/.aiwriter/ime/**";
/** 学習の記録だけを指す指定 */
export const LEARNING_ONLY = ":(top,glob)**/.aiwriter/ime/**";

/** 学習の記録の中か（作品＝置き場でも、書庫の中の作品でも）。`.aiwriter/exports/ime/`（辞書）は別のもの */
export function isLearningPath(filePath: string): boolean {
  return `/${filePath.replace(/[\u005C]/g, "/")}`.includes(`/${LEARNING_DIRECTORY}`);
}

/** 端末の番号の形（エンジンの `valid_dev` と同じ） */
const DEVICE = /^[0-9a-fA-F]{8,32}$/;

/** この端末の記録の、置き場の根からの道。`prefix` は書庫の中の作品の `作品/`（作品＝置き場なら空） */
export function learningPathOf(prefix: string, device: string): string | undefined {
  return DEVICE.test(device) ? `${prefix}${LEARNING_DIRECTORY}${device}.jsonl` : undefined;
}

/** 記録のファイルの名前なら、端末の番号 */
export function learningDeviceOf(fileName: string): string | undefined {
  const device = fileName.endsWith(".jsonl") ? fileName.slice(0, -".jsonl".length) : "";
  return DEVICE.test(device) ? device : undefined;
}

/** 学習の記録だけを入れた記録の件名（運ぶとき・消すとき） */
export const LEARNING_SUBJECT = "学習した文字変換の同期";
export const LEARNING_REMOVAL_SUBJECT = "学習した文字変換の記録を削除";

/** 原稿の変わらない記録か（復元の一覧に出さない） */
export function isLearningSubject(subject: string): boolean {
  return subject === LEARNING_SUBJECT || subject === LEARNING_REMOVAL_SUBJECT;
}

import { findAction } from "./actionTree";
import { keysForHost } from "./keyLabels";

/**
 * 同期まわりの案内の文で名指す、メニューの項目の名前（作者の判断 2026-11-01）。
 *
 * **名前は詳細メニューの定義（`ACTION_TREE`）から引く。** 案内の文に書き写すと、
 * メニューの名前を変えたときに文だけが古くなる（「GitHubと同期」の「GitHub の
 * 書き換えを受け取る」を押して、と言うのに、その項目がもう無い——が実際に起きた）。
 * `nameRename.ts` の `findAction(...).label` と同じ形。
 *
 * 木から引けなかったとき（名前の付け替えの途中など）の控えの名前も持つ。
 * `processAvailability.ts` は `actionTree.ts` から読まれる側なので、ここを読まない
 * （互いに読み合う形にしない）。あちらの文は単体テストが名前と突き合わせる。
 */

export const SAVE_AND_SYNC_COMMAND = "novelai.saveAndSync";
export const SETUP_GITHUB_COMMAND = "novelai.setupGithub";
export const FINISH_REVIEW_COMMAND = "novelai.finishReviewAndReturn";

/** 同期の入口（「保存・同期」） */
export function saveAndSyncLabel(): string {
  return findAction(SAVE_AND_SYNC_COMMAND)?.label ?? "保存・同期";
}

/** 送り先を決める入口（「GitHub初期設定」） */
export function setupGithubLabel(): string {
  return findAction(SETUP_GITHUB_COMMAND)?.label ?? "GitHub初期設定";
}

/** 編集者が作者へ送る唯一の入口（「校閲終了・返却」） */
export function finishReviewLabel(): string {
  return findAction(FINISH_REVIEW_COMMAND)?.label ?? "校閲終了・返却";
}

/**
 * 記録する人の名前（git の user.name／email）が無いときの案内。
 *
 * 以前は「『GitHubと同期』から一度設定してください」だったが、その項目は詳細
 * メニューから外した（作者の判断 2026-11-01）。名前を訊く画面は、作品一覧の
 * 右クリックの「GitHubと同期」→「いまの原稿を履歴に残す」に残っている
 * （`gitOnboarding.ts` の `recordChanges` が訊く）。「保存・同期」はまとめて
 * 進める流れなので、途中で入力欄を出さない。
 */
export const IDENTITY_MISSING_HINT =
  keysForHost("記録する人の名前が未設定です。作品一覧で作品を右クリックし、") +
  "「GitHubと同期」→「いまの原稿を履歴に残す」を押すと、名前を設定して記録できます。";

/**
 * 記録の前の取り込みが途中で切れたとき（`fastForwardKeepingEdits` の `interrupted`）。
 * 取り込みは、手元で直したファイルに触らない（重なっていれば始めない）ので、そのことを先に安心として言う
 */
export const PULL_INTERRUPTED =
  "GitHub の変更の取り込みが途中で止まったため、記録も送信もしていません。" +
  "このパソコンで直した文は、そのまま残っています。少し待ってから、もう一度お試しください。";

/**
 * 手元で同期から外してあるファイルと同じ名前のものが届くとき（`readIgnoredCollisions`）。
 * 取り込むと上書きされて戻せないので、取り込まずに止めて名前を見せる
 */
export function describeIgnoredCollision(files: readonly string[]): string {
  return (
    "このパソコンで同期から除外しているものと、同じ名前で中身の違うものが、GitHub から届いています。" +
    "取り込むとこのパソコンのファイルが失われるため、取り込みを中止しました。\n" +
    `${listIgnored(files)}\n` +
    "このパソコンの、上の名前のファイルやフォルダーの名前を変えるか、別の場所へ移してから、もう一度お試しください。"
  );
}

/** 編集用フォルダーの合わせ直しで、まだ記録していない新しいファイルが消える形（`findUnrecordedOverwrites`） */
export function describeUnrecordedCollision(files: readonly string[]): string {
  return (
    "このパソコンの、未記録の新しいファイルと、同じ名前で中身の違うものが、GitHub から届いています。" +
    "取り込むとこのパソコンのファイルが失われるため、取り込みを中止しました。\n" +
    `${listIgnored(files)}\n` +
    "このパソコンの、上の名前のファイルの名前を変えるか、別の場所へ移してから、もう一度お試しください。"
  );
}

/** 「復元」で、同じ形のとき（`findIgnoredOverwrites`）。外してあるものは、戻す前の自動保存にも残らない */
export function describeIgnoredByRestore(files: readonly string[]): string {
  return (
    "いまは同期から除外しているファイルが、選んだ時点のものと入れ替わって消えるため、以前の状態へは戻していません。" +
    `原稿は変更していません。\n${listIgnored(files)}\n` +
    "上の名前のファイルやフォルダーの名前を変えるか、別の場所へ移してから、もう一度「復元」を押してください。"
  );
}

function listIgnored(files: readonly string[]): string {
  // フォルダーは末尾が「/」で来る（中身ごと消える形）
  const shown = files
    .slice(0, 5)
    .map((file) => (file.endsWith("/") ? `・${file.slice(0, -1)}（フォルダー）` : `・${file}`));
  const rest = files.length - shown.length;
  return `${shown.join("\n")}${rest > 0 ? `\nほか ${rest}件` : ""}`;
}

/** 同じことを、開いたときの点検の1行の知らせ（括弧の中）に収める形。名前と直し方は、押したときに全部出る */
export function describeIgnoredCollisionBriefly(files: readonly string[]): string {
  const more = files.length > 1 ? `ほか ${files.length - 1}件` : "";
  return (
    `同期から除外している「${(files[0] ?? "").replace(/\/$/, "")}」${more}が、受信したファイルで上書きされるため、中止しました。` +
    `「${saveAndSyncLabel()}」を押すと、直し方を表示します`
  );
}

/**
 * 原稿に「どちらの文を残すか決まっていない」所があるときの直し方（1文）。
 *
 * 「『競合解決』で直して」と言っていたが、その項目は詳細メニューから外した
 * （作者の判断 2026-11-01）。手元では「保存・同期」を押せば、終わりの知らせのボタンで
 * 残す文を選ぶ画面へ進める（食い違ったまま止まっている置き場でも、競合の印ごと記録されて
 * しまった話でも同じ。`syncAllWorks.ts` の `nextSteps`）。**ブラウザ版では残す文を選ぶ画面が使えない**（git を起動できない）
 * ので、VS Code のソース管理へ案内する（設計書5.8.9）。
 */
export function conflictFixHint(canRunProcesses: boolean): string {
  if (!canRunProcesses) {
    return (
      "VS Code のソース管理（左の枝分かれの印）で、どちらの文を残すか選んで直してください。"
    );
  }
  return `「${saveAndSyncLabel()}」を押すと、完了の通知の「残す文を選ぶ」から、残す文を選べます。`;
}

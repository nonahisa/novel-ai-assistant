import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";
import { checkCasual, findCasual } from "../support/casualWording";

/**
 * 同期・GitHub・Google ドライブ・編集者との受け渡しの文に、くだけた言い方を戻さない
 * （作者の決定 D0334・D0336・D0342、2027-01-01）。言葉の表は `support/casualWording.ts`。
 *
 * コメントやログでは今も使っている言い方なので、書いた本人は画面へ出したことに気づかない。
 *
 * **ボタンと一覧の項目の名前は、ここでは直していない**（作者が別の表で見てから替える）。
 * 替えたら `NAMES` から消す——当たらなくなった行が残っていると、下の試験が落ちる。
 */

/** 見るファイル（`src/` からの道）。文を借りている先も入れる */
const SCOPE =
  /^(core\/(autoResendPlan|conflictFile|drive\w*|git[A-Z]\w*|git|github\w*|handoffPlan|syncAllPlan|syncEntryNames|syncPresave|syncTarget|ignoredCollisions|libraryMerge|massDeleteText|mergeGuard|mergePreview|unsentMark|editorFetchTrouble|postingLedgerMerge|workPickNotes|googleLogin|googleOAuth|googleClientConfig)|features\/(addWorkFromGithub|addWorkFromGithubWeb|driveSync|driveWorkImport|gitOnboarding|gitRestore|gitSync|githubRepoPicker|googleDriveAuth|handoffSync|joinAsEditor|mergeIntoLibrary|offerLibraryMerge|renamedApart|resolveConflicts|resolveDivergence|resolveSyncTarget|revokeEditorAccess|shareWithEditor|strandedDraftCompare|strandedDraftNotice|syncAllWorks|syncDigest|deleteEditingRepository|editingAutomation|autoResend|finishReview|leftMarkers|missingWorksNotice|postingPlace|largeFilesIgnore|editingSite))\.ts$/;

/** まるごと見ないファイルと、その理由 */
const SKIPPED: ReadonlyArray<readonly [file: string, reason: string]> = [
  ["core/gitSyncMenuText.ts", "「◯◯ を GitHub とそろえる」の一覧。作者が文を選んだ（案A、2026-10-13）"],
  ["core/driveSyncPlan.ts", "一覧のファイルが壊れているときの訳。ログと試験にしか出ない"],
];

/** 残してあるボタンと項目の名前（作者が名前の表で見ている途中） */
const NAMES: ReadonlyArray<readonly [file: string, name: string]> = [
  ["core/gitSyncStatusText.ts", "2台の原稿をそろえる"],
  ["features/addWorkFromGithub.ts", "ここに取り寄せる"],
  ["features/addWorkFromGithub.ts", "ghで取り寄せる"],
  ["features/driveWorkImport.ts", "ここに取り寄せる"],
  ["features/renamedApart.ts", "$(arrow-left) 左の名前にそろえる（このパソコン）"],
  ["features/renamedApart.ts", "$(arrow-right) 右の名前にそろえる（もう1台）"],
  ["features/resolveConflicts.ts", "そろえるのをやめる"],
  ["features/resolveDivergence.ts", "そろえる"],
  ["features/resolveDivergence.ts", "そろえる（設定資料は新しいほうへ）"],
  ["features/resolveDivergence.ts", "そろえる（1件ずつ選ぶ）"],
  ["features/shareWithEditor.ts", "$(clock) あとで招く"],
  ["features/shareWithEditor.ts", "リンクを写す"],
];

/** 名前ではないが残す文と、その理由 */
const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["core/driveSyncEngine.ts", "ほかの端末の目録が置かれています", "ログにしか出ない訳"],
  ["core/driveSyncEngine.ts", "目録の端末IDがフォルダーの名前と違います", "ログにしか出ない訳"],
  ["core/driveSyncEngine.ts", "向こうの中身が目録と合いません", "ログにしか出ない訳"],
  ["core/driveSyncEngine.ts", "系譜は進めていません", "ログにしか出ない訳"],
  ["features/autoResend.ts", "同じ記録を GitHub に断られた", "自動の送り直しを見送った訳。ログと試験にしか出ない"],
  ["features/gitSync.ts", "同期を確かめています…", "作品一覧の見出し（views/workTree.ts）と、よくある質問が同じ字を引いている。替えるときは3つ一緒に"],
  ["features/gitSync.ts", "（確かめています…）", "上と同じ表示の短い形"],
  ["features/shareWithEditor.ts", "写し直す前", "バックアップのフォルダーの名前"],
];

describe("同期と受け渡しの文に、くだけた言い方が無い", () => {
  test("画面に出る文は、一般のアプリの言葉で書く", () => {
    const checked = checkCasual({ scope: SCOPE, skipped: SKIPPED, names: NAMES, allowed: ALLOWED });
    expect(checked.files).toBeGreaterThanOrEqual(60);
    expect(checked.left).toEqual([]);
    expect(checked.unused, "もう無い名前や文を、許したままにしない").toEqual([]);
  });

  test("くだけた言い方は拾い、直した言い方とログは拾わない", () => {
    const sample = [
      'show("GitHub から取り寄せられませんでした。もう一度押してください。");',
      'show("GitHub からダウンロードできませんでした。もう一度お試しください。");',
      'show("控えが読めません");',
      'show("同期の記録を読み込めません。保存先の置き場所を確認してください。");',
      'logStep("取り寄せを確かめた");',
      "show(`「${title}」は、もう一度［保存・同期］を押してください。`);",
      "show(`「${title}」を機械へ写しました。`);",
    ].join("\n");
    expect(findCasual("見本.ts", "見本.ts", sample).map((one) => one.line)).toEqual([1, 3, 7]);
  });
});

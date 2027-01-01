import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";
import { screenLiterals } from "../support/screenLiterals";
import { srcSources } from "../support/srcSources";

/**
 * 同期・GitHub・Google ドライブ・編集者との受け渡しの文に、くだけた言い方を戻さない
 * （作者の決定 D0334・D0336・D0342、2027-01-01）。
 *
 * 言い換えの表は `~/.claude/dev-helper/data/手順/画面の言葉の表_モバイル版_20270101.md`。
 * コメントやログでは今も使っている言い方なので、書いた本人は画面へ出したことに気づかない。
 *
 * **ボタンと一覧の項目の名前は、ここでは直していない**（作者が別の表で見てから替える）。
 * 替えたら `NAMES` から消す——当たらなくなった行が残っていると、下の試験が落ちる。
 */
const CASUAL: ReadonlyArray<readonly [word: RegExp, instead: string]> = [
  [/取り寄せ/, "ダウンロード・追加"],
  [/確かめ/, "確認"],
  [/もう一度押し/, "もう一度お試しください（名前を言うなら ［○○］を押してください）"],
  [/ネットにつなが|(GitHub|ドライブ)とつなが|つながって(いま|から)/, "接続"],
  [/機械/, "端末・パソコン"],
  [/台帳|目録|系譜/, "記録・ファイルの一覧・変更の履歴"],
  [/(?<!読み込)読め(な|ま|ず)/, "読み込めません"],
  [/書けません/, "保存できません"],
  [/招[くいけ]/, "招待"],
  [/断られ/, "拒否されました・許可されませんでした"],
  [/手で(消|外|直して保存|解決|確認)/, "手動で"],
  [/そろえ|そろって|揃/, "同期・統一"],
  [/無[いくけ]/, "ない・見つからない・削除された"],
  [/同じ(所|ところ)/, "同じ箇所"],
  [/写し|写[すせ]/, "コピー"],
  [/控え/, "バックアップ・同期の記録"],
  [/置き場(?!所)/, "保存先・リポジトリ"],
  [/送りました|送れませ|送れなかった|送っていません|受け取りました|受け取れませ|受け取れなかった/, "送信・受信"],
  [/要りま|要らな/, "必要・不要"],
  [/ので、/, "ため、"],
  [/を済ませました|済んでいません/, "完了"],
  [/様子/, "状態"],
  [/手を触れて/, "変更して"],
];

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
  ["features/missingWorksNotice.ts", "作品のフォルダーが無いときの案内", "知らせに付けるログ用の名前"],
  ["features/shareWithEditor.ts", "写し直す前", "バックアップのフォルダーの名前"],
];

interface Found {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function findCasual(file: string, fullPath: string, body: string): Found[] {
  return screenLiterals(fullPath, body)
    .filter((one) => CASUAL.some(([word]) => word.test(one.text)))
    .map((one) => ({ file, line: one.line, text: one.text }));
}

const isName = (found: Found, [file, name]: readonly [string, string]): boolean =>
  found.file === file && found.text === name;
const isAllowed = (found: Found, [file, snippet]: readonly [string, string, string]): boolean =>
  found.file === file && found.text.includes(snippet);

describe("同期と受け渡しの文に、くだけた言い方が無い", () => {
  test("画面に出る文は、一般のアプリの言葉で書く", () => {
    const sources = srcSources().filter(({ file }) => SCOPE.test(file));
    // 名前を変えたファイルが、黙って見られなくなるのを防ぐ
    expect(sources.length).toBeGreaterThanOrEqual(60);

    const findings = sources
      .filter(({ file }) => !SKIPPED.some(([skipped]) => skipped === file))
      .flatMap(({ file, fullPath, body }) => findCasual(file, fullPath, body));
    const left = findings
      .filter((found) => !NAMES.some((one) => isName(found, one)) && !ALLOWED.some((one) => isAllowed(found, one)))
      .map((found) => {
        const instead = CASUAL.filter(([word]) => word.test(found.text)).map(([, words]) => words);
        return `${found.file}:${found.line} ${found.text.trim()} → ${instead.join("／")}`;
      });
    expect(left).toEqual([]);

    const unused = [
      ...NAMES.filter((one) => !findings.some((found) => isName(found, one))),
      ...ALLOWED.filter((one) => !findings.some((found) => isAllowed(found, one))),
    ];
    expect(unused, "もう無い名前や文を、許したままにしない").toEqual([]);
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

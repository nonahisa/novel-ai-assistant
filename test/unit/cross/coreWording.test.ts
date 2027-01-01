import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";
import { checkCasual } from "../support/casualWording";

/**
 * `src/core/` の残り全部の文に、くだけた言い方を戻さない
 * （作者の決定 D0334・D0336・D0340・D0342、2027-01-01。直しの3回目）。
 *
 * 言葉の表は `support/casualWording.ts`。**見る範囲は「core のうち、前の2つの見張り
 * （`syncWording`・`postingAiWording`）が見るファイルと `data/` を除いた全部」**——
 * 新しく足したファイルも、名前を書き足さなくても入る。
 *
 * **ボタンと一覧の項目の名前は、ここでも直していない**（作者が別の表で見てから替える）。
 */

/** 前の2つの見張りが持つ、core のファイルの並び。写しを作らず、試験のソースから読む */
function watchedElsewhere(test: string): string[] {
  const source = readFileSync(path.resolve(__dirname, test), "utf8");
  return [...source.matchAll(/core\\\/(\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))/g)].map((found) => found[1]);
}
const ELSEWHERE = [...watchedElsewhere("syncWording.test.ts"), ...watchedElsewhere("postingAiWording.test.ts")];

/** ほかの見張りの分と、生成した写し（`core/data/`）を除いた core のファイル。`names` を渡すと、さらに絞る */
function coreFiles(names = "[\\w/]+"): RegExp {
  return new RegExp(`^core/(?!data/|(?:${ELSEWHERE.join("|")})\\.ts$)(?:${names})\\.ts$`);
}

/** まとまり。どれにも入らないファイルは、最後の「そのほか」が見る */
const GROUPS: ReadonlyArray<readonly [what: string, names: string, atLeast: number]> = [
  ["メニューと使い方", "action\\w*|mainMenu\\w*|menu\\w*|step\\w*|procedures|guided\\w*|feature\\w*|help\\w*|writerStyle|writerGuideDoc|requirements|setup\\w*|prerequisites|pcMemoryHelp|tutorial\\w*", 20],
  ["設定資料", "character\\w*|settings\\w*|location\\w*|narrator\\w*|pending\\w*|duplicateId\\w*|customField\\w*|address\\w*|name\\w*|ability\\w*|organization\\w*|relation\\w*|personality\\w*|changeSignificance", 75],
  ["校正と検知", "proofread\\w*|notation\\w*|ijiDokun\\w*|keepWord\\w*|contradiction\\w*|factContradiction\\w*|allowedFact\\w*|foreshadow\\w*|finding\\w*|writingStyle\\w*|typo\\w*|lineEdit\\w*|verdict\\w*|parenRuby\\w*|sjis\\w*", 40],
  ["読み込みと保存の失敗", "textFile|atomicWrite|ledger\\w*|record\\w*|unreadable\\w*|readWriteGuard|openDocumentEdit|manuscript\\w*|keyedListMerge|work\\w*|\\w+Store|utf8\\w*|eol\\w*", 90],
  ["読み上げ", "voice\\w*|wav\\w*|reading\\w*|ime\\w*", 25],
];
const REST = `(?!(?:${GROUPS.map(([, names]) => names).join("|")})\\.ts$)[\\w/]+`;

/** まるごと見ないファイルと、その理由 */
const SKIPPED: ReadonlyArray<readonly [file: string, reason: string]> = [
  ["core/settingsSchema.ts", "作品の中に置く、外部AI向けの約束とスキーマの文。1字でも変えるとファイルが書き換わる"],
  ["core/featureGuide.ts", "［AIに相談］へ渡す使い方の資料。画面には出ない"],
  ["core/ijiDokunTable.ts", "同音異義の語そのものと、その意味の説明"],
  ["core/commandCoverage.ts", "外部AIで届く操作の控え。試験と文書にしか出ない"],
  ["core/mcpEditorPolicy.ts", "外部AIの道具ごとの決まりの理由。画面には出ない"],
  ["core/coverInk.ts", "外部AI（MCP）へ返す文"],
  ["core/storyCalendar.ts", "AIへの指示文・AIへ渡す材料"],
];

/** 残してあるボタンと項目の名前（作者が名前の表で見ている途中） */
const NAMES: ReadonlyArray<readonly [file: string, name: string]> = [
  ["core/community.ts", "場所をもう一度写す"],
  ["core/confirmMemory.ts", "読み上げの読みの確かめ：料金の確認"],
  ["core/confirmMemory.ts", "表記ゆれ：揃え方の決め方"],
  ["core/confirmMemory.ts", "原稿の画面：改行コードを揃える案内"],
  ["core/stepDefs.ts", "3. 機械による検出"],
  ["core/writerStyle.ts", "GitHub にある作品を取り寄せる"],
];

/** 名前ではないが残す文と、その理由 */
const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["core/actionTree.ts", "拡張機能が機械的に行う", "見張りの言葉に字が重なるだけ"],
  ["core/aiInstructions.ts", "ここには書けません", "作品の中や書き出し先のファイルに書く文"],
  ["core/authorReaderType.ts", "推し量ったもので、", "見張りの言葉に字が重なるだけ"],
  ["core/changeSignificance.ts", "なので、紹介には書かない", "点数の内訳。画面にもログにも出していない"],
  ["core/characterIntroduction.ts", "指示の写し", "ログにしか出ない"],
  ["core/contestInbox.ts", "字数を読めませんでした", "公募の候補の一覧に入って、AIへも渡る"],
  ["core/contradictionMatch.ts", "同じ日で前後が読めない", "AIへの指示文・AIへ渡す材料"],
  ["core/duplicateIdStore.ts", "読めない文字があります", "壊れたファイルの道へ回すための印。画面には出ない"],
  ["core/editorMode.ts", "この作品が編集用の写しかどうか", "外部AI（MCP）へ返す文"],
  ["core/editorMode.ts", "から確かめられませんでした。念のため", "外部AI（MCP）へ返す文"],
  ["core/editorMode.ts", "編集者へ渡した写し（編集者モード）", "外部AI（MCP）へ返す文"],
  ["core/emotionCurve.ts", "AIが測った目安なので、", "作品の中や書き出し先のファイルに書く文"],
  ["core/externalAccessPermission.ts", "身元の証明ではありません", "作品の中や書き出し先のファイルに書く文"],
  ["core/externalAccessPermission.ts", "機械ごとの判断です", "作品の中や書き出し先のファイルに書く文"],
  ["core/factContradiction.ts", "の心が話している場面なので、", "AIへの指示文・AIへ渡す材料"],
  ["core/featurePrerequisites.ts", "novel.scan が返します", "外部AI（MCP）へ返す文"],
  ["core/gpuLoad.ts", "秒なので、", "ログにしか出ない"],
  ["core/imeLearningSync.ts", "sync-info の", "ログにしか出ない"],
  ["core/imeLearningSync.ts", "写し", "ログにしか出ない"],
  ["core/imeLearningSync.ts", "機械ID の形が違います", "ログにしか出ない"],
  ["core/imeWorkLearning.ts", "写し", "ログにしか出ない"],
  ["core/imeWorkLearningCommit.ts", "学習の記録の一覧を読めませんでした", "ログにしか出ない"],
  ["core/issueReport.ts", "そのまま写せます", "作品の中や書き出し先のファイルに書く文"],
  ["core/keyLabels.ts", "」を読めません", "作り手の書き間違いを止める例外"],
  ["core/koyobunNotationTable.ts", "がまとめたもので、", "見張りの言葉に字が重なるだけ"],
  ["core/locationPlacement.ts", "控えの間", "部屋の名前"],
  ["core/logger.ts", "作品のフォルダーが見つからないので、", "ログにしか出ない"],
  ["core/logger.ts", "JSONとして読めない", "ログにしか出ない"],
  ["core/manuscriptDisconnect.ts", "この面がつながりました", "ログにしか出ない"],
  ["core/nameOriginFit.ts", "日本の話と見立てました", "AIへの指示文・AIへ渡す材料"],
  ["core/narratorNameSlip.ts", "三人称の語りに読めます", "「そう受け取れる」の意味"],
  ["core/notationAdviceValidation.ts", "そろえない", "AIの答えを見分ける言葉"],
  ["core/noteCover.ts", "コントラストが足りないので、", "ログにしか出ない"],
  ["core/noteKeys.ts", "」を読めません（noteKeys.ts）", "作り手の書き間違いを止める例外"],
  ["core/pcMemoryHelp.ts", "この順に確かめてください", "AIへの指示文・AIへ渡す材料"],
  ["core/pendingReview.ts", "もう台帳に居ます", "外部AI（MCP）へ返す文"],
  ["core/pendingReview.ts", "対象の記録が台帳にありません", "外部AI（MCP）へ返す文"],
  ["core/personalitySummary.ts", "指示の写し", "ログにしか出ない"],
  ["core/plotDialogueValidation.ts", "決まったことの確かめ直し", "AIの答えを見分ける言葉"],
  ["core/plotDialogueValidation.ts", "作者の答えはもう確かめ直しました", "AIへの指示文・AIへ渡す材料"],
  ["core/procedures.ts", "確かめるとき", "AIへの指示文・AIへ渡す材料（手順を選ぶときにも使う）"],
  ["core/proofreadingSuite.ts", "始める前の確かめで AI が使えない", "ログにしか出ない"],
  ["core/proofreadValidation.ts", "2通りに読めます", "「そう受け取れる」の意味"],
  ["core/proofreadValidation.ts", "途中で視点が移って読めます", "「そう受け取れる」の意味"],
  ["core/readerAdvice.ts", "基準の話が決まらない）ので、", "AIへの指示文・AIへ渡す材料"],
  ["core/readerAdvice.ts", "話ごとの更新日が記録に無いので、", "AIへの指示文・AIへ渡す材料"],
  ["core/readerAdviceValidation.ts", "確かめどころ", "AIの答えを見分ける言葉"],
  ["core/readerTarget.ts", "感情の置き場がきちんと", "感情の描き方の話。保存先ではない"],
  ["core/readWriteGuard.ts", "」に控えました。", "よくある質問が同じ言い方を引いている。替えるときは一緒に"],
  ["core/runLog.ts", "残りは走らせません", "ログにしか出ない"],
  ["core/scanner.ts", "読めなかった", "すぐ内側で受ける例外。画面には出ない"],
  ["core/scriptLines.ts", "役名のうしろ（「の位置）へ揃える", "スタイルの中のコメント"],
  ["core/settingsExportDiff.ts", "今回の資料に載らなくなったもので、", "作品の中や書き出し先のファイルに書く文"],
  ["core/settingsExportProfiles.ts", "いつの話の関係か確かめられないもの", "作品の中や書き出し先のファイルに書く文"],
  ["core/setupRequest.ts", "拡張機能が確かめる", "外部AI（MCP）へ返す文"],
  ["core/startupProfiler.ts", "採取を始めない", "ログにしか出ない"],
  ["core/stateFromEvent.ts", "が無くなった", "本文の言い回しを見分ける言葉"],
  ["core/syncedWorkList.ts", "）を読めません", "ログにしか出ない"],
  ["core/targetSheetAdvice.ts", "控えめに", "AIの答えを見分ける言葉"],
  ["core/targetSheetCircles.ts", "この幅は問いの読み方でも動くので、", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "実態がまだ測れていないので、", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "投稿の記録を読めませんでした", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "」で控えると、サイトごとの最新", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "控えはまだありません", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "一致度が控えとして残り", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "（控えは", "作品の中や書き出し先のファイルに書く文"],
  ["core/targetSheetDoc.ts", "## 読めなかったもの", "作品の中や書き出し先のファイルに書く文"],
  ["core/voiceGroups.ts", "機械音声", "声の種類を見分ける言葉"],
  ["core/voiceLicense.ts", "確かめてください", "書き出す音声に添えるファイルの文"],
  ["core/workGoalsStore.ts", "」に控えました。", "よくある質問が同じ言い方を引いている。替えるときは一緒に"],
];

describe("core の残りの文に、くだけた言い方が無い", () => {
  const check = (scope: RegExp) => checkCasual({ scope, skipped: SKIPPED, names: NAMES, allowed: ALLOWED });

  test("前の2つの見張りの範囲を読み取れている", () => {
    // 同期が1つ、投稿・書き出し・取り込み・AI・相談が5つ。読み違えると、見る範囲が黙って変わる
    expect(ELSEWHERE).toHaveLength(6);
    expect(coreFiles().test("core/gitSync.ts"), "同期の見張りの分").toBe(false);
    expect(coreFiles().test("core/chatNote.ts"), "相談の見張りの分").toBe(false);
    expect(coreFiles().test("core/data/helpFaq.ts"), "生成した写し").toBe(false);
    expect(coreFiles().test("core/newlyAdded.ts"), "新しく足すファイル").toBe(true);
  });

  test.each([...GROUPS, ["そのほか", REST, 350] as const])("%s", (_what, names, atLeast) => {
    const checked = check(coreFiles(names));
    expect(checked.files).toBeGreaterThanOrEqual(atLeast);
    expect(checked.left).toEqual([]);
  });

  test("もう無い名前や文を、許したままにしない", () => {
    expect(check(coreFiles()).unused).toEqual([]);
  });
});

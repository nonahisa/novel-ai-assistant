import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";
import { checkCasual } from "../support/casualWording";
import { srcSources } from "../support/srcSources";
import { POSTING_AI_SCOPES, SYNC_SCOPE } from "../support/wordingScopes";

/**
 * 原稿の画面・校正と検知・設定資料・読み上げなど、画面の側（`views/`・`features/`・`extension.ts`）の
 * 残り全部に、くだけた言い方を戻さない（作者の決定 D0334・D0336・D0340・D0342。直しの3回目）。
 *
 * 1回目の同期は `syncWording.test.ts`、2回目の投稿・AI は `postingAiWording.test.ts` が見る。
 * ここは**その2つを除いた全部**を見るので、新しく足したファイルは何もしなくても入る。
 * ボタンと一覧の項目の名前は、ここでも直していない（作者が別の表で見てから替える）。
 */

/** 前の2回が見ている範囲。どれも `^` から `$` までの形なので、つないで先読みに使える */
const DONE = [SYNC_SCOPE, ...POSTING_AI_SCOPES.map(([, files]) => files)].map((files) => files.source).join("|");
const REST = `(?!${DONE})`;

/** まとまり。分けるのは、落ちたときにどの画面かを読めるようにするため */
const GROUPS: ReadonlyArray<readonly [what: string, files: string, atLeast: number]> = [
  [
    "原稿の画面",
    "(?:features|views)\\/(?:manuscript|note(?!Backup)|script|ruby|parenRuby|presave|shiftJis|outsideChange|editorLock|editorColumn|eolUnify|markdownConvert|convertToUtf8|dictation|frontManuscript|termHighlight)\\w*\\.ts",
    20,
  ],
  [
    "校正と検知",
    "(?:features|views)\\/(?:check|proofread|proposal|review(?!er)|finding|foreshadow|typo|nameCheck|notation|recheck|prune|prime|sceneMemo|similarScenes|restoreDismissed|handProposal)\\w*\\.ts",
    25,
  ],
  [
    "設定資料",
    "(?:features|views)\\/(?:settings|character|fillCharacter|world|groupWorld|location|relation|chronicle|plot|episodePlot|generate|extract|manage|series|duplicateId|applyPending|applySettings|nameRename|ledger|summarize|offerSe)\\w*\\.ts",
    25,
  ],
  ["読み上げ", "(?:features|views)\\/(?:voice|reading|readAloud|speaker)\\w*\\.ts", 6],
];

const groupScope = (files: string): RegExp => new RegExp(`^${REST}(?:${files})$`);
const OTHERS = new RegExp(`^${REST}(?!(?:${GROUPS.map(([, files]) => files).join("|")})$)(?:(?:features|views)\\/|extension\\.ts$)`);
const EVERYTHING = new RegExp(`^${REST}(?:(?:features|views)\\/|extension\\.ts$)`);

const SCOPES: ReadonlyArray<readonly [what: string, files: RegExp, atLeast: number]> = [
  ...GROUPS.map(([what, files, atLeast]) => [what, groupScope(files), atLeast] as const),
  ["そのほか（拡張機能の入口・作品一覧・統計・スケジュールなど）", OTHERS, 100],
];

const RUN_REQUEST = "外部AI（run.request）へ返す文。画面には出ない";

/** まるごと見ないファイルと、その理由 */
const SKIPPED: ReadonlyArray<readonly [file: string, reason: string]> = [
  ["features/runRequestRunners.ts", RUN_REQUEST],
  ["features/runRequestSettings.ts", RUN_REQUEST],
];

/** 残してあるボタンと項目の名前（作者が名前の表で見ている途中） */
const NAMES: ReadonlyArray<readonly [file: string, name: string]> = [
  ["features/checkNotation.ts", "$(check-all) 多いほうへまとめて揃える"],
  ["features/checkNotation.ts", "」に揃える"],
  ["features/checkNotation.ts", "$(arrow-right) 全角に揃える（１２３…）"],
  ["features/checkNotation.ts", "$(arrow-left) 半角に揃える（123…）"],
  ["features/connectClaudeCode.ts", "値を写す"],
  ["features/eolUnify.ts", " に揃える"],
  ["features/episodePlotFiles.ts", "開いて確かめる"],
  ["features/episodeTimeline.ts", "控えを開く"],
  ["features/manuscriptEditor.ts", "コピーしたので、閉じて開き直す"],
  ["features/manuscriptEditor.ts", "作品ごと揃える"],
  ["features/outsideChangeKeeper.ts", "控えを開く"],
  ["features/readingDictionary.ts", "読みの確かめ"],
  ["features/shiftJisSave.ts", "控えを開く"],
  ["features/typoLearning.ts", "$(folder-opened) 置き場を開く"],
  ["views/workTree.ts", "ほかの機械の作品"],
];

const QUOTES_NAME = "ボタンか機能の名前を引いている。名前を替えるときに一緒に替える";
const BUTTON = "ボタンの名前（1行の HTML の中）";
const WITH_BUTTON = "同じ窓のボタン［控えを開く］と言葉をそろえてある。ボタンを替えるときに一緒に替える";
const LOG = "ログにしか出ない";
const HELP = "よくある質問が同じ字を引いている。替えるときは一緒に";
const OUTSIDE = "公開の説明と同じ「控え」の言葉にそろえてある（2027-01-02）";

/** 名前ではないが残す文と、その理由 */
const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["extension.ts", "調整の台帳", LOG],
  ["extension.ts", "作品一覧の控え描画", LOG],
  ["extension.ts", "控え ", LOG],
  ["extension.ts", "読みの確かめは、作品に登録した原稿で", QUOTES_NAME],
  ["extension.ts", "作品一覧の「ほかの機械の作品」の行を", QUOTES_NAME],
  ["features/connectClaudeCode.ts", "「値を写す」を押すと", QUOTES_NAME],
  ["features/contestImport.ts", "応募要項で確かめてください", "作者の依頼の文言のまま"],
  ["features/editorColumn.ts", "タブを読めない環境", LOG],
  ["features/editorColumn.ts", "ほかに列が無いので", LOG],
  ["features/editorProposalList.ts", "「3. 機械による検出」", QUOTES_NAME],
  ["features/eolUnify.ts", "改行コードを揃えた", "編集履歴のファイルに書く操作の名前。前の記録と同じ字にしておく"],
  ["features/episodeLedgers.ts", "EPUBエディターの控えの追従", LOG],
  ["features/findingRecorder.ts", "書き換えた行の控えに失敗", LOG],
  ["features/imeCommitLink.ts", "Rittoku IME の確定の知らせ：", LOG],
  ["features/imeLearningSync.ts", "--file のあるエンジンが要ります", LOG],
  ["features/imeReadings.ts", "読みの提案を控えへ足せませんでした", LOG],
  ["features/manuscriptEditor.ts", "［コピーしたので、閉じて開き直す］が選べます", QUOTES_NAME],
  ["features/manuscriptEditor.ts", "［読みを確かめる］で作り直せます", QUOTES_NAME],
  ["features/outsideChangeKeeper.ts", "外で書き換えられた中身を読めませんでした", LOG],
  ["features/outsideChangeKeeper.ts", "外で書き換えられた中身を控えられませんでした", LOG],
  ["features/outsideChangeKeeper.ts", "控えに残せませんでした", OUTSIDE],
  ["features/outsideChangeKeeper.ts", "控えに残しました", OUTSIDE],
  ["features/readingDictionary.ts", "読みの確かめを中止しました", QUOTES_NAME],
  ["features/readingDictionary.ts", "読みの確かめで", QUOTES_NAME],
  ["features/readingDictionary.ts", "［読みを確かめる（AI）］で作れます", QUOTES_NAME],
  ["features/shiftJisSave.ts", "元の字を含む本文は控えに残しました", WITH_BUTTON],
  ["features/shiftJisSave.ts", "元の字を含む本文の控えを残せませんでした", WITH_BUTTON],
  ["views/manuscriptEditorHtml.ts", "読みを確かめる（AI）</button>", BUTTON],
  ["views/proposalPanelHtml.ts", "外部AIの提案をまとめて確かめる</button>", BUTTON],
  ["views/settingsPanelHtml.ts", "確かめて反映</button>", BUTTON],
  ["views/workTree.ts", "同期を確かめています…", HELP],
  ["views/workTree.ts", "確かめています…", HELP],
  // 原稿の画面の台本は、ログ（type: "log"）の文も同じ文字列の中にある
  ["views/manuscriptEditorHtml.ts", "原稿エディタ：送った控えの", LOG],
  ["views/manuscriptEditorHtml.ts", "件目に当たったので、それより古い", LOG],
  ["views/manuscriptEditorHtml.ts", "件を捨てます（控えは", LOG],
  ["views/manuscriptEditorHtml.ts", "／送った控え=", LOG],
  ["views/manuscriptEditorHtml.ts", "変換中の印を下ろして送ります", LOG],
  ["views/manuscriptEditorHtml.ts", "原稿が読み取り専用だと返ってきたので", LOG],
  ["views/manuscriptEditorHtml.ts", "秒たっても原稿に入らないので、", LOG],
  ["views/manuscriptEditorHtml.ts", "打った字が原稿に入ったので、知らせを下ろしました", LOG],
  ["views/manuscriptEditorHtml.ts", "押した直後に焦点が外れたので", LOG],
  ["views/manuscriptEditorHtml.ts", "画面の字も一緒に写しました", LOG],
  ["views/manuscriptEditorHtml.ts", "前回原稿に入らなかった字の控えが見つかりました", LOG],
  ["views/manuscriptEditorHtml.ts", "最初の控えの本文", LOG],
  ["views/manuscriptEditorHtml.ts", "が原稿に入らなかったので控えました。", LOG],
  ["views/manuscriptEditorHtml.ts", "控えの帯が出ているので", LOG],
  ["views/manuscriptEditorHtml.ts", "まだ届いていない変更と重なって原稿に入らなかったので", LOG],
  ["views/manuscriptEditorHtml.ts", "控えて帯を出しました", LOG],
  ["views/manuscriptEditorHtml.ts", "重なって控えた字（", LOG],
  ["views/manuscriptEditorHtml.ts", "待っていた控えの帯を出しました", LOG],
  ["views/manuscriptEditorHtml.ts", "控えから戻しました（", LOG],
  ["views/manuscriptEditorHtml.ts", "控えたあとで原稿が変わっていたのを確かめたうえで", LOG],
  ["views/manuscriptEditorHtml.ts", "原稿に入らなかった字の控え（", LOG],
  ["views/manuscriptEditorHtml.ts", "描き直しに使いませんでした", LOG],
  ["views/manuscriptEditorHtml.ts", "焦点は画面の外へ移っていたので", LOG],
  ["views/manuscriptEditorHtml.ts", "ルビ・傍点の中に字が入っていたので", LOG],
  ["views/manuscriptEditorHtml.ts", "では画面の字も一緒に写します", LOG],
  ["views/manuscriptEditorHtml.ts", "カーソルが押した所に来なかったので", LOG],
  ["views/noteSurfaceScript.ts", "原稿（note）：行の入れ物と本文の行が", LOG],
  ["views/noteSurfaceScript.ts", "原稿（note）：見たままの行を", LOG],
];

describe("原稿・校正・設定資料・読み上げなど、残りの画面の文に、くだけた言い方が無い", () => {
  test.each(SCOPES)("%s", (_what, scope, atLeast) => {
    const checked = checkCasual({ scope, skipped: SKIPPED, names: NAMES, allowed: ALLOWED });
    expect(checked.files).toBeGreaterThanOrEqual(atLeast);
    expect(checked.left).toEqual([]);
  });

  test("もう無い名前や文を、許したままにしない", () => {
    expect(checkCasual({ scope: EVERYTHING, skipped: SKIPPED, names: NAMES, allowed: ALLOWED }).unused).toEqual([]);
  });

  test("画面の側のファイルは、3つの見張りのどれかが必ず1回だけ見る", () => {
    const scopes = [SYNC_SCOPE, ...POSTING_AI_SCOPES.map(([, files]) => files), ...SCOPES.map(([, files]) => files)];
    const files = srcSources()
      .map(({ file }) => file)
      .filter((file) => /^(?:views\/|features\/|extension\.ts$)/.test(file));
    expect(files.length).toBeGreaterThan(400);
    // 前の2回どうしの重なりは、どちらかが見ていればよいので数えない
    expect(files.filter((file) => !scopes.some((scope) => scope.test(file)))).toEqual([]);
    const mine = SCOPES.map(([, files]) => files);
    expect(files.filter((file) => mine.filter((scope) => scope.test(file)).length > 1)).toEqual([]);
    expect(mine.some((scope) => scope.test("features/まだ無いファイル.ts"))).toBe(true);
  });
});

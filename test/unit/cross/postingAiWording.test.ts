import { describe, expect, test } from "vitest";
import "../support/sweepTimeout";
import { checkCasual, findCasual } from "../support/casualWording";

/**
 * 投稿・書き出し・取り込み・AI の接続と実行・「AIに相談」の文に、くだけた言い方を戻さない
 * （作者の決定 D0334・D0336・D0340・D0342、2027-01-01。直しの2回目）。
 *
 * 言葉の表は `support/casualWording.ts`。同期と受け渡しは `syncWording.test.ts` が見る。
 * **ボタンと一覧の項目の名前は、ここでも直していない**（作者が別の表で見てから替える）。
 */

/** 見るファイル（`src/` からの道）。まとまりごとに分けて持つ */
const SCOPES: ReadonlyArray<readonly [what: string, files: RegExp, atLeast: number]> = [
  [
    "投稿・出し直し・新話投稿・投稿の記録",
    /^(core\/(posting(?!LedgerMerge)\w*|posted\w*|episodeCopy|narou(Api|ApiGate|Ruby)|announce\w*|snsShare|newWorkEnvelope|finishNewWork|finishReportDoc|ownWorks\w*|ownWorkPendingStats|unregistered\w*|worksInfo\w*|workInfo\w*|publicUrl|chapterEnvelope|outbox\w*)|features\/(posting(?!Place)\w*|posted\w*|episodeCopy|narou\w*|generateAnnouncement|copyNewWorkForHelper|finishNewWork|openForHelper|openSiteLink|worksInfoPanel|collectUnregisteredWorks|unregisteredOwnWorks|ownWork\w*|importOutboxInbox|publicFetch)|models\/posting\w*|views\/(narouNotesPanelHtml|worksInfoPanelHtml))\.ts$/,
    60,
  ],
  [
    "書き出し（PDF・EPUB・note・ZIP）",
    /^(core\/(epub\w*|print\w*|pdfExportConfig|noteExport|noteEnvelope|noteMarkdown|noteLinkGaps|notePreview|workZip|coverBake\w*|docx\w*|bookStore|neopage\w*|wordManuscript)|features\/(export(Epub|Pdf|NeopageImport)|epubEditorPanel|importWorkFromZip|noteEnvelopeParts)|models\/book|views\/epubEditorPanelHtml)\.ts$/,
    25,
  ],
  [
    "取り込み（なろう・カクヨム・note・写真・合本）",
    /^(core\/(backup\w*|collected\w*|photo\w*|noteBackup\w*|noteHtmlToMarkdown|noteArticleMatch|noteLibrary\w*|episodeImport|episodeBackupImport|importRecordMarkdown|alphapolisBackup|narouBackup|splitCollected|imageInput|workCollection|pngDecode)|features\/(import(ChaptersFromBackup|NoteBackup|NoteExport|Posted)|manuscriptImport|manuscriptBackupImport|backup\w*|docxImport|photoTranscribe|addCollection|addEpisodeFiles|splitCollectedFile|pickCollectedEpisode|wordDrop|dropTargetPick|noteBackupImages|noteWork)|views\/photoTranscribePanelHtml)\.ts$/,
    40,
  ],
  [
    "AI の接続・実行・失敗・中止・順番待ち",
    /^(ai\/\w+|core\/(ai(Activity|Reachability|Sequence)|localAi\w*|localModelUnload|lmstudioChat|ollama\w*|strata\w*|model(Experts|MemoryFit|Tuning\w*)|contextProbe\w*|paidUsageNotice|largerModelAdvice|failureNextStep|chunk\w*|parallelChunks|remoteLocalAi|endpointNotice|exclusiveCommands|featureAssignment|output(Ceiling|Probe)|sendVolume|tuning\w*|bundled\w*|truncatedResponse|usageLog|wholeReadConsent|etaEstimate|processAvailability|runRequest)|features\/(ai\w+|localAi\w*|assignFeatureAI|chunk\w*|measureContext|rateLimitRetry|reportAIError|setup(LmStudio|Ollama|VectorSearch|Wizard)|unloadLocalModels|largerModelOffer|forgetTuning|showTuningStats|tuning\w*|remoteLocalAi|selectOllamaExecutable|suiteAi\w*|runRequestHandler|vectorSearch|diagnoseWeb)|views\/progress)\.ts$/,
    100,
  ],
  [
    "AIに相談",
    /^(core\/(chat(?!ter|ModelNotes)\w*|productQuestion|workChatMaterials|readerAdviceChat)|features\/(workChatPanel|applyChatEdit|chatSettingsSync|findingConsult)|views\/workChatPanelHtml)\.ts$/,
    15,
  ],
];

/** 残してあるボタンと項目の名前（作者が名前の表で見ている途中） */
const NAMES: ReadonlyArray<readonly [file: string, name: string]> = [
  ["ai/registry.ts", "$(circle-slash) 写真を送れません："],
  ["core/featureAssignment.ts", "読み上げの読みの確かめ"],
  ["core/runRequest.ts", "表紙を焼く（題名の字の向きの確かめ）"],
  ["features/setupLmStudio.ts", "もう一度確かめる"],
  ["features/setupVectorSearch.ts", "」を取り寄せる"],
  ["features/setupWizard.ts", "入れ終えたので確かめる"],
  ["features/setupWizard.ts", "ログインできたので確かめる"],
];

/** 名前ではないが残す文と、その理由 */
const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["features/epubEditorPanel.ts", "合成の面（canvas）が出ていなかった", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/epubEditorPanel.ts", "縦書きの本の書字方向を受け継がず", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/epubEditorPanel.ts", "元イラストが読めない・canvas が汚れた", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/epubEditorPanel.ts", "焼くのは元イラストに題名を重ねた画像です", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/epubEditorPanel.ts", "作者の画面の知らせを確かめてもらって", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/manuscriptImport.ts", "「書き換える前の控え」から戻せます", "VS Code のタイムラインに出る項目の名前を引いている"],
  ["ai/strataLogReader.ts", "読めない", "失敗の番号が無いときの印。ログにしか出ない"],
  ["core/contextProbe.ts", "どこまで届いているかを確かめる検査", "AIへの指示文"],
  ["core/contextProbe.ts", "合言葉をそのまま書き写して", "AIへの指示文"],
  ["core/contextProbe.ts", "伸びの起点にします", "測定の途中の記録。ログにしか出ない"],
  ["core/contextProbe.ts", "合言葉を書き写せませんでした", "書き写しの検査の話で、コピーではない"],
  ["core/localAiPeerLoad.ts", "が動いていないので、", "ログにしか出ない"],
  ["core/localAiPeerLoad.ts", "は読めませんでした（", "ログにしか出ない"],
  ["core/runRequest.ts", "開発の試験が取り寄せた", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["core/runRequest.ts", "作者がふだん使う VS Code ではない", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["core/runRequest.ts", "もう一度 run.result で確かめて", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["core/runRequest.ts", "間を置いて確かめてください", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["core/runRequest.ts", "断るもの）を確かめてから呼んで", "外部AI（run.request・cover.ink）へ返す文。画面には出ない"],
  ["features/setupLmStudio.ts", "できたら「もう一度確かめる」を押して", "ボタンの名前を引いている。名前を替えるときに一緒に替える"],
  ["features/setupWizard.ts", "のアカウントでつないでいるので、", "よくある質問が同じ字を引いている。替えるときは一緒に"],
  ["features/workChatPanel.ts", "設定資料とあらすじは本文からAIが作ったもの", "AIへ渡す資料の前書き"],
];

describe("投稿・書き出し・取り込み・AI の文に、くだけた言い方が無い", () => {
  test.each(SCOPES)("%s", (_what, scope, atLeast) => {
    const checked = checkCasual({ scope, skipped: [], names: NAMES, allowed: ALLOWED });
    expect(checked.files).toBeGreaterThanOrEqual(atLeast);
    expect(checked.left).toEqual([]);
  });

  test("もう無い名前や文を、許したままにしない", () => {
    const scope = new RegExp(SCOPES.map(([, files]) => files.source).join("|"));
    expect(checkCasual({ scope, skipped: [], names: NAMES, allowed: ALLOWED }).unused).toEqual([]);
  });

  test("「見送る」は拾わず、HTML の台本のコメントも拾わない", () => {
    const sample = [
      'show("相談からの反映を見送りました。");',
      'show("本文を送りました。");',
      'show("資料と照らせませんでした。");',
    ].join("\n");
    expect(findCasual("見本.ts", "見本.ts", sample).map((one) => one.line)).toEqual([2, 3]);

    const html = ["`<p>確認しています</p>", "  // ここは確かめるだけ", "  /* 機械の", "  つごう */", "<p>確かめています</p>`;"];
    expect(findCasual("views/見本.ts", "見本.ts", html.join("\n")).map((one) => one.text)).toEqual(["<p>確かめています</p>"]);
  });
});

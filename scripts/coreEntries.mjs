// 外から呼ぶ束（MCP サーバー）の起点。**ここが唯一の定義**（設計書6.87.3）。
//
// `scripts/bundleCore.mjs`（束ねられるかを機械で確かめる）と
// `test/unit/cross/mcpReach.test.ts`（`vscode` へ届かないかを見る）の両方が
// ここを読む。**写すと、片方だけ増えて検査が素通りする。**
import fs from "node:fs";
import path from "node:path";

/**
 * `core` 側の起点——**検算と、材料の組み立て**。
 *
 * ここに挙げたものが、外から呼びたい「判断」の入口である。
 * 増やすときは、`vscode` を持ち込まない形で書けるものだけにする。
 */
export const CORE_ENTRY_NAMES = [
  "proofreadValidation",
  // 誤字脱字の検算（0.64.1）。**外から測り直したい筆頭**——実データでの
  // 測定は「64件中62件が素通り」から始まり、何度も直してきた
  "typoCheckValidation",
  "contradictionValidation",
  "contradictionMaterial",
  "foreshadowValidation",
  "deviationValidation",
  "characterExtractionValidation",
  "settingsExtractionValidation",
  "storyFactValidation",
  "chunker",
  "episodeChunks",
  "guideSelect",
  // 使い方の答えの材料を Discord のボットへ渡す口（2026-11-06）。名前と形は guideExport.test.ts が見張る
  "guideExport",
  "settingsSummary",
  "collectedFile",
  "episodeLabel",
  // バイト列の読み方（`textFile.ts` の `vscode` が要らない部分）。
  // MCP は Node の `fs` でバイト列を取り、解釈はこれに任せる（6.87.8 の7）
  "textDecode",
  // 作品の書き方（文体メモ）。**渡さないと文語体で指摘が乱発する**（F-21）
  "workStyleFacts",
  /*
    相談（0.64.2）。**3つの診断のうち、読めるのは読者診断だけ**——
    作品の `設定/読者像.json` に在るからである。助言方針と執筆スタイルは
    `globalState`（VS Code の持ち物）に在るので、答えを渡してもらって
    製品の関数（`scoreAnswers`・`buildWriterStyle`）で組み立てる。
  */
  "advicePolicy",
  "writerStyle",
  "readerProfileParse",
  /*
    残りの機能（0.64.3で一気に足した）。設定資料の抽出・各話あらすじ・
    プロット逸脱・単話プロットの緩み・表記ゆれ。**どれも検算は core に在り、
    vscode に依存していない**ことを mcpReach.test.ts が見張る。
  */
  "synopsisValidation",
  "episodePlotValidation",
  "episodePlotDoc",
  "notationAdviceValidation",
  "notationVariants",
  "knownCharacterNames",
  /*
    外から呼びたい「判断」を足した（0.66.0。作者の指示「ありそう部分を
    実装してください」）。冒頭診断・名前の候補・プロット逆算・章立て・
    紹介文——**どれも判断がAIの外に在る**（字数・衝突・実在する話数）。
  */
  "plotDoc",
  "plotReverseValidation",
  "chapterProposalValidation",
  "blurbValidation",
  "nameCollision",
  /*
    承認待ちの形（0.66.3。設計書6.87.16）。`settings.propose` が同じ形の
    ファイルを置くので、**`pendingUpdates.ts`（`vscode` を import している）
    とは別に、純粋な部分だけ**をここから起点にする。
  */
  "pendingUpdateFormat",
  /*
    逸脱へ渡すプロットの切り詰め（0.66.4）。**製品（`checkDeviations.ts`）と
    MCP の道具が同じものを通るように core へ寄せた**——MCP 側はプロットの
    全文を送っており、切ったことも知らせていなかった（MCP で測って分かった）。
  */
  "plotForDeviation",
  /*
    本文の場所の決め方（0.94.1 で1か所へ寄せた。設計書5.1 の末尾）。
    **測定台（`scripts/measure.mjs`）がここから借りる**——台本の中に
    古い判定の写しが残り、空の `本文/` と直下の原稿の作品で0件を返していた。
  */
  "manuscriptFolderRule",
  /*
    AIで再読込の材料と検算（2026-10-01、作者の裁定で MCP の feature
    `settingsEnrich` を足すときに画面から切り出した）。製品と MCP が同じものを通る
  */
  "settingsEnrichCheck",
  /*
    設定資料の抽出の「取り出したあと」（2026-10-02、作者の裁定で MCP から
    抽出を資料へ保存する道 `novel.extract.commit` を足すときに切り出した）。
    検算 → 集める → マージの順を、製品と MCP が同じものを通る
  */
  "externalExtractMerge",
  /*
    各話あらすじの「話ごとの本文」（2026-10-02、外部AIのあらすじを資料へ
    保存する道 `novel.synopsis.commit` を足すときに `episodeBodies.ts` から
    切り出した）。製品と MCP が同じ本文・同じハッシュを持つ
  */
  "episodeBodyParts",
  /*
    出先の原稿箱の取り込み（2026-10-03、設計書6.115 の `outbox.import`）。
    本文の書き戻しのバイト列の作り方（`textFile.ts` から）と、指摘1件を本文へ
    当てる計算（提案パネルの［適用］から）を切り出した。製品と MCP が同じものを通る
  */
  "textEncodePreserving",
  "findingApply",
  /*
    原稿箱の取り込みの判断・受け取り箱の形・前後の文の組み方（2026-10-04、設計書6.115
    「GitHub 経由」）。MCP の `outbox.import` と拡張機能の［原稿箱取込］が同じものを通る
  */
  "outboxImport",
  "outboxInbox",
  "outboxContext",
  /*
    モバイル版がソースを直に借りる関数の置き場（1.19.2。原稿の行からの単話プロットの
    話数・表記ゆれの「AIに訊く」の材料）。モバイル版は束ではなくソースを読むが、
    起点に入れておくと `vscode` や作品の台帳へ届かないことを mcpReach.test.ts が見張る
  */
  "episodePlotOrder",
  "notationAdviceMaterial",
];

/**
 * `ai` 側の起点——**モデルの地力で機能の重さを決める判断**だけ。
 *
 * 測定台（`scripts/measureModelSize.mjs`）がここから借りる（2026-10-10）。
 * 台本が大きさを渡していなかったため、`gemma4:e4b` の誤字脱字を製品と違う
 * 頼み方（大きいモデル向けの 1.2）で測っていた。**台本の中に「20B 未満は
 * small」の写しを置かず、製品の関数（`useSmallModelTypoPrompt`・
 * `capabilityProfile`・`inferTier`）をそのまま呼ぶ**ために束へ入れる。
 *
 * `ai/` のほかのファイル（プロバイダ）は `vscode` を引くので足さない。
 * この2つが `vscode` へ届かないことは `mcpReach.test.ts` が同じ起点で歩いて見る。
 */
export const AI_ENTRY_NAMES = ["capability", "types"];

/**
 * MCP サーバーの入口（設計書6.87.8 の1）。
 *
 * **束ねる側（`bundleCore.mjs`）はここを見ない。** あちらは入口を
 * 名前空間として `import` して「生えているか」まで確かめるが、
 * `server.ts` は読み込むと stdio を掴んで待ち始めるので、
 * 読み込ませるわけにいかない。`server.ts` が本当に束ねられるかは
 * `npm run build`（3つ目の束）と `scripts/smokeMcp.mjs` が見る。
 *
 * たどる側（`test/unit/cross/mcpReach.test.ts`）だけがここを足して歩く。
 */
export const MCP_ENTRY_NAMES = ["server"];

/** `src/prompts/*.ts` は全部。プロンプトの組み立ては丸ごと外へ出す */
export function promptEntryFiles(src) {
  const dir = path.join(src, "prompts");
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => path.join(dir, name));
}

export function coreEntryFiles(src) {
  return CORE_ENTRY_NAMES.map((name) => path.join(src, "core", `${name}.ts`));
}

export function aiEntryFiles(src) {
  return AI_ENTRY_NAMES.map((name) => path.join(src, "ai", `${name}.ts`));
}

export function mcpEntryFiles(src) {
  return MCP_ENTRY_NAMES.map((name) => path.join(src, "mcp", `${name}.ts`));
}

/** 束ねる起点の全部（プロンプト＋検算・材料＋モデルの地力の判断） */
export function allEntryFiles(src) {
  return [
    ...promptEntryFiles(src),
    ...coreEntryFiles(src),
    ...aiEntryFiles(src),
  ];
}

/** たどる起点の全部。**MCP サーバーの入口も含める**（6.87.8 の1） */
export function reachEntryFiles(src) {
  return [...allEntryFiles(src), ...mcpEntryFiles(src)];
}

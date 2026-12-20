import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { diffLinesForPanel } from "../../../src/core/characterDiff";
import type { CharacterDiff } from "../../../src/core/characterDiff";

/**
 * 画面に出す文字列へ、Markdownの記号を混ぜていないか見張る。
 *
 * VS Code のダイアログ（`showWarningMessage` の `detail`）と選択肢の説明
 * （`QuickPickItem.detail`）は**プレーンテキスト**である。`**強調**` と書くと
 * 記号がそのまま画面に出る。WebViewも同じで、こちらはHTMLを自分で組み立てるため
 * Markdownは解釈されない。
 *
 * 実際に起きた（2026-08-20、作者が実機で発見）。設定資料の更新の差分を
 * `formatDiff`（文書に貼る形）のままパネルへ流しており、`###` が画面に出ていた。
 * 同時に、ダイアログの文言36か所に `**` が混ざっていた。
 *
 * **記号を使ってよいのは、Markdownとして読まれる先だけである。**
 * 下の一覧がその例外で、それ以外のファイルでは記号を禁じる。
 * 新しくMarkdownを書き出すファイルを足したときは、ここへ足すこと
 * （黙って通さないための一覧である）。
 */
const MARKDOWN_ALLOWED = new Set([
  // .md を書き出す
  "src/core/settingsMarkdown.ts",
  // 提供先別の設定資料を .md として組む（設計書6.75）
  "src/core/settingsExportProfiles.ts",
  // 前回との差分を .md として組む（設計書6.75.1、F6）
  "src/core/settingsExportDiff.ts",
  "src/core/chatLog.ts",
  "src/core/usageLog.ts",
  "src/core/plotTemplate.ts",
  "src/core/emotionCurve.ts",
  "src/core/characterDiff.ts",
  "src/features/exportImeDictionary.ts",
  "src/features/setupWizard.ts",
  "src/core/synopsisMarkdown.ts",
  "src/core/plotReverseValidation.ts",
  "src/core/synopsisDoc.ts",
  "src/features/applyPendingUpdates.ts",
  // 伏線の一覧をMarkdownの文書として開く（設計書6.35.5）
  "src/core/foreshadowMarkdown.ts",
  // 年表をMarkdownの文書として書き出す（設計書6.39.4）
  "src/core/chronicleMarkdown.ts",
  // シーンメモをMarkdownの文書として書き出す（設計書6.40.4）
  "src/core/sceneMemoMarkdown.ts",
  // 再開の1枚と単話プロットの雛形（設計書6.36）
  "src/core/resumeSheet.ts",
  // 更新告知文をMarkdownの文書として開く（P-30）
  "src/core/announcement.ts",
  // 取り込みの記録をMarkdownの文書として書き出す（設計書6.99）。
  // **通知に入りきらない話を回す先**なので、見出しと箇条書きで組む
  "src/core/importRecordMarkdown.ts",
  // 障害報告用の記録をMarkdownの文書として書き出す（設計書8.5）。
  // 見出しは Discord の入力窓の欄と同じ文字列で、伏せ字の `***` も含む
  "src/core/issueReport.ts",
  // .gitignore に書き込む注釈。Markdownではないが「#」で始まる
  "src/core/workRegistry.ts",
  // MarkdownString（ツールチップ）として渡す
  "src/features/gitSync.ts",
  "src/core/gitSyncStatusText.ts",
  "src/views/actionList.ts",
  // AIへ渡すプロンプト本文
  "src/core/settingsSchema.ts",
  "src/prompts/characterExtract.ts",
  "src/prompts/proofread.ts",
  "src/prompts/workChat.ts",
  "src/prompts/settingsEnrich.ts",
  "src/prompts/chapterPropose.ts",
  /*
    矛盾検知のプロンプト（P-12）。**画面に出す文言は1つも持たない。**

    原則1だけを1行の定数に切り出してあるため（抑制のあるなしで差し替える。
    設計書6.10.8）、ほかのプロンプトのように「複数行の文字列」として
    この網をすり抜けられない。**中身はAIへ渡すプロンプト本文**なので、
    強調はそのまま「ここは外せない」という指示として効く。
  */
  "src/prompts/contradictionCheck.ts",
  /*
    矛盾の検証のプロンプト（P-12b）。**画面に出す文言は1つも持たない。**
    裁定⑧で、小さいモデルへ却下の理由を選んで並べるため、理由ごとの説明を
    1行の文字列に切り出した（`REJECT_REASON_TEXTS`）。強調はAIへの指示として効く
  */
  "src/prompts/contradictionVerify.ts",
  /*
    対話式プロット作成の依頼文（P-43）。**画面に出す文言は1つも持たない。**
    型によって差し込む段（枠の並び・次に埋める枠）が変わるので、依頼文を
    1つの複数行の文字列ではなく行の並びで組んでおり、「# 作品」のような
    見出しが1行の文字列として見える。中身はAIへ渡す材料の区切り
  */
  "src/prompts/plotDialogue.ts",
  // 記録ファイル（人が読む前提のログ）
  "src/core/logger.ts",
  // 診断の結果をMarkdownの文書として開く（作者がそのまま貼れるように）
  "src/features/diagnoseWeb.ts",
  // 冒頭診断のレポートをMarkdownの文書として開く（P-24）
  "src/features/checkOpening.ts",
  // 単話プロットの検査（P-27）の講評をMarkdownの文書として開く（プロンプト設計書1.9）。
  // **完了の知らせの一言は `src/core/episodePlotDoc.ts` に分けてある**ので、
  // そちらはこの検査の網に掛かったままである
  "src/core/episodePlotReview.ts",
  /*
    「ひと通り仕上げる」の結果の1枚をMarkdownの文書として開く。

    **確認のダイアログは `src/core/finishNewWork.ts` に分けてある**ので、
    そちらはこの検査の網に掛かったままである（同じファイルに置くと、
    ファイルごと外れて、確認の文言に記号が混ざっても気づけない）。
  */
  "src/core/finishReportDoc.ts",
  // 相談の会話を、読み返せるMarkdownのメモとして残す
  "src/core/chatNote.ts",
  // 使い方のマニュアルをMarkdownの文書として開く
  "src/features/openManual.ts",
  // はじめの案内をMarkdownの文書として開く（設計書6.90）。
  // **選択肢より前に読ませる紙**なので、見出しと強調が要る
  "src/core/writerGuideDoc.ts",
  // ターゲット読者診断の紙をMarkdownの文書として開く（設計書6.91）。
  // **作家タイプ診断の紙と対で読ませる**ので、同じ見出しと強調が要る
  "src/core/readerTargetDoc.ts",
  // ターゲットシートを `設定/ターゲットシート.md` として書き出す（設計書6.108）。
  // **画面に出す文言は持たない**——通知は `features/targetSheet.ts` の側にある
  "src/core/targetSheetDoc.ts",
  // 作者が採った指摘の率を、AIチューニングの記録（Markdownの文書）の
  // 末尾の節として組む（設計書6.49.7）。**画面の選択肢に出す1行
  // （`describeVerdictCount`）には記号を入れていない**
  "src/core/verdictTally.ts",
  /*
    MCPサーバーのツールの説明文（設計書6.87.8）。

    **読む相手は VS Code の画面ではなく、繋いだAIである。** プロンプトと
    同じで、強調はそのまま「ここは外せない」という指示として効く
    （`runner` を省略できないこと、検算を通していない結果は製品の結果では
    ないこと——どちらも黙って外されると困る）。`src/prompts/*.ts` を
    許しているのと同じ理由。
  */
  "src/mcp/server.ts",
  "src/mcp/tools/ollama.ts",
  /*
    セットアップの手順書（MCP の prompts。設計書6.87.18）。**読む相手は
    Claude Code** で、見出しと強調は「原稿を書き換えない」などの外せない
    決まりに付く。VS Code の画面には出さない。
  */
  "src/mcp/prompts/setupGuide.ts",
  /*
    AI用の指示書（`.md`）を組む（設計書6.87.15 柱5、6.87.14 の末尾）。

    **読む相手は VS Code の画面ではなく、繋いだAIである。** 強調は
    「作品の原稿はここには無い」という、外されると困る事実に付く。
    **画面に出す文言は `src/core/aiInstructionUsage.ts` に分けてある**
    ので、そちらはこの検査の網に掛かったままである。
  */
  "src/core/aiInstructions.ts",
  /*
    AI の答えから、メニュー項目の名前を拾う（設計書6.104。0.75.6）。

    **Markdown の記号を「出す」のではなく「読む」側である。** 囲みの組
    （`「」`・`**`・バッククォート）を持っているのは、囲まれていれば短い語でも
    項目名として拾ってよい、と決めているからで、**画面に出す文言は1つも無い。**
  */
  "src/core/menuMentions.ts",
  /*
    原稿（note）の上の列のボタンが本文へ入れる Markdown の記法（`## `・`**` など。
    設計書6.69）。**入れる先は作者の .md の原稿**で、画面に出す文言は1つも無い
  */
  "src/core/noteSurface.ts",
  // 貼り付けた html を、原稿（note）の本文に入れる記法へ直す（画面に出す知らせの文には混ぜていない）
  "src/core/noteHtmlToMarkdown.ts",
]);

function collectSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      collectSources(path, out);
    } else if (name.endsWith(".ts")) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Markdownとして読まれる先へ渡していることが、その場で分かる書き方。
 *
 * **ファイル単位の一覧だけでは粗すぎる。** `extension.ts` のように、
 * ダイアログの文言とツールチップが同じファイルに混ざっていることがある。
 * ファイルごと許すと、その先で足した文言を見張れなくなる。
 */
const MARKDOWN_CONTEXT = /MarkdownString|appendMarkdown|[Tt]ooltip|Hover/;

/**
 * その行が、Markdownを組み立てている最中か（少し上まで見る）。
 *
 * ツールチップは配列に何行も並べてから `MarkdownString` へ渡すので、
 * 見る範囲が狭いと後ろのほうを取りこぼす。広げすぎれば逆に見逃すが、
 * **この検査は網であって証明ではない。**
 */
function inMarkdownContext(lines: string[], index: number): boolean {
  for (let i = Math.max(0, index - 12); i <= index; i++) {
    if (MARKDOWN_CONTEXT.test(lines[i])) return true;
  }
  return false;
}

/** コメント行を除いた、文字列の中身だけを取り出す */
function stringLiterals(source: string): string[] {
  const found: string[] = [];
  const lines = source.split("\n");
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("*") ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*")
    ) {
      return;
    }
    // Markdownを組み立てている最中なら、記号は正しい
    if (inMarkdownContext(lines, index)) return;
    for (const match of line.matchAll(/"[^"]*"/g)) {
      found.push(match[0]);
    }
    // **テンプレート文字列も見る。** 二重引用符だけを見ていたため、
    // `` `**${名前}** は課金されます` `` のような行が素通りしていた
    // （2026-08-21、推敲の作業中に気づいた）
    for (const match of line.matchAll(/`[^`]*`/g)) {
      found.push(match[0]);
    }
  });
  return found;
}

describe("画面に出す文字列にMarkdownの記号を混ぜない", () => {
  const files = collectSources("src");

  it("走査する対象がある", () => {
    // 一覧の作り方を間違えて0件を通す、を防ぐ
    expect(files.length).toBeGreaterThan(50);
  });

  for (const file of files) {
    const key = file.split("\\").join("/");
    if (MARKDOWN_ALLOWED.has(key)) continue;

    it(`${key} に強調と見出しの記号がない`, () => {
      const offenders = stringLiterals(readFileSync(file, "utf-8")).filter(
        (literal) => {
          // glob（"**/*.json"）は記法ではなくファイルの指定なので除く
          if (literal.includes("*/") || literal.includes("/*")) return false;
          if (literal.includes("**")) return true;
          // 行頭の見出し。文中の「###」は考えにくいので行頭だけを見る
          return /^"#{1,6}\s/.test(literal);
        }
      );
      expect(offenders).toEqual([]);
    });
  }
});

describe("diffLinesForPanel", () => {
  const diff: CharacterDiff = {
    id: "char_001",
    name: "佐藤",
    changes: [
      { label: "年齢", before: "17", after: "18" },
      { label: "役割", before: "", after: "主人公" },
    ],
  };

  it("Markdownの記号を含まない", () => {
    for (const line of diffLinesForPanel(diff)) {
      expect(line).not.toContain("**");
      expect(line.trimStart().startsWith("#")).toBe(false);
      expect(line.trimStart().startsWith("- ")).toBe(false);
    }
  });

  it("変更の中身は残る", () => {
    const lines = diffLinesForPanel(diff);
    expect(lines.join("\n")).toContain("年齢");
    expect(lines.join("\n")).toContain("17");
    expect(lines.join("\n")).toContain("18");
    // 未設定は空白のままにせず、そう書く
    expect(lines.join("\n")).toContain("（未設定）");
  });

  it("変更が無いときも1行返す", () => {
    expect(diffLinesForPanel({ ...diff, changes: [] })).toEqual([
      "変更はありません。",
    ]);
  });
});

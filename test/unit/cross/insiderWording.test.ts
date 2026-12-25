import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
// TypeScript 7 は JS 版のコンパイラ API を持たないため、構文木を読むテストだけ 5.9 を別名で入れて使う。
import * as ts from "typescript-js-api";
import "../support/sweepTimeout";
import { SRC_DIR, srcSources } from "../support/srcSources";

/**
 * 使う人に見える文に、開発の内輪の言い回しを出さない（作者の決定 D0051・D0053、2026-12-26
 * 「版や道具など、Claude独特の言い回しが含まれています。修正してください」）。
 *
 * コメントやログでは今も使っている言い方なので、書いた本人は画面へ出したことに気づかない。
 * そこで、文字列リテラルとテンプレート（HTML の台本を含む）と、package.json・README・
 * はじめの案内・出先のページを機械で見る。
 *
 * 言い換え：
 * - 版 → バージョン（同期や復元の話なら「内容」「以前の状態」）
 * - 道具 → 機能（外部AIが呼ぶもの）、アプリ
 * - 札 → 何のことかを書く（ボタン・カード・記録）
 * - 束 → MCPサーバーのファイル　／　枝 → ブランチ　／　関所 → 何が止めたかを書く
 *
 * **見ないもの**：ログの呼び出し・コメント・AIへの指示文・統合試験・字や言葉の表。
 * 落ちた文が普通の言い方なら、`ORDINARY` か `ALLOWED` に理由つきで足す。
 */
const INSIDER = /札|道具|版|関所|殻|核|束|枝|作業場|担当|母艦/;

/** 普通の言い方。ここに当たる所は、見る前に抜く */
const ORDINARY = new RegExp(
  [
    // 製品の種類や出来上がりの段階を言う「版」
    "ブラウザ版|モバイル版|Windows ?版|デスクトップ版|ターミナル版|VS Code 版|Kindle版",
    "試作版|最新版|完成版|修正版|文庫版|電子版|出版|組版",
    // 語の一部
    "約束|花束|結束|拘束|収束|核心|中核|枝葉|改札|表札|名札|分担当",
    // VS Code の印の形の説明（「枝分かれの印」）
    "枝分かれ",
  ].join("|"),
  "g"
);

/** まるごと見ないファイル（`src/` からの道）と、その理由 */
const SKIPPED_FILES: ReadonlyArray<readonly [pattern: RegExp, reason: string]> = [
  [/^prompts\//, "AIへの指示文。画面に出ない"],
  [/^test\//, "VS Code の中で走る統合試験"],
  [/^core\/data\//, "Discord の質問と CHANGELOG の写し。元で直し、写しは手で直さない"],
  [/^core\/(jouyouKanji|jouyouOnKun|historicalOrthography)\.ts$/, "漢字の表"],
  [/^core\/(ijiDokunTable|spokenForecast|predicateArity)\.ts$/, "言葉の使い分けや、本文の語を探すための表"],
  [/^core\/aiInstructions\.ts$/, "外部AIに読ませる指示書。画面に出ない"],
];

/** 許した文。**当たらなくなった行は消す**（下の試験が見る） */
const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["core/settingsExtractionValidation.ts", "固有の品物・道具", "作中の品物"],
  ["core/actionTree.ts", "意味ありげな小道具", "作中の品物"],
  ["core/startupTiming.ts", "束の読み込みから入口まで", "起動の所要時間。出るのはログだけ"],
  ["core/treeMenuLog.ts", "メモの枝", "右クリックの記録。出るのはログだけ"],
  ["features/measureContext.ts", "関所で止まった", "測定の結果を分ける内側の値。出るのはログだけ"],
];

/** ログへ書く呼び出しか（`logStep`・`workLog(…).step`・`aiCallLog(…).line` など） */
function isLogCall(call: ts.CallExpression, file: ts.SourceFile): boolean {
  const target = call.expression;
  if (ts.isIdentifier(target)) return /^(log[A-Z]\w*|log|logger|trace|debug)$/.test(target.text);
  if (!ts.isPropertyAccessExpression(target)) return false;
  const receiver = target.expression.getText(file);
  if (/^console$/.test(receiver)) return true;
  if (/(^|\.)(log|logger)\w*$|Log\([\s\S]*\)$/.test(receiver)) return true;
  return /^log([A-Z]\w*)?$/.test(target.name.text);
}

/** 画面に出ない所か（ログの呼び出しの中、知らせに付けるログ用の名前） */
function isHidden(node: ts.Node, file: ts.SourceFile): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isCallExpression(current)) {
      if (isLogCall(current, file)) return true;
    }
    if (
      ts.isPropertyAssignment(current) &&
      current.name.getText(file) === "label" &&
      ts.isObjectLiteralExpression(current.parent) &&
      current.parent.properties.some((one) => one.name?.getText(file) === "workFolder")
    ) {
      return true;
    }
  }
  return false;
}

/** HTML の台本や文書から、コメントを同じ行数のまま抜く */
function withoutComments(text: string): string {
  const blank = (found: string): string => found.replace(/[^\n]/g, "");
  return text
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|\s)\/\/[^\n]*/g, (found) => blank(found));
}

interface Found {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function insiderLines(file: string, text: string, startLine: number): Found[] {
  return text.split("\n").flatMap((line, index) =>
    INSIDER.test(line.replace(ORDINARY, "")) ? [{ file, line: startLine + index, text: line.trim() }] : []
  );
}

/** 1つのソースの、画面に出る文字列から拾う */
function findInSource(name: string, fullPath: string, body: string): Found[] {
  const file = ts.createSourceFile(fullPath, body, ts.ScriptTarget.Latest, true);
  const found: Found[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (INSIDER.test(node.text) && !isHidden(node, file)) {
        const raw = node.getText(file);
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
        // 何行もあるテンプレートは HTML の台本。中のコメントを抜いてから見る
        found.push(...insiderLines(name, raw.includes("\n") ? withoutComments(raw) : raw, line));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function allFindings(): Found[] {
  return srcSources()
    .filter(({ file }) => !SKIPPED_FILES.some(([pattern]) => pattern.test(file)))
    .filter(({ body }) => INSIDER.test(body))
    .flatMap(({ file, fullPath, body }) => findInSource(file, fullPath, body));
}

const show = (found: Found): string => `${found.file}:${found.line} ${found.text}`;
const ROOT = nodePath.resolve(SRC_DIR, "..");
const read = (file: string): string => fs.readFileSync(nodePath.join(ROOT, file), "utf8");

describe("使う人に見える文に、内輪の言い回しが無い", () => {
  test("画面・知らせ・MCP の文", () => {
    const findings = allFindings();
    const isAllowed = (found: Found): boolean =>
      ALLOWED.some(([file, snippet]) => found.file === file && found.text.includes(snippet));

    expect(findings.filter((found) => !isAllowed(found)).map(show)).toEqual([]);
    const unused = ALLOWED.filter(
      ([file, snippet]) => !findings.some((found) => found.file === file && found.text.includes(snippet))
    );
    expect(unused, "もう無い文を許したままにしない").toEqual([]);
  });

  test("コマンドの名前・設定の説明・はじめの案内（package.json）", () => {
    const manifest = JSON.parse(read("package.json")) as { description: string; contributes: unknown };
    const found: string[] = [];
    const visit = (value: unknown, where: string): void => {
      if (typeof value === "string") {
        if (INSIDER.test(value.replace(ORDINARY, ""))) found.push(`${where} ${value}`);
      } else if (value !== null && typeof value === "object") {
        for (const [key, child] of Object.entries(value)) visit(child, `${where}.${key}`);
      }
    };
    visit(manifest.description, "description");
    visit(manifest.contributes, "contributes");
    expect(found).toEqual([]);
  });

  test("README と、はじめの案内の文書", () => {
    const guides = fs
      .readdirSync(nodePath.join(ROOT, "media/walkthrough"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `media/walkthrough/${name}`);
    expect(["README.md", ...guides].flatMap((file) => insiderLines(file, read(file), 1)).map(show)).toEqual([]);
  });

  test("出先で開くページ（media/outbox）", () => {
    const pages = ["media/outbox/outbox.html", "media/outbox/editor.html"];
    // ページの中の AI への頼み（画面に出ない）だけは、AI に通る言い方のまま残す
    const toAi = /校正の道具が出した指摘/;
    expect(
      pages
        .flatMap((file) => insiderLines(file, withoutComments(read(file)), 1))
        .filter((found) => !toAi.test(found.text))
        .map(show)
    ).toEqual([]);
  });

  test("ログの呼び出しとコメントは見ず、知らせと台本の文は見る", () => {
    const sample = [
      'logStep("古い版です");',
      'workLog(folder).step("古い版です");',
      'whenNoticePicked(shown, run, { label: "古い版", workFolder: folder });',
      "const html = `<p>最新版です</p>\n<!-- 札 -->\n// 札`;",
      'showWarningMessage("古い版です");',
      "const page = `<p>一覧</p>\n<p>下の札を押す</p>`;",
    ].join("\n");
    expect(findInSource("見本.ts", "見本.ts", sample).map(show)).toEqual([
      '見本.ts:7 "古い版です"',
      "見本.ts:9 <p>下の札を押す</p>`",
    ]);
  });
});

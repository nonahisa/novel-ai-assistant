import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
// TypeScript 7 は JS 版のコンパイラ API を持たないため、構文木を読むテストだけ 5.9 を別名で入れて使う。
import * as ts from "typescript-js-api";
import "../support/sweepTimeout";
import { SRC_DIR, srcSources } from "../support/srcSources";
import { buildMenuCategories } from "../../../src/core/mainMenuModel";
import { buildMainMenuView } from "../../../src/core/mainMenuView";
import type { WorkMode } from "../../../src/core/editorMode";

/**
 * 作者の目に触れる文と、AI へ渡す文に、もう無いメニューの名前を残さない（設計書6.124.5 の 2-2 ウ）。
 *
 * 前の3つのメニューは、1つの「メニュー」にまとめた。古い名前で案内すると、作者は画面で探せない。
 * 名前だけ替えて道が古いまま（段の名前など）でも同じなので、文に書いた道も並びと照らす。
 *
 * コメントは経緯を書いてよいので見ない。
 */
const OLD_NAMES = /簡単ステップメニュー|詳細メニュー|編集者メニュー/;

/** 見ないファイル（`src/` からの道）と、その理由 */
const SKIPPED_FILES: ReadonlyArray<readonly [pattern: RegExp, reason: string]> = [
  [/^core\/data\/(helpFaq|changelogFeatures)\.ts$/, "Discord の質問と CHANGELOG の写し。写しは手で直さない"],
];

/** 道として照らさない文。**当たらなくなった行は消す**（下の試験が見る） */
const NOT_OUR_PATHS: ReadonlyArray<readonly [head: string, reason: string]> = [
  ["分類", "AI へ書き方を教える文の「メニュー → 分類 → 小分類 → 操作名」"],
  ["システム設定", "Mac の「アップルメニュー」の道"],
];

const ROOT = nodePath.resolve(SRC_DIR, "..");
const read = (file: string): string => fs.readFileSync(nodePath.join(ROOT, file), "utf8");

const DOCUMENTS = [
  "README.md",
  ...fs
    .readdirSync(nodePath.join(ROOT, "media/walkthrough"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `media/walkthrough/${name}`),
];

/** HTML の台本の中のコメントを、同じ行数のまま抜く。行の途中の `//` は文の字（メモの印の説明）なので残す */
function withoutComments(text: string): string {
  const blank = (found: string): string => found.replace(/[^\n]/g, "");
  return text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^[ \t]*\/\/[^\n]*/gm, blank);
}

/** 1つのソースの、文字列だけを取り出す。`+` でつないだ文は1つに戻す（道が2行に割れていても読めるように） */
function stringsIn(name: string, body: string): Array<{ line: number; text: string }> {
  const file = ts.createSourceFile(name, body, ts.ScriptTarget.Latest, true);
  const found: Array<{ line: number; text: string }> = [];
  /** つないだ文字列を1つの字にする。字でない部品は `…` にして、道の途中なら照らさない */
  const flatten = (node: ts.Node): string => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      return node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join("");
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return flatten(node.left) + flatten(node.right);
    }
    return "…";
  };
  const visit = (node: ts.Node, joined: boolean): void => {
    const isPlus = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
    if (!joined && (isPlus || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      const text = flatten(node);
      found.push({ line, text: text.includes("\n") ? withoutComments(text) : text });
    }
    // つないだ文の中の文字列は、もう読んだ。部品の中（関数の引数など）の文字列は別の文として読む
    const partOfJoin = isPlus || (joined && ts.isParenthesizedExpression(node));
    ts.forEachChild(node, (child) => visit(child, partOfJoin && (ts.isStringLiteralLike(child) || ts.isTemplateExpression(child) || ts.isBinaryExpression(child))));
  };
  visit(file, false);
  return found;
}

interface Sentence {
  readonly where: string;
  readonly text: string;
}

function sentencesInSource(): Sentence[] {
  return srcSources()
    .filter(({ file }) => !SKIPPED_FILES.some(([pattern]) => pattern.test(file)))
    .filter(({ body }) => body.includes("メニュー"))
    .flatMap(({ file, body }) => stringsIn(file, body).map(({ line, text }) => ({ where: `${file}:${line}`, text })));
}

function sentencesInManifest(): Sentence[] {
  const found: Sentence[] = [];
  const visit = (value: unknown, where: string): void => {
    if (typeof value === "string") found.push({ where, text: value });
    else if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, `${where}.${key}`);
    }
  };
  visit((JSON.parse(read("package.json")) as { contributes: unknown }).contributes, "package.json");
  return found;
}

const sentencesInDocuments = (): Sentence[] =>
  DOCUMENTS.flatMap((file) => read(file).split("\n").map((text, index) => ({ where: `${file}:${index + 1}`, text })));

const allSentences = (): Sentence[] => [...sentencesInSource(), ...sentencesInManifest(), ...sentencesInDocuments()];

/** メニューの中で押せる道（分類 → 小分類 → 操作）を、途中までの形も含めて全部 */
function realPaths(): Set<string> {
  const paths = new Set<string>();
  const add = (...names: Array<string | undefined>): void => {
    const present = names.filter((name): name is string => name !== undefined);
    for (let depth = 1; depth <= present.length; depth += 1) paths.add(present.slice(0, depth).join(" → "));
  };
  const cases: ReadonlyArray<readonly [mode: WorkMode, selected: boolean]> = [
    ["author", true],
    ["author", false],
    ["editor", true],
  ];
  for (const [mode, hasSelectedWork] of cases) {
    const categories = buildMenuCategories({
      mode,
      hasSelectedWork,
      hasAnyWork: true,
      runtimeAllowsProcesses: true,
      aiGray: () => undefined,
    });
    for (const category of categories) {
      for (const section of category.sections) {
        for (const item of section.items) add(category.label, section.label, item.label);
      }
    }
  }
  const { works, editor } = buildMainMenuView({
    mode: "editor",
    runtimeAllowsProcesses: true,
    works: [{ id: "a", title: "作品" }],
    selectedId: "a",
    aiGray: () => undefined,
  });
  for (const action of works.actions) add("いちばん上の作品の名前", action.label);
  for (const step of editor?.steps ?? []) {
    add(step.label);
    for (const item of step.items) add(step.label, item.label);
  }
  return paths;
}

/** 文の中の「メニューの「A → B」」「メニュー → A → B」「メニュー › A › B」の道 */
function menuPathsIn(text: string): string[] {
  const quoted = [...text.matchAll(/メニューの「([^「」…]*→[^「」…]*)」/g)].map((found) => found[1]);
  const arrows = [...text.matchAll(/メニュー((?: → [^→。、（）()「」［］*…\n]+)+)/g)].map((found) =>
    found[1].replace(/^ → /, "").replace(/ (を押|で、|の順).*$/, "")
  );
  const angles = [...text.matchAll(/メニュー((?:\s*›\s*[^›。、（）「」*\n]+)+)/g)].map((found) =>
    found[1].replace(/^\s*›\s*/, "").replace(/ (を押).*$/, "")
  );
  return [...quoted, ...arrows, ...angles].map((path) =>
    path
      .split(/→|›/)
      .map((name) => name.trim())
      .join(" → ")
  );
}

describe("もう無いメニューの名前", () => {
  test("画面・知らせ・手引き・MCP・AI へ渡す文・README・はじめの案内・設定の説明に残っていない", () => {
    expect(
      allSentences().flatMap(({ where, text }) =>
        text
          .split("\n")
          .filter((line) => OLD_NAMES.test(line))
          .map((line) => `${where} ${line.trim()}`)
      )
    ).toEqual([]);
  });
});

describe("文に書いたメニューの道", () => {
  test("どれも、いまのメニューの並びにある", () => {
    const real = realPaths();
    const written = allSentences().flatMap(({ where, text }) =>
      menuPathsIn(text).map((path) => ({ where, path }))
    );
    expect(written.length, "1つも拾えていなければ、見張りが空回りしている").toBeGreaterThan(20);
    const startsWith = (path: string, head: string): boolean => path.split(" → ")[0] === head;
    const isOther = (path: string): boolean => NOT_OUR_PATHS.some(([head]) => startsWith(path, head));
    expect(
      written.filter(({ path }) => !real.has(path) && !isOther(path)).map(({ where, path }) => `${where} ${path}`)
    ).toEqual([]);
    const unused = NOT_OUR_PATHS.filter(([head]) => !written.some(({ path }) => startsWith(path, head)));
    expect(unused, "もう無い文を許したままにしない").toEqual([]);
  });
});

describe("拾い方そのもの", () => {
  test("`+` でつないだ道を1つに読み、コメントは見ない", () => {
    const sample = [
      "// 詳細メニューのコメント",
      'say("メニューの" + "「作品管理 → 作品別設定」です");',
      "const html = `<p>\n  // 詳細メニューの注記\n  字</p>`;",
      'say(`${name}は${where(`詳細メニュー`)}`);',
    ].join("\n");
    const texts = stringsIn("見本.ts", sample).map(({ text }) => text);
    expect(texts.filter((text) => OLD_NAMES.test(text))).toEqual(["詳細メニュー"]);
    expect(texts.flatMap(menuPathsIn)).toEqual(["作品管理 → 作品別設定"]);
  });
});

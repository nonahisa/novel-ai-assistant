import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { menuCommandArgs } from "../../../src/core/mainMenuView";
import { DETAIL_MENU_ARGS } from "../../../src/core/workTarget";
import type { WorkEntry } from "../../../src/models/types";

const { asked } = vi.hoisted(() => ({ asked: [] as string[][] }));
vi.mock("../../../src/views/pickerFocus", async (original) => ({
  ...(await original<typeof import("../../../src/views/pickerFocus")>()),
  showQuickPickKeepingFocus: async (items: ReadonlyArray<{ label: string }>) => void asked.push(items.map((item) => item.label)),
}));
const { importRuby } = await import("../../../src/features/ruby");
const { notationTargetPath } = await import("../../../src/features/frontManuscriptTarget");
const { convertToMarkdown } = await import("../../../src/features/markdownConvert");

/**
 * 「投稿サイトルビ取込」が、選んでいる作品と違う作品の原稿を書き換えない（設計書6.124.5）。
 *
 * メニューの上には作品名が出ているので、作者はその作品が直ると思って押す。書き換える相手は
 * 前に出ているエディターなので、2つが食い違うことがある。
 */
const work = (id: string, title: string): WorkEntry => ({
  id,
  title,
  folderPath: `/works/${id}`,
  registeredAt: "2026-12-26T00:00:00.000Z",
});
const A = work("a", "雨の駅");
const B = work("b", "月の舟");
const workOf = (filePath: string): WorkEntry | undefined =>
  [A, B].find((one) => filePath.replace(/\\/g, "/").includes(`/works/${one.id}/`));

const win = vscode.window as unknown as Record<string, unknown>;
const said: Array<{ message: string; modal: boolean; detail: string }> = [];
let body = "";

function open(filePath: string, text = "｜漢字《かんじ》を読む"): void {
  body = text;
  win.activeTextEditor = {
    document: {
      uri: vscode.Uri.file(filePath),
      lineCount: 1,
      lineAt: () => ({ text: body }),
      getText: () => body,
    },
    selection: { isEmpty: true },
    edit: async (make: (builder: { replace(range: unknown, to: string): void }) => void) => {
      make({ replace: (_range, to) => void (body = to) });
      return true;
    },
  };
}

beforeEach(() => {
  said.length = 0;
  vi.spyOn(vscode.window, "showWarningMessage").mockImplementation((async (
    message: string,
    options?: { modal?: boolean; detail?: string }
  ) => {
    said.push({ message, modal: options?.modal === true, detail: options?.detail ?? "" });
    return "直す";
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete win.activeTextEditor;
});

describe("投稿サイトルビ取込の相手", () => {
  test("別の作品の原稿が前に出ていたら、訊かずに止めて、どの作品の原稿かと次にすることを言う", async () => {
    open("/works/a/本文/第1話.md");
    await importRuby({ work: B, workOf });
    expect(body).toBe("｜漢字《かんじ》を読む");
    expect(said).toHaveLength(1);
    expect(said[0].modal).toBe(false);
    for (const word of ["第1話.md", "「雨の駅」", "「月の舟」", "もう一度お試しください"]) expect(said[0].message).toContain(word);
  });

  test(".txt でも、.md にする窓を出す前に止める（名前を変えるのも書き換え）", async () => {
    open("/works/a/本文/第1話.txt");
    await importRuby({ work: B, workOf });
    expect(said.map((one) => one.modal)).toEqual([false]);
  });

  test("登録していない原稿が前に出ていても、選んだ作品の物ではないので止める", async () => {
    open("/tmp/持ち込み.md");
    await importRuby({ work: B, workOf });
    expect(body).toBe("｜漢字《かんじ》を読む");
    expect(said[0].message).toContain("コマンドパレット");
  });

  test("選んだ作品の原稿なら直す。確かめの窓に、作品名とファイル名が出る", async () => {
    open("/works/b/本文/第1話.md");
    await importRuby({ work: B, workOf });
    expect(body).not.toContain("《");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ modal: true });
    expect(said[0].detail).toContain("月の舟");
    expect(said[0].detail).toContain("第1話.md");
  });

  test("作品を渡されなければ（コマンドパレット）、今までどおり前の原稿を直す", async () => {
    open("/works/a/本文/第1話.md");
    await importRuby({ workOf });
    expect(body).not.toContain("《");
    expect(said[0].detail).toContain("雨の駅");
  });
});

/*
  ルビと傍点は、前面の原稿エディターへ先に頼み、無ければ素のエディターに書く（`extension.ts`）。
  確かめる相手がそれと違うと、確かめた原稿と別の原稿に書き込む
*/
describe("ルビ・傍点の相手", () => {
  const plain = "/works/a/本文/第1話.md";
  const manuscript = "/works/b/本文/第2話.md";

  test("原稿エディターが前面なら、素のエディターが残っていてもそちらを見る", () => {
    open(plain);
    expect(notationTargetPath({ filePath: manuscript, active: true })).toBe(manuscript);
  });

  test("原稿エディターが前面でなければ、素のエディターを見る。どちらも無ければ無し", () => {
    open(plain);
    expect(notationTargetPath({ filePath: manuscript, active: false })?.replace(/\\/g, "/")).toContain(plain);
    delete win.activeTextEditor;
    expect(notationTargetPath({ filePath: manuscript, active: false })).toBeUndefined();
  });
});

/* 名前を変え、投稿サイトの書き方も直すので、これも原稿を書き換える操作 */
describe("本文 .md 化の「いま開いているファイルだけ」", () => {
  test("選んだ作品の話だけを候補に出す", async () => {
    asked.length = 0;
    // 本文フォルダーに .txt は無い（候補になりうるのは、開いているファイルだけ）
    Object.assign(vscode.workspace.fs, {
      stat: async () => ({ type: vscode.FileType.Directory, size: 0, mtime: 0, ctime: 0 }),
      readDirectory: async () => [],
    });
    open("/works/a/本文/第1話.txt");
    await convertToMarkdown(B);
    expect(asked).toEqual([]);
    await convertToMarkdown(A);
    expect(asked[0].join()).toContain("いま開いているファイルだけ");
  });
});

test.each(["novelai.importRuby", "novelai.addRuby", "novelai.addEmphasis", "novelai.dictationClean"])(
  "メニューから押した %s には、選んだ作品が渡る",
  (command) => expect(menuCommandArgs(command)).toEqual([DETAIL_MENU_ARGS])
);

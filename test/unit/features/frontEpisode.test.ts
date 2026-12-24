import { beforeEach, describe, expect, test, vi } from "vitest";
import { MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE } from "../../../src/core/manuscriptViewTypes";
import { absPath } from "../support/osPath";

/**
 * 「設定一括抽出（この話）」が読む話（設計書6.17.2）。**前に出ているタブの原稿**と、
 * **そのファイルのものと確かめられたカーソルの行**だけを返す。
 */

const stub = vi.hoisted(() => {
  class FakeTabInputCustom {
    constructor(
      readonly uri: { scheme: string; fsPath: string },
      readonly viewType: string
    ) {}
  }
  class FakeTabInputText {
    constructor(readonly uri: { scheme: string; fsPath: string }) {}
  }
  class FakeTabInputWebview {}
  return {
    FakeTabInputCustom,
    FakeTabInputText,
    FakeTabInputWebview,
    activeTabInput: undefined as unknown,
    activeTextEditor: undefined as unknown,
    caret: undefined as { document: { uri: unknown }; line: number } | undefined,
  };
});

vi.mock("vscode", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    TabInputCustom: stub.FakeTabInputCustom,
    TabInputText: stub.FakeTabInputText,
    window: {
      ...(actual.window as Record<string, unknown>),
      get tabGroups() {
        return { activeTabGroup: { activeTab: { input: stub.activeTabInput } } };
      },
      get activeTextEditor() {
        return stub.activeTextEditor;
      },
    },
  };
});
vi.mock("../../../src/features/manuscriptEditor", () => ({
  openManuscriptCaret: () => stub.caret,
}));

const { episodeRequestFor, frontEpisodeRequest, lastCaretLineIn } = await import(
  "../../../src/features/frontEpisode"
);

const file = (name: string) => ({ scheme: "file", fsPath: absPath("novels", "氷の街", "本文", name) });
const textEditor = (name: string, zeroBasedLine: number) => ({
  document: { uri: file(name) },
  selection: { active: { line: zeroBasedLine } },
});

beforeEach(() => {
  stub.activeTabInput = undefined;
  stub.activeTextEditor = undefined;
  stub.caret = undefined;
});

describe("前に出ている話とカーソルの行", () => {
  test("原稿エディターなら、最後のカーソルの行", () => {
    stub.activeTabInput = new stub.FakeTabInputCustom(
      file("003.txt"),
      MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE
    );
    stub.caret = { document: { uri: file("003.txt") }, line: 12 };

    expect(frontEpisodeRequest()).toEqual({ filePath: file("003.txt").fsPath, line: 12 });
  });

  test("カーソルの控えが別の原稿のものなら、行を付けない（違う話を選ばない）", () => {
    stub.activeTabInput = new stub.FakeTabInputCustom(
      file("全話.txt"),
      MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE
    );
    stub.caret = { document: { uri: file("003.txt") }, line: 900 };

    expect(frontEpisodeRequest()).toEqual({ filePath: file("全話.txt").fsPath, line: undefined });
  });

  test("素のエディターなら、カーソルの行（1始まり）", () => {
    stub.activeTabInput = new stub.FakeTabInputText(file("003.txt"));
    stub.activeTextEditor = textEditor("003.txt", 11);

    expect(frontEpisodeRequest()).toEqual({ filePath: file("003.txt").fsPath, line: 12 });
  });

  test("別の列の素のエディターではなく、前に出ているタブの話を返す", () => {
    stub.activeTabInput = new stub.FakeTabInputCustom(
      file("003.txt"),
      MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE
    );
    stub.activeTextEditor = textEditor("001.txt", 5);

    expect(frontEpisodeRequest()).toEqual({ filePath: file("003.txt").fsPath, line: undefined });
  });

  test("設定資料パネルなど、ファイルでないタブが前なら undefined", () => {
    stub.activeTabInput = new stub.FakeTabInputWebview();
    stub.activeTextEditor = textEditor("001.txt", 5);

    expect(frontEpisodeRequest()).toBeUndefined();
  });
});

/** 原稿エディターの［補助］→［設定一括抽出］と相談は、話を指して呼ぶ（作者の答え 2026-12-24） */
describe("指された話とカーソルの行", () => {
  const here = file("003.txt").fsPath;
  const other = file("001.txt").fsPath;

  test("指された話を返し、呼び手が言った行を使う（前面のタブが別の話でも引きずられない）", () => {
    expect(episodeRequestFor(here, 12, { filePath: other, line: 900 })).toEqual({ filePath: here, line: 12 });
  });

  test("行を言わなければ、同じ原稿が前に出ているときだけ、そのカーソルの行", () => {
    expect(episodeRequestFor(here, undefined, { filePath: here, line: 5 })).toEqual({ filePath: here, line: 5 });
    // 別の話の行を使うと、合本で違う話を AI へ送る
    expect(episodeRequestFor(here, undefined, { filePath: other, line: 900 })).toEqual({
      filePath: here,
      line: undefined,
    });
  });

  test("指されていなければ、前に出ている原稿（コマンドパレット・詳細メニュー）", () => {
    expect(episodeRequestFor(undefined, undefined, { filePath: other, line: 3 })).toEqual({
      filePath: other,
      line: 3,
    });
    expect(episodeRequestFor(undefined, undefined, undefined)).toBeUndefined();
  });

  test("相談が前にあるときの行は、最後のカーソルがその原稿のものだったときだけ", () => {
    stub.caret = { document: { uri: file("003.txt") }, line: 12 };
    expect(lastCaretLineIn(here)).toBe(12);
    expect(lastCaretLineIn(other)).toBeUndefined();
  });
});

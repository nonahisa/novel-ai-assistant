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

const { frontEpisodeRequest } = await import("../../../src/features/frontEpisode");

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

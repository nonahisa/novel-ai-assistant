import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 未保存かどうか（設計書6.25.9）。書き終わりの知らせで `isDirty` だけが下りた文書を、
 * タブの印（●）で見分ける。本物の VS Code での確かめは `src/test/saveDuringWrite.ts`。
 */
const hoisted = vi.hoisted(() => ({ tabGroups: undefined as unknown }));
vi.mock("vscode", async () => {
  const stub = await vi.importActual<Record<string, unknown>>("../support/vscodeStub");
  return {
    ...stub,
    window: {
      get tabGroups() {
        return hoisted.tabGroups;
      },
    },
  };
});

import * as vscode from "vscode";
import { hasUnsavedEdits } from "../../../src/core/documentDirty";

const uri = vscode.Uri.file("C:/作品/本文/001.txt");
const doc = (isDirty: boolean): vscode.TextDocument => ({ uri, isDirty }) as unknown as vscode.TextDocument;
const tabs = (...list: unknown[]): void => {
  hoisted.tabGroups = { all: [{ tabs: list }] };
};

afterEach(() => {
  hoisted.tabGroups = undefined;
});

describe("未保存の変更が残っているか", () => {
  it("文書の印が立っていれば、タブを見ずに未保存", () => {
    expect(hasUnsavedEdits(doc(true))).toBe(true);
  });

  it("文書の印が下りていても、その文書のタブに●があれば未保存", () => {
    tabs({ isDirty: true, input: { uri, viewType: "novelai.manuscript" } });
    expect(hasUnsavedEdits(doc(false))).toBe(true);
    tabs({ isDirty: true, input: { original: vscode.Uri.file("C:/作品/別.txt"), modified: uri } });
    expect(hasUnsavedEdits(doc(false))).toBe(true);
  });

  it("ほかの文書の●・●の無いタブ・文書を持たないタブは数えない", () => {
    tabs(
      { isDirty: true, input: { uri: vscode.Uri.file("C:/作品/本文/002.txt") } },
      { isDirty: false, input: { uri } },
      { isDirty: true, input: undefined }
    );
    expect(hasUnsavedEdits(doc(false))).toBe(false);
  });

  it("タブを読めない環境では、文書の印だけで決める", () => {
    expect(hasUnsavedEdits(doc(false))).toBe(false);
  });
});

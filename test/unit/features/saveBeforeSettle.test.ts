import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";

/**
 * 「先に保存を訊く」道は、原稿エディターの画面から届いた字を当て終わるのを待ってから数える
 * （2026-12-20、配布前の E2E の落ちから。設計書5.5.19・6.25）。
 *
 * 画面の字は便で届いて文書へ当たる。待たずに数えると、打った直後の F2 で「未保存なし」と見て
 * 名前を変え、古い名前の面に打った字が残る（あとで保存すると、同じ話が2つに割れる）。
 * 本物の VS Code では、打った直後に押した40回のうち38回が訊かずに進んだ
 */
const settle = vi.hoisted(() => ({ run: async (): Promise<{ filePath: string; result: string }[]> => [] }));
vi.mock("../../../src/features/manuscriptEditor", () => ({ settleOpenManuscripts: () => settle.run() }));

const { saveDirtyDocumentsBeforeExtraction } = await import("../../../src/features/extractCharacters");

const folder = Uri.file("/settle/作品").fsPath;
const work = { id: "w", title: "作品", folderPath: folder } as unknown as WorkEntry;
const original = { ...window };
let document: { uri: unknown; isDirty: boolean; isUntitled: boolean; getText: () => string; save: () => Promise<boolean> };
let shown: string[];
let saves: number;

beforeEach(() => {
  shown = [];
  saves = 0;
  document = {
    uri: Uri.file("/settle/作品/本文/第1話.txt"),
    isDirty: false,
    isUntitled: false,
    getText: () => "",
    save: async () => {
      saves++;
      document.isDirty = false;
      return true;
    },
  };
  workspace.textDocuments.length = 0;
  workspace.textDocuments.push(document as never);
  window.showWarningMessage = (async (text: string, ...buttons: string[]) => {
    shown.push(text);
    return buttons[0];
  }) as never;
});
afterEach(() => {
  Object.assign(window, original);
  workspace.textDocuments.length = 0;
  settle.run = async () => [];
});

describe("先に保存を訊く前に、打った字が当たり終わるのを待つ", () => {
  test("打った字が遅れて当たっても、保存を訊いてから進む", async () => {
    settle.run = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      document.isDirty = true;
      settle.run = async () => [];
      return [];
    };
    expect(await saveDirtyDocumentsBeforeExtraction(work, "サブタイトルの付け直し")).toBe(true);
    expect(shown.join("\n")).toContain("未保存の変更が 1 件あります");
    expect(saves).toBe(1);
  });

  test("打っていなければ、今までどおり訊かずに進む", async () => {
    expect(await saveDirtyDocumentsBeforeExtraction(work, "サブタイトルの付け直し")).toBe(true);
    expect(shown).toEqual([]);
  });

  test("打った字が当たり終わらなければ、進まずに止めて知らせる", async () => {
    settle.run = async () => [{ filePath: Uri.file("/settle/作品/本文/第1話.txt").fsPath, result: "timeout" }];
    expect(await saveDirtyDocumentsBeforeExtraction(work, "サブタイトルの付け直し")).toBe(false);
    expect(shown.join("\n")).toContain("サブタイトルの付け直しを中止しました");
    expect(shown.join("\n")).toContain("第1話.txt");
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 編集部に渡すとき、前に招いた編集者を候補に出す（設計書5.5.11.2。作者の答え 2026-11-29）。
 * 候補が無ければ、これまでの入力欄。
 */

const showQuickPick = vi.fn();
vi.mock("../../../src/views/pickerFocus", () => ({
  showQuickPickKeepingFocus: (...args: unknown[]) => showQuickPick(...args),
}));
const askText = vi.fn();
vi.mock("../../../src/views/dialogs", () => ({
  askText: (...args: unknown[]) => askText(...args),
  cancelItem: () => ({ label: "取りやめる", __cancel: true }),
  isCancelItem: (item: unknown) =>
    typeof item === "object" && item !== null && "__cancel" in item,
}));

import { askEditorLogin, collectEditorCandidates } from "../../../src/features/shareWithEditor";
import type { WorkEntry } from "../../../src/models/types";
import type { EditingSite } from "../../../src/features/editingSite";

const work = (id: string, title: string) =>
  ({ id, title, folderPath: `/w/${id}`, registeredAt: "" }) as WorkEntry;

beforeEach(() => {
  showQuickPick.mockReset();
  askText.mockReset();
});

describe("collectEditorCandidates", () => {
  test("この作品の前の編集者を先頭に、ほかの作品の編集者もまとめる（大文字小文字は区別しない）", async () => {
    const sites: Record<string, EditingSite> = {
      a: { formerEditorLogin: "kmizu" },
      b: { editorLogin: "KMizu" },
      c: { editorLogin: "@sato-1", formerEditorLogin: "bad name" },
    };
    const found = await collectEditorCandidates(
      work("a", "星の話"),
      [work("b", "雲の話"), work("a", "星の話"), work("c", "海の話")],
      async (one) => sites[one.id] ?? {}
    );
    expect(found).toEqual([
      { login: "kmizu", workTitles: ["星の話", "雲の話"] },
      { login: "sato-1", workTitles: ["海の話"] },
    ]);
  });

  test("記録が読めない作品は飛ばす", async () => {
    const found = await collectEditorCandidates(work("a", "星"), [work("a", "星")], async () => {
      throw new Error("読めない");
    });
    expect(found).toEqual([]);
  });
});

describe("askEditorLogin", () => {
  const candidates = [{ login: "kmizu", workTitles: ["星の話"] }];
  type Row = { label: string; login?: string; choice?: string };

  test("候補を選べばその名前（入力欄は出さない）", async () => {
    showQuickPick.mockImplementation(async (rows: Row[]) => rows.find((row) => row.login));
    expect(await askEditorLogin({}, candidates)).toBe("kmizu");
    expect(askText).not.toHaveBeenCalled();
  });

  test("［あとで招く］は空、［ほかの人の名前を入力する］は入力欄、閉じれば undefined", async () => {
    showQuickPick.mockImplementation(async (rows: Row[]) => rows.find((row) => row.choice === "later"));
    expect(await askEditorLogin({}, candidates)).toBe("");
    showQuickPick.mockImplementation(async (rows: Row[]) => rows.find((row) => row.choice === "type"));
    askText.mockResolvedValue("@newone");
    expect(await askEditorLogin({}, candidates)).toBe("newone");
    showQuickPick.mockResolvedValue(undefined);
    expect(await askEditorLogin({}, candidates)).toBeUndefined();
  });

  test("候補が無ければ、これまでどおり前の編集者の名前を初めの値に入れた入力欄", async () => {
    askText.mockResolvedValue("kmizu");
    expect(await askEditorLogin({ formerEditorLogin: "kmizu" })).toBe("kmizu");
    expect(showQuickPick).not.toHaveBeenCalled();
    expect((askText.mock.calls[0][0] as { value?: string }).value).toBe("kmizu");
  });
});

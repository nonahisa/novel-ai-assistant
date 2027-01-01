import { beforeEach, describe, expect, test, vi } from "vitest";
import { commands, window, workspace, FileSystemError } from "../support/vscodeStub";
import { showEditorProposals } from "../../../src/features/reviewProposals";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

/**
 * 編集者の提案の台帳を読めないとき（2026-12-24 の点検）。直す前は「未決の提案はありません」と言い、
 * 届いている提案に作者が気づけなかった。並べるだけの読みは「読めなければ空」のままでよいが、
 * **「無い」と言い切る所は、無いと分かったときだけ言う**（`core/ledgerRead.ts`）。
 */

const work: WorkEntry = {
  id: "w1",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-12-24T00:00:00.000Z",
};
let told: string[];
let failure: Error;
const notShared = { receive: async () => ({ kind: "notShared" as const }) };

beforeEach(() => {
  told = [];
  const record = async (message: string): Promise<undefined> => {
    told.push(message);
    return undefined;
  };
  Object.assign(window, { showInformationMessage: record, showWarningMessage: record, showErrorMessage: record });
  Object.assign(commands, { executeCommand: vi.fn(async () => undefined) });
  workspace.fs = {
    readFile: async () => {
      throw failure;
    },
    stat: async () => {
      throw new FileSystemError("無い", "FileNotFound");
    },
    createDirectory: async () => undefined,
    writeFile: async () => undefined,
  } as unknown as typeof workspace.fs;
});

describe("編集者の提案一覧", () => {
  test("台帳を読めなければ、「未決の提案はありません」と言わない", async () => {
    failure = new FileSystemError("つかまれています", "Unavailable");
    await showEditorProposals(work, notShared);
    expect(told.join("\n")).not.toContain("未決の提案はありません");
    expect(told.join("\n")).toContain("編集者の提案を読み込めませんでした");
    expect(commands.executeCommand).not.toHaveBeenCalled();
  });

  test("台帳が無ければ、今までどおり「未決の提案はありません」", async () => {
    failure = new FileSystemError("無い", "FileNotFound");
    await showEditorProposals(work, notShared);
    expect(told.join("\n")).toContain("未決の提案はありません");
  });
});

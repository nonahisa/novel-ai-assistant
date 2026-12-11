import { describe, expect, test, vi } from "vitest";
import { srcSources } from "../support/srcSources";

/**
 * 未保存の見張りが `document.isDirty` だけを見ていないこと（設計書6.25.9）。
 *
 * 書いている途中に字が入った文書は、拡張機能の側の印だけが下りる。書く前・読み直す前の見張りが
 * それを見ると、まだファイルに無い字を「保存済み」と読んで上書きする。**見るのは
 * `hasUnsavedEdits` だけ**にし、ほかで印を直に読む所は、理由のあるものだけをここへ並べる。
 */
const hoisted = vi.hoisted(() => ({ tabs: [] as unknown[], documents: [] as unknown[] }));
vi.mock("vscode", async () => {
  const stub = await vi.importActual<Record<string, unknown>>("../support/vscodeStub");
  return {
    ...stub,
    window: { tabGroups: { all: [{ tabs: hoisted.tabs }] } },
    workspace: {
      ...(stub.workspace as object),
      textDocuments: hoisted.documents,
      getConfiguration: () => ({ get: (_key: string, value?: unknown) => value }),
      fs: {
        readFile: () => Promise.reject(Object.assign(new Error("FileNotFound"), { code: "FileNotFound" })),
      },
      getConfiguration: () => ({ get: (_key: string, value?: unknown) => value }),
      fs: {
        readFile: () => Promise.reject(Object.assign(new Error("FileNotFound"), { code: "FileNotFound" })),
      },
    },
  };
});

import * as vscode from "vscode";
import { CharacterStore } from "../../../src/core/characterStore";
import { createAbilityStore } from "../../../src/core/abilityStore";
import type { WorkEntry } from "../../../src/models/types";

/** 印を直に読んでよい所と、その数・理由 */
const ALLOWED: Record<string, number> = {
  // タブの印と合わせて見る、ただ1つの所（文書の印とタブの印）
  "core/documentDirty.ts": 2,
  // 文書を知らない部品。呼ぶ側が決めた値を受け取る
  "core/manuscriptSave.ts": 4,
  "core/syncPresave.ts": 1,
  // 保存を頼んで通ったあとの確かめ。このあとの書き込みは `hasUnsavedEdits` の見張りをもう一度通る
  "extension.ts": 1,
  "features/manuscriptImport.ts": 1,
  "features/manuscriptBackupImport.ts": 1,
  // 原稿エディターが自分の書き込みを追う所（印の上がり下がりそのものを見る）
  "features/manuscriptEditor.ts": 4,
};

test("`isDirty` を直に読む所は、決めた所だけ", () => {
  const found: Record<string, number> = {};
  for (const { file: relative, body: text } of srcSources()) {
    if (relative.startsWith("test/")) continue;
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const count = code.match(/\.isDirty\b/g)?.length ?? 0;
    if (count > 0) found[relative] = count;
  }
  expect(found).toEqual(ALLOWED);
});

describe("台帳の保存の見張り", () => {
  const work: WorkEntry = { id: "w", title: "作品", folderPath: "C:/作品", registeredAt: "" };
  test.each([
    ["人物", "characters", () => new CharacterStore(work)],
    ["能力", "abilities", () => createAbilityStore(work)],
  ] as const)("%s：印だけが下りた文書も、未保存に数える", async (_name, folder, make) => {
    const uri = vscode.Uri.file(`C:/作品/設定/${folder}/a.json`);
    hoisted.documents.splice(0, 9, { uri, isDirty: false });
    hoisted.tabs.splice(0, 9, { isDirty: true, input: { uri } });
    expect(await make().dirtyDocumentPaths()).toHaveLength(1);
    hoisted.tabs.splice(0, 9, { isDirty: false, input: { uri } });
    expect(await make().dirtyDocumentPaths()).toHaveLength(0);
  });
});

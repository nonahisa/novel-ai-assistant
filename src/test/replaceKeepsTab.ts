import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { RECOVERY_DIRECTORY_NAME } from "../core/atomicWrite";
import { MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE } from "../core/manuscriptViewTypes";
import { readTextFile, writeTextFilePreservingFormat } from "../core/textFile";
import { reloadOpenDocumentAfterWrite } from "../features/reloadAfterWrite";
import { waitFor } from "./manuscriptTyping";

/**
 * 開いている原稿を、1回の名前の変更で入れ替えても、**タブと未保存の印がおかしくならない**こと
 * （設計書5.4。2026-12-23）。
 *
 * 前に、VS Code の `rename` で控えへ退避したとき、開いているタブが控えのファイルへ付いていき、
 * 本文と無関係なファイルを指したまま残った（2026-08-12）。いまの入れ替えは Node の `rename` で、
 * 名前が変わるのは一時ファイルのほうだが、VS Code がどう受け取るかは本物でしか確かめられない。
 *
 * 書き込み → 読み直し（製品と同じ道）→ 作者が打って保存、を続けてくり返す。入れ替えのあとの保存が
 * 「ファイルの内容が新しくなっています」で断られないことも、ここで見る。
 */

const ROUNDS = 4;
const BEFORE = "一行目の文。\n二行目の文。\n";

type EpisodeTab = { uri: vscode.Uri; tab: vscode.Tab };

function fileTabs(): EpisodeTab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .flatMap((tab) =>
      tab.input instanceof vscode.TabInputText || tab.input instanceof vscode.TabInputCustom
        ? [{ uri: tab.input.uri, tab }]
        : []
    );
}

async function check(open: (uri: vscode.Uri) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "novelai-tab-"));
  const filePath = path.join(root, "本文", "001_入れ替え.txt");
  await fs.mkdir(path.dirname(filePath));
  await fs.writeFile(filePath, BEFORE, "utf8");
  const uri = vscode.Uri.file(filePath);
  const read = async (): Promise<string> => (await fs.readFile(filePath, "utf8")).replace(/\r\n/g, "\n");
  try {
    await open(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    const shown = (): string => document.getText().replace(/\r\n/g, "\n");
    let expected = BEFORE;

    for (let round = 1; round <= ROUNDS; round += 1) {
      const disk = await readTextFile(filePath);
      expected = expected.replace(/^/, `直し${round}。`);
      const written = await writeTextFilePreservingFormat(filePath, expected, disk, disk.hash);
      assert.ok(written.ok, `${round}回目：書けませんでした（${written.ok ? "" : `${written.reason} ${written.detail ?? ""}`}）`);
      await reloadOpenDocumentAfterWrite(filePath);
      await waitFor(() => (shown() === expected ? true : undefined), `${round}回目：開いている原稿が、書いた本文になる`);

      const tabs = fileTabs();
      const mine = tabs.filter((item) => item.uri.toString() === uri.toString());
      assert.equal(mine.length, 1, `${round}回目：原稿のタブが1枚でない（${tabs.map((item) => item.uri.fsPath).join("、")}）`);
      assert.deepEqual(
        tabs.filter((item) => item.uri.fsPath.includes(RECOVERY_DIRECTORY_NAME) || item.uri.fsPath.endsWith(".tmp")).map((item) => item.uri.fsPath),
        [],
        `${round}回目：控えか一時ファイルのタブがあります`
      );
      assert.deepEqual(
        { 文書: document.isDirty, タブ: mine[0].tab.isDirty, 閉じた: document.isClosed },
        { 文書: false, タブ: false, 閉じた: false },
        `${round}回目：書いた直後の印がおかしい`
      );

      // 作者がそのまま打って保存する
      const typed = new vscode.WorkspaceEdit();
      typed.insert(uri, new vscode.Position(0, 0), `打鍵${round}。`);
      assert.ok(await vscode.workspace.applyEdit(typed), `${round}回目：打てませんでした`);
      expected = `打鍵${round}。${expected}`;
      assert.equal(document.isDirty, true, `${round}回目：打ったのに未保存の印が付きません`);
      assert.equal(await document.save(), true, `${round}回目：入れ替えのあとの保存が断られました`);
      assert.equal(await read(), expected, `${round}回目：保存した中身が違います`);
    }
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runReplaceKeepsTabChecks(
  runCase: (name: string, test: () => Promise<void>) => Promise<void>
): Promise<void> {
  await runCase("素のエディターで開いた原稿を入れ替えても、タブ・未保存の印・保存がおかしくならない", () =>
    check(async (uri) => {
      await vscode.window.showTextDocument(uri, { preview: false });
    })
  );
  await runCase("原稿エディターで開いた原稿を入れ替えても、タブ・未保存の印・保存がおかしくならない", () =>
    check(async (uri) => {
      await vscode.commands.executeCommand("vscode.openWith", uri, MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE);
    })
  );
}

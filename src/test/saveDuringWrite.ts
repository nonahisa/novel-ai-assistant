import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { settleLogWrites, useLogFile } from "../core/logger";
import { ManuscriptEditorProvider } from "../features/manuscriptEditor";
import { ackOf, fakeDeps, fakePanel, waitFor } from "./manuscriptTyping";

/**
 * **書き込みの途中で字が入ったあとの［保存］が、保存していないのに「保存しました」と
 * 言わないこと**（設計書6.25.9）。
 *
 * 2026-12-11 の画面の自動テストの全件で1回だけ、操作ログに「［保存］で保存しました」と
 * 出たのに、ファイルは元のままで、タブに未保存の印（●）が残った。VS Code の作りはこうなっている：
 *
 * - Ctrl+S は VS Code 本体の保存も走らせる。本体の保存は**未変更でもファイルへ書く**
 * - 書いている途中に字が入ると、本体の文書は未保存のまま残る（●）。書いたのは古い本文
 * - ところが書き終わりの知らせは、拡張機能の側の `document.isDirty` を**無条件で false にする**
 *
 * 実物では数ミリ秒の重なりなので、たまにしか起きない。書き込みを止めておける置き場を作って、
 * 毎回同じ重なりにする。画面には、単体テストでは写せない VS Code 本体の動きごと通す。
 */

const SCHEME = "novelai-slow-save";
const BEFORE = "一行目の文。\n";
const AFTER = "一行目の文。書いている途中に打った字\n";

/** 1ファイルだけの置き場。`hold()` のあいだ、書き込みを途中で止めておける */
class HoldableFile implements vscode.FileSystemProvider {
  private content = Buffer.from(BEFORE, "utf8");
  private mtime = Date.now();
  private gate: Promise<void> | undefined;
  private open: (() => void) | undefined;
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  /** 書き込みが始まった回数 */
  writesStarted = 0;

  hold(): void {
    this.gate = new Promise((resolve) => (this.open = resolve));
  }
  release(): void {
    this.open?.();
    this.gate = undefined;
    this.open = undefined;
  }
  text(): string {
    return this.content.toString("utf8");
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }
  stat(uri: vscode.Uri): vscode.FileStat {
    if (uri.path === "/本文" || uri.path === "/") {
      return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    }
    if (!uri.path.endsWith("/001.txt")) throw vscode.FileSystemError.FileNotFound(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: this.mtime, size: this.content.length };
  }
  readDirectory(): [string, vscode.FileType][] {
    return [["001.txt", vscode.FileType.File]];
  }
  readFile(uri: vscode.Uri): Uint8Array {
    if (!uri.path.endsWith("/001.txt")) throw vscode.FileSystemError.FileNotFound(uri);
    return this.content;
  }
  async writeFile(_uri: vscode.Uri, content: Uint8Array): Promise<void> {
    this.writesStarted += 1;
    if (this.gate) await this.gate;
    this.content = Buffer.from(content);
    this.mtime = Math.max(Date.now(), this.mtime + 1);
  }
  createDirectory(): void {}
  delete(): void {}
  rename(): void {}
}

interface SaveResultMessage {
  type: "saveResult";
  seq: number;
  ok: boolean;
  reason?: string;
}

export async function checkSaveAfterEditDuringWrite(): Promise<void> {
  const store = new HoldableFile();
  const registration = vscode.workspace.registerFileSystemProvider(SCHEME, store, {
    isCaseSensitive: true,
  });
  const view = fakePanel();
  try {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: "/本文/001.txt" });
    const document = await vscode.workspace.openTextDocument(uri);
    // 本体の保存（Ctrl+S と同じ命令）は、前に出ているエディターの文書を書く
    await vscode.window.showTextDocument(document);
    await new ManuscriptEditorProvider(fakeDeps()).resolveCustomTextEditor(
      document,
      view.panel,
      new vscode.CancellationTokenSource().token
    );
    await view.receive({ type: "ready" });

    // ① 本体の保存が、打った字の入る前の本文を書き始める
    let savedEvents = 0;
    const watching = vscode.workspace.onDidSaveTextDocument((saved) => {
      if (saved.uri.toString() === uri.toString()) savedEvents += 1;
    });
    store.hold();
    const nativeSave = vscode.commands.executeCommand("workbench.action.files.save");
    await waitFor(() => (store.writesStarted > 0 ? true : undefined), "本体の保存の書き込み");

    // ② 書いている途中に、打った字の便が届いて文書へ入る
    await view.receive({ type: "edit", text: AFTER, seq: 1 });
    const ack = await waitFor(() => ackOf(view.posted, 1), "「入った」");
    assert.equal(ack.ok, true, "打った字が文書へ入っていません");

    // ③ 書き終わる。ファイルは古い本文のまま
    store.release();
    await nativeSave;
    await waitFor(() => (savedEvents > 0 ? true : undefined), "書き終わりの知らせ");
    watching.dispose();
    assert.equal(store.text(), BEFORE, "試験の重なりが作れていません（打った字がもう書かれている）");
    assert.equal(document.getText().replace(/\r\n/g, "\n"), AFTER);
    // ここが食い違いの本体。true になったら VS Code が作りを直したということで、この試験は何も見張らない
    assert.equal(
      document.isDirty,
      false,
      `VS Code ${vscode.version} では、書き終わりの知らせで未保存の印が下りません（この試験の前提が変わった）`
    );

    // ④ 画面の［保存］（Ctrl+S でも同じ用件が届く）
    await view.receive({ type: "saveRequest", seq: 1 });
    const result = await waitFor(
      () =>
        view.posted.find(
          (message) => (message as Partial<SaveResultMessage>)?.type === "saveResult"
        ) as SaveResultMessage | undefined,
      "保存の結果"
    );
    assert.deepEqual(
      { 返事: result.ok ? "保存しました" : `保存できませんでした：${result.reason}`, ファイル: store.text() },
      { 返事: "保存しました", ファイル: AFTER },
      "［保存］の返事とファイルの中身が食い違っています"
    );
  } finally {
    store.release();
    view.close();
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    registration.dispose();
    useLogFile(undefined);
    await settleLogWrites();
  }
}

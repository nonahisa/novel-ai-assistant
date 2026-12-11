import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { settleLogWrites, useLogFile } from "../core/logger";
import { fromUri } from "../core/paths";
import { hasUnsavedChanges, readTextFile, writeTextFilePreservingFormat } from "../core/textFile";
import { ManuscriptEditorProvider } from "../features/manuscriptEditor";
import { reloadOpenDocumentAfterWrite } from "../features/reloadAfterWrite";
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
const EPISODE_PATH = "/本文/001.txt";
const BEFORE = "一行目の文。\n";
const AFTER = "一行目の文。書いている途中に打った字\n";

/** 使い捨ての置き場。`hold()` のあいだ、書き込みを途中で止めておける */
class HoldableFile implements vscode.FileSystemProvider {
  /** ほかの道（回復先の控えなど）も置けるように、道ごとに持つ */
  private readonly files = new Map<string, Buffer>([[EPISODE_PATH, Buffer.from(BEFORE, "utf8")]]);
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
    return (this.files.get(EPISODE_PATH) ?? Buffer.alloc(0)).toString("utf8");
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }
  stat(uri: vscode.Uri): vscode.FileStat {
    const file = this.files.get(uri.path);
    if (file) return { type: vscode.FileType.File, ctime: 0, mtime: this.mtime, size: file.length };
    const inside = [...this.files.keys()].some((name) => name.startsWith(`${uri.path.replace(/\/$/, "")}/`));
    if (!inside) throw vscode.FileSystemError.FileNotFound(uri);
    return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
  }
  readDirectory(uri: vscode.Uri): [string, vscode.FileType][] {
    const head = `${uri.path.replace(/\/$/, "")}/`;
    return [...this.files.keys()]
      .filter((name) => name.startsWith(head) && !name.slice(head.length).includes("/"))
      .map((name) => [name.slice(head.length), vscode.FileType.File]);
  }
  readFile(uri: vscode.Uri): Uint8Array {
    const file = this.files.get(uri.path);
    if (!file) throw vscode.FileSystemError.FileNotFound(uri);
    return file;
  }
  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    this.writesStarted += 1;
    if (this.gate) await this.gate;
    this.files.set(uri.path, Buffer.from(content));
    this.mtime = Math.max(Date.now(), this.mtime + 1);
  }
  createDirectory(): void {}
  delete(uri: vscode.Uri): void {
    this.files.delete(uri.path);
  }
  rename(from: vscode.Uri, to: vscode.Uri): void {
    const file = this.files.get(from.path);
    if (!file) throw vscode.FileSystemError.FileNotFound(from);
    this.files.delete(from.path);
    this.files.set(to.path, file);
  }
}

interface SaveResultMessage {
  type: "saveResult";
  seq: number;
  ok: boolean;
  reason?: string;
}

type StaleScene = {
  store: HoldableFile;
  view: ReturnType<typeof fakePanel>;
  document: vscode.TextDocument;
};

/**
 * 本体は未保存（●）のまま、拡張機能の側の印だけが下りた原稿を作り、そこで `then` を走らせる
 * （本体の保存の書き込みの途中に、原稿エディターで打った字を入れる）。
 */
async function withStaleMark(then: (scene: StaleScene) => Promise<void>): Promise<void> {
  const store = new HoldableFile();
  const registration = vscode.workspace.registerFileSystemProvider(SCHEME, store, {
    isCaseSensitive: true,
  });
  const view = fakePanel();
  try {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: EPISODE_PATH });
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

    await then({ store, view, document });
  } finally {
    store.release();
    view.close();
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    registration.dispose();
    useLogFile(undefined);
    await settleLogWrites();
  }
}

/** 画面の［保存］（Ctrl+S でも同じ用件が届く）の返事と、ファイルの中身が合うこと */
export async function checkSaveAfterEditDuringWrite(): Promise<void> {
  await withStaleMark(async ({ store, view }) => {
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
  });
}

/**
 * 同じ原稿で［適用］の道（本文への書き込みと、そのあとの読み直し）が、まだファイルに無い字を
 * 捨てないこと（1.17.3）。どちらも「未保存は無い」ときだけ進む作りなので、印だけを見ると進む。
 */
export async function checkApplyKeepsEditDuringWrite(): Promise<void> {
  await withStaleMark(async ({ store, document }) => {
    const filePath = fromUri(document.uri);

    await reloadOpenDocumentAfterWrite(filePath);
    const afterReload = document.getText().replace(/\r\n/g, "\n");

    const disk = await readTextFile(filePath);
    const written = await writeTextFilePreservingFormat(
      filePath,
      disk.text.replace("一行目", "１行目"),
      disk,
      disk.hash
    );
    assert.deepEqual(
      { 読み直したあとの原稿: afterReload, 書き込み: written.ok ? "書いた" : written.reason, ファイル: store.text() },
      { 読み直したあとの原稿: AFTER, 書き込み: "unsaved_changes", ファイル: BEFORE },
      "まだ保存していない字のある原稿を、保存済みとみなしています"
    );

    // 保存し終えたら、すぐ書けること（タブの印が遅れて残り、書けないままにならない）
    assert.equal(await document.save(), true, "保存できませんでした");
    assert.equal(store.text(), AFTER);
    assert.equal(hasUnsavedChanges(filePath), false, "保存した直後なのに、未保存とみなしています");
  });
}

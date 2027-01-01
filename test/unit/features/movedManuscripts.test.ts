import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, Uri, window, workspace } from "../support/vscodeStub";
import { tellTwoFiles } from "../../../src/features/oldNameWatch";
import { forgetMovedManuscript, noteManuscriptMoved, watchMovedManuscriptSaves } from "../../../src/features/movedManuscripts";

/**
 * 名前や話数を変えたあと、前の名前で開いたままの画面で保存したら、2つになったことと、どちらに入ったかを知らせる（受付 T0107）。保存は止めない。
 */
const at = (name: string): string => `C:/作品/本文/${name}`;
const OLD = at("第2話_つづき.txt");
const NEW = at("第3話_つづき.txt");

let files: Set<string>;
let unreadable: Set<string>;
const original = { stat: workspace.fs.stat, warn: window.showWarningMessage };
const warnings: string[] = [];
const nameOf = (uri: unknown): string => String((uri as { fsPath: string }).fsPath).replace(/\\/g, "/").split("/").pop()!;
const has = (...names: string[]): void => void (files = new Set(names.map((one) => one.split("/").pop()!)));

beforeEach(() => {
  has();
  unreadable = new Set();
  warnings.length = 0;
  (workspace.fs as { stat: unknown }).stat = async (uri: unknown) => {
    const name = nameOf(uri);
    if (unreadable.has(name)) throw Object.assign(new Error("使用中"), { code: "Unavailable" });
    if (!files.has(name)) throw Object.assign(new Error("無い"), { code: "FileNotFound" });
    return { mtime: 1, size: 1, type: 1, ctime: 1 };
  };
  (window as { showWarningMessage: unknown }).showWarningMessage = async (text: string) => void warnings.push(text);
});
afterEach(() => {
  for (const one of [OLD, NEW, at("第4話_つづき.txt")]) forgetMovedManuscript(one);
  (workspace.fs as { stat: unknown }).stat = original.stat;
  (window as { showWarningMessage: unknown }).showWarningMessage = original.warn;
});

describe("前の名前の画面から保存した", () => {
  const space = workspace as unknown as Record<string, unknown>;
  const before = { will: space.onWillSaveTextDocument, did: space.onDidSaveTextDocument };
  let will: (event: unknown) => void;
  let did: (document: unknown) => void;
  beforeEach(() => {
    space.onWillSaveTextDocument = (listener: typeof will) => ((will = listener), { dispose: () => undefined });
    space.onDidSaveTextDocument = (listener: typeof did) => ((did = listener), { dispose: () => undefined });
    watchMovedManuscriptSaves(() => ({ id: "w", title: "作品", folderPath: "C:/作品" }) as never);
  });
  afterEach(() => {
    space.onWillSaveTextDocument = before.will;
    space.onDidSaveTextDocument = before.did;
  });

  const save = async (filePath: string): Promise<void> => {
    const document = { uri: Uri.file(filePath) };
    const waits: Promise<unknown>[] = [];
    will({ document, waitUntil: (one: Promise<unknown>) => void waits.push(one) });
    await Promise.all(waits);
    files.add(filePath.split("/").pop()!);
    did(document);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  test("前の名前のファイルがまたできたら、1回だけ知らせる。消さない", async () => {
    noteManuscriptMoved(OLD, NEW);
    has(NEW);
    await save(OLD);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("第2話_つづき.txt");
    expect(warnings[0]).toContain("第3話_つづき.txt");
    await save(OLD);
    expect(warnings).toHaveLength(1);
    expect(files).toEqual(new Set(["第2話_つづき.txt", "第3話_つづき.txt"]));
  });

  test("2つあることを先に、続けて、いま保存した内容がどちらに入ったかを言う", async () => {
    noteManuscriptMoved(OLD, NEW);
    has(NEW);
    await save(OLD);
    expect(warnings[0]).toMatch(/^同じ話が2つのファイルにあります。いま保存した内容は、前の名前の「第2話_つづき\.txt」に入りました。/u);
  });

  test("Ctrl+S で保存が2回続いても（製品と VS Code）、知らせは1回出る", async () => {
    noteManuscriptMoved(OLD, NEW);
    has(NEW);
    const document = { uri: Uri.file(OLD) };
    const ask = async (): Promise<void> => {
      const waits: Promise<unknown>[] = [];
      will({ document, waitUntil: (one: Promise<unknown>) => void waits.push(one) });
      await Promise.all(waits);
    };
    await ask();
    files.add("第2話_つづき.txt");
    // 2回目の保存の前の知らせが、1回目の書き終わりの知らせより先に来る
    await ask();
    did(document);
    did(document);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnings).toHaveLength(1);
  });

  test.each([
    ["新しい名前のほうが無い", () => noteManuscriptMoved(OLD, NEW), []],
    ["名前を元へ戻した", () => (noteManuscriptMoved(OLD, NEW), noteManuscriptMoved(NEW, OLD)), [NEW]],
    ["前の名前で新しい話を作った", () => (noteManuscriptMoved(OLD, NEW), forgetMovedManuscript(OLD)), [NEW]],
  ])("何も言わない：%s", async (_name, arrange, existing) => {
    arrange();
    has(...existing);
    await save(OLD);
    expect(warnings).toEqual([]);
  });

  test("続けて名前が変わっていれば、いまの名前を言う", async () => {
    noteManuscriptMoved(OLD, NEW);
    noteManuscriptMoved(NEW, at("第4話_つづき.txt"));
    has(at("第4話_つづき.txt"));
    await save(OLD);
    expect(warnings[0]).toContain("第4話_つづき.txt");
  });

  test("ふつうの保存と、前の名前に別の話が在るときは、何も言わない", async () => {
    has(OLD, NEW);
    await save(NEW);
    noteManuscriptMoved(OLD, NEW);
    await save(OLD);
    expect(warnings).toEqual([]);
  });
});

test("名前を変える道は、どれも変わったことを控える", async () => {
  const { readFileSync } = await import("node:fs");
  const source = (name: string): string => readFileSync(`src/features/${name}.ts`, "utf8");
  expect(source("episodeRenumberShared")).toContain("noteManuscriptMoved(from, to);");
  for (const name of ["episodeCopy", "markdownConvert"]) {
    // 新しい名前を渡さない呼び方が残ると、その道だけ守りが外れる
    expect(source(name)).not.toMatch(/closeRenamedManuscript\([^,()]*\);/u);
  }
});

test("［2つの比較］を押すと、前の名前と新しい名前のファイルを並べて開く", async () => {
  const ran: unknown[][] = [];
  const run = commands.executeCommand;
  (commands as { executeCommand: unknown }).executeCommand = async (...args: unknown[]) => void ran.push(args);
  (window as { showWarningMessage: unknown }).showWarningMessage = async (_text: string, button: string) => button;
  try {
    has(OLD, NEW);
    await tellTwoFiles({ id: "w", title: "作品", folderPath: "C:/作品" } as never, OLD, NEW, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ran.map(([name, left, right]) => [name, nameOf(left), nameOf(right)])).toEqual([["vscode.diff", "第2話_つづき.txt", "第3話_つづき.txt"]]);
  } finally {
    (commands as { executeCommand: unknown }).executeCommand = run;
  }
});

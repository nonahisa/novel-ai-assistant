import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { runSaveRequest } from "../../../src/core/manuscriptSave";
import {
  forgetMovedManuscript,
  movedSaveProblem,
  noteManuscriptMoved,
  watchMovedManuscriptSaves,
} from "../../../src/features/movedManuscripts";

/**
 * 名前や話数を変えたあと、前の名前で開いたままの画面で保存しても、同じ話のファイルを2つにしない（受付 T0107）。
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

describe("画面の［保存］", () => {
  test("前の名前のファイルが無く、新しい名前に在れば、保存を頼まずに新しい名前を知らせる", async () => {
    noteManuscriptMoved(OLD, NEW);
    has(NEW);
    const save = vi.fn(async () => true);
    const result = await runSaveRequest(1, {
      waitApplied: async () => "applied",
      blocked: () => movedSaveProblem(OLD),
      isDirty: () => true,
      save,
      text: () => "打った字",
      chars: (text) => text.length,
      savedCount: () => 0,
      savedOnDisk: async () => false,
    });
    expect(save).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, moved: true });
    expect(result.reason).toContain("第3話_つづき.txt");
  });

  test("続けて変わっていれば、いまの名前を言う", async () => {
    noteManuscriptMoved(OLD, NEW);
    noteManuscriptMoved(NEW, at("第4話_つづき.txt"));
    has(at("第4話_つづき.txt"));
    expect(await movedSaveProblem(OLD)).toContain("第4話_つづき.txt");
    expect(await movedSaveProblem(NEW)).toContain("第4話_つづき.txt");
  });

  test.each([
    ["名前を変えていない", () => has(NEW)],
    ["前の名前に、いまもファイルが在る", () => (noteManuscriptMoved(OLD, NEW), has(OLD, NEW))],
    ["新しい名前のほうが無い（画面の字が唯一の原稿かもしれない）", () => (noteManuscriptMoved(OLD, NEW), has())],
    ["新しい名前を確かめられない", () => (noteManuscriptMoved(OLD, NEW), has(), unreadable.add("第3話_つづき.txt"))],
    ["前の名前を確かめられない", () => (noteManuscriptMoved(OLD, NEW), has(NEW), unreadable.add("第2話_つづき.txt"))],
    ["名前を元へ戻した", () => (noteManuscriptMoved(OLD, NEW), noteManuscriptMoved(NEW, OLD), has(NEW))],
    ["前の名前で新しい話を作った", () => (noteManuscriptMoved(OLD, NEW), forgetMovedManuscript(OLD), has(NEW))],
  ])("止めない：%s", async (_name, arrange) => {
    arrange();
    expect(await movedSaveProblem(OLD)).toBeUndefined();
  });
});

describe("止められない保存（自動保存など）", () => {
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

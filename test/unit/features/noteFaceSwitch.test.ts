import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, FileType, Uri, window, workspace } from "../support/vscodeStub";
import { realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import { removeTempFolder } from "../support/tempFolder";
import type { WorkEntry } from "../../../src/models/types";
import { MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE } from "../../../src/core/manuscriptViewTypes";

/**
 * ［表示］の「note の画面で書く」で `.txt` を `.md` に替える道（作者の頼み 2026-12-26。設計書6.69）。
 * **本物のディスク**で、字・投稿の記録・章の始まり・年表が新しい名前について来ることと、替えられないときに
 * 元の原稿がそのまま残ることを見る。画面（WebView）だけが作り物。
 */

const face = vi.hoisted(() => ({
  holds: true,
  released: 0,
  prepared: [] as unknown[][],
  moved: [] as unknown[][],
  appearance: [] as string[][],
  closed: [] as string[],
  /** 控えたあと、打つのを止めた所で起こすこと */
  onHold: undefined as undefined | (() => void),
  editor: false,
  lock: undefined as unknown,
  lockError: undefined as Error | undefined,
}));

/** タブの入口を見分ける型（本体の代役には無い） */
const { TabInputCustom } = vi.hoisted(() => ({
  TabInputCustom: class {
    constructor(readonly uri: unknown, readonly viewType: string) {}
  },
}));
vi.mock("vscode", async (original) => ({ ...(await original<Record<string, unknown>>()), TabInputCustom }));
vi.mock("../../../src/features/manuscriptEditor", () => ({
  carryAppearanceToRenamed: (from: string, to: string) => void face.appearance.push([from, to]),
  closeRenamedManuscript: (from: string) => void face.closed.push(from),
  settleOpenManuscripts: async () => [],
  manuscriptRenameFaces: () => ({
    count: 1,
    idleMs: () => Infinity,
    saveIdleMs: () => Infinity,
    hold: async () => {
      face.onHold?.();
      return face.holds;
    },
    block: async () => true,
    prepare: (...args: unknown[]) => void face.prepared.push(args),
    moved: async (...args: unknown[]) => void face.moved.push(args),
    release: () => void (face.released += 1),
  }),
}));
vi.mock("../../../src/features/oldNameWatch", () => ({
  watchOldName: async () => undefined,
  stopOldNameWatch: () => undefined,
  renameCountOf: () => 0,
  tellTwoFiles: async () => undefined,
  timeOf: async (file: string) => (existsSync(file) ? 1 : undefined),
}));
vi.mock("../../../src/core/actorContext", async (original) => ({
  ...(await original<typeof import("../../../src/core/actorContext")>()),
  isEditorMode: () => face.editor,
}));
vi.mock("../../../src/core/fileLockStore", () => ({
  editorLockOf: async () => {
    if (face.lockError) throw face.lockError;
    return face.lock;
  },
}));

const { switchNoteFace } = await import("../../../src/features/noteFaceSwitch");
const { ChapterStore } = await import("../../../src/core/chapterStore");
const { PostingStore } = await import("../../../src/core/postingStore");
const { TimelineStore } = await import("../../../src/core/timelineStore");
const { isPosted } = await import("../../../src/models/posting");
const { readNoteWork } = await import("../../../src/core/noteWorkStore");

const BODY = "# 朝の題\r\n\r\n｜珈琲《コーヒー》と《《朝》》。\r\n// 付箋のメモ\r\n";
let root: string;
let work: WorkEntry;
let hooks: RealDiskHooks;
let asked: string[];
let warned: string[];
let ran: unknown[][];
let answers: Array<string | undefined>;
const saved = { ...window };

/** `placed`：本文フォルダーに置く／作品フォルダーの直下に置く、の2つの置き場 */
function seed(placed: string, text: string = BODY): string {
  mkdirSync(join(root, ".aiwriter"), { recursive: true });
  mkdirSync(join(root, placed), { recursive: true });
  writeFileSync(
    join(root, ".aiwriter", "config.json"),
    JSON.stringify({ schemaVersion: "0.1", workTitle: "日々", manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z", 知らない欄: 1 })
  );
  const file = join(root, placed, "2026-12-26.txt");
  writeFileSync(file, text);
  return file;
}

async function seedLedgers(rel: string): Promise<void> {
  const posting = new PostingStore(work);
  await posting.save({
    ...(await posting.load()),
    posts: [{ episodePath: rel, site: "note", postedAt: "2026-12-26T00:00:00.000Z", siteEpisodeId: "n123" }],
  } as Parameters<typeof posting.save>[0]);
  const chapters = new ChapterStore(work);
  await chapters.save({ ...(await chapters.load()), chapters: [{ name: "十二月", startEpisodePath: rel }] });
  const timeline = new TimelineStore(work);
  await timeline.save({
    ...(await timeline.load()),
    lines: [{ id: "ln_001", label: "本編", kind: "main", canonical: true, branchFrom: null, note: "" }],
    timepoints: [{ id: "tp_001", lineId: "ln_001", label: "朝", absolute: null, note: "" }],
    episodes: [{ filePath: rel, timepointId: "tp_001", note: "" }],
  });
}

const run = (file: string, quiet: () => boolean = () => true) =>
  switchNoteFace(file, true, { workOf: () => work, quiet, refresh: () => undefined, markChanged: () => undefined });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "novelai-noteface-"));
  work = { id: "w1", title: "日々", folderPath: root, registeredAt: "" };
  hooks = {};
  asked = [];
  warned = [];
  ran = [];
  answers = [];
  Object.assign(face, { holds: true, released: 0, prepared: [], moved: [], appearance: [], closed: [], onHold: undefined, editor: false, lock: undefined, lockError: undefined });
  workspace.fs = {
    ...realDiskFs(hooks),
    readDirectory: async (uri: { fsPath: string }) =>
      (await nodeFs.readdir(uri.fsPath, { withFileTypes: true })).map(
        (one) => [one.name, one.isDirectory() ? FileType.Directory : FileType.File] as [string, number]
      ),
  } as unknown as typeof workspace.fs;
  workspace.textDocuments = [];
  const ask = async (text: string, options?: unknown) => {
    if (typeof options !== "object" || !(options as { modal?: boolean } | undefined)?.modal) {
      warned.push(text);
      return undefined;
    }
    asked.push(`${text}\n${(options as { detail?: string }).detail ?? ""}`);
    return answers.shift();
  };
  window.showWarningMessage = ask as unknown as typeof window.showWarningMessage;
  window.showInformationMessage = ask as unknown as typeof window.showInformationMessage;
  window.showErrorMessage = ask as unknown as typeof window.showErrorMessage;
  commands.executeCommand = (async (...args: unknown[]) => void ran.push(args)) as typeof commands.executeCommand;
});
afterEach(() => {
  Object.assign(window, saved);
  removeTempFolder(root);
});

describe.each(["本文", "."])("置き場「%s」の .txt を替える", (placed) => {
  const rel = (name: string) => (placed === "." ? name : `${placed}/${name}`);

  test("字は1バイトも変わらず、投稿の記録・章・年表・設定・見た目がついて来る", async () => {
    const file = seed(placed);
    const target = file.replace(/\.txt$/u, ".md");
    await seedLedgers(rel("2026-12-26.txt"));
    const before = readFileSync(file);
    answers = ["替えて開く"];

    await run(file);

    expect(existsSync(file)).toBe(false);
    expect(readFileSync(target).equals(before)).toBe(true);
    const posting = await new PostingStore(work).load();
    expect(isPosted(posting, rel("2026-12-26.md"), "note")).toBe(true);
    expect(posting.posts[0].siteEpisodeId).toBe("n123");
    expect((await new ChapterStore(work).load()).chapters[0].startEpisodePath).toBe(rel("2026-12-26.md"));
    expect((await new TimelineStore(work).load()).episodes[0].filePath).toBe(rel("2026-12-26.md"));
    expect(face.appearance).toEqual([[file, target]]);
    expect(face.closed).toEqual([file]);
    // 原稿（note）の入口で開き直す
    expect(face.moved).toEqual([[target, MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE]]);
    // 元の本文は控えに残る
    const recovery = join(root, placed, ".novelai-recovery");
    expect(readdirSync(recovery).some((name) => readFileSync(join(recovery, name)).equals(before))).toBe(true);
    // 印を覚え、知らない欄は残す
    expect(await readNoteWork(work)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, ".aiwriter", "config.json"), "utf8"))).toMatchObject({ 知らない欄: 1, manuscriptDir: "本文" });
    // 記法が残ることは、替える前に知らせる
    expect(asked[0]).toContain("ルビ・傍点の記号（2か所）");
  });

  test("名前の変更が途中で失敗したら、元の原稿も記録もそのまま", async () => {
    const file = seed(placed);
    await seedLedgers(rel("2026-12-26.txt"));
    const before = readFileSync(file);
    answers = ["替えて開く"];
    hooks.rename = (from) => {
      // ドライブの字は小文字で来ることがある
      if (from.endsWith("2026-12-26.txt")) throw new Error("掴まれています");
    };

    await run(file);

    expect(readFileSync(file).equals(before)).toBe(true);
    expect(existsSync(file.replace(/\.txt$/u, ".md"))).toBe(false);
    expect(isPosted(await new PostingStore(work).load(), rel("2026-12-26.txt"), "note")).toBe(true);
    expect(face.moved).toEqual([]);
    // 打てるように戻す
    expect(face.released).toBe(1);
    expect(warned.join()).toContain("元のファイルはそのままです");
    // 替えていないので、作品の記録もしない
    expect(asked).toHaveLength(1);
    expect(await readNoteWork(work)).toBeUndefined();
  });
});

describe("替えない話", () => {
  const untouched = (file: string, before: Buffer) => {
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(face.moved).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(asked).toEqual([]);
  };

  test("同じ名前の .md がある：どちらにも触らず、わけを言う", async () => {
    const file = seed("本文");
    const other = file.replace(/\.txt$/u, ".md");
    writeFileSync(other, "別の記事");
    await run(file);
    untouched(file, Buffer.from(BODY));
    expect(readFileSync(other, "utf8")).toBe("別の記事");
    expect(warned[0]).toContain("同じ名前のファイル「2026-12-26.md」");
  });

  test.each([
    ["編集者モード", () => void (face.editor = true), "編集者"],
    ["校閲中", () => void (face.lock = { id: "x" }), "校閲しています"],
    ["校閲中かを見られない", () => void (face.lockError = new Error("読めない")), "確かめられませんでした"],
  ])("%s", async (_name, arrange, reason) => {
    const file = seed("本文");
    arrange();
    await run(file);
    untouched(file, Buffer.from(BODY));
    expect(warned[0]).toContain(reason);
  });

  test("競合の印が残っている", async () => {
    const text = "<<<<<<< HEAD\nあ\n=======\nい\n>>>>>>> x\n";
    const file = seed("本文", text);
    await run(file);
    untouched(file, Buffer.from(text));
    expect(warned[0]).toContain("どちらの文を残すか");
  });

  test("確かめの窓を閉じたら、何もしない", async () => {
    const file = seed("本文");
    answers = [undefined];
    await run(file);
    expect(readFileSync(file, "utf8")).toBe(BODY);
    expect(existsSync(join(root, "本文", ".novelai-recovery"))).toBe(false);
    expect(warned).toEqual([]);
  });

  test("保存できない打ちかけがあれば、替えない", async () => {
    const file = seed("本文");
    workspace.textDocuments = [
      { uri: Uri.file(file), isDirty: true, isClosed: false, getText: () => `${BODY}打ちかけ`, save: async () => false },
    ] as unknown as typeof workspace.textDocuments;
    answers = ["替えて開く"];
    await run(file);
    expect(readFileSync(file, "utf8")).toBe(BODY);
    expect(face.moved).toEqual([]);
    expect(warned[0]).toContain("保存できませんでした");
  });
});

test("確かめの文：ルビの記号のある話でだけ、ふつうの画面へ戻しても記号のままだと言う", async () => {
  const file = seed("本文");
  answers = [undefined, undefined];
  await run(file);
  writeFileSync(file, "記号の無い記事です。\n");
  await run(file);
  expect(asked[0]).toContain("ふつうの原稿の画面へ戻しても");
  expect(asked[1]).not.toContain("ふつうの原稿の画面へ戻しても");
});

test("空のファイルは、替えてよいかを訊かない。note の画面を選んだことは、訊かずに記録して知らせる", async () => {
  const file = seed("本文", "");
  await run(file);
  expect(existsSync(file.replace(/\.txt$/u, ".md"))).toBe(true);
  expect(asked).toEqual([]);
  expect(warned).toContain("「日々」は、これから note で開きます。");
  expect(await readNoteWork(work)).toBe(true);
});

test("編集者の側では、作品の記録も知らせもしない", async () => {
  const file = seed("本文").replace(/\.txt$/u, ".md");
  writeFileSync(file, BODY);
  (window as unknown as { tabGroups: unknown }).tabGroups = { all: [], close: async () => true };
  face.editor = true;
  await run(file);
  expect(ran[0].slice(2)).toEqual([MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE, undefined]);
  expect(warned).toEqual([]);
  face.editor = false;
  expect(await readNoteWork(work)).toBeUndefined();
});

test("「ふつうの原稿の画面で書く」は、その場だけ。note の記録は替えない（台帳 D0292）", async () => {
  const file = seed("本文").replace(/\.txt$/u, ".md");
  writeFileSync(file, BODY);
  (window as unknown as { tabGroups: unknown }).tabGroups = { all: [], close: async () => true };
  await run(file);
  ran.length = 0;
  await switchNoteFace(file, false, { workOf: () => work, quiet: () => true, refresh: () => undefined, markChanged: () => undefined });
  expect(ran[0].slice(2)).toEqual(["novelai.manuscriptEditorHorizontal", undefined]);
  expect(await readNoteWork(work)).toBe(true);
});

test("控えたあとに本文が変わったら、控え直してから替える（変わった字も失わない）", async () => {
  const file = seed("本文");
  answers = ["替えて開く"];
  let once = true;
  face.onHold = () => {
    if (once) writeFileSync(file, `${BODY}あとから届いた字`);
    once = false;
  };
  await run(file);
  expect(readFileSync(file.replace(/\.txt$/u, ".md"), "utf8")).toBe(`${BODY}あとから届いた字`);
  const recovery = join(root, "本文", ".novelai-recovery");
  expect(readdirSync(recovery).some((name) => readFileSync(join(recovery, name), "utf8").endsWith("あとから届いた字"))).toBe(true);
});

test(".md の話は、訊かずに入口だけを替える（ファイルに触らない）", async () => {
  const file = seed("本文").replace(/\.txt$/u, ".md");
  writeFileSync(file, BODY);
  const tab = { input: new TabInputCustom(Uri.file(file), "novelai.manuscriptEditorHorizontal"), isActive: true, group: { viewColumn: 2 } };
  const steps: string[] = [];
  (window as unknown as { tabGroups: unknown }).tabGroups = {
    all: [{ tabs: [tab] }],
    close: async (one: unknown) => {
      expect(one).toBe(tab);
      steps.push("close");
      return true;
    },
  };
  commands.executeCommand = (async (...args: unknown[]) => {
    steps.push(String(args[0]));
    ran.push(args);
  }) as typeof commands.executeCommand;
  await run(file);
  // 前の面を閉じてから、同じ列に開く（同じ話の面を2枚にしない）
  expect(steps).toEqual(["close", "vscode.openWith"]);
  expect(ran[0].slice(2)).toEqual([MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE, 2]);
  expect(readFileSync(file, "utf8")).toBe(BODY);
  expect(existsSync(join(root, "本文", ".novelai-recovery"))).toBe(false);
});

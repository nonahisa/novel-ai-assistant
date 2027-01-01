import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { workspace } from "../support/vscodeStub";
import { realDiskFs } from "../support/realDiskFs";
import { removeTempFolder } from "../support/tempFolder";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 原稿を開く画面を、作品ごとに記録する（作者の決定、台帳 D0286・D0289。設計書6.25.5）。本物のディスクで見る。
 */
const mode = vi.hoisted(() => ({ editor: false }));
vi.mock("../../../src/core/actorContext", async (original) => ({
  ...(await original<typeof import("../../../src/core/actorContext")>()),
  isEditorMode: () => mode.editor,
}));

const { readRememberedFace, rememberFace, rememberedFaceOrUnset, restoreFace } = await import("../../../src/core/manuscriptFaceStore");
const { parseManuscriptFace } = await import("../../../src/core/manuscriptFace");
const { readNoteWork, writeNoteWork } = await import("../../../src/core/noteWorkStore");
const { updateWorkConfig } = await import("../../../src/core/workRegistry");

const BASE = { schemaVersion: "0.1", workTitle: "日々", manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z" };
const T1 = new Date("2027-01-01T10:00:00.000Z");
const T2 = new Date("2027-01-01T11:00:00.000Z");
let root: string;
let work: WorkEntry;
const file = (): string => join(root, ".aiwriter", "config.json");
const seed = (extra: Record<string, unknown> = {}): void => writeFileSync(file(), JSON.stringify({ ...BASE, ...extra }));
const fields = (): Record<string, unknown> => JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "novelai-face-"));
  mkdirSync(join(root, ".aiwriter"));
  work = { id: "w1", title: "日々", folderPath: root, registeredAt: "" };
  workspace.fs = realDiskFs({});
  mode.editor = false;
  seed();
});
afterEach(() => removeTempFolder(root));

describe("選んだ画面を書く", () => {
  test("画面と時刻を書き、前のバージョンのための noteArticles も一緒に書く。ほかの欄は残す", async () => {
    seed({ 知らない欄: [1] });
    expect(await readRememberedFace(work)).toBeUndefined();
    await rememberFace(work, "vertical", T1);
    expect(fields()).toEqual({ ...BASE, 知らない欄: [1], manuscriptFace: { face: "vertical", chosenAt: T1.toISOString() }, noteArticles: false });
    await rememberFace(work, "note", T2);
    expect(fields()).toMatchObject({ manuscriptFace: { face: "note", chosenAt: T2.toISOString() }, noteArticles: true });
    expect(await readRememberedFace(work)).toBe("note");
  });

  test("同じ画面を選び直しても、時刻だけを書き換えない", async () => {
    await rememberFace(work, "horizontal", T1);
    const before = readFileSync(file(), "utf8");
    expect(await rememberFace(work, "horizontal", T2)).toEqual({ kind: "same" });
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test("設定ファイルの無い作品・編集者の側では書かない", async () => {
    mode.editor = true;
    const before = readFileSync(file(), "utf8");
    expect(await rememberFace(work, "vertical", T1)).toEqual({ kind: "notKept" });
    expect(readFileSync(file(), "utf8")).toBe(before);
    mode.editor = false;
    const bare: WorkEntry = { ...work, folderPath: join(root, "設定なし") };
    expect(await rememberFace(bare, "vertical", T1)).toEqual({ kind: "notKept" });
  });

  test("壊れた設定は直さずに止める。開くときは、選んでいないものとして開ける", async () => {
    writeFileSync(file(), "{ 壊れた");
    await expect(rememberFace(work, "vertical", T1)).rejects.toThrow();
    expect(readFileSync(file(), "utf8")).toBe("{ 壊れた");
    expect(await rememberedFaceOrUnset(work)).toBeUndefined();
  });

  test("ほかの欄を書いても、選んだ画面は落ちない", async () => {
    await rememberFace(work, "script", T1);
    await updateWorkConfig(work, { kind: "essay" });
    expect(fields()).toMatchObject({ kind: "essay", manuscriptFace: { face: "script" } });
  });
});

describe("前の欄 noteArticles の引き継ぎ", () => {
  test("「はい」は note を選んだものと読み、note を選び直しても書き換えない", async () => {
    seed({ noteArticles: true });
    expect(await readRememberedFace(work)).toBe("note");
    expect(await rememberFace(work, "note", T1)).toEqual({ kind: "same" });
  });

  test("「いいえ」は訊いた印だけで、画面を選んだことにはならない", async () => {
    await writeNoteWork(work, false);
    expect(await readRememberedFace(work)).toBeUndefined();
    expect(await readNoteWork(work)).toBe(false);
    expect(fields()).not.toHaveProperty("manuscriptFace");
  });

  test("前のバージョンのパソコンが後から「はい」にしたら、note で開く", async () => {
    await rememberFace(work, "vertical", T1);
    seed({ ...fields(), noteArticles: true });
    expect(await readRememberedFace(work)).toBe("note");
  });

  test("note 以外を選んだ作品は、note の記事の作品ではない（新規投稿で訊かない）", async () => {
    await rememberFace(work, "vertical", T1);
    expect(await readNoteWork(work)).toBe(false);
    await writeNoteWork(work, true);
    expect(await readRememberedFace(work)).toBe("note");
  });
});

describe("［元に戻す］", () => {
  const change = async (face: "vertical" | "note"): Promise<Parameters<typeof restoreFace>[2]> => {
    const result = await rememberFace(work, face, T1);
    if (result.kind !== "written") throw new Error("書けていない");
    return result.before;
  };

  test("選んでいなかった作品は、選んでいない形へ戻る", async () => {
    const before = await change("vertical");
    expect(await restoreFace(work, "vertical", before, T2)).toBe(true);
    expect(fields()).toEqual(BASE);
  });

  test("前に選んであった画面へ戻すときは、時刻をいまにする（2台の合わせで、取り消した選択に負けない）", async () => {
    await rememberFace(work, "note", new Date("2026-12-31T00:00:00.000Z"));
    const before = await change("vertical");
    await restoreFace(work, "vertical", before, T2);
    expect(fields()).toMatchObject({ manuscriptFace: { face: "note", chosenAt: T2.toISOString() }, noteArticles: true });
  });

  test("前の欄だけで note だった作品は、前の欄へ戻る", async () => {
    seed({ noteArticles: true });
    const before = await change("vertical");
    await restoreFace(work, "vertical", before, T2);
    expect(fields()).toEqual({ ...BASE, noteArticles: true });
  });

  test("そのあとで別の画面に替わっていたら、戻さない", async () => {
    const before = await change("vertical");
    await rememberFace(work, "horizontal", T2);
    expect(await restoreFace(work, "vertical", before)).toBe(false);
    expect(await readRememberedFace(work)).toBe("horizontal");
  });
});

test("知らない画面・形の違う値は、無かったことにする。読めない時刻は空にして画面だけ生かす", () => {
  for (const value of [undefined, null, "vertical", {}, { face: "reader", chosenAt: T1.toISOString() }]) {
    expect(parseManuscriptFace(value)).toBeUndefined();
  }
  expect(parseManuscriptFace({ face: "note", chosenAt: "きのう" })).toEqual({ face: "note", chosenAt: "" });
});

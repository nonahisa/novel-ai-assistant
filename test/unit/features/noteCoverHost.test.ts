import { beforeEach, describe, expect, test, vi } from "vitest";
import { workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, fsPathOf } from "../support/osPath";
import type { WorkEntry } from "../../../src/models/types";
import { bytesToBase64 } from "../../../src/core/noteEnvelope";
import type { PostingEnvelopeImage } from "../../../src/core/postingEnvelope";

/**
 * 扉絵の保存と、封筒へ載せる口（設計書6.122。features/noteCoverHost.ts）。
 *
 * - 保存は `設定/note扉絵/<記事の名前>.png`。PNG の印と 1280×670 を確かめる
 * - **同じ名前があれば、上書きの前に確かめる**。断られたら1バイトも書かない
 * - 封筒へは、その話の扉絵があれば載せ、大きすぎる・形が読めないなら理由を返す
 */

vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));

const {
  saveNoteCover,
  noteCoverForEnvelope,
  isNoteCoverMessage,
  noteCoverViewUri,
  noteCoverStartOf,
  rememberNoteCoverChoice,
} = await import("../../../src/features/noteCoverHost");

const work: WorkEntry = { id: "w", title: "作品", folderPath: absPath("作品"), registeredAt: "" };
const episodePath = absPath("作品", "本文", "001_雨の日.md");
const coverKey = fsPathOf("作品", "設定", "note扉絵", "001_雨の日.png");

/** PNG の頭と IHDR だけの作り物（縦横を書ける） */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const dataUrlOf = (bytes: Uint8Array) => `data:image/png;base64,${bytesToBase64(bytes)}`;

let disk: Map<string, Uint8Array>;
const logs: string[] = [];

beforeEach(() => {
  disk = new Map();
  logs.length = 0;
  workspace.fs = memoryFs(disk);
});

describe("形と連載名を作品ごとに覚える", () => {
  const storeOf = (values = new Map<string, unknown>()) => ({
    values,
    get: (key: string) => values.get(key),
    update: async (key: string, value: unknown) => void values.set(key, value),
  });
  const log = (text: string) => logs.push(text);
  const result = { kind: "saved", filePath: "", relative: "" } as const;
  const other: WorkEntry = { ...work, id: "w2", title: "別の作品" };

  test("覚えた作品だけが覚えの値で始まり、ほかの作品と作品の外の原稿は初めの値", async () => {
    const store = storeOf();
    const saved = { result, store, work, title: "雨の日", form: "series", series: "作業場だより", log };
    expect(await rememberNoteCoverChoice(saved)).toBe(true);
    expect(noteCoverStartOf(store, work, "次の記事")).toEqual({ form: "series", series: "作業場だより" });
    expect(noteCoverStartOf(store, other, "次の記事")).toEqual({ form: "title", series: "別の作品" });
    expect(noteCoverStartOf(store, undefined, "次の記事")).toEqual({ form: "title", series: "" });
  });

  test("連載名に触れずに保存したら形だけを覚え、連載名はそのときの作品の名前と題で決まる", async () => {
    const store = storeOf();
    const { series } = noteCoverStartOf(store, work, "雨の日");
    await rememberNoteCoverChoice({ result, store, work, title: "雨の日", form: "series", series, log });
    const renamed = { ...work, title: "新しい名前" };
    expect(noteCoverStartOf(store, renamed, "次の記事")).toEqual({ form: "series", series: "新しい名前" });
    expect(noteCoverStartOf(store, work, work.title)).toEqual({ form: "series", series: "" });
  });

  test("題が作品の名前と同じ記事でも、覚えていた連載名を空にして保存したら、次は空で始まる", async () => {
    const store = storeOf();
    const base = { result, store, work, form: "series", log };
    await rememberNoteCoverChoice({ ...base, title: "雨の日", series: "だより" });
    await rememberNoteCoverChoice({ ...base, title: work.title, series: "" });
    expect(noteCoverStartOf(store, work, "次の記事")).toEqual({ form: "series", series: "" });
  });

  test("空にして保存したら、次も空で始まる", async () => {
    const store = storeOf();
    await rememberNoteCoverChoice({ result, store, work, title: "雨の日", form: "series", series: "", log });
    expect(noteCoverStartOf(store, work, "次の記事")).toEqual({ form: "series", series: "" });
  });

  test("壊れた覚えは初めの値で始め、画面から届いた合わない値は書かずに前の覚えを残す", async () => {
    const store = storeOf();
    await rememberNoteCoverChoice({ result, store, work, title: "雨の日", form: "series", series: "だより", log });
    const before = new Map(store.values);
    for (const [form, series] of [["band", "x"], ["series", "あ".repeat(61)], [undefined, undefined]]) {
      expect(await rememberNoteCoverChoice({ result, store, work, title: "雨の日", form, series, log })).toBe(false);
    }
    expect(store.values).toEqual(before);
    for (const key of store.values.keys()) store.values.set(key, { form: "series", series: 5 });
    expect(noteCoverStartOf(store, work, "雨の日")).toEqual({ form: "title", series: "作品" });
  });

  test("保存をやめた・失敗したときは覚えない", async () => {
    const store = storeOf();
    const base = { store, work, title: "雨の日", form: "series", series: "だより", log };
    expect(await rememberNoteCoverChoice({ ...base, result: { kind: "cancelled" } })).toBe(false);
    expect(await rememberNoteCoverChoice({ ...base, result: { kind: "failed", message: "" } })).toBe(false);
    expect(store.values.size).toBe(0);
  });

  test("覚える口が無い・書けないときも投げない", async () => {
    const base = { result, work, title: "雨の日", form: "series", series: "だより", log };
    expect(await rememberNoteCoverChoice({ ...base, store: undefined })).toBe(false);
    expect(noteCoverStartOf(undefined, work, "雨の日")).toEqual({ form: "title", series: "作品" });
    const broken = { get: () => undefined, update: async () => Promise.reject(new Error("書けない")) };
    expect(await rememberNoteCoverChoice({ ...base, store: broken })).toBe(false);
    expect(logs.join()).toContain("書けない");
  });
});

describe("扉絵を保存する", () => {
  test("無ければ 設定/note扉絵/<記事の名前>.png に作る（確かめは出さない）", async () => {
    const confirm = vi.fn(async () => true);
    const result = await saveNoteCover({
      work,
      episodePath,
      dataUrl: dataUrlOf(png(1280, 670)),
      confirmOverwrite: confirm,
      log: (text) => logs.push(text),
    });
    expect(result).toMatchObject({ kind: "saved", relative: "設定/note扉絵/001_雨の日.png" });
    expect(confirm).not.toHaveBeenCalled();
    expect(disk.get(coverKey)).toEqual(png(1280, 670));
  });

  test("同じ名前があれば確かめ、断られたら1バイトも書かない", async () => {
    const before = Uint8Array.from([1, 2, 3]);
    disk.set(coverKey, before);
    const confirm = vi.fn(async () => false);
    const result = await saveNoteCover({
      work,
      episodePath,
      dataUrl: dataUrlOf(png(1280, 670)),
      confirmOverwrite: confirm,
      log: (text) => logs.push(text),
    });
    expect(result).toEqual({ kind: "cancelled" });
    expect(confirm).toHaveBeenCalledWith("設定/note扉絵/001_雨の日.png");
    expect(disk.get(coverKey)).toBe(before);
  });

  test("同じ名前があり［上書き］を選んだら置き換える", async () => {
    disk.set(coverKey, Uint8Array.from([1, 2, 3]));
    const result = await saveNoteCover({
      work,
      episodePath,
      dataUrl: dataUrlOf(png(1280, 670)),
      confirmOverwrite: async () => true,
      log: (text) => logs.push(text),
    });
    expect(result.kind).toBe("saved");
    expect(disk.get(coverKey)).toEqual(png(1280, 670));
  });

  test.each([
    ["大きさが違う", dataUrlOf(png(640, 335))],
    ["PNG でない", `data:image/png;base64,${bytesToBase64(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))}`],
    ["dataURL でない", "こんにちは"],
    ["文字列でない", 42],
  ])("届いたものが扉絵でなければ書かない（%s）", async (_label, dataUrl) => {
    const confirm = vi.fn(async () => true);
    const result = await saveNoteCover({
      work,
      episodePath,
      dataUrl,
      confirmOverwrite: confirm,
      log: (text) => logs.push(text),
    });
    expect(result.kind).toBe("failed");
    if (result.kind === "failed") expect(result.message).toContain("扉絵を保存できませんでした");
    expect(disk.size).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    // 細かい理由はログへ（握りつぶさない）
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe("封筒へ載せる扉絵", () => {
  const input = (images: PostingEnvelopeImage[] = []) => ({
    workFolder: work.folderPath,
    episodePath,
    work,
    images,
  });

  test("その話の扉絵があれば PNG として載せる", async () => {
    disk.set(coverKey, png(1280, 670));
    workspace.fs = memoryFs(disk, { fileStat: { type: 1, size: 33 } });
    const result = await noteCoverForEnvelope(input());
    expect(result.cover).toEqual({ mime: "image/png", data: bytesToBase64(png(1280, 670)) });
    expect(result.notice).toBeUndefined();
  });

  test("扉絵が無ければ何も載せず、知らせも出さない", async () => {
    expect(await noteCoverForEnvelope(input())).toEqual({});
  });

  test("作品が分からなければ読まない", async () => {
    disk.set(coverKey, png(1280, 670));
    expect(await noteCoverForEnvelope({ ...input(), work: undefined })).toEqual({});
  });

  test("形が読めなければ載せずに理由を返す", async () => {
    disk.set(coverKey, Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0]));
    workspace.fs = memoryFs(disk, { fileStat: { type: 1, size: 9 } });
    const result = await noteCoverForEnvelope(input());
    expect(result.cover).toBeUndefined();
    expect(result.notice).toMatch(/^扉絵（note扉絵\/001_雨の日\.png）はヘルパーへ渡す形に載せませんでした（PNG・JPEG・WebP/);
  });

  test("10MB を超えるなら読まずに載せない", async () => {
    disk.set(coverKey, png(1280, 670));
    const readFile = vi.fn();
    workspace.fs = { ...memoryFs(disk, { fileStat: { type: 1, size: 11 * 1024 * 1024 } }), readFile };
    const result = await noteCoverForEnvelope(input());
    expect(result.cover).toBeUndefined();
    expect(result.notice).toContain("10MBを超えています");
    expect(readFile).not.toHaveBeenCalled();
  });

  test("本文の画像と合わせて 25MB を超えるなら載せない", async () => {
    disk.set(coverKey, png(1280, 670));
    workspace.fs = memoryFs(disk, { fileStat: { type: 1, size: 3 * 1024 * 1024 } });
    // ヘルパーの式で 23MB ぶんの画像（中身の形は見ない。大きさだけ数える）
    const images: PostingEnvelopeImage[] = [
      { ref: "1", mime: "image/png", data: "A".repeat(Math.ceil((23 * 1024 * 1024 * 4) / 3)) },
    ];
    const result = await noteCoverForEnvelope(input(images));
    expect(result.cover).toBeUndefined();
    expect(result.notice).toContain("25MB");
  });
});

/** 書く面の扉絵の枠に出す絵の場所（設計書6.69「書く面の題と扉絵の場所」） */
describe("扉絵の枠の絵の場所", () => {
  const toWebview = (uri: { fsPath: string }) => ({ toString: () => "webview:" + uri.fsPath });
  const view = (target: WorkEntry | undefined) =>
    noteCoverViewUri({ work: target, episodePath, toWebview: toWebview as never, log: (text) => logs.push(text) });

  test("その話の扉絵が在れば、画面の場所に更新時刻の印を付けて返す（上書きで古い絵が残らないように）", async () => {
    workspace.fs = memoryFs(disk, { fileStat: { type: 1, ctime: 0, mtime: 1234, size: 33 } });
    disk.set(coverKey, png(1280, 670));
    expect(await view(work)).toBe(`webview:${coverKey}?v=1234`);
  });

  test("無ければ・作品の外の原稿なら undefined（枠は「＋ 扉絵」）", async () => {
    expect(await view(work)).toBeUndefined();
    disk.set(coverKey, png(1280, 670));
    expect(await view(undefined)).toBeUndefined();
  });
});

describe("用件の見分け", () => {
  test("扉絵の3つの用件だけを見分ける", () => {
    expect(isNoteCoverMessage({ type: "noteCoverOpen" })).toBe(true);
    expect(isNoteCoverMessage({ type: "noteCoverAsk", mood: "夜" })).toBe(true);
    expect(isNoteCoverMessage({ type: "noteCoverSave", dataUrl: "" })).toBe(true);
    expect(isNoteCoverMessage({ type: "noteFormat" })).toBe(false);
    expect(isNoteCoverMessage(null)).toBe(false);
  });
});

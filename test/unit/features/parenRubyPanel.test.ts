import * as path from "path";
import { beforeEach, expect, test, vi } from "vitest";
import { openParenRubyPanel } from "../../../src/features/parenRubyPanel";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/** 丸括弧ルビ一覧の受け口（設計書6.12.9）：原稿を書く所・書いてはいけない所・戻す所 */
const { confirmed, asked } = vi.hoisted(() => ({ confirmed: { value: true }, asked: [] as string[] }));
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<object>()),
  confirmRun: async (message: string, _label: string, options: { detail?: string }) => (asked.push(`${message}\n${options.detail ?? ""}`), confirmed.value),
}));

const disk = new Map<string, Uint8Array>();
const work: WorkEntry = { id: "a", title: "港の話", folderPath: absPath("novels", "a"), registeredAt: "2026-12-31T00:00:00.000Z" };
const at = (name: string) => Uri.file(path.join(work.folderPath, ...name.split("/"))).fsPath;
const put = (name: string, text: string | Uint8Array) => disk.set(at(name), typeof text === "string" ? new TextEncoder().encode(text) : text);
const read = (name: string) => new TextDecoder().decode(disk.get(at(name)));
let posted: Record<string, any>[] = [];
let send: (message: unknown) => Promise<void>;
let close: (() => void) | undefined;

const list = () => posted.filter((one) => one.type === "list").at(-1) as Record<string, any>;
const pick = (...words: string[]) => list().rows.filter((row: { word: string }) => words.includes(row.word));
const open = async () => {
  await openParenRubyPanel({ subscriptions: [] } as never, work, {});
  await send({ type: "ready" });
};

beforeEach(() => {
  close?.();
  disk.clear();
  posted = [];
  asked.length = 0;
  confirmed.value = true;
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { deleteRefusesMissing: true, fileStat: { mtime: 1, size: 1 }, folderStat: { mtime: 0, size: 0 }, readDirectory: "nested" });
  const listeners: ((message: unknown) => unknown)[] = [];
  send = async (message) => void (await Promise.all(listeners.map((listener) => listener(message))));
  Object.assign(window, {
    createWebviewPanel: () => ({
      visible: true,
      webview: {
        html: "", cspSource: "x:",
        postMessage: (message: Record<string, unknown>) => void posted.push(message),
        onDidReceiveMessage: (listener: (message: unknown) => unknown) => (listeners.push(listener), { dispose: () => undefined }),
      },
      reveal: () => undefined,
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      onDidDispose: (listener: () => void) => ((close = listener), { dispose: () => undefined }),
      dispose: () => undefined,
    }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
  });
  put("本文/第1話.txt", "　刻守(ときもり)は港（みなと）へ。\r\n　次の行。\r\n");
  put("本文/第2話.md", "# 灯（ひ）の話\n\n港（みなと）。\n");
});

test("全話から集め、反映すると選んだ所だけをファイルごとの書き方に直す。改行と、選んでいない字は変わらない", async () => {
  await open();
  expect(list().rows.map((row: { word: string }) => row.word)).toEqual(["刻守（ときもり）", "港（みなと）", "港（みなと）"]);
  await send({ type: "apply", chosen: [pick("刻守（ときもり）")[0], pick("港（みなと）")[1]] });
  expect(read("本文/第1話.txt")).toBe("　｜刻守《ときもり》は港（みなと）へ。\r\n　次の行。\r\n");
  expect(read("本文/第2話.md")).toBe("# 灯（ひ）の話\n\n{港|みなと}。\n");
  // 直した所は一覧から消える
  expect(list().rows).toHaveLength(1);
  expect(list().canUndo).toBe(true);
});

test("Shift_JIS の原稿は、文字コードを変えずに直す", async () => {
  // 「港（みなと）。」
  put("本文/第1話.txt", new Uint8Array([0x8d, 0x60, 0x81, 0x69, 0x82, 0xdd, 0x82, 0xc8, 0x82, 0xc6, 0x81, 0x6a, 0x81, 0x42, 0x0a]));
  await open();
  await send({ type: "apply", chosen: [pick("港（みなと）")[0]] });
  expect([...(disk.get(at("本文/第1話.txt")) as Uint8Array)]).toEqual([0x81, 0x62, 0x8d, 0x60, 0x81, 0x73, 0x82, 0xdd, 0x82, 0xc8, 0x82, 0xc6, 0x81, 0x74, 0x81, 0x42, 0x0a]);
});

test("確かめの窓で取りやめたら、1字も書かない", async () => {
  await open();
  confirmed.value = false;
  const before = read("本文/第1話.txt");
  await send({ type: "apply", chosen: pick("刻守（ときもり）") });
  expect(asked[0]).toContain("1話の1か所を");
  expect(asked[0]).toContain("刻守（ときもり） 1か所");
  expect(read("本文/第1話.txt")).toBe(before);
  expect(posted.at(-1)).toEqual({ type: "idle" });
});

test("選んでいる間に原稿が変わったら、いまの原稿に当て、その行が変わっていれば直さずに知らせる", async () => {
  await open();
  const chosen = [...pick("刻守（ときもり）"), ...pick("港（みなと）")];
  put("本文/第1話.txt", "　刻守(ときもり)は灯台へ。\n　次の行。\n");
  put("本文/第2話.md", "足した行。\n\n港（みなと）。\n");
  await send({ type: "apply", chosen });
  expect(read("本文/第1話.txt")).toBe("　刻守(ときもり)は灯台へ。\n　次の行。\n");
  expect(read("本文/第2話.md")).toBe("足した行。\n\n{港|みなと}。\n");
  expect(list().note).toContain("2か所は直していません");
});

test("保存していない原稿には書かず、ほかの話は進める", async () => {
  await open();
  workspace.textDocuments = [{ uri: Uri.file(at("本文/第1話.txt")), isDirty: true, getText: () => "打ちかけ", fileName: at("本文/第1話.txt") }] as never;
  const before = read("本文/第1話.txt");
  await send({ type: "apply", chosen: pick("港（みなと）") });
  expect(read("本文/第1話.txt")).toBe(before);
  expect(read("本文/第2話.md")).toContain("{港|みなと}");
  expect(list().note).toContain("第1話.txt：保存していない変更があります");
});

test("［元に戻す］は、あとから書いた分を残して、直した行だけを元の字に戻す", async () => {
  await open();
  await send({ type: "apply", chosen: [...pick("刻守（ときもり）"), ...pick("港（みなと）")] });
  put("本文/第1話.txt", read("本文/第1話.txt") + "　書き足した。\r\n");
  await send({ type: "undo" });
  expect(read("本文/第1話.txt")).toBe("　刻守(ときもり)は港（みなと）へ。\r\n　次の行。\r\n　書き足した。\r\n");
  expect(read("本文/第2話.md")).toBe("# 灯（ひ）の話\n\n港（みなと）。\n");
  expect(list().canUndo).toBe(false);
});

test("「そのまま」は作品ごとに覚え、開き直しても選び直さずに済む。行の文は控えに写さない", async () => {
  await open();
  await send({ type: "keep", on: true, words: [{ word: "刻守（ときもり）" }, { word: "港（みなと）", lineText: "港（みなと）。" }] });
  close?.();
  await open();
  // 作品の設定に置く。同期でほかのパソコンへ届く
  expect(read("設定/paren_ruby_kept.json")).toContain("刻守（ときもり）");
  expect(read("設定/paren_ruby_kept.json")).not.toContain("港（みなと）。");
  expect(list().keptWords).toEqual(["刻守（ときもり）"]);
  expect(list().keptLines).toEqual([JSON.stringify(["港（みなと）", "港（みなと）。"])]);
  await send({ type: "keep", on: false, words: [{ word: "刻守（ときもり）" }] });
  await send({ type: "ready" });
  expect(list().keptWords).toEqual([]);
});

test("「そのまま」の控えが壊れていたら、書き足さずに言う。一覧は出す", async () => {
  put("設定/paren_ruby_kept.json", "{ こわれ");
  await open();
  expect(list().rows).toHaveLength(3);
  expect(list().note).toContain("paren_ruby_kept.json");
  await send({ type: "keep", on: true, words: [{ word: "刻守（ときもり）" }] });
  await send({ type: "ready" });
  expect(read("設定/paren_ruby_kept.json")).toBe("{ こわれ");
});

test("1つのファイルに全話が入った作品でも、話ごとに名前と投稿済みの印を出し、選んだ話だけを直す", async () => {
  const part = (order: number, title: string, body: string) => `------------------------- エピソード${order}開始 -------------------------\n【エピソードタイトル】\n${title}\n\n【本文】\n${body}\n\n【後書き】\n次も港（みなと）で。\n\n`;
  const text = part(1, "１話　灯（ひ）", "　港（みなと）へ。") + part(2, "２話　霧", "　港（みなと）へ。") + part(3, "幕間", "　霧（きり）。");
  disk.clear();
  put("本文/全話.txt", text);
  put("設定/投稿状態.json", JSON.stringify({ schemaVersion: "1", sites: [], posts: [{ episodePath: "本文/全話.txt", site: "narou", postedAt: "2026-10-01T00:00:00.000Z", chapter: 2 }] }));
  await open();
  expect(list().files.map((one: { label: string; posted: boolean }) => [one.label, one.posted])).toEqual([["第1話　灯（ひ）", false], ["第2話　霧", true], ["3番目　幕間", false]]);
  // 題と後書きは並べない
  expect(list().rows.map((row: { file: number; word: string }) => [row.file, row.word])).toEqual([[0, "港（みなと）"], [1, "港（みなと）"], [2, "霧（きり）"]]);
  await send({ type: "apply", chosen: list().rows.slice(1) });
  expect(asked[0]).toContain("2話の2か所を");
  expect(asked[0]).toContain("投稿済みの話が1話あります");
  expect(read("本文/全話.txt")).toBe(text.replace(/(２話[^]*?)港（みなと）へ/, "$1｜港《みなと》へ").replace("霧（きり）", "｜霧《きり》"));
  await send({ type: "undo" });
  expect(read("本文/全話.txt")).toBe(text);
});

test("投稿済みの話に印を付け、反映の前に貼り直しが要ることを言う", async () => {
  put("設定/投稿状態.json", JSON.stringify({ schemaVersion: "1", sites: [], posts: [{ episodePath: "本文/第1話.txt", site: "kakuyomu", postedAt: "2026-10-01T00:00:00.000Z" }] }));
  await open();
  expect(list().files.map((one: { posted: boolean }) => one.posted)).toEqual([true, false]);
  await send({ type: "apply", chosen: pick("刻守（ときもり）") });
  expect(asked[0]).toContain("投稿済みの話が1話あります");
});

test("形の違う知らせは受け取らない", async () => {
  await open();
  const before = read("本文/第1話.txt");
  for (const bad of [{ type: "apply", chosen: [{ file: 99, word: "港（みなと）", lineText: "x", nth: 0, of: 1 }] }, { type: "apply", chosen: [{ file: 0, word: 1 }] }, { type: "apply" }, null]) await send(bad);
  expect(read("本文/第1話.txt")).toBe(before);
  expect(asked).toEqual([]);
});

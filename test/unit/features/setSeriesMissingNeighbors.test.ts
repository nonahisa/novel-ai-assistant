import * as nodePath from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { setSeries } from "../../../src/features/setSeries";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, window, workspace } from "../support/vscodeStub";

/**
 * シリーズのつながりを選び直したとき、**このパソコンに無い作品へのつながりを消さない**
 * （モバイル版で見つかった形、2026-12-25）。並べるのが手元のフォルダーだけだと、選んだ物で丸ごと
 * 書き直したときに、もう1台でつないだ作品が黙って外れる。
 */
const work: WorkEntry = {
  id: "work_series",
  title: "本編",
  folderPath: absPath("novels", "本編"),
  registeredAt: "2026-12-25T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();
const fileOf = (...parts: string[]): string => Uri.file(nodePath.join(nodePath.dirname(work.folderPath), ...parts)).fsPath;
const CONFIG = fileOf("本編", ".aiwriter", "config.json");
const put = (file: string, text: string): void => void disk.set(file, new TextEncoder().encode(text));
const series = (): unknown => (JSON.parse(new TextDecoder().decode(disk.get(CONFIG)!)) as { series?: unknown }).series;

interface Pick {
  label: string;
  picked?: boolean;
}
let shown: Pick[] = [];
const saved = { pick: window.showQuickPick, input: window.showInputBox };
const choose = (change: (items: Pick[]) => Pick[]): void => {
  window.showQuickPick = (async (items: Pick[]) => {
    shown = items;
    return change(items);
  }) as unknown as typeof window.showQuickPick;
};

beforeEach(() => {
  disk.clear();
  shown = [];
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
  put(CONFIG, JSON.stringify({ schemaVersion: "0.1", workTitle: "本編", manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z", series: { name: "灯台", related: ["外伝", "続編"] } }));
  put(fileOf("外伝", "001.txt"), "外伝の本文");
  put(fileOf("番外", "001.txt"), "番外の本文");
  window.showInputBox = (async (options: { value?: string }) => options.value) as typeof window.showInputBox;
});
afterEach(() => {
  window.showQuickPick = saved.pick;
  window.showInputBox = saved.input;
});

test("手元に無い作品も、選んだ状態で並ぶ。ほかの作品を足しても外れない", async () => {
  choose((items) => items.filter((item) => item.picked || item.label === "番外"));
  expect(await setSeries(work)).toBe(true);
  expect(shown.map((item) => [item.label, item.picked === true])).toEqual([["外伝", true], ["番外", false], ["続編", true]]);
  expect(series()).toEqual({ name: "灯台", related: ["外伝", "番外", "続編"] });
});

test("手元に無い作品のチェックを外せば、そのつながりだけが解ける", async () => {
  choose((items) => items.filter((item) => item.label === "外伝"));
  expect(await setSeries(work)).toBe(true);
  expect(series()).toEqual({ name: "灯台", related: ["外伝"] });
});

test("手元にほかの作品が1つも無くても、つながりを見て解ける", async () => {
  for (const file of [...disk.keys()]) if (file !== CONFIG) disk.delete(file);
  choose(() => []);
  expect(await setSeries(work)).toBe(true);
  expect(shown.map((item) => item.label)).toEqual(["外伝", "続編"]);
  expect(series()).toBeUndefined();
});

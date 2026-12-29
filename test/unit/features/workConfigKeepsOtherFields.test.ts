import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import type { WorkEntry } from "../../../src/models/types";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { readWorkConfig, updateWorkConfig } from "../../../src/core/workRegistry";
import { writeWorkKind } from "../../../src/core/workKindStore";
import { writeMemoMarkers } from "../../../src/core/memoMarkerStore";
import { rememberNameOrigin } from "../../../src/core/nameOriginStore";
import { setSeries } from "../../../src/features/setSeries";
import { configureAnnouncement } from "../../../src/features/generateAnnouncement";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 作品の設定（`.aiwriter/config.json`）を書く口が、**変える欄だけを重ねる**こと
 * （本物のディスク。設計書5.4、共通設計書2.8「長い窓の答えを待ったあとは、書く直前に読み直す」）。
 *
 * 読んだ設定の全部を書き戻していたので、シリーズの窓や告知の窓が出ている間に同期・別の窓で
 * 変わった欄（メモの印など）が、読んだときの値へ黙って戻った。知っている欄だけで作り直すので、
 * 新しいバージョンが足した欄も、種類を1つ変えただけで消えていた。
 */

const BASE = {
  schemaVersion: "0.1",
  workTitle: "鉛の海",
  manuscriptDir: "本文",
  settingsDir: "設定",
  createdAt: "2026-08-06T00:00:00.000Z",
  memoMarkers: ["slash"],
  workUid: "0f0e0d0c-0b0a-4908-8706-050403020100",
  新しい欄: { 値: "次のバージョンが足したもの" },
};

let shelf = "";
let folder = "";
let file = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
let warnings: string[];
const original = {
  fs: workspace.fs,
  quickPick: window.showQuickPick,
  inputBox: window.showInputBox,
  warning: window.showWarningMessage,
};

beforeEach(() => {
  shelf = mkdtempSync(join(tmpdir(), "workConfig_"));
  folder = join(shelf, "鉛の海");
  file = join(folder, ".aiwriter", "config.json");
  mkdirSync(join(folder, ".aiwriter"), { recursive: true });
  mkdirSync(join(shelf, "隣の作品"));
  work = { id: `w-${basename(shelf)}`, title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  write(BASE);
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  setOneStepReplaceForTests(undefined);
  warnings = [];
  window.showWarningMessage = (async (message: string) => {
    warnings.push(message);
    return undefined;
  }) as unknown as typeof window.showWarningMessage;
});

afterEach(() => {
  workspace.fs = original.fs;
  window.showQuickPick = original.quickPick;
  window.showInputBox = original.inputBox;
  window.showWarningMessage = original.warning;
  setOneStepReplaceForTests(false);
  removeTempFolder(shelf);
});

const write = (value: unknown): void => writeFileSync(file, JSON.stringify(value, null, 2));
const saved = (): Record<string, unknown> => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

/** シリーズの窓：隣の作品を選び、呼び名を入れる。`during` は呼び名の窓が出ている間に外で起きること */
function answerSeries(during: () => void): void {
  window.showQuickPick = (async (items: unknown) => items) as unknown as typeof window.showQuickPick;
  window.showInputBox = (async () => {
    during();
    return "鉛シリーズ";
  }) as unknown as typeof window.showInputBox;
}

describe("窓の答えを待っている間に、外で設定が変わったとき", () => {
  test("シリーズをつなぐ：外で変わったメモの印を戻さず、シリーズだけを足す", async () => {
    answerSeries(() => write({ ...BASE, memoMarkers: ["percent"], kind: "script" }));
    expect(await setSeries(work)).toBe(true);
    expect(saved()).toEqual({
      ...BASE,
      memoMarkers: ["percent"],
      kind: "script",
      series: { name: "鉛シリーズ", related: ["隣の作品"] },
    });
  });

  test("シリーズを解く：外で変わった欄を戻さず、シリーズだけを外す", async () => {
    write({ ...BASE, series: { name: "旧", related: ["隣の作品"] } });
    window.showQuickPick = (async () => {
      write({ ...BASE, memoMarkers: ["percent"], series: { name: "旧", related: ["隣の作品"] } });
      return [];
    }) as unknown as typeof window.showQuickPick;
    expect(await setSeries(work)).toBe(true);
    expect(saved()).toEqual({ ...BASE, memoMarkers: ["percent"] });
  });

  test("告知の設定：外でつながったシリーズを消さず、告知だけを足す", async () => {
    const inputs = ["鉛 海", "https://example.com/works/1"];
    const series = { name: "外でつないだ", related: ["隣の作品"] };
    window.showInputBox = (async () => {
      if (inputs.length === 1) write({ ...BASE, series });
      return inputs.shift();
    }) as unknown as typeof window.showInputBox;
    expect(await configureAnnouncement(work)).toEqual({ hashtags: ["#鉛", "#海"], workUrl: "https://example.com/works/1" });
    expect(saved()).toEqual({
      ...BASE,
      series,
      announce: { hashtags: ["#鉛", "#海"], workUrl: "https://example.com/works/1" },
    });
  });

  test("その間に設定ファイルが壊れていたら、直さずに止める", async () => {
    answerSeries(() => writeFileSync(file, "{ 書きかけ"));
    expect(await setSeries(work)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("{ 書きかけ");
    expect(warnings.join("\n")).toContain("保存できませんでした");
  });
});

describe("1つの欄を変えても、ほかの欄（このバージョンが知らない欄も）を落とさない", () => {
  test.each([
    ["作品の種類", () => writeWorkKind(work, "script"), { kind: "script" }],
    ["名前の系統", () => rememberNameOrigin(work, "ドイツ" as never), { nameOrigin: "ドイツ" }],
    ["メモの印", () => writeMemoMarkers(work, ["percent"] as never), { memoMarkers: ["percent"] }],
    ["作品名", () => updateWorkConfig(work, { workTitle: "新しい題" }), { workTitle: "新しい題" }],
  ])("%s", async (_name, run, changed) => {
    await run();
    expect(saved()).toEqual({ ...BASE, ...changed });
  });

  test("形の合わない欄も、触っていなければそのまま残す", async () => {
    write({ ...BASE, announce: "形が違う", kind: "未来の種類" });
    await updateWorkConfig(work, { nameOrigin: "ドイツ" });
    expect(saved()).toEqual({ ...BASE, announce: "形が違う", kind: "未来の種類", nameOrigin: "ドイツ" });
  });

  test("変える欄の中の、このバージョンが知らない項目も残す", async () => {
    write({ ...BASE, series: { name: "旧", related: ["隣の作品"], 並び順: 3 } });
    await updateWorkConfig(work, { series: { name: "新", related: ["隣の作品"] } });
    expect(saved().series).toEqual({ name: "新", related: ["隣の作品"], 並び順: 3 });
  });
});

describe("読めないとき・掴まれているとき", () => {
  test("在るのに読めなければ、書かずに投げる（無いとみなして作り直さない）", async () => {
    const before = readFileSync(file, "utf8");
    hooks.readFile = (target) => {
      if (basename(target) === "config.json") throw heldByOtherApp(target);
    };
    await expect(
      updateWorkConfig(work, { workTitle: "新しい題" }, { createIfMissing: () => ({ ...BASE, workTitle: "作り直し" }) })
    ).rejects.toThrow(/作品設定を読み込めません/);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("照らしたあとに外で書き換わったら、読み直して重ねる", async () => {
    let once = true;
    hooks.createDirectory = (dir) => {
      if (once && basename(dir) === ".novelai-recovery") {
        once = false;
        write({ ...BASE, memoMarkers: ["percent"] });
      }
    };
    expect(await updateWorkConfig(work, { kind: "script" })).toBe("written");
    expect(once).toBe(false);
    expect(saved()).toEqual({ ...BASE, memoMarkers: ["percent"], kind: "script" });
  });

  test("同じ値なら書かない。無ければ missing を返す（作るのは頼まれたときだけ）", async () => {
    const before = readFileSync(file, "utf8");
    expect(await updateWorkConfig(work, { workTitle: "鉛の海" })).toBe("unchanged");
    expect(readFileSync(file, "utf8")).toBe(before);

    rmSync(file);
    expect(await updateWorkConfig(work, { workTitle: "新しい題" })).toBe("missing");
    expect(existsSync(file)).toBe(false);
    expect(
      await updateWorkConfig(work, {}, { createIfMissing: () => ({ schemaVersion: "0.1", workTitle: "題", manuscriptDir: "本文", settingsDir: "設定", createdAt: "" }) })
    ).toBe("written");
    expect((await readWorkConfig(work))?.createdAt).not.toBe("");
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileSystemError, FileType, workspace } from "../support/vscodeStub";
import { realDiskFs } from "../support/realDiskFs";
import { removeTempFolder } from "../support/tempFolder";
import type { WorkEntry } from "../../../src/models/types";
import type { EpisodeRename } from "../../../src/core/episodeRenumber";
import { voiceCastPath } from "../../../src/core/voiceCastStore";
import { fileNetOn, mergeDailyStats, statsDayKey } from "../../../src/core/writingStats";
import { WritingStatsStore } from "../../../src/core/writingStatsStore";
import {
  followEpisodeFileRenames,
  followEpisodeLedgers,
  setEpisodeRenameStatsFollower,
} from "../../../src/features/episodeLedgers";
import { followExplorerRenames } from "../../../src/features/episodeRenameWatch";
import { WritingProgressTracker, type WorkScan } from "../../../src/features/writingProgress";

/**
 * 話の名前を変えたとき、朗読の話者・感情の記録と、今日の字数が新しい名前について来る
 * （2026-12-26 のレビュー。設計書6.68.2・6.42.3・6.3）。本物のディスクで見る。
 */

let root: string;
let work: WorkEntry;
const file = (name: string) => join(root, "本文", name);
const cast = (name: string, speaker: string) => {
  const target = voiceCastPath(work, file(name));
  mkdirSync(join(root, ".aiwriter", "voiceCast"), { recursive: true });
  writeFileSync(
    target,
    JSON.stringify({ version: 1, episode: `本文/${name}`, 先の版の欄: 1, entries: [{ quote: speaker, nth: 0, speakerId: null, speakerName: speaker, emotion: "平静", intensity: "中", source: "author" }] })
  );
  return target;
};
const renumber = (from: string, to: string): EpisodeRename => ({
  fromPath: file(from),
  toPath: file(to),
  fromFileName: from,
  toFileName: to,
  oldNumber: parseInt(from, 10),
  newNumber: parseInt(to, 10),
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "novelai-renamevoice-"));
  work = { id: "w1", title: "声", folderPath: root, registeredAt: "" };
  mkdirSync(join(root, "本文"));
  workspace.fs = {
    ...realDiskFs({}),
    readDirectory: async (uri: { fsPath: string }) =>
      (
        await nodeFs.readdir(uri.fsPath, { withFileTypes: true }).catch(() => {
          throw new FileSystemError("missing", "FileNotFound");
        })
      ).map(
        (one) => [one.name, one.isDirectory() ? FileType.Directory : FileType.File] as [string, number]
      ),
  } as unknown as typeof workspace.fs;
});
afterEach(() => {
  setEpisodeRenameStatsFollower(undefined);
  removeTempFolder(root);
});

describe("台詞の話者と感情の記録", () => {
  test("名前だけの変更（.txt → .md・F2・サブタイトル）について来る。中身も知らない欄も残る", async () => {
    const old = cast("001.txt", "ミナ");
    const summary = await followEpisodeFileRenames(work, [{ fromPath: file("001.txt"), toPath: file("001.md") }]);
    expect(summary.failures).toEqual([]);
    expect(summary.voiceCasts).toBe(1);
    expect(existsSync(old)).toBe(false);
    const moved = JSON.parse(readFileSync(voiceCastPath(work, file("001.md")), "utf8"));
    expect(moved).toMatchObject({ episode: "本文/001.md", 先の版の欄: 1 });
    expect(moved.entries[0]).toMatchObject({ speakerName: "ミナ", source: "author" });
  });

  test("新しい名前の記録が既にある・壊れているときは、どちらにも触らずわけを言う", async () => {
    const old = cast("001.txt", "ミナ");
    const there = cast("001.md", "ケイ");
    const before = [old, there].map((one) => readFileSync(one, "utf8"));
    const summary = await followEpisodeFileRenames(work, [{ fromPath: file("001.txt"), toPath: file("001.md") }]);
    expect(summary.failures.join()).toContain("話者と感情");
    expect([old, there].map((one) => readFileSync(one, "utf8"))).toEqual(before);

    const broken = cast("002.txt", "x");
    writeFileSync(broken, "{ 壊れた");
    const second = await followEpisodeFileRenames(work, [{ fromPath: file("002.txt"), toPath: file("002.md") }]);
    expect(second.failures).toHaveLength(1);
    expect(readFileSync(broken, "utf8")).toBe("{ 壊れた");
  });

  test("話を消して番号を詰めても、別の話の声にならない（消えた話の記録は控えの名前で残す）", async () => {
    cast("001.txt", "消えた話");
    cast("002.txt", "二話");
    const summary = await followEpisodeLedgers(work, [renumber("002.txt", "001.txt")], { filePath: file("001.txt"), number: 1 });
    expect(summary.failures).toEqual([]);
    expect(readFileSync(voiceCastPath(work, file("001.txt")), "utf8")).toContain("二話");
    const names = await nodeFs.readdir(join(root, ".aiwriter", "voiceCast"));
    expect(names).toContain("本文__001.txt.removed.json");
  });

  test("フォルダーの名前を変えたときも、台帳に載っていない話の記録がついて来る", async () => {
    mkdirSync(join(root, ".aiwriter", "voiceCast"), { recursive: true });
    const from = join(root, "本文", "上巻", "001.txt");
    const to = join(root, "本文", "前編", "001.txt");
    writeFileSync(voiceCastPath(work, from), JSON.stringify({ version: 1, episode: "本文/上巻/001.txt", entries: [] }));
    await followExplorerRenames([{ fromPath: join(root, "本文", "上巻"), toPath: join(root, "本文", "前編") }], () => work);
    expect(existsSync(voiceCastPath(work, to))).toBe(true);
    expect(existsSync(voiceCastPath(work, from))).toBe(false);
  });
});

describe("今日の字数", () => {
  let counts: Record<string, number>;
  const scan = async (): Promise<WorkScan> => {
    const net = Object.values(counts).reduce((sum, one) => sum + one, 0);
    return {
      stats: { totals: { net, gross: net }, fileCount: Object.keys(counts).length, conflictedCount: 0 },
      episodes: Object.entries(counts).map(([name, value]) => ({
        filePath: file(name),
        hasConflictMarkers: false,
        counts: { net: value, gross: value },
      })),
    } as unknown as WorkScan;
  };
  const tracker = (device: string) => new WritingProgressTracker(device, scan);

  test("名前を変えても 0 に戻らず、次の保存の分も足される。二度追っても増えない", async () => {
    const desk = tracker("desk-0001");
    setEpisodeRenameStatsFollower((...args) => desk.followRenames(...args));
    counts = { "001.txt": 100, "002.txt": 50 };
    await desk.record(work);
    counts["001.txt"] = 130;
    await desk.record(work);
    const renames = [{ fromPath: file("001.txt"), toPath: file("001.md") }];
    counts = { "001.md": 130, "002.txt": 50 };
    await followEpisodeFileRenames(work, renames);
    expect(await desk.todayFileCount(work, file("001.md"))).toBe(30);
    counts["001.md"] = 137;
    await desk.record(work);
    await followEpisodeFileRenames(work, renames);
    expect(await desk.todayFileCount(work, file("001.md"))).toBe(37);
    expect(await desk.todayFileCount(work, file("001.txt"))).toBe(0);
    expect((await desk.summary(work))?.todayProgress.written).toBe(37);
  });

  test("2台で書いた日：自分の記録だけを移し、もう1台のファイルに書かない。合計も二重にならない", async () => {
    const desk = tracker("desk-0001");
    const note = tracker("note-0002");
    for (const one of [desk, note]) {
      counts = { "001.txt": 100 };
      await one.record(work);
      counts = { "001.txt": 110 };
      await one.record(work);
    }
    const other = join(root, ".aiwriter", "stats", "note-0002.json");
    const before = readFileSync(other, "utf8");
    const renames = [{ fromPath: file("001.txt"), toPath: file("001.md") }];
    await desk.followRenames(work, renames);
    expect(readFileSync(other, "utf8")).toBe(before);
    const today = statsDayKey(new Date());
    const merged = async () => mergeDailyStats(await new WritingStatsStore(work, "desk-0001").loadAll());
    const rel = (name: string) => `本文/${name}`;
    expect(fileNetOn(await merged(), today, rel("001.md"))).toBe(10);
    // もう1台も自分で追えば、合わせて20（合計は初めから20のまま）
    await note.followRenames(work, renames);
    expect(fileNetOn(await merged(), today, rel("001.md"))).toBe(20);
    expect((await desk.summary(work))?.todayProgress.written).toBe(20);
  });

  test("番号を詰めたとき、続けて動く話の字数が混ざらない。消えた話の分は次の話に付かない", async () => {
    const desk = tracker("desk-0001");
    setEpisodeRenameStatsFollower((...args) => desk.followRenames(...args));
    counts = { "001.txt": 10, "002.txt": 20, "003.txt": 30 };
    await desk.record(work);
    counts = { "001.txt": 11, "002.txt": 22, "003.txt": 33 };
    await desk.record(work);
    counts = { "001.txt": 22, "002.txt": 33 };
    await followEpisodeLedgers(work, [renumber("002.txt", "001.txt"), renumber("003.txt", "002.txt")], { filePath: file("001.txt"), number: 1 });
    expect(await desk.todayFileCount(work, file("001.txt"))).toBe(2);
    expect(await desk.todayFileCount(work, file("002.txt"))).toBe(3);
    expect((await desk.summary(work))?.todayProgress.written).toBe(6);
  });

  test("記録が無い話・関係の無い話の名前を変えても、記録のファイルを書き直さない", async () => {
    const desk = tracker("desk-0001");
    await desk.followRenames(work, [{ fromPath: file("001.txt"), toPath: file("001.md") }]);
    expect(existsSync(join(root, ".aiwriter", "stats"))).toBe(false);
  });
});

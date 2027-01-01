import { beforeEach, describe, expect, test, vi } from "vitest";
import { WritingStatsStore } from "../../../src/core/writingStatsStore";
import type { WorkEntry } from "../../../src/models/types";
import type { WritingMeasurement } from "../../../src/models/writingStats";
import { absPath } from "../support/osPath";
import { FileSystemError, workspace } from "../support/vscodeStub";

/**
 * 字数の記録が「読めなかっただけ」のとき、空の記録で書き直さない（設計書5.5.6）。
 *
 * 新しく始めてよいのは、記録が**無い**ときと**壊れている**ときだけ。読めなかったものを
 * 空と読むと、次の保存がその機械の日ごとの字数を全部消す（退避は無い）。
 */

const work: WorkEntry = {
  id: "work_stats",
  title: "字数の作品",
  folderPath: absPath("novels", "stats"),
  registeredAt: "2026-08-06T00:00:00.000Z",
};
const DEVICE = "desk-0001";

const stored = (schemaVersion: unknown = "1"): string =>
  JSON.stringify({
    schemaVersion,
    deviceId: DEVICE,
    days: [{ date: "2026-12-20", net: 1200, gross: 1500, saves: 3 }],
  });

const measurement: WritingMeasurement = { net: 5000, gross: 5200, fileCount: 3, conflictedCount: 0 };

describe("字数の記録を、空で書き直さない", () => {
  let content: string | undefined;
  let readError: unknown;
  let written: string[];

  beforeEach(() => {
    content = stored();
    readError = undefined;
    written = [];
    const temporaries = new Map<string, Uint8Array>();
    const isRecord = (filePath: string): boolean => filePath.endsWith(`${DEVICE}.json`);
    workspace.fs = {
      createDirectory: vi.fn(async () => undefined),
      readDirectory: vi.fn(async () => []),
      readFile: vi.fn(async (uri: { fsPath: string }) => {
        if (isRecord(uri.fsPath)) {
          if (readError) throw readError;
          if (content === undefined) throw new FileSystemError("missing", "FileNotFound");
          return new TextEncoder().encode(content);
        }
        const bytes = temporaries.get(uri.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        return bytes;
      }),
      writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
        temporaries.set(uri.fsPath, bytes);
      }),
      rename: vi.fn(async (from: { fsPath: string }, to: { fsPath: string }) => {
        const bytes = temporaries.get(from.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        temporaries.delete(from.fsPath);
        if (isRecord(to.fsPath)) {
          content = new TextDecoder().decode(bytes);
          written.push(content);
        }
      }),
      delete: vi.fn(async (uri: { fsPath: string }) => {
        temporaries.delete(uri.fsPath);
      }),
    };
  });

  const store = (): WritingStatsStore => new WritingStatsStore(work, DEVICE);
  const writers: Array<[string, () => Promise<unknown>]> = [
    ["保存の記録", () => store().record(measurement)],
    ["基準の置き直し", () => store().rebaseline(measurement)],
    ["話を開いたときの起点", () => store().placeOpenBaseline(measurement, "001.txt")],
  ];

  test.each(writers)("%s：一時的に読めないときは書かずに失敗を返す", async (_name, run) => {
    readError = new FileSystemError("busy", "Unavailable");
    await expect(run()).rejects.toThrow("字数の記録を読み込めませんでした");
    expect(written).toEqual([]);
    expect(content).toBe(stored());
  });

  test.each(writers)("%s：形の版が新しい記録には書かない", async (_name, run) => {
    for (const version of ["2", 2]) {
      content = stored(version);
      await expect(run()).rejects.toThrow("新しいバージョン");
      expect(written).toEqual([]);
      expect(content).toBe(stored(version));
    }
  });

  test("読めていれば、前の日の記録を残して書く", async () => {
    await store().record(measurement);
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0]).days).toEqual(
      expect.arrayContaining([expect.objectContaining({ date: "2026-12-20", net: 1200 })])
    );
  });

  test("無いとき・壊れているとき（競合の印など）は、これまでどおり新しく始める", async () => {
    for (const before of [undefined, "<<<<<<< HEAD\n{}\n", "[]", "{}", ""]) {
      content = before;
      written = [];
      await store().record(measurement);
      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]).deviceId).toBe(DEVICE);
    }
  });

  test("一覧を読むほうは、読めない記録があっても止まらない", async () => {
    readError = new FileSystemError("busy", "Unavailable");
    workspace.fs.readDirectory = vi.fn(async () => [[`${DEVICE}.json`, 1]]) as never;
    await expect(store().loadAll()).resolves.toEqual([]);
  });
});

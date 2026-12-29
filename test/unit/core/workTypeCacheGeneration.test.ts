import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 形式と種類の控え（`workFormatStore.ts`・`workKindStore.ts`）を、**読んでいる途中で捨てた**とき。
 *
 * 捨てる前に読み始めた古い答えを、捨てたあとの控えに置くと、次に捨てるまで古い並びのままになる。
 */
const { files, waits } = vi.hoisted(() => ({
  files: { plot: "## 形式\n創作メモ集", kind: "essay" as string | undefined },
  waits: [] as Array<() => void>,
}));
const held = <T>(value: T): Promise<T> => new Promise((resolve) => waits.push(() => resolve(value)));
vi.mock("../../../src/core/plotFile", () => ({ readPlotText: () => held(files.plot) }));
vi.mock("../../../src/core/workRegistry", () => ({ readWorkConfig: () => held({ kind: files.kind }), updateWorkConfig: vi.fn() }));
const { invalidateWorkFormat, readWorkFormat } = await import("../../../src/core/workFormatStore");
const { invalidateWorkKind, readConfiguredWorkKind } = await import("../../../src/core/workKindStore");

const work: WorkEntry = { id: "w1", title: "雨の駅", folderPath: "/w1", registeredAt: "2026-12-26T00:00:00.000Z" };
const release = (): void => waits.splice(0).forEach((go) => go());

beforeEach(() => {
  waits.length = 0;
  files.plot = "## 形式\n創作メモ集";
  files.kind = "essay";
  invalidateWorkFormat();
  invalidateWorkKind();
});

describe.each([["この作品だけ捨てる", "w1"], ["全部捨てる", undefined]] as const)("%s", (_name, id) => {
  test("読み込みの途中で形式を捨てたら、古い結果を置かない", async () => {
    const stale = readWorkFormat(work);
    files.plot = "## 形式\n長編";
    invalidateWorkFormat(id);
    release();
    await stale;
    const again = readWorkFormat(work);
    release();
    expect(await again).toBe("long");
  });

  test("種類も同じ", async () => {
    const stale = readConfiguredWorkKind(work);
    files.kind = "lyrics";
    invalidateWorkKind(id);
    release();
    await stale;
    const again = readConfiguredWorkKind(work);
    release();
    expect(await again).toBe("lyrics");
  });
});

test("捨てなければ、読むのは1回だけ", async () => {
  const first = readWorkFormat(work);
  release();
  await first;
  await readWorkFormat(work);
  expect(waits).toHaveLength(0);
});

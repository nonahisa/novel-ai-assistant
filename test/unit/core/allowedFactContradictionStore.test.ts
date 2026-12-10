import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import type { WorkEntry } from "../../../src/models/types";
import type { AllowedFactContradiction } from "../../../src/models/allowedFactContradiction";
import { AllowedFactContradictionStore } from "../../../src/core/allowedFactContradictionStore";
import { isExternalChangeError } from "../../../src/core/readWriteGuard";
import { absPath } from "../support/osPath";

/**
 * 事実の照合の容認リストの保存（設計書6.88.8）。**本物の保存の道を通す**——
 * 「上書きの経路」と思って書いた保存が必ず失敗していた前例がある（実装ルール2）。
 */

const work: WorkEntry = {
  id: "w-allow",
  title: "坂の局",
  folderPath: absPath("novels", "allow"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const target = Uri.file(
  path.join(work.folderPath, "設定", "allowed_fact_contradictions.json")
).fsPath;

const entry = (key: string): AllowedFactContradiction => ({
  key,
  scope: "value",
  type: "状態",
  subject: "春人",
  predicate: "怪我",
  before: "左の足首",
  after: "右足のギプス",
  beforeChapter: 2,
  afterChapter: 4,
  decidedAt: "2026-12-10T00:00:00.000Z",
});
const utf8 = (value: unknown): Uint8Array =>
  new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

describe("容認リストの保存", () => {
  const disk = new Map<string, Uint8Array>();
  /** 読むたびに呼ぶ（何回目かを渡す）。外の変更を差し込むのに使う */
  let onRead: ((count: number) => void) | undefined;
  let reads = 0;

  beforeEach(() => {
    disk.clear();
    onRead = undefined;
    reads = 0;
    workspace.textDocuments = [];
    const fs = memoryFs(disk);
    workspace.fs = {
      ...fs,
      readFile: async (uri: { fsPath: string }) => {
        const result = await fs.readFile(uri as never);
        if (uri.fsPath === target) onRead?.(++reads);
        return result;
      },
    } as typeof workspace.fs;
  });

  const saved = async (): Promise<string[]> =>
    (await new AllowedFactContradictionStore(work).load()).entries.map((item) => item.key);

  test("無ければ0件。足す・2件目を足す・外すが、新しく開いた Store からも見える", async () => {
    expect(await saved()).toEqual([]);
    expect(await new AllowedFactContradictionStore(work).record(entry("a"))).toBe(true);
    expect(await new AllowedFactContradictionStore(work).record(entry("b"))).toBe(true);
    expect(await new AllowedFactContradictionStore(work).record(entry("b"))).toBe(false);
    expect(await saved()).toEqual(["a", "b"]);
    expect(await new AllowedFactContradictionStore(work).remove("a")).toBe(true);
    expect(await new AllowedFactContradictionStore(work).remove("a")).toBe(false);
    expect(await saved()).toEqual(["b"]);
  });

  test("読んだあとに外で足されていたら、読み直して両方を残す", async () => {
    await new AllowedFactContradictionStore(work).record(entry("前"));
    reads = 0;
    onRead = (count) => {
      if (count === 1) disk.set(target, utf8({ schemaVersion: 1, entries: [entry("前"), entry("外")] }));
    };
    await new AllowedFactContradictionStore(work).record(entry("こちら"));
    onRead = undefined;
    expect(await saved()).toEqual(["前", "外", "こちら"]);
  });

  test("読み直してもまた変わっていたら、書かずに止める", async () => {
    await new AllowedFactContradictionStore(work).record(entry("前"));
    reads = 0;
    onRead = (count) => {
      disk.set(target, utf8({ schemaVersion: 1, entries: [entry(`外${count}`)] }));
    };
    const failure = await new AllowedFactContradictionStore(work)
      .record(entry("こちら"))
      .catch((error: unknown) => error);
    onRead = undefined;
    expect(isExternalChangeError(failure)).toBe(true);
    expect((await saved())[0]).toMatch(/^外/);
  });

  test("ほぼ同時に2件を登録・取り消ししても、どちらも通る", async () => {
    // 本物のディスクのように、1つずつの読み書きに間を空ける（間に相手が割り込める）
    const fs = workspace.fs as unknown as Record<string, (...args: unknown[]) => unknown>;
    workspace.fs = Object.fromEntries(
      Object.entries(fs).map(([name, call]) => [
        name,
        async (...args: unknown[]) => {
          await new Promise((done) => setTimeout(done, 1));
          return call(...args);
        },
      ])
    ) as unknown as typeof workspace.fs;
    await new AllowedFactContradictionStore(work).record(entry("前"));

    const results = await Promise.allSettled([
      new AllowedFactContradictionStore(work).record(entry("a")),
      new AllowedFactContradictionStore(work).record(entry("b")),
      new AllowedFactContradictionStore(work).remove("前"),
    ]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect((await saved()).sort()).toEqual(["a", "b"]);
  });

  test("壊れたファイルは、足すときも外すときも直さず止める", async () => {
    disk.set(target, utf8("{ 壊れた"));
    const store = new AllowedFactContradictionStore(work);
    await expect(store.record(entry("a"))).rejects.toThrow(/allowed_fact_contradictions\.json/);
    await expect(store.remove("a")).rejects.toThrow();
    expect(new TextDecoder().decode(disk.get(target))).toBe("{ 壊れた");
  });
});

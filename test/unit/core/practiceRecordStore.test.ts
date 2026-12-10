/**
 * 修行の記録（`修行/記録.json`）の読み書きの守り（設計書6.110.4）：書く直前の照合・外で変わっていたら
 * 1回だけ読み直し・退避してから新規作成・壊れた JSON は直さずに止める。
 */
import { beforeEach, describe, expect, test } from "vitest";
import { join } from "../../../src/core/paths";
import { practiceRecordPath } from "../../../src/core/practiceFile";
import { PracticeRecordStore } from "../../../src/core/practiceRecordStore";
import {
  patchPracticeEntry,
  practiceEntriesOf,
  withPracticeEntry,
  type PracticeEntry,
} from "../../../src/models/practiceRecord";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

const FOLDER = absPath("novels", "修行");
const RECORD = Uri.file(practiceRecordPath(FOLDER)).fsPath;
const RECOVERY = Uri.file(join(FOLDER, ".novelai-recovery")).fsPath;

const entry = (fileName: string): PracticeEntry => ({
  fileName,
  kind: "opening",
  theme: "落とし物",
  constraints: [],
  startedAt: "2026-09-23T05:30:00.000Z",
  limitMinutes: 10,
  inTimeChars: null,
  finishedAt: null,
  totalChars: null,
});

let disk: Map<string, Uint8Array>;
let fs: typeof workspace.fs;

const put = (text: string): void => void disk.set(RECORD, new TextEncoder().encode(text));
const text = (): string => new TextDecoder().decode(disk.get(RECORD));
const names = (): string[] =>
  (JSON.parse(text()) as { entries: PracticeEntry[] }).entries.map((item) => item.fileName);
const backups = (): string[] => [...disk.keys()].filter((key) => key.startsWith(RECOVERY));

beforeEach(() => {
  disk = new Map();
  fs = memoryFs(disk, { readDirectory: "nested" });
  workspace.fs = fs;
});

describe("修行の記録", () => {
  test("無ければ空として読み、足すと残る。書き換えの前の中身は回復先へ退避する", async () => {
    const store = new PracticeRecordStore(FOLDER);
    expect(practiceEntriesOf(await store.load())).toEqual([]);
    await store.update((book) => withPracticeEntry(book, entry("a.md")));
    expect(backups()).toHaveLength(0);
    const first = text();
    await store.update((book) => withPracticeEntry(book, entry("b.md")));
    expect(names()).toEqual(["a.md", "b.md"]);
    expect(backups().map((key) => new TextDecoder().decode(disk.get(key)))).toEqual([first]);
  });

  test("退避の写しは溜め続けない（5世代）", async () => {
    const store = new PracticeRecordStore(FOLDER);
    for (let n = 0; n < 9; n += 1) {
      await store.update((book) => withPracticeEntry(book, entry(`${n}.md`)));
    }
    expect(names()).toHaveLength(9);
    expect(backups()).toHaveLength(5);
  });

  test.each(["{ 壊れた", "<<<<<<< HEAD\n{}\n", "[]", '{"schemaVersion":1}'])(
    "壊れた記録（%s）は読めないと言い、1バイトも書き換えない",
    async (broken) => {
      put(broken);
      const store = new PracticeRecordStore(FOLDER);
      await expect(store.load()).rejects.toThrow("記録.json を読めませんでした");
      await expect(store.update((book) => withPracticeEntry(book, entry("a.md")))).rejects.toThrow();
      expect(text()).toBe(broken);
      expect(backups()).toEqual([]);
    }
  );

  test("読んでから書くまでに外で足されていたら、読み直して両方を残す", async () => {
    const store = new PracticeRecordStore(FOLDER);
    await store.update((book) => withPracticeEntry(book, entry("a.md")));
    let calls = 0;
    await store.update((book) => {
      calls += 1;
      if (calls === 1) {
        const outside = JSON.parse(text()) as { entries: unknown[] };
        outside.entries.push(entry("別の窓.md"));
        put(JSON.stringify(outside));
      }
      return withPracticeEntry(book, entry("b.md"));
    });
    expect(calls).toBe(2);
    expect(names()).toEqual(["a.md", "別の窓.md", "b.md"]);
  });

  test("読み直しても外で変わり続けていれば、書かずに止める", async () => {
    const store = new PracticeRecordStore(FOLDER);
    await store.update((book) => withPracticeEntry(book, entry("a.md")));
    let calls = 0;
    await expect(
      store.update((book) => {
        calls += 1;
        put(JSON.stringify({ schemaVersion: 1, entries: [entry(`外${calls}.md`)] }));
        return withPracticeEntry(book, entry("b.md"));
      })
    ).rejects.toThrow("保存していません");
    expect(calls).toBe(2);
    expect(names()).toEqual(["外2.md"]);
  });

  test("変えることが無ければ書かない", async () => {
    const store = new PracticeRecordStore(FOLDER);
    expect(await store.update((book) => patchPracticeEntry(book, "無い.md", { inTimeChars: 1 }))).toBeUndefined();
    expect(disk.size).toBe(0);
  });

  test("同時に頼まれた2つの書き込みは、どちらも残る", async () => {
    const store = new PracticeRecordStore(FOLDER);
    await Promise.all([
      store.update((book) => withPracticeEntry(book, entry("a.md"))),
      store.update((book) => withPracticeEntry(book, entry("b.md"))),
    ]);
    expect(names()).toEqual(["a.md", "b.md"]);
  });

  test("書き込みに失敗したら、元の中身の場所を言う", async () => {
    const store = new PracticeRecordStore(FOLDER);
    await store.update((book) => withPracticeEntry(book, entry("a.md")));
    const before = text();
    workspace.fs = {
      ...fs,
      writeFile: async () => {
        throw new Error("空きがありません");
      },
    } as typeof workspace.fs;
    await expect(store.update((book) => withPracticeEntry(book, entry("b.md")))).rejects.toThrow(
      /元の内容は「.*\.novelai-recovery/
    );
    expect(backups().map((key) => new TextDecoder().decode(disk.get(key)))).toContain(before);
  });
});

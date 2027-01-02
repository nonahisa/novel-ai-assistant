import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 原稿1枚の校正の波線の材料（設計書6.25.15）。置き場（findings.jsonl）が書かれたら送り直し、
 * 直した・見送った指摘の線だけが消え、元に戻すとまた出ること。
 */
const files = new Map<string, Uint8Array>();
let reads = 0;

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
    fs: {
      readFile: vi.fn(async (uri: { fsPath: string }) => {
        reads++;
        const bytes = files.get(uri.fsPath.split("\\").join("/"));
        if (!bytes) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
        return bytes;
      }),
    },
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  FileSystemError: class extends Error {},
  window: { createOutputChannel: () => ({ appendLine: () => undefined }) },
}));

const { ManuscriptFindingLines } = await import("../../../src/features/manuscriptFindingLines");
const { notifyWorkRecordWritten } = await import("../../../src/core/workRecordSignal");

const FOLDER = "C:/作品";
const STORE = `${FOLDER}/.aiwriter/findings.jsonl`;
const TEXT = "彼は走てた。\n空は早い。";
const work = { id: "w", folderPath: FOLDER, title: "作品" } as never;
const now = (): string => new Date().toISOString();

function finding(id: string, file: string, original: string, target: string, hintLine: number): object {
  return {
    kind: "finding", id, time: now(), file, hintLine, original, target, suggestion: "直し",
    before: "", after: "", message: "", category: "typo", label: "誤字脱字",
  };
}
function store(...rows: object[]): void {
  files.set(STORE, new TextEncoder().encode(rows.map((row) => `${JSON.stringify(row)}\n`).join("")));
}
const first = (): object => finding("a", "本文/第1話.txt", "彼は走てた。", "走てた", 1);
const second = (): object => finding("b", "本文/第1話.txt", "空は早い。", "早い", 2);

describe("原稿1枚の波線", () => {
  let changed = 0;
  let shown = true;
  let lines: InstanceType<typeof ManuscriptFindingLines>;
  const words = (): string[] => lines.linesFor(TEXT).map((line) => TEXT.slice(line.start, line.end));

  beforeEach(() => {
    vi.useFakeTimers();
    files.clear();
    reads = 0;
    changed = 0;
    shown = true;
    lines = new ManuscriptFindingLines({
      work: () => work,
      filePath: () => `${FOLDER}/本文/第1話.txt`,
      shown: () => shown,
      changed: () => changed++,
    });
  });
  afterEach(() => {
    lines.dispose();
    vi.useRealTimers();
  });
  const written = async (): Promise<void> => {
    notifyWorkRecordWritten(STORE);
    await vi.advanceTimersByTimeAsync(200);
  };

  test("この原稿の指摘だけに引く。ほかの話の指摘は混ぜない", async () => {
    store(first(), second(), finding("c", "本文/第2話.txt", "彼は走てた。", "彼", 1));
    await lines.reload();
    expect(words()).toEqual(["走てた", "早い"]);
    expect(changed).toBe(1);
  });

  test("直す・見送るとその線だけが消え、元に戻すとまた出る", async () => {
    store(first(), second());
    await lines.reload();
    const decision = (status: string): object => ({ kind: "decision", findingId: "a", time: now(), status, note: "" });
    for (const status of ["dismissed", "accepted"]) {
      store(first(), second(), decision(status));
      await written();
      expect(words()).toEqual(["早い"]);
    }
    store(first(), second(), decision("dismissed"), decision("pending"));
    await written();
    expect(words()).toEqual(["走てた", "早い"]);
  });

  test("続けて書かれても、読み直しは1回にまとめる", async () => {
    store(first());
    for (let i = 0; i < 10; i++) notifyWorkRecordWritten(STORE);
    await vi.advanceTimersByTimeAsync(200);
    expect(reads).toBe(1);
  });

  test("本文や、ほかの記録が書かれただけでは読み直さない", async () => {
    notifyWorkRecordWritten(`${FOLDER}/本文/第1話.txt`);
    notifyWorkRecordWritten("C:/別の作品/.aiwriter/findings.jsonl");
    await vi.advanceTimersByTimeAsync(200);
    expect(reads).toBe(0);
  });

  test("指摘が1件も無いままなら、画面へは何も送らない", async () => {
    await lines.reload();
    await written();
    expect(changed).toBe(0);
  });

  test("切ってあれば線は無く、入れれば出る", async () => {
    store(first());
    await lines.reload();
    shown = false;
    expect(words()).toEqual([]);
    shown = true;
    expect(words()).toEqual(["走てた"]);
  });

  test("閉じたあとは、書かれても読まない", async () => {
    lines.dispose();
    await written();
    expect(reads).toBe(0);
  });
});

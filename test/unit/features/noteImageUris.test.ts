import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as nodePath from "node:path";
import * as vscode from "vscode";
import {
  NOTE_IMAGE_RECHECK_MS,
  noteImageUrisFor,
  type NoteImageSeen,
} from "../../../src/features/manuscriptEditor";

/**
 * 原稿（note）の書く面の画像の行に出す画像の場所（設計書6.69「書く面の見たまま編集」）。
 *
 * - 作品フォルダーの中に在る画像だけを渡す（外・http・無いファイルは渡さない。画面は字のまま見せる）
 * - 在ると分かった画像は覚えたまま、無かった画像は少し置いてから確かめ直す（打つたびに確かめない）
 *
 * ファイルの有無は `vscode.workspace.fs.stat` の偽物で決める（実際のファイルは作らない）。
 */

const work = nodePath.resolve("/作品");
const docPath = nodePath.join(work, "本文", "1.md");

/** 在ることにするファイル（道） */
let existing = new Set<string>();
/** stat を呼んだ回数（道ごと） */
let stats: string[] = [];

const fs = vscode.workspace.fs as unknown as Record<string, unknown>;
const savedStat = fs.stat;

beforeEach(() => {
  existing = new Set<string>();
  stats = [];
  fs.stat = async (uri: vscode.Uri) => {
    stats.push(uri.fsPath);
    // 偽の Uri.file はドライブの字を小文字にするので、大小を区別せずに比べる
    const wanted = nodePath.normalize(uri.fsPath).toLowerCase();
    if (![...existing].some((known) => known.toLowerCase() === wanted)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return { type: 1, ctime: 0, mtime: 0, size: 1 };
  };
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
});

afterEach(() => {
  fs.stat = savedStat;
  vi.useRealTimers();
});

function documentOf(text: string): vscode.TextDocument {
  return { uri: vscode.Uri.file(docPath), getText: () => text } as unknown as vscode.TextDocument;
}

const panel = {
  webview: { asWebviewUri: (uri: vscode.Uri) => ({ toString: () => "webview:" + uri.fsPath }) },
} as unknown as vscode.WebviewPanel;

function inWork(...parts: string[]): string {
  return nodePath.normalize(nodePath.join(work, ...parts));
}

describe("noteImageUrisFor", () => {
  it("作品フォルダーの中に在る画像だけを渡す（外・http・無いファイルは渡さない）", async () => {
    existing.add(inWork("本文", "a.png"));
    existing.add(nodePath.normalize(nodePath.resolve("/外.png")));
    const text = [
      "![在る](a.png)",
      "![外](../../外.png)",
      "![網](https://example.com/b.png)",
      "![無い](c.png)",
      "文の途中の![画像](a.png)は行の画像ではない",
    ].join("\n");
    const out = await noteImageUrisFor(documentOf(text), panel, work, new Map());
    expect(Object.keys(out)).toEqual(["a.png"]);
    expect(out["a.png"].toLowerCase()).toBe(("webview:" + inWork("本文", "a.png")).toLowerCase());
  });

  it("作品フォルダーが分からなければ、何も渡さない", async () => {
    existing.add(inWork("本文", "a.png"));
    expect(await noteImageUrisFor(documentOf("![在る](a.png)"), panel, undefined, new Map())).toEqual({});
    expect(stats).toEqual([]);
  });

  it("在ると分かった画像は覚えたまま（2回目は確かめない）", async () => {
    existing.add(inWork("本文", "a.png"));
    const cache = new Map<string, NoteImageSeen>();
    await noteImageUrisFor(documentOf("![在る](a.png)"), panel, work, cache);
    expect(stats.length).toBe(1);
    vi.advanceTimersByTime(NOTE_IMAGE_RECHECK_MS * 10);
    const out = await noteImageUrisFor(documentOf("![在る](a.png)\n本文"), panel, work, cache);
    expect(stats.length).toBe(1);
    expect(Object.keys(out)).toEqual(["a.png"]);
  });

  it("無かった画像は、少し置くまで確かめ直さず、置いたら確かめ直す（置いたファイルが出る）", async () => {
    const cache = new Map<string, NoteImageSeen>();
    expect(await noteImageUrisFor(documentOf("![無い](c.png)"), panel, work, cache)).toEqual({});
    expect(stats.length).toBe(1);
    // すぐあとに打った：確かめない
    existing.add(inWork("本文", "c.png"));
    vi.advanceTimersByTime(NOTE_IMAGE_RECHECK_MS - 1);
    expect(await noteImageUrisFor(documentOf("![無い](c.png)"), panel, work, cache)).toEqual({});
    expect(stats.length).toBe(1);
    // 間を置いた：確かめ直して、置いたファイルが出る
    vi.advanceTimersByTime(1);
    const out = await noteImageUrisFor(documentOf("![無い](c.png)"), panel, work, cache);
    expect(stats.length).toBe(2);
    expect(Object.keys(out)).toEqual(["c.png"]);
  });

  it("覚えたあとでファイルが消えても、渡し続ける（今の作り。確かめ直さない）", async () => {
    existing.add(inWork("本文", "a.png"));
    const cache = new Map<string, NoteImageSeen>();
    await noteImageUrisFor(documentOf("![在る](a.png)"), panel, work, cache);
    existing.clear();
    vi.advanceTimersByTime(NOTE_IMAGE_RECHECK_MS * 10);
    expect(Object.keys(await noteImageUrisFor(documentOf("![在る](a.png)"), panel, work, cache))).toEqual(["a.png"]);
  });
});

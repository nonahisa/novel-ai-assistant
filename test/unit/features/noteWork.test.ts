import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ConfigurationTarget, Uri, window, workspace } from "../support/vscodeStub";
import { realDiskFs } from "../support/realDiskFs";
import { removeTempFolder } from "../support/tempFolder";
import type { WorkEntry } from "../../../src/models/types";
import { MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE as NOTE } from "../../../src/core/manuscriptViewTypes";
import { rememberFace } from "../../../src/core/manuscriptFaceStore";
import { readNoteWork } from "../../../src/core/noteWorkStore";
import { noteWorkForNewEpisode, syncNoteAssociations } from "../../../src/features/noteWork";

/**
 * 「この作品は note の記事」を訊く・覚える・VS Code の割り当てへ写す（作者の頼み 2026-12-26、台帳 D0081。
 * 設計書6.69）。作品の設定は本物のディスク、VS Code の設定だけが作り物。
 */

let root: string;
let shelf: string;
let asked: string[];
let answer: string | undefined;
let details: string[];
let warned: string[];
let associations: Record<string, unknown> | undefined;
let updates: unknown[][];
let updateError: Error | undefined;
const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, config: workspace.getConfiguration };

function makeWork(name: string, extra: Record<string, unknown> = {}): WorkEntry {
  const folderPath = join(shelf, name);
  mkdirSync(join(folderPath, ".aiwriter"), { recursive: true });
  writeFileSync(
    join(folderPath, ".aiwriter", "config.json"),
    JSON.stringify({ schemaVersion: "0.1", workTitle: name, manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z", ...extra })
  );
  return { id: name, title: name, folderPath, registeredAt: "" };
}
const openFolder = (...folders: string[]) =>
  void ((workspace as unknown as { workspaceFolders: unknown }).workspaceFolders = folders.map((one) => ({ uri: Uri.file(one) })));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "novelai-notework-"));
  shelf = join(root, "書庫");
  mkdirSync(shelf);
  asked = [];
  answer = undefined;
  associations = { "*.csv": "a.b" };
  updates = [];
  updateError = undefined;
  workspace.fs = realDiskFs({});
  openFolder(shelf);
  details = [];
  warned = [];
  window.showWarningMessage = (async (text: string) => void warned.push(text)) as unknown as typeof window.showWarningMessage;
  window.showInformationMessage = (async (text: string, options?: { detail?: string }) => {
    asked.push(text);
    details.push(options?.detail ?? "");
    return answer;
  }) as unknown as typeof window.showInformationMessage;
  workspace.getConfiguration = (() => ({
    get: (_key: string, fallback: unknown) => fallback,
    inspect: () => ({ workspaceValue: associations, globalValue: { "*.md": "user.editor" } }),
    update: async (...args: unknown[]) => {
      if (updateError) throw updateError;
      updates.push(args);
      associations = args[1] as typeof associations;
    },
  })) as unknown as typeof workspace.getConfiguration;
});
afterEach(() => {
  window.showInformationMessage = saved.info;
  window.showWarningMessage = saved.warn;
  workspace.getConfiguration = saved.config;
  (workspace as unknown as { workspaceFolders: unknown }).workspaceFolders = undefined;
  removeTempFolder(root);
});

const KEY = "file:/**/note_hisa/本文/**/*.md";

describe("新規投稿のときに訊く", () => {
  test("note_ で始まる作品で1回だけ訊き、「はい」で覚えて割り当ての1行を足す", async () => {
    const work = makeWork("note_hisa");
    answer = "はい";
    expect(await noteWorkForNewEpisode(work)).toBe(true);
    expect(await noteWorkForNewEpisode(work)).toBe(true);
    expect(asked).toHaveLength(1);
    // 作者全体の設定ではなく、開いているフォルダーの設定へ。ほかの行と、全体の設定の行は写さない
    expect(updates).toEqual([["editorAssociations", { "*.csv": "a.b", [KEY]: NOTE }, ConfigurationTarget.Workspace]]);
  });

  test("「いいえ」も覚え、2回目は訊かない", async () => {
    const work = makeWork("note_hisa");
    answer = "いいえ";
    expect(await noteWorkForNewEpisode(work)).toBe(false);
    expect(await noteWorkForNewEpisode(work)).toBe(false);
    expect(asked).toHaveLength(1);
    expect(updates).toEqual([]);
  });

  test("窓を閉じたら覚えず、投稿も作らない。小説の作品では訊かない", async () => {
    const work = makeWork("note_hisa");
    expect(await noteWorkForNewEpisode(work)).toBe("cancelled");
    expect(await readNoteWork(work)).toBeUndefined();
    expect(await noteWorkForNewEpisode(makeWork("氷の街"))).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  test("答えを覚えられなくても、答えたとおりに投稿を作れる。覚えられなかったことを1文で言う", async () => {
    const work = makeWork("note_hisa");
    removeTempFolder(join(work.folderPath, ".aiwriter"));
    answer = "はい";
    expect(await noteWorkForNewEpisode(work)).toBe(true);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("保存できなかった");
    answer = "いいえ";
    expect(await noteWorkForNewEpisode(work)).toBe(false);
    answer = undefined;
    expect(await noteWorkForNewEpisode(work)).toBe("cancelled");
    expect(warned).toHaveLength(2);
  });

  test("割り当てを足せない作品では、ファイル一覧からも note で開くと言わず、わけを言う", async () => {
    const inside = makeWork("note_hisa");
    await noteWorkForNewEpisode(inside);
    expect(details[0]).toContain("ファイル一覧から開いたときも note の画面で開きます");
    openFolder(join(root, "ほか"));
    await noteWorkForNewEpisode(inside);
    expect(details[1]).not.toContain("開いたときも note の画面で開きます");
    expect(details[1]).toContain("いま開いているフォルダーの中にない");
  });

  test("足すつもりで書けなかったときも、わけを言う", async () => {
    updateError = new Error("読み取り専用です");
    answer = "はい";
    expect(await noteWorkForNewEpisode(makeWork("note_hisa"))).toBe(true);
    expect(warned).toEqual([expect.stringContaining("読み取り専用です")]);
  });

  test("設定ファイルが無い・壊れている作品では書かず、壊れたファイルも直さない", async () => {
    const work = makeWork("note_hisa");
    const config = join(work.folderPath, ".aiwriter", "config.json");
    writeFileSync(config, "{ 壊れた");
    answer = "はい";
    await expect(noteWorkForNewEpisode(work)).rejects.toThrow();
    expect(readFileSync(config, "utf8")).toBe("{ 壊れた");
    expect(updates).toEqual([]);
  });
});

describe("起動のときに、もう1台の印を割り当てへ写す", () => {
  test("もう合っていれば書かない。外れた印の1行だけを消す。決めていない作品には触らない", async () => {
    let work = makeWork("note_hisa", { noteArticles: true });
    await syncNoteAssociations([work]);
    await syncNoteAssociations([work]);
    expect(updates).toHaveLength(1);
    await rememberFace(work, "vertical");
    await syncNoteAssociations([work]);
    expect(associations).toEqual({ "*.csv": "a.b" });
    associations = { [KEY]: NOTE };
    work = makeWork("note_hisa");
    await syncNoteAssociations([work]);
    expect(associations).toEqual({ [KEY]: NOTE });
  });

  test("開いているフォルダーの外の作品では、何もしない", async () => {
    const work = makeWork("note_hisa", { noteArticles: true });
    openFolder(join(root, "ほか"));
    await syncNoteAssociations([work]);
    expect(updates).toEqual([]);
  });

  test("設定を書けなくても投げず、わけを作品のログに残す", async () => {
    const work = makeWork("note_hisa", { noteArticles: true });
    updateError = new Error("読み取り専用です");
    await syncNoteAssociations([work]);
    const log = join(work.folderPath, ".aiwriter", "logs");
    await expect.poll(() => existsSync(log)).toBe(true);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { realDiskFs } from "../support/realDiskFs";
import { removeTempFolder } from "../support/tempFolder";
import type { WorkEntry } from "../../../src/models/types";
import type { ManuscriptFace } from "../../../src/core/manuscriptFace";
import {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE as HORIZONTAL,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE as NOTE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE as SCRIPT,
  MANUSCRIPT_EDITOR_VIEW_TYPE as VERTICAL,
} from "../../../src/core/manuscriptViewTypes";
import { announceManuscriptFace, chooseManuscriptFace, explainManuscriptFace, onRememberedFace, refreshRememberedFace } from "../../../src/features/manuscriptFaceChoice";
import { openingViewTypeOf, setOpeningKindAppearance } from "../../../src/features/openingFace";

/**
 * 作者が選んだ画面を記録し、次に開く入口へ効かせる（設計書6.25.5。台帳 D0286・D0290）。作品の設定は本物のディスク。
 */
let root: string;
let warned: string[];
let kindVertical: boolean | undefined;
const savedWarn = window.showWarningMessage;
const savedInfo = window.showInformationMessage;

function makeWork(name: string, extra: Record<string, unknown> = {}): WorkEntry {
  const folderPath = join(root, name);
  mkdirSync(join(folderPath, ".aiwriter"), { recursive: true });
  writeFileSync(
    configOf(folderPath),
    JSON.stringify({ schemaVersion: "0.1", workTitle: name, manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z", ...extra })
  );
  return { id: name, title: name, folderPath, registeredAt: "" };
}
const configOf = (folder: string): string => join(folder, ".aiwriter", "config.json");
const opens = (work: WorkEntry, file = "001.md", answeredNote = false): Promise<string> =>
  openingViewTypeOf(work, join(work.folderPath, "本文", file), answeredNote);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "novelai-opening-"));
  workspace.fs = realDiskFs({});
  warned = [];
  kindVertical = undefined;
  window.showWarningMessage = (async (text: string) => void warned.push(text)) as unknown as typeof window.showWarningMessage;
  setOpeningKindAppearance({ of: () => (kindVertical === undefined ? {} : { vertical: kindVertical }) });
});
afterEach(() => {
  window.showWarningMessage = savedWarn;
  window.showInformationMessage = savedInfo;
  setOpeningKindAppearance(undefined);
  removeTempFolder(root);
});

describe("開く入口", () => {
  test("選んだ作品は選んだ画面、選んでいない作品は種類で最後に選んだ向き。選び済みの作品は動かない", async () => {
    const chosen = makeWork("選んだ作品");
    const other = makeWork("まだの作品");
    expect(await opens(other)).toBe(HORIZONTAL);
    await chooseManuscriptFace(chosen, "horizontal");
    kindVertical = true;
    expect(await opens(other)).toBe(VERTICAL);
    expect(await opens(chosen)).toBe(HORIZONTAL);
    await chooseManuscriptFace(chosen, "note");
    expect(await opens(chosen)).toBe(NOTE);
    expect(await opens(chosen, "001.txt")).toBe(HORIZONTAL);
  });

  test("「はい」を保存できなかった回も、答えたとおりに note で開く。台本は脚本", async () => {
    expect(await opens(makeWork("まだの作品"), "001.md", true)).toBe(NOTE);
    expect(await opens(makeWork("台本", { kind: "script" }))).toBe(SCRIPT);
    expect(await openingViewTypeOf(undefined, "C:/外/001.md")).toBe(HORIZONTAL);
  });
});

describe("記録と知らせ", () => {
  test("続けて選んでも順番に書き、最後に選んだ画面が残る。見張りの読み直しは、書き終わってから", async () => {
    const work = makeWork("作品");
    const told: Array<[ManuscriptFace | undefined, unknown]> = [];
    const listening = onRememberedFace((_work, face, source) => void told.push([face, source]));
    const all = [chooseManuscriptFace(work, "vertical", "左"), chooseManuscriptFace(work, "horizontal", "左"), refreshRememberedFace(work)];
    await Promise.all(all);
    listening.dispose();
    expect(told).toEqual([["vertical", "左"], ["horizontal", "左"], ["horizontal", undefined]]);
    expect(JSON.parse(readFileSync(configOf(work.folderPath), "utf8"))).toMatchObject({ manuscriptFace: { face: "horizontal" } });
  });

  test("設定が壊れていれば書かずに知らせ、次の選択は止めない", async () => {
    const work = makeWork("作品");
    const good = readFileSync(configOf(work.folderPath), "utf8");
    writeFileSync(configOf(work.folderPath), "{ 壊れた");
    expect(await chooseManuscriptFace(work, "vertical")).toBeUndefined();
    expect(warned).toEqual([expect.stringContaining("次に開く画面は、変更前のままです")]);
    writeFileSync(configOf(work.folderPath), good);
    expect(await chooseManuscriptFace(work, "vertical")).toMatchObject({ kind: "written" });
  });

  test("替わったことを1行で知らせ、［元に戻す］で、作品と種類の記録を前へ戻して開いている原稿へ伝える", async () => {
    const work = makeWork("作品", { noteArticles: true });
    const shown: unknown[][] = [];
    let answer: string | undefined;
    window.showInformationMessage = (async (...args: unknown[]) => {
      shown.push(args);
      return answer;
    }) as unknown as typeof window.showInformationMessage;
    const told: Array<ManuscriptFace | undefined> = [];
    const listening = onRememberedFace((_work, face) => void told.push(face));
    const kindUndone = vi.fn(async () => undefined);

    const first = await chooseManuscriptFace(work, "vertical");
    if (first?.kind !== "written") throw new Error("書けていない");
    announceManuscriptFace(work, "vertical", first.before, kindUndone);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shown).toEqual([["「作品」は、これから縦書で開きます。", "元に戻す"]]);
    expect(await opens(work)).toBe(VERTICAL);

    answer = "元に戻す";
    announceManuscriptFace(work, "vertical", first.before, kindUndone);
    await vi.waitFor(() => expect(told).toEqual(["vertical", "note"]));
    expect(await opens(work)).toBe(NOTE);
    expect(kindUndone).toHaveBeenCalledTimes(1);

    // もう別の画面を選んでいたら、古い知らせの［元に戻す］は何もしない
    await chooseManuscriptFace(work, "horizontal");
    announceManuscriptFace(work, "vertical", first.before, kindUndone);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await opens(work)).toBe(HORIZONTAL);
    expect(kindUndone).toHaveBeenCalledTimes(1);
    announceManuscriptFace(work, "note", {});
    expect(shown.at(-1)?.[0]).toBe("「作品」は、これから note で開きます。");
    listening.dispose();
  });

  test("メニューから外した「note の記事」がパレットから呼ばれたら、いまの画面と替え方を1文で示す。何も書かない", async () => {
    const shown: string[] = [];
    window.showInformationMessage = (async (text: string) => void shown.push(text)) as unknown as typeof window.showInformationMessage;
    const work = makeWork("日々", { noteArticles: true });
    const before = readFileSync(configOf(work.folderPath), "utf8");
    await explainManuscriptFace(work);
    await explainManuscriptFace(makeWork("氷の街"));
    expect(shown).toEqual([
      "「日々」の原稿は note で開きます。変更するときは、原稿を開き、VS Code の「エディターを再度開く」で画面を選択してください。",
      "「氷の街」の原稿を開く画面は、まだ選択していません。選択するときは、原稿を開き、VS Code の「エディターを再度開く」で画面を選択してください。",
    ]);
    expect(readFileSync(configOf(work.folderPath), "utf8")).toBe(before);
  });

  test("設定ファイルの無い作品では、書かずに知らせも出さない（種類の記録に従う）", async () => {
    const work: WorkEntry = { id: "x", title: "設定なし", folderPath: join(root, "設定なし"), registeredAt: "" };
    expect(await chooseManuscriptFace(work, "vertical")).toEqual({ kind: "notKept" });
    expect(warned).toEqual([]);
  });
});

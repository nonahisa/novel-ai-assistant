import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, window, workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { runTargetReader } from "../../../src/features/targetReader";
import { openTargetSheet } from "../../../src/features/targetSheet";
import { CHECK_COMPLETED, CHECK_FAILED } from "../../../src/core/proofreadingSuite";
import { READER_QUESTIONS, scoreReaderAnswers } from "../../../src/core/readerTarget";
import { extractAuthorBlock, isTargetSheetDoc } from "../../../src/core/targetSheetDoc";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * ターゲットシートの**作者の欄**（狙い・理由・作者が書き足した行）が、作り直しで
 * 初期値に戻らないこと（本物のディスク。設計書5.4・6.108.6、共通設計書2.8）。
 *
 * 紙を読めないのを「まだ無い」と扱い、欄を初期値にした新しい紙で上書きしていた。
 * 読んでから書くまでに作者が書き足した行も、読んだときの欄で押し戻していた。
 */

const BLOCK = "狙い：刺激層\n理由：速さで読ませたい\nメモ：第2部で変える";
const SHEET_TEXT = `# ターゲットシート\n\n<!-- 作者の欄 ここから -->\n${BLOCK}\n<!-- ここまで -->\n`;

/** 書き方の判断に答えてある作品（狙いが読めなくても、紙は作られる） */
const answers = READER_QUESTIONS.map(() => 2);
const profile = {
  schemaVersion: "1",
  declared: { scores: scoreReaderAnswers(answers), answers, updatedAt: "2026-12-24T00:00:00.000Z" },
};

let folder = "";
let sheet = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
let warnings: string[];
const original = {
  fs: workspace.fs,
  warning: window.showWarningMessage,
  quickPick: window.showQuickPick,
  inputBox: window.showInputBox,
  executeCommand: commands.executeCommand,
};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "targetSheet_"));
  sheet = join(folder, "設定", "ターゲットシート.md");
  await mkdir(join(folder, "設定"), { recursive: true });
  await writeFile(sheet, SHEET_TEXT);
  work = { id: `w-${basename(folder)}`, title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  workspace.textDocuments.length = 0;
  warnings = [];
  window.showWarningMessage = (async (message: string) => {
    warnings.push(message);
    return undefined;
  }) as unknown as typeof window.showWarningMessage;
  commands.executeCommand = (async () => undefined) as unknown as typeof commands.executeCommand;
});

afterEach(async () => {
  workspace.fs = original.fs;
  workspace.textDocuments.length = 0;
  window.showWarningMessage = original.warning;
  window.showQuickPick = original.quickPick;
  window.showInputBox = original.inputBox;
  commands.executeCommand = original.executeCommand;
  await removeTempFolderAsync(folder);
});

const text = (): Promise<string> => readFile(sheet, "utf8");
const block = async (): Promise<string | undefined> => extractAuthorBlock(await text());

/** 紙の読みだけを、指定の回数だけ断らせる */
function holdSheet(times: number): void {
  let left = times;
  hooks.readFile = (file) => {
    if (basename(file) === basename(sheet) && left > 0) {
      left -= 1;
      throw heldByOtherApp(file);
    }
  };
}

type Item = { label: string };
/** 選択窓の答えを順に返す。`before` は、その窓が出ている間に外で起きること */
function answer(...steps: Array<(items: Item[]) => unknown>): void {
  window.showQuickPick = (async (items: Item[]) => {
    const next = steps.shift();
    if (!next) throw new Error("想定より多く選択画面が出た");
    return next(items);
  }) as unknown as typeof window.showQuickPick;
}

describe("作者の欄を、読めなかっただけで初期値に戻さない", () => {
  test("一瞬だけ読めなくても、欄を運び直す", async () => {
    holdSheet(1);
    expect(await openTargetSheet(work, { deviceId: "d", profile })).toBe(true);
    expect(await block()).toBe(BLOCK);
  });

  test("読めないままなら、書かずに止めて知らせる", async () => {
    holdSheet(Infinity);
    expect(await openTargetSheet(work, { deviceId: "d", profile })).toBe(false);
    expect(await text()).toBe(SHEET_TEXT);
    expect(warnings.join("\n")).toContain("ターゲットシート（設定/ターゲットシート.md）を読み込めないため");
  });

  test("「ターゲット読者」からも、選んでもらう前に止める", async () => {
    holdSheet(Infinity);
    answer();
    expect(await runTargetReader(work, {} as AIRegistry, { deviceId: "d" })).toBe(CHECK_FAILED);
    expect(await text()).toBe(SHEET_TEXT);
    expect(warnings).toHaveLength(1);
  });
});

describe("書く直前にも照らす", () => {
  test("材料を集めている間に作者が書き足した行を残す", async () => {
    const added = SHEET_TEXT.replace("第2部で変える", "第2部で変える\nメモ2：集めている間に書いた");
    let once = true;
    // 控え（推移）を書くのは、紙を読んだあと・紙を書く前
    hooks.writeFile = async (file) => {
      if (file.includes("履歴") && once) {
        once = false;
        await writeFile(sheet, added);
      }
    };
    expect(await openTargetSheet(work, { deviceId: "d" })).toBe(true);
    expect(once).toBe(false);
    expect(await block()).toBe(`${BLOCK}\nメモ2：集めている間に書いた`);
  });

  test("狙いを選んでいる間に作者が書き足した行を残し、選んだ狙いを入れる", async () => {
    window.showInputBox = (async () => "新しい理由") as unknown as typeof window.showInputBox;
    answer(
      (items) => items.find((item) => item.label.startsWith("1 狙い")),
      async (items) => {
        await writeFile(sheet, SHEET_TEXT.replace("第2部で変える", "第2部で変える\nメモ2：選んでいる間に書いた"));
        return items.filter((item) => item.label === "考察層");
      }
    );
    expect(await runTargetReader(work, {} as AIRegistry, { deviceId: "d" })).toBe(CHECK_COMPLETED);
    expect(await block()).toBe(
      "狙い：考察層\n理由：新しい理由\nメモ：第2部で変える\nメモ2：選んでいる間に書いた"
    );
  });

  test("その間に作者が自分の文書へ置き換えていたら、上書きしない", async () => {
    const own = "作者が自分で書いた、読者の覚え書き。\n";
    let once = true;
    hooks.writeFile = async (file) => {
      if (file.includes("履歴") && once) {
        once = false;
        await writeFile(sheet, own);
      }
    };
    expect(await openTargetSheet(work, { deviceId: "d" })).toBe(false);
    expect(await text()).toBe(own);
    expect(warnings.join("\n")).toContain("作者が書いたファイルのようです");
  });

  test("書きかけ（未保存）の欄があれば、選んでもらう前に保存を頼む", async () => {
    workspace.textDocuments.push({
      uri: { fsPath: sheet },
      isDirty: true,
      isClosed: false,
      getText: () => `${SHEET_TEXT}書きかけ`,
    } as never);
    answer();
    expect(await runTargetReader(work, {} as AIRegistry, { deviceId: "d" })).toBe(CHECK_FAILED);
    expect(await text()).toBe(SHEET_TEXT);
    expect(warnings.join("\n")).toContain("保存していない変更があります");
  });
});

test("作り直しても、前の紙は回復先に残る。無ければ新しく作る", async () => {
  expect(await openTargetSheet(work, { deviceId: "d" })).toBe(true);
  const kept = join(folder, "設定", ".novelai-recovery");
  const copies = await Promise.all((await readdir(kept)).map((name) => readFile(join(kept, name), "utf8")));
  expect(copies).toContain(SHEET_TEXT);

  await rm(sheet);
  expect(
    await openTargetSheet(work, { deviceId: "d", aim: { aims: ["lore_deep"], reason: "" } })
  ).toBe(true);
  expect(isTargetSheetDoc(await text())).toBe(true);
  expect(await block()).toBe("狙い：考察層\n\n理由：\n");
});

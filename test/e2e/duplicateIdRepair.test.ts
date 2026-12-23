/**
 * 2台で別々に足して番号が重なった人物を、設定資料パネルから直す（画面の自動テスト、設計書5.5.5.1・6.113）。
 *
 * 作者の答え（2026-12-23、選択肢）：「知らせを押すと、あとから作ったほうに空いた番号を付けます。
 * どちらの人物を指す記録かは確かめてもらいます」。見張るのは次のとおり。
 *
 * - 番号の重なった人物があると、設定資料パネルのタブの上に［番号の重なりの修正］が出る
 * - 途中の窓を Esc で閉じると、設定資料のファイルは1つも変わらない
 * - 先に作ったほう → 呼称の相手がどちらか → 確かめ、の順に答えると、2人とも一覧に並び、入口が消える
 * - 選んだ記録だけが新しい番号を指し、元のファイルは回復用の場所に残る（ファイルで見る）
 *
 * **AI は呼ばない。未実行**（2026-12-23 に書いた。作者がいるあいだはこの PC で流さない決まりのため）。
 *
 * 走らせ方：
 *   npm run build
 *   npx vitest run --config vitest.e2e.config.mts test/e2e/duplicateIdRepair.test.ts
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { emptyCharacter, type Character } from "../../src/models/character";
import { readJsonWhenPresent } from "./support/fileSettle";
import {
  charactersFolder,
  defaultCharactersFolder,
  settingsListRows,
  settingsPanelFrame,
  writeCharactersTo,
} from "./support/settingsFixture";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { pickQuickPickRow, quickPickRows, quickPickTitle, waitForQuickPick } from "./support/workbenchDom";

const OPEN_SETTINGS_KEY = "ctrl+alt+shift+f1";
const OPEN_SETTINGS_PRESS = "Control+Alt+Shift+F1";

const FIRST_MADE = "先に作った人物はどれですか";
const WHICH = "「呼称の相手」は、どちらのことですか（記録 1／1）";

function cast(): Character[] {
  return [
    {
      ...emptyCharacter("char_001", "月島灯"),
      addressTerms: [{ targetName: "栞", targetId: "char_002", forms: [], authorLocked: true }],
    },
    { ...emptyCharacter("char_002", "蓮"), appearedChapters: [1], authorNotes: "蓮のメモ" },
    { ...emptyCharacter("char_002", "栞"), appearedChapters: [2], authorNotes: "栞のメモ" },
  ];
}

const launchOptions: LaunchOptions = {
  keybindings: [{ key: OPEN_SETTINGS_KEY, command: "novelai.openSettingsPanel" }],
  // 起こす前に置く（起きてから書くと「外で変更されました」の知らせが揺れて出る）
  prepareWork: async ({ workFolder }) => {
    await writeCharactersTo(defaultCharactersFolder(workFolder), cast());
  },
};

async function openSettings(session: E2ESession): Promise<Frame> {
  await session.page.keyboard.press(OPEN_SETTINGS_PRESS);
  let panel: Frame | undefined;
  await waitUntil(
    async () => (panel = await settingsPanelFrame(session)) !== undefined,
    "設定資料パネルが開く",
    30_000
  );
  if (!panel) throw new Error("設定資料パネルの面が見つかりません");
  return panel;
}

/** 人物の置き場のファイル名と中身（回復用の場所は見ない） */
async function filesOf(folder: string): Promise<Record<string, string>> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await readFile(path.join(folder, name), "utf8")] as const))
  );
}

test("番号の重なった人物を、設定資料パネルの［番号の重なりの修正］から直せる", async () => {
  await withVsCode(
    "番号の重なりの修正",
    [{ name: "001_はじまり.md", text: "灯は蓮を見た。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openSettings(session);
      const entrance = frame.locator("#duplicate-ids-open");
      await waitUntil(() => entrance.isVisible(), "［番号の重なりの修正］が出る", 15_000);
      const folder = await charactersFolder(session);
      const before = await filesOf(folder);

      // ── 途中でやめる：2枚目の窓で Esc ──
      await entrance.click();
      const rows = await waitForQuickPick(page, FIRST_MADE);
      expect(rows.map((row) => row.label)).toEqual(expect.arrayContaining(["蓮", "栞"]));
      await pickQuickPickRow(page, "蓮");
      await waitForQuickPick(page, WHICH);
      await page.keyboard.press("Escape");
      await waitUntil(async () => (await quickPickTitle(page)) === undefined, "窓が閉じる", 5_000);
      await holdsFor(
        async () => JSON.stringify(await filesOf(folder)) === JSON.stringify(before),
        "途中でやめたら、人物のファイルは変わらない",
        2_000
      );

      // ── 最後まで答える ──
      await entrance.click();
      await waitForQuickPick(page, FIRST_MADE);
      await pickQuickPickRow(page, "蓮");
      await waitForQuickPick(page, WHICH);
      await pickQuickPickRow(page, "栞");
      await waitUntil(
        async () => (await quickPickRows(page)).some((row) => row.label.includes("修正")),
        "書く前の確かめが出る",
        10_000
      );
      await pickQuickPickRow(page, "修正");

      const shiori = await readJsonWhenPresent<Character>(path.join(folder, "char_003_栞.json"));
      expect(shiori).toMatchObject({ id: "char_003", name: "栞", authorNotes: "栞のメモ" });
      await waitUntil(
        async () => !(await readdir(folder)).includes("char_002_栞.json"),
        "元のファイルが回復用の場所へ移る",
        10_000
      );
      const after = await filesOf(folder);
      expect(after["char_002_蓮.json"]).toBe(before["char_002_蓮.json"]);
      expect(JSON.parse(after["char_001_月島灯.json"]).addressTerms[0].targetId).toBe("char_003");
      const kept = await readdir(path.join(folder, ".novelai-recovery"));
      expect(kept.filter((name) => name.endsWith(".bak"))).toHaveLength(2);

      await waitUntil(
        async () => {
          const list = (await settingsListRows(frame)).join("\n");
          return list.includes("蓮") && list.includes("栞") && !(await entrance.isVisible());
        },
        "2人とも一覧に並び、入口が消える",
        15_000
      );
    },
    launchOptions
  );
});

/**
 * 2台で別々に足して番号が重なった人物を、設定資料パネルから直す（画面の自動テスト、設計書5.5.5.1・6.113）。
 *
 * 作者の答え（2026-12-23、選択肢）：「知らせを押すと、あとから作ったほうに空いた番号を付けます。
 * どちらの人物を指す記録かは確かめてもらいます」。見張るのは次のとおり。
 *
 * - 番号の重なった人物があると、設定資料パネルのタブの上に［番号の重なりの修正］が出る
 * - 途中の窓を Esc で閉じると、設定資料のファイルは1つも変わらない
 * - はじめに「同じ人物か」を訊く。別の人物 → 先に作ったほう → 呼称の相手がどちらか → 確かめ、の順に答えると、2人とも一覧に並び、入口が消える
 * - 同じ人物と答えると、ファイルは1つも変わらず、2つを並べて開ける（1人を2台で別々に改名した場合）
 * - 直しが途中で止まったまま起こし直しても、入口が「途中で止まっています」と出て、続きから1件に直る
 *   （元のファイルが残っている形と、消えて番号はもう重なっていない形。控えと写しを先に置く）
 * - 直しが途中で止まって番号の持ち主が替わったあと、開いたままの欄を保存しても、別の人物に入らない
 *   （書きかけは欄に残る）
 * - 選んだ記録だけが新しい番号を指し、元のファイルは回復用の場所に残る（ファイルで見る）
 *
 * **AI は呼ばない。未実行**（2026-12-23 に書いた。作者がいるあいだはこの PC で流さない決まりのため）。
 *
 * 走らせ方：
 *   npm run build
 *   npx vitest run --config vitest.e2e.config.mts test/e2e/duplicateIdRepair.test.ts
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { DEVICE_ID_KEY } from "../../src/core/device";
import { hashText } from "../../src/core/hash";
import { emptyCharacter, type Character } from "../../src/models/character";
import { readJsonWhenPresent } from "./support/fileSettle";
import {
  charactersFolder,
  defaultCharactersFolder,
  openSettingsFold,
  settingsListRows,
  settingsPanelFrame,
  writeCharactersTo,
} from "./support/settingsFixture";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  editorGroupTabs,
  notificationTexts,
  pickQuickPickRow,
  pressNoticeButton,
  quickPickRows,
  quickPickTitle,
  waitForQuickPick,
} from "./support/workbenchDom";

const OPEN_SETTINGS_KEY = "ctrl+alt+shift+f1";
const OPEN_SETTINGS_PRESS = "Control+Alt+Shift+F1";

const SAME_OR_NOT = "この2件は、同じ人物ですか";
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

/** 1人（灯）を2台で別々に改名した2つ。書いてあることはほとんど同じ */
function renamedTwice(): Character[] {
  const note = "港町の灯台守の娘。幼いころに父を海で亡くし、それからは夜ごとに灯をともしている。";
  return [
    { ...emptyCharacter("char_001", "あかり"), authorNotes: note, updatedAt: "2026-12-22T01:00:00.000Z" },
    { ...emptyCharacter("char_001", "ともり"), authorNotes: `${note}左利き。`, updatedAt: "2026-12-23T01:00:00.000Z" },
  ];
}

function launchWith(characters: readonly Character[]): LaunchOptions {
  return {
    keybindings: [{ key: OPEN_SETTINGS_KEY, command: "novelai.openSettingsPanel" }],
    // 起こす前に置く（起きてから書くと「外で変更されました」の知らせが揺れて出る）
    prepareWork: async ({ workFolder }) => {
      await writeCharactersTo(defaultCharactersFolder(workFolder), characters);
    },
  };
}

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

      // ── 途中でやめる：3枚目の窓で Esc ──
      await entrance.click();
      await waitForQuickPick(page, SAME_OR_NOT);
      await pickQuickPickRow(page, "別の人物");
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
      await waitForQuickPick(page, SAME_OR_NOT);
      await pickQuickPickRow(page, "別の人物");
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
    launchWith(cast())
  );
});

test("同じ人物と答えると、ファイルは1つも変わらず、2つを並べて開ける", async () => {
  await withVsCode(
    "番号の重なり（同じ人物）",
    [{ name: "001_はじまり.md", text: "あかりは海を見た。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openSettings(session);
      const entrance = frame.locator("#duplicate-ids-open");
      await waitUntil(() => entrance.isVisible(), "［番号の重なりの修正］が出る", 15_000);
      const folder = await charactersFolder(session);
      // 回復用の場所が増えないことも見るので、フォルダーの並びも控える
      const state = async (): Promise<string> =>
        JSON.stringify([(await readdir(folder)).sort(), await filesOf(folder)]);
      const before = await state();

      await entrance.click();
      const rows = await waitForQuickPick(page, SAME_OR_NOT);
      // 書いてあることが重なっているので「同じ人物」が先頭に来る
      expect(rows[0]?.label).toContain("同じ人物");
      await pickQuickPickRow(page, "同じ人物");

      const shown = async (): Promise<string> => (await notificationTexts(page)).join("\n");
      await waitUntil(
        async () => (await shown()).includes("変えていません"),
        "変えていないことの知らせが出る",
        15_000
      );
      const text = await shown();
      expect(text).toContain("char_001_あかり.json");
      expect(text).toContain("char_001_ともり.json");
      expect(text).toContain("2026-12-2");

      await pressNoticeButton(page, "並べて表示");
      await waitUntil(
        async () =>
          (await editorGroupTabs(page))
            .flat()
            .some((name) => name.includes("char_001_あかり") && name.includes("char_001_ともり")),
        "2つのファイルを並べたタブが開く",
        15_000
      );
      await holdsFor(
        async () => (await state()) === before,
        "同じ人物と答えたら、人物のファイルは1つも変わらない",
        3_000
      );
    },
    launchWith(renamedTwice())
  );
});

const DEVICE = "e2e-device";
const noteFile = (workFolder: string): string =>
  path.join(workFolder, ".aiwriter", "cache", "duplicate-id-repair.json");

/**
 * 栞を char_002 → char_003 へ替える直しが、写しを置いた所で止まった作品。
 * `originalLeft` が false なら、そのあと元のファイルだけが同期で消えた形（番号は重なっていない）
 */
function stoppedLaunch(originalLeft: boolean): LaunchOptions {
  return {
    ...launchWith([]),
    globalState: { [DEVICE_ID_KEY]: DEVICE },
    prepareWork: async ({ workFolder }) => {
      const [akari, ren, shiori] = cast();
      const copy = { ...shiori, id: "char_003" };
      const folder = defaultCharactersFolder(workFolder);
      await writeCharactersTo(folder, [akari, ren, copy, ...(originalLeft ? [shiori] : [])]);
      const note = {
        version: 1,
        device: DEVICE,
        groups: [
          {
            directory: "characters",
            id: "char_002",
            keep: "settings/characters/char_002_蓮.json",
            moves: [
              {
                from: "settings/characters/char_002_栞.json",
                // `writeCharactersTo` が書く字と同じもの
                hash: hashText(JSON.stringify(shiori, null, 2)),
                newId: "char_003",
                to: "settings/characters/char_003_栞.json",
              },
            ],
          },
        ],
      };
      await mkdir(path.dirname(noteFile(workFolder)), { recursive: true });
      await writeFile(noteFile(workFolder), `${JSON.stringify(note, null, 2)}\n`, "utf8");
    },
  };
}

test.each([
  ["元のファイルが残っている", true],
  ["元のファイルが消え、番号はもう重なっていない", false],
])("途中で止まった直しを、起こし直したあとに入口から続けられる（%s）", async (name, originalLeft) => {
  await withVsCode(
    `番号の重なりの続き（${name}）`,
    [{ name: "001_はじまり.md", text: "灯は蓮を見た。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openSettings(session);
      const entrance = frame.locator("#duplicate-ids-open");
      await waitUntil(() => entrance.isVisible(), "［番号の重なりの修正］が出る", 15_000);
      expect(await frame.locator("#duplicate-ids-text").innerText()).toContain("途中で止まっています");
      const folder = await charactersFolder(session);

      // 「同じ人物か」「先に作ったのは」は訊き直さず、残った記録だけを訊く
      await entrance.click();
      await waitForQuickPick(page, WHICH);
      await pickQuickPickRow(page, "栞");
      await waitUntil(
        async () => (await quickPickRows(page)).some((row) => row.label.includes("修正")),
        "書く前の確かめが出る",
        10_000
      );
      await pickQuickPickRow(page, "修正");

      await waitUntil(
        async () => !(await entrance.isVisible()),
        "直し終えて、入口が消える",
        15_000
      );
      const after = await filesOf(folder);
      // 栞は1件だけ。止まる前に置いた写しがそのまま残る
      expect(Object.keys(after)).toEqual(["char_001_月島灯.json", "char_002_蓮.json", "char_003_栞.json"]);
      expect(JSON.parse(after["char_003_栞.json"])).toMatchObject({ id: "char_003", authorNotes: "栞のメモ" });
      expect(JSON.parse(after["char_001_月島灯.json"]).addressTerms[0].targetId).toBe("char_003");
      expect(await readdir(path.dirname(noteFile(session.workFolder)))).not.toContain("duplicate-id-repair.json");
      const list = await settingsListRows(frame);
      expect(list.filter((row) => row.includes("栞"))).toHaveLength(1);
    },
    stoppedLaunch(originalLeft)
  );
});

test("止まって番号の持ち主が替わったあと、開いたままの欄を保存しても、別の人物は変わらない", async () => {
  await withVsCode(
    "番号の重なり（開いたままの保存）",
    [{ name: "001_はじまり.md", text: "灯は蓮を見た。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openSettings(session);
      const folder = await charactersFolder(session);
      // どちらが一覧に出るかは、フォルダーの並びしだい。出ているほうを開く
      const rowOf = (name: string) => frame.locator("#list .item", { hasText: name });
      await waitUntil(
        async () => (await rowOf("栞").count()) + (await rowOf("蓮").count()) === 1,
        "番号の重なった2人のうち、1人だけが一覧に出る",
        15_000
      );
      const opened = (await rowOf("栞").count()) === 1 ? "栞" : "蓮";
      const other = opened === "栞" ? "蓮" : "栞";
      await rowOf(opened).click();
      const notes = frame.locator('#detail [data-field="authorNotes"]');
      await waitUntil(async () => (await notes.count()) === 1, "作者メモの欄が出る", 10_000);
      await openSettingsFold(frame, "メモ");
      await notes.fill("書きかけのメモ");

      // ── 新しい番号の写しと控えができ、元のファイルだけが消えた形（外からの変更として届く） ──
      const original = path.join(folder, `char_002_${opened}.json`);
      const text = await readFile(original, "utf8");
      await mkdir(path.dirname(noteFile(session.workFolder)), { recursive: true });
      await writeFile(
        noteFile(session.workFolder),
        JSON.stringify({
          version: 1,
          device: DEVICE,
          groups: [
            {
              directory: "characters",
              id: "char_002",
              keep: `settings/characters/char_002_${other}.json`,
              moves: [
                {
                  from: `settings/characters/char_002_${opened}.json`,
                  hash: hashText(text),
                  newId: "char_003",
                  to: `settings/characters/char_003_${opened}.json`,
                },
              ],
            },
          ],
        }),
        "utf8"
      );
      await writeFile(
        path.join(folder, `char_003_${opened}.json`),
        text.replace('"id": "char_002"', '"id": "char_003"'),
        "utf8"
      );
      await rm(original);
      await pressNoticeButton(page, "読み込み直すだけ");
      await waitUntil(
        async () => (await rowOf("栞").count()) === 1 && (await rowOf("蓮").count()) === 1,
        "読み直して、2人とも一覧に出る",
        15_000
      );

      const before = await filesOf(folder);
      await frame.locator("#detail .saverow").getByRole("button", { name: "保存", exact: true }).click();
      await waitUntil(
        async () => (await frame.locator("#status").innerText()).includes("何も変えていません"),
        "保存を断った知らせが出る",
        10_000
      );
      await holdsFor(
        async () => JSON.stringify(await filesOf(folder)) === JSON.stringify(before),
        "どの人物のファイルも変わらない",
        2_000
      );
      expect(JSON.parse(before[`char_002_${other}.json`])).toMatchObject({ name: other, authorNotes: `${other}のメモ` });
      expect(await notes.inputValue()).toBe("書きかけのメモ");
    },
    { ...launchWith(cast()), globalState: { [DEVICE_ID_KEY]: DEVICE } }
  );
});

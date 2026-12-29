/**
 * 前に出ている原稿を書き換える操作は、メニューで選んだ作品と違う作品の原稿なら止まる（画面の自動テスト、設計書6.124.5）。
 *
 * 作品Bの .md を素のエディターで前に出し、メニューで画面テストの作品を選んで「投稿サイトルビ取込」を押す。
 * どの作品の原稿が前に出ているかの知らせが出て、**作品Bの文書もファイルも変わらない**こと。
 * メニューを作品Bに替えて押せば、作品名とファイル名の入った確かめの窓が出て、作品Bの文書が直る（止めすぎていない）こと。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { pressSearchedMenuRow } from "./support/menuRows";
import { chooseWorkFromMenu, waitMenuWork } from "./support/selectedWork";
import { SIDEBAR_LAUNCH, showSidebar, treeRow } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  clearNotifications,
  dialogText,
  notificationTexts,
  pressDialogButton,
  pressWorkbenchKey,
  quickOpen,
  textEditorVisibleText,
} from "./support/workbenchDom";

const OTHER_TITLE = "作品B";
const OTHER_EPISODE = "001_別の作品.md";
const OTHER_TEXT = "　｜灯台《とうだい》の明かりが揺れた。\n";
const SITE_NOTATION = "｜灯台《とうだい》";
const OUR_NOTATION = "{灯台|とうだい}";
const REGISTER_OTHER_PRESS = "Control+Alt+Shift+KeyB";

test("作品Bの原稿が前に出ているとき、別の作品を選んだメニューから「投稿サイトルビ取込」を押しても、作品Bは1字も変わらない。作品Bに替えて押せば直せる", async () => {
  let otherFile = "";
  const registerOther: Record<string, unknown> = { key: "ctrl+alt+shift+b", command: "novelai.addWork", args: {} };
  const options: LaunchOptions = {
    settings: { ...SIDEBAR_LAUNCH.settings, "workbench.editorAssociations": { "*.md": "default" } },
    keybindings: [...SIDEBAR_LAUNCH.keybindings, registerOther],
    prepareWork: async ({ workFolder }) => {
      const otherFolder = path.join(path.dirname(workFolder), OTHER_TITLE);
      await mkdir(path.join(otherFolder, "本文"), { recursive: true });
      otherFile = path.join(otherFolder, "本文", OTHER_EPISODE);
      await writeFile(otherFile, OTHER_TEXT, "utf8");
      registerOther.args = { folderPath: otherFolder, title: OTHER_TITLE };
    },
  };
  await withVsCode(
    "前に出ている原稿が別の作品",
    [{ name: "001_港.md", text: "　港の娘は朝早く起きた。\n" }],
    async ({ page }) => {
      await pressWorkbenchKey(page, REGISTER_OTHER_PRESS);
      await showSidebar(page, E2E_WORK_TITLE);
      await waitUntil(async () => (await treeRow(page, OTHER_TITLE).count()) > 0, "作品一覧に作品Bの行が出る", 30_000);

      await quickOpen(page, OTHER_EPISODE);
      const shown = async (needle: string): Promise<boolean> => (await textEditorVisibleText(page)).includes(needle);
      await waitUntil(() => shown(SITE_NOTATION), "作品Bの話が素のエディターで開く", 20_000);
      await waitMenuWork(page, OTHER_TITLE, "作品Bの話を開くと");

      /* ── 別の作品を選んで押す：止まる ── */
      await chooseWorkFromMenu(page, E2E_WORK_TITLE);
      await clearNotifications(page);
      await pressSearchedMenuRow(page, "投稿サイトルビ取込");
      await waitUntil(
        async () => (await dialogText(page)) !== undefined || (await notificationTexts(page)).some((one) => one.includes("直していません")),
        "書き換えずに止めた知らせが出る",
        20_000
      );
      expect(await dialogText(page), "別の作品の原稿なのに、直すかの窓が出ました").toBeUndefined();
      const notice = (await notificationTexts(page)).join("\n");
      expect(notice).toContain(OTHER_EPISODE);
      expect(notice).toContain(`「${OTHER_TITLE}」`);
      await holdsFor(async () => (await shown(SITE_NOTATION)) && !(await shown(OUR_NOTATION)), "作品Bの文書が変わらない", 2_000);
      expect(await readFile(otherFile, "utf8")).toBe(OTHER_TEXT);

      /* ── 作品Bに替えて押す：確かめてから直る ── */
      await clearNotifications(page);
      await chooseWorkFromMenu(page, OTHER_TITLE);
      await pressSearchedMenuRow(page, "投稿サイトルビ取込");
      await waitUntil(async () => (await dialogText(page)) !== undefined, "直すかの窓が出る", 20_000);
      const asked = await dialogText(page);
      expect(asked).toContain(OTHER_TITLE);
      expect(asked).toContain(OTHER_EPISODE);
      await pressDialogButton(page, "直す");
      await waitUntil(() => shown(OUR_NOTATION), "作品Bの文書のルビが直る", 15_000);
    },
    options
  );
}, 240_000);

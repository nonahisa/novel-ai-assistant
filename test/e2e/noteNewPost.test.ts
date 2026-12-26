/**
 * 新規投稿を押すと、note の画面が開く（画面の自動テスト。作者の頼み 2026-12-26。設計書6.69）。
 *
 * - フォルダー名が note_ で始まる作品の新規投稿で「note の記事を書く作品ですか？」と1回だけ訊く
 * - ［はい］で、前の話が .txt でも新しい投稿は .md になり、原稿（note）で開く
 * - 2回目は訊かない
 *
 * `noteLaunch()` は使わない。あちらは全部の .md を原稿（note）に割り当てるので、直す前でも通ってしまう。
 * 写真：環境変数 NOVELAI_NOTE_SHOTS に置き場を渡す。AI・GitHub は呼ばない。
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { manuscriptFrames } from "./support/manuscriptFrame";
import { shootNoteFace } from "./support/noteFaceShots";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activeTabNames, dialogText, editorGroupTabs, pressDialogButton, tabNamesInclude } from "./support/workbenchDom";

const ADD_BINDING = { key: "ctrl+alt+shift+f6", command: "novelai.addEpisode" };
const ADD_PRESS = "Control+Alt+Shift+F6";

/** 名前の入力欄の初期値を読み、そのまま Enter で作る */
async function acceptName(page: Page, want: string): Promise<void> {
  const input = page.locator(".quick-input-widget input").first();
  await input.waitFor({ state: "visible", timeout: 15_000 });
  expect(await input.inputValue(), "新しい投稿の名前").toBe(want);
  await page.keyboard.press("Enter");
}

async function waitNoteFace(session: E2ESession, fileName: string): Promise<Frame> {
  const { page } = session;
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      if (!tabNamesInclude(await activeTabNames(page), fileName)) return false;
      for (const frame of await manuscriptFrames(page)) {
        if ((await frame.locator("#noteBar").count().catch(() => 0)) === 1 && (await frame.locator("#noteBar").isVisible().catch(() => false))) {
          found = frame;
          return true;
        }
      }
      return false;
    },
    `「${fileName}」が原稿（note）で開く`,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（タブ：${JSON.stringify(await editorGroupTabs(page))}／窓：${await dialogText(page)}）`);
  });
  return found!;
}

test("新規投稿：1回だけ訊き、［はい］で note の画面が開く", async () => {
  await withVsCode(
    "新規投稿で note の画面",
    [{ name: "001_はじめに.txt", text: "前からある記事です。\n" }],
    async (session) => {
      const { page } = session;
      await page.keyboard.press(ADD_PRESS);
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("note の記事を書く作品ですか"), "作品のことを訊く", 15_000);
      await shootNoteFace(page, "1-新規投稿で訊く窓");
      await pressDialogButton(page, "はい");
      await acceptName(page, "002.md");
      await waitNoteFace(session, "002.md");
      await shootNoteFace(page, "2-新規投稿がnoteの画面で開いた");

      const config = JSON.parse(await readFile(path.join(session.workFolder, ".aiwriter", "config.json"), "utf8")) as { noteArticles?: boolean };
      expect(config.noteArticles).toBe(true);
      // 前からある話には触らない
      expect((await readdir(session.manuscriptFolder)).filter((name) => /\.(txt|md)$/u.test(name)).sort()).toEqual(["001_はじめに.txt", "002.md"]);

      // 2回目は訊かず、すぐ名前の欄が出る
      await page.keyboard.press(ADD_PRESS);
      await acceptName(page, "003.md");
      await waitNoteFace(session, "003.md");
      expect(await dialogText(page)).toBeUndefined();
    },
    { workTitle: "note_画面テスト", keybindings: [ADD_BINDING] }
  );
}, 180_000);

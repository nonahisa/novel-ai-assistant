/**
 * 素のエディターで .txt の字を選んで傍点を押し、その場で .md にしたとき、選んだ字にだけ付く
 * （2026-12-27 のレビュー。設計書6.12.4）。
 *
 * .md にするとき中のルビの書き方を直すので、選んだ所より前にルビがあると字がずれる。前の範囲の
 * まま当てて、選んでいない字に傍点が付いていた。ずれたら付けずに開き、選び直してもらう。
 * 打ちかけの字は、名前を替える前に保存する
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { EDITOR_BOTTOM_PRESS, EDITOR_TOP_PRESS } from "./support/keys";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  activeTabNames,
  clearNotifications,
  focusTextEditor,
  notificationTexts,
  pressDialogButton,
  quickOpen,
  tabIsDirty,
  textEditorVisibleText,
} from "./support/workbenchDom";

const TXT = "001_朝.txt";
const MD = "001_朝.md";
const LAUNCH = {
  settings: { "workbench.editorAssociations": { "*.txt": "default", "*.md": "default" } },
  keybindings: [{ key: "ctrl+alt+shift+9", command: "novelai.addEmphasis", when: "editorTextFocus" }],
};

/** 先頭の行の `from` 字目から `length` 字を選んで傍点を押し、.md にする */
async function emphasize(session: E2ESession, from: number, length: number, expected: string): Promise<void> {
  const { page } = session;
  await quickOpen(page, TXT);
  await waitUntil(async () => (await textEditorVisibleText(page)).includes(expected), "素のエディターに本文が出る", 30_000);
  await clearNotifications(page);
  await focusTextEditor(page);
  await page.keyboard.press(EDITOR_TOP_PRESS);
  for (let i = 0; i < from; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < length; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Control+Alt+Shift+Digit9");
  await pressDialogButton(page, "このファイルを .md にする");
  await waitUntil(async () => (await activeTabNames(page)).some((name) => name.includes(MD)), ".md が前に開く", 30_000);
}

const saved = async (session: E2ESession): Promise<string> =>
  (await readFile(path.join(session.manuscriptFolder, MD), "utf8")).replace(/\r\n/g, "\n");

test("打ちかけのある .txt で選んで押すと、.md の選んだ字にだけ付き、打ちかけも残る", async () => {
  await withVsCode("素の傍点", [{ name: TXT, text: "彼は走った。\n二行目。\n" }], async (session) => {
    const { page } = session;
    await quickOpen(page, TXT);
    await waitUntil(async () => (await textEditorVisibleText(page)).includes("二行目"), "素のエディターに本文が出る", 30_000);
    await focusTextEditor(page);
    await page.keyboard.press(EDITOR_BOTTOM_PRESS);
    await page.keyboard.insertText("打ちかけ。");
    await waitUntil(async () => tabIsDirty(page, TXT), "未保存の印が付く");
    await emphasize(session, 2, 2, "二行目");
    await waitUntil(async () => (await textEditorVisibleText(page)).includes("彼は{{走っ}}た。"), "選んだ字に傍点が付く").catch(
      async (error: unknown) => {
        throw new Error(`${String(error)}（画面：${JSON.stringify(await textEditorVisibleText(page))}）`);
      }
    );
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(async () => (await saved(session)) === "彼は{{走っ}}た。\n二行目。\n打ちかけ。", "ファイルに入る").catch(
      async (error: unknown) => {
        throw new Error(`${String(error)}（ファイル：${JSON.stringify(await saved(session))}）`);
      }
    );
    expect(await readdir(session.manuscriptFolder)).not.toContain(TXT);
  }, LAUNCH);
}, 180_000);

test("前のルビの書き方が変わって字がずれたら、どこにも付けず、選び直すよう知らせる", async () => {
  await withVsCode("素の傍点のずれ", [{ name: TXT, text: "漢字《かんじ》と彼は走った。\n" }], async (session) => {
    const { page } = session;
    await emphasize(session, 11, 2, "走った");
    await waitUntil(async () => (await notificationTexts(page)).some((text) => text.includes("選び直して")), "選び直すよう知らせる").catch(async (error: unknown) => {
      throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}／画面：${JSON.stringify(await textEditorVisibleText(page))}）`);
    });
    await holdsFor(
      async () => (await saved(session)) === "{漢字|かんじ}と彼は走った。\n" && !(await tabIsDirty(page, MD)),
      "ずれているのに書き換えた",
      2_000
    );
  }, LAUNCH);
}, 180_000);

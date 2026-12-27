/**
 * 原稿（note）の箇条書きの段のキーが、本物の VS Code の側に取られないか（作者の決定 D0123。設計書6.69「箇条書きの階層」）。
 *
 * 見張ること：
 * 1. Tab・Ctrl+]（Mac は Cmd+]）で下げ、Shift+Tab・Ctrl+[ で上げる。番号も段ごとに続き、保存したファイルに入る。
 *    押したあとも焦点は書く面に残る（VS Code の行のインデントや、焦点の移動へ渡らない）
 * 2. 下げたあと Ctrl+Z 1回で戻り、保存したファイルが元と1バイトも違わない（改行が CRLF の原稿でも）
 *
 * 段の決まりは `noteListDepth.test.ts`（単体と、台だけの画面の試験）が見る。**AI は呼ばない。**
 */
import { readFile, writeFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteFile, noteLaunch, noteShownText, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_段の試し.md";
const ORIGINAL = ["# 段の試し", "", "1. 一つ目", "2. 二つ目", "  続き", "3. 三つ目", "", "ふつうの行", ""].join("\n");
const LOWERED = ORIGINAL.replace("2. 二つ目\n  続き\n3. 三つ目", "  1. 二つ目\n    続き\n2. 三つ目");

for (const keys of [
  { down: "Tab", up: "Shift+Tab" },
  { down: "ControlOrMeta+]", up: "ControlOrMeta+[" },
]) {
  test(`${keys.down} で下げて保存し、${keys.up} で戻る。焦点は書く面に残る`, async () => {
    await withVsCode(
      `原稿（note）の箇条書きの段：${keys.down}`,
      [{ name: EPISODE, text: ORIGINAL }],
      async (session) => {
        const { page } = session;
        const frame = await openNoteEpisode(session, EPISODE, "ふつうの行");
        await placeCaretAfter(frame, "二つ目");
        await page.keyboard.press(keys.down);
        await saveNoteUntil(session, EPISODE, LOWERED, "1段下がり、番号が段ごとに続く");
        await page.keyboard.insertText("です");
        await saveNoteUntil(session, EPISODE, LOWERED.replace("二つ目", "二つ目です"), "続けて打った字が同じ項目へ入る");
        await page.keyboard.press(keys.up);
        await saveNoteUntil(session, EPISODE, ORIGINAL.replace("二つ目", "二つ目です"), "1段上がり、番号も戻る");
      },
      noteLaunch()
    );
  }, 180_000);
}

test("下げたあと Ctrl+Z 1回で、CRLF の原稿も元と1バイトも違わない", async () => {
  await withVsCode(
    "原稿（note）の箇条書きの段：取り消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const file = noteFile(session, EPISODE);
      await writeFile(file, ORIGINAL.replace(/\n/g, "\r\n"));
      const bytesBefore = await readFile(file);
      const frame = await openNoteEpisode(session, EPISODE, "ふつうの行");
      const shownBefore = await noteShownText(frame);
      await placeCaretAfter(frame, "二つ目");
      await page.keyboard.press("Tab");
      await saveNoteUntil(session, EPISODE, LOWERED, "1段下がる");
      expect((await readFile(file, "utf8")).split("\n").slice(0, -1).every((line) => line.endsWith("\r")), "改行は CRLF のまま").toBe(true);
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await waitUntil(async () => (await noteShownText(frame)) === shownBefore, "1回の Ctrl+Z で画面が戻る", 10_000);
      await saveNoteUntil(session, EPISODE, ORIGINAL, "取り消して保存すると元の字");
      expect((await readFile(file)).equals(bytesBefore), "取り消して保存したファイルのバイト列が元と違います").toBe(true);
    },
    noteLaunch()
  );
}, 180_000);

/**
 * 原稿（note）の書式のキーを、続けて打つ流れで見る（作者の頼み 2026-12-20。設計書6.69「書式のキー」）。
 *
 * 見張ること：
 * 1. note のふつうの使い方：Ctrl+B → 変換 → もう一度 Ctrl+B → 変換で、太字から抜ける。
 *    そのあと Ctrl+Z で元と1バイトも違わない
 *
 * 抜けるカーソルは本文の上では閉じの記号の後ろにあるが、Chromium は打った字を太字の中へ入れる。
 * 変換の確定のあとで後ろへ移す作り（`noteLeftMove`）が、本物の VS Code の合図の順で働くかを見る。
 *
 * **AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import {
  composeInto,
  noteFile,
  noteLaunch,
  noteShownText,
  openNoteEpisode,
  saveNoteUntil,
} from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_キーの流れ.md";
const ORIGINAL = ["# キーの流れ", "", "駅前の商店街", "", "ふつうの行", ""].join("\n");

test("Ctrl+B → 変換 → もう一度 Ctrl+B → 変換で、太字から抜ける。Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "原稿（note）のキー：太字から抜ける",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "ふつうの行");
      const bytesBefore = await readFile(noteFile(session, EPISODE));
      const shownBefore = await noteShownText(frame);
      await placeCaretAfter(frame, "ふつうの行");
      const cdp = await page.context().newCDPSession(page);
      await page.keyboard.press("ControlOrMeta+KeyB");
      await waitUntil(
        async () => (await noteShownText(frame)).includes("ふつうの行****"),
        "太字の記号の対が入る",
        10_000
      );
      await composeInto(cdp, "太い");
      await waitUntil(
        async () => (await frame.locator("#compose span.nb").allInnerTexts()).includes("太い"),
        "確定した字が太字で出る",
        10_000
      );
      await page.keyboard.press("ControlOrMeta+KeyB");
      // 抜けたことは画面の字に出ないので、答えが当たる（面が組み直る）のを待ってから打つ
      await new Promise((resolve) => setTimeout(resolve, 800));
      await composeInto(cdp, "字");
      await saveNoteUntil(
        session,
        EPISODE,
        ORIGINAL.replace("ふつうの行", "ふつうの行**太い**字"),
        "2回目の Ctrl+B のあとは普通の字"
      );

      for (let i = 0; i < 12 && (await noteShownText(frame)) !== shownBefore; i++) {
        await page.keyboard.press("ControlOrMeta+KeyZ");
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      expect(await noteShownText(frame), "Ctrl+Z で戻した画面").toBe(shownBefore);
      await saveNoteUntil(session, EPISODE, ORIGINAL, "取り消して保存すると元の字");
      const bytesAfter = await readFile(noteFile(session, EPISODE));
      expect(bytesAfter.equals(bytesBefore), "取り消して保存したファイルのバイト列が元と違います").toBe(true);
    },
    noteLaunch()
  );
}, 180_000);

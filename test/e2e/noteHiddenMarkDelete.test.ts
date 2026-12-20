/**
 * 原稿（note）の隠した記号の隣の消し方（作者の決定 2026-12-20。設計書6.69「書く面の見たまま編集」）。
 *
 * 書く面は、太字の記号（`**`）を字のまま DOM に残して CSS で隠す。隠した記号の隣の字をブラウザに
 * 消させると、Chromium が隠した記号まで消し、対の片側だけが原稿に残っていた（1.24.4 でも同じ）。
 * どの位置・どの範囲で押しても正しい本文になるかは、画面を出さない Edge の総当たりと
 * `test/unit/core/noteLines.test.ts` が見る。ここで見るのは、本物の VS Code の中で、消した本文が
 * ファイルへ届き、Ctrl+Z で元に戻ること。**AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { placeCaretAfter, selectText } from "./support/manuscriptFrame";
import {
  composeInto, noteFile, noteLaunch, noteShownText, openNoteEpisode, saveNoteUntil,
} from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";

const EPISODE = "001_隠した記号.md";
const ORIGINAL = ["# 隠した記号", "", "左**太字**後の行。", "", "## 見出しの行", ""].join("\n");

test("太字の中の尻で Backspace を押しても太字の記号は消えず、Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "原稿（note）：隠した記号の隣の1字消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "後の行");
      const bytesBefore = await readFile(noteFile(session, EPISODE));
      const shownBefore = await noteShownText(frame);
      await placeCaretAfter(frame, "太字");
      await session.page.keyboard.press("Backspace");
      await saveNoteUntil(session, EPISODE, ORIGINAL.replace("**太字**", "**太**"), "見えている1字だけが消える");

      for (let i = 0; i < 6 && (await noteShownText(frame)) !== shownBefore; i++) {
        await session.page.keyboard.press("ControlOrMeta+KeyZ");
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

test("見出しの頭の字を選んで消す・その上に変換しても、見出しの印は残る", async () => {
  await withVsCode(
    "原稿（note）：隠した記号の隣の範囲",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "後の行");
      await selectText(frame, "見出");
      await session.page.keyboard.press("Delete");
      await saveNoteUntil(session, EPISODE, ORIGINAL.replace("見出しの行", "しの行"), "選んだ字だけが消える");
      await selectText(frame, "しの");
      const cdp = await session.page.context().newCDPSession(session.page);
      await composeInto(cdp, "次");
      await saveNoteUntil(session, EPISODE, ORIGINAL.replace("見出しの行", "次行"), "変換した字に置き換わり、印が残る");
    },
    noteLaunch()
  );
}, 180_000);

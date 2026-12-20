/**
 * **いまの作りでは落ちる見込みの再現**（2026-12-20、画面を出さない Edge で見つけた。1.24.4 でも同じ）。
 *
 * 原稿（note）の書く面は、太字の記号（`**`）を字のまま DOM に残して CSS で隠す。隠した記号の隣の字を
 * ブラウザに消させると、Chromium が隠した記号まで消し、対の片側だけが原稿に残る。
 * 設計書6.69 は「隠した記号の隣での1字消しが通らなければ作者へ知らせる」としているので、直し方が
 * 決まるまで、本物の VS Code で起きるかを確かめるために置く。**AI は呼ばない。**
 */
import { test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";

const EPISODE = "001_隠した記号.md";
const ORIGINAL = ["# 隠した記号", "", "左**太字**後の行。", ""].join("\n");

test("太字の中の尻で Backspace を押しても、太字の記号は消えない", async () => {
  await withVsCode(
    "原稿（note）：隠した記号の隣の1字消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "後の行");
      await placeCaretAfter(frame, "太字");
      await session.page.keyboard.press("Backspace");
      await saveNoteUntil(session, EPISODE, ORIGINAL.replace("**太字**", "**太**"), "見えている1字だけが消える");
    },
    noteLaunch()
  );
}, 180_000);

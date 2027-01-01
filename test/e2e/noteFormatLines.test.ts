/**
 * note の面で、行の書式が重ならず、文の中の書式が行をまたがない（受付 T0110・T0112。設計書6.69）。
 *
 * - 行を、行の終わりの改行ごと選んで（行の頭から Shift+↓）［太字］を押すと、その行だけが太字になる。
 *   選んだ範囲に改行が入るかは画面のカーソルの動きで決まるので、単体テストでは見られない
 * - 引用の行で［大見出し］を押すと、`>` が残らず見出しに替わる
 */
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_雨の日.md";
const TEXT = ["# 雨の日", "", "雨の商店街を歩いた。", "- 厚紙を買った。", "", "> 灯りの残る店もある。", ""].join("\n");

test("改行ごと選んだ行の［太字］はその行だけに付き、引用の行の［大見出し］は > を残さない", async () => {
  await withVsCode(
    "note の行をまたがない書式",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");

      await placeCaretAfter(frame, "雨の商店街");
      // 行の頭へ。Mac では Home が行の頭へ動かないので、字の数だけ戻る
      for (let i = 0; i < "雨の商店街".length; i++) await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Shift+ArrowDown");
      const picked = await frame.evaluate(() => window.getSelection()?.toString() ?? "");
      expect(picked, `行が選ばれていません：${JSON.stringify(picked)}`).toContain("雨の商店街を歩いた。");
      await frame.locator('button[data-note-format="bold"]').click();
      const bold = TEXT.replace("雨の商店街を歩いた。", "**雨の商店街を歩いた。**");
      await saveNoteUntil(session, EPISODE, bold, "選んだ行だけが太字になる");

      await placeCaretAfter(frame, "灯りの残る店");
      await frame.locator('button[data-note-format="heading2"]').click();
      await waitUntil(async () => (await frame.locator("#compose p.nl-h2:not(.nl-title)").count()) === 1, "引用の行が大見出しになる", 10_000);
      await saveNoteUntil(session, EPISODE, bold.replace("> 灯り", "## 灯り"), "引用の印が残らず、見出しに替わる");
    },
    noteLaunch()
  );
}, 180_000);

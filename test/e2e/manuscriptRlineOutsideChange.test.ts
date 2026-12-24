/**
 * 設定「変換中の線」が右の面（右傍線の入力欄 #rline・縦書き）で、変換中にディスクの原稿が外から
 * 変わっても、外の変更と打った字が両方残る（画面の自動テスト。設計書6.25.2・6.25.9・6.113）。
 *
 * 同期・ほかの窓・Shift_JIS の保存直前の置き換えで本文が変わると、その変更が黙って元に戻ることが
 * あった（2026-12-24）。起こし方の総当たりは単体テスト
 * （test/unit/views/manuscriptOutsideChangeWhileComposing.test.ts）が見る。ここでは、本物の VS Code の
 * 読み直しと、本物の EditContext の変換の合図を通しても同じになることを1本で見る。
 *
 * 変換は Chromium の変換の口（CDP の Input.imeSetComposition → Input.insertText）で作る。
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_変換中に外で変わる.txt";
const HEAD = "話の頭の一行目。";
const READ = "この字の前で変換する。";
const BEFORE = "雨の降る駅。";
const OUTSIDE = "雪の降る港の駅。";
const TEXT = `${HEAD}\n${BEFORE}\n三の行。\n${READ}\n終わりの行。\n`;
const READING = "あまおと";
const FIXED = "雨音";
const NEXT = "。";

/** 欄に出ている字（カーソルの印は除く） */
async function rlineText(frame: Frame): Promise<string> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#rline [data-i]")).map((span) => span.textContent ?? "").join("")
  );
}

test("右の面で変換中にディスクの原稿が変わっても、確定して続けて打つと、外の変更と打った字が両方残る", async () => {
  await withVsCode(
    "右の面で変換中に外で変わる",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const file = path.join(session.manuscriptFolder, EPISODE);
      const frame = await openEpisode(page, EPISODE, HEAD);
      await clickToolButton(frame, "dir");
      await waitUntil(async () => (await rlineText(frame)) === TEXT, "縦書きにすると右傍線の入力欄に本文が出る", 20_000);

      const at = TEXT.indexOf(READ);
      const box = await frame.locator(`#rline [data-i="${at}"]`).boundingBox();
      if (!box) throw new Error("変換する場所の字が読めない");
      await page.mouse.click(box.x + box.width / 2, box.y + 2);
      await waitUntil(
        async () => frame.evaluate((want) => (document.querySelector("#rline .rl-caret")?.nextElementSibling as HTMLElement | null)?.dataset.i === String(want), at),
        "押した字の前にカーソルが来る"
      );
      // 外の変更は、変換中は画面に出ない（溜める）。届いたことは便で見る
      await frame.evaluate((outside) => {
        window.addEventListener("message", (event) => {
          const message = event.data as { type?: string; text?: string };
          if (message?.type === "update" && message.text?.includes(outside)) (window as unknown as { __outside?: boolean }).__outside = true;
        });
      }, OUTSIDE);

      /* ── 変換中に、ディスクの原稿の別の行を直す ── */
      const cdp = await page.context().newCDPSession(page);
      for (const step of [READING, FIXED]) {
        await cdp.send("Input.imeSetComposition", { text: step, selectionStart: step.length, selectionEnd: step.length });
        await page.waitForTimeout(100);
      }
      await waitUntil(async () => (await rlineText(frame)).includes(`${FIXED}${READ}`), "変換中の字が欄に出る", 5_000);
      await writeFile(file, TEXT.replace(BEFORE, OUTSIDE), "utf8");
      await waitUntil(
        async () => frame.evaluate(() => (window as unknown as { __outside?: boolean }).__outside === true),
        "外の変更が、変換中の画面へ届く",
        30_000
      );
      expect(await rlineText(frame), "変換中は、外の変更で欄を組み直さない").toContain(`\n${BEFORE}\n三の行。\n${FIXED}${READ}`);

      /* ── 確定して、すぐ続けて打つ ── */
      await cdp.send("Input.insertText", { text: FIXED });
      await page.keyboard.insertText(NEXT);
      const want = TEXT.replace(BEFORE, OUTSIDE).replace(READ, `${FIXED}${NEXT}${READ}`);
      await waitUntil(async () => (await rlineText(frame)) === want, "外の変更と、打った字が両方画面に残る").catch(async (error: unknown) => {
        throw new Error(`${String(error)}（欄：${JSON.stringify(await rlineText(frame))}）`);
      });
      expect(await frame.locator("#rescue.open").count(), "［戻す］の帯は出ない").toBe(0);

      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(
        async () => (await readFile(file, "utf8").catch(() => "")).replace(/\r\n/g, "\n") === want,
        "原稿ファイルにも、外の変更と打った字が両方入る",
        15_000
      );
    },
    { settings: { "novelai.compositionLine": "right" } }
  );
}, 180_000);

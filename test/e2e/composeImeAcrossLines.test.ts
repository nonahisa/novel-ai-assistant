/**
 * 組んで書く面で、**行をまたいで選んだ上に日本語を変換する**と、変換の途中の字が余って残らないか
 * （設計書6.34.5。2026-12-20、原稿（note）の作り直しの途中で見つけた。1.24.4 では「木⏎次の」を選んで
 * 「か→書く」と変換すると、次の行に「か」が残った）。
 *
 * 見張ること：
 * 1. 横書き・縦書きとも、選んだ所が確定した字だけに置き換わる（保存したファイルで見る）
 * 2. Ctrl+Z で、元と1バイトも違わずに戻る
 *
 * 変換は Chromium の変換の口（CDP の Input.imeSetComposition → Input.insertText）で作る。
 * **見ていないこと**：本物の日本語入力。**AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { composeText, openEpisode } from "./support/manuscriptFrame";
import { turnVertical, VERTICAL_LAUNCH } from "./support/verticalFace";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "005_行をまたぐ変換.txt";
const BODY = "丘の上に大きな木\n次の行です。\n三行目の終わり。\n";

/** 「木」の後ろから、次の行の「次の」の後ろまでを選ぶ */
async function selectAcross(frame: Frame): Promise<void> {
  await frame.locator("#compose").click();
  await frame.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("#compose > *"));
    const textOf = (row: Element): Text => {
      const node = document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode();
      if (!node) throw new Error("行に字がありません");
      return node as Text;
    };
    const first = textOf(rows[0]);
    const second = textOf(rows[1]);
    document.getElementById("compose")?.focus();
    window.getSelection()?.setBaseAndExtent(first, first.data.length, second, 2);
  });
}

for (const vertical of [false, true]) {
  const face = vertical ? "縦書き" : "横書き";
  test(`${face}：行をまたいで選んだ上に変換しても、途中の字が残らず、Ctrl+Z で元に戻る`, async () => {
    await withVsCode(
      `行をまたぐ変換（${face}）`,
      [{ name: EPISODE, text: BODY }],
      async (session) => {
        const { page } = session;
        const file = path.join(session.manuscriptFolder, EPISODE);
        const bytesBefore = await readFile(file);
        // 書き戻しの途中はファイルが一瞬無い。読めなければ次の回で見る
        const saved = async () => (await readFile(file, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
        const opened = await openEpisode(page, EPISODE, "三行目の終わり");
        const frame = vertical ? await turnVertical(session, "三行目の終わり") : opened;
        const shownBefore = await composeText(frame);

        await selectAcross(frame);
        const cdp = await page.context().newCDPSession(page);
        for (const step of ["か", "かく", "書く"]) {
          await cdp.send("Input.imeSetComposition", {
            text: step,
            selectionStart: step.length,
            selectionEnd: step.length,
          });
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
        await cdp.send("Input.insertText", { text: "書く" });
        await new Promise((resolve) => setTimeout(resolve, 400));
        const want = BODY.replace("木\n次の", "木書く");
        await page.keyboard.press("ControlOrMeta+KeyS");
        await waitUntil(async () => (await saved()) === want, `選んだ所が確定した字だけになる（${face}）`, 15_000);

        for (let i = 0; i < 8 && (await composeText(frame)) !== shownBefore; i++) {
          await page.keyboard.press("ControlOrMeta+KeyZ");
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        expect(await composeText(frame), "Ctrl+Z で戻した画面").toBe(shownBefore);
        await page.keyboard.press("ControlOrMeta+KeyS");
        await waitUntil(async () => (await saved()) === BODY, `取り消して保存すると元の字（${face}）`, 15_000);
        expect((await readFile(file)).equals(bytesBefore), "取り消したファイルのバイト列が元と違います").toBe(true);
      },
      vertical ? VERTICAL_LAUNCH : undefined
    );
  }, 180_000);
}

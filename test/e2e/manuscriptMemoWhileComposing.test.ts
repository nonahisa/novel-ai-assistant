/**
 * 日本語の変換の途中で Ctrl+/（メモの追加）を押しても、変換が切れず、確定した字だけが打った所へ入る。
 *
 * 前は、いま書いている画面をもう一度前に出していたので焦点が外れ、変換が途中で切れて、読みが本文に残ったうえ、
 * 確定した字が別の所へ入った（2026-12-26）。
 *
 * 右の線の欄では、変換中の Ctrl+/ を画面が止める。届くと、足した行を示すために変換が切られる。
 * 押したことは覚えておき、確定したあとにメモの行を1つだけ足す。取り消したときは足さない。
 *
 * 変換は Chromium の変換の口（CDP の Input.imeSetComposition → Input.insertText）で作る。
 * **見ていないこと**：本物の日本語入力。**作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { ADD_SCENE_MEMO_PRESS } from "./support/keys";
import { clickToolButton, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_変換中のメモ.txt";
const TEXT = "話の頭の一行目。\n打つ行。\n終わりの行。\n";

for (const face of ["横書き", "縦書き・右の線"] as const) {
  test(`${face}：変換の途中で Ctrl+/ を押しても、読みが残らず、確定した字が打った所へ入る`, async () => {
    await withVsCode(`変換中のメモ-${face}`, [{ name: EPISODE, text: TEXT }], async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "打つ行");
      if (face === "横書き") {
        await placeCaretAfter(frame, "打つ行");
      } else {
        await clickToolButton(frame, "dir");
        const target = frame.locator(`#rline [data-i="${TEXT.indexOf("打つ行") + 3}"]`);
        await target.waitFor({ state: "visible", timeout: 20_000 });
        const box = await target.boundingBox();
        if (!box) throw new Error("変換する場所の字が読めない");
        // 「。」の前（縦書きなので字の上の端）
        await page.mouse.click(box.x + box.width / 2, box.y + 2);
      }
      await page.waitForTimeout(1_000);
      const cdp = await page.context().newCDPSession(page);
      for (const step of ["あ", "あま", "あまおと"]) {
        await cdp.send("Input.imeSetComposition", { text: step, selectionStart: step.length, selectionEnd: step.length });
      }
      await page.keyboard.press(ADD_SCENE_MEMO_PRESS);
      await page.waitForTimeout(1_000);
      await cdp.send("Input.insertText", { text: "雨音" });
      await page.waitForTimeout(1_000);
      await page.keyboard.press("ControlOrMeta+KeyS");
      const file = path.join(session.manuscriptFolder, EPISODE);
      let saved = "";
      await waitUntil(async () => {
        saved = (await readFile(file, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
        return saved.includes("雨音");
      }, "確定した字がファイルに入る").catch((error: unknown) => {
        throw new Error(`${String(error)}（ファイル：${JSON.stringify(saved)}）`);
      });
      const once = /^話の頭の一行目。\n\/\/ ?\n打つ行雨音。\n終わりの行。\n$/;
      expect(saved).toMatch(once);
      if (face === "横書き") return;
      // 取り消した変換では足さない（続けて打った字は、メモの行の終わりへ入る）
      await cdp.send("Input.imeSetComposition", { text: "かえる", selectionStart: 3, selectionEnd: 3 });
      await page.keyboard.press(ADD_SCENE_MEMO_PRESS);
      await page.waitForTimeout(500);
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      await page.waitForTimeout(1_000);
      await cdp.send("Input.insertText", { text: "印" });
      await page.waitForTimeout(1_000);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(async () => {
        saved = (await readFile(file, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
        return saved.includes("印");
      }, "取り消したあとに打った字がファイルに入る");
      expect(saved).toMatch(/^話の頭の一行目。\n\/\/ ?印\n打つ行雨音。\n終わりの行。\n$/);
    }, { settings: { "novelai.compositionLine": face === "横書き" ? "left" : "right" } });
  });
}

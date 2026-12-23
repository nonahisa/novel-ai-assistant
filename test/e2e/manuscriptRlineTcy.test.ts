/**
 * 右傍線の入力欄（設定「変換中の線」＝右・縦書き）で、半角の1〜2字が縦中横になる（画面の自動テスト。
 * 設計書6.25.2・6.113。作者の頼み 2026-12-20。写真は「Dチューバー」「D３」の D が寝たまま）。
 *
 * 何を見張るか：
 * - 半角の1〜2字は1つの字として立ち（箱の縦が1字ぶん）、3字以上は立たない
 * - ↓↑ はまとまりを1字として越え、中に止まらない
 * - まとまりのうしろを押して消す・打つと、原稿ファイルのちょうどその字だけが変わる
 *
 * 操作と字の並びの総当たりは `test/unit/core/rightImeLineTcy.test.ts` が見る。
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_右傍線と縦中横.md";
const MARKER = "チューバーの配信は";
const FIRST = `　D${MARKER}12回目だ。`;
const TEXT = `${FIRST}\n　2026年の春。\n`;
const RUN = FIRST.indexOf("12");

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

async function caretAt(frame: Frame): Promise<number> {
  return frame.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement | null)?.selectionStart ?? -1);
}

/** 立っている字と、その箱の縦の長さ（字の大きさを1とする） */
async function stood(frame: Frame): Promise<Array<{ text: string; length: number }>> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#rline .tcy")).map((span) => ({
      text: span.textContent ?? "",
      length: span.getBoundingClientRect().height / parseFloat(getComputedStyle(span).fontSize),
    }))
  );
}

test("右傍線の入力欄で半角の1〜2字が立ち、矢印・削除・打鍵が本文の字とずれない", async () => {
  await withVsCode(
    "右傍線と縦中横",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, MARKER);
      await clickToolButton(frame, "dir");
      await waitUntil(
        async () => frame.evaluate(() => document.body.classList.contains("rline")),
        "縦書きにすると右傍線の入力欄になる"
      );

      const drawn = await stood(frame);
      expect(drawn.map((d) => d.text), "D と 12 が立ち、2026 は立たない").toEqual(["D", "12"]);
      for (const d of drawn) expect(d.length, `「${d.text}」は1字ぶんの長さ`).toBeLessThan(1.3);

      // まとまりの上の端を押す → まとまりの前
      const box = await frame.locator(`#rline [data-i="${RUN}"]`).boundingBox();
      if (!box) throw new Error("縦中横の字の場所が読めない");
      await page.mouse.click(box.x + box.width / 2, box.y + 2);
      await waitUntil(async () => (await caretAt(frame)) === RUN, "まとまりの前にカーソル");
      await page.keyboard.press("ArrowDown");
      await waitUntil(async () => (await caretAt(frame)) === RUN + 2, "↓ でまとまりを1字として越える");
      await page.keyboard.press("ArrowUp");
      await waitUntil(async () => (await caretAt(frame)) === RUN, "↑ でまとまりの前へ戻る");

      // まとまりのうしろで1字消して打つ：消えるのは「2」だけ
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText("3");
      await waitUntil(async () => (await stood(frame)).map((d) => d.text).join() === "D,13", "打った字も立つ");
      await page.waitForTimeout(800);
      await page.keyboard.press("ControlOrMeta+KeyS");
      const expected = TEXT.replace("12回目", "13回目");
      await waitUntil(async () => (await readEpisode(session)) === expected, "原稿ファイルはその1字だけが変わる").catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（ファイル：${JSON.stringify(await readEpisode(session))}）`);
        }
      );
    },
    { settings: { "novelai.compositionLine": "right" } }
  );
}, 180_000);

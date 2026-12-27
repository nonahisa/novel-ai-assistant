/**
 * 原稿（note）で画像を消し、本物の Ctrl+Z・Ctrl+Y を押したとき、戻した所が画面の中に見えている
 * （作者 2026-12-27）。細かい組み合わせは noteImageUndoView（画面を出さない Edge）が見る。クリップボードは使わない
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { noteLaunch, openNoteEpisode } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { TINY_PNG } from "./support/noteImageHarness";
import { waitUntil } from "./support/wait";

const EPISODE = "001_長い記事.md";
const IMAGE = "![甲](画像/a.png)";
const TEXT = [
  "# 長い記事",
  ...Array.from({ length: 30 }, (_, i) => `${i + 1}番目の段落。書き続けた文が伸びていく。`),
  IMAGE,
  ...Array.from({ length: 30 }, (_, i) => `${i + 31}番目の段落。書き続けた文が伸びていく。`),
  "",
].join("\n");

/** カーソルの行が、書く面の中に全部見えているか */
const caretRow = (frame: Frame): Promise<{ image: boolean; hidden: number }> =>
  frame.evaluate(() => {
    const pane = document.getElementById("compose") as HTMLElement;
    const box = pane.getBoundingClientRect();
    const anchor = getSelection()?.anchorNode ?? null;
    const row = [...pane.querySelectorAll<HTMLElement>(":scope > p")].find((p) => p.contains(anchor));
    if (!row) return { image: false, hidden: 9999 };
    const rect = row.getBoundingClientRect();
    return { image: row.classList.contains("nl-image"), hidden: Math.max(0, box.top - rect.top) + Math.max(0, rect.bottom - box.bottom) };
  });

test("画像を消して Ctrl+Z・Ctrl+Y を押しても、戻した所が見えている", async () => {
  await withVsCode(
    "note の画像の取り消し",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await mkdir(path.join(session.manuscriptFolder, "画像"), { recursive: true });
      await writeFile(path.join(session.manuscriptFolder, "画像", "a.png"), Buffer.from(TINY_PNG, "base64"));
      const frame = await openNoteEpisode(session, EPISODE, "1番目の段落");
      const images = (): Promise<number> => frame.locator("#compose p.nl-image").count();
      await waitUntil(async () => (await images()) === 1, "画像の行に絵が出る", 15_000);
      await frame.evaluate(() => {
        const pane = document.getElementById("compose") as HTMLElement;
        const image = pane.querySelector("p.nl-image") as HTMLElement;
        // 絵の頭だけが、画面の下の端に見えている
        pane.scrollTop += image.getBoundingClientRect().top - pane.getBoundingClientRect().bottom + 80;
      });
      const box = await frame.locator("#compose p.nl-image").boundingBox();
      if (!box) throw new Error("画像の場所が読めない");
      await page.mouse.click(box.x + 60, box.y + 40);
      await waitUntil(async () => (await caretRow(frame)).image, "押した画像が選ばれる");
      for (const far of [false, true]) {
        await page.keyboard.press("Backspace");
        await waitUntil(async () => (await images()) === 0, "画像が消える");
        await page.waitForTimeout(400);
        if (far) await frame.evaluate(() => void ((document.getElementById("compose") as HTMLElement).scrollTop = 0));
        await page.keyboard.press("ControlOrMeta+KeyZ");
        await waitUntil(async () => (await images()) === 1, "Ctrl+Z で画像が戻る");
        await page.waitForTimeout(600);
        expect(await caretRow(frame), `取り消し（${far ? "離れた所から" : "そのまま"}）`).toEqual({ image: true, hidden: 0 });
        await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+KeyZ" : "Control+KeyY");
        await waitUntil(async () => (await images()) === 0, "やり直しで画像が消える");
        await page.waitForTimeout(400);
        expect((await caretRow(frame)).hidden, "やり直し").toBe(0);
        await page.keyboard.press("ControlOrMeta+KeyZ");
        await waitUntil(async () => (await images()) === 1, "もう一度 Ctrl+Z で画像が戻る");
        await page.waitForTimeout(600);
      }
    },
    noteLaunch()
  );
}, 180_000);

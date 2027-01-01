/**
 * 右の線の欄で、続くダッシュ「――」が切れない（作者の報告 2027-01-01「ダッシュが切れてますね」。設計書6.25.2）。
 * 1字ずつの箱で描くので、Noto の和文書体では境目が空いた。**VS Code は起こさない**（画面を出さない Edge）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { markFontFor, rlineBarFontFor } from "../../src/core/markFont";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);
type Win = { HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>; composeOff(): void };
const TEXT = "　踏み込んで――\n　次の行。\n";

/** 2本の境目のあたりで、線の濃さが半分より薄い列の数 */
async function gapOf(font: string, size: number, surface: Record<string, boolean> = {}): Promise<number> {
  const h = (await open(TEXT, { vertical: true, ...surface })) as unknown as Harness;
  try {
    await h.view.evaluate(() => (window as unknown as Win).composeOff());
    const mark = markFontFor(font);
    await h.view.evaluate(([text, more]) => (window as unknown as Win).HARNESS_UPDATE(text, more), [
      TEXT,
      { compositionLine: "right", fontFamily: font, markFontFamily: mark, rlineBarFontFamily: rlineBarFontFor(mark), initialAppearance: { vertical: true, size, compose: false } },
    ] as const);
    await h.page.waitForTimeout(250);
    const clip = await h.view.evaluate(() => {
      const marks = Array.from(document.querySelectorAll("#rline .rl-mark"), (one) => one.getBoundingClientRect());
      const [a, b] = [marks[0]!, marks[1]!];
      return { x: a.left, y: a.top, width: a.width, height: b.bottom - a.top };
    });
    const shot = (await h.page.screenshot({ clip })).toString("base64");
    return await h.page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const g = canvas.getContext("2d")!;
      g.drawImage(image, 0, 0);
      const d = g.getImageData(0, 0, image.width, image.height).data;
      const rows = Array.from({ length: image.height }, (_, y) =>
        Math.max(...Array.from({ length: image.width }, (_, x) => Math.abs(d[(y * image.width + x) * 4]! - d[0]!)))
      );
      const top = Math.max(...rows);
      if (top < 40) throw new Error("線が写っていない");
      return rows.slice(Math.floor(rows.length / 4), Math.ceil((rows.length * 3) / 4)).filter((v) => v < top / 2).length;
    }, shot);
  } finally {
    await h.page.close();
  }
}

// 書体の無い機械では、後ろの書体で描かれて切れない（通る）
test.each(['"Noto Sans JP", sans-serif', '"Noto Serif JP", serif', '"BIZ UDGothic", sans-serif'])("%s で切れ目が無い", async (font) => {
  for (const size of [16, 20, 24]) expect(await gapOf(font, size), `${size}px`).toBe(0);
});

test.each([["note", { note: true }], ["脚本", { script: true }]] as [string, Record<string, boolean>][])("%s の画面でも切れ目が無い", async (_, surface) => {
  for (const font of ['"Noto Sans JP", sans-serif', '"Noto Serif JP", serif']) expect(await gapOf(font, 20, surface), font).toBe(0);
});

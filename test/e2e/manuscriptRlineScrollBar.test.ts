/**
 * 右の線の欄（「変換中の線」＝右）でスクロールバーを押しても、カーソルは動かない（設計書6.25.9）。
 *
 * 動くと、離れた所を見に行こうとしただけで、次に打つ字がそこへ入る。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`。帯は `scrollbars` で出す）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";
import { waitUntil } from "./support/wait";

afterAll(closeHarness, 60_000);

type Page = {
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
};
const TEXT = "あいうえお\n".repeat(80);

async function openRline(): Promise<Harness> {
  const h = (await open(TEXT, { vertical: true, scrollbars: true })) as unknown as Harness;
  await h.view.evaluate(() => (window as unknown as Page).composeOff());
  await h.view.evaluate((text) => (window as unknown as Page).HARNESS_UPDATE(text, { compositionLine: "right" }), TEXT);
  await h.page.waitForTimeout(120);
  await h.view.evaluate(() => document.getElementById("rline")?.focus());
  await h.page.keyboard.press("ControlOrMeta+Home");
  return h;
}

/** 欄の箱と、下の端にある帯の太さ */
const boxOf = (h: Harness): Promise<{ x: number; y: number; width: number; height: number; bar: number }> =>
  h.view.evaluate(() => {
    const face = document.getElementById("rline") as HTMLElement;
    const box = face.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, bar: face.offsetHeight - face.clientHeight };
  });

// Mac の帯は字の上に浮き、動かしたときだけ出る（太さが0）。押す所が無い
test.skipIf(process.platform === "darwin")("スクロールバーを押して面が流れても、次の字は元のカーソルの所へ入る", async () => {
  const h = await openRline();
  const box = await boxOf(h);
  expect(box.bar, "帯が出ていないと、この試験は何も見ていない").toBeGreaterThan(4);
  const scrolled = (): Promise<number> => h.view.evaluate(() => (document.getElementById("rline") as HTMLElement).scrollLeft);
  // 縦書きは右端が本文の頭（0）。頭まで流れきる前だと、つまみが押す所に重なり、押しても流れない
  await waitUntil(async () => Math.abs(await scrolled()) < 2, "本文の頭が見える", 10_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（流れた量 ${await scrolled()}）`);
  });
  const before = await scrolled();
  await h.page.mouse.click(box.x + box.width / 4, box.y + box.height - box.bar / 2);
  // 流れ始めるまでの間は機械しだい（遅いノートPCで300ミリ秒を越えた。2027-01-01）
  await waitUntil(async () => (await scrolled()) !== before, "帯を押すと面が流れる", 10_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（押す前 ${before}・いま ${await scrolled()}・欄 ${JSON.stringify(box)}・いまの欄 ${JSON.stringify(await boxOf(h))}）`);
  });
  await h.page.keyboard.press("b");
  expect(await h.doc()).toBe(`b${TEXT}`);
  expect(h.errors).toEqual([]);
  await h.page.close();
});

test("帯でない所を押したら、いままでどおりそこへカーソルが行く", async () => {
  const h = await openRline();
  const box = await boxOf(h);
  await h.page.mouse.click(box.x + box.width / 4, box.y + box.height - box.bar - 40);
  await h.page.keyboard.press("b");
  expect((await h.doc()).startsWith("b")).toBe(false);
  await h.page.close();
});

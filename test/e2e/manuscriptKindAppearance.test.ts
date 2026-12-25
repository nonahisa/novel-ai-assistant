/**
 * 原稿の画面の見た目を、作品の種類ごとに覚える（作者の決定、台帳 D0028。設計書6.25.5）。
 *
 * 1話目で縦書き・字の大きさ・書体を変えると、
 *  1. 開いたままの2話目も、同じ見た目にそろう
 *  2. まだ開いたことの無い3話目を開くと、横書きの入口でも同じ見た目で出る
 * 覚え方の規則そのものは単体（kindAppearance・manuscriptAppearance）で見る。ここは画面と覚えのつなぎ。
 */
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pickQuickPickRow, quickPickRows, quickPickTitle } from "./support/workbenchDom";

const look = (frame: Frame): Promise<{ vertical: boolean; size: number; family: string }> =>
  frame.evaluate(() => ({
    vertical: document.body.classList.contains("vertical"),
    size: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--novelai-size")) || 0,
    family: getComputedStyle(document.getElementById("write") as HTMLElement).fontFamily.replace(/["']/g, "").toLowerCase(),
  }));

test("1話目で変えた縦書き・字の大きさ・書体が、同じ種類の作品の、開いている話にも、次に開く話にも効く", async () => {
  await withVsCode(
    "種類ごとの見た目",
    [1, 2, 3].map((number) => ({ name: `00${number}_話.txt`, text: `${number}話目の本文。\n` })),
    async ({ page }) => {
      const second = await openEpisode(page, "002_話.txt", "2話目の本文");
      const start = await look(second);
      expect(start.vertical, JSON.stringify(start)).toBe(false);

      const first = await openEpisode(page, "001_話.txt", "1話目の本文");
      await clickToolButton(first, "dir");
      await clickToolButton(first, "bigger");
      await clickToolButton(first, "bigger");
      await clickToolButton(first, "font");
      await waitUntil(async () => ((await quickPickTitle(page)) ?? "").startsWith("原稿の書体（小説"), "選ぶ画面の題に、作品の種類が出る");
      await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes("游ゴシック")), "書体が並ぶ");
      await pickQuickPickRow(page, "游ゴシック");
      const wanted = { vertical: true, size: start.size + 2 };
      const same = async (frame: Frame): Promise<boolean> => {
        const now = await look(frame);
        return now.vertical === wanted.vertical && now.size === wanted.size && /yu ?gothic|游ゴシック/u.test(now.family.split(",")[0]);
      };
      await waitUntil(() => same(first), "1話目が変わる", 10_000);

      // 開いたままの話は、前に出したときにそろっている
      const again = await openEpisode(page, "002_話.txt", "2話目の本文");
      await waitUntil(() => same(again), "開いていた2話目もそろう", 15_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${JSON.stringify(await look(again))}）`);
      });
      const third = await openEpisode(page, "003_話.txt", "3話目の本文");
      await waitUntil(() => same(third), "はじめて開く3話目も同じ見た目で出る", 15_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${JSON.stringify(await look(third))}）`);
      });
    }
  );
}, 240_000);

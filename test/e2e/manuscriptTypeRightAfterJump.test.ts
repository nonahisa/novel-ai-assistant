import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";
import { composeText, memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

/**
 * 「飛ぶ」の直後に打った字が、1字も落ちずに入る（2026-12-26、Mac の全件で1回、打った字が入らなかった）。
 *
 * いま書いている原稿の中で次のメモへ飛ぶのに、画面を前に出し直すと、VS Code は焦点をいったん画面の外枠へ
 * 移し、50ミリ秒ほどたってから中へ戻す。その間の打鍵は、どこにも入らず、控えにも残らない。戻す合図が
 * 抜けると、押し直すまで1字も入らない。間合いは毎回違うので、飛ぶ前から飛んだあとまで打ち続けて数える
 */
const ROUNDS = Number(process.env.NOVELAI_E2E_ROUNDS) || 3;
const PER_ROUND = 40;
/** 本文に1度も出ない字を、回ごとに違う組で作る */
const markOf = (round: number, index: number) => String.fromCodePoint(0xac00 + round * (PER_ROUND + 1) + index);

test(
  "F8 で次のメモへ飛ぶ前後に打ち続けても、打った字が1字も落ちない",
  async () => {
    await withVsCode(
      "飛んだ直後に打つ",
      [{ name: "001_はじまり.txt", text: "一行目の文。\n二行目の文。\n// 先のメモ\n三行目の文。\n// 次のメモ\n四行目の文。\n" }],
      async (session) => {
        const { page } = session;
        const frame = await openEpisode(page, "001_はじまり.txt", "二行目の文");
        await placeCaretAfter(frame, "一行目の文");
        await frame.evaluate(() => {
          const log: string[] = [];
          (window as unknown as { __focusLog: string[] }).__focusLog = log;
          const from = () => Math.round(performance.now() - ((window as unknown as { __at?: number }).__at ?? 0));
          window.addEventListener("keydown", (event) => {
            if (event.key === "F8") (window as unknown as { __at?: number }).__at = performance.now();
          }, true);
          window.addEventListener("blur", () => log.push(`外れた${from()}`));
          window.addEventListener("focus", () => log.push(`戻った${from()}`));
          window.addEventListener("message", (event) => {
            if ((event.data as { type?: string })?.type === "revealLine") log.push(`飛ぶ${from()}`);
          });
        });
        const report: string[] = [];
        let lost = 0;
        let left = 0;
        let stuck = 0;
        for (let round = 0; round < ROUNDS; round++) {
          await page.waitForTimeout(1_500);
          await frame.evaluate(() => void ((window as unknown as { __focusLog: string[] }).__focusLog.length = 0));
          await page.keyboard.press("F8");
          const from = Date.now();
          const typed: { mark: string; at: number }[] = [];
          for (let index = 0; index < PER_ROUND; index++) {
            const mark = markOf(round, index);
            typed.push({ mark, at: Date.now() - from });
            await page.keyboard.insertText(mark);
            await page.waitForTimeout(5);
          }
          await page.waitForTimeout(1_000);
          // 落ち着いたあとに打った字も入らなければ、焦点が戻っていない
          const later = markOf(round, PER_ROUND);
          await page.keyboard.insertText(later);
          await page.waitForTimeout(300);
          const text = await composeText(frame);
          const missing = typed.filter((one) => !text.includes(one.mark));
          const isStuck = !text.includes(later);
          const log = await frame.evaluate(() => (window as unknown as { __focusLog: string[] }).__focusLog.join("、"));
          if (missing.length > 0) lost++;
          // 字が落ちるかは間合いしだい。焦点が外へ出たことは毎回見えるので、合否はこちらでも決める
          if (log.includes("外れた")) left++;
          if (isStuck) stuck++;
          report.push(
            `${round + 1}回目：落ちた${missing.length}字` +
              (missing.length > 0 ? `（${missing[0].at}〜${missing[missing.length - 1].at}ミリ秒）` : "") +
              `${isStuck ? "・そのあとも入らない" : ""}［${log}］`
          );
          // 次の回のために、本文を押して焦点を戻す
          if (isStuck) await placeCaretAfter(frame, "一行目の文");
        }
        console.log(`[E2E] 焦点が外へ出た回 ${left}/${ROUNDS}・字が落ちた回 ${lost}/${ROUNDS}・そのあとも入らない回 ${stuck}/${ROUNDS}\n${report.join("\n")}`);
        expect(lost + stuck + left, report.join("\n")).toBe(0);
      }
    );
  },
  120_000 + ROUNDS * 5_000
);

// 焦点の外れ方は2通り：画面の外枠に残る（Mac の22回目）・画面は持っているのに本文の欄だけ外れる（同28回目）
test.each(["外枠に残る", "欄だけ外れる"])("校正・メモパネルから飛んだあと焦点が外れても（%s）、少しあとには打った字が本文へ入る", async (how) => {
  await withVsCode(
    `パネルから飛んで打つ-${how}`,
    [{ name: "001_はじまり.txt", text: "一行目の文。\n二行目の文。\n// 先のメモ\n三行目の文。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, "001_はじまり.txt", "二行目の文");
      await placeCaretAfter(frame, "一行目の文");
      await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
      let found: Frame | undefined;
      await waitUntil(async () => {
        found = await memoPanelFrame(page);
        return found !== undefined && (await found.locator("button.go", { hasText: "先のメモ" }).count()) > 0;
      }, "校正・メモパネルにメモが出る", 30_000);
      const panel = found!;
      await page.waitForTimeout(1_000);
      const outer = await frame.parentFrame()!.frameElement();
      await panel.locator("button.go", { hasText: "先のメモ" }).first().click();
      await waitUntil(async () => await frame.evaluate(() => document.hasFocus()), "飛んだ先の本文が焦点を受ける");
      /*
        「行を示す」知らせが、VS Code の焦点の移しより先に着いた形を作る（Mac で1字も入らないままになった形）：
        本文が焦点を受けたあとで、VS Code と同じ命令で画面の外枠へ焦点を移す
      */
      if (how === "外枠に残る") {
        await outer.evaluate((element) => (element as HTMLIFrameElement).contentWindow?.focus());
        expect(await frame.evaluate(() => document.hasFocus()), "焦点が外枠へ移っていません").toBe(false);
      } else {
        await frame.evaluate(() => document.getElementById("compose")?.blur());
      }
      await page.waitForTimeout(1_000);
      await page.keyboard.insertText("印");
      await waitUntil(async () => /印\/\/ 先のメモ/.test(await composeText(frame)), "飛んだ先で打った字が本文へ入る", 3_000);
    }
  );
});

test("校正・メモパネルから飛んだ直後に、原稿の別の欄（探す）へ移っていたら、焦点を本文へ取らない", async () => {
  await withVsCode(
    "飛んだあと探す",
    [{ name: "001_はじまり.txt", text: "一行目の文。\n二行目の文。\n// 先のメモ\n三行目の文。\n" }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, "001_はじまり.txt", "二行目の文");
      await placeCaretAfter(frame, "一行目の文");
      await page.keyboard.press("ControlOrMeta+KeyF");
      await waitUntil(async () => await frame.evaluate(() => document.activeElement?.tagName === "INPUT"), "探す欄に入る");
      await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
      let found: Frame | undefined;
      await waitUntil(async () => {
        found = await memoPanelFrame(page);
        return found !== undefined && (await found.locator("button.go", { hasText: "先のメモ" }).count()) > 0;
      }, "校正・メモパネルにメモが出る", 30_000);
      await page.waitForTimeout(1_000);
      await found!.locator("button.go", { hasText: "先のメモ" }).first().click();
      // 飛んだ行に着いた直後（戻しの確かめより前）に、作者が探す欄へ移った形
      await waitUntil(async () => await frame.evaluate(() => document.activeElement?.id === "compose"), "飛んだ先の本文が焦点を受ける");
      await frame.evaluate(() => {
        const box = Array.from(document.querySelectorAll("input")).find((one) => one.type === "text" && one.offsetParent !== null);
        box?.focus();
      });
      await page.waitForTimeout(1_000);
      expect(await frame.evaluate(() => document.activeElement?.tagName), "探す欄の焦点を本文が取りました").toBe("INPUT");
    }
  );
});

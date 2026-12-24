/**
 * 設定「変換中の線」が右の面（右傍線の入力欄 #rline・縦書き）で、ほかの面と同じに動く物（画面の自動テスト。
 * 設計書6.25.2 の表・6.113）。作者がふだん使う面。
 *
 * この欄は字を自分で描く（EditContext）ので、ブラウザ任せのことは何も起きない。2026-12-24 に、ほかの面に
 * あって右の面に無い物を洗い出し、足した物をここで見る：
 * - 付箋の行の黄色（`rl-memo`）。字を足して付箋でなくなったら外れる
 * - Home・End（列の端）、Ctrl+Home・Ctrl+End（話の端）、PageDown・PageUp（1画面ぶん）。移った先が見える
 * - 右クリックの［貼り付け］が、カーソルの所へ1回だけ入り、続けて打てる
 *
 * 読み上げの塗り・口述・変換中に閉じたときの送りは、声や本物の日本語入力が要るので単体テスト
 * （manuscriptRlineJump.test.ts）が見る。「飛ぶ」「探す」は manuscriptRlineJump（e2e）、ホイールは
 * manuscriptVerticalWheel。
 *
 * クリップボードは OS のものを使うので、終わったら前の中身へ戻す。
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_右の面の動き.txt";
const HEAD = "話の頭の一行目。";
const MEMO = "// 駅の付箋";
const LINES = [HEAD, MEMO, ...Array.from({ length: 90 }, (_, index) => `${index + 3}行目、濡れた舗道に足音が返る。`)];
const TEXT = `${LINES.join("\n")}\n`;
const lineStart = (line: number): number => LINES.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
/** その位置のある行（1始まり） */
const lineOf = (at: number): number => TEXT.slice(0, at).split("\n").length;

interface State {
  shown: boolean;
  text: string;
  caret: number;
  caretInView: boolean;
  focused: string;
  memo: string;
}

async function stateOf(frame: Frame): Promise<State> {
  return frame.evaluate(() => {
    const rline = document.getElementById("rline") as HTMLElement;
    const spans = Array.from(rline.querySelectorAll<HTMLElement>("[data-i]"));
    const text = spans.map((span) => span.textContent ?? "").join("");
    const caret = rline.querySelector<HTMLElement>(".rl-caret");
    const next = caret?.nextElementSibling as HTMLElement | null;
    const box = rline.getBoundingClientRect();
    const at = caret?.getBoundingClientRect();
    return {
      shown: document.body.classList.contains("rline") && getComputedStyle(rline).display !== "none",
      text,
      // 話の終わりでは、カーソルの印の次に字が無い
      caret: next?.dataset.i !== undefined ? Number(next.dataset.i) : caret ? text.length : -1,
      caretInView: !!at && at.left >= box.left - 1 && at.right <= box.right + 1 && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
      focused: document.activeElement?.id ?? "",
      memo: spans.filter((span) => span.classList.contains("rl-memo")).map((span) => span.textContent ?? "").join(""),
    };
  });
}

async function waitState(frame: Frame, label: string, check: (state: State) => boolean, timeoutMs = 10_000): Promise<State> {
  let last: State | undefined;
  await waitUntil(
    async () => {
      last = await stateOf(frame).catch(() => last);
      return last !== undefined && check(last);
    },
    label,
    timeoutMs
  ).catch((error: unknown) => {
    const { text = "", ...rest } = last ?? {};
    throw new Error(`${String(error)}（欄：${JSON.stringify(rest)}／本文${text.length}字）`);
  });
  return last as State;
}

async function openRline(page: Page): Promise<Frame> {
  const frame = await openEpisode(page, EPISODE, HEAD);
  await clickToolButton(frame, "dir");
  await waitState(frame, "縦書きにすると右傍線の入力欄に本文が出る", (state) => state.shown && state.text.includes(HEAD), 20_000);
  return frame;
}

/** 欄の字の上を押して、カーソルをその字の前へ置く */
async function clickChar(page: Page, frame: Frame, at: number, button: "left" | "right" = "left"): Promise<void> {
  const box = await frame.locator(`#rline [data-i="${at}"]`).boundingBox();
  if (!box) throw new Error(`${at} 字目の場所が読めない`);
  await page.mouse.click(box.x + box.width / 2, box.y + 2, { button });
  await waitState(frame, `押した字の前（${at}）にカーソルが来る`, (state) => state.caret === at);
}

const RIGHT = { settings: { "novelai.compositionLine": "right" } };

test("右の面で、付箋の行が黄色く塗られ、Home・End・Ctrl+Home・Ctrl+End・PageDown・PageUp で動く", async () => {
  await withVsCode(
    "右の面の移動と付箋",
    [{ name: EPISODE, text: TEXT }],
    async ({ page }) => {
      const frame = await openRline(page);
      await waitState(frame, "付箋の行だけが塗られる", (state) => state.memo === MEMO);
      expect(
        await frame.evaluate(() => {
          const span = document.querySelector("#rline .rl-memo");
          return span ? getComputedStyle(span).backgroundColor : "無い";
        }),
        "付箋の行に色が付いていない"
      ).not.toMatch(/^(無い|transparent|rgba\(0, 0, 0, 0\))$/);

      const third = lineStart(3);
      await clickChar(page, frame, third + 4);
      await page.keyboard.press("End");
      await waitState(frame, "End で行の末へ", (state) => state.caret === third + (LINES[2] as string).length && state.caretInView);
      await page.keyboard.press("Home");
      await waitState(frame, "Home で行の頭へ", (state) => state.caret === third && state.caretInView);

      await page.keyboard.press("PageDown");
      const paged = await waitState(frame, "PageDown で先の列へ", (state) => lineOf(state.caret) > 6 && state.caretInView);
      await page.keyboard.press("PageDown");
      const further = await waitState(frame, "もう1回で、さらに先へ", (state) => state.caret > paged.caret && state.caretInView);
      await page.keyboard.press("PageUp");
      await waitState(frame, "PageUp で戻る", (state) => state.caret < further.caret && state.caretInView);

      await page.keyboard.press("Control+End");
      await waitState(frame, "Ctrl+End で話の終わりへ", (state) => state.caret === TEXT.length && state.caretInView);
      await page.keyboard.press("Control+Home");
      await waitState(frame, "Ctrl+Home で話の頭へ", (state) => state.caret === 0 && state.caretInView);
      expect((await stateOf(frame)).text, "動いただけで本文が変わった").toBe(TEXT);
    },
    RIGHT
  );
}, 180_000);

test("右の面で、右クリックの［貼り付け］がカーソルの所へ1回だけ入り、続けて打てる", async () => {
  await withVsCode(
    "右の面の右クリックの貼り付け",
    [{ name: EPISODE, text: `${HEAD}\n二の行。\n三の行。\n` }],
    async ({ app, page }) => {
      const before = await app.evaluate(({ clipboard }) => clipboard.readText()).catch(() => "");
      try {
        const frame = await openRline(page);
        await app.evaluate(({ clipboard }) => clipboard.writeText("【貼】"));
        const at = HEAD.length + 1;
        await clickChar(page, frame, at, "right");
        await frame.locator("#menu .item", { hasText: /^貼り付け$/ }).click();
        await waitState(frame, "貼った字が2行目の頭に入る", (state) => state.text === `${HEAD}\n【貼】二の行。\n三の行。\n` && state.focused === "rline");
        await page.keyboard.insertText("続");
        await waitState(frame, "貼った字のうしろに、続けて打てる", (state) => state.text === `${HEAD}\n【貼】続二の行。\n三の行。\n`);
        // 遅れて二重に入らない
        await page.waitForTimeout(1_500);
        expect((await stateOf(frame)).text).toBe(`${HEAD}\n【貼】続二の行。\n三の行。\n`);
      } finally {
        await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), before).catch(() => undefined);
      }
    },
    RIGHT
  );
}, 180_000);

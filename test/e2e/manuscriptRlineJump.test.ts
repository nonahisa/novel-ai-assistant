/**
 * 設定「変換中の線」が右の面（右傍線の入力欄 #rline・縦書き）で、本文の場所へ移る（画面の自動テスト。
 * 設計書6.25.2・6.25.11・6.113）。作者がふだん使う面。
 *
 * 「飛ぶ」と「探す」が、隠れている打つ面にカーソルを置くだけで、出ている欄は動かなかった（2026-12-24）。
 *
 * 何を見張るか：
 * - F8（次の付箋）と、校正・メモパネルの行から飛ぶと、欄のカーソルがその行の頭へ移り、画面の外なら
 *   見える所まで送られ、行に短い間の印が付き、**続けて打った字がそこに入る**
 * - Ctrl+F で探すと、見つけた所に印が付いて見える所まで送られ、Esc で閉じるとカーソルがそこに来て打てる
 * - 欄のカーソルを動かすと、校正・メモパネルでいちばん近い付箋の行が光る（カーソルの行の知らせ）
 *
 * 変換中に飛ぶ形は、本物の日本語入力が要るので単体テスト（manuscriptRlineJump.test.ts）が見る。
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, memoPanelFrame, openEpisode } from "./support/manuscriptFrame";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_右の面で飛ぶ.txt";
const HEAD = "話の頭の一行目。";
const NEAR_MEMO = "// 手前の付箋";
const FAR_MEMO = "// 遠くの付箋";
const FAR_WORD = "灯台守の古い手紙";
const LINES = [
  HEAD,
  NEAR_MEMO,
  ...Array.from({ length: 50 }, (_, index) => `${index + 3}行目、濡れた舗道に足音が返る。`),
  FAR_MEMO,
  ...Array.from({ length: 20 }, (_, index) => `${index + 54}行目、駅前の喫茶店は灯りを落としていた。`),
  `机の上に、${FAR_WORD}があった。`,
  "話の終わりの行。",
];
const TEXT = `${LINES.join("\n")}\n`;
const headOf = (line: string): number => TEXT.indexOf(line);

interface RlineState {
  shown: boolean;
  text: string;
  /** カーソルの位置（欄の印の次の字の番号） */
  caret: number;
  /** カーソルの印が、欄の見える所にあるか */
  caretInView: boolean;
  focused: string;
  find: string;
  reveal: string;
  scrollLeft: number;
}

async function rlineState(frame: Frame): Promise<RlineState> {
  return frame.evaluate(() => {
    const rline = document.getElementById("rline") as HTMLElement;
    const spans = Array.from(rline.querySelectorAll<HTMLElement>("[data-i]"));
    const caret = rline.querySelector<HTMLElement>(".rl-caret");
    const next = caret?.nextElementSibling as HTMLElement | null;
    const box = rline.getBoundingClientRect();
    const at = caret?.getBoundingClientRect();
    const marked = (name: string) =>
      spans.filter((span) => span.classList.contains(name)).map((span) => span.textContent ?? "").join("");
    return {
      shown: document.body.classList.contains("rline") && getComputedStyle(rline).display !== "none",
      text: spans.map((span) => span.textContent ?? "").join(""),
      caret: next?.dataset.i !== undefined ? Number(next.dataset.i) : caret ? spans.length : -1,
      caretInView: !!at && at.left >= box.left - 1 && at.right <= box.right + 1 && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
      focused: document.activeElement?.id ?? "",
      find: marked("rl-find"),
      reveal: marked("rl-reveal"),
      scrollLeft: rline.scrollLeft,
    };
  });
}

/** 欄が条件どおりになるまで待つ。ならなければ、そのときの様子を文に出す */
async function waitRline(frame: Frame, label: string, check: (state: RlineState) => boolean, timeoutMs = 10_000): Promise<RlineState> {
  let last: RlineState | undefined;
  await waitUntil(
    async () => {
      last = await rlineState(frame).catch(() => last);
      return last !== undefined && check(last);
    },
    label,
    timeoutMs
  ).catch((error: unknown) => {
    const { text, ...rest } = last ?? ({ text: "" } as RlineState);
    throw new Error(`${String(error)}（欄：${JSON.stringify(rest)}／本文${text.length}字）`);
  });
  return last as RlineState;
}

/** 縦書きの右傍線の入力欄で開く */
async function openRline(page: Page): Promise<Frame> {
  const frame = await openEpisode(page, EPISODE, HEAD);
  await clickToolButton(frame, "dir");
  await waitRline(frame, "縦書きにすると右傍線の入力欄に本文が出る", (state) => state.shown && state.text.includes(HEAD), 20_000);
  return frame;
}

/** 欄の字の上を押して、カーソルをその字の前へ置く */
async function clickChar(page: Page, frame: Frame, at: number): Promise<void> {
  const box = await frame.locator(`#rline [data-i="${at}"]`).boundingBox();
  if (!box) throw new Error(`${at} 字目の場所が読めない`);
  await page.mouse.click(box.x + box.width / 2, box.y + 2);
  await waitRline(frame, `押した字の前（${at}）にカーソルが来る`, (state) => state.caret === at);
}

const RIGHT = { settings: { "novelai.compositionLine": "right" } };

test("右の面で、F8 とメモパネルの行から付箋の行へ飛び、続けて打てる。カーソルの近くの付箋がパネルで光る", async () => {
  await withVsCode(
    "右の面で飛ぶ",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openRline(page);
      await clickChar(page, frame, 0);
      await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
      let found: Frame | undefined;
      await waitUntil(
        async () => {
          found = await memoPanelFrame(page);
          return found !== undefined && (await found.locator("button.go", { hasText: "遠くの付箋" }).count()) > 0;
        },
        "校正・メモパネルに付箋が並ぶ",
        30_000
      );
      const panel = found as Frame;

      /* ── パネルの行から、画面の外の付箋へ ── */
      await panel.locator("button.go", { hasText: "遠くの付箋" }).first().click();
      const far = await waitRline(
        frame,
        "遠くの付箋の行の頭へカーソルが移り、見える所まで送られる",
        (state) => state.caret === headOf(FAR_MEMO) && state.caretInView && state.focused === "rline"
      );
      expect(far.scrollLeft, "画面の外の行なのに、送られていない").toBeLessThan(-100);
      // 飛ぶと光る印は 2.5 秒で消える。出ていた・消えたの両方を見る
      expect(far.reveal, "飛んだ行に印が付いていない").toBe(FAR_MEMO);
      // 端に寄ると、次の行が半分隠れる（2026-12-24 の写真）。前後2行の頭の字が丸ごと見えるか
      const near = [-2, -1, 1, 2].map((step) => headOf(LINES[LINES.indexOf(FAR_MEMO) + step] as string));
      const hidden = async (): Promise<number[]> =>
        frame.evaluate((places) => {
          const pane = (document.getElementById("rline") as HTMLElement).getBoundingClientRect();
          return places.filter((at) => {
            const box = document.querySelector(`#rline [data-i="${at}"]`)?.getBoundingClientRect();
            return !box || box.left < pane.left || box.right > pane.right;
          });
        }, near);
      await waitUntil(async () => (await hidden()).length === 0, "飛んだ行の前後2行が見える", 3_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（見えていない行の頭：${(await hidden()).join("、")}字目）`);
      });
      await waitRline(frame, "飛んだ行の印が消える", (state) => state.reveal === "", 8_000);

      /* ── F8 で端を回って手前の付箋へ（パネルが焦点を持っていても、欄へ戻っている） ── */
      await page.waitForTimeout(2_500); // カーソルの行の知らせが届くのを待つ（sceneMemoJumps の settleCaret と同じ）
      await page.keyboard.press("F8");
      await waitRline(frame, "F8 で手前の付箋の行へ戻る", (state) => state.caret === headOf(NEAR_MEMO) && state.caretInView);

      /* ── 続けて打った字が、そこへ入る ── */
      await page.keyboard.insertText("【続き】");
      await waitRline(frame, "打った字が付箋の行の頭に入る", (state) => state.text.includes(`\n【続き】${NEAR_MEMO}\n`));
      await page.waitForTimeout(800);
      await page.keyboard.press("ControlOrMeta+KeyS");
      const file = path.join(session.manuscriptFolder, EPISODE);
      await waitUntil(
        async () => (await readFile(file, "utf8").catch(() => "")).includes("【続き】"),
        "打った字が原稿ファイルに入る"
      );
      expect((await readFile(file, "utf8")).replace(/\r\n/g, "\n").replace("【続き】", "")).toBe(TEXT);
    },
    RIGHT
  );
}, 240_000);

test("右の面でカーソルを動かすと、校正・メモパネルでいちばん近い付箋の行が光る", async () => {
  await withVsCode(
    "右の面のカーソルの行",
    // 2つの付箋が1画面に入る短い話（押すだけで行き来できるように）
    [{ name: EPISODE, text: `${HEAD}\n// 前の付箋\n二の行。\n三の行。\n四の行。\n五の行。\n// 後の付箋\n終わりの行。\n` }],
    async (session) => {
      const { page } = session;
      const text = `${HEAD}\n// 前の付箋\n二の行。\n三の行。\n四の行。\n五の行。\n// 後の付箋\n終わりの行。\n`;
      const frame = await openRline(page);
      await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
      let found: Frame | undefined;
      await waitUntil(
        async () => {
          found = await memoPanelFrame(page);
          return found !== undefined && (await found.locator("button.go", { hasText: "後の付箋" }).count()) > 0;
        },
        "校正・メモパネルに付箋が並ぶ",
        30_000
      );
      const panel = found as Frame;
      const active = async (): Promise<string> => (await panel.locator(".memo.active").allTextContents()).join("／");
      for (const [line, memo] of [["終わりの行。", "後の付箋"], [HEAD, "前の付箋"]] as const) {
        await clickChar(page, frame, text.indexOf(line));
        await waitUntil(async () => (await active()).includes(memo), `「${line}」を押すと「${memo}」が光る`).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（光っている行：${await active()}）`);
        });
      }
    },
    RIGHT
  );
}, 180_000);

test("右の面で Ctrl+F で探すと、見つけた所に印が付いて見える所まで送られ、Esc でそこにカーソルが来て打てる", async () => {
  await withVsCode(
    "右の面で探す",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openRline(page);
      await clickChar(page, frame, 0);
      await page.keyboard.press("ControlOrMeta+KeyF");
      await waitRline(frame, "探す欄に焦点が移る", (state) => state.focused === "findInput");
      await page.keyboard.insertText(FAR_WORD);
      const hit = await waitRline(frame, "見つけた所に印が付く", (state) => state.find === FAR_WORD);
      expect(hit.scrollLeft, "画面の外の語なのに、送られていない").toBeLessThan(-100);
      expect(hit.caret, "閉じるまでは、カーソルを動かさない").toBe(0);
      expect(hit.focused).toBe("findInput");

      await page.keyboard.press("Escape");
      const landed = await waitRline(
        frame,
        "閉じると、見つけた語の頭にカーソルが来る",
        (state) => state.caret === headOf(FAR_WORD) && state.caretInView && state.focused === "rline"
      );
      expect(landed.find, "探すの印が残っている").toBe("");
      await page.keyboard.insertText("【印】");
      await waitRline(frame, "打った字が、見つけた語の前に入る", (state) => state.text.includes(`【印】${FAR_WORD}`));
    },
    RIGHT
  );
}, 180_000);

/**
 * 右傍線の入力欄（設定「変換中の線」＝右・縦書き）に足した物（画面の自動テスト。設計書6.25.2 の
 * 「右の面と、ほかの面の違い」・6.113）。
 *
 * 何を見張るか：
 * - 折り返した長い段落で、Home が今の列の頭に止まり（続けて押しても戻らない）、→ と ← が1列ずつ動く
 * - Ctrl＋↓・Ctrl＋Backspace・Ctrl＋Delete が語ごとに効き、消した分だけがファイルに入る
 * - 字を落とすと落とした点へ入る
 * - カーソルの見えない所を読んでいて窓の大きさを変えても、読んでいた字が見えている
 *
 * 落とすのは、欄へ DragEvent を送って確かめる（ほかの窓から実際に引いてくる所は、作者の手で見る）。
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { resizeWindows, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_右傍線の続き.md";
const FIRST = "駅で待つ。朝の雨。";
const LONG = "長い段落を折り返すまで書き続ける。".repeat(16);
const READ = "【読んでいた所】";
/** 語ごとに消すキーの修飾。Mac は Option */
const MAC = process.platform === "darwin";
const WORD = MAC ? "Alt" : "Control";
const LINES = [FIRST, LONG, ...Array.from({ length: 60 }, () => "　濡れた舗道に足音が返る。"), READ, ...Array.from({ length: 60 }, () => "　喫茶店は灯りを落としていた。")];
const TEXT = `${LINES.join("\n")}\n`;

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

const caretAt = (frame: Frame): Promise<number> =>
  frame.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement | null)?.selectionStart ?? -1);

/** 折り返した列の頭の字の位置（start〜end の段落。読む順） */
const columnHeads = (frame: Frame, start: number, end: number): Promise<number[]> =>
  frame.evaluate(
    ([from, to]) => {
      const heads: number[] = [];
      let last: number | undefined;
      for (const span of document.querySelectorAll<HTMLElement>("#rline [data-i]")) {
        const at = Number(span.dataset.i);
        if (at < from || at >= to) continue;
        const left = Math.round(span.getBoundingClientRect().left);
        if (left !== last) heads.push(at);
        last = left;
      }
      return heads;
    },
    [start, end] as const
  );

async function clickBefore(session: E2ESession, frame: Frame, at: number): Promise<void> {
  const box = await frame.locator(`#rline [data-i="${at}"]`).boundingBox();
  if (!box) throw new Error(`${at} の字の場所が読めない`);
  await session.page.mouse.click(box.x + box.width / 2, box.y + 2);
  await waitUntil(async () => (await caretAt(frame)) === at, `押した字の前にカーソル（${at}）`);
}

async function press(session: E2ESession, frame: Frame, key: string, expected: number, label: string): Promise<void> {
  await session.page.keyboard.press(key);
  await waitUntil(async () => (await caretAt(frame)) === expected, `${label}（${expected}。いま ${await caretAt(frame)}）`, 5_000);
}

async function open(session: E2ESession): Promise<Frame> {
  const frame = await openEpisode(session.page, EPISODE, FIRST);
  await clickToolButton(frame, "dir");
  await waitUntil(async () => frame.evaluate(() => document.body.classList.contains("rline")), "縦書きにすると右傍線の入力欄になる");
  return frame;
}

const RIGHT = { settings: { "novelai.compositionLine": "right" } };

test("右傍線の入力欄：折り返した列の Home と ←→、語ごとの移動と削除、字を落とす", async () => {
  await withVsCode(
    "右傍線の続き",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await open(session);
      const start = FIRST.length + 1;
      const heads = await columnHeads(frame, start, start + LONG.length);
      expect(heads.length, "長い段落が折り返していない").toBeGreaterThan(3);

      await clickBefore(session, frame, heads[2] + 3);
      await press(session, frame, "Home", heads[2], "Home で今の列の頭へ");
      await session.page.keyboard.press("Home");
      await session.page.waitForTimeout(300);
      expect(await caretAt(frame), "続けて Home を押すと、前の列へ戻った").toBe(heads[2]);
      await press(session, frame, "ArrowRight", heads[1], "→ で1つ前の列の頭へ");
      await press(session, frame, "ArrowRight", heads[0], "もう1回 → で段落の頭へ");
      await press(session, frame, "ArrowLeft", heads[1], "← で次の列の頭へ");

      await clickBefore(session, frame, 0);
      // Mac の Option＋↑↓ は「前の話・次の話」なので、語ごとの移動は Control＋Option＋↑↓（README のキー操作の表）
      await press(session, frame, MAC ? "Control+Alt+ArrowDown" : "Control+ArrowDown", 1, "語ごとの移動で「駅」のうしろへ");
      await session.page.keyboard.press(`${WORD}+Delete`);
      await session.page.keyboard.press(`${WORD}+Backspace`);
      const erased = TEXT.replace("駅で待つ。", "待つ。");
      await waitUntil(async () => frame.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement).value.startsWith("待つ。")), "語ごとに消えた");
      await session.page.keyboard.press("ControlOrMeta+S");
      await waitUntil(async () => (await readEpisode(session)) === erased, "語ごとに消した字だけがファイルから消える", 15_000);

      await frame.evaluate(() => {
        const span = document.querySelector('#rline [data-i="3"]');
        if (!span) throw new Error("落とす先が無い");
        const box = span.getBoundingClientRect();
        const dataTransfer = new DataTransfer();
        dataTransfer.setData("text/plain", "【落】");
        const init = { bubbles: true, cancelable: true, clientX: (box.left + box.right) / 2, clientY: box.top + 2, dataTransfer };
        span.dispatchEvent(new DragEvent("dragover", init));
        span.dispatchEvent(new DragEvent("drop", init));
      });
      await waitUntil(async () => frame.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement).value.includes("【落】")), "落とした字が欄に入る");
      await session.page.keyboard.press("ControlOrMeta+S");
      await waitUntil(async () => (await readEpisode(session)) === erased.replace("待つ。", "待つ。【落】"), "落とした点へ1度だけ入る", 15_000);
    },
    RIGHT
  );
}, 180_000);

test("右傍線の入力欄：読んでいた所を、窓の大きさを変えても見せる", async () => {
  await withVsCode(
    "右傍線と窓の大きさ",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await open(session);
      const at = TEXT.indexOf(READ);
      const visible = () =>
        frame.evaluate((index) => {
          const pane = document.getElementById("rline")?.getBoundingClientRect();
          const box = document.querySelector(`#rline [data-i="${index}"]`)?.getBoundingClientRect();
          return !!pane && !!box && box.left >= pane.left - 1 && box.right <= pane.right + 1;
        }, at);
      // 読んでいる所を欄の頭（右端）へ。カーソルは話の頭のまま
      await frame.evaluate((index) => {
        const pane = document.getElementById("rline");
        const span = document.querySelector(`#rline [data-i="${index}"]`);
        if (pane && span) pane.scrollLeft += span.getBoundingClientRect().right - pane.getBoundingClientRect().right + 8;
      }, at);
      await waitUntil(visible, "読んでいる所が見えている");
      await session.page.waitForTimeout(800);
      for (const size of [{ width: 1000, height: 560 }, { width: 1280, height: 800 }]) {
        await resizeWindows(session.app, size);
        await session.page.waitForTimeout(1_000);
        expect(await visible(), `窓を ${size.width}×${size.height} にしたら、読んでいた所が見えなくなった`).toBe(true);
      }
      expect(await readEpisode(session)).toBe(TEXT);
    },
    RIGHT
  );
}, 180_000);

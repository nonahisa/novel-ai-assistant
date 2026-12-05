/**
 * 右傍線の入力欄（設定「変換中の線」＝右・縦書き）で、←→ が隣の列へ移る（画面の自動テスト。
 * 設計書6.25.2・6.113）。
 *
 * 作者の手の確かめ（2026-12-05）で「横向き矢印が効かず、上下は動きました」と出た。ほかの面
 * （打つ面・組んで書く面）と同じく、縦書きでは ← が次の列（左）、→ が前の列（右）へ移る
 * （作者の答え 2026-12-05）。
 *
 * 何を見張るか：
 * - ← で次の列の同じ高さへ。空の列（改行だけの行）にも止まる
 * - 続けて ← を押すと、最初の高さを覚えたまま次の列へ
 * - → で戻る
 * - 矢印では本文は1字も変わらない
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

const EPISODE = "001_右傍線と矢印.md";
const MARKER = "朝の駅は静かだった。";
const FIRST = `　${MARKER}`;
// 1列目（11字）・空の列・3列目
const TEXT = `${FIRST}\n\n　改札を抜けて、白い息を吐いた。\n`;
const EMPTY_LINE = FIRST.length + 1;
const THIRD_LINE = EMPTY_LINE + 1;

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

/** 欄のカーソルの位置（欄は打つ面の選択を揃えている）と、欄に焦点があるか */
async function caret(frame: Frame): Promise<{ at: number; focused: boolean }> {
  return frame.evaluate(() => {
    const write = document.getElementById("write") as HTMLTextAreaElement | null;
    return { at: write?.selectionStart ?? -1, focused: document.activeElement?.id === "rline" };
  });
}

test("右傍線の入力欄で ← は次の列、→ は前の列の同じ高さへ移る（空の列にも止まる）", async () => {
  await withVsCode(
    "右傍線と矢印",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, MARKER);
      await clickToolButton(frame, "dir");
      await waitUntil(
        async () => frame.evaluate(() => document.body.classList.contains("rline")),
        "縦書きにすると右傍線の入力欄になる"
      );
      // 1列目の4字目（「駅」）の上の端を押す → その字の前にカーソル
      const start = 3;
      const box = await frame.locator(`#rline [data-i="${start}"]`).boundingBox();
      if (!box) throw new Error("1列目の字の場所が読めない");
      await page.mouse.click(box.x + box.width / 2, box.y + 2);
      await waitUntil(async () => (await caret(frame)).at === start, `押した字の前にカーソル（${start}）`);

      const steps: string[] = [];
      const press = async (key: string, expected: number, label: string): Promise<void> => {
        await page.keyboard.press(key);
        const moved = await waitUntil(async () => (await caret(frame)).at === expected, label, 3_000)
          .then(() => true)
          .catch(() => false);
        const now = await caret(frame);
        steps.push(`${key}：${label} 期待=${expected} 実際=${now.at} 焦点=${now.focused} ${moved ? "○" : "×"}`);
      };
      await press("ArrowLeft", EMPTY_LINE, "← で空の列へ");
      await press("ArrowLeft", THIRD_LINE + start, "もう1回 ← で3列目の同じ高さへ");
      await press("ArrowRight", EMPTY_LINE, "→ で空の列へ戻る");
      await press("ArrowRight", start, "もう1回 → で1列目の同じ高さへ戻る");
      expect(steps.filter((line) => line.endsWith("×")), steps.join("\n")).toEqual([]);

      // 矢印では本文は変わらない
      await page.waitForTimeout(500);
      expect(await readEpisode(session)).toBe(TEXT);
    },
    { settings: { "novelai.compositionLine": "right" } }
  );
}, 180_000);

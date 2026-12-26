/**
 * 原稿（note）の書く面で、段落の間だけが広く空く
 * （画面の自動テスト。作者の決定 2026-12-26「段落の間だけ、広く空ける」。設計書6.69）。
 *
 * 見張ること：
 * 1. 段落の間の空行は、段落の中の改行の1行より広い。全角の空白だけの行も同じ。見出し・引用・箇条書きの前後と、
 *    続く空行の2つ目からは広げない
 * 2. 矢印で空行の上下を往復すると、同じ所へ戻る。打った字がその所へ入る
 * 3. 改行を2回押した時点で広がり、続けて打っても・変換しても、打っている行が動かない
 * 4. 長い記事の終わりで打っても、スクロールが跳ねない
 * 5. 見ているだけ・矢印だけでは原稿は1字も変わらない
 *
 * 写真：環境変数 NOVELAI_NOTE_SHOTS に置き場を渡す。AI・GitHub は呼ばない。
 */
import { readFile } from "node:fs/promises";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { shootNoteFace } from "./support/noteFaceShots";
import { noteFile, noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const FILE = "001_見本.md";
const TEXT = [
  "はじめの段落です。",
  "段落の中の改行です。",
  "",
  "次の段落です。",
  "　",
  "全角の空白で空けた段落です。",
  "",
  "",
  "空行を続けた後の段落です。",
  "",
  "## 見出し",
  "",
  "見出しの後の段落です。",
  "",
  "> 引用です。",
  "> 続きです。",
  "",
  "引用の後の段落です。",
  "",
  "- 項目その一",
  "- 項目その二",
  "",
  "終わりの段落です。",
  "",
].join("\n");

interface Row {
  text: string;
  top: number;
  height: number;
}

async function rowsOf(frame: Frame): Promise<Row[]> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll("#compose > p")).map((row) => {
      const box = row.getBoundingClientRect();
      return { text: row.textContent ?? "", top: box.top, height: box.height };
    })
  );
}

/** カーソルのある行の番号と、行の中の置き場所 */
async function caretRow(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const selection = window.getSelection();
    let row: Node | null = selection?.focusNode ?? null;
    while (row && row.parentNode !== document.getElementById("compose")) row = row.parentNode;
    if (!row || !row.parentNode) return "無い";
    return `${Array.from(row.parentNode.childNodes).indexOf(row as ChildNode)}:${selection?.focusOffset}`;
  });
}

const read = async (file: string): Promise<string> => (await readFile(file, "utf8")).replace(/\r\n/g, "\n");

test("段落の間だけが広く空き、矢印を往復しても字とカーソルがずれない", async () => {
  await withVsCode(
    "note の段落の間",
    [{ name: FILE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, FILE, "はじめの段落です");
      const rows = await rowsOf(frame);
      const line = rows[1].height;
      const heights = rows.map((row) => Number((row.height / line).toFixed(2)));
      // 段落の間（2・4・6）だけ
      for (const at of [2, 4, 6]) expect(heights[at], `${at}行目 ${JSON.stringify(heights)}`).toBeCloseTo(1.5, 1);
      for (const at of [0, 3, 7, 9, 11, 13, 16, 18, 21]) expect(heights[at], `${at}行目 ${JSON.stringify(heights)}`).toBeCloseTo(1, 1);
      await shootNoteFace(page, "6-段落の間");

      await placeCaretAfter(frame, "はじめ");
      const down: string[] = [await caretRow(frame)];
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press("ArrowDown");
        down.push(await caretRow(frame));
      }
      expect(down.map((one) => one.split(":")[0]), "1行ずつ下がる").toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8"]);
      const up: string[] = [down[8]];
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press("ArrowUp");
        up.push(await caretRow(frame));
      }
      expect(up.reverse(), "同じ所を通って戻る").toEqual(down);
      expect(await read(noteFile(session, FILE)), "見ているだけでは変わらない").toBe(TEXT);

      await page.keyboard.insertText("★");
      await saveNoteUntil(session, FILE, TEXT.replace("はじめの", "はじめ★の"), "戻った所へ入る");
    },
    noteLaunch()
  );
}, 180_000);

test("改行を2回押すとその時に広がり、続けて打ってもその行が動かない。長い記事の終わりでも跳ねない", async () => {
  const long = Array.from({ length: 200 }, (_, at) => `${at + 1}番目の段落です。`).join("\n\n");
  await withVsCode(
    "note の段落の間：長い記事の終わりで打つ",
    [{ name: FILE, text: long }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, FILE, "番目の段落です");
      const cdp = await page.context().newCDPSession(page);
      await placeCaretAfter(frame, "200番目の段落です。");
      await page.keyboard.press("Enter");
      await waitUntil(async () => (await rowsOf(frame)).length === 400, "1回目の改行");
      const once = (await rowsOf(frame))[399];
      await page.keyboard.press("Enter");
      await waitUntil(async () => (await rowsOf(frame)).length === 401, "2回目の改行");
      await waitUntil(async () => (await rowsOf(frame))[399].height > once.height * 1.4, "段落の間が広がる");
      await page.waitForTimeout(500);

      const where = async (): Promise<{ scroll: number; top: number }> => ({
        scroll: await frame.evaluate(() => document.getElementById("compose")?.scrollTop ?? -1),
        top: (await rowsOf(frame))[400].top,
      });
      const before = await where();
      expect(before.scroll, "終わりまで流れている").toBeGreaterThan(0);
      // 変換の途中（模したもの）と、確定のあと
      for (const text of ["か", "かく", "書く"]) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await page.waitForTimeout(100);
        expect(await where(), `変換の途中「${text}」`).toEqual(before);
      }
      await cdp.send("Input.insertText", { text: "書く" });
      for (let i = 0; i < 10; i += 1) {
        await page.keyboard.insertText("字");
        await page.waitForTimeout(80);
        expect(await where(), `${i + 1}字目`).toEqual(before);
      }
      await saveNoteUntil(session, FILE, `${long}\n\n書く${"字".repeat(10)}`, "打った字だけが増える");
    },
    noteLaunch()
  );
}, 180_000);

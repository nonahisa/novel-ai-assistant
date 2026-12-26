/**
 * 原稿エディターの上の1行：［保存］の字と、字数の内訳（画面の自動テスト、設計書6.124.2・6.124.4・6.113）。
 *
 * 何を見張るか：
 * - 打つと「保存」、Ctrl+S で「保存済み」になる（文書が未保存かは、本物の VS Code の印で決まる）
 * - 打った字が原稿に入っていない赤字が出ている間は、上も「保存できていません」。Ctrl+S を押しても
 *   「保存済み」にならない。赤字が出て面が縮んでも、カーソルの行は見える所に残る
 * - 字数の内訳を開け閉めしても、打つ面のカーソル・焦点・スクロールが動かない（縦書きと右の入力欄）
 *
 * 字の決め方の総当たりは単体テスト（`views/saveStateScript.test.ts`）が見ている。
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import {
  classOpen,
  clickToolButton,
  composeText,
  dropEditsToHost,
  openEpisode,
  placeCaretAfter,
  saveLabel,
  waitSaved,
} from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications } from "./support/workbenchDom";

const EPISODE = "001_上の一行.md";
const MARKER = "朝の駅は静かだった。";
/** 面に収まらない長さ（スクロールを見るため）。行ごとに字を替え、目当ての行を1つに決める */
const LINES = Array.from({ length: 80 }, (_, index) => (index === 0 ? `　${MARKER}` : index === 50 ? "　ここが目当ての行。改札を抜けて、白い息を吐いた。" : `　${"いろはにほへとちりぬるを"[index % 12]}の段の${index}本目。改札を抜けて、白い息を吐いた。`));
const TEXT = `${LINES.join("\n")}\n`;
/** 目当ての行。**半角の数字を入れない**——縦中横の印（span.tcy）で字が割れ、続きの字として探せない */
const DEEP = "ここが目当ての行。";

async function fileText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
}

interface Place {
  face: string;
  active: string;
  scroll: [number, number];
  size: [number, number];
  at: number;
  caret: { left: number; top: number; right: number; bottom: number };
}

/** いま打っている面の、焦点・スクロール・大きさ・カーソルの場所 */
async function place(frame: Frame): Promise<Place> {
  return frame.evaluate(() => {
    const right = document.body.classList.contains("rline");
    const face = document.getElementById(right ? "rline" : "compose") as HTMLElement;
    const write = document.getElementById("write") as HTMLTextAreaElement;
    const selection = window.getSelection();
    const box = right
      ? (document.querySelector(".rl-caret") as HTMLElement).getBoundingClientRect()
      : selection && selection.rangeCount > 0
        ? selection.getRangeAt(0).getBoundingClientRect()
        : new DOMRect();
    return {
      face: face.id,
      active: document.activeElement?.id ?? "",
      scroll: [Math.round(face.scrollLeft), Math.round(face.scrollTop)],
      size: [face.clientWidth, face.clientHeight],
      at: right ? write.selectionStart : (selection?.focusOffset ?? -1),
      caret: { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) },
    };
  });
}

/** 面の奥の行（`DEEP`）を見える所へ寄せてから、その直後へカーソルを置く（`placeCaretAfter` は面を動かさない） */
async function caretDeep(frame: Frame): Promise<void> {
  await placeCaretAfter(frame, DEEP);
  await frame.evaluate((needle) => {
    const line = Array.from(document.querySelectorAll("#compose > *")).find((element) => (element.textContent ?? "").includes(needle));
    line?.scrollIntoView({ block: "end", inline: "end", behavior: "instant" });
  }, DEEP);
}

/** 内訳を開け閉めして、そのたびに `before` と同じ場所かを確かめる */
async function openAndClose(session: E2ESession, frame: Frame): Promise<void> {
  const before = await place(frame);
  // スクロールしていない所で比べても、動かなかったことの証拠にならない
  expect(Math.abs(before.scroll[0]) + before.scroll[1], `面がスクロールしていません（${JSON.stringify(before)}）`).toBeGreaterThan(0);

  await frame.locator("#countsButton").click();
  await waitUntil(() => classOpen(frame, "countsPanel"), "字数の内訳が開く", 5_000);
  await holdsFor(async () => JSON.stringify(await place(frame)) === JSON.stringify(before), "内訳を開いたあとのカーソル・焦点・スクロール", 1_000);
  await frame.locator("#countsButton").click();
  await waitUntil(async () => !(await classOpen(frame, "countsPanel")), "もう一度押すと閉じる", 5_000);
  expect(await place(frame)).toEqual(before);

  await frame.locator("#countsButton").click();
  await waitUntil(() => classOpen(frame, "countsPanel"), "字数の内訳がまた開く", 5_000);
  await session.page.keyboard.press("Escape");
  await waitUntil(async () => !(await classOpen(frame, "countsPanel")), "Esc で閉じる", 5_000);
  expect(await place(frame)).toEqual(before);
}

test("打つと上の字が「保存」になり、Ctrl+S で「保存済み」になる", async () => {
  await withVsCode("上の一行：保存の字", [{ name: EPISODE, text: TEXT }], async (session) => {
    const { page } = session;
    const frame = await openEpisode(page, EPISODE, MARKER);
    await waitSaved(frame, "開いた直後（未保存の字が無い）は「保存済み」");

    await placeCaretAfter(frame, "朝の駅は");
    await page.keyboard.insertText("とても");
    await waitUntil(async () => (await composeText(frame)).includes("朝の駅はとても静か"), "打った字が画面に出る");
    // 便が往復して文書に入ったあとも、ファイルに書くまでは「保存」のまま
    await holdsFor(async () => (await saveLabel(frame)) === "保存", "保存する前の「保存」", 2_000);

    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(async () => (await fileText(session)).includes("朝の駅はとても静か"), "Ctrl+S でファイルに入る", 15_000);
    await waitSaved(frame);
    await holdsFor(async () => (await saveLabel(frame)) === "保存済み", "保存したあとの「保存済み」", 2_000);
  });
}, 180_000);

test("打った字が原稿に入っていない赤字の間は、上も「保存できていません」で、カーソルの行は見える所に残る", async () => {
  await withVsCode("上の一行：届かない字", [{ name: EPISODE, text: TEXT }], async (session) => {
    const { page } = session;
    const frame = await openEpisode(page, EPISODE, MARKER);
    await waitSaved(frame, "開いた直後は「保存済み」");
    await clearNotifications(page);
    await caretDeep(frame);
    await dropEditsToHost(frame);
    const before = await place(frame);
    await page.keyboard.insertText("乙");
    await waitUntil(() => classOpen(frame, "unsent"), "届かない字の赤字が出る", 20_000);
    expect(await saveLabel(frame)).toBe("保存できていません");

    // 赤字は場所を取り、カーソルの行は縮んだ面の中に残る
    await waitUntil(async () => (await place(frame)).size[1] < before.size[1], "赤字のぶん、本文の面が縮む", 5_000);
    const seen = await frame.evaluate(() => {
      const box = (document.getElementById("compose") as HTMLElement).getBoundingClientRect();
      const caret = (window.getSelection() as Selection).getRangeAt(0).getBoundingClientRect();
      return { top: caret.top - box.top, bottom: box.bottom - caret.bottom };
    });
    expect(seen.top, "カーソルの行が面の上へ隠れました").toBeGreaterThanOrEqual(-1);
    expect(seen.bottom, "カーソルの行が赤字の下へ隠れました").toBeGreaterThanOrEqual(-1);

    // 文書そのものは未保存でないので、Ctrl+S は通ってしまうことがある。それでも「保存済み」とは言わない
    await page.keyboard.press("ControlOrMeta+KeyS");
    await holdsFor(async () => (await saveLabel(frame)) !== "保存済み", "打った字が入っていない間の上の字（「保存済み」と言わない）", 6_000);
    expect(await classOpen(frame, "unsent")).toBe(true);
    expect(await saveLabel(frame)).toBe("保存できていません");
    expect(await fileText(session)).toBe(TEXT);
  });
}, 180_000);

test("字数の内訳を開け閉めしても、縦書きの面のカーソル・焦点・スクロールが動かない", async () => {
  await withVsCode(
    "上の一行：内訳（縦書き）",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, MARKER);
      await clickToolButton(frame, "dir");
      await waitUntil(
        async () => frame.evaluate(() => getComputedStyle(document.getElementById("compose") as HTMLElement).writingMode.startsWith("vertical")),
        "縦書きになる"
      );
      await caretDeep(frame);
      await session.page.waitForTimeout(500);
      await openAndClose(session, frame);
    },
    { settings: { "novelai.compositionLine": "left" } }
  );
}, 180_000);

test("字数の内訳を開け閉めしても、右の入力欄のカーソル・焦点・スクロールが動かない", async () => {
  await withVsCode(
    "上の一行：内訳（右の入力欄）",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, MARKER);
      await clickToolButton(frame, "dir");
      await waitUntil(async () => frame.evaluate(() => document.body.classList.contains("rline")), "縦書きにすると右の入力欄になる");
      const target = frame.locator(`#rline [data-i="${TEXT.indexOf(DEEP)}"]`);
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      if (!box) throw new Error("目当ての字の場所が読めない");
      await page.mouse.click(box.x + box.width / 2, box.y + 2);
      await waitUntil(async () => (await place(frame)).active === "rline", "右の入力欄に焦点が入る");
      await page.waitForTimeout(500);
      await openAndClose(session, frame);
    },
    { settings: { "novelai.compositionLine": "right" } }
  );
}, 180_000);

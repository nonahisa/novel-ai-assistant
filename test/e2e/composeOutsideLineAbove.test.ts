/**
 * 書いている間に、外（同期など）から上に行が足されても、続けて打った字が、打っていた行に入る
 * （画面の自動テスト、設計書6.25.8。2026-12-26）。
 *
 * 組んで書く面は、組み直したあとのカーソルを、届く前の本文の字数の位置へそのまま戻していた。上に行が
 * 増えると、その分だけ手前の別の行にずれ、続きの字がそこへ入った。
 *
 * 外からの書き換えは、ファイルを直に書き換えて起こす（同期が原稿を入れ替えるのと同じ道）。
 * **AI は呼ばない。**
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { composeText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_上に行が増える.md";
const LINES = ["　朝の駅は静かだった。", "　改札を抜けて、白い息を吐いた。", "　電車はまだ来ない。", ""];
const ABOVE = ["　別のパソコンで、頭に足した一行目。", "　もう一行、足した。"];
const BELOW = "　終わりにも足した。";

test("上と下に行が足されたあとに打った字が、打っていた行に入る", async () => {
  await withVsCode("外から上に行が増える", [{ name: EPISODE, text: LINES.join("\n") }], async (session) => {
    const { page } = session;
    const file = path.join(session.manuscriptFolder, EPISODE);
    const frame = await openEpisode(page, EPISODE, "改札を抜けて");
    await placeCaretAfter(frame, "改札を抜けて、");

    await writeFile(file, [...ABOVE, ...LINES.slice(0, -1), BELOW, ""].join("\n"), "utf8");
    await waitUntil(async () => (await composeText(frame)).includes("終わりにも足した"), "外からの行が画面に出る", 20_000);
    await page.keyboard.insertText("【続き】");
    await waitUntil(async () => (await composeText(frame)).includes("【続き】"), "打った字が画面に出る");

    await page.keyboard.press("ControlOrMeta+KeyS");
    let saved = "";
    await waitUntil(async () => {
      saved = (await readFile(file, "utf8")).replace(/\r\n/g, "\n");
      return saved.includes("【続き】");
    }, "打った字がファイルに入る");
    expect(saved.split("\n")).toEqual([
      ...ABOVE,
      LINES[0],
      "　改札を抜けて、【続き】白い息を吐いた。",
      LINES[2],
      BELOW,
      "",
    ]);
  });
}, 180_000);

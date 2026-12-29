/**
 * 同じ話を2つのタブで並べて開き、片方で直すともう片方の画面にも出る
 * （画面の自動テスト、設計書6.25.11・6.113。実機確認リスト A-20 を機械へ移したもの）。
 *
 * 2枚目は、作者が「エディターを右へ分割」で作る道で作る。並べている間は、押した面の向きだけが替わる
 * （作者の決定 2026-12-26、台帳 D0075。作品の種類ごとにそろえる決まり〔6.25.5〕の例外）。
 *
 * - 2枚目を縦書きにしても1枚目は横書きのまま。字の大きさはそろい、そのときも向きは動かない
 * - 並べている間に選んだ向きは、次に開く話の向きにならない
 * - VS Code を起こし直しても、縦と横に並んだ形のまま戻る。1枚に減らして起こし直すと、種類の向き（横）で開く
 * - 「縦書き表示」の命令で縦横に並べた形も、同じ種類の別の話で向きを替えたときに崩れない
 * - 1枚目で打った字が、保存の前に2枚目にも出る（同じ文書を見ているので）。逆も同じ
 * - 保存すると、両方の字が1つのファイルに入る（片方が古い中身のまま書いて巻き戻さない）
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, composeText, frameLayer, manuscriptFrames, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { isVerticalFace, OPEN_VERTICAL_PRESS, VERTICAL_LAUNCH } from "./support/verticalFace";
import { restartVsCode, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_並べて開く.md";
const OTHER = "002_別の話.md";
const OTHER_TEXT = "　別の話の本文。\n";
const TEXT = "　朝の駅は静かだった。\n　改札を抜けて、白い息を吐いた。\n";

const SPLIT_KEY = "ctrl+alt+shift+o";
const SPLIT_PRESS = "Control+Alt+Shift+KeyO";

const FOCUS_FIRST_PRESS = "Control+Alt+Shift+KeyF";
const FOCUS_SECOND_PRESS = "Control+Alt+Shift+KeyG";
const CLOSE_PRESS = "Control+Alt+Shift+KeyW";
const GROUP_KEYS = [
  { key: SPLIT_KEY, command: "workbench.action.splitEditorRight" },
  { key: "ctrl+alt+shift+f", command: "workbench.action.focusFirstEditorGroup" },
  { key: "ctrl+alt+shift+g", command: "workbench.action.focusSecondEditorGroup" },
  { key: "ctrl+alt+shift+w", command: "workbench.action.closeActiveEditor" },
];

/** `marker` を描いている面を、左から順に（裏へ回った面は入れない） */
async function facesFromLeft(page: Page, marker: string): Promise<Frame[]> {
  const found: Array<{ frame: Frame; x: number }> = [];
  for (const frame of await manuscriptFrames(page)) {
    if (!(await composeText(frame).catch(() => "")).includes(marker)) continue;
    const layer = await frameLayer(page, frame).catch(() => undefined);
    const box = layer?.inFront ? await (await frame.frameElement()).boundingBox() : null;
    if (box) found.push({ frame, x: box.x });
  }
  return found.sort((a, b) => a.x - b.x).map((face) => face.frame);
}

/** `marker` の面の向き（縦なら true）が、左から `wanted` になるまで待つ */
async function waitDirections(page: Page, marker: string, wanted: boolean[], label: string): Promise<Frame[]> {
  let faces: Frame[] = [];
  let now: boolean[] = [];
  await waitUntil(
    async () => {
      faces = await facesFromLeft(page, marker);
      now = await Promise.all(faces.map(isVerticalFace));
      return JSON.stringify(now) === JSON.stringify(wanted);
    },
    label,
    30_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（左からの向き：${JSON.stringify(now)}）`);
  });
  return faces;
}

/** 本文の字の大きさ（px） */
const sizeOf = (frame: Frame): Promise<number> =>
  frame.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--novelai-size")) || 0);

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

test("同じ話を2枚で開いて、片方だけを縦書きにでき、片方で打った字がもう片方にも出て、保存すると両方の字がファイルに入る", async () => {
  await withVsCode(
    "2枚の同期",
    [{ name: EPISODE, text: TEXT }, { name: OTHER, text: OTHER_TEXT }],
    async (session) => {
      const { page } = session;
      const first = await openEpisode(page, EPISODE, "改札を抜けて");

      // 右へ分割して、同じ話の2枚目を作る
      await pressWorkbenchKey(page, SPLIT_PRESS);
      let second: Frame | undefined;
      await waitUntil(
        async () => {
          const frames = await manuscriptFrames(page);
          if (frames.length < 2) return false;
          second = frames.find((frame) => frame !== first);
          return second !== undefined && (await composeText(second).catch(() => "")).includes("改札を抜けて");
        },
        "同じ話の2枚目が開いて本文が出る",
        20_000
      );
      const right = second as Frame;

      // 2枚目だけを縦書きにする。1枚目が横のままかは、両方に字が届いたあとでも見る（知らせが行き渡ったあと）
      await clickToolButton(right, "dir");
      await waitUntil(async () => await isVerticalFace(right), "2枚目が縦書きになる");

      // 1枚目で打つ → 保存の前に、2枚目にも出る
      await placeCaretAfter(first, "朝の駅は静かだった。");
      await page.keyboard.insertText("【1枚目で足した】");
      await waitUntil(async () => (await composeText(first)).includes("【1枚目で足した】"), "1枚目の面に打った字が出る");
      await waitUntil(
        async () => (await composeText(right)).includes("【1枚目で足した】"),
        "2枚目の面にも、1枚目で打った字が出る"
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（2枚目の面の本文：${JSON.stringify(await composeText(right))}）`);
      });

      // 2枚目で打つ → 1枚目にも出る
      await placeCaretAfter(right, "白い息を吐いた。");
      await page.keyboard.insertText("【2枚目で足した】");
      await waitUntil(async () => (await composeText(right)).includes("【2枚目で足した】"), "2枚目の面に打った字が出る");
      await waitUntil(
        async () => (await composeText(first)).includes("【2枚目で足した】"),
        "1枚目の面にも、2枚目で打った字が出る"
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（1枚目の面の本文：${JSON.stringify(await composeText(first))}）`);
      });
      // 先に打った字が、あとの字で巻き戻っていない
      expect(await composeText(first)).toContain("【1枚目で足した】");
      expect(await composeText(right)).toContain("【1枚目で足した】");
      expect([await isVerticalFace(first), await isVerticalFace(right)], "1枚目は横、2枚目は縦のまま").toEqual([false, true]);

      // 1枚目で字を大きくすると、大きさは2枚目にもそろう。2枚目の向きは戻らず、打った字も消えない
      const before = await sizeOf(right);
      await clickToolButton(first, "bigger");
      await waitUntil(async () => (await sizeOf(right)) === before + 1, "字の大きさは2枚目にもそろう");
      expect([await isVerticalFace(first), await isVerticalFace(right)], "大きさを変えても向きは面ごとのまま").toEqual([false, true]);
      expect(await composeText(right)).toContain("【2枚目で足した】");

      // 保存すると、両方の字が1つのファイルに入る（ファイルで見る）
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(
        async () => {
          const text = await readEpisode(session);
          return text.includes("【1枚目で足した】") && text.includes("【2枚目で足した】");
        },
        "両方で打った字がファイルに入る"
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（ファイル：${JSON.stringify(await readEpisode(session))}）`);
      });

      // 並べている間に選んだ縦書きは、種類の覚えになっていない（ほかの話は横書きで開く）
      const other = await openEpisode(page, OTHER, "別の話の本文");
      expect(await isVerticalFace(other), "ほかの話まで縦書きで開きました").toBe(false);
    },
    { keybindings: [{ key: SPLIT_KEY, command: "workbench.action.splitEditorRight" }] }
  );
}, 180_000);

test("縦と横に並べた形は、VS Code を起こし直しても戻る。1枚に減らしてから起こし直すと、種類の向きで開く", async () => {
  await withVsCode(
    "2枚の向きの開き直し",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const marker = "改札を抜けて";
      await openEpisode(session.page, EPISODE, marker);
      await pressWorkbenchKey(session.page, SPLIT_PRESS);
      const [, right] = await waitDirections(session.page, marker, [false, false], "同じ話が2枚、横書きで並ぶ");
      await clickToolButton(right, "dir");
      await waitDirections(session.page, marker, [false, true], "右だけが縦書きになる");

      await restartVsCode(session);
      await waitDirections(session.page, marker, [false, true], "起こし直しても、左は横・右は縦のまま");

      // 左を閉じて縦の1枚だけにする。並べていないので、次に開いたときは種類の向き（横）に従う
      await pressWorkbenchKey(session.page, FOCUS_FIRST_PRESS);
      await pressWorkbenchKey(session.page, CLOSE_PRESS);
      await waitDirections(session.page, marker, [true], "縦の1枚だけが残り、その場では向きが動かない");
      await restartVsCode(session);
      await waitDirections(session.page, marker, [false], "1枚で起こし直すと、種類の向き（横）で開く");
    },
    { keybindings: GROUP_KEYS }
  );
}, 300_000);

test("「縦書き表示」で縦横に並べた形は、別の話で向きを替えても崩れない", async () => {
  await withVsCode(
    "命令で並べた縦と横",
    [{ name: EPISODE, text: TEXT }, { name: OTHER, text: OTHER_TEXT }],
    async ({ page }) => {
      const marker = "改札を抜けて";
      const otherMarker = "別の話の本文";
      await openEpisode(page, EPISODE, marker);
      await pressWorkbenchKey(page, SPLIT_PRESS);
      await waitDirections(page, marker, [false, false], "同じ話が2枚、横書きで並ぶ");
      await pressWorkbenchKey(page, OPEN_VERTICAL_PRESS);
      let before: boolean[] = [];
      await waitUntil(
        async () => {
          before = await Promise.all((await facesFromLeft(page, marker)).map(isVerticalFace));
          return before.length === 2 && before.filter((vertical) => vertical).length === 1;
        },
        "「縦書き表示」で、片方だけが縦書きになる",
        20_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（左からの向き：${JSON.stringify(before)}）`);
      });

      // 別の話を3つ目の列へ。2つ目の列に残った写しは閉じて、同じ話の2枚をまた並べる
      await pressWorkbenchKey(page, FOCUS_SECOND_PRESS);
      await openEpisode(page, OTHER, otherMarker);
      await pressWorkbenchKey(page, SPLIT_PRESS);
      await waitDirections(page, otherMarker, [false, false], "別の話が2つ目と3つ目の列に出る");
      await pressWorkbenchKey(page, FOCUS_SECOND_PRESS);
      await pressWorkbenchKey(page, CLOSE_PRESS);
      const [other] = await waitDirections(page, otherMarker, [false], "別の話は3つ目の列だけになる");
      await waitDirections(page, marker, before, "同じ話の2枚が、また並ぶ");

      // 種類の覚えが縦 → 横と替わっても、並んだ2枚は動かない（どちらの面も一度は引かれうる）
      for (const vertical of [true, false]) {
        await clickToolButton(other, "dir");
        await waitDirections(page, otherMarker, [vertical], "別の話の向きが替わる");
        // 大きさは今までどおりそろう。そろったのを見てから向きを読む（知らせが行き渡ったあと）
        const [left] = await facesFromLeft(page, marker);
        const size = await sizeOf(left);
        await clickToolButton(other, "bigger");
        await waitUntil(async () => (await sizeOf(left)) === size + 1, "字の大きさは並んだ面にもそろう", 15_000);
        await waitDirections(page, marker, before, "並んだ2枚の向きは動かない");
      }
    },
    { windowSize: { width: 1600, height: 900 }, keybindings: [...GROUP_KEYS, ...VERTICAL_LAUNCH.keybindings] }
  );
}, 240_000);

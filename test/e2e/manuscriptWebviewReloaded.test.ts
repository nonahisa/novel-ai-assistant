/**
 * 画面だけが読み込み直しても、打った字の扱いが変わらない（設計書6.25.9。2026-12-27）。
 *
 * 画面は便の番号を1から付け直すのに、本体の「何番まで裁いたか・当てたか」は同じパネルのまま残る。
 * そのまま比べると、新しい画面の便がどれも「もう済んだ」に見え、
 * - 打った字が入る前に［保存］が済んだことになり、**打った字がファイルに入らない**
 * - 打った字を知らない本文で画面が描き直され、打った字が一瞬消える・控えの帯へ回る
 *
 * 読み込み直しは VS Code の命令「開発者: Webview の再読み込み」で起こす。打った字の便だけを
 * 外側の枠で遅らせて（`delayEditsToHost`）、［保存］が便より先に着く順を毎回作る。
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import {
  classOpen,
  composeText,
  composeTrace,
  delayEditsToHost,
  manuscriptFrames,
  openEpisode,
  placeCaretAfter,
  startComposeTrace,
} from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_読み込み直し.md";
const MARKER = "朝の駅は静かだった。";
const TEXT = `　${MARKER}\n　改札を抜けて、白い息を吐いた。\n`;
const RELOAD_KEY = "ctrl+alt+shift+u";
const RELOAD_PRESS = "Control+Alt+Shift+KeyU";
/** 前の画面で打つ数。読み込み直したあとに打つ数より多くして、本体の番号のほうを大きくしておく */
const BEFORE = 12;

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

/** 画面だけを読み込み直し、新しい画面が本文を描くまで待つ */
async function reloadFace(page: Page, old: Frame, expected: string): Promise<Frame> {
  await old.evaluate(() => void ((window as unknown as { __e2eOld?: boolean }).__e2eOld = true));
  await pressWorkbenchKey(page, RELOAD_PRESS);
  let fresh: Frame | undefined;
  await waitUntil(
    async () => {
      for (const frame of await manuscriptFrames(page)) {
        const isOld = await frame
          .evaluate(() => (window as unknown as { __e2eOld?: boolean }).__e2eOld === true)
          .catch(() => true);
        if (!isOld && (await composeText(frame).catch(() => "")).includes(expected)) fresh = frame;
      }
      return fresh !== undefined;
    },
    "画面が読み込み直されて、本文が出る",
    20_000
  );
  return fresh as Frame;
}

test("画面だけを読み込み直したあとも、打った字は消えず、［保存］は打った字が入ってから済む", async () => {
  await withVsCode(
    "画面の読み込み直し",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const first = await openEpisode(page, EPISODE, "改札を抜けて");
      await placeCaretAfter(first, MARKER);
      for (let k = 0; k < BEFORE; k++) {
        await page.keyboard.insertText("あ");
        await page.waitForTimeout(40);
      }
      const typedBefore = "あ".repeat(BEFORE);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(async () => (await readEpisode(session)).includes(typedBefore), "読み込み直す前の字がファイルに入る");

      const face = await reloadFace(page, first, typedBefore);
      await delayEditsToHost(face, 300);
      await placeCaretAfter(face, typedBefore);
      await page.waitForTimeout(500);
      await startComposeTrace(face);

      // 続けて打つ。一度出た字は、あとの記録でも消えない
      const tokens = ["【一】", "【二】", "【三】", "【四】", "【五】"];
      for (const token of tokens) {
        await page.keyboard.insertText(token);
        await page.waitForTimeout(110);
      }
      // 便が着くより先に［保存］を押す
      await face.locator("#saveCheck").click();
      const expected = `${MARKER}${typedBefore}${tokens.join("")}\n`;
      await waitUntil(async () => (await readEpisode(session)).includes(expected), "［保存］で、打った字が全部ファイルに入る", 8_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（ファイル：${JSON.stringify(await readEpisode(session))}）`);
        }
      );
      const trace = await composeTrace(face);
      for (const token of tokens) {
        const seen = trace.findIndex((entry) => entry.text.includes(token));
        expect(seen, `${token} が画面に出ていない`).toBeGreaterThan(-1);
        expect(trace.slice(seen).filter((entry) => !entry.text.includes(token)), `${token} が画面から消えた`).toEqual([]);
      }
      expect(await classOpen(face, "rescue"), "控えの帯が出た").toBe(false);
    },
    { keybindings: [{ key: RELOAD_KEY, command: "workbench.action.webview.reloadWebviewAction" }] }
  );
}, 180_000);

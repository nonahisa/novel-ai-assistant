/**
 * 上にメモの行を足して行番号がずれたあとも、校正・メモパネルで編集者の提案を［採る］と本文に入る
 * （画面の自動テスト、設計書6.96.5「行番号のずれ」・6.113。作者の答え 2026-12-09。1.15.8）。
 *
 * 台帳の提案は届いたときの行番号を持つ。上に行が入ると、その行では原文が見つからず
 * 「提案が届いてから本文が変わっているため…」で断っていた。1.15.8 から提案は届いたときの
 * 行の文（`lineText`）と、その行より上のメモでない行の数（`bodyLine`）を持ち、［採る］は
 * 同じ文で上のメモでない行の数が同じ行へ移して当てる。単体テストは本文の読み書きを偽物にして
 * いるので、本物の拡張機能ホストで、本文のファイルが書き換わるかを見る。
 *
 * 1. 提案（2行目「姉→兄」）が届いたあと、本文の頭にメモの行が入っている：［採る］で、
 *    ずれた3行目が「兄ががそう言った。」になる
 * 2. 同じ形で、本当の行が書き直され、同じ文の写しが別の行にある：［採る］でも本文は変わらず
 *    （写しへ当てず、ずれて来た行も書き換えない）、理由の知らせが出る
 *
 * **AI は呼ばない。** 提案は `.aiwriter/proposals/proposals.jsonl` へ見本を置く。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, notificationTexts } from "./support/workbenchDom";

const EPISODE = "001_駅.txt";
const LINE = "　姉ががそう言った。";
const MEMO = "// 呼び方を確かめる";
const OPENING = "　終電を逃した駅のホームに、雨の音だけが残っていた。";
const CLOSING = "　ホームの時計が、零時を指していた。";
/** 提案が届いたときの本文（2行目が直す行） */
const ORIGINAL = "姉ががそう言った。";
/** 届いたあと、頭にメモの行が入った本文（直す行は3行目へずれた） */
const SHIFTED = [MEMO, OPENING, LINE, CLOSING, ""].join("\n");
/** ずれた本文で、本当の行（3行目）が書き直され、同じ文の写しが下にある形 */
const SHIFTED_REWRITTEN = [MEMO, OPENING, "　兄は黙っていた。", CLOSING, LINE, ""].join("\n");

async function fileText(session: E2ESession): Promise<string> {
  const raw = await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "");
  return raw.replace(/\r\n/g, "\n");
}

async function countIn(frame: Frame, selector: string): Promise<number> {
  return frame.evaluate((query) => document.querySelectorAll(query).length, selector);
}

async function openMemoPanel(page: Page): Promise<Frame> {
  await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
  let memo: Frame | undefined;
  await waitUntil(
    async () => {
      memo = await memoPanelFrame(page);
      return memo !== undefined && (await countIn(memo, 'button[data-act="proposalAccept"]')) >= 1;
    },
    "校正・メモパネルに編集者の提案の［採る］が並ぶ",
    30_000
  );
  if (!memo) throw new Error("校正・メモパネルが見つかりません");
  return memo;
}

/** 2行目「姉→兄」の提案を台帳へ置く（`memoFixSameLine` と同じ形） */
const withProposal = {
  prepareWork: async ({ workFolder }) => {
    const line = JSON.stringify({
      kind: "proposal",
      id: "shifted-proposal",
      time: new Date().toISOString(),
      proposer: "画面テスト編集者",
      file: `本文/${EPISODE}`,
      line: 2,
      original: ORIGINAL,
      target: "姉",
      suggestion: "兄",
      reason: "兄の言葉です",
      category: "typo",
      // 届いたときの2行目の文と、その上のメモでない行の数（1行目の OPENING だけ）
      lineText: LINE,
      bodyLine: 1,
    });
    const dir = path.join(workFolder, ".aiwriter", "proposals");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "proposals.jsonl"), `${line}\n`, "utf8");
  },
} satisfies LaunchOptions;

test("上にメモの行が入って行がずれても、編集者の提案を［採る］と本文に入る", async () => {
  await withVsCode(
    "行のずれた提案を採る",
    [{ name: EPISODE, text: SHIFTED }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await placeCaretAfter(frame, "終電を逃した");
      const memo = await openMemoPanel(page);
      await clearNotifications(page);

      await memo.locator('button[data-act="proposalAccept"]').first().click();
      const expected = SHIFTED.replace(LINE, "　兄ががそう言った。");
      await waitUntil(async () => (await fileText(session)) === expected, "ずれた行に提案の直しが入る", 15_000).catch(
        async (error: unknown) => {
          throw new Error(
            `${String(error)}（本文：${JSON.stringify(await fileText(session))}／知らせ：${JSON.stringify(await notificationTexts(page))}）`
          );
        }
      );
      const bad = (await notificationTexts(page)).filter((text) => /特定できません|重なる/.test(text));
      expect(bad, "位置を特定できないの知らせが出ています").toEqual([]);
      await holdsFor(async () => (await fileText(session)) === expected, "直した本文が保たれる", 3_000);
    },
    withProposal
  );
});

test("行がずれ、本当の行が書き直されて同じ文の写しが別の行にあるときは、［採る］でも本文を変えずに理由を出す", async () => {
  await withVsCode(
    "行のずれた提案を写しへ当てない",
    [{ name: EPISODE, text: SHIFTED_REWRITTEN }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await placeCaretAfter(frame, "終電を逃した");
      const memo = await openMemoPanel(page);
      await clearNotifications(page);

      await memo.locator('button[data-act="proposalAccept"]').first().click();
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes("この提案の位置を特定できませんでした")),
        "位置を特定できないの知らせが出る",
        15_000
      );
      await holdsFor(async () => (await fileText(session)) === SHIFTED_REWRITTEN, "本文は変わらない", 3_000);
    },
    withProposal
  );
});

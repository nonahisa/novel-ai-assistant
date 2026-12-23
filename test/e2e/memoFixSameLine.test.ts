/**
 * 同じ行に指摘が2件あるとき、校正・メモパネルの［直す］を続けて押すと本文が両方直る
 * （画面の自動テスト、設計書6.96.5・6.113）。
 *
 * 置き場（`findings.jsonl`）・台帳（`proposals.jsonl`）の原文は検知した日のまま残り、
 * 並べ直すたびに読み直される。同じ行の片方を当てると、もう片方の原文が本文から消えて
 * 「見つかりません」で外れていた（2026-12-08 モバイル版の実機）。直した書き換えは
 * `core/lineEditJournal.ts` が起動のあいだ控え、書く側（［直す］）と引く側（パネルの
 * 並べ直し）が同じ控えで出会って、残った指摘が写し直される。単体テストは本文の読み書きを
 * 偽物にしているので、本物の拡張機能ホストでその出会いを見張る。
 *
 * 1. 同じ行の AI の指摘2件（姉→兄・がが→が）を、続けて［直す］：1件目のあと2件目がパネルに残り、
 *    2件目も当たって、本文のファイルがその行で「兄がそう言った。」になる（外れない）
 * 2. 編集者の提案（姉→兄）を［採る］（校正・メモパネルの提案の行）あと、同じ行の AI の指摘
 *    （がが→が）を［直す］：本文が両方直る
 *
 * **AI は呼ばない。** 指摘は `.aiwriter/findings.jsonl`、提案は `.aiwriter/proposals/proposals.jsonl` へ見本を置く。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { writeSampleFindings, type SampleFinding } from "./support/sampleFinding";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, dialogText, notificationTexts } from "./support/workbenchDom";

const EPISODE = "001_駅.txt";
const LINE = "　姉ががそう言った。";
const FIXED_LINE = "　兄がそう言った。";
const TEXT = ["　終電を逃した駅のホームに、雨の音だけが残っていた。", LINE, "　ホームの時計が、零時を指していた。", ""].join("\n");
const FIXED_TEXT = TEXT.replace(LINE, FIXED_LINE);
/** 指摘・提案が指す原文（行の本文。先頭の字下げを除く） */
const ORIGINAL = "姉ががそう言った。";

const AI_BROTHER: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: ORIGINAL,
  target: "姉",
  suggestion: "兄",
  message: "この場面の人物は兄です",
};
const AI_GA: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: ORIGINAL,
  target: "がが",
  suggestion: "が",
  message: "「が」が重なっています",
};

/** 編集者の提案（前の版の編集者が手で置いた形。`editorDecisionsReturn` と同じ） */
const PROPOSER = "画面テスト編集者";
const PROPOSAL_REASON = "兄の言葉です";

async function fileText(session: E2ESession): Promise<string> {
  const raw = await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "");
  return raw.replace(/\r\n/g, "\n");
}

async function countIn(frame: Frame, selector: string): Promise<number> {
  return frame.evaluate((query) => document.querySelectorAll(query).length, selector);
}

async function openMemoPanel(page: Page, selector: string, count: number): Promise<Frame> {
  await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
  let memo: Frame | undefined;
  await waitUntil(
    async () => {
      memo = await memoPanelFrame(page);
      return memo !== undefined && (await countIn(memo, selector)) >= count;
    },
    `校正・メモパネルに ${selector} が ${count} つ並ぶ`,
    30_000
  );
  if (!memo) throw new Error("校正・メモパネルが見つかりません");
  return memo;
}

/** 「見つかりません」の類の知らせ・確認の窓が出ていないこと（出ていれば、指摘が外れた） */
async function expectNoMissingNotice(page: Page, what: string): Promise<void> {
  expect(await dialogText(page), `${what}：思いがけず確認の窓が出ています`).toBeUndefined();
  const notices = await notificationTexts(page);
  const bad = notices.filter((text) => /見つかりません|重なる|特定できません/.test(text));
  expect(bad, `${what}：直す所が見つからない・重なるの知らせが出ています（知らせ：${JSON.stringify(notices)}）`).toEqual([]);
}

test("同じ行の AI の指摘2件を続けて［直す］と、2件目も外れずに当たり、本文が両方直る", async () => {
  await withVsCode(
    "同じ行の指摘2件を続けて直す",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await writeSampleFindings(session.workFolder, [AI_BROTHER, AI_GA]);
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await placeCaretAfter(frame, "終電を逃した");

      const memo = await openMemoPanel(page, 'button[data-act="fix"]', 2);
      await clearNotifications(page);
      expect(await countIn(memo, 'button[data-act="fix"]')).toBe(2);

      // 1件目の［直す］：本文が変わり、パネルには2件目が残る
      await memo.locator('button[data-act="fix"]').first().click();
      await waitUntil(
        async () => {
          const text = await fileText(session);
          // 空は「読めなかった」（fileText の決まり）。入れ替わったとは数えない
          return text !== "" && text !== TEXT;
        },
        "1件目の直しが本文のファイルに入る",
        15_000
      );
      const afterFirst = await fileText(session);
      expect([TEXT.replace(LINE, "　兄ががそう言った。"), TEXT.replace(LINE, "　姉がそう言った。")], "1件目だけが当たった形").toContain(afterFirst);
      // 並べ直しのあとも、2件目が［直す］で残っている（「消えた」として外れない）
      await waitUntil(
        async () => (await countIn(memo, 'button[data-act="fix"]')) === 1,
        "校正・メモパネルに2件目の［直す］が1つだけ残る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（［直す］の数：${await countIn(memo, 'button[data-act="fix"]')}／本文：${JSON.stringify(afterFirst)}／知らせ：${JSON.stringify(await notificationTexts(page))}）`
        );
      });
      await expectNoMissingNotice(page, "1件目のあと");

      // 2件目の［直す］：両方直る
      await memo.locator('button[data-act="fix"]').first().click();
      await waitUntil(async () => (await fileText(session)) === FIXED_TEXT, "2件目の直しも本文のファイルに入り、両方直る", 15_000).catch(
        async (error: unknown) => {
          throw new Error(
            `${String(error)}（本文：${JSON.stringify(await fileText(session))}／知らせ：${JSON.stringify(await notificationTexts(page))}／窓：${JSON.stringify(await dialogText(page))}）`
          );
        }
      );
      await expectNoMissingNotice(page, "2件目のあと");
      // 書き込み後に、もう一度見続けても変わらない（2件目が別の所へ当たって崩れない）
      await holdsFor(async () => (await fileText(session)) === FIXED_TEXT, "両方直った本文が保たれる", 3_000);
      await waitUntil(
        async () => (await countIn(memo, 'button[data-act="fix"]')) === 0,
        "校正・メモパネルから指摘がなくなる",
        15_000
      );
    }
  );
});

test("編集者の提案を［採る］あと、同じ行の AI の指摘を［直す］と、本文が両方直る", async () => {
  await withVsCode(
    "提案を採ったあと同じ行の指摘を直す",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await writeSampleFindings(session.workFolder, [AI_GA]);
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await placeCaretAfter(frame, "終電を逃した");

      const memo = await openMemoPanel(page, 'button[data-act="proposalAccept"]', 1);
      await clearNotifications(page);
      expect(await countIn(memo, 'button[data-act="fix"]')).toBe(1);

      // 提案［採る］：姉→兄
      await memo.locator('button[data-act="proposalAccept"]').first().click();
      await waitUntil(async () => (await fileText(session)) === TEXT.replace(LINE, "　兄ががそう言った。"), "提案の直しが本文のファイルに入る", 15_000).catch(
        async (error: unknown) => {
          throw new Error(
            `${String(error)}（本文：${JSON.stringify(await fileText(session))}／知らせ：${JSON.stringify(await notificationTexts(page))}）`
          );
        }
      );
      // 同じ行の AI の指摘が、並べ直しのあとも［直す］で残っている
      await waitUntil(
        async () => (await countIn(memo, 'button[data-act="proposalAccept"]')) === 0 && (await countIn(memo, 'button[data-act="fix"]')) === 1,
        "提案が一覧から消え、同じ行の AI の指摘の［直す］が残る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（［直す］の数：${await countIn(memo, 'button[data-act="fix"]')}／知らせ：${JSON.stringify(await notificationTexts(page))}）`
        );
      });
      await expectNoMissingNotice(page, "提案を採ったあと");

      await memo.locator('button[data-act="fix"]').first().click();
      await waitUntil(async () => (await fileText(session)) === FIXED_TEXT, "AI の指摘の直しも入り、両方直る", 15_000).catch(
        async (error: unknown) => {
          throw new Error(
            `${String(error)}（本文：${JSON.stringify(await fileText(session))}／知らせ：${JSON.stringify(await notificationTexts(page))}／窓：${JSON.stringify(await dialogText(page))}）`
          );
        }
      );
      await expectNoMissingNotice(page, "指摘を直したあと");
      await holdsFor(async () => (await fileText(session)) === FIXED_TEXT, "両方直った本文が保たれる", 3_000);
    },
    {
      prepareWork: async ({ workFolder }) => {
        // 編集者の提案を台帳へ置く（`editorialScene.promo`・`editorDecisionsReturn` と同じ形）。
        // 指摘（AI_GA）と同じ行に「姉→兄」。時刻は今（検知より後に届いた提案の形）
        const target = "姉";
        const suggestion = "兄";
        const line = JSON.stringify({
          kind: "proposal",
          id: "same-line-proposal",
          time: new Date().toISOString(),
          proposer: PROPOSER,
          file: `本文/${EPISODE}`,
          line: 2,
          original: ORIGINAL,
          target,
          suggestion,
          reason: PROPOSAL_REASON,
          category: "typo",
        });
        const dir = path.join(workFolder, ".aiwriter", "proposals");
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, "proposals.jsonl"), `${line}\n`, "utf8");
      },
    } satisfies LaunchOptions
  );
});

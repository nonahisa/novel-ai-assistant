/**
 * 原稿（note）の記事の題を、保存のあとに訊いてファイル名へ反映する
 * （画面の自動テスト。作者の頼み 2026-12-20。設計書6.69「記事の題をファイル名へ」）。
 *
 * 見張ること：
 * 1. 日付だけの名前の記事で題を打って Ctrl+S → ［変える］→ ファイルが1つだけ新しい名前になり、
 *    続けて打った字が新しいファイルに入る（カーソルも前の所にある）
 * 2. 打った直後に Ctrl+S、すぐ［変える］を押しても、同じ話が2つに割れず、字も消えない
 * 3. "auto" では訊かずに変わり、続けて打った字が新しいファイルに入る
 * 4. 自動保存では訊かず、名前も変わらない
 *
 * 単体テストは面を偽物にしているので、VS Code が面を新しい名前へどう移すか・焦点が戻るかはここで見る。
 * AI・GitHub は呼ばない。
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { frontFrameShowing, placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode } from "./support/noteSurface";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { countTabsNamed, editorGroupTabs, notificationTexts, pressNoticeButton, statusBarTexts } from "./support/workbenchDom";

const OLD = "2026-12-13.md";
const NEW = "2026-12-13_進捗報告6.md";
const TEXT = "# 進捗報告\n\nはじめの行です。\n\n終わりの行です。\n";
const SETTING = "novelai.noteEditor.titleToFileName";

async function names(session: E2ESession): Promise<string[]> {
  return (await readdir(session.manuscriptFolder).catch(() => [] as string[])).filter((name) => name.endsWith(".md"));
}

async function read(session: E2ESession, name: string): Promise<string> {
  // 保存は置き換えなので、読む一瞬に無いことがある
  return (await readFile(path.join(session.manuscriptFolder, name), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

async function situation(session: E2ESession): Promise<string> {
  const { page } = session;
  return JSON.stringify({
    本文フォルダー: await names(session),
    タブ: await editorGroupTabs(page),
    知らせ: await notificationTexts(page),
    ステータスバー: await statusBarTexts(page),
  });
}

async function waitRenamed(session: E2ESession): Promise<void> {
  await waitUntil(
    async () => JSON.stringify(await names(session)) === JSON.stringify([NEW]),
    `「${NEW}」だけになる`,
    20_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（${await situation(session)}）`);
  });
}

/** 改名のあと、押し直さずにそのまま打って保存し、新しいファイルへ入るのを見る */
async function typeOnAndSave(session: E2ESession, marker: string, typed: string, want: string): Promise<Frame> {
  const { page } = session;
  const frame = await frontFrameShowing(page, marker, "新しい名前の面が前に出る", 20_000);
  await waitUntil(
    async () => frame.evaluate(() => document.activeElement?.id === "compose"),
    "書く面に焦点が戻る",
    10_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（${await situation(session)}）`);
  });
  await page.waitForTimeout(700); // 開いた直後の合わせ直しが済むのを待つ
  await page.keyboard.insertText(typed);
  await page.keyboard.press("ControlOrMeta+KeyS");
  await waitUntil(async () => (await read(session, NEW)) === want, "続けて打った字が、前のカーソルの所へ入る", 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（中身：${await read(session, NEW)}／${await situation(session)}）`);
    }
  );
  return frame;
}

async function expectOneFile(session: E2ESession): Promise<void> {
  await holdsFor(
    async () => JSON.stringify(await names(session)) === JSON.stringify([NEW]),
    "古い名前のファイルが戻ってきた",
    3_000
  );
  const tabs = (await editorGroupTabs(session.page)).flat();
  expect(countTabsNamed(tabs, NEW), JSON.stringify(tabs)).toBe(1);
  expect(countTabsNamed(tabs, OLD), JSON.stringify(tabs)).toBe(0);
}

async function waitQuestion(page: Page): Promise<void> {
  await waitUntil(
    async () => (await notificationTexts(page)).some((text) => text.includes("ファイル名を変えますか")),
    "新しい名前を見せて訊く",
    20_000
  );
}

test("題を打って Ctrl+S →［変える］で、ファイルが1つだけ新しい名前になり、続けて打った字が新しいファイルに入る", async () => {
  await withVsCode(
    "題をファイル名へ：訊いて変える",
    [{ name: OLD, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, OLD, "はじめの行です");
      await placeCaretAfter(frame, "進捗報告");
      await page.keyboard.insertText("6");
      await placeCaretAfter(frame, "はじめの行です。");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitQuestion(page);
      expect(await names(session), "押すまで変えない").toEqual([OLD]);
      await pressNoticeButton(page, "変える");
      await waitRenamed(session);
      await typeOnAndSave(
        session,
        "はじめの行です",
        "続き。",
        "# 進捗報告6\n\nはじめの行です。続き。\n\n終わりの行です。\n"
      );
      await expectOneFile(session);
    },
    noteLaunch({ [SETTING]: "ask" })
  );
}, 180_000);

test("打った直後の Ctrl+S・訊かれている間に打ち足してからの［変える］でも、話は割れず、字も消えない", async () => {
  await withVsCode(
    "題をファイル名へ：打った直後",
    [{ name: OLD, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, OLD, "はじめの行です");
      await placeCaretAfter(frame, "進捗報告");
      await page.keyboard.insertText("6");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitQuestion(page);
      await placeCaretAfter(frame, "終わりの行です。");
      await page.keyboard.insertText("押す直前の字。");
      await pressNoticeButton(page, "変える");
      await waitRenamed(session);
      await waitUntil(async () => (await read(session, NEW)).includes("押す直前の字。"), "押す直前の字も入っている", 15_000);
      await expectOneFile(session);
    },
    noteLaunch({ [SETTING]: "ask" })
  );
}, 180_000);

test("自動（auto）では訊かずに変わり、続けて打った字が新しいファイルに入る", async () => {
  await withVsCode(
    "題をファイル名へ：自動",
    [{ name: OLD, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, OLD, "はじめの行です");
      await placeCaretAfter(frame, "進捗報告");
      await page.keyboard.insertText("6");
      await placeCaretAfter(frame, "はじめの行です。");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitRenamed(session);
      expect((await notificationTexts(page)).join("\n")).not.toContain("ファイル名を変えますか");
      await typeOnAndSave(
        session,
        "はじめの行です",
        "続き。",
        "# 進捗報告6\n\nはじめの行です。続き。\n\n終わりの行です。\n"
      );
      await expectOneFile(session);
    },
    noteLaunch({ [SETTING]: "auto" })
  );
}, 180_000);

test("自動保存では、訊かず、名前も変わらない", async () => {
  await withVsCode(
    "題をファイル名へ：自動保存",
    [{ name: OLD, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, OLD, "はじめの行です");
      await placeCaretAfter(frame, "進捗報告");
      await page.keyboard.insertText("6");
      await waitUntil(async () => (await read(session, OLD)).includes("進捗報告6"), "自動保存でファイルに入る", 15_000);
      await holdsFor(async () => JSON.stringify(await names(session)) === JSON.stringify([OLD]), "自動保存で名前が変わった", 4_000);
      expect((await notificationTexts(page)).join("\n")).not.toContain("ファイル名を変えますか");
    },
    noteLaunch({ [SETTING]: "auto", "files.autoSave": "afterDelay", "files.autoSaveDelay": 500 })
  );
}, 180_000);

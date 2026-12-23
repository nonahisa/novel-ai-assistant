/**
 * 原稿エディターで開いた話の作品が、「AIに相談」の「相談の対象」になる（画面の自動テスト。設計書6.25.10・6.104）。
 *
 * 2026-12-23、作者の画面の写真（1.26.1）：原稿エディターで開いている作品と、相談の対象が違っていた。
 * 相談が開いたファイルを覚えるのは素のエディターが替わったときだけで、原稿エディターは素のエディターを
 * 持たない。そのまま訊くと、別の作品の材料で答え、有料のAIなら料金もかかる。
 *
 * 手順：作品Bの話を素のエディターで開く → 作品Aの話を原稿エディターで開く → 対象が作品Aになる
 * → 素のエディターのタブへ戻る → 対象が作品Bに戻る。**AI は呼ばない。**
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { MANUSCRIPT_EDITOR_VIEW_TYPE } from "../../src/core/manuscriptViewTypes";
import { openEpisode } from "./support/manuscriptFrame";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, focusTextEditor, quickOpen } from "./support/workbenchDom";

const OTHER_TITLE = "作品B";
const EPISODE = "001_はじまり.txt";
const OTHER_EPISODE = "005_別の作品.txt";
/** 対象の欄には「作品の名前・話数」が出る（`core/chatContext.ts` の `describeChatTarget`） */
const TARGET = `${E2E_WORK_TITLE}・第1話`;
const OTHER_TARGET = `${OTHER_TITLE}・第5話`;
const REGISTER_OTHER_PRESS = "Control+Alt+Shift+KeyB";
const OPEN_CHAT_PRESS = "Control+Alt+Shift+KeyC";

/** 相談パネル（「相談の対象」を持つ面）の、いまの対象の字。無ければ空 */
async function chatTarget(page: Page): Promise<string> {
  for (const frame of page.frames()) {
    const text = await frame
      .evaluate(() => document.getElementById("context-what")?.textContent ?? undefined)
      .catch(() => undefined);
    if (text !== undefined) return text;
  }
  return "";
}

async function waitForTarget(page: Page, target: string, what: string): Promise<void> {
  await waitUntil(async () => (await chatTarget(page)).includes(target), what, 30_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの対象：${JSON.stringify(await chatTarget(page))}）`);
  });
}

test("素のエディターで別の作品を開いていても、原稿エディターで開いた話の作品が相談の対象になる", async () => {
  const registerOther: Record<string, unknown> = {
    key: "ctrl+alt+shift+b",
    command: "novelai.addWork",
    args: { folderPath: "", title: OTHER_TITLE },
  };
  await withVsCode(
    "相談の対象が原稿を追う",
    [{ name: EPISODE, text: "　朝の駅は静かだった。\n" }],
    async ({ page }) => {
      await page.keyboard.press(REGISTER_OTHER_PRESS);
      await waitUntil(
        async () => (await page.locator(".notification-toast", { hasText: "登録" }).count()) > 0,
        "作品Bを登録した知らせが出る",
        30_000
      );
      await clearNotifications(page);

      await quickOpen(page, OTHER_EPISODE);
      await focusTextEditor(page);
      await page.keyboard.press(OPEN_CHAT_PRESS);
      await waitForTarget(page, OTHER_TARGET, "素のエディターで開いた作品Bが対象になる");

      await openEpisode(page, EPISODE, "朝の駅");
      await waitForTarget(page, TARGET, "原稿エディターで開いた作品Aが対象になる");

      await page.locator(".tab", { hasText: OTHER_EPISODE }).first().click();
      await waitForTarget(page, OTHER_TARGET, "素のエディターへ戻ると、作品Bが対象になる");
      expect(await chatTarget(page)).not.toContain(TARGET);
    },
    {
      // 作品Bの話だけを素のエディターで開く。この設定を書くと製品が入れる関連付けは効かないので、
      // ほかの話を原稿エディターで開く指定も一緒に書く（長い名前の指定が先に効く）
      settings: {
        "workbench.editorAssociations": { "*.txt": MANUSCRIPT_EDITOR_VIEW_TYPE, [OTHER_EPISODE]: "default" },
      },
      keybindings: [registerOther, { key: "ctrl+alt+shift+c", command: "novelai.openChat" }],
      // 置き場の道は起こす直前に決まる（keybindings.json はこのあとに書かれる）
      prepareWork: async ({ workFolder }) => {
        const otherFolder = path.join(path.dirname(workFolder), OTHER_TITLE);
        await mkdir(path.join(otherFolder, "本文"), { recursive: true });
        await writeFile(path.join(otherFolder, "本文", OTHER_EPISODE), "　別の作品の本文。\n", "utf8");
        registerOther.args = { folderPath: otherFolder, title: OTHER_TITLE };
      },
    }
  );
}, 240_000);

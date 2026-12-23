/**
 * 推敲の「言葉の意味」（意味を取り違えやすい28の言葉。設計書6.9.5）が、画面でどう出るか。
 *
 * 作者の頼み（2026-12-06）。実機確認リスト「1.28.0 推敲の「言葉の意味」」の1件目を移したもの。
 * 見張ること：
 * 1. 「敷居が高い」と書いた話を推敲すると、校正・メモパネルに、2つの意味と出典が最後の URL まで出る
 * 2. 修正案の無い指摘なので、［直す］が出ない。本文は1字も変わらない
 * 3. 長い説明と URL が、パネルの横からはみ出さない
 *
 * AI は呼ばない。偽の Ollama が「指摘なし」を返すので、出る指摘はコードが拾ったものだけ。
 * `NOVELAI_E2E_SHOT` に置き場を渡すと、パネルの写真を残す（見た目を目で見るため）。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { describeWordMeaning, WORD_MEANING_ENTRIES } from "../../src/core/wordMeaningTable";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama } from "./support/fakeOllama";
import { CHECK_PROOFREAD_PRESS } from "./support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, quickPickRows, quickPickTitle } from "./support/workbenchDom";

const EPISODE = "001_店.txt";
const TEXT = "　朝の駅は静かだった。\n　あの店は敷居が高い。\n　改札を抜けて、白い息を吐いた。\n";

test("「敷居が高い」と書いた話を推敲すると、2つの意味と出典が出て、［直す］は出ず、本文は変わらない", async () => {
  const entry = WORD_MEANING_ENTRIES.find((one) => one.id === "shikii");
  if (!entry) throw new Error("表に「敷居が高い」がありません");
  const fake = await startFakeOllama(() => JSON.stringify({ issues: [] }));
  try {
    await withVsCode(
      "推敲の言葉の意味",
      [{ name: EPISODE, text: TEXT }],
      async ({ page, manuscriptFolder }) => {
        const frame = await openEpisode(page, EPISODE, "改札を抜けて");
        await clearNotifications(page);
        await placeCaretAfter(frame, "静かだった。");
        await page.keyboard.press(CHECK_PROOFREAD_PRESS);

        // 範囲の窓の先頭は「この話だけ」
        await waitUntil(
          async () =>
            (await quickPickTitle(page)) === "どこまで見ますか" &&
            ((await quickPickRows(page))[0]?.label ?? "").includes("この話だけ"),
          "推敲の範囲の窓が出る",
          20_000
        );
        await page.keyboard.press("Enter");

        // 量の確認の先頭は［実行］
        await waitUntil(
          async () => {
            await passLocalAiGate(page);
            const rows = await quickPickRows(page);
            const shown = [(await quickPickTitle(page)) ?? "", ...rows.map((row) => row.label)].join("\n");
            return shown.includes("件を処理します") && (rows[0]?.label ?? "").includes("実行");
          },
          "推敲の量の確認が出る",
          30_000
        );
        await page.keyboard.press("Enter");

        let memo: Frame | undefined;
        await waitUntil(
          async () => {
            await passLocalAiGate(page);
            memo = await memoPanelFrame(page);
            return memo !== undefined && (await memo.evaluate(() => document.body.innerText)).includes(entry.original);
          },
          `校正・メモパネルに「言葉の意味」の指摘が並ぶ\n${describeFakeRequests(fake.requests, 0)}`,
          60_000
        );
        if (!memo) throw new Error("校正・メモパネルが見つかりません");

        if (process.env.NOVELAI_E2E_SHOT) {
          await page.screenshot({ path: path.join(process.env.NOVELAI_E2E_SHOT, "言葉の意味.png") });
        }

        // 折り返しで改行が入っても比べられるよう、空白を落として比べる
        const flat = (text: string): string => text.replace(/\s+/g, "");
        const shown = await memo.evaluate(() => document.body.innerText);
        expect(shown).toContain("言葉の意味");
        expect(flat(shown), "2つの意味と出典が、最後の URL まで出る").toContain(flat(describeWordMeaning(entry)));
        expect(await memo.evaluate(() => document.querySelectorAll('button[data-act="fix"]').length)).toBe(0);
        const over = await memo.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(over, "説明か URL が、パネルの横からはみ出している").toBeLessThanOrEqual(0);

        const saved = (await readFile(path.join(manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
        expect(saved).toBe(TEXT);
      },
      fakeOllamaLaunch(fake)
    );
  } finally {
    await fake.close();
  }
}, 240_000);

/**
 * 推敲の「言葉の意味」（意味を取り違えやすい28の言葉。設計書6.9.5）が、画面でどう出るか。
 *
 * 作者の頼み（2026-12-06）。実機確認リスト「1.28.0 推敲の「言葉の意味」」の1件目・2件目を移したもの。
 * 見張ること：
 * 1. 「敷居が高い」と書いた話を推敲すると、校正・メモパネルに、2つの意味と出典が最後の URL まで出る
 * 2. 修正案の無い指摘なので、［直す］が出ない。本文は1字も変わらない
 * 3. 長い説明と URL が、パネルの横からはみ出さない
 * 4. 提案パネルで「今後直さない」を押してもう一度推敲すると、その言葉は出ず、ほかの言葉は出る（2件目）
 *
 * AI は呼ばない。偽の Ollama が「指摘なし」を返すので、出る指摘はコードが拾ったものだけ。
 * `NOVELAI_E2E_SHOT` に置き場を渡すと、パネルの写真を残す（見た目を目で見るため）。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { describeWordMeaning, WORD_MEANING_ENTRIES } from "../../src/core/wordMeaningTable";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama } from "./support/fakeOllama";
import { CHECK_PROOFREAD_PRESS } from "./support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { actionLogLines } from "./support/nameCheckPanel";
import { OPEN_PROPOSALS_LAUNCH, OPEN_PROPOSALS_PRESS, proposalPanelFrame } from "./support/sampleFinding";
import { withVsCode } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, pressWorkbenchKey, quickPickRows, quickPickTitle } from "./support/workbenchDom";

const EPISODE = "001_店.txt";
const TEXT = "　朝の駅は静かだった。\n　あの店は敷居が高い。\n　改札を抜けて、白い息を吐いた。\n";

/** 原稿にカーソルを置いて推敲のキーを押し、範囲の窓で「この話だけ」を選ぶ */
async function proofreadThisEpisode(page: Page, frame: Frame): Promise<void> {
  await pressProofread(page, frame);

  // 範囲の窓の先頭は「この話だけ」
  await waitUntil(
    async () =>
      (await quickPickTitle(page)) === "どこまで見ますか" &&
      ((await quickPickRows(page))[0]?.label ?? "").includes("この話だけ"),
    "推敲の範囲の窓が出る",
    20_000
  );
  await page.keyboard.press("Enter");
}

/** 前回から書き足していない作品の推敲。範囲の窓の代わりに「作品全体を見る」かを訊かれる */
async function proofreadUnchangedWork(page: Page, frame: Frame): Promise<void> {
  await pressProofread(page, frame);
  await waitUntil(
    async () => ((await quickPickRows(page))[0]?.label ?? "").includes("作品全体を見る"),
    "書き足しが無いときの窓が出る",
    20_000
  );
  await page.keyboard.press("Enter");
}

async function pressProofread(page: Page, frame: Frame): Promise<void> {
  await clearNotifications(page);
  await placeCaretAfter(frame, "静かだった。");
  await page.keyboard.press(CHECK_PROOFREAD_PRESS);
}

/** 量の確認で［実行］を選ぶ（AI へ送る分があるときだけ出る窓） */
async function acceptRunConfirm(page: Page): Promise<void> {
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
}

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
        await proofreadThisEpisode(page, frame);
        await acceptRunConfirm(page);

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

test("「敷居が高い」の指摘で「今後直さない」を押してもう一度推敲すると、同じ言葉は出ず、ほかの言葉は出る", async () => {
  const shikii = WORD_MEANING_ENTRIES.find((one) => one.id === "shikii");
  const hatenko = WORD_MEANING_ENTRIES.find((one) => one.id === "hatenko");
  if (!shikii || !hatenko) throw new Error("表に「敷居が高い」か「破天荒」がありません");
  const twoWords = "　朝の駅は静かだった。\n　あの店は敷居が高い。\n　彼は破天荒な男だ。\n";
  const fake = await startFakeOllama(() => JSON.stringify({ issues: [] }));
  try {
    await withVsCode(
      "推敲の言葉の意味と今後直さない",
      [{ name: EPISODE, text: twoWords }],
      async (session) => {
        const { page } = session;
        const frame = await openEpisode(page, EPISODE, "破天荒な男だ");
        await proofreadThisEpisode(page, frame);
        await acceptRunConfirm(page);

        // 推敲の終わりの行（作品の操作ログ）。指摘の数は「直さない語」を除いたあとの数
        const endLines = async (): Promise<string[]> =>
          (await actionLogLines(session)).filter((line) => line.includes("推敲を終了"));
        await waitUntil(
          async () => {
            await passLocalAiGate(page);
            return (await endLines()).length === 1;
          },
          `1回目の推敲が終わる\n${describeFakeRequests(fake.requests, 0)}`,
          60_000
        );
        expect((await endLines())[0]).toContain("指摘 2件");

        // 提案パネルは、校正・メモパネルと同じ列で後ろにいることがあるので前へ出す
        await clearNotifications(page);
        await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
        let proposals: Frame | undefined;
        await waitUntil(async () => {
          proposals = await proposalPanelFrame(page);
          return proposals !== undefined && (await proposals.locator("#list .issue").count()) >= 2;
        }, "提案パネルに2つの言葉の指摘が並ぶ", 30_000);
        if (!proposals) throw new Error("提案パネルが見つかりません");
        const panel = proposals;
        const listText = async (): Promise<string> => panel.locator("#list").innerText().catch(() => "");
        // 「今後直さない」は、まだ決めていない行にだけ出る
        const keepButton = (word: string) =>
          panel.locator("#list .issue", { hasText: word }).locator('button[data-action="keepWord"]');

        const over = await panel.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(over, "出典の URL が、提案パネルの横からはみ出している").toBeLessThanOrEqual(0);

        await keepButton(shikii.label).click();
        const keepFile = path.join(session.workFolder, "設定", "keep_words.json");
        const kept = async (): Promise<string> => readFile(keepFile, "utf8").catch(() => "");
        await waitUntil(async () => (await kept()).includes("敷居が高"), "「敷居が高い」が直さない語に入る", 20_000);
        expect(await kept(), "押していない言葉まで直さない語に入った").not.toContain(hatenko.label);
        await waitUntil(
          async () => (await keepButton(shikii.label).count()) === 0,
          "押した指摘の行が片づく",
          20_000
        );

        // 2回目。本文は同じなので AI へは送らず（量の確認も出ない）、言葉の指摘はコードが拾い直す
        await proofreadUnchangedWork(page, frame);
        await waitUntil(
          async () => {
            await passLocalAiGate(page);
            return (await endLines()).length === 2;
          },
          `2回目の推敲が終わる\n${describeFakeRequests(fake.requests, 0)}`,
          60_000
        );
        // 1件＝「破天荒」だけ。見送った行が隠れるだけなら、この数は2件のままになる
        expect((await endLines())[1], "2回目の指摘の数").toContain("指摘 1件");

        await holdsFor(
          async () => (await keepButton(shikii.label).count()) === 0,
          `2回目に「敷居が高い」の指摘が出ない（一覧：${JSON.stringify((await listText()).slice(0, 600))}）`
        );
        expect(await keepButton(hatenko.label).count(), `一覧：${(await listText()).slice(0, 600)}`).toBe(1);
      },
      fakeOllamaLaunch(fake, OPEN_PROPOSALS_LAUNCH)
    );
  } finally {
    await fake.close();
  }
}, 240_000);

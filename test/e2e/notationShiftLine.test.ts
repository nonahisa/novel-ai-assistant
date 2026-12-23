/**
 * 表記ゆれの一覧に、書き方が何話あたりから替わったかが出る（設計書6.8.9。画面の自動テスト）。
 *
 * 作者の答え（2026-12-23）「広げてから入れる」で 1.27.0 に入れた1行が、選ぶ画面で本当に見えるか。
 * 決め方と、出さない形は単体テスト（`notationShift.test.ts`・`notationShiftLine.test.ts`）が見る。
 *
 * AI は呼ばない（表記ゆれは規則だけで判定する）。本文も書き換えない（選ぶ画面を Esc で閉じる）。
 */
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { CHECK_NOTATION_PRESS } from "./support/keys";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activateTab, activeGroupIndex, clearNotifications, quickPickTitle } from "./support/workbenchDom";

/** 前の6話は「沢山」、後ろの6話は「たくさん」。1話に2回ずつ（下限は前後それぞれ5話・8回） */
const EPISODES = Array.from({ length: 12 }, (_, index) => {
  const word = index < 6 ? "沢山" : "たくさん";
  return {
    name: `${String(index + 1).padStart(3, "0")}_星.txt`,
    text: [`　空には${word}の星があった。`, `　川にも${word}の光が見えた。`, "　朝が来た。", ""].join("\n"),
  };
});

/** 選ぶ画面の行の字を、下の段（例の行）まで全部 */
async function rowTexts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".quick-input-widget .quick-input-list .monaco-list-row")).map(
      (row) => row.textContent ?? ""
    )
  );
}

test("書き方が途中の話から替わった語の行に、「第7話あたりから」と出る", async () => {
  await withVsCode("表記ゆれの何話あたりから", EPISODES, async ({ page }) => {
    const first = EPISODES[0].name;
    const frame = await openEpisode(page, first, "空には");
    await clearNotifications(page);
    await activateTab(page, first);
    await waitUntil(async () => (await activeGroupIndex(page)) === 0, "原稿の列に焦点が付く", 10_000);
    await placeCaretAfter(frame, "空には");
    await page.keyboard.press(CHECK_NOTATION_PRESS);
    await waitUntil(
      async () => (await quickPickTitle(page))?.startsWith("表記ゆれが 1 組見つかりました") === true,
      "表記ゆれの組を選ぶ画面が出る",
      20_000
    );
    await waitUntil(async () => (await rowTexts(page)).length === 1, "組の行が1つ出る", 10_000);
    const [row] = await rowTexts(page);
    expect(row).toContain("第7話あたりから「たくさん」");
    await page.keyboard.press("Escape");
  });
});

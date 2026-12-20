/**
 * 原稿（note）の書く面のカード（作者の決定 2026-12-15。設計書6.69「書く面のカード」）。
 *
 * 見張ること：
 * - URL だけの行の下にカードが出る（字は URL のまま見える）。文の中の URL には出ない
 * - 前の行・カードの行の尻（カードの所を押す）・次の行で打った字が正しい所へ入り、保存した
 *   ファイルの URL は1字も変わらない
 * - Enter で割った次の行にカードが残らない
 *
 * **外のサイトへは出ない。** 見本の URL は家の中の名前（localhost）で、設定を入れて起こしても
 * 問い合わせずに URL の形のカードになる（断る決まりは core/publicUrl.ts）。
 */
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_取材メモ.md";
const URL_LINE = "https://card.localhost/article/1";
const ORIGINAL = ["## 駅前", "まえの行", URL_LINE, "つぎの行", `文の中の ${URL_LINE} は字のまま`, ""].join("\n");

test("書く面の URL の行の下にカードが出て、前後に打った字は正しい所へ入り、URL の字は変わらない", async () => {
  await withVsCode(
    "note の書く面のカード",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "つぎの行");
      const card = frame.locator("#compose p.nl-card");
      await waitUntil(
        async () => (await card.count()) === 1 && (await card.getAttribute("data-nl-card-site")) === "card.localhost",
        "URL だけの行がカードになる",
        15_000
      );
      expect(await card.textContent(), "字は URL のまま").toBe(URL_LINE);
      const shown = await card.evaluate((row) => {
        const title = getComputedStyle(row, "::after");
        return { title: title.content, height: row.getBoundingClientRect().height, below: parseFloat(getComputedStyle(row).paddingBottom) };
      });
      expect(shown.title).toContain("リンクのカード");
      expect(shown.below, "カードの場所が空いていません").toBeGreaterThan(80);

      await placeCaretAfter(frame, "まえの行");
      await page.keyboard.type("ア");
      // カードの所（行の箱の下の方）を押すと、その行の尻
      await card.click({ position: { x: 40, y: shown.height - 40 } });
      await page.keyboard.press("Enter");
      await page.keyboard.type("イ");
      await waitUntil(async () => (await card.count()) === 1, "割った次の行にカードが残らない", 10_000);
      await placeCaretAfter(frame, "つぎの行");
      await page.keyboard.type("ウ");
      const want = ORIGINAL.replace("まえの行", "まえの行ア").replace(`${URL_LINE}\nつぎの行`, `${URL_LINE}\nイ\nつぎの行ウ`);
      await saveNoteUntil(session, EPISODE, want, "カードの前後に打った字がファイルへ入る");
    },
    noteLaunch({ "novelai.noteEditor.fetchCardInfo": true })
  );
}, 180_000);

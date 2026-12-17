/**
 * Discord「機能紹介」用の広報素材：新規執筆開始（作者の依頼 2026-10-22）。
 * features.md の文：プロット起点か本文起点かを選んで始められる。あとからどちらへも移れる。
 * 走らせ方：`npx vitest run -c vitest.promo.config.mts test/e2e/promo/newWorkScene.promo.ts`
 */
import { test } from "vitest";
import { answerInput } from "../support/quickInput";
import { runCommand } from "../support/quickInput";
import { waitUntil } from "../support/wait";
import { quickPickTitle } from "../support/workbenchDom";
import { recordFeature } from "./support/featureScene";

test("新規執筆開始の広報素材を撮る", async () => {
  await recordFeature({
    name: "new-work",
    subtitle: "新規執筆開始 — プロットからでも本文からでも",
    workTitle: "雨の駅",
    episodes: [{ name: "001_雨の駅.txt", text: "　終電を逃した駅のホームに、雨の音だけが残っていた。\n" }],
    snapAt: 13,
    play: async ({ page }, caption) => {
      await caption("新しい作品を、プロットからでも本文からでも始められる");
      await page.waitForTimeout(2_500);
      await runCommand(page, "プロット起点");
      await waitUntil(async () => (await quickPickTitle(page)) !== undefined, "作品名と種類の窓が出る", 20_000);
      await caption("作品名を入れて、種類を選ぶだけ");
      await page.waitForTimeout(1_500);
      // 名前と種類は1つの窓（設計書6.97.9）。種類は先頭の「小説」のまま Enter で作る。
      // 形式・始め方の窓は続かない（窓が無いのに Enter を押すと、開いたプロットへ改行が入る）
      await answerInput(page, "星降る港町");
      await waitUntil(async () => (await quickPickTitle(page)) === undefined, "名前と種類の窓が閉じる", 20_000);
      await caption("プロットの見出しがついた状態で開く");
      await page.waitForTimeout(4_000);
    },
  });
});

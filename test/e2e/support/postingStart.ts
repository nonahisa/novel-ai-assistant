import type { Page } from "playwright-core";
import { runCommand } from "./quickInput";
import { waitUntil } from "./wait";
import { pickQuickPickRow, quickPickTitle } from "./workbenchDom";

/**
 * 投稿の記録が1件も無い作品で「新話投稿」を始める。
 *
 * はじめの回だけ、「どの話まで投稿済みですか」が先に出る（1.34.1。設計書6.68.3。
 * 公開済みの話を新しい話としてもう1本出させないため）。「まだ1話も出していない」と答えて先へ進む。
 * 答えは台帳に残るので、同じ作品の2回目からは `runCommand` で始める
 */
export async function startPostingWithoutRecords(page: Page): Promise<void> {
  await runCommand(page, "新話投稿");
  await waitUntil(
    async () => (await quickPickTitle(page))?.includes("どの話まで投稿済みですか") === true,
    "どの話まで投稿済みかを先に訊く",
    30_000
  );
  await pickQuickPickRow(page, "まだ1話も出していない");
}

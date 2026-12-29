/**
 * 「note の画面で書く」の写真（作者が見る用。設計書6.69）。
 * 環境変数 `NOVELAI_NOTE_SHOTS` に置き場のフォルダーを渡したときだけ撮る。渡さなければ何もしない。
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";

export async function shootNoteFace(page: Page, name: string): Promise<void> {
  const folder = process.env.NOVELAI_NOTE_SHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(folder, `${name}.png`) });
}

/**
 * 作品情報一覧（設計書6.68.10。D0215・D0220）を、本物の画面で開いて直す。
 *
 * 数え方と保存の守りは単体テスト（`core/worksInfo.test.ts`・`features/worksInfoPanel.test.ts`）が見ている。
 * ここで見るのは、命令 → 一覧 → 作品 → 保存 → 台帳のファイル、の道筋。**AI は呼ばない。**
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import type { Frame, Page } from "playwright-core";
import { POSTING_FILE } from "../../src/models/posting";
import { DEFAULT_SETTINGS_DIR } from "../../src/models/types";
import { readJsonWhenPresent } from "./support/fileSettle";
import { runCommand } from "./support/quickInput";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const READER_URL = "https://kakuyomu.jp/works/1177000000000000001";
const LEDGER = {
  schemaVersion: "1",
  sites: [],
  siteProfiles: [{ site: "kakuyomu", workUrl: "https://kakuyomu.jp/my/works/1177000000000000001", note: "作者のメモ" }],
  posts: [],
};

async function worksInfoFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) {
    if (await frame.evaluate(() => document.querySelector("#list .row") !== null).catch(() => false)) return frame;
  }
  return undefined;
}

test("一覧から警告の印を押し、読者向けのURLに直して保存すると、台帳に入り、一覧の警告が消える", async () => {
  await withVsCode(
    "作品情報一覧",
    [{ name: "001_はじまり.txt", text: "一行目の文。\n" }],
    async ({ page, workFolder }) => {
      await runCommand(page, "作品情報一覧");
      let found: Frame | undefined;
      await waitUntil(async () => (found = await worksInfoFrame(page)) !== undefined, "作品情報一覧が開く", 30_000);
      if (!found) throw new Error("作品情報一覧の面が見つかりません");
      const frame = found;

      await frame.locator(".chip", { hasText: "⚠ カクヨム" }).click();
      const site = frame.locator('details[data-site="kakuyomu"]');
      await site.getByText("読者向けのURLに直す").click();
      await frame.locator("#f-kakuyomu-tags").fill("海 船");
      await site.getByRole("button", { name: "保存" }).click();
      await waitUntil(async () => (await site.innerText()).includes("保存しました"), "保存の知らせが出る", 15_000);

      const file = path.join(workFolder, DEFAULT_SETTINGS_DIR, POSTING_FILE);
      expect(((await readJsonWhenPresent(file)) as typeof LEDGER).siteProfiles).toEqual([
        { site: "kakuyomu", workUrl: READER_URL, workId: "1177000000000000001", note: "作者のメモ", tags: ["海", "船"] },
      ]);

      await frame.getByRole("button", { name: "一覧へ戻る" }).click();
      await waitUntil(async () => (await frame.locator(".chip", { hasText: "カクヨム ↗" }).count()) === 1, "警告が消える", 10_000);
    },
    {
      prepareWork: async ({ workFolder }) => {
        await mkdir(path.join(workFolder, DEFAULT_SETTINGS_DIR), { recursive: true });
        await writeFile(path.join(workFolder, DEFAULT_SETTINGS_DIR, POSTING_FILE), JSON.stringify(LEDGER, null, 2), "utf8");
      },
    }
  );
});

/**
 * 設定資料の読む画面（画面の自動テスト、設計書6.125。作者の決定 D0231・D0256）。
 *
 * 1. 「設定資料集閲覧」で開くと、打つ欄の無い読む画面が出て、所属と相手の名前から資料を行き来できる
 * 2. ［編集］で同じ資料の編集の画面へ移り、［閲覧］で戻っても、保存していない字が残っている
 * 3. 編集で保存した内容が、読む画面に出る
 *
 * 記録は VS Code を起こす前に置く。**AI は呼ばない。**
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { emptyCharacter } from "../../src/models/character";
import { emptyOrganization, organizationFileName } from "../../src/models/organization";
import { DEFAULT_SETTINGS_DIR } from "../../src/models/types";
import { runCommand } from "./support/quickInput";
import { defaultCharactersFolder, openSettingsFold, openSettingsSection, settingsReaderFrame, writeCharactersTo } from "./support/settingsFixture";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const title = (frame: Frame): Promise<string> =>
  frame.evaluate(() => document.querySelector<HTMLElement>("#reader-main h1")?.innerText ?? "");

const waitTitle = (frame: Frame, name: string): Promise<void> =>
  waitUntil(async () => (await title(frame)).startsWith(name), `読む画面に「${name}」が出る`, 15_000);

test("設定資料の読む画面：リンクで行き来でき、編集の画面と往復しても打ちかけの字が残る", async () => {
  await withVsCode(
    "設定資料の読む画面",
    [{ name: "001_はじまり.txt", text: "透子は律を見た。\n" }],
    async (session) => {
      await runCommand(session.page, "設定資料集閲覧");
      let found: Frame | undefined;
      await waitUntil(async () => (found = await settingsReaderFrame(session)) !== undefined, "設定資料が開く", 30_000);
      const frame = found!;
      const main = frame.locator("#reader-main");
      const press = (name: string): Promise<void> => main.getByRole("button", { name, exact: true }).click();

      // 1. 読む画面
      await waitTitle(frame, "透子");
      expect(await main.locator("input, textarea").count(), "読む画面に打つ欄があります").toBe(0);
      expect(await frame.locator("#layout").isVisible(), "編集の画面が一緒に見えています").toBe(false);
      await press("時計店");
      await waitTitle(frame, "時計店");
      await press("←");
      await waitTitle(frame, "透子");
      await press("律");
      await waitTitle(frame, "律");
      await press("←");
      await waitTitle(frame, "透子");

      // 2. 編集の画面と往復する
      await press("編集");
      const memo = frame.locator('#detail [data-field="authorNotes"]');
      await openSettingsFold(frame, "メモ");
      await memo.waitFor({ state: "visible", timeout: 15_000 });
      await memo.fill("左利き");
      // 区分を替えても、打ちかけの字と保存の帯は残る
      const save = frame.locator("#detail .saverow button.action", { hasText: "保存" });
      await openSettingsSection(frame, "AI");
      expect(await memo.isVisible(), "AI の区分に基本の欄が見えています").toBe(false);
      expect(await save.isVisible(), "変更が残っているのに、保存の帯が見えません").toBe(true);
      await openSettingsSection(frame, "基本");
      expect(await memo.inputValue(), "区分の往復で打ちかけの字が消えました").toBe("左利き");
      await frame.locator("#to-reader").click();
      await waitUntil(async () => main.isVisible(), "読む画面へ戻る", 10_000);
      expect(await main.innerText(), "保存していない字が読む画面に出ています").not.toContain("左利き");
      await press("編集");
      await memo.waitFor({ state: "visible", timeout: 10_000 });
      expect(await memo.inputValue(), "往復で打ちかけの字が消えました").toBe("左利き");

      // 3. 保存すると読む画面に出る
      await save.click();
      await frame.locator("#to-reader").click();
      await waitUntil(async () => (await main.innerText()).includes("左利き"), "保存した作者メモが読む画面に出る", 20_000);
    },
    {
      prepareWork: async ({ workFolder }) => {
        await writeCharactersTo(defaultCharactersFolder(workFolder), [
          {
            ...emptyCharacter("char_001", "透子"),
            affiliation: "時計店",
            relations: [{ name: "律", relation: "友人" }],
            appearedChapters: [1],
          },
          { ...emptyCharacter("char_002", "律"), appearedChapters: [1] },
        ]);
        const folder = path.join(workFolder, DEFAULT_SETTINGS_DIR, "organizations");
        await mkdir(folder, { recursive: true });
        const shop = emptyOrganization("org_001", "時計店");
        await writeFile(path.join(folder, organizationFileName(shop)), JSON.stringify(shop, null, 2), "utf8");
      },
    }
  );
});

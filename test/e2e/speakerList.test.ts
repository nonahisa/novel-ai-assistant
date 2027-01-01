/**
 * 台詞の話者（設計書6.42.6。D0270）を、メニューの命令から開いて通しで押す。**AI は呼ばない。**
 *
 * 書く所・断る所は単体テスト（`features/speakerListPanel.test.ts`）が見ている。ここで見るのは、画面に台詞が並び、
 * 選んだ人が記録に書かれて原稿が変わらず、台詞を押すと原稿へ飛ぶこと。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import type { Frame } from "playwright-core";
import { emptyCharacter } from "../../src/models/character";
import { readFileWhenPresent } from "./support/fileSettle";
import { frontFrameShowing } from "./support/manuscriptFrame";
import { runCommand } from "./support/quickInput";
import { charactersFolder, writeCharactersTo } from "./support/settingsFixture";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pickQuickPickRow, quickPickRows } from "./support/workbenchDom";

const EPISODE = "001_時計店.txt";
const BODY = "　ガラス戸が鳴った。\r\n「直ります」\r\n「代金はいらない」\r\n　灯が消えた。\r\n";

test("台詞を本文の順に並べ、選んだ話者が記録に残る。原稿は変わらず、台詞を押すとその行へ飛ぶ", async () => {
  await withVsCode("台詞の話者", [{ name: EPISODE, text: BODY }], async (session) => {
    const { page } = session;
    await writeCharactersTo(await charactersFolder(session), [emptyCharacter("char_001", "透子"), emptyCharacter("char_002", "律")]);
    await runCommand(page, "台詞の話者");
    let frame: Frame | undefined;
    await waitUntil(
      async () => {
        for (const one of page.frames()) {
          if (await one.evaluate(() => document.querySelectorAll("#list .row").length === 2).catch(() => false)) frame = one;
        }
        return frame !== undefined;
      },
      "台詞が2つ並ぶ",
      30_000
    );
    const list = frame as Frame;
    expect(await list.locator(".go").allInnerTexts()).toEqual(["「直ります」", "「代金はいらない」"]);

    await list.locator(".row").first().getByRole("button", { name: /話者を選ぶ$/ }).click();
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label === "透子"), "人物を選ぶ窓が出る", 15_000);
    await pickQuickPickRow(page, "透子");
    await waitUntil(async () => (await list.locator(".who").first().innerText()) === "透子", "選んだ名前に変わる", 15_000);

    // 隣の台詞に、いま選んだ人が候補として出る
    await list.locator(".row").nth(1).getByRole("button", { name: /透子にする$/ }).waitFor({ timeout: 10_000 });
    const folder = path.join(session.workFolder, ".aiwriter", "voiceCast");
    const [file] = await readdir(folder);
    expect(JSON.parse(await readFile(path.join(folder, file), "utf8")).entries).toMatchObject([
      { quote: "「直ります」", speakerId: "char_001", source: "author" },
    ]);
    expect(await readFileWhenPresent(path.join(session.manuscriptFolder, EPISODE))).toBe(BODY);

    await list.locator(".go").nth(1).click();
    await frontFrameShowing(page, "灯が消えた", "台詞を押すと原稿が前に出る");
  });
});

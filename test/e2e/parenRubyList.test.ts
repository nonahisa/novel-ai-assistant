/**
 * 丸括弧ルビ一覧（設計書6.12.9。D0240・D0255「原稿も直す」）を、原稿を開いたまま通しで押す。
 *
 * 見つけ方・書き戻し・断りは単体テスト（`core/parenRuby.test.ts`・`features/parenRubyPanel.test.ts`）が見ている。
 * ここで見るのは、**開いている原稿の画面が直した本文に追いつき、続けて打って保存しても、前の字へ戻らない**こと。
 * **AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import type { Frame, Page } from "playwright-core";
import { readFileWhenPresent, saveAndSettle } from "./support/fileSettle";
import { composeText, frontFrameShowing, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { runCommand } from "./support/quickInput";
import { settingsFolder } from "./support/settingsFixture";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { notificationTexts, pickQuickPickRow, quickPickRows } from "./support/workbenchDom";

const EPISODE = "001_港.txt";
const BODY = "　刻守（ときもり）は港(みなと)へ下りた。\r\n　酒（アルコール）の瓶がある。\r\n　灯が消えた。\r\n";
const FIXED = BODY.replace("刻守（ときもり）", "｜刻守《ときもり》").replace("港(みなと)", "｜港《みなと》");

async function listFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      for (const frame of page.frames()) {
        if (await frame.evaluate(() => document.querySelector("#list .word") !== null).catch(() => false)) found = frame;
      }
      return found !== undefined;
    },
    "丸括弧ルビ一覧に語が並ぶ",
    30_000
  );
  return found as Frame;
}

test("開いている原稿の丸括弧を選んで反映すると、選んだ所だけがルビになり、続けて打って保存しても戻らない。［元に戻す］は書き足した分を残す", async () => {
  await withVsCode("丸括弧ルビ一覧", [{ name: EPISODE, text: BODY }], async (session) => {
    const { page } = session;
    const file = path.join(session.manuscriptFolder, EPISODE);
    await openEpisode(page, EPISODE, "灯が消えた");

    await runCommand(page, "丸括弧ルビ一覧");
    let frame = await listFrame(page);
    expect(await frame.locator("#sum").innerText()).toBe("3か所（まだ選んでいない所 3）");
    await frame.locator("#hira").click();
    await frame.locator(".word", { hasText: "酒（アルコール）" }).getByRole("button", { name: "そのまま" }).click();
    expect(await frame.locator("#sum").innerText()).toBe("3か所（全部選びました）");
    expect(await readFileWhenPresent(file), "選んだだけでは、原稿は変わらない").toBe(BODY);

    // 「そのまま」は、少し待って作品の設定に書かれる
    const keptFile = path.join(await settingsFolder(session), "paren_ruby_kept.json");
    await waitUntil(async () => (await readFile(keptFile, "utf8").catch(() => "")).includes("酒（アルコール）"), "「そのまま」が作品に残る", 15_000);

    // 行を押すと原稿へ飛び、一覧へ戻っても選んだ所は残る
    // 同じ文に丸括弧が2つあり、どちらの行も同じ文を見せる
    await frame.locator(".go", { hasText: "ときもり" }).first().click();
    await frontFrameShowing(page, "灯が消えた", "行を押すと原稿が前に出る");
    await runCommand(page, "丸括弧ルビ一覧");
    frame = await listFrame(page);
    await waitUntil(async () => (await frame.locator("#apply").innerText()) === "原稿に反映（2か所）", "選んだ所が残っている", 10_000);

    await frame.locator("#apply").click();
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label === "原稿に反映"), "確かめの窓が出る", 15_000);
    await pickQuickPickRow(page, "原稿に反映");
    await waitUntil(async () => (await readFileWhenPresent(file)) === FIXED, "選んだ2か所だけがルビになる", 20_000);
    await waitUntil(async () => (await frame.locator("#sum").innerText()) === "1か所（全部選びました）", "直した所が一覧から消える", 20_000);

    const manuscript = await openEpisode(page, EPISODE, "灯が消えた");
    await waitUntil(async () => !(await composeText(manuscript)).includes("（ときもり）"), "開いている原稿の画面も、直した本文になる", 15_000);
    await placeCaretAfter(manuscript, "灯が消えた。");
    await page.keyboard.type("abc");
    await waitUntil(async () => (await composeText(manuscript)).includes("消えた。abc"), "打った字が入る", 10_000);
    await saveAndSettle(page, file, "原稿");
    expect(await readFileWhenPresent(file)).toBe(FIXED.replace("消えた。", "消えた。abc"));
    expect((await notificationTexts(page)).filter((text) => text.includes("newer"))).toEqual([]);

    await runCommand(page, "丸括弧ルビ一覧");
    frame = await listFrame(page);
    await frame.locator("#undo").click();
    await waitUntil(async () => (await readFileWhenPresent(file)) === BODY.replace("消えた。", "消えた。abc"), "書き足した分を残して、元の丸括弧に戻る", 20_000);
  });
}, 300_000);

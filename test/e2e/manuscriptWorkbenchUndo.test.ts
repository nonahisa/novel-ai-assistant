/**
 * VS Code の側の「元に戻す」で文書が前の形へ戻ったら、原稿エディターの画面も同じ形へ戻る
 * （画面の自動テスト、設計書6.25.8・6.113）。
 *
 * 画面は、自分が送った本文の返事を見分けるために、最近送った本文を覚えている（`isOwnEcho`）。
 * 文書の取り消しで戻った本文は「少し前に自分が送った本文」と同じなので、返事とみて捨てていた。
 * 画面は戻らず、文書だけが戻って未保存になる——この形で Ctrl+S を押すと、画面に見えていない
 * 本文が保存される（2026-12-09、配布の検査の全件で `manuscriptSaveCutPasteKeys` の Ctrl+Z が
 * 画面へ返らずに落ちた。写真ではタブに未保存の印が付き、画面は貼り付けたあとのままだった）。
 *
 * ここでは、画面の中のブラウザの取り消しではなく、本体へ Ctrl+Z を送って文書の取り消しを起こす。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { composeText, footText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
const ORIGINAL = "一行目の文。\n二行目の文。\n";

async function fileText(session: E2ESession): Promise<string> {
  const raw = await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "");
  return raw.replace(/\r\n/g, "\n");
}

test("2回打ったあと、本体の「元に戻す」で文書が1つ前へ戻ると、画面も同じ本文へ戻る", async () => {
  await withVsCode("本体の元に戻すが画面へ届く", [{ name: EPISODE, text: ORIGINAL }], async (session) => {
    const { page } = session;
    const frame = await openEpisode(page, EPISODE, "二行目の文");

    // 1回目：「甲」を打ち、保存して文書に入ったのを見る（画面が送った本文の控えに載る）
    await placeCaretAfter(frame, "二行目の文。");
    await page.keyboard.insertText("甲");
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(async () => (await fileText(session)) === "一行目の文。\n二行目の文。甲\n", "1回目の字がファイルに入る", 15_000);

    // 2回目：「乙」を打ち、保存する
    await placeCaretAfter(frame, "二行目の文。甲");
    await page.keyboard.insertText("乙");
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(async () => (await fileText(session)) === "一行目の文。\n二行目の文。甲乙\n", "2回目の字がファイルに入る", 15_000);
    const afterSecond = await composeText(frame);
    expect(afterSecond).toContain("甲乙");

    // 本体へ Ctrl+Z：文書が「甲」までの形へ戻る。画面も同じ形へ戻ること
    await pressWorkbenchKey(page, "ControlOrMeta+KeyZ");
    await waitUntil(
      async () => {
        const shown = await composeText(frame);
        return shown.includes("二行目の文。甲") && !shown.includes("甲乙");
      },
      "本体の元に戻すのあと、画面が「甲」までの本文へ戻る",
      10_000
    ).catch(async (error: unknown) => {
      throw new Error(
        `${String(error)}（画面：${JSON.stringify(await composeText(frame))}／ファイル：${JSON.stringify(await fileText(session))}／本文の下の一言：${JSON.stringify(await footText(frame, "note"))}）`
      );
    });

    // 戻した形を保存すると、画面と同じ本文がファイルに入る
    await frame.locator("#compose").click();
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(async () => (await fileText(session)) === "一行目の文。\n二行目の文。甲\n", "戻した形がファイルに入る", 15_000).catch(
      async (error: unknown) => {
        throw new Error(`${String(error)}（ファイル：${JSON.stringify(await fileText(session))}／画面：${JSON.stringify(await composeText(frame))}）`);
      }
    );
  });
});

/**
 * 原稿エディターで字を打った**直後**に F2（サブタイトルの付け直し）を押しても、先に保存を訊く
 * （設計書6.25・5.5.19。2026-12-20、1.24.3 の配布前の全件で1件落ちて見つかった）。
 *
 * 画面の字は便で届いて文書へ当たる。当て終わる前に未保存を数えると「未保存なし」と見て名前を変え、
 * 古い名前の面に打った字が残る。直す前は40回中38回が訊かずに進んだ（直したあとは0回）。
 * `episodeRenameLedgerFollow` は打った字が出るのを待ってから押すので、たまにしか落ちなかった
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { frontFrameShowing, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { quickPickRows } from "./support/workbenchDom";

const FILE = "第1話_はじまり.txt";
const TEXT = "【タイトル】\nはじまり\n\n【本文】\n　朝の駅は静かだった。\n";
/** くり返す回数。直す前はほぼ毎回外れたので、5回で足りる */
const RUNS = 5;

test("原稿エディターで字を打った直後に F2 を押しても、5回とも先に保存を訊く（訊かずに題の欄を開かない）", async () => {
  await withVsCode("打った直後の_F2", [{ name: FILE, text: TEXT }], async (session) => {
    const { page } = session;
    const picker = page.locator(".quick-input-widget");
    await openEpisode(page, FILE, "静かだった");
    const frame = await frontFrameShowing(page, "静かだった", "原稿エディターで第1話の本文が描かれる");
    const seen: string[] = [];
    for (let i = 0; i < RUNS; i++) {
      const mark = `《${i}》`;
      await placeCaretAfter(frame, "静かだった。");
      // 打った字が出るのを待たずに押す（ここを見張る試験なので、待ちを足さない）
      await page.keyboard.insertText(mark);
      await page.keyboard.press("F2");
      let opened = "";
      await waitUntil(
        async () => {
          if ((await quickPickRows(page)).some((row) => row.label.includes("保存して実行"))) opened = "保存を訊く窓";
          else if ((await picker.innerText().catch(() => "")).includes("サブタイトル") && (await picker.isVisible())) opened = "題の欄";
          return opened !== "";
        },
        `${i + 1}回目：F2 で窓が出る`,
        20_000
      );
      seen.push(opened);
      // 焦点が窓へ移る前の Esc は届かないので、閉じるまで押し直す
      await waitUntil(
        async () => {
          if (!(await picker.isVisible())) return true;
          await picker.locator("input").first().focus().catch(() => undefined);
          await page.keyboard.press("Escape");
          return false;
        },
        "窓が閉じる",
        10_000
      );
      // 次の回を「未保存なし」から始める
      await placeCaretAfter(frame, "静かだった。");
      await page.keyboard.press("Control+KeyS");
      await waitUntil(async () => (await readFile(path.join(session.manuscriptFolder, FILE), "utf8").catch(() => "")).includes(mark), `${i + 1}回目：打った字が保存される`, 15_000);
    }
    expect(seen, "訊かずに進んだ回があります").toEqual(Array.from({ length: RUNS }, () => "保存を訊く窓"));
  });
}, 180_000);

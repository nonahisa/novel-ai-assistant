/**
 * 原稿（note）の設定「キーの優先」（`novelai.noteEditor.keyPriority`。作者の答え 2026-12-20
 * 「設定で選べるように」。設計書6.69「書式のキー」）。
 *
 * 見張ること：`vscode` にすると、Ctrl+B は原稿を変えず、VS Code の横の列が開け閉めされる
 * （既定の `note` で横の列が動かないことは `noteKeys.test.ts`）。**AI は呼ばない。**
 */
import { test } from "vitest";
import { selectText } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { sidebarBox } from "./support/workbenchDom";

const EPISODE = "001_キーの優先.md";
const ORIGINAL = ["# キーの優先", "", "駅前の商店街", ""].join("\n");

test("設定が VS Code 優先なら、Ctrl+B で原稿は変わらず、横の列が開け閉めされる", async () => {
  await withVsCode(
    "原稿（note）のキー：VS Code 優先",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "駅前の商店街");
      await waitUntil(
        async () => (await frame.locator('[data-note-format="bold"]').getAttribute("title")) === null,
        "ボタンの表題からキーが外れる（設定が届いた）",
        10_000
      );
      const openBefore = (await sidebarBox(page)) !== undefined;
      await selectText(frame, "駅前");
      await page.keyboard.press("ControlOrMeta+KeyB");
      await waitUntil(
        async () => ((await sidebarBox(page)) !== undefined) !== openBefore,
        "Ctrl+B で VS Code の横の列が開け閉めされる",
        10_000
      );
      await saveNoteUntil(session, EPISODE, ORIGINAL, "原稿は変わらない");
    },
    noteLaunch({ "novelai.noteEditor.keyPriority": "vscode" })
  );
}, 180_000);

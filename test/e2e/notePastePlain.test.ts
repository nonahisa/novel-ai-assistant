/**
 * 原稿（note）の Ctrl+Shift+V（書式なしで貼り付け。note の公式ヘルプのキー。設計書6.69「書式のキー」）。
 *
 * **いまの作りでは落ちる見込み**（2026-12-20 にコードを読んだだけで、動かしていない）。VS Code の
 * WebView の外枠は、Ctrl+V・C・X の打鍵（Shift 付きも）の既定の動きを止めて本体へ渡し、Ctrl+V は本体の
 * 「貼り付け」から画面へ戻ってくる。Ctrl+Shift+V には本体の貼り付けの割り当てが無いので、何も起きない
 * はず。直すかは、作者の答えを待って決める。
 *
 * OS のクリップボードを使うので、終わったら前の字へ戻す。**AI は呼ばない。**
 */
import { test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { holdsFor } from "./support/wait";
import { editorGroupTabs } from "./support/workbenchDom";

const EPISODE = "001_書式なし.md";
const ORIGINAL = ["# 書式なし", "", "ふつうの行", ""].join("\n");

test("Ctrl+Shift+V で字だけが入り、Markdown のプレビューは開かない", async () => {
  await withVsCode(
    "原稿（note）のキー：書式なしで貼り付け",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page, app } = session;
      const frame = await openNoteEpisode(session, EPISODE, "ふつうの行");
      const kept = await app.evaluate(({ clipboard }) => clipboard.readText());
      try {
        await app.evaluate(({ clipboard }) => clipboard.write({ text: "貼る字", html: "<h2><b>貼る字</b></h2>" }));
        await placeCaretAfter(frame, "ふつうの行");
        const tabs = (await editorGroupTabs(page)).flat().length;
        await page.keyboard.press("ControlOrMeta+Shift+KeyV");
        await holdsFor(
          async () => (await editorGroupTabs(page)).flat().length === tabs,
          "Markdown のプレビューのタブが増えない",
          2_000
        );
        await saveNoteUntil(session, EPISODE, ORIGINAL.replace("ふつうの行", "ふつうの行貼る字"), "字だけが入る");
      } finally {
        await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), kept);
      }
    },
    noteLaunch()
  );
}, 180_000);

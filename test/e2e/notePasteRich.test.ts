/**
 * 原稿（note）の書式つきの貼り付け（作者の決定 2026-12-20。設計書6.69「書式つきの貼り付け」）。
 *
 * html を記法へ直す決まりは `test/unit/core/noteHtmlToMarkdown.test.ts`、どこへ入れるかは
 * `notePaste.test.ts` が見る。ここで見るのは、本物の VS Code の Ctrl+V で画面に text/html が届き、
 * 直した字がファイルへ入り、Ctrl+Z で元と1バイトも違わないこと。
 *
 * OS のクリップボードを使うので、終わったら前の字へ戻す。**AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteFile, noteLaunch, noteShownText, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";

const EPISODE = "001_書式つき.md";
const ORIGINAL = ["# 書式つき", "", "前の行、後ろの字", "", "**太字**の行", ""].join("\n");
/** 作者が本物の note の編集欄でコピーした中身（2026-12-20） */
const REAL_NOTE =
  "<p>いち<br>に</p><p>さん<br>よん<br></p><ul><li><p>ご<br>ろく</p></li><li><p></p></li></ul>";

test("note から写したものを Ctrl+V で貼ると記法になり、Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "原稿（note）：書式つきの貼り付け",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page, app } = session;
      const frame = await openNoteEpisode(session, EPISODE, "後ろの字");
      const kept = await app.evaluate(({ clipboard }) => clipboard.readText());
      try {
        const bytesBefore = await readFile(noteFile(session, EPISODE));
        const shownBefore = await noteShownText(frame);
        await app.evaluate(
          ({ clipboard }, html) => clipboard.write({ text: "字だけ", html }),
          `${REAL_NOTE}<h2>見出し</h2><p><strong>太</strong>い</p>`
        );
        await placeCaretAfter(frame, "前の行、");
        await page.keyboard.press("ControlOrMeta+KeyV");
        await saveNoteUntil(
          session,
          EPISODE,
          ORIGINAL.replace(
            "前の行、",
            "前の行、いち\nに\n\nさん\nよん\n\n- ご\n  ろく\n\n## 見出し\n\n**太**い"
          ),
          "行の途中へ、記法になって入る"
        );
        for (let i = 0; i < 6 && (await noteShownText(frame)) !== shownBefore; i++) {
          await page.keyboard.press("ControlOrMeta+KeyZ");
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        expect(await noteShownText(frame), "Ctrl+Z で戻した画面").toBe(shownBefore);
        await saveNoteUntil(session, EPISODE, ORIGINAL, "取り消して保存すると元の字");
        const bytesAfter = await readFile(noteFile(session, EPISODE));
        expect(bytesAfter.equals(bytesBefore), "取り消して保存したファイルのバイト列が元と違います").toBe(true);

        // 題の行では、書式も改行も無い1行の字になる
        await placeCaretAfter(frame, "書式つき");
        await app.evaluate(({ clipboard }) => clipboard.write({ text: "字だけ", html: "<h2>い<b>ろ</b></h2><p>は</p>" }));
        await page.keyboard.press("ControlOrMeta+KeyV");
        await saveNoteUntil(session, EPISODE, ORIGINAL.replace("# 書式つき", "# 書式つきいろ は"), "題は1行のまま");
      } finally {
        await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), kept);
      }
    },
    noteLaunch()
  );
}, 180_000);

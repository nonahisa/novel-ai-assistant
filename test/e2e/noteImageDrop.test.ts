/**
 * 原稿（note）の本文へ、VS Code のエクスプローラーから画像を Shift を押しながら落とす
 * （実機確認リスト 1.30.0 の「Shift を押しながら本文へ落とす」。設計書6.69「画像を入れる口」）。
 *
 * **Playwright の引きずりは WebView の中まで届かない**（`backupDropFromExplorer.test.ts` の頭に、確かめた記録がある）。
 * 引きずりは2段に分かれ、ここが見るのは2段目だけ：
 * 1. VS Code が横取りするか（Shift なしは別のタブで開く・Shift ありは WebView が落とし先になる）は、WebView の
 *    中身に関わらない VS Code 本体の動きで、`backupDropFromExplorer.test.ts` が本物の引きずりで見ている
 * 2. WebView に落ちたあと：エクスプローラーが載せるのと同じ形（ファイルの場所。中身は無い）を、WebView の外側の
 *    枠の CDP の口から Shift つきで落とす。落とした所の行の下に絵が入るか
 *
 * 作者の手に残るのは、2つの段のつなぎ目（本体の窓が、落ちた中身を枠へ渡すところ）だけ。
 * クリップボードは使わない
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { paintedPng } from "./support/testImage";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { editorGroupTabs } from "./support/workbenchDom";

const EPISODE = "001_雨の日.md";
const TEXT = ["# 雨の日", "雨の商店街を歩いた。", "灯りの残る店もある。", "傘を畳んだ。", ""].join("\n");
const SHIFT = 8;

/** `needle` のある行の上へ、ファイルの場所だけを Shift つきで落とす */
async function dropUriOnLine(session: E2ESession, frame: Frame, needle: string, uri: string): Promise<void> {
  const outer = frame.parentFrame();
  const outerBox = await (await outer?.frameElement())?.boundingBox();
  const lineBox = await frame.locator("#compose p.line", { hasText: needle }).boundingBox();
  if (!outer || !outerBox || !lineBox) throw new Error(`落とす位置が取れません（枠：${JSON.stringify(outerBox)}／行：${JSON.stringify(lineBox)}）`);
  // 便の座標は外側の枠の中での位置。行の右の余白に落とす（カーソルは行の尻に付く）
  const at = { x: lineBox.x - outerBox.x + lineBox.width - 5, y: lineBox.y - outerBox.y + lineBox.height / 2 };
  const data = {
    items: [
      { mimeType: "application/vnd.code.uri-list", data: uri },
      { mimeType: "text/uri-list", data: uri },
      { mimeType: "text/plain", data: uri },
    ],
    dragOperationsMask: 1 | 2 | 16,
  };
  const cdp = await session.app.context().newCDPSession(outer);
  try {
    for (const type of ["dragEnter", "dragOver", "drop"] as const) {
      await cdp.send("Input.dispatchDragEvent", { type, ...at, data, modifiers: SHIFT });
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

test("エクスプローラーの画像を Shift つきで本文へ落とすと、落とした行の下に絵が入り、写しが 本文/画像/ にできる。元の画像は動かない", async () => {
  await withVsCode(
    "note へ画像を落とす",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");
      // 作品の外（書庫の直下）の画像。エクスプローラーに並ぶ所
      const source = path.join(path.dirname(session.workFolder), "夕焼け.png");
      const image = paintedPng(40, 20, () => [200, 40, 40]);
      await writeFile(source, image);
      // カーソルは別の行に置いておく（落とした所に入ることを見分ける）
      await placeCaretAfter(frame, "傘を畳んだ。");
      const tabs = JSON.stringify(await editorGroupTabs(session.page));
      await dropUriOnLine(session, frame, "歩いた。", pathToFileURL(source).toString());

      const target = path.join(session.manuscriptFolder, "画像", "001_雨の日-1.png");
      await waitUntil(async () => (await readFile(target).catch(() => Buffer.alloc(0))).equals(image), `${target} に写しができる`, 15_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（下の帯：${await frame.evaluate(() => document.getElementById("note")?.textContent ?? "")}）`);
        }
      );
      await waitUntil(async () => (await frame.locator("#compose p.nl-image").count()) === 1, "画像の行ができて絵が出る", 10_000);
      expect((await readFile(source)).equals(image), "元の画像").toBe(true);
      expect(JSON.stringify(await editorGroupTabs(session.page)).includes("夕焼け"), `画像が別のタブで開かない（前のタブ：${tabs}）`).toBe(false);
      await placeCaretAfter(frame, "傘を畳んだ。");
      await saveNoteUntil(
        session,
        EPISODE,
        TEXT.replace("歩いた。\n", "歩いた。\n![夕焼け](画像/001_雨の日-1.png)\n"),
        "落とした行の下に画像の行が入る"
      );
    },
    noteLaunch()
  );
}, 180_000);

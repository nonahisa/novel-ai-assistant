/**
 * note の面（入口「原稿（note）」。作者の決定 2026-12-06。設計書6.69）。
 *
 * 見張ること：
 * - 「原稿（note）」で開くと note の面になる（上の列の記法のボタン・note風の組み方・横書き）
 * - ［大見出し］を押すと、押した行の頭だけに `## ` が入り、保存でファイルへ入る
 * - ［貼り付け後］で、作品フォルダーの中の画像が表示され、目次（[目次] の行の位置）と
 *   埋め込みカード（X・YouTube）が出る。作品フォルダーの外の画像は枠のまま
 * - 対照：横書きの入口の画面には、note の面の部品が出ない
 *
 * 画面の字を待つときは、改行を含む字を innerText で待たない（行は `<p class="line">` で、
 * innerText は行の間を `\n\n` で返す）。要素の数と1つの要素の字で待つ。
 *
 * カードの題名と絵の問い合わせは外へ出るので、ここでは見張らない（起こす部品が設定を切にする。
 * 問い合わせの決まりは単体テスト `noteCardHost.test.ts` が見る）。書く面のカードは `noteCards.test.ts`。
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { tabIsDirty } from "./support/workbenchDom";

const EPISODE = "001_雨の日の取材メモ.md";
const ORIGINAL = [
  "# 雨の日の取材メモ",
  "",
  "[目次]",
  "",
  "## 駅前の商店街",
  "雨の商店街を歩いた。",
  "",
  "![アーケードの写真](images/arcade.png)",
  "",
  "![外の写真](../../外/a.png)",
  "",
  "https://x.com/example/status/1234567890",
  "",
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "",
  "### 古い喫茶店",
  "灯りの残る店もある。",
  "",
].join("\n");

/** 1×1 の PNG（作り物の画像） */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

/** 原稿を「原稿（note）」の入口で開く（関連付けを note の入口へ） */
const NOTE_LAUNCH: LaunchOptions = {
  settings: {
    "workbench.editorAssociations": {
      "*.md": "novelai.manuscriptEditorNote",
    },
  },
  prepareWork: async ({ manuscriptFolder }) => {
    await mkdir(path.join(manuscriptFolder, "images"), { recursive: true });
    await writeFile(path.join(manuscriptFolder, "images", "arcade.png"), PNG_1X1);
  },
};

async function fileText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
}

test("「原稿（note）」で開くと note の面になり、［大見出し］で行の頭に ## が入る", async () => {
  await withVsCode(
    "note の面の記法のボタン",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "灯りの残る店");
      expect(await frame.locator("#noteBar").count(), "note の入口の画面に上の列（記法）がありません").toBe(1);
      await waitUntil(
        async () =>
          frame.evaluate(
            () =>
              document.body.classList.contains("note-surface") &&
              document.body.classList.contains("note") &&
              !document.body.classList.contains("vertical")
          ),
        "note の面（横書き・note風の組み方）になる",
        15_000
      );
      expect(await frame.locator("#dir").isDisabled(), "［縦書きにする］が押せます").toBe(true);

      await placeCaretAfter(frame, "灯りの残る店");
      await frame.locator('button[data-note-format="heading2"]').click();
      const want = ORIGINAL.replace("灯りの残る店もある。", "## 灯りの残る店もある。");
      await waitUntil(async () => tabIsDirty(page, EPISODE), "［大見出し］でタブに未保存の印が付く", 10_000);
      let last = "";
      for (let attempt = 1; attempt <= 3; attempt++) {
        await page.keyboard.press("ControlOrMeta+KeyS");
        try {
          await waitUntil(async () => (last = await fileText(session)) === want, `保存でファイルへ入る（${attempt}回目）`, 8_000);
          return;
        } catch {
          /* 押し直す */
        }
      }
      throw new Error(`［大見出し］の行がファイルに入りません（ファイル：${JSON.stringify(last)}）`);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("［貼り付け後］で画像・目次・埋め込みカードが出る（作品フォルダーの外の画像は枠のまま）", async () => {
  await withVsCode(
    "note の面の貼り付け後",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "灯りの残る店");
      await frame.locator("#notePvMirror").click();
      await waitUntil(
        async () => (await frame.locator("#notepv .note-toc").count()) === 1,
        "［貼り付け後］に目次が出る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（貼り付け後の面：${JSON.stringify(
            (await frame.locator("#notepv").innerHTML().catch(() => "（読めません）")).slice(0, 600)
          )}）`
        );
      });
      const toc = await frame.locator("#notepv .note-toc li").allTextContents();
      expect(toc, "目次に見出しが並びません（題名は入れない）").toEqual(["駅前の商店街", "古い喫茶店"]);

      // 作品フォルダーの中の画像は、読み込めて幅を持つ
      await waitUntil(
        async () =>
          frame.evaluate(() => {
            const image = document.querySelector<HTMLImageElement>("#notepv img.note-img");
            return image !== null && image.complete && image.naturalWidth > 0;
          }),
        "作品フォルダーの中の画像が表示される",
        15_000
      ).catch(async (error: unknown) => {
        const src = await frame.locator("#notepv img.note-img").getAttribute("src").catch(() => null);
        throw new Error(`${String(error)}（img の src：${JSON.stringify(src)}）`);
      });
      expect(await frame.locator("#notepv img.note-img").count(), "表示した画像の数").toBe(1);
      // 作品フォルダーの外の画像は今までどおりの枠
      expect(await frame.locator("#notepv .note-image").count(), "外の画像が枠になっていません").toBe(1);

      expect(await frame.locator("#notepv .note-card-x").count(), "X のカード").toBe(1);
      expect(await frame.locator("#notepv .note-card-youtube").count(), "YouTube のカード").toBe(1);
      expect(await frame.locator("#notepv .note-card-x .note-card-site").textContent()).toContain("@example");
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("対照：横書きの入口の画面には、note の面の部品が出ない", async () => {
  await withVsCode(
    "note の面の対照",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, "灯りの残る店");
      expect(await frame.locator("#noteBar").count()).toBe(0);
      expect(await frame.evaluate(() => document.body.classList.contains("note-surface"))).toBe(false);
    }
  );
}, 180_000);

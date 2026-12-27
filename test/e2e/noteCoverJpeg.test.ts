/**
 * 名前が `.png` で中身が JPEG・WebP の扉絵が、書く面の扉絵の枠に出る（設計書6.121・6.122）。
 *
 * note の記事を取り込むと、届いた扉絵を中身のまま `設定/note扉絵/<記事の名前>.png` に置く。画面の部品は名前から
 * 種類を答えるので、中身と違っても絵になるかを本物の画面で見る。投稿ヘルパーへ渡す道は単体テスト
 * （`importNoteBackup.test.ts`）が見る。
 *
 * 本物の note へは行かない（扉絵はここで描く）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { openEpisode } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODES = [
  { name: "001_雨の日.md", mime: "image/jpeg", head: [0xff, 0xd8, 0xff], width: 1280 },
  { name: "002_晴れの日.md", mime: "image/webp", head: [0x52, 0x49, 0x46, 0x46], width: 640 },
];

test("中身が JPEG・WebP の扉絵（名前は .png）も、扉絵の枠に出る", async () => {
  await withVsCode(
    "note の扉絵の中身の種類",
    EPISODES.map(({ name }) => ({ name, text: `# ${name}\n\n灯りの残る店もある。\n` })),
    async (session) => {
      const { page } = session;
      const folder = path.join(session.workFolder, "設定", "note扉絵");
      await mkdir(folder, { recursive: true });
      for (const { name, mime, head, width } of EPISODES) {
        const base64 = await page.evaluate(
          ([type, wide]) => {
            const canvas = document.createElement("canvas");
            canvas.width = Number(wide);
            canvas.height = 670;
            const context = canvas.getContext("2d");
            if (context) {
              context.fillStyle = "#3E5C8A";
              context.fillRect(0, 0, canvas.width, canvas.height);
            }
            return canvas.toDataURL(String(type)).split(",")[1];
          },
          [mime, width]
        );
        const bytes = Buffer.from(base64, "base64");
        expect([...bytes.subarray(0, head.length)], mime).toEqual(head);
        await writeFile(path.join(folder, name.replace(/\.md$/u, ".png")), bytes);
      }
      for (const { name, width } of EPISODES) {
        const frame = await openEpisode(page, name, "灯りの残る店");
        await waitUntil(
          async () =>
            frame.locator("#noteCoverImg").evaluate((element, wide) => {
              const image = element as HTMLImageElement;
              return image.offsetParent !== null && image.complete && image.naturalWidth === wide;
            }, width),
          `${name} の扉絵が枠に出る`,
          15_000
        );
      }
    },
    { settings: { "workbench.editorAssociations": { "*.md": "novelai.manuscriptEditorNote" } } }
  );
}, 180_000);

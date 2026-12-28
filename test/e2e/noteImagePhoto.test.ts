/**
 * 原稿（note）の［画像］から、スマホで撮った縦向きの写真（5MB を超えるもの）を入れる
 * （実機確認リスト 1.30.0 の「スマホで撮った縦向きの写真」。設計書6.69「画像を入れる口」）。
 *
 * スマホの写真は、横長の画素に「右へ90度回して見る」の印（EXIF の Orientation 6）を付けて保存する。
 * 縮めるときに描き直すと印は落ちるので、**画素そのものが回っていないと横倒しで入る**。見張ること：
 * - 縮めた写しが縦長で、もとの左上の隅が右上に来ている（縦横だけを見ると、逆さや左回りを通してしまう）
 * - 写しに向きの印が残っていない（残ると、読む側でもう一度回る）・置ける大きさに収まっている
 * - 「大きいので縮めて入れました。元のファイルは変えていません」と出る。元のファイルの中身が変わらない
 *
 * **作者の写真は使わない。** 乱れた点の絵を画面の中で JPEG にし、向きの印を差し込んで作る。
 * クリップボードは使わない。作者の手に残るのは、本物の機種の写真（HEIC など）での見た目だけ
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { readExifOrientation } from "../../src/core/exifOrientation";
import { NOTE_IMAGE_LIMITS, sniffNoteSourceImage } from "../../src/core/noteImage";
import { FILE_DIALOG_SETTINGS, pickFileInDialog } from "./support/importFlow";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_雨の日.md";
const TEXT = ["# 雨の日", "雨の商店街を歩いた。", "灯りの残る店もある。", ""].join("\n");

/** 保存された画素の縦横（横長。印を当てて見ると縦長になる） */
const STORED = { width: 1900, height: 1500 };

/**
 * 乱れた点の JPEG（縮まないので 5MB を超える）。左上の4分の1だけ赤く寄せて、向きの目印にする。
 * canvas が付ける印は無いので、向きの印は `withOrientation` で足す
 */
async function noisyJpeg(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(async ({ width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    const image = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        const red = x < width / 2 && y < height / 2;
        image.data[at] = red ? 200 + Math.floor(Math.random() * 56) : Math.floor(Math.random() * 256);
        image.data[at + 1] = Math.floor(Math.random() * (red ? 56 : 256));
        image.data[at + 2] = Math.floor(Math.random() * (red ? 56 : 256));
        image.data[at + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL("image/jpeg", 1).split(",")[1];
  }, STORED);
  return Buffer.from(base64, "base64");
}

/** JPEG の頭（SOI）のすぐ後ろへ、向きの印だけを持つ APP1（Exif）を差し込む */
function withOrientation(jpeg: Buffer, orientation: number): Buffer {
  const body = Buffer.alloc(6 + 8 + 2 + 12 + 4);
  body.write("Exif", 0, "latin1");
  const tiff = 6;
  body.write("MM", tiff, "latin1");
  body.writeUInt16BE(42, tiff + 2);
  body.writeUInt32BE(8, tiff + 4);
  body.writeUInt16BE(1, tiff + 8);
  body.writeUInt16BE(0x0112, tiff + 10);
  body.writeUInt16BE(3, tiff + 12);
  body.writeUInt32BE(1, tiff + 14);
  body.writeUInt16BE(orientation, tiff + 18);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

/** 絵を開いて、縦横と、四隅の4分の1ずつが赤く寄っているかを読む */
async function readPicture(page: Page, bytes: Buffer): Promise<{ width: number; height: number; red: Record<string, boolean> }> {
  return page.evaluate(async (base64) => {
    const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.drawImage(bitmap, 0, 0);
    const redAt = (cx: number, cy: number): boolean => {
      const size = 100;
      const pixels = ctx.getImageData(Math.round(bitmap.width * cx - size / 2), Math.round(bitmap.height * cy - size / 2), size, size).data;
      let red = 0;
      let green = 0;
      for (let at = 0; at < pixels.length; at += 4) {
        red += pixels[at];
        green += pixels[at + 1];
      }
      return red > green * 3;
    };
    return {
      width: bitmap.width,
      height: bitmap.height,
      red: { 左上: redAt(0.25, 0.25), 右上: redAt(0.75, 0.25), 左下: redAt(0.25, 0.75), 右下: redAt(0.75, 0.75) },
    };
  }, bytes.toString("base64"));
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

test("5MB を超える縦向きの写真（向きの印つき）を［画像］から入れると、正しい向きのまま縮めて入り、そう知らせ、元のファイルは変わらない", async () => {
  await withVsCode(
    "note の縦向きの写真",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");
      const photo = withOrientation(await noisyJpeg(page), 6);
      // 見本そのものを先に確かめる（ここが崩れると、製品の不具合に見える落ち方をする）
      expect(readExifOrientation(photo), "見本に向きの印がある").toBe(6);
      expect(photo.length, "見本が 5MB を超える").toBeGreaterThan(Math.max(NOTE_IMAGE_LIMITS.bodyBytes, 5 * 1024 * 1024));
      expect(photo.length, "見本が受ける上限より小さい").toBeLessThan(NOTE_IMAGE_LIMITS.bodySourceBytes);
      const source = path.join(session.root, "縦の写真.jpg");
      await writeFile(source, photo);

      await placeCaretAfter(frame, "歩いた。");
      await frame.locator("#noteImagePick").click();
      await pickFileInDialog(page, "本文に入れる画像の選択", source);
      const noteText = () => frame.evaluate(() => document.getElementById("note")?.textContent ?? "");
      await waitUntil(
        async () => (await noteText()).includes("「縦の写真.jpg」は大きいので縮めて入れました。元のファイルは変えていません"),
        "縮めて入れた知らせが出る",
        60_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（下の帯：${await noteText()}）`);
      });

      const copy = await readFile(path.join(session.manuscriptFolder, "画像", "001_雨の日-1.jpg"));
      expect(sniffNoteSourceImage(copy)).toBe("image/jpeg");
      expect(copy.length, "置ける大きさに収まる").toBeLessThanOrEqual(NOTE_IMAGE_LIMITS.bodyBytes);
      expect(readExifOrientation(copy) ?? 1, "写しに回す印が残っていない").toBe(1);
      const picture = await readPicture(page, copy);
      expect(picture.width / picture.height, `縦長で、縦横の比が変わらない（${picture.width}×${picture.height}）`).toBeCloseTo(STORED.height / STORED.width, 2);
      // 右へ90度：もとの左上が右上に来る
      expect(picture.red).toEqual({ 左上: false, 右上: true, 左下: false, 右下: false });
      expect(sha256(await readFile(source)), "元の写真").toBe(sha256(photo));

      await placeCaretAfter(frame, "残る店もある。");
      await saveNoteUntil(
        session,
        EPISODE,
        TEXT.replace("歩いた。\n", "歩いた。\n![縦の写真](画像/001_雨の日-1.jpg)\n"),
        "カーソルのあった行の下に写真の行が入る"
      );
    },
    noteLaunch({ ...FILE_DIALOG_SETTINGS })
  );
}, 240_000);

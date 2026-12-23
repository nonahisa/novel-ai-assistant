/**
 * 原稿（note）へ作者の画像を入れる口（作者の頼み 2026-12-20。設計書6.69「画像を入れる口」）。
 *
 * 画面を出さない Edge では見られない所を、本物の VS Code で見張る：
 * - 本物の Ctrl+V で、クリップボードの画像が文中に入り、`本文/画像/<記事の名前>-1.png` ができる。
 *   保存した原稿に画像の行が入り、Ctrl+Z で元の字に戻る
 * - 扉絵の枠を選んだ Ctrl+V で、`設定/note扉絵/<記事の名前>.png` が 1280×670 でき、枠に絵が出る
 *   （枠はボタンなので、VS Code の貼り付けはそのままでは届かない）
 * - 製品の外で扉絵を置く・置き換えると、開き直さなくても枠の絵が替わる
 *
 * 選ぶ窓（OS の窓）とファイルのドラッグは押せないので、単体テスト `noteImageHost.test.ts` と作者の手で見る。
 * クリップボードを使う。終わったら前の中身へ戻す
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { noteFile, noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_雨の日.md";
const TEXT = ["# 雨の日", "雨の商店街を歩いた。", "灯りの残る店もある。", ""].join("\n");

/** 1色の PNG */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(rgb))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** クリップボードへ画像だけを載せて本体を走らせ、前の中身へ戻す */
async function withClipboardImage(session: E2ESession, image: Buffer, body: () => Promise<void>): Promise<void> {
  const kept = await session.app.evaluate(({ clipboard }) => {
    const picture = clipboard.readImage();
    return {
      text: clipboard.readText(),
      html: clipboard.readHTML(),
      image: picture.isEmpty() ? "" : picture.toDataURL(),
    };
  });
  try {
    await session.app.evaluate(
      ({ clipboard, nativeImage }, dataUrl) => clipboard.writeImage(nativeImage.createFromDataURL(dataUrl)),
      `data:image/png;base64,${image.toString("base64")}`
    );
    await body();
  } finally {
    await session.app
      .evaluate(({ clipboard, nativeImage }, saved) => {
        clipboard.write({
          ...(saved.text ? { text: saved.text } : {}),
          ...(saved.html ? { html: saved.html } : {}),
          ...(saved.image ? { image: nativeImage.createFromDataURL(saved.image) } : {}),
        });
      }, kept)
      .catch(() => undefined);
  }
}

const fileOf = (target: string) => readFile(target).catch(() => Buffer.alloc(0));
const noteText = (frame: Frame) => frame.evaluate(() => document.getElementById("note")?.textContent ?? "");
const coverOf = (session: E2ESession) => path.join(session.workFolder, "設定", "note扉絵", "001_雨の日.png");

/** 枠に出ている絵の横幅（読み込めていなければ 0）と場所 */
async function coverShown(frame: Frame): Promise<{ width: number; src: string }> {
  return frame.locator("#noteCoverImg").evaluate((element) => {
    const image = element as HTMLImageElement;
    const visible = image.offsetParent !== null && image.complete;
    return { width: visible ? image.naturalWidth : 0, src: image.src };
  });
}

test("Ctrl+V の画像が文中に入り、本文/画像/ に置かれ、Ctrl+Z で元の字に戻る", async () => {
  await withVsCode(
    "note の文中の画像",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");
      await withClipboardImage(session, png(40, 20, [200, 40, 40]), async () => {
        await placeCaretAfter(frame, "歩いた。");
        await page.keyboard.press("ControlOrMeta+KeyV");
        const target = path.join(session.manuscriptFolder, "画像", "001_雨の日-1.png");
        await waitUntil(async () => (await fileOf(target)).length > 24, `${target} ができる`, 15_000).catch(
          async (error: unknown) => {
            throw new Error(`${String(error)}（下の帯：${await noteText(frame)}）`);
          }
        );
        expect([...(await fileOf(target)).subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
        await waitUntil(
          async () => (await frame.locator("#compose p.nl-image").count()) === 1,
          "画像の行ができて絵が出る",
          10_000
        );
      });
      await saveNoteUntil(
        session,
        EPISODE,
        TEXT.replace("歩いた。\n", "歩いた。\n![画像](画像/001_雨の日-1.png)\n"),
        "カーソルのある行の下に画像の行が入る"
      );
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await saveNoteUntil(session, EPISODE, TEXT, "1回の Ctrl+Z で元の字に戻る");
    },
    noteLaunch()
  );
}, 180_000);

test("扉絵の枠を選んだ Ctrl+V で扉絵になり、枠に絵が出る", async () => {
  await withVsCode(
    "note の扉絵の貼り付け",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");
      await withClipboardImage(session, png(600, 600, [40, 40, 200]), async () => {
        await frame.locator("#noteCoverFrame").focus();
        await session.page.keyboard.press("ControlOrMeta+KeyV");
        await waitUntil(
          async () => (await fileOf(coverOf(session))).length > 24,
          "設定/note扉絵/ に扉絵ができる",
          15_000
        ).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（下の帯：${await noteText(frame)}）`);
        });
      });
      const saved = await fileOf(coverOf(session));
      expect([saved.readUInt32BE(16), saved.readUInt32BE(20)]).toEqual([1280, 670]);
      await waitUntil(async () => (await coverShown(frame)).width === 1280, "枠に絵が出る", 10_000);
      expect((await readFile(noteFile(session, EPISODE), "utf8")).replace(/\r\n/g, "\n")).toBe(TEXT);
    },
    noteLaunch()
  );
}, 180_000);

test("製品の外で扉絵を置く・置き換えると、開き直さなくても枠の絵が替わる", async () => {
  await withVsCode(
    "note の扉絵の外からの置き換え",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openNoteEpisode(session, EPISODE, "灯りの残る店");
      expect((await coverShown(frame)).width).toBe(0);
      await mkdir(path.dirname(coverOf(session)), { recursive: true });
      await writeFile(coverOf(session), png(1280, 670, [200, 40, 40]));
      await waitUntil(async () => (await coverShown(frame)).width === 1280, "外から置いた扉絵が枠に出る", 20_000);
      const before = (await coverShown(frame)).src;
      await writeFile(coverOf(session), png(1280, 670, [40, 200, 40]));
      await waitUntil(
        async () => {
          const now = await coverShown(frame);
          return now.width === 1280 && now.src !== before;
        },
        "外で置き換えた扉絵に枠が替わる",
        20_000
      );
    },
    noteLaunch()
  );
}, 180_000);

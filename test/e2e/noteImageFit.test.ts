/**
 * 原稿（note）へ画像を入れる口の、受ける・断る・縮める（設計書6.69「画像を入れる口」）。
 *
 * - 大きい画像は、ドライブへ送れる大きさまで縮めて入れ、そう知らせる。動く GIF は断る
 * - 絵として開けないもの・広げると巨大になるものは、保存を頼む前に断る
 * - 動く WebP は止めた絵にし、そう知らせる
 * - 頭書き・メモ・コードの囲みの中では断る
 * - 字を打つ欄にいるときの Ctrl+V を横取りしない
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, describe, expect, test } from "vitest";
import { memoMarkersOf } from "../../src/core/memoMarkers";
import { NOTE_IMAGE_LIMITS, sniffNoteSourceImage } from "../../src/core/noteImage";
import {
  caretTo,
  closeHarness,
  openNote,
  pasteFile,
  say,
  sentTypes,
  TINY_PNG,
  type Harness,
} from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const DOC = "# 雨の日\n上の段落です。\n下の段落です。";

async function withNote(text: string, body: (h: Harness) => Promise<void>, options: Record<string, unknown> = {}): Promise<void> {
  const h = await openNote(text, options);
  try {
    await body(h);
    expect(h.errors).toEqual([]);
  } finally {
    await h.page.close();
  }
}

/** 縮まらない絵（乱れた点）を画面の中で作る */
const noise = (h: Harness, width: number, height: number, type: string): Promise<string> =>
  h.view.evaluate(
    ([w, high, mime]) => {
      const canvas = document.createElement("canvas");
      canvas.width = Number(w);
      canvas.height = Number(high);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas");
      const image = ctx.createImageData(canvas.width, canvas.height);
      for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256);
      ctx.putImageData(image, 0, 0);
      return canvas.toDataURL(String(mime), 1).split(",")[1];
    },
    [width, height, type]
  );

/** 保存の頼みか、断りの知らせ（下の帯）が出るまで待つ */
async function outcome(h: Harness): Promise<{ images: { name: string; bytes: number[]; size: number }[]; note: string }> {
  await h.view.waitForFunction(() => {
    const sent = (window as unknown as { HARNESS: { sent: { type: string }[] } }).HARNESS.sent;
    const note = document.getElementById("note")?.textContent ?? "";
    return sent.some((m) => m.type === "noteImageSave") || /入れていません|入れられません/.test(note);
  }, null, { timeout: 30_000 });
  const images = await h.view.evaluate(() => {
    type Save = { type: string; images: { name: string; bytes: Uint8Array }[] };
    const sent = (window as unknown as { HARNESS: { sent: Save[] } }).HARNESS.sent;
    const save = sent.find((m) => m.type === "noteImageSave");
    return (save?.images ?? []).map((i) => ({ name: i.name, bytes: Array.from(i.bytes.slice(0, 16)), size: i.bytes.length }));
  });
  return { images, note: await h.note() };
}
/** 保存が済んだことにして、下の帯の字を読む */
async function finish(h: Harness): Promise<string> {
  await say(h, {
    type: "noteImageSaved",
    seq: 1,
    message: "",
    images: [{ src: "画像/雨の日-1.png", alt: "絵", uri: `data:image/png;base64,${TINY_PNG}`, relative: "本文/画像/雨の日-1.png" }],
  });
  await h.page.waitForTimeout(200);
  return h.note();
}

const b64 = (bytes: Iterable<number>) => Buffer.from(Uint8Array.from(bytes)).toString("base64");
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const l24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const l32 = (n: number) => [...l24(n), (n >>> 24) & 255];
const pngOf = (width: number, height: number) => [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...Buffer.from("IHDR"), ...u32(width), ...u32(height), 8, 6, 0, 0, 0,
  0, 0, 0, 0, ...u32(4), ...Buffer.from("IDAT"), 1, 2, 3, 4, 0, 0, 0, 0,
];

describe("大きい画像", () => {
  test.each([
    ["image/png", 1700, 1200, "image/png"],
    ["image/jpeg", 1900, 1500, "image/jpeg"],
  ])("%s は送れる大きさまで縮めて入れ、そう知らせる", async (type, width, height, want) => {
    await withNote(DOC, async (h) => {
      const image = await noise(h, width, height, type);
      const size = Buffer.from(image, "base64").length;
      expect(size, "見本が上限より大きい").toBeGreaterThan(NOTE_IMAGE_LIMITS.bodyBytes);
      expect(size, "見本が受ける上限より小さい").toBeLessThan(NOTE_IMAGE_LIMITS.bodySourceBytes);
      await caretTo(h, 16);
      await pasteFile(h, image, "大きい絵.png");
      const { images } = await outcome(h);
      expect(images).toHaveLength(1);
      expect(images[0].size).toBeLessThanOrEqual(NOTE_IMAGE_LIMITS.bodyBytes);
      // 縮めすぎない（半分より小さくしない）
      expect(images[0].size).toBeGreaterThan(NOTE_IMAGE_LIMITS.bodyBytes / 2);
      expect(sniffNoteSourceImage(Uint8Array.from(images[0].bytes))).toBe(want);
      expect(await finish(h)).toContain("大きいので縮めて入れました。元のファイルは変えていません");
    });
  });

  test("動く GIF は縮められないので断り、理由を出す", async () => {
    const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
    const gif = Buffer.concat([
      Buffer.from([...Buffer.from("GIF89a"), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, ...frame, ...frame, 0x3b]),
      Buffer.alloc(NOTE_IMAGE_LIMITS.bodyBytes),
    ]);
    await withNote(DOC, async (h) => {
      await caretTo(h, 16);
      await pasteFile(h, gif.toString("base64"), "動く.gif");
      const { images, note } = await outcome(h);
      expect(images).toEqual([]);
      expect(note).toContain("動く絵なので縮められず");
    });
  });

  test("上限までの画像は、中身を変えずに渡し、何も言い足さない", async () => {
    await withNote(DOC, async (h) => {
      await caretTo(h, 16);
      await pasteFile(h, TINY_PNG);
      expect((await outcome(h)).images[0].size).toBe(Buffer.from(TINY_PNG, "base64").length);
      expect(await finish(h)).toBe("画像を入れました");
    });
  });

  test("扉絵は、縮まらない絵でも、ドライブへ送れる大きさに収まる", async () => {
    await withNote(DOC, async (h) => {
      await h.view.locator("#noteCoverOpen").click();
      await pasteFile(h, await noise(h, 1280, 670, "image/png"), "絵.png", "noteCoverMood");
      const size = await (
        await h.view.waitForFunction(() => {
          const sent = (window as unknown as { HARNESS: { sent: { type: string; dataUrl?: string }[] } }).HARNESS.sent;
          const save = sent.find((m) => m.type === "noteImageCover");
          return save?.dataUrl ? atob(save.dataUrl.split(",")[1]).length : 0;
        })
      ).jsonValue();
      expect(size).toBeGreaterThan(1_000_000);
      expect(size).toBeLessThanOrEqual(NOTE_IMAGE_LIMITS.bodyBytes);
    });
  });
});

describe("絵として使えないもの", () => {
  test.each([
    ["中身の壊れた PNG", b64(pngOf(10, 10)), "画像として読み込めない"],
    ["広げると巨大になる PNG", b64(pngOf(60000, 60000)), "縦横が大きすぎる"],
    ["縦横の読めない JPEG", b64([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1]), "画像として読み込めない"],
  ])("%s は、保存を頼む前に断る", async (_name, image, reason) => {
    await withNote(DOC, async (h) => {
      await caretTo(h, 16);
      await pasteFile(h, image, "壊れた.png");
      const { images, note } = await outcome(h);
      expect(images).toEqual([]);
      expect(note).toContain(reason);
      expect(await h.doc()).toBe(DOC);
    });
  });

  test("動く WebP は止めた PNG にして、そう知らせる", async () => {
    await withNote(DOC, async (h) => {
      const still = Buffer.from(
        await h.view.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = 8;
          canvas.height = 8;
          canvas.getContext("2d")?.fillRect(0, 0, 8, 8);
          return canvas.toDataURL("image/webp", 0.8).split(",")[1];
        }),
        "base64"
      );
      // 1コマの絵の塊（VP8 か VP8L）だけを取り出して、2コマの動く絵に包む
      let at = 12;
      while (!["VP8 ", "VP8L"].includes(still.toString("latin1", at, at + 4))) at += 8 + still.readUInt32LE(at + 4) + (still.readUInt32LE(at + 4) % 2);
      const size = still.readUInt32LE(at + 4);
      const picture = still.subarray(at, at + 8 + size + (size % 2));
      const chunk = (type: string, data: number[]) => [...Buffer.from(type), ...l32(data.length), ...data];
      const frame = chunk("ANMF", [...l24(0), ...l24(0), ...l24(7), ...l24(7), ...l24(100), 0, ...picture]);
      const body = [
        ...Buffer.from("WEBP"),
        ...chunk("VP8X", [2, 0, 0, 0, ...l24(7), ...l24(7)]),
        ...chunk("ANIM", [0, 0, 0, 0, 0, 0]),
        ...frame,
        ...frame,
      ];
      await caretTo(h, 16);
      await pasteFile(h, b64([...Buffer.from("RIFF"), ...l32(body.length), ...body]), "動く.webp");
      const { images } = await outcome(h);
      expect(sniffNoteSourceImage(Uint8Array.from(images[0].bytes))).toBe("image/png");
      expect(await finish(h)).toContain("動く絵ですが、止めた絵で入れました");
    });
  });
});

describe("入れられない所", () => {
  const HEAD = "【タイトル】\n雨の日\n【本文】\n本文の行です。";
  const MEMO = "本文の行です。\n<!-- メモの頭\nメモの中\nメモの尻 -->\n次の行です。";
  test.each([
    ["頭書きの中", HEAD, "雨の日", { titleFrom: 3 }, "頭書きの中"],
    // 囲みのメモ（<!-- -->）は、作品の設定で入れたときだけメモと読む
    ["複数行のメモの中", MEMO, "メモの中", { memo: memoMarkersOf(["slash", "comment"]) }, "メモの中"],
    ["コードの囲みの中", "前\n```\nコード\n```\n後", "コード", {}, "コードの囲みの中"],
  ])("%s では、保存を頼まずに理由を出す", async (_name, text, needle, options, reason) => {
    await withNote(
      text,
      async (h) => {
        if ("memo" in options) {
          await say(h, { type: "update", text, notation: "curly", noteLike: true, memoMarkers: options.memo });
          await h.page.waitForTimeout(100);
        }
        await caretTo(h, text.indexOf(needle) + needle.length);
        await pasteFile(h, TINY_PNG);
        const { images, note } = await outcome(h);
        expect(images).toEqual([]);
        expect(note).toContain(`${reason}には画像を入れられません`);
        expect(await h.doc()).toBe(text);
      },
      options
    );
  });

  test("1行のメモでは、メモを割らずに下の行へ入れる", async () => {
    const text = "本文の行です。\n// メモの行\n次の行です。";
    await withNote(text, async (h) => {
      await caretTo(h, text.indexOf("メモの") + 3);
      await pasteFile(h, TINY_PNG);
      expect((await outcome(h)).images).toHaveLength(1);
      await finish(h);
      expect(await h.doc()).toBe(text.replace("行\n次", "行\n![絵](画像/雨の日-1.png)\n次"));
    });
  });
});

describe("扉絵の窓の Ctrl+V", () => {
  const pressPaste = (h: Harness) =>
    h.view.evaluate(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true }));
      return document.activeElement?.id;
    });

  test("字を打つ欄（雰囲気・連載名・形の選び）にいるときは横取りしない", async () => {
    await withNote(DOC, async (h) => {
      await h.view.locator("#noteCoverOpen").click();
      await h.view.locator("#noteCoverForm").selectOption("series");
      for (const id of ["noteCoverSeries", "noteCoverMood", "noteCoverForm"]) {
        await h.view.locator(`#${id}`).focus();
        expect(await pressPaste(h), id).toBe(id);
      }
    });
  });

  test("ボタンにいるときと、窓の後ろの本文に焦点が残っているときは、扉絵として受ける", async () => {
    await withNote(DOC, async (h) => {
      await caretTo(h, 16);
      await h.view.evaluate(() => {
        const panel = document.getElementById("noteCover");
        if (panel) panel.hidden = false;
      });
      expect(await pressPaste(h)).toBe("notePicBox");
      await pasteFile(h, TINY_PNG, "絵.png", "notePicBox");
      await h.page.waitForTimeout(300);
      expect(await sentTypes(h)).toContain("noteImageCover");
    });
  });
});

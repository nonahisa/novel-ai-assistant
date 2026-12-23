import { describe, expect, test } from "vitest";
import * as nodePath from "node:path";
import {
  nextNoteImageNumber,
  noteBodyImageExtension,
  noteImageAlt,
  noteImageDir,
  noteImageFileName,
  noteImageSrc,
  sniffNoteSourceImage,
} from "../../../src/core/noteImage";
import { sniffNoteCoverMime } from "../../../src/core/noteCover";
import { sniffNoteImageMime } from "../../../src/core/noteEnvelope";
import { parseNoteBlocks } from "../../../src/core/noteMarkdown";
import { resolveNoteImagePath } from "../../../src/core/noteSurface";

/** 原稿（note）へ作者の画像を入れる口の決まり（設計書6.69「画像を入れる口」） */

const HEADS: Record<string, number[]> = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0],
  jpeg: [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0],
  gif87: [...Buffer.from("GIF87a"), 0, 0, 0, 0, 0, 0],
  gif89: [...Buffer.from("GIF89a"), 0, 0, 0, 0, 0, 0],
  webp: [...Buffer.from("RIFF"), 1, 2, 3, 4, ...Buffer.from("WEBP")],
};

describe("種類は中身の頭の印で決める", () => {
  test("封筒の側の見分けと同じ答えになる", () => {
    for (const [name, head] of Object.entries(HEADS)) {
      const bytes = Uint8Array.from(head);
      const mime = sniffNoteSourceImage(bytes);
      expect(mime, name).toBeDefined();
      expect(sniffNoteImageMime(bytes) ?? sniffNoteCoverMime(bytes), name).toBe(mime);
    }
  });

  test.each([
    ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
    ["XML の頭の付いた SVG", Buffer.from('<?xml version="1.0"?><svg/>')],
    ["ただの字", Buffer.from("こんにちは")],
    ["短すぎる", Buffer.from([0x89, 0x50])],
    ["空", Buffer.from([])],
    ["RIFF だが WebP でない", Buffer.from("RIFF0000WAVEfmt ")],
  ])("%s は受けない", (_name, bytes) => {
    expect(sniffNoteSourceImage(Uint8Array.from(bytes))).toBeUndefined();
    expect(noteBodyImageExtension(Uint8Array.from(bytes))).toBeUndefined();
  });

  test("文中に置くのは note へ渡せる3つだけ（WebP は画面が PNG に直してから来る）", () => {
    expect(noteBodyImageExtension(Uint8Array.from(HEADS.png))).toBe(".png");
    expect(noteBodyImageExtension(Uint8Array.from(HEADS.jpeg))).toBe(".jpg");
    expect(noteBodyImageExtension(Uint8Array.from(HEADS.gif89))).toBe(".gif");
    expect(noteBodyImageExtension(Uint8Array.from(HEADS.webp))).toBeUndefined();
  });
});

describe("名前", () => {
  const episode = nodePath.join("作品", "本文", "2026-12-13.md");

  test("いちばん大きい番号の次（抜けた番号・拡張子違いの番号を使い回さない）", () => {
    expect(nextNoteImageNumber(episode, [])).toBe(1);
    expect(nextNoteImageNumber(episode, ["2026-12-13-1.png", "2026-12-13-4.JPG", "2026-12-14-9.png", "絵.png"])).toBe(5);
    expect(nextNoteImageNumber(episode, ["2026-12-13-1-7.png", "2026-12-13-x.png", "2026-12-13.png"])).toBe(1);
  });
});

/** 書いた行が、画像の行として読まれ、保存した場所へ戻ること */
describe("本文に書く行の往復", () => {
  const work = nodePath.resolve("/作品");

  test.each([
    "2026-12-13.md",
    "001_雨の日.md",
    "雨 と　風 (その1).md",
    "100% の力 #3.md",
    "a%20b.md",
    "名前[1]{仮}「あ」.md",
    "it's 'quoted'.md",
    "《傍点》｜縦.md",
  ])("%s", (name) => {
    const episode = nodePath.join(work, "本文", name);
    const fileName = noteImageFileName(episode, 1, ".png");
    const src = noteImageSrc(fileName);
    const line = `![${noteImageAlt("海 (夏) [2].png")}](${src})`;
    const blocks = parseNoteBlocks(`前\n${line}\n後`);
    expect(blocks.filter((block) => block.kind === "image")).toMatchObject([{ src }]);
    expect(resolveNoteImagePath(episode, src, work)).toBe(nodePath.join(noteImageDir(episode), fileName));
  });
});

describe("説明", () => {
  test.each([
    ["夕焼け.jpg", "夕焼け"],
    ["C:\\絵\\海.png", "海"],
    ["a[b](c)\n.png", "a b c"],
    ["image.png", "画像"],
    ["", "画像"],
    [undefined, "画像"],
    ["[].png", "画像"],
  ])("%j → %s", (name, alt) => {
    expect(noteImageAlt(name)).toBe(alt);
  });
  test("長い名前は切る", () => {
    expect(Array.from(noteImageAlt("𠮷".repeat(100) + ".png")).length).toBe(40);
  });
});

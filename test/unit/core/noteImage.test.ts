import { describe, expect, test } from "vitest";
import * as nodePath from "node:path";
import {
  NOTE_IMAGE_LIMITS,
  NOTE_IMAGE_RULES_SOURCE,
  nextNoteImageNumber,
  noteBodyImageExtension,
  noteImageAlt,
  noteImageDir,
  noteImageFileName,
  noteImageNamesIn,
  noteImageRules,
  noteImageSrc,
  sniffNoteSourceImage,
} from "../../../src/core/noteImage";
import { NOTE_COVER_SIZE, sniffNoteCoverMime } from "../../../src/core/noteCover";
import { DRIVE_SIMPLE_UPLOAD_LIMIT } from "../../../src/core/driveApi";
import { findTooLargeForDrive } from "../../../src/core/driveDestination";
import { roundTripsInShiftJis } from "../../../src/core/sjisFallback";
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

  test("本文の行に残っている番号も使ったものとして数える（ファイルを消しても使い回さない）", () => {
    const text = "前\n![海](画像/2026-12-13-3.png)\n![%E7](画像/2026-12-13-%37.jpg)\n文中の ![x](画像/別-9.png) と 100%\n![壊](画像/%.png)";
    expect(noteImageNamesIn(text)).toEqual(["2026-12-13-3.png", "2026-12-13-7.jpg", "別-9.png", "%.png"]);
    expect(nextNoteImageNumber(episode, ["2026-12-13-1.png", ...noteImageNamesIn(text)])).toBe(8);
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

describe("Shift_JIS の原稿", () => {
  test("書けない字は %XX にし、書いた道がそのまま保存した場所へ戻る", () => {
    const work = nodePath.resolve("/作品");
    const episode = nodePath.join(work, "本文", "雨♡の—日 𠮷é.md");
    const fileName = noteImageFileName(episode, 1, ".png");
    const src = noteImageSrc(fileName, roundTripsInShiftJis);
    expect(src).toContain("雨%E2%99%A1の");
    expect(roundTripsInShiftJis(src)).toBe(true);
    expect(parseNoteBlocks(`![絵](${src})`)).toMatchObject([{ kind: "image", src }]);
    expect(resolveNoteImagePath(episode, src, work)).toBe(nodePath.join(noteImageDir(episode), fileName));
  });

  test("説明の書けない字は落とす。何も残らなければ「画像」", () => {
    expect(noteImageAlt("海♡.png", roundTripsInShiftJis)).toBe("海");
    expect(noteImageAlt("♡.png", roundTripsInShiftJis)).toBe("画像");
  });
});

describe("ドライブへ送れる大きさ", () => {
  test("文中に置く画像と扉絵は、1枚で作品の同期を止める大きさにならない", () => {
    const { width, height } = NOTE_COVER_SIZE;
    // 1280×670 の PNG は、縮まらない絵でも1画素4バイト＋行の頭と区切りを越えない
    const cover = Math.ceil((width * 4 + 1) * height * 1.01) + 4096;
    const sizes = new Map([["本文/画像/a.png", NOTE_IMAGE_LIMITS.bodyBytes], ["設定/note扉絵/a.png", cover]]);
    expect(findTooLargeForDrive(sizes, DRIVE_SIMPLE_UPLOAD_LIMIT, () => true)).toEqual([]);
  });
});

describe("待つ間に本文が変わったときの、頼んだ所（notePicMove）", () => {
  const { notePicMove } = noteImageRules();
  /** | の所が、書き換わった本文のどこか */
  const moved = (before: string, after: string) => {
    const at = notePicMove(before.replace("|", ""), after, before.indexOf("|"));
    return at < 0 ? "分からない" : after.slice(0, at) + "|" + after.slice(at);
  };

  test.each([
    ["変わらない", "甲\n乙|\n丙", "甲\n乙\n丙", "甲\n乙|\n丙"],
    ["上に行が増えた", "甲\n乙|\n丙", "新\n甲\n乙\n丙", "新\n甲\n乙|\n丙"],
    ["下に行が増えた", "甲\n乙|\n丙", "甲\n乙\n丙\n新", "甲\n乙|\n丙\n新"],
    ["すぐ下に行が増えた", "甲\n乙|\n丙", "甲\n乙\n新\n丙", "甲\n乙|\n新\n丙"],
    ["上と下が同時に変わった", "甲\n乙|\n丙", "申\n乙\n両", "申\n乙|\n両"],
    ["頼んだ所で打った", "甲\n乙|\n丙", "甲\n乙です\n丙", "甲\n乙です|\n丙"],
    ["頼んだ所で打って改行し、次を打った", "甲\n乙|\n丙", "甲\n乙で\nす\n丙", "甲\n乙で|\nす\n丙"],
    ["頼んだ所で改行した", "甲\n乙|\n丙", "甲\n乙\n\n丙", "甲\n乙|\n\n丙"],
    ["行の途中で打った", "甲\n乙|丁\n丙", "甲\n乙で丁\n丙", "甲\n乙で|丁\n丙"],
    ["手前の字を消した", "甲\n乙丁|\n丙", "甲\n乙\n丙", "甲\n乙|\n丙"],
    ["頼んだ行の終わりが書き換わった", "甲\n乙丁|\n丙", "甲\n戊己庚\n丙", "甲\n戊己庚|\n丙"],
    ["頼んだ所をまたいで変わった", "甲\n乙|丁\n丙", "甲\n戊己庚\n丙", "分からない"],
    ["頼んだ所で打つのと下の行の変わりが、まとめて届いた", "甲\n乙丁|\n丙戊", "甲\n乙丁です\n丙中戊", "甲\n乙丁です|\n丙中戊"],
    ["頼んだ所で打つのと上の行の変わりが、まとめて届いた", "甲\n乙丁|\n丙", "甲上\n乙丁です\n丙", "甲上\n乙丁です|\n丙"],
    ["頼んだ行と隣の行が、まとめて別の字になった", "甲\n乙丁|\n丙戊", "甲\n新しい\n行戊", "分からない"],
    ["頼んだ行が消えた", "甲\n乙|\n丙", "甲\n丙", "分からない"],
    ["いちばん下の頼んだ行が消えた", "甲\n乙|", "甲", "分からない"],
    ["頼んだ行が別の所へ移った", "甲\n乙|\n丙", "乙\n甲\n丙", "乙|\n甲\n丙"],
    ["同じ行が並ぶ所で、どれかが増えた", "甲\n乙|\n乙\n丙", "甲\n乙\n乙\n乙\n丙", "分からない"],
    ["同じ行が並ぶ所で、どれかが消えた", "甲\n乙\n乙|\n丙", "甲\n乙\n丙", "分からない"],
    ["同じ字の続きに同じ字を打った", "甲\n……|\n丙", "甲\n………\n丙", "甲\n………|\n丙"],
    ["本文の頭の空行", "|\n甲", "\n甲乙", "|\n甲乙"],
    ["全部消えた", "甲\n乙|", "", "分からない"],
  ])("%s", (_name, before, after, want) => {
    expect(moved(before, after)).toBe(want);
  });

  test("字がどれも違う本文では、1か所の書き換えのどれでも、頼んだ所を取り違えない（総当たり）", () => {
    const text = "あい\nうえお\n\nかきく\nけ";
    const adds = ["", "新", "新\n", "\n新", "\n", "新規\n行"];
    let wrong = 0;
    let refused = 0;
    let total = 0;
    for (let at = 0; at <= text.length; at++) {
      for (let from = 0; from <= text.length; from++) {
        for (let to = from; to <= text.length; to++) {
          for (const add of adds) {
            const after = text.slice(0, from) + add + text.slice(to);
            const got = notePicMove(text, after, at);
            total += 1;
            if (got < 0) {
              refused += 1;
              // 頼んだ所に触れていない書き換えでは断らない
              if (at < from || at > to) wrong += 1;
              continue;
            }
            // 頼んだ所の前にあった字と後ろにあった字が、入れ替わらない（消えた字は数えない）
            const left = after.slice(0, got);
            const right = after.slice(got);
            const kept = (part: string, side: string) =>
              Array.from(part).every((ch) => ch === "\n" || !after.includes(ch) || side.includes(ch));
            if (!kept(text.slice(0, at), left) || !kept(text.slice(at), right)) wrong += 1;
          }
        }
      }
    }
    expect({ wrong, total: total > 5000 }).toEqual({ wrong: 0, total: true });
    // 断ってよいのは、頼んだ所に触れた書き換えだけ
    expect(refused / total).toBeLessThan(0.35);
  });

  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    expect(NOTE_IMAGE_RULES_SOURCE).not.toContain("`");
    expect(NOTE_IMAGE_RULES_SOURCE).not.toContain("${");
  });
});

/** 絵を広げる前に、頭の情報の縦横と、動く絵かを見る */
describe("絵の頭の情報（notePicHead）", () => {
  const { notePicHead } = noteImageRules();
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => [...u32(data.length), ...Buffer.from(type), ...data, 0, 0, 0, 0];
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = (w: number, h: number) => chunk("IHDR", [...u32(w), ...u32(h), 8, 6, 0, 0, 0]);
  const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  const control = [0x21, 0xf9, 4, 0, 0, 0, 0, 0];
  const gif = (frames: number) => [
    ...Buffer.from("GIF89a"), 10, 0, 7, 0, 0x80, 0, 0, 1, 2, 3, 4, 5, 6,
    ...Array.from({ length: frames }, () => [...control, ...frame]).flat(), 0x3b,
  ];
  const webp = (type: string, data: number[]) => [...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP" + type), 0, 0, 0, 0, ...data];

  test.each([
    ["PNG", [...PNG, ...ihdr(300, 200), ...chunk("IDAT", [1])], { width: 300, height: 200, moving: false }],
    ["広げると巨大な PNG", [...PNG, ...ihdr(100000, 100000)], { width: 100000, height: 100000, moving: false }],
    ["動く PNG", [...PNG, ...ihdr(3, 2), ...chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]), ...chunk("IDAT", [1])], { width: 3, height: 2, moving: true }],
    ["1コマの GIF", gif(1), { width: 10, height: 7, moving: false }],
    ["動く GIF", gif(3), { width: 10, height: 7, moving: true }],
    ["JPEG（縦横の前に別の塊）", [0xff, 0xd8, 0xff, 0xe1, 0, 4, 9, 9, 0xff, 0xc4, 0, 3, 1, 0xff, 0xc2, 0, 11, 8, 1, 0, 2, 0, 3, 0, 0], { width: 512, height: 256, moving: false }],
    ["動く WebP", webp("VP8X", [2, 0, 0, 0, 9, 0, 0, 6, 0, 0]), { width: 10, height: 7, moving: true }],
    ["止まった WebP（VP8）", webp("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 10, 0, 7, 0]), { width: 10, height: 7, moving: false }],
    ["止まった WebP（VP8L）", webp("VP8L", [0x2f, 9, 0x80, 1, 0, 0, 0, 0, 0, 0]), { width: 10, height: 7, moving: false }],
  ])("%s", (_name, bytes, want) => {
    expect(notePicHead(Uint8Array.from(bytes))).toEqual(want);
  });

  test.each([
    ["頭の印だけの PNG", PNG],
    ["縦横が 0 の PNG", [...PNG, ...ihdr(0, 5)]],
    ["途中で切れた JPEG", [0xff, 0xd8, 0xff, 0xe0, 0, 16, 1]],
    ["GIF の頭だけ", [...Buffer.from("GIF89a")]],
    ["空", []],
  ])("%s は読めない", (_name, bytes) => {
    expect(notePicHead(Uint8Array.from(bytes))).toBeNull();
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

import { describe, expect, test } from "vitest";
import { hasMarkerLines } from "../../../src/core/conflictMarkers";
import { keepConflictSide, parseConflicts, resolveConflicts } from "../../../src/core/conflictFile";
import { containsConflictMarkers } from "../../../src/core/mergeGuard";
import { hasConflictMarkers } from "../../../src/core/textDecode";

/** 名前の変更が絡むと、git は印を7文字より長く書き、札を「版:道」にする（2026-12-25） */
const mark = (symbol: string, size: number, label = ""): string => symbol.repeat(size) + (label ? ` ${label}` : "");
const marked = (size: number): string =>
  [
    "前",
    mark("<", size, "HEAD:本文/第1話 手元.txt"),
    "手元",
    mark("=", size),
    "もう1台",
    mark(">", size, "0123abc:本文/第1話.txt"),
    "後",
    "",
  ].join("\n");
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (one: Uint8Array | undefined): string | undefined => one && new TextDecoder().decode(one);

describe.each([7, 8, 9, 10])("%s文字の印", (size) => {
  test("見つけて、選んだ側だけを残せる", () => {
    const source = marked(size);
    expect(hasMarkerLines(source)).toBe(true);
    expect(containsConflictMarkers(source)).toBe(true);
    expect(hasConflictMarkers(source)).toBe(true);
    expect(parseConflicts(source).hunks).toHaveLength(1);
    expect(resolveConflicts(source, "ours")).toBe("前\n手元\n後\n");
    expect(text(keepConflictSide(bytes(source), "theirs"))).toBe("前\nもう1台\n後\n");
  });
});

test("git が退避を戻したときの、空白の入った札も見つける", () => {
  const source = `前\n${mark("<", 8, "Updated upstream:本文/第1話_新.txt")}\n新\n${mark("=", 8)}\n手\n${mark(">", 8, "Stashed changes:本文/第1話_手.txt")}\n後\n`;
  expect(hasMarkerLines(source)).toBe(true);
  expect(resolveConflicts(source, "theirs")).toBe("前\n手\n後\n");
});

describe("作者の字を印と読まない", () => {
  test.each([
    mark("<", 8),
    `${mark("<", 9)} 場面の区切り ${mark(">", 9)}`,
    mark(">", 8, "次の章へ"),
    mark("=", 8),
    mark("=", 20),
  ])("%s", (line) => {
    const source = `前\n${line}\n後\n`;
    expect(hasMarkerLines(source)).toBe(false);
    expect(containsConflictMarkers(source)).toBe(false);
    expect(parseConflicts(source)).toEqual({ hunks: [], malformed: false });
    expect(keepConflictSide(bytes(source), "ours")).toBeUndefined();
  });

  test("長い印の中の「=======」は、作者の行として残す", () => {
    const source = marked(8).replace("手元\n", "手元\n=======\n続き\n");
    expect(resolveConflicts(source, "ours")).toBe("前\n手元\n=======\n続き\n後\n");
    expect(text(keepConflictSide(bytes(source), "ours"))).toBe("前\n手元\n=======\n続き\n後\n");
  });
});

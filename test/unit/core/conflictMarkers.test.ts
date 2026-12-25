import { describe, expect, test } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { parseConflicts, resolveConflicts } from "../../../src/core/conflictFile";
import { hasConflictMarkers, hasMarkerLines, readStartMarker } from "../../../src/core/conflictMarkers";

const mark = (symbol: string, size: number, label = ""): string => symbol.repeat(size) + (label ? ` ${label}` : "");
const conflicted = (size: number, start: string, end: string, base = false): string =>
  ["前", mark("<", size, start), "手元", ...(base ? [mark("|", size, "0123abc"), "もと"] : []), mark("=", size), "もう1台", mark(">", size, end), "後", ""].join("\n");

describe("git の書く印は、長さが変わっても見つけ、選んだ側だけをきれいに残す", () => {
  test.each([
    ["ふつうの印", 7, "HEAD", "origin/main"],
    ["名前の変更が絡んだ印", 8, "HEAD:本文/第1話 手元.txt", "0123abc:本文/第1話.txt"],
    ["長さを変えてある置き場（.gitattributes）", 12, "HEAD", "origin/main"],
    ["付け替え（rebase）の途中", 8, "HEAD:本文/第1話.txt", "0123abc (第1話の題を変えた):本文/第1話 新.txt"],
    ["退避を戻したとき", 8, "Updated upstream:本文/第1話.txt", "Stashed changes:本文/第1話.txt"],
  ])("%s", (_label, size, start, end) => {
    for (const base of [false, true]) {
      for (const eol of ["\n", "\r\n"]) {
        const source = conflicted(size, start, end, base);
        expect(hasConflictMarkers(source.replace(/\n/g, eol))).toBe(true);
        expect(hasMarkerLines(source.replace(/\n/g, eol))).toBe(true);
      }
      const source = conflicted(size, start, end, base);
      expect(parseConflicts(source).hunks).toHaveLength(1);
      expect(resolveConflicts(source, "ours")).toBe("前\n手元\n後\n");
      expect(resolveConflicts(source, "theirs")).toBe("前\nもう1台\n後\n");
    }
  });
});

describe("場面の区切りなど、作者の書く線では止まらない", () => {
  test.each([
    "==========",
    "======",
    "========",
    "<<<",
    "<<<<<<<<<<",
    ">>>>>>>>",
    "||||",
    "|||||||",
    "||||||||||",
    ">>>>>>>> 次の章へ",
    ">>>>>>>> 場面:夜",
    "<<<<<<<< 場面:夜",
    ">>>>>>>>>>>> 時刻:12",
    ">>>>>>>>>>>> 12:30",
    ">>>>>>>> From:佐藤",
    "<<<<<<<<<< 回想 >>>>>>>>>>",
    "＝＝＝＝＝＝＝",
    "＜＜＜＜＜＜＜ HEAD",
  ])("%s", (line) => {
    const source = `前\n${line}\n後\n`;
    expect(hasConflictMarkers(source)).toBe(false);
    expect(hasConflictMarkers(source.replace(/\n/g, "\r\n"))).toBe(false);
    expect(hasMarkerLines(source)).toBe(false);
    expect(readStartMarker(line)).toBeUndefined();
    expect(parseConflicts(source)).toEqual({ hunks: [], malformed: false });
  });
});

test("本文の印を見分ける式を、ほかのファイルに写さない", () => {
  const copies = globSync("src/**/*.ts")
    .map((file) => file.split("\\").join("/"))
    .filter((file) => file !== "src/core/conflictMarkers.ts")
    .filter((file) => /[<>]\{7|"[^"\n]*\^(?:<{7}|>{7})/.test(readFileSync(file, "utf8")));
  expect(copies).toEqual([]);
});

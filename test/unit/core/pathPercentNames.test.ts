import { describe, expect, test, vi } from "vitest";

/**
 * 名前に「%41」「50%20代」のような並びがある話を、別の話と取り違えない（2026-12-26。ブラウザ版だけで起きた）。
 *
 * ブラウザ版の場所には、VS Code が符号にした形（開いた本文の場所）と、名前をそのままつないだ形
 * （フォルダーの一覧から作った場所）の2つがある。後ろを「符号」と読むと、「%41.txt」が「A.txt」になる。
 *
 * VS Code の `Uri` は試験に無いので、読む側を写す：道の符号を解き、解けない並びは字のまま残す
 */
const opened = vi.hoisted(() => {
  const decode = (text: string): string =>
    text.replace(/(%[0-9A-Fa-f]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  return { decode, uri: (path: string, scheme: string) => ({ scheme, path, fsPath: path }) };
});
vi.mock("vscode", () => ({
  Uri: {
    parse: (value: string) => opened.uri(opened.decode(value.replace(/^[a-z-]+:\/\/[^/]*/, "")), "vscode-vfs"),
    file: (value: string) => opened.uri(value, "file"),
  },
}));

import { toUri } from "../../../src/core/paths";
import { decodeUriEscapes, isSamePath, join, pathKeyForComparison } from "../../../src/core/pathText";

const WORK = "vscode-vfs://github/o/r/作品";
/** VS Code が同じ話を開いたときに返す場所（本物の `Uri.toString()` の答えを写したもの） */
const ENCODED_WORK = "vscode-vfs://github/o/r/%E4%BD%9C%E5%93%81";
const NAMES: Array<[name: string, encoded: string]> = [
  ["%41.txt", "%2541.txt"],
  ["50%20代.txt", "50%2520%E4%BB%A3.txt"],
  ["100%.txt", "100%25.txt"],
  // 丸括弧や ! は、JavaScript の符号化では残るが、VS Code は符号にする
  ["第1話(改)!.txt", "%E7%AC%AC1%E8%A9%B1%28%E6%94%B9%29%21.txt"],
  ["灯台.txt", "%E7%81%AF%E5%8F%B0.txt"],
];

describe("ブラウザ版：符号に見える並びのある名前", () => {
  test.each(NAMES)("%s を、その名前のまま開く。別の名前の話を開かない", (name, encoded) => {
    expect(toUri(join(WORK, name)).path).toBe(`/o/r/作品/${name}`);
    expect(toUri(join(ENCODED_WORK, name)).path).toBe(`/o/r/作品/${name}`);
    expect(toUri(`${ENCODED_WORK}/${encoded}`).path).toBe(`/o/r/作品/${name}`);
  });

  test.each(NAMES)("%s は、VS Code が返す場所と同じ場所", (name, encoded) => {
    expect(isSamePath(join(WORK, name), `${ENCODED_WORK}/${encoded}`)).toBe(true);
    expect(decodeUriEscapes(`${ENCODED_WORK}/${encoded}`)).toBe(`${WORK}/${name}`);
    expect(decodeUriEscapes(join(WORK, name))).toBe(`${WORK}/${name}`);
  });

  test("%41.txt と A.txt、50%20代.txt と 50 代.txt は、別の話", () => {
    expect(isSamePath(join(WORK, "%41.txt"), join(WORK, "A.txt"))).toBe(false);
    expect(isSamePath(join(WORK, "50%20代.txt"), join(WORK, "50 代.txt"))).toBe(false);
  });
});

test("手元の VS Code の道は、何も変えない", () => {
  for (const location of ["C:\\小説\\%41.txt", "C:\\小説\\50%20代.txt", "/home/a/100%25.txt"]) {
    expect(decodeUriEscapes(location)).toBe(location);
    expect(toUri(location)).toMatchObject({ scheme: "file", path: location });
  }
  expect(pathKeyForComparison("/home/a/%41.txt")).not.toBe(pathKeyForComparison("/home/a/A.txt"));
});

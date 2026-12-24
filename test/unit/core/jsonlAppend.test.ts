import { describe, expect, test } from "vitest";
import { appendJsonlBytes, jsonlText } from "../../../src/core/jsonlAppend";

/**
 * 1行1件の台帳へ足す中身（1.14.6。提案・鍵・編集履歴の書く口が共通で通す純粋な部分）。
 * `vscode` を読まずに import できる（モバイル版が取り込める）ことの確かめも兼ねる。
 */
describe("台帳へ足す中身", () => {
  test("1件ずつ JSON にし、どの行も改行で終える", () => {
    expect(jsonlText([{ a: 1 }, { b: "字" }])).toBe('{"a":1}\n{"b":"字"}\n');
  });

  test("0件なら何も足さない（空行を作らない）", () => {
    expect(jsonlText([])).toBe("");
    const existing = new TextEncoder().encode('{"a":1}\n');
    expect(appendJsonlBytes(existing, [])).toEqual(existing);
  });

  test("今ある中身はバイトのまま残し、うしろへつなぐ（BOM も落とさない）", () => {
    const existing = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('{"a":1}\n')]);
    const merged = appendJsonlBytes(existing, [{ b: 2 }]);
    expect([...merged.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(merged)).toBe('﻿{"a":1}\n{"b":2}\n');
  });

  test("今ある中身が行の途中で切れていたら、改行から始める（切れた行は消さない）", () => {
    const torn = new TextEncoder().encode('{"a":1}\n{"b":"途中').slice(0, -1);
    const merged = appendJsonlBytes(torn, [{ c: 3 }]);
    expect(merged.slice(0, torn.length)).toEqual(torn);
    expect(new TextDecoder().decode(merged.slice(torn.length))).toBe('\n{"c":3}\n');
  });

  test("足すものが無ければ、切れていても触らない", () => {
    const torn = new TextEncoder().encode('{"a":1');
    expect(appendJsonlBytes(torn, [])).toEqual(torn);
  });

  test("まだ何も無い台帳へ足す", () => {
    expect(new TextDecoder().decode(appendJsonlBytes(new Uint8Array(), [{ a: 1 }]))).toBe('{"a":1}\n');
  });
});

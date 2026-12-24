import { describe, expect, test } from "vitest";
import { jsonStringTokens } from "../../../src/core/jsonStringTokens";

describe("JSON の中の文字列の置き場所", () => {
  test("値と鍵を、根からの道と位置つきで並べる", () => {
    const text = '{ "a": [1.0, "x\\"y", {"b": "\\u7532"}], "c": null, "d": {}, "e": [] }';
    const tokens = jsonStringTokens(text);
    expect(tokens.map((token) => [token.role, token.path, token.value])).toEqual([
      ["key", ["a"], "a"],
      ["value", ["a", 1], 'x"y'],
      ["key", ["a", 2, "b"], "b"],
      ["value", ["a", 2, "b"], "甲"],
      ["key", ["c"], "c"],
      ["key", ["d"], "d"],
      ["key", ["e"], "e"],
    ]);
    for (const token of tokens) {
      expect(JSON.parse(text.slice(token.start, token.end))).toBe(token.value);
    }
  });

  test("先頭の BOM と CRLF があっても、位置は元のテキストのまま", () => {
    const text = `${String.fromCharCode(0xfeff)}{\r\n  "id": "char_001"\r\n}\r\n`;
    const [, value] = jsonStringTokens(text);
    expect(text.slice(value.start, value.end)).toBe('"char_001"');
  });
});

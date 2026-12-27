import { describe, expect, test } from "vitest";
import { noteAssetRefusal, noteImageAddresses, readNoteImageSources, withNoteImageSources } from "../../../src/core/noteImageLinks";

/** 取り込んだ note の記事の画像の、アドレスと手元の道の置き換え（設計書6.121） */

const A = "https://assets.st-note.com/a.png?width=800&b=1";
const B = "https://assets.st-note.com/b.png";

describe("読みに行ってよい相手", () => {
  test.each([A, B, "https://ASSETS.st-note.com/x.png", "https://assets.st-note.com:443/x.png"])("%s は読む", (url) => {
    expect(noteAssetRefusal(url)).toBeUndefined();
  });

  test.each([
    "http://assets.st-note.com/a.png",
    "https://st-note.com/a.png",
    "https://x.assets.st-note.com/a.png",
    "https://assets.st-note.com.example.com/a.png",
    "https://assets.st-note.com./a.png",
    "https://assets.st-note.com@example.com/a.png",
    "https://user@assets.st-note.com/a.png",
    "https://assets.st-note.com:8443/a.png",
    "data:image/png;base64,AAAA",
    "画像/a.png",
    "",
  ])("%s は読まない", (url) => {
    expect(noteAssetRefusal(url)).toBeTruthy();
  });
});

describe("本文の画像の行", () => {
  test("画像だけの行だけを替え、改行コード・説明・前後の空白・ほかの字は変えない", () => {
    const text = `# 題\r\n\r\n![猫](${A})\r\n  ![](${B})  \r\n文の中の ![](${A}) と [${A}](${A})\r\n${A}\r\n`;
    const sources = new Map([[A, "画像/題-1.png"], [B, "画像/題-2.png"]]);
    expect(withNoteImageSources(text, sources)).toBe(
      `# 題\r\n\r\n![猫](画像/題-1.png)\r\n  ![](画像/題-2.png)  \r\n文の中の ![](${A}) と [${A}](${A})\r\n${A}\r\n`
    );
  });

  test("コードの囲みの中は、書いてある字のまま（囲みの長さと記号も見る）", () => {
    const text = ["````", "```", `![](${A})`, "````", `![](${A})`, "~~~", `![](${A})`].join("\n");
    expect(withNoteImageSources(text, new Map([[A, "画像/a.png"]]))).toBe(
      ["````", "```", `![](${A})`, "````", "![](画像/a.png)", "~~~", `![](${A})`].join("\n")
    );
  });

  test("アドレスを、出てきた順に1つずつ数える。手元の道は数えない", () => {
    expect(noteImageAddresses(`![](${B})\n![](画像/a.png)\n![](${A})\n![](${B})\n文 ![](https://example.com/x.png)`)).toEqual([B, A]);
  });
});

test("控えの組は、使ってよい形のものだけを読む", () => {
  const good = { url: A, src: "画像/題-1.png" };
  const map = readNoteImageSources([
    good,
    { url: B, src: "../ほか/a.png" },
    { url: B, src: "画像/../../a.png" },
    { url: B, src: "画像/a) b.png" },
    { url: B, src: "画像/a\n=======" },
    { url: "画像/a.png", src: "画像/b.png" },
    { url: B },
    null,
    "字",
  ]);
  expect([...map]).toEqual([[A, "画像/題-1.png"]]);
  expect(readNoteImageSources({ url: A }).size).toBe(0);
  expect(readNoteImageSources(undefined).size).toBe(0);
});

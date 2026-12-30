import { describe, expect, test } from "vitest";
import { noteLinkGaps, withEmbedLinks, withoutNoteToc } from "../../../src/core/noteLinkGaps";

/** note の目次を外す・埋め込みリンクを戻す（D0189。設計書6.121）。文はどれも架空 */

const NOTE = "https://note.com/sample_writer/n/n1a2b3c4d5e6f";
const CARD = "[**春の駅** 雨の日の話です。 rawi.example](https://rawi.example/a)";
const POST = "> 雨の日の駅。 [pic.twitter.com/aaa](https://t.co/aaa)\n> \n> — 見本 (@sample_x) [July 11, 2026](https://twitter.com/sample_x/status/1234567890123456789?ref_src=twsrc)";

describe("目次", () => {
  test("項目がどれも後ろの見出しと同じなら外す", () => {
    expect(withoutNoteToc("前の文。\n\n## 目次\n\n1. 朝\n2. **夜**\n\n## 朝\n\n字\n\n### 夜\n\n字")).toBe("前の文。\n\n## 朝\n\n字\n\n### 夜\n\n字");
  });

  test("作者が書いた目次・「目次」という題の節は残す", () => {
    for (const text of [
      "## 目次\n\n1. 朝の話（あとで書く）\n\n## 朝\n\n字",
      "## 目次\n\n目次の作り方の話。\n\n## 朝",
      "## 目次\n\n## 朝",
      "## 目次\n\n1. [朝](https://note.com/a/n/n1)\n\n## 朝\n\n字",
      "```\n## 目次\n\n1. 朝\n```\n\n## 朝",
      "字だけ",
    ]) expect(withoutNoteToc(text)).toBe(text);
  });
});

describe("字に化けた埋め込み", () => {
  test("カードはアドレスの行へ戻る。照らす相手が無いので、X の投稿の引用は変えない", () => {
    expect(withEmbedLinks(`前。\n\n${CARD}\n\n${POST}\n\n後。`)).toBe(`前。\n\nhttps://rawi.example/a\n\n${POST}\n\n後。`);
  });

  test("作者の太字のリンク・ふつうの引用・コードの中は変えない", () => {
    for (const text of ["[**こちら**から読めます](https://rawi.example/a)", "> 引用の文\n> — 見本", "```\n" + CARD + "\n```", "~~~\n```\n" + CARD + "\n~~~",
      "[**前の話** rawi.example](https://rawi.example/1)｜作者の字｜[**次の話** rawi.example](https://rawi.example/2)"]) {
      expect(withEmbedLinks(text)).toBe(text);
    }
  });
});

describe("手元の本文へ戻す", () => {
  test("抜けたリンクは、前の行と同じ所へ足す。ほかの字は変わらない", () => {
    const gaps = noteLinkGaps("# 題\n\n前の段落。\n\n手元で足した文。\n", `前の段落。\n\n${NOTE}\n\n後の段落。`);
    expect(gaps).toEqual({ text: `# 題\n\n前の段落。\n\n${NOTE}\n\n手元で足した文。\n`, added: [NOTE], restored: [], replaced: [], unplaced: [] });
  });

  test("前の行が手元に無ければ、後ろの行の前へ", () => {
    expect(noteLinkGaps("書き直した段落。\n後の段落。", `前の段落。\n\n${NOTE}\n\n後の段落。`).text).toBe(`書き直した段落。\n\n${NOTE}\n\n後の段落。`);
  });

  test("前も後ろも無い・同じ行が2つあるなら、足さずに言う", () => {
    for (const local of ["まるで違う文。", "前の段落。\n\n字\n\n前の段落。"]) {
      expect(noteLinkGaps(local, `前の段落。\n\n${NOTE}`)).toEqual({ text: local, added: [], restored: [], replaced: [], unplaced: [NOTE] });
    }
  });

  test("字に化けた埋め込みは、二重に足さず、エクスポートのアドレスに替える", () => {
    const post = "https://twitter.com/sample_x/status/1234567890123456789?s=20";
    const goods = "https://www.amazon.co.jp/%E9%9B%A8/dp/B0ABCDEFGH";
    const local = `前。\n\n${POST}\n\n[**雨の本** www.amazon.co.jp 1,320円](https://www.amazon.co.jp/dp/B0ABCDEFGH?tag=note-22)\n\n後。`;
    const gaps = noteLinkGaps(local, `前。\n\n${post}\n\n${goods}\n\n後。`);
    expect(gaps).toEqual({ text: `前。\n\n${post}\n\n${goods}\n\n後。`, added: [], restored: [post, goods], replaced: ["雨の日の駅。pic.twitter.com/aaa —見本(@sample_x)July11,2026", "雨の本www.amazon.co.jp1,320円"], unplaced: [] });
  });

  describe("作者が書いた字は消さない", () => {
    const post = "https://twitter.com/sample_x/status/1234567890123456789";
    test("手元とエクスポートが同じなら、カードや引用と同じ物のリンクが別に在っても変えない", () => {
      for (const text of [`前。\n\n${POST}\n\n中。\n\n${post}\n\n後。`, `前。\n\n${CARD}\n\n中。\n\nhttps://rawi.example/a`]) {
        expect(noteLinkGaps(text, text).text).toBe(text);
      }
    });

    test("作者の引用が投稿の引用に続いている・入れ子になっている形は変えない", () => {
      for (const head of ["> 作者の引用。\n> \n", "> > 入れ子の引用。\n"]) {
        const { text } = noteLinkGaps(`前。\n\n${head}${POST}\n\n後。`, `前。\n\n${post}\n\n後。`);
        expect(text).toContain(head + POST);
      }
    });

    test("同じ字の行がエクスポートにも在れば、作者の字とみなす", () => {
      const { text } = noteLinkGaps(`前。\n\n${POST}\n\n後。`, `前。\n\n> 雨の日の駅。 pic.twitter.com/aaa\n\n${post}\n\n後。`);
      expect(text).toContain(POST);
    });
  });

  test("エクスポートに無いカードは、手元のまま残す（D0189）", () => {
    expect(noteLinkGaps(`前。\n\n${CARD}`, "前。").text).toBe(`前。\n\n${CARD}`);
  });

  test("同じリンクが2か所に在る記事は、抜けた1か所だけを足す", () => {
    const arrived = `頭。\n\n${NOTE}\n\n中。\n\n${NOTE}\n\n尾。`;
    expect(noteLinkGaps(`頭。\n\n${NOTE}\n\n中。\n\n尾。`, arrived).text).toBe(arrived);
    expect(noteLinkGaps(`頭。\n\n中。\n\n${NOTE}\n\n尾。`, arrived).text).toBe(arrived);
  });

  test("続いて並ぶリンクは、順のまま入る。もう一度かけても変わらない", () => {
    const arrived = `頭。\n\n${NOTE}\n\nhttps://rawi.example/b\n\nhttps://rawi.example/c\n\n尾。`;
    for (const local of ["頭。\n\n尾。", "頭。\n\nhttps://rawi.example/b\n\n尾。", "頭。\n尾。"]) {
      const { text } = noteLinkGaps(local, arrived);
      expect(text).toBe(arrived);
      expect(noteLinkGaps(text, arrived).text).toBe(text);
    }
  });
});

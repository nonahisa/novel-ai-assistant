import { describe, expect, test } from "vitest";
import { lineWord, relationKind, shortWord } from "../../../src/core/relationLine";
import type { RelationEdge, RelationLabel } from "../../../src/core/relationGraph";

/** 線の種類と、線の上に出す1語（作者の答え 2026-12-29、D0174・D0175。設計書6.38.3） */

function edge(labels: Array<[from: string, kind: RelationLabel["kind"], text: string, firstChapter?: number]>): RelationEdge {
  return {
    a: "a",
    b: "b",
    weight: labels.length,
    labels: labels.map(([from, kind, text, firstChapter]) => ({
      from,
      to: from === "a" ? "b" : "a",
      kind,
      text,
      firstChapter: firstChapter ?? null,
    })),
  };
}

describe("線の種類", () => {
  test.each([
    ["family", ["父", "義母", "双子の妹", "元婚約者", "亡き妻", "義理の息子", "父（故人）", "将来の伴侶"]],
    ["mentor", ["師匠", "術を教わった師", "高弟", "教え子", "家庭教師", "かつての師匠"]],
    ["fellow", ["友人", "クラスメイト（いじめっ子）", "直属の上司", "メイド", "主従関係", "かつての部下"]],
    ["other", ["敵対", "担当医師", "旧部下の娘", "命の恩人", "", "前世の自分"]],
  ] as const)("%s", (kind, words) => {
    for (const word of words) expect(relationKind(word), word).toBe(kind);
  });
});

describe("線の上に出す形", () => {
  test("言い添えを外し、長い語は8字までに切る", () => {
    expect(shortWord("友人。庇って死んだ")).toBe("友人");
    expect(shortWord("同一人物（転生後）")).toBe("同一人物");
    expect(shortWord("（過去の）友人")).toBe("友人");
    expect(shortWord("（間接的な関わり）")).toBe("間接的な関わり");
    expect(shortWord("電気について教えを受けている相手")).toBe("電気について教…");
  });
});

describe("1語の選び方", () => {
  test("相手の性別と合わない続柄は、線に出さない", () => {
    const both = edge([["a", "relation", "兄", 8], ["a", "relation", "妹", 1]]);
    expect(lineWord(both, "a", (id) => (id === "b" ? "女性" : null))?.text).toBe("妹");
    expect(lineWord(both, "a")?.text).toBe("兄");
  });

  test("続柄を先に、同じ種類なら短いものを出す", () => {
    expect(lineWord(edge([["a", "relation", "上司"], ["a", "relation", "父"], ["a", "relation", "師匠"]]), "a")).toEqual({
      text: "父",
      kind: "family",
    });
    expect(lineWord(edge([["a", "relation", "直属の上司"], ["a", "relation", "同僚"]]), "a")?.text).toBe("同僚");
  });

  test("中心から見た関係を先に、無ければ相手から見た関係に「←」を付ける", () => {
    const both = edge([["b", "relation", "弟子"], ["a", "relation", "知人"]]);
    expect(lineWord(both, "a")?.text).toBe("知人");
    expect(lineWord(both, "b")?.text).toBe("弟子");
    expect(lineWord(edge([["b", "relation", "弟子"]]), "a")).toEqual({ text: "←弟子", kind: "mentor" });
  });

  test("関係が無ければ呼び方を『』で出す。何も無ければ出さない", () => {
    expect(lineWord(edge([["a", "address", "先生"]]), "a")).toEqual({ text: "『先生』", kind: "other" });
    expect(lineWord(edge([["b", "address", "先生"]]), "a")?.text).toBe("←『先生』");
    expect(lineWord(edge([]), "a")).toBeNull();
  });
});

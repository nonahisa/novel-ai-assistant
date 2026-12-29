import { describe, expect, test } from "vitest";
import { pickRelation } from "../../../src/core/relationLine";
import {
  describeRelationHistory,
  relationKeyOf,
  relationLines,
  summarizeRelations,
} from "../../../src/core/relationHistory";

/** 同じ相手への関係を1つに選び、残りを話の順に並べる（作者の答え 2026-12-29、D0176。設計書6.38.7） */

const pick = (...entries: Array<string | [string, number]>): string | undefined =>
  pickRelation(
    entries.map((entry) =>
      typeof entry === "string" ? { text: entry, firstChapter: null } : { text: entry[0], firstChapter: entry[1] }
    )
  )?.text;

describe("いまの関係を1つ選ぶ", () => {
  test("家族 → 恋人 → 師弟 → 仲間 → そのほか", () => {
    expect(pick("命の恩人", "家庭教師", "婚約者")).toBe("婚約者");
    expect(pick("教師", "患者", "恋人", "上司")).toBe("恋人");
    expect(pick("命の恩人", "同僚", "弟子")).toBe("弟子");
  });

  test("同じ種類なら、始まった話の新しいほう", () => {
    expect(pick(["婚約者", 3], ["妻", 40])).toBe("妻");
    expect(pick(["部下", 20], ["同僚", 2])).toBe("部下");
  });

  test("親と子の取り違えが1件まじっても、数の多い立場を採る", () => {
    expect(pick(["義母", 1], ["母", 3], ["生母", 9], ["息子", 30])).toBe("生母");
    expect(pick(["息子", 1], ["息子（跡取り）", 4], ["父", 50])).toBe("息子（跡取り）");
  });

  test("「親族」のような広い言葉より、はっきりした間柄を先に", () => {
    expect(pick(["師匠", 2], ["親族", 9])).toBe("師匠");
    expect(pick("孫", "親族")).toBe("孫");
  });

  test("1つならそのまま。無ければ null", () => {
    expect(pick("敵対")).toBe("敵対");
    expect(pickRelation([])).toBeNull();
  });
});

describe("相手の性別と合わない続柄は選ばない（向きを逆に読んだ関係。2026-12-30）", () => {
  const people = [
    { id: "s", name: "見本 妹子", aliases: ["妹様"], gender: "女" },
    { id: "m", name: "見本 義母", aliases: [], gender: "女性" },
    { id: "t", name: "見本 転子", aliases: [], gender: "女性", changes: [
      { field: "gender", value: "男性", chapters: [1, 2] }, { field: "gender", value: "女性", chapters: [3, 4, 5] },
    ] },
  ];
  const main = (name: string, ...entries: Array<[string, number]>): string =>
    summarizeRelations(
      entries.map(([relation, firstChapter]) => ({ name, relation, firstChapter })),
      relationKeyOf(people)
    )[0].main.text;

  test("妹への関係に「兄」が混ざっても、妹を採る", () => {
    expect(main("妹様", ["妹", 1], ["兄", 2], ["兄", 8])).toBe("妹");
    expect(main("見本 義母", ["息子", 5], ["義母", 8])).toBe("義母");
  });

  test("合わないものしか無ければそのまま。消しもしない", () => {
    expect(main("妹様", ["兄", 2])).toBe("兄");
    const [entry] = summarizeRelations(
      [{ name: "妹様", relation: "妹", firstChapter: 1 }, { name: "妹様", relation: "兄", firstChapter: 2 }],
      relationKeyOf(people)
    );
    expect(describeRelationHistory(entry.others)).toBe("第2話 兄");
  });

  test("性別が作中で変わった人と、性別の決まらない語は、今までどおり", () => {
    expect(main("見本 転子", ["兄", 9], ["姉", 1])).toBe("兄");
    for (const word of ["師弟", "兄弟", "弟子", "夫人"]) {
      expect(pickRelation([{ text: word, firstChapter: 1 }, { text: "知人", firstChapter: 9 }], "女性")?.text, word).toBe(word);
    }
  });
});

describe("相手ごとにまとめる", () => {
  const people = [
    { id: "a", name: "見本 花子", aliases: ["花子先生"] },
    { id: "b", name: "見本 太郎", aliases: ["若"] },
    { id: "c", name: "別の若者", aliases: ["若"] },
  ];

  test("別名を1人に寄せ、残りは話の順。話の分からないものは先頭", () => {
    const [only] = summarizeRelations(
      [
        { name: "花子先生", relation: "婚約者", firstChapter: 12 },
        { name: "見本花子", relation: "命の恩人", firstChapter: 6 },
        { name: "花子先生", relation: "家庭教師", firstChapter: 1 },
        { name: "花子先生", relation: "古い知り合い" },
      ],
      relationKeyOf(people)
    );
    expect(only.main.text).toBe("婚約者");
    expect(describeRelationHistory(only.others)).toBe("古い知り合い → 第1話 家庭教師 → 第6話 命の恩人");
  });

  test("2人に当たる名前は、どちらにも寄せない", () => {
    const key = relationKeyOf(people);
    expect(key("若")).toBeNull();
    expect(
      summarizeRelations(
        [
          { name: "若", relation: "主君" },
          { name: "見本 太郎", relation: "友人" },
        ],
        key
      )
    ).toHaveLength(2);
  });

  test("言い添えだけの違いは、移り変わりに数えない", () => {
    expect(
      relationLines(
        [
          { name: "太郎", relation: "息子", firstChapter: 1 },
          { name: "太郎", relation: "息子（跡取り）", firstChapter: 5 },
        ],
        () => null
      ).history
    ).toBe("");
  });

  test("渡した記録を書き換えない", () => {
    const relations = [
      { name: "太郎", relation: "部下", firstChapter: 9 },
      { name: "太郎", relation: "同僚", firstChapter: 1 },
    ];
    const before = structuredClone(relations);
    summarizeRelations(relations);
    expect(relations).toEqual(before);
  });
});

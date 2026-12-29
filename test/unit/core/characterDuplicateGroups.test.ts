import { describe, expect, test } from "vitest";
import { findDuplicateGroups } from "../../../src/core/characterDuplicateGroups";
import { findMergeCandidates } from "../../../src/core/characterMerge";
import { emptyCharacter, type Character } from "../../../src/models/character";

/** 同じ人が別々に登録された人物を、1まとまりで見つける（D0166。設計書6.5.4） */

type Relation = [name: string, relation: string, chapter?: number];

function person(
  id: string,
  name: string,
  overrides: Omit<Partial<Character>, "relations"> & { relations?: Relation[] } = {}
): Character {
  const { relations = [], ...rest } = overrides;
  return {
    ...emptyCharacter(id, name),
    ...rest,
    relations: relations.map(([to, relation, firstChapter]) => ({
      name: to,
      relation,
      ...(firstChapter ? { firstChapter } : {}),
    })),
  };
}

const namesOf = (characters: Character[]) =>
  findDuplicateGroups(characters).map((group) =>
    group.ids.map((id) => characters.find((one) => one.id === id)?.name)
  );

/** 実の父・養父・継父・妻の父・妻の養父が全員いる作品（作者の問い「混ざらないか」 2026-12-29） */
function fathers(): Character[] {
  return [
    person("c1", "蒼真", {
      gender: "男性",
      relations: [
        ["鷹臣", "実父"],
        ["源蔵", "養父"],
        ["兵吾", "継父"],
        ["清秋", "妻の父"],
        ["宗玄", "義父"],
        ["小雪", "妻"],
      ],
    }),
    person("c2", "鷹臣", { gender: "男性" }),
    person("c3", "源蔵", { gender: "男性" }),
    person("c4", "兵吾", { gender: "男性" }),
    person("c5", "清秋", { gender: "男性" }),
    person("c6", "宗玄", { gender: "男性" }),
    person("c7", "小雪", { gender: "女性", relations: [["清秋", "父"], ["宗玄", "養父"]] }),
  ];
}

describe("続柄の手がかり", () => {
  test("実の父・養父・継父・妻の父・妻の養父は、どれも組にしない", () => {
    expect(namesOf(fathers())).toEqual([]);
  });

  test("同じ人の父が2件なら、同じ人かと訊く。根拠の話も出す", () => {
    const groups = findDuplicateGroups([
      person("c1", "蒼真", { relations: [["鷹臣", "父", 2], ["父上", "父", 7]] }),
      person("c2", "鷹臣", { gender: "男性" }),
      person("c3", "父上", { gender: "男性", appearedChapters: [1, 2, 3] }),
    ]);
    expect(groups).toEqual([
      {
        ids: ["c2", "c3"],
        // 話数が多くても、呼び方の名前より人の名前を勧める
        keepId: "c2",
        clues: [{ ids: ["c2", "c3"], text: "どちらも蒼真の父（第2話・第7話）" }],
      },
    ]);
  });

  test("ただの「父」が2件でも、養父もいれば決めない", () => {
    const people = [
      person("c1", "蒼真", {
        relations: [["鷹臣", "父"], ["父上", "父"], ["源蔵", "養父"]],
      }),
      person("c2", "鷹臣"),
      person("c3", "父上"),
      person("c4", "源蔵"),
    ];
    expect(namesOf(people)).toEqual([]);
  });

  test("「義母」は、それだけでは組にしない。同じ呼び名もあれば組にする", () => {
    const child = person("c1", "蒼真", { relations: [["千代", "義母"], ["義母さん", "義母"]] });
    expect(namesOf([child, person("c2", "千代"), person("c3", "義母さん")])).toEqual([]);
    const groups = findDuplicateGroups([
      child,
      person("c2", "千代", { aliases: ["千代様"] }),
      person("c3", "義母さん", { aliases: ["千代様"] }),
    ]);
    expect(groups.map((group) => group.ids)).toEqual([["c2", "c3"]]);
    expect(groups[0].clues.map((clue) => clue.text)).toContain("どちらも蒼真の義母");
  });

  test("向きの逆な書き方で、自分の子を父に入れない", () => {
    // 蒼真の側に「颯太＝父」と逆に書かれ、颯太の側には「蒼真＝父」とある
    const people = [
      person("c1", "蒼真", { gender: "男性", relations: [["鷹臣", "父"], ["颯太", "父"]] }),
      person("c2", "鷹臣", { gender: "男性", relations: [["蒼真", "息子"]] }),
      person("c3", "颯太", { gender: "男性", relations: [["蒼真", "父"]] }),
    ];
    expect(namesOf(people)).toEqual([]);
  });
});

describe("まとまり", () => {
  test("名だけの一致と続柄の連なりを、1つにまとめる", () => {
    const people = [
      person("c1", "イント", {
        relations: [["ヴォイド", "父"], ["父上", "父"], ["ヴォイド・コンストラクタ", "父"]],
      }),
      person("c2", "ヴォイド・コンストラクタ", { gender: "男性" }),
      person("c3", "父上", { gender: "男性" }),
      person("c4", "ヴォイド", { gender: "男性" }),
      // 姓を共有する娘は入らない
      person("c5", "ストリナ・コンストラクタ", { gender: "女性" }),
    ];
    expect(namesOf(people)).toEqual([["ヴォイド・コンストラクタ", "父上", "ヴォイド"]]);
  });

  test("別人と決めた相手は、ほかの人を通しても同じまとまりに入れない", () => {
    const people = [
      person("c1", "蒼真", { relations: [["鷹臣", "父"], ["父上", "父"], ["館の主", "父"]] }),
      person("c2", "鷹臣", { distinctFrom: [{ id: "c4", name: "館の主" }] }),
      person("c3", "父上"),
      person("c4", "館の主"),
    ];
    for (const group of findDuplicateGroups(people)) {
      expect(group.ids.includes("c2") && group.ids.includes("c4")).toBe(false);
    }
  });

  test("別名の姓名が違えば、同じ呼び名があっても訊かない（母さんとオーブ母さん）", () => {
    const people = [
      person("c1", "母さん", { aliases: ["ジェクティ・コンストラクタ"] }),
      person("c2", "オーブ・コンストラクタ", { aliases: ["オーブ母さん"] }),
    ];
    expect(findMergeCandidates(people)).toHaveLength(1);
    expect(namesOf(people)).toEqual([]);
  });

  test("親子と書かれた2人は、姓が同じでも訊かない", () => {
    const people = [
      person("c1", "三門太志", { aliases: ["三門"], relations: [["圭織", "母"]] }),
      person("c2", "圭織", { aliases: ["三門"] }),
    ];
    expect(namesOf(people)).toEqual([]);
  });

  test("まとまった人の誰かと別人なら、残りの人についても訊かない", () => {
    const people = [
      person("c1", "春原 月夜", { aliases: ["月夜さん"] }),
      person("c2", "月夜", { aliases: ["密倉さん"] }),
      person("c3", "密倉 文佳", { aliases: ["密倉さん"] }),
    ];
    expect(namesOf(people)).toEqual([["春原 月夜", "月夜"]]);
  });

  test("同じ名に違う肩書きの2人は、2人の組で訊く。3人いれば訊かない", () => {
    const people = [person("c1", "オバラ先生"), person("c2", "オバラ院長")];
    expect(namesOf(people)).toEqual([["オバラ先生", "オバラ院長"]]);
    expect(namesOf([...people, person("c3", "オバラ村長")])).toEqual([]);
  });
});

describe("今までの候補から減らした誤り", () => {
  test.each([
    ["旅団長", "使節団長"],
    ["レールズ騎士団長", "近衛騎士団長"],
  ])("役の名前のうしろが同じだけでは候補にしない：%s と %s", (a, b) => {
    const people = [person("c1", a, { aliases: ["団長"] }), person("c2", b)];
    expect(findMergeCandidates(people)).toEqual([]);
  });
});

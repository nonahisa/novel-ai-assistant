import { describe, expect, test } from "vitest";
import {
  buildReadingList,
  buildReadingPage,
  type ReadingBlock,
  type ReadingPage,
  type ReadingPiece,
  type ReadingRecords,
} from "../../../src/core/settingsReading";
import { emptyAbility, type Ability } from "../../../src/models/ability";
import {
  emptyCharacter,
  type AddressForm,
  type AddressTerm,
  type Character,
} from "../../../src/models/character";
import { emptyCustomFieldSet } from "../../../src/models/customField";
import type { RecordChange } from "../../../src/models/jsonValidation";
import { emptyLocation, type Location } from "../../../src/models/location";
import { emptyOrganization, type Organization } from "../../../src/models/organization";
import { emptyWorldItem, type WorldItem } from "../../../src/models/world";

const person = (id: string, name: string, more: Partial<Character> = {}): Character => ({
  ...emptyCharacter(id, name),
  ...more,
});
const org = (id: string, name: string, more: Partial<Organization> = {}): Organization => ({
  ...emptyOrganization(id, name),
  ...more,
});
const place = (id: string, name: string, more: Partial<Location> = {}): Location => ({
  ...emptyLocation(id, name),
  ...more,
});
const power = (id: string, name: string, more: Partial<Ability> = {}): Ability => ({
  ...emptyAbility(id, name),
  ...more,
});
const world = (id: string, name: string, more: Partial<WorldItem> = {}): WorldItem => ({
  ...emptyWorldItem(id, name),
  ...more,
});
const records = (more: Partial<ReadingRecords>): ReadingRecords => ({
  characters: [],
  abilities: [],
  organizations: [],
  locations: [],
  worldItems: [],
  customFields: emptyCustomFieldSet(),
  ...more,
});
const form = (term: string, more: Partial<AddressForm> = {}): AddressForm => ({
  term,
  category: null,
  context: null,
  firstChapter: null,
  lastChapter: null,
  status: "current",
  evidence: null,
  ...more,
});
const calls = (targetName: string, targetId: string | null, ...forms: AddressForm[]): AddressTerm => ({
  targetName,
  targetId,
  forms,
  authorLocked: false,
});
const change = (field: string, value: string, chapters: number[], more: Partial<RecordChange> = {}): RecordChange => ({
  field,
  value,
  chapters,
  timepointId: null,
  note: null,
  evidence: "本文",
  source: "extracted",
  ...more,
});

const textOf = (pieces: readonly ReadingPiece[]): string => pieces.map((piece) => piece.text).join("");
const fact = (page: ReadingPage | undefined, label: string): ReadingPiece[] =>
  page?.facts.find((one) => one.label === label)?.pieces ?? [];
function block<T extends ReadingBlock["type"]>(
  page: ReadingPage | undefined,
  type: T,
  title: string
): Extract<ReadingBlock, { type: T }> | undefined {
  return page?.blocks.find(
    (one): one is Extract<ReadingBlock, { type: T }> => one.type === type && one.title === title
  );
}
const people = (page: ReadingPage | undefined) => block(page, "people", "関係と呼び方")?.view;

describe("設定資料の読む画面：リンクの引き当て", () => {
  test("所属は、名前か別名の合う組織へリンクする", () => {
    const page = buildReadingPage(
      records({
        characters: [person("char_001", "透子", { affiliation: "ギルド" })],
        organizations: [org("org_001", "冒険者ギルド", { aliases: ["ギルド"] })],
      }),
      "character",
      "char_001"
    );
    expect(fact(page, "所属")).toEqual([{ text: "ギルド", link: { kind: "organization", id: "org_001" } }]);
  });

  test("資料に無い名前と、2つに当たる名前は、字のまま出す", () => {
    const base = { characters: [person("char_001", "透子", { affiliation: "時計店" })] };
    const none = buildReadingPage(records(base), "character", "char_001");
    expect(fact(none, "所属")).toEqual([{ text: "時計店" }]);

    const two = buildReadingPage(
      records({ ...base, organizations: [org("org_001", "時計店"), org("org_002", "本店", { aliases: ["時計店"] })] }),
      "character",
      "char_001"
    );
    expect(fact(two, "所属")).toEqual([{ text: "時計店" }]);
  });

  test("資料に無い番号を開くと undefined を返す", () => {
    expect(buildReadingPage(records({}), "location", "loc_009")).toBeUndefined();
  });
});

describe("設定資料の読む画面：人物", () => {
  test("相手1人を1行にまとめ、関係とお互いの呼び方を並べる", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "灯真 透子", {
            relations: [{ name: "灯真 宗一", relation: "祖父", firstChapter: 2 }],
            addressTerms: [calls("宗一", "char_002", form("じいちゃん", { firstChapter: 2 }))],
          }),
          person("char_002", "灯真 宗一", {
            relations: [{ name: "灯真 透子", relation: "孫" }],
            addressTerms: [calls("灯真 透子", null, form("透子"))],
          }),
        ],
      }),
      "character",
      "char_001"
    );
    expect(people(page)?.people).toEqual([
      {
        who: { text: "灯真 宗一", link: { kind: "character", id: "char_002" } },
        kind: "family",
        relation: "祖父",
        calls: "「じいちゃん」",
        calledBy: "「透子」",
        details: [
          "関係：祖父（第2話から）",
          "灯真 宗一の記録では：孫",
          "呼ぶとき：じいちゃん（第2話から）",
          "呼ばれるとき：透子",
        ],
      },
    ]);
  });

  test("相手の側にだけ書かれた関係には「←」を付ける", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子"),
          person("char_002", "宗一", { relations: [{ name: "透子", relation: "孫" }] }),
        ],
      }),
      "character",
      "char_001"
    );
    expect(people(page)?.people[0].relation).toBe("← 孫");
  });

  test("いまの呼び方は、いちばん後に始まったもの。前の呼び方しか無ければそう書く", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            addressTerms: [
              calls("律", "char_002", form("律さん", { firstChapter: 9 }), form("烏丸さん", { firstChapter: 3 }), form("あの人", { firstChapter: 12, status: "past" })),
              calls("玄", "char_003", form("監督官", { status: "past" })),
            ],
          }),
          person("char_002", "律"),
          person("char_003", "玄"),
        ],
      }),
      "character",
      "char_001"
    );
    expect(people(page)?.people.map((one) => one.calls)).toEqual(["「律さん」", "「監督官」（前の呼び方）"]);
  });

  test("自分を相手にした呼び方と関係は出さない", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            relations: [{ name: "透子", relation: "本人" }],
            addressTerms: [calls("透子", "char_001", form("トーコ"))],
          }),
        ],
      }),
      "character",
      "char_001"
    );
    expect(people(page)).toBeUndefined();
  });

  test("呼び方の多い人、登場の多い人の順に並べる", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            relations: [
              { name: "少ない", relation: "友人" },
              { name: "多い", relation: "友人" },
            ],
            addressTerms: [calls("呼ぶ", "char_004", form("ねえ"))],
          }),
          person("char_002", "少ない", { appearedChapters: [1] }),
          person("char_003", "多い", { appearedChapters: [1, 2, 3] }),
          person("char_004", "呼ぶ"),
        ],
      }),
      "character",
      "char_001"
    );
    expect(people(page)?.people.map((one) => one.who.text)).toEqual(["呼ぶ", "多い", "少ない"]);
  });

  test("種類が1つだけなら、絞り込みのボタンを出さない", () => {
    const page = (relation: string) =>
      people(
        buildReadingPage(
          records({
            characters: [
              person("char_001", "透子", {
                relations: [
                  { name: "律", relation: "友人" },
                  { name: "宗一", relation },
                ],
              }),
              person("char_002", "律"),
              person("char_003", "宗一"),
            ],
          }),
          "character",
          "char_001"
        )
      )?.kinds.map((one) => one.label);
    expect(page("同僚")).toEqual([]);
    expect(page("祖父")).toEqual(["家族", "仲間"]);
  });

  test("能力は、人物の側と能力の側のどちらに書かれていても1度だけ出す", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            abilities: [
              {
                abilityId: "abil_001",
                name: "刻聴き",
                mastery: "習得中",
                note: null,
                firstChapter: null,
                appearedChapters: [],
                evidence: null,
                autoGenerated: true,
              },
            ],
          }),
        ],
        abilities: [
          power("abil_001", "刻聴き", { userIds: ["char_001"], userNames: ["透子"] }),
          power("abil_002", "霧読み", { userIds: ["char_001"], userNames: ["透子"] }),
        ],
      }),
      "character",
      "char_001"
    );
    const row = block(page, "rows", "人となり")?.rows.find((one) => one.label === "能力");
    expect(textOf(row?.pieces ?? [])).toBe("刻聴き（習得中）、霧読み");
    expect(row?.pieces[0].link).toEqual({ kind: "ability", id: "abil_001" });
  });

  test("性格の面は文にして並べ、面が1つなら書かれたまま出す", () => {
    const personality = (value: string) =>
      textOf(
        block(
          buildReadingPage(
            records({ characters: [person("char_001", "透子", { personality: value })] }),
            "character",
            "char_001"
          ),
          "rows",
          "人となり"
        )!.rows[0].pieces
      );
    expect(personality("慎重／怒ると黙る。／時刻に厳しい")).toBe("慎重。怒ると黙る。時刻に厳しい。");
    expect(personality("慎重")).toBe("慎重");
  });

  test("作中での変化は新しい順。値が1つの項目と、同じ話の同じ値の重なりは出さない", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            appearance: "短い髪",
            changes: [
              change("appearance", "長い髪", [1]),
              change("appearance", "短い髪", [7]),
              change("role", "見習い", [1]),
              change("gender", "女", [2]),
              change("gender", "女", [2]),
            ],
          }),
        ],
      }),
      "character",
      "char_001"
    );
    expect(block(page, "changes", "作中での変化")?.changes).toEqual([
      {
        label: "外見",
        latest: { when: "第7話", value: "短い髪" },
        items: [
          { when: "第7話", value: "短い髪", unconfirmed: false },
          { when: "第1話", value: "長い髪", unconfirmed: false },
        ],
      },
    ]);
  });

  test("根拠の無い変化は、いまの値として出さず、確認することに数える", () => {
    const page = buildReadingPage(
      records({
        characters: [
          person("char_001", "透子", {
            appearance: "長い髪",
            changes: [change("appearance", "長い髪", [1]), change("appearance", "坊主", [9], { evidence: null })],
            conflicts: [{ field: "role", values: ["店主", "見習い"], chapters: [3], note: null }],
          }),
        ],
      }),
      "character",
      "char_001"
    );
    const view = block(page, "changes", "作中での変化")?.changes[0];
    expect(view?.latest.value).toBe("長い髪");
    expect(view?.items[0]).toEqual({ when: "第9話", value: "坊主", unconfirmed: true });
    expect(page?.checks).toBe(2);
  });

  test("本文の話から開いたら、その話に出る人だけにして、外せるようにする", () => {
    const target = records({
      characters: [
        person("char_001", "透子", {
          appearedChapters: [1, 2],
          relations: [
            { name: "律", relation: "友人" },
            { name: "宗一", relation: "祖父" },
          ],
        }),
        person("char_002", "律", { appearedChapters: [1] }),
        person("char_003", "宗一", { appearedChapters: [2] }),
      ],
    });
    const at = (chapter: number, showAll = false) =>
      people(buildReadingPage(target, "character", "char_001", { chapter, showAll }));
    expect(at(1)?.people.map((one) => one.who.text)).toEqual(["律"]);
    expect(at(1)?.toggle).toEqual({ label: "全部を見る", all: true });
    expect(at(1, true)?.people).toHaveLength(2);
    expect(at(1, true)?.toggle).toEqual({ label: "第1話に出る人だけ", all: false });
    // 誰も出ない話でも、絞りを外すボタンを残す
    expect(at(5)?.people).toEqual([]);
    expect(at(5)?.notice).toContain("第5話");
    expect(at(5)?.toggle.label).toBe("全部を見る");
  });
});

describe("設定資料の読む画面：登場の帯", () => {
  test("右端は資料に出てくる最後の話。1話の作品では出さない", () => {
    const target = records({
      characters: [person("char_001", "透子", { appearedChapters: [1, 3] })],
      locations: [place("loc_001", "港", { appearedChapters: [4] })],
    });
    expect(buildReadingPage(target, "character", "char_001")?.strip.map((cell) => cell.on)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    const single = records({ characters: [person("char_001", "透子", { appearedChapters: [1] })] });
    expect(buildReadingPage(single, "character", "char_001")?.strip).toEqual([]);
  });

  test("話数の多い作品では、1こまを何話ぶんかにまとめる", () => {
    const page = buildReadingPage(
      records({ characters: [person("char_001", "透子", { appearedChapters: [1, 1000] })] }),
      "character",
      "char_001"
    );
    expect(page?.strip.length).toBeLessThanOrEqual(120);
    expect(page?.strip[0]).toEqual({ title: "第1話〜第9話", on: true });
    expect(page?.strip[page.strip.length - 1].on).toBe(true);
    expect(textOf(fact(page, "登場"))).toBe("2話（第1話〜第1000話）");
  });
});

describe("設定資料の読む画面：人物のほか", () => {
  test("組織は、所属する人物・上位と下の組織・同じ名前の場所へ行ける", () => {
    const page = buildReadingPage(
      records({
        characters: [person("char_001", "透子", { affiliation: "時計店", role: "見習い" }), person("char_002", "律")],
        organizations: [
          org("org_001", "時計店", { parent: "組合" }),
          org("org_002", "組合"),
          org("org_003", "分店", { parent: "時計店" }),
        ],
        locations: [place("loc_001", "時計店")],
      }),
      "organization",
      "org_001"
    );
    expect(fact(page, "上位組織")[0].link?.id).toBe("org_002");
    expect(block(page, "links", "所属する人物")).toMatchObject({
      count: "1人",
      items: [{ pieces: [{ text: "透子", link: { kind: "character", id: "char_001" } }], note: "見習い" }],
    });
    expect(block(page, "links", "下の組織")?.items[0].pieces[0].link?.id).toBe("org_003");
    expect(block(page, "links", "同じ名前の場所")?.items[0].pieces[0].link).toEqual({ kind: "location", id: "loc_001" });
  });

  test("場所の位置は、こちらの記録と、相手の側の記録の両方を出す", () => {
    const relation = { value: null, evidence: null, authorLocked: false };
    const page = buildReadingPage(
      records({
        locations: [
          place("loc_001", "港", {
            relations: [{ ...relation, kind: "within", target: "港町", targetId: "loc_002", chapters: [3] }],
          }),
          place("loc_002", "港町"),
          place("loc_003", "灯台", {
            relations: [{ ...relation, kind: "direction", target: "港", targetId: null, value: "北", chapters: [] }],
          }),
        ],
      }),
      "location",
      "loc_001"
    );
    const items = block(page, "links", "位置")?.items ?? [];
    expect(items.map((one) => textOf(one.pieces))).toEqual(["港町の中", "灯台は港の北"]);
    expect(items.map((one) => one.pieces[0].link?.id)).toEqual(["loc_002", "loc_003"]);
    expect(items[0].note).toBe("第3話");
  });

  test("能力の使い手は、番号・名前・人物の側の記録から引き、同じ人を2度出さない", () => {
    const page = buildReadingPage(
      records({
        characters: [person("char_001", "灯真 透子", { aliases: ["透子"] })],
        abilities: [power("abil_001", "刻聴き", { userIds: ["char_001", "char_099"], userNames: ["透子", "名無し"] })],
      }),
      "ability",
      "abil_001"
    );
    expect(textOf(fact(page, "使い手"))).toBe("灯真 透子、名無し");
  });

  test("世界観は、同じ分類の同じまとまりへ行ける", () => {
    const page = buildReadingPage(
      records({
        worldItems: [
          world("world_001", "詠唱", { category: "rule", group: "魔法" }),
          world("world_002", "代償", { category: "rule", group: "魔法" }),
          world("world_003", "魔法省", { category: "society", group: "魔法" }),
        ],
      }),
      "world",
      "world_001"
    );
    expect(block(page, "links", "同じまとまり")?.items.map((one) => textOf(one.pieces))).toEqual(["代償"]);
  });

  test("作者メモと作者が足した項目は、書いてあるときだけ出す", () => {
    const customFields = {
      ...emptyCustomFieldSet(),
      byKind: { location: [{ key: "smell", label: "匂い" }] },
    } as ReadingRecords["customFields"];
    const page = (more: Partial<Location>) =>
      buildReadingPage(records({ customFields, locations: [place("loc_001", "港", more)] }), "location", "loc_001");
    expect(page({})?.blocks).toEqual([]);
    const written = page({ authorNotes: "第9話で燃える", customFields: { smell: "潮" } });
    expect(written?.blocks.map((one) => one.title)).toEqual(["そのほかの項目", "作者メモ"]);
  });
});

describe("設定資料の読む画面：一覧", () => {
  test("読みと別名でも探せる字を持ち、モブは後ろに並べる", () => {
    const list = buildReadingList(
      records({
        characters: [
          person("char_001", "兵士たち", { isMob: true }),
          person("char_002", "灯真 透子", { reading: "とうま とうこ", aliases: ["トーコ"], role: "主人公" }),
        ],
      })
    ).character;
    expect(list.map((one) => one.name)).toEqual(["灯真 透子", "兵士たち"]);
    expect(list[0]).toMatchObject({ sub: "主人公", isMob: false });
    expect(list[0].keys).toContain("トーコ");
    expect(list[0].keys).toContain("とうま とうこ");
  });
});

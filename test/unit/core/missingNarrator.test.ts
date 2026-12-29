import { describe, expect, test } from "vitest";
import { planCharacterSave } from "../../../src/core/externalExtractMerge";
import {
  describeNarratorResemblance,
  findMissingNarrator,
  provisionalNarratorExcerpts,
  provisionalNarratorFirstPerson,
  withoutNarratorEcho,
} from "../../../src/core/missingNarrator";
import { describeEnrichTarget } from "../../../src/core/settingsEnrichCheck";
import type { ExcerptSource } from "../../../src/core/mentionExcerpts";
import { emptyCharacter, type Character } from "../../../src/models/character";

/**
 * AI が語り手を返さなくても「語り手（僕）」を登録する（作者の答え 2026-12-29。D0162 の②）。
 */
function person(name: string, firstPerson: string | null = null, more: Partial<Character> = {}): Character {
  return { ...emptyCharacter(`char_${name}`, name), firstPerson: { default: firstPerson, variants: [] }, ...more };
}
function episode(chapter: number, word: string, extra = ""): ExcerptSource {
  const body = Array.from({ length: 8 }, (_, i) => `${word}は坂の下で足を止めた。息が白く濁って、街灯の光がにじんでいく。${i}`);
  return { label: `第${chapter}話`, chapter, text: [...body, extra].join("\n") };
}
const BOKU = [episode(1, "僕", "「灯、早く」"), episode(2, "僕"), episode(3, "灯")];
const accepted = (name: string, firstPerson?: string) => ({ data: { name, firstPerson, evidence: "灯" }, chapters: [1] });

describe("登録の要る語り手を探す", () => {
  test("地の文が「僕」で、持ち主が0人なら見つける。話数は「僕」で語る話だけ", () => {
    const missing = findMissingNarrator(BOKU, [person("灯")]);
    expect(missing).toMatchObject({ firstPerson: "僕", chapters: [1, 2] });
    expect(missing?.sources.map((source) => source.label)).toEqual(["第1話", "第2話"]);
    expect([...(missing?.knownChapters ?? [])]).toEqual([1, 2, 3]);
  });

  test("持ち主がいる・仮の名前の記録がある・2人いて決められないなら、見つけない", () => {
    expect(findMissingNarrator(BOKU, [person("春人", "僕")])).toBeNull();
    expect(findMissingNarrator(BOKU, [person("語り手（僕）")])).toBeNull();
    expect(findMissingNarrator(BOKU, [person("春人", "僕"), person("吾一", "僕")])).toBeNull();
    // 名前を付け直したあとも、印で分かる
    expect(findMissingNarrator(BOKU, [person("春人", null, { unnamedNarrator: { firstPerson: "僕" } })])).toBeNull();
  });

  test("三人称の作品と、作者が語り手の印を付けた作品では、見つけない", () => {
    expect(findMissingNarrator([episode(1, "灯"), episode(2, "灯")], [])).toBeNull();
    expect(findMissingNarrator(BOKU, [person("灯", null, { narrates: {} })])).toBeNull();
  });

  test("「自分」だけでは語り手がいるとみなさない（三人称の地の文でも使う）", () => {
    expect(findMissingNarrator([episode(1, "自分"), episode(2, "自分")], [person("灯")])).toBeNull();
  });

  test("合本は、入っている話を全部数える", () => {
    const book = { ...episode(3, "僕"), chapterStart: 1, text: `${episode(1, "僕").text}\n${episode(2, "僕").text}` };
    expect(findMissingNarrator([book], [])?.chapters).toEqual([1, 2, 3]);
  });

  test("名前の出方が語り手らしい、一人称の空の人を知らせる。寄せはしない", () => {
    const called = Array.from({ length: 12 }, () => "「春人、早く来て」").join("\n");
    const text = [episode(1, "僕", called), episode(2, "僕", "吾一が笑った。\n".repeat(12) + "「吾一」")];
    const people = [person("春人"), person("吾一")];
    const missing = findMissingNarrator(text, people);
    expect(missing?.resembles).toBe("春人");
    expect(describeNarratorResemblance(missing ?? undefined)).toContain("「春人」かもしれません");
    expect(planCharacterSave(people, [], null, text)?.created.map((made) => made.name)).toEqual(["語り手（僕）"]);
  });
});

describe("抽出のまとめで足す", () => {
  test("AI が語り手を返さなかった回に、1人だけ足す。既存の人物は変えない", () => {
    const plan = planCharacterSave([person("灯")], [accepted("岩男")], null, BOKU);
    expect(plan?.created.map((made) => made.name)).toEqual(["岩男", "語り手（僕）"]);
    const narrator = plan?.created[1];
    expect(narrator).toMatchObject({
      firstPerson: { default: "僕" },
      unnamedNarrator: { firstPerson: "僕" },
      appearedChapters: [1, 2],
    });
    expect(plan?.updated).toEqual([]);
    expect(plan?.missingNarrator?.firstPerson).toBe("僕");
  });

  test("受け入れた人物が0人の回でも足す。本文を渡さない回・AI が返した回は、今までどおり", () => {
    expect(planCharacterSave([], [], null, BOKU)?.created).toHaveLength(1);
    expect(planCharacterSave([], [])).toBeUndefined();
    expect(planCharacterSave([], [accepted("岩男")])?.created).toHaveLength(1);
    const returned = planCharacterSave([], [accepted("春人", "僕")], null, BOKU);
    expect(returned?.created.map((made) => made.name)).toEqual(["春人"]);
    expect(returned?.missingNarrator).toBeUndefined();
  });

  test("足したあとの作品では、もう足さない", () => {
    const first = planCharacterSave([], [], null, BOKU);
    expect(planCharacterSave(first?.merged.characters ?? [], [accepted("岩男")], null, BOKU)?.created).toHaveLength(1);
  });
});

describe("仮の名前の語り手の読み直し", () => {
  const narrator = person("語り手（僕）", "僕", { unnamedNarrator: { firstPerson: "僕" } });

  test("抜粋を、一人称で語る話から集める", () => {
    expect(provisionalNarratorFirstPerson(narrator)).toBe("僕");
    const excerpts = provisionalNarratorExcerpts("僕", BOKU);
    expect(new Set(excerpts.map((excerpt) => excerpt.label))).toEqual(new Set(["第1話", "第2話"]));
  });

  test.each([
    ["語り手（僕）。地の文を一人称「僕」で語る視点人物。科学の知識を背景に周囲を考察する。", "科学の知識を背景に周囲を考察する。"],
    ["語り手であり、冒険者。仙郷出身。", "冒険者。仙郷出身。"],
    ["語り手。物語の語り手であり、出来事を回想する視点人物。", ""],
    ["地の文の語り手（わたし）", ""],
    ["語り手、文佳の守護霊", "文佳の守護霊"],
    ["少女の守護霊として振る舞う語り手。", "少女の守護霊として振る舞う語り手。"],
  ])("語り手だというだけの文は値にしない：%s", (answer, kept) => {
    expect(withoutNarratorEcho(answer)).toBe(kept);
  });

  test("名前を付け直したら、ほかの人物と同じ扱い", () => {
    expect(provisionalNarratorFirstPerson({ ...narrator, name: "春人" })).toBeNull();
    expect(provisionalNarratorFirstPerson(person("春人", "僕"))).toBeNull();
  });

  test("だれのことを書くのかを、いまの設定に添える。ほかの人物には添えない", () => {
    const context = { customFields: [], characters: [] };
    expect(describeEnrichTarget("character", narrator, context)).toContain("地の文を一人称「僕」で語っている語り手");
    expect(describeEnrichTarget("character", person("春人", "僕"), context)).not.toContain("語っている語り手");
  });
});

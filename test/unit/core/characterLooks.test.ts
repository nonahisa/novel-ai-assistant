import { describe, expect, test } from "vitest";
import { checkLooks, emptyPhysical, formatLooksForEdit, lookExcerpts, looksAsText, openLookKeys, parseLooksEdit, unifyPhysical, withLooks } from "../../../src/core/characterLooks";
import { applyCharacterEdits } from "../../../src/core/settingsEdit";
import { emptyCharacter } from "../../../src/models/character";
import { buildCharacterLooksPrompt, CHARACTER_LOOKS_SCHEMA } from "../../../src/prompts/characterLooks";

/** 人物の外見の細目（設計書6.126、P-17） */

const excerpts = [
  { label: "第1話", text: "　見本花子は肩までの黒髪を揺らした。\n　隣の見本次郎は、青い目をしている。" },
  { label: "第5話", text: "　花子は紺の制服のまま、駅へ走った。" },
];
const all = openLookKeys({ physical: null });

describe("入力欄の形", () => {
  test("空いている項目も名前だけ並び、書いて戻すと同じ値になる", () => {
    const physical = { ...emptyPhysical(), hair: "黒髪", clothing: "紺の制服" };
    const text = formatLooksForEdit(physical);
    expect(text.split("\n")).toHaveLength(8);
    expect(text).toContain("髪：黒髪");
    expect(parseLooksEdit(text)).toEqual(physical);
    expect(parseLooksEdit(formatLooksForEdit(null))).toBeNull();
    expect(looksAsText(physical)).toBe("髪：黒髪、服装：紺の制服");
    expect(looksAsText(null)).toBe("");
  });

  test("読めない行・同じ項目の2行目は、捨てずに保存を止める", () => {
    const person = emptyCharacter("char_001", "見本花子");
    for (const looks of ["髪：黒髪\nきれいな人", "靴：革靴", "髪：黒髪\n髪：長い"]) {
      expect(() => applyCharacterEdits(person, { looks })).toThrow("保存していません");
    }
    expect(applyCharacterEdits(person, { looks: "髪=黒髪" }).physical?.hair).toBe("黒髪");
    // AIの案を採る道では、作者の欄を動かさない。欄が届かない保存でも動かさない
    const kept = applyCharacterEdits(person, { looks: "髪：黒髪" });
    expect(applyCharacterEdits(kept, { looks: "" }, { authorConfirmed: false }).physical?.hair).toBe("黒髪");
    expect(applyCharacterEdits(kept, { role: "主役" }).physical?.hair).toBe("黒髪");
  });
});

describe("AIの答えの確かめ", () => {
  const check = (answer: unknown, open = all) => checkLooks(answer, excerpts, open);

  test("離れた2か所の言葉を並べた値は、引用に在る分だけを残す", () => {
    const { proposals, dropped } = check({
      hair: { value: "肩までの黒髪、紺のリボン", evidence: "見本花子は肩までの黒髪を揺らした" },
      eyes: { value: "赤い目、鋭い目", evidence: "青い目をしている" },
    });
    expect(proposals.map((one) => one.value)).toEqual(["肩までの黒髪"]);
    expect(dropped.map((one) => one.key)).toEqual(["eyes"]);
  });

  test("本文の引用に在る語だけの値を通し、どの話かを添える", () => {
    const { proposals, dropped } = check({
      hair: { value: "肩までの黒髪。", evidence: "見本花子は肩までの黒髪を揺らした" },
      clothing: { value: "紺の制服", evidence: "紺の制服のまま、駅へ" },
      eyes: null,
    });
    expect(proposals).toEqual([
      { key: "hair", value: "肩までの黒髪", evidence: "見本花子は肩までの黒髪を揺らした", label: "第1話" },
      { key: "clothing", value: "紺の制服", evidence: "紺の制服のまま、駅へ", label: "第5話" },
    ]);
    expect(dropped).toEqual([]);
  });

  test.each([
    ["本文に無い引用", { hair: { value: "金髪", evidence: "見本花子は金髪を揺らした" } }, "根拠が本文に無い"],
    ["引用に無い語を足した値", { hair: { value: "艶のある黒髪", evidence: "肩までの黒髪を揺らした" } }, "根拠に無い語"],
    ["性別や年ごろの推測", { age: { value: "少女", evidence: "見本花子は肩までの黒髪" } }, "根拠に無い語"],
    ["短すぎる引用", { hair: { value: "黒髪", evidence: "黒髪" } }, "根拠が無い"],
    ["引用なし", { hair: { value: "黒髪" } }, "根拠が無い"],
    ["長すぎる値", { hair: { value: "黒髪".repeat(40), evidence: "肩までの黒髪を揺らした" } }, "長すぎる"],
  ])("%s は捨てる", (_name, answer, reason) => {
    const { proposals, dropped } = check(answer);
    expect(proposals).toEqual([]);
    expect(dropped[0].reason).toContain(reason);
  });

  test("形の違う答えで落ちない", () => {
    for (const answer of [null, "黒髪", [], { hair: "黒髪" }, { hair: 3 }, { hair: { value: 1 } }]) expect(check(answer).proposals).toEqual([]);
  });

  test("もう値のある項目は替えない（訊いたあとに作者が書いたときも）", () => {
    const answer = { hair: { value: "黒髪", evidence: "肩までの黒髪を揺らした" } };
    expect(check(answer, ["eyes"]).proposals).toEqual([]);
    const person = { ...emptyCharacter("char_001", "見本花子"), physical: { ...emptyPhysical(), hair: "赤毛" } };
    expect(openLookKeys(person)).not.toContain("hair");
    expect(withLooks(person, [{ key: "hair", value: "黒髪" }])).toBe(person);
    expect(withLooks(person, [{ key: "eyes", value: "青い目" }]).physical).toMatchObject({ hair: "赤毛", eyes: "青い目" });
  });
});

test("2人をまとめるとき、残す側の値を優先し、空きはもう片方で埋める", () => {
  const keep = { ...emptyPhysical(), hair: "黒髪" };
  const absorb = { ...emptyPhysical(), hair: "赤毛", eyes: "青い目" };
  expect(unifyPhysical(keep, absorb)).toMatchObject({ hair: "黒髪", eyes: "青い目" });
  expect(unifyPhysical(null, absorb)).toBe(absorb);
  expect(unifyPhysical(keep, null)).toBe(keep);
});

test("外見の語がある行の前後だけを送る。無い人物には何も送らない", () => {
  const filler = Array.from({ length: 30 }, (_, at) => `　${at}行目は天気の話。`).join("\n");
  const sources = [
    { label: "第1話", text: `　{花子|はなこ}は席に着いた。\n${filler}\n　花子は長い黒髪を結んだ。\n${filler}` },
    { label: "第2話", text: "　次郎は笑った。\n　空が青い。" },
  ];
  const got = lookExcerpts(sources, ["花子"], ["次郎"]);
  expect(got).toHaveLength(1);
  expect(got[0].text).toContain("花子は長い黒髪");
  expect(got[0].text.split("\n").length).toBeLessThanOrEqual(5);
  expect(got[0].text).not.toContain("{");
  expect(lookExcerpts(sources, ["次郎"], ["花子"])).toEqual([]);
});

test("頼みに、項目と話の名前が入る", () => {
  const prompt = buildCharacterLooksPrompt({ workTitle: "見本の作品", name: "見本花子", aliases: ["花子"], excerpts });
  expect(prompt).toContain("- hair：髪");
  expect(prompt).toContain("［第5話］");
  expect(CHARACTER_LOOKS_SCHEMA.required).toHaveLength(8);
});

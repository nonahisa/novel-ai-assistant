import { describe, expect, test } from "vitest";
import {
  emptyIjiDokunChoiceSet,
  ijiDokunChoiceFileBody,
  isFixedIjiDokun,
  parseIjiDokunChoiceSet,
  withIjiDokunChoice,
} from "../../../src/models/ijiDokunChoice";

/**
 * 異字同訓の「この字で通す」（設計書6.9.4）。作者が書いたデータとして扱う：
 * 壊れていれば止める・手で書いた件を書き戻しで消さない・自動で消さない。
 */

const choice = { group: "kiku", kanji: "聞", reading: "きく", decidedAt: "2026-12-07" };

describe("読む", () => {
  test("壊れた JSON は直さずに例外を投げる", () => {
    expect(() => parseIjiDokunChoiceSet([])).toThrow();
    expect(() => parseIjiDokunChoiceSet({ choices: "聞" })).toThrow();
  });

  test("形の合わない件・同じ組と字の2件目は読み飛ばし、書き戻すときは残す", () => {
    const set = parseIjiDokunChoiceSet({
      schemaVersion: 1,
      choices: [choice, { group: "kiku", kanji: "聞く" }, { ...choice }, "メモ"],
    });
    expect(set.choices).toEqual([choice]);
    expect(ijiDokunChoiceFileBody(set).choices).toEqual([
      choice,
      { group: "kiku", kanji: "聞く" },
      { ...choice },
      "メモ",
    ]);
  });
});

describe("入れる・照らす", () => {
  test("同じ組と字が既にあれば書かない。同じ組の別の字は足す", () => {
    const one = withIjiDokunChoice(emptyIjiDokunChoiceSet(), choice);
    expect(one?.choices).toHaveLength(1);
    expect(one && withIjiDokunChoice(one, { ...choice, decidedAt: "2026-12-08" })).toBeUndefined();
    const two = one && withIjiDokunChoice(one, { ...choice, kanji: "聴" });
    expect(two?.choices.map((entry) => entry.kanji)).toEqual(["聞", "聴"]);
  });

  test("組と字の両方が合うときだけ通す字とみなす", () => {
    const choices = [{ group: "kiku", kanji: "聞" }];
    expect(isFixedIjiDokun({ groupId: "kiku", kanji: "聞" }, choices)).toBe(true);
    expect(isFixedIjiDokun({ groupId: "kiku", kanji: "聴" }, choices)).toBe(false);
    expect(isFixedIjiDokun({ groupId: "kiku2", kanji: "聞" }, choices)).toBe(false);
  });
});

import { describe, expect, test } from "vitest";
import { promptVersionWithNarrator } from "../../../src/core/contradictionMaterial";
import { detectNarrator } from "../../../src/core/narrator";
import { placeUnnamedNarrator } from "../../../src/core/unnamedNarrator";
import { emptyCharacter, type Character } from "../../../src/models/character";

/**
 * 同じ一人称の人物が2人以上いるとき、名前の出方で語り手を選ぶ（作者の答え 2026-12-29。D0162）。
 * 語り手は、台詞では名前を呼ばれるのに、地の文にはほとんど出ない
 */
function person(name: string, aliases: string[] = [], more: Partial<Character> = {}): Character {
  return {
    ...emptyCharacter(`char_${name}`, name),
    aliases,
    firstPerson: { default: "僕", variants: [] },
    ...more,
  };
}
/** 「僕」の地の文に、名前を台詞で called 回・地の文で narrated 回ずつ混ぜる */
function story(uses: Array<[name: string, called: number, narrated: number]>): string {
  const lines = Array.from({ length: 20 }, (_, i) => `僕は坂の下で足を止めた。息が白く濁って、街灯の光がにじんでいく。${i}`);
  for (const [name, called, narrated] of uses) {
    for (let i = 0; i < called; i++) lines.push(`「${name}、早く来て」`);
    for (let i = 0; i < narrated; i++) lines.push(`${name}が手を振った。`);
  }
  return lines.join("\n");
}
const pick = (text: string, people: Character[]) => detectNarrator({ narrationText: text, people });

describe("名前の出方で語り手を選ぶ", () => {
  test("台詞で呼ばれ、地の文に出ない人を選ぶ。推測の印が付く", () => {
    const text = story([["春人", 12, 0], ["吾一", 10, 14]]);
    expect(pick(text, [person("吾一"), person("春人")])).toEqual({ firstPerson: "僕", name: "春人", byNameUse: true });
  });

  test("地の文に自分の名前がよく出る語り手でも、ほかの人との差で選ぶ（0に近いことを条件にしない）", () => {
    expect(pick(story([["春人", 70, 12], ["吾一", 20, 40]]), [person("春人"), person("吾一")])?.name).toBe("春人");
  });

  test("差が小さければ黙る", () => {
    expect(pick(story([["春人", 12, 2], ["吾一", 10, 5]]), [person("春人"), person("吾一")])).toBeNull();
    // どちらも地の文に出ない（二人の会話だけの話など）
    expect(pick(story([["春人", 12, 0], ["吾一", 9, 0]]), [person("春人"), person("吾一")])).toBeNull();
  });

  test("名前の出た数が少なければ黙る", () => {
    expect(pick(story([["春人", 4, 0], ["吾一", 1, 9]]), [person("春人"), person("吾一")])).toBeNull();
  });

  test("どの人も地の文のほうに多く出るなら、差があっても黙る（語り手が台帳にいない作品）", () => {
    expect(pick(story([["春人", 8, 8], ["吾一", 1, 30]]), [person("春人"), person("吾一")])).toBeNull();
  });

  test("同じ人が別々に登録されていたら、名前のいちばん多く出る記録を選ぶ", () => {
    const text = story([["イント", 30, 3], ["坊ちゃん", 12, 0], ["ナーグ", 6, 20]]);
    const people = [person("坊ちゃん"), person("イント", ["坊ちゃん", "イント様"]), person("ナーグ")];
    expect(pick(text, people)?.name).toBe("イント");
    // 全員が同じ人の記録で、開きが無いとき
    expect(pick(story([["三門", 10, 0], ["太志", 20, 0]]), [person("三門", ["三門くん"]), person("太志", ["三門くん"])])?.name).toBe("太志");
  });

  test("別名が重なっていても、作者が別人と決めた組は同じ人とみなさない", () => {
    const people = [
      person("三門", ["三門くん"], { distinctFrom: [{ name: "太志", id: null }] }),
      person("太志", ["三門くん"]),
    ];
    expect(pick(story([["三門", 10, 0], ["太志", 20, 0]]), people)).toBeNull();
  });

  test("記号を含む名前でも落ちない。長い呼び名を二重に数えない", () => {
    const people = [person("春人(兄)", ["春人(兄)様", "春"]), person("吾一")];
    expect(pick(story([["春人(兄)様", 12, 0], ["吾一", 5, 9]]), people)?.name).toBe("春人(兄)");
  });

  test("持ち主が1人なら、今までと同じ答え（印は付かない）", () => {
    expect(pick(story([["春人", 0, 30]]), [person("春人")])).toEqual({ firstPerson: "僕", name: "春人" });
  });

  test("矛盾検知の控えの鍵は、1人に絞れたときと分ける（頼み方の文が違う）", () => {
    const sole = promptVersionWithNarrator("1", { firstPerson: "僕", name: "春人" });
    expect(promptVersionWithNarrator("1", { firstPerson: "僕", name: "春人", byNameUse: true })).not.toBe(sole);
  });

  test("名乗らない語り手は、決まった語り手へ寄せる。決まらなければ今までどおり作らない", () => {
    const people = [person("春人"), person("吾一")];
    const known = { firstPerson: "僕", name: "春人", byNameUse: true as const };
    expect(placeUnnamedNarrator(people, "僕", [], known)).toMatchObject({ kind: "existing", match: { name: "春人" } });
    expect(placeUnnamedNarrator(people, "僕", [], { ...known, firstPerson: "俺" }).kind).toBe("ambiguous");
    expect(placeUnnamedNarrator(people, "僕").kind).toBe("ambiguous");
  });
});

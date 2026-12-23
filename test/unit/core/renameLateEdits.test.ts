import { describe, expect, test } from "vitest";
import { RenameLateEdits } from "../../../src/core/renameLateEdits";

/** 名前を変えている間に届いた字の行き先（設計書6.69「記事の題をファイル名へ」） */
describe("名前を変えている間に届いた字", () => {
  const carried: string[][] = [];
  const carry = async (to: string, base: string, text: string): Promise<void> =>
    void carried.push([to, base, text]);

  test("止めていなければ、待たせずにいつもどおり当てる", async () => {
    expect(await new RenameLateEdits().route("字", carry)).toBe(false);
  });

  test("改名が済むまで待ち、新しい名前へ回す。続く便は、前に回した本文との差になる", async () => {
    carried.length = 0;
    const late = new RenameLateEdits();
    late.hold("本文");
    const first = late.route("本文あ", carry);
    await Promise.resolve();
    expect(carried, "名前が変わる前に当てない").toEqual([]);
    late.settle("新.md");
    expect(await first).toBe(true);
    expect(await late.route("本文あい", carry), "面が閉じるまでの便も、古い名前へは戻さない").toBe(true);
    expect(carried).toEqual([
      ["新.md", "本文", "本文あ"],
      ["新.md", "本文あ", "本文あい"],
    ]);
  });

  test("変えなかったら、待たせた字も、そのあとの字も、いつもどおり当てる", async () => {
    carried.length = 0;
    const late = new RenameLateEdits();
    late.hold("本文");
    const waiting = late.route("本文あ", carry);
    late.settle(undefined);
    expect(await waiting).toBe(false);
    expect(await late.route("本文あい", carry)).toBe(false);
    expect(carried).toEqual([]);
  });

  test("保存の行き先：止めていなければその場で、変わったら新しい名前、変えなければいつもどおり", async () => {
    const late = new RenameLateEdits();
    expect(await late.destination()).toBeUndefined();
    late.hold("本文");
    const kept = late.destination();
    late.settle(undefined);
    expect([await kept, late.movedTo]).toEqual([undefined, undefined]);
    late.hold("本文");
    late.settle("新.md");
    expect([await late.destination(), late.movedTo]).toEqual(["新.md", "新.md"]);
  });
});

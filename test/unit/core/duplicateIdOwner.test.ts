import { describe, expect, test } from "vitest";
import { ownerReplaced } from "../../../src/core/duplicateIds";
import { emptyCharacter, type Character } from "../../../src/models/character";

/**
 * 開いたままの1件の番号が、別の資料のものに替わったかの見分け（設計書5.5.5.1）。
 *
 * **両側を数える。** 誤って通すと別の資料に書き、誤って断ると作者がふつうの作品で
 * 保存できない。片方だけを見ると、もう片方が悪くなっても気づかない。
 */

const make = (number: number, name: string, extra: Partial<Character> = {}): Character => ({
  ...emptyCharacter(`char_${String(number).padStart(3, "0")}`, name),
  ...extra,
});
const memo = (authorNotes: string): Partial<Character> => ({ authorNotes });

const NONE = {};
const SHORT = memo("左利き");
const LONG = memo("港町の灯台守の娘。幼いころに父を海で亡くし、それからは夜ごとに灯をともしている。");
const OTHER = memo("北の出身");
const OTHER_LONG = memo("王都の書記官。帳簿の数字を一度で覚え、誰の前でも笑わない。甘いものだけは断れない。");

/** 乙（013）を開いたあとの一覧で、替わったと見るか */
function replaced(
  before: Partial<Character>,
  after: Character[],
  options: { with?: Character[]; seen?: boolean } = {}
): boolean {
  const record = make(13, "乙", before);
  const names = new Map([record, ...(options.with ?? [])].map((item) => [item.id, item.name]));
  return ownerReplaced(
    { record, names, sawDuplicate: options.seen ?? false },
    "乙",
    "char_013",
    after
  );
}

describe("直した結果だけが届いたとき、別の資料に書く数", () => {
  const cases = [NONE, SHORT, LONG].flatMap((before) =>
    [OTHER, OTHER_LONG].flatMap((first) =>
      ["乙", "丁"].flatMap((name) =>
        [false, true].map((seen) => ({ before, first, name, seen }))
      )
    )
  );
  test(`${cases.length}通りのどれも通さない`, () => {
    const wrong = cases.filter(
      ({ before, first, name, seen }) =>
        !replaced(before, [make(13, "甲", first), make(14, name, before)], { seen })
    );
    expect(wrong).toEqual([]);
  });

  test("甲のほうが空でも、同じ名前の新しい番号があれば通さない", () => {
    for (const before of [NONE, SHORT, LONG]) {
      expect(replaced(before, [make(13, "甲"), make(14, "乙", before)])).toBe(true);
    }
  });
});

describe("ほかの機械での改名を、誤って断る数", () => {
  const sets: Array<[Partial<Character>, Partial<Character>]> = [
    [NONE, NONE],
    [SHORT, SHORT],
    [SHORT, memo("左利き。港育ち")],
    [memo("乙は左利き"), memo("丙は左利き")],
    [LONG, memo(`${LONG.authorNotes ?? ""}左利き。`)],
    // 改名では読みも一緒に替わる
    [{ ...SHORT, reading: "おつ" }, { ...SHORT, reading: "へい" }],
  ];
  const added = [[], [make(14, "丁", OTHER)]];
  const twins = [[], [make(7, "乙", OTHER)], [make(20, "己", OTHER_LONG)]];
  const cases = sets.flatMap(([before, after]) =>
    added.flatMap((more) =>
      twins.flatMap((existing) => [false, true].map((seen) => ({ before, after, more, existing, seen })))
    )
  );
  test(`${cases.length}通りのうち、断るのは「中身が空で、重なって見え、ほかの資料も同時に増えた」ときだけ`, () => {
    const refused = cases.filter(({ before, after, more, existing, seen }) =>
      replaced(before, [make(13, "丙", after), ...more, ...existing], { with: existing, seen })
    );
    const allowed = cases.filter((item) => item.before === NONE && item.more.length > 0 && item.seen);
    expect(refused).toEqual(allowed);
  });

  test("名前だけだった資料に、改名と一緒に初めて字が入っても、番号の使い回しが無ければ通す", () => {
    const later = make(20, "己", OTHER);
    expect(replaced(NONE, [make(13, "丙", OTHER), later], { with: [later] })).toBe(false);
  });
});

describe("断る側に残した形", () => {
  test("いちばん大きい番号で、名前だけだった資料に別の字が入った（使い回しと見分けられない）", () => {
    expect(replaced(NONE, [make(13, "丙", OTHER)])).toBe(true);
  });
  test("改名と一緒に中身も全部書き直され、ほかの資料も増えた", () => {
    const later = make(20, "己");
    expect(replaced(SHORT, [make(13, "丙", OTHER), make(21, "丁"), later], { with: [later] })).toBe(true);
    expect(replaced(SHORT, [make(13, "丙", OTHER), later], { with: [later] })).toBe(false);
  });
  test("改名と一緒に、元の名前の資料が新しく作られた。書いてある字で分かれば通す", () => {
    expect(replaced(NONE, [make(13, "丙"), make(14, "乙")])).toBe(true);
    expect(replaced(SHORT, [make(13, "丙", SHORT), make(14, "乙", OTHER)])).toBe(false);
  });
});

test("名前が同じか、画面から保存した名前なら、中身を見ずに同じ資料と見る", () => {
  expect(replaced(SHORT, [make(13, "乙", OTHER), make(14, "乙", SHORT)])).toBe(false);
  const saved = make(13, "丙", OTHER);
  expect(
    ownerReplaced({ record: saved, names: new Map(), sawDuplicate: true }, "乙", "char_013", [saved])
  ).toBe(false);
});

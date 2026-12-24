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

/** 短い字だけの薄い資料。甲にもたまたま同じ字があると、中身では同じ資料に見えやすい */
const THIN: Partial<Character> = { gender: "男" };
const THIN_MORE: Partial<Character> = { gender: "男", summary: "王都の書記官。帳簿の数字を一度で覚える。" };

describe("中身が薄くて似て見えるときも、別の資料に書かない", () => {
  test("乙の短い字が甲にもあっても、新しい番号に乙らしい資料があれば通さない", () => {
    expect(replaced(THIN, [make(13, "甲", THIN_MORE), make(14, "丁", THIN)])).toBe(true);
    expect(replaced(THIN, [make(13, "甲", THIN_MORE), make(14, "乙", THIN)])).toBe(true);
    expect(replaced(THIN, [make(13, "甲", THIN), make(14, "丁", THIN)])).toBe(true);
  });
  test("字のあった資料が、名前の違う字の無い資料になるのは改名ではない", () => {
    for (const before of [SHORT, LONG]) {
      expect(replaced(before, [make(13, "甲")])).toBe(true);
      expect(replaced(before, [make(13, "甲"), make(14, "丁", OTHER_LONG)])).toBe(true);
    }
  });
  test("改名で中身がそのままなら、新しい資料に同じ短い字があっても通す", () => {
    expect(replaced(THIN, [make(13, "丙", THIN), make(14, "丁", THIN_MORE)])).toBe(false);
  });
});

describe("別の資料に書くことが残る形（改名と見分ける手がかりが無い）", () => {
  test("番号の使い回しで、乙の短い字が甲にも全部ある", () => {
    expect(replaced(THIN, [make(13, "甲", THIN_MORE)])).toBe(false);
  });
  test("どちらも名前だけで、甲だけが残った", () => {
    expect(replaced(NONE, [make(13, "甲")])).toBe(false);
    expect(replaced(NONE, [make(13, "甲")], { seen: true })).toBe(false);
  });
  test("重なりを見ておらず、どちらも名前だけで、移った乙も改名された", () => {
    expect(replaced(NONE, [make(13, "甲"), make(14, "丁")])).toBe(false);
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

});

/*
  番号が増えたかでは見分けられない入れ替わり（2026-12-23、最後のレビューで再現）。前は「もっと大きい番号が
  まだ在れば、使い回されていない」と見て通し、中身のまるで違う資料に上書きしていた
*/
describe("新しい番号が増えないまま、中身の違う資料に替わったとき", () => {
  const later = make(14, "己", OTHER_LONG);

  test.each([
    ["短い字", SHORT],
    ["長い字", LONG],
  ])("乙（%s）のファイルだけが消え、重なっていた甲が残ったら通さない。大きい番号が前から在っても", (_, before) => {
    expect(replaced(before, [make(13, "甲", OTHER), later], { with: [later] })).toBe(true);
  });

  test("ほかの機械の直しで乙が付いた番号が、こちらに前から在る番号と同じでも通さない", () => {
    expect(replaced(LONG, [make(13, "甲", OTHER), later, make(14, "乙", LONG)], { with: [later] })).toBe(true);
  });
});

describe("断る側に残した形", () => {
  test("名前だけだった資料に、改名と一緒に別の字が入った（通すと、画面の空の欄が新しい字を消す）", () => {
    const later = make(20, "己", OTHER);
    expect(replaced(NONE, [make(13, "丙", OTHER), later], { with: [later] })).toBe(true);
  });
  test("いちばん大きい番号で、名前だけだった資料に別の字が入った（使い回しと見分けられない）", () => {
    expect(replaced(NONE, [make(13, "丙", OTHER)])).toBe(true);
  });
  test("改名と一緒に中身も全部書き直された（通すと、画面の古い字が書き直された字を消す）", () => {
    const later = make(20, "己");
    expect(replaced(SHORT, [make(13, "丙", OTHER), make(21, "丁"), later], { with: [later] })).toBe(true);
    expect(replaced(SHORT, [make(13, "丙", OTHER), later], { with: [later] })).toBe(true);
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

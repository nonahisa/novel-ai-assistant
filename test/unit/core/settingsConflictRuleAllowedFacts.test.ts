import { describe, expect, test } from "vitest";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";

/**
 * 矛盾検知の［これは意図的］の控え（`設定/allowed_fact_contradictions.json`）を、
 * 両方の機械が書き換えたときに登録の鍵で足し合わせる（設計書6.88.8・5.5.18）。
 *
 * いちばん守りたいのは**作者が外した登録が、同期で黙って戻らないこと**と、
 * **どちらかの機械で足した登録が黙って消えないこと**。
 */

const FILE = "短編/設定/allowed_fact_contradictions.json";
const CRLF = String.fromCharCode(13, 10);
const LF = String.fromCharCode(10);

type Entry = Record<string, unknown>;

function 登録(key: string, extra: Entry = {}): Entry {
  return {
    key,
    scope: "value",
    type: "設定",
    subject: "春人",
    predicate: key,
    before: "黒",
    after: "茶",
    beforeChapter: 1,
    afterChapter: 3,
    decidedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

function 控え(entries: unknown[], extra: Entry = {}): string {
  return JSON.stringify({ schemaVersion: 1, entries, ...extra }, null, 2) + LF;
}

interface Input {
  base?: string;
  ours: string;
  theirs: string;
  baseUnreadable?: boolean;
}

function 決める(input: Input) {
  return decideSettingsConflict({ path: FILE, ...input });
}

/** 決めた中身。決めなかったなら undefined */
function 中身(input: Input): (Entry & { entries: Entry[] }) | undefined {
  const decision = 決める(input);
  if (decision.side === "conflict") return undefined;
  const text =
    decision.side === "merged"
      ? decision.text
      : decision.side === "ours"
        ? input.ours
        : input.theirs;
  return JSON.parse(text) as Entry & { entries: Entry[] };
}

function 鍵(input: Input): unknown[] | undefined {
  return 中身(input)?.entries.map((entry) => entry.key);
}

/** 入れ替えても、合わせた件の集合が同じこと */
function 入れ替えても同じ(input: Input): void {
  const sorted = (value: Input) =>
    中身(value)
      ?.entries.map((entry) => JSON.stringify(entry))
      .sort();
  expect(sorted(input)).toBeDefined();
  expect(sorted({ ...input, ours: input.theirs, theirs: input.ours })).toEqual(sorted(input));
}

describe("共通の祖先があるとき", () => {
  test("両側で足した登録は両方残し、祖先・この端末・相手の順に並べる", () => {
    const input = {
      base: 控え([登録("祖先")]),
      ours: 控え([登録("祖先"), 登録("こちら")]),
      theirs: 控え([登録("祖先"), 登録("むこう")]),
    };
    expect(決める(input).side).toBe("merged");
    expect(鍵(input)).toEqual(["祖先", "こちら", "むこう"]);
    入れ替えても同じ(input);
  });

  test("片側だけが外した登録は戻さない", () => {
    const input = {
      base: 控え([登録("外す"), 登録("残す")]),
      ours: 控え([登録("残す"), 登録("こちら")]),
      theirs: 控え([登録("外す"), 登録("残す"), 登録("むこう")]),
    };
    expect(鍵(input)).toEqual(["残す", "こちら", "むこう"]);
    入れ替えても同じ(input);
  });

  test("両側が別々の登録を外したら、どちらも外す。両側が同じ登録を外しても戻さない", () => {
    const input = {
      base: 控え([登録("甲"), 登録("乙"), 登録("丙"), 登録("丁")]),
      ours: 控え([登録("乙"), 登録("丁")]),
      theirs: 控え([登録("甲"), 登録("丁")]),
    };
    expect(鍵(input)).toEqual(["丁"]);
    入れ替えても同じ(input);
  });

  test("片側が外し、もう片側が同じ鍵の中身を変えていたら訊く", () => {
    const input = {
      base: 控え([登録("甲")]),
      ours: 控え([登録("こちら")]),
      theirs: 控え([登録("甲", { after: "金" })]),
    };
    expect(決める(input).side).toBe("conflict");
    expect(決める({ ...input, ours: input.theirs, theirs: input.ours }).side).toBe("conflict");
  });

  test("同じ鍵の中身は、祖先から変えた側を採る（時刻が古くても）", () => {
    const changed = 登録("甲", { after: "金", decidedAt: "2026-11-01T00:00:00.000Z" });
    const input = {
      base: 控え([登録("甲")]),
      ours: 控え([登録("甲"), 登録("こちら")]),
      theirs: 控え([changed]),
    };
    expect(中身(input)?.entries).toEqual([changed, 登録("こちら")]);
    入れ替えても同じ(input);
  });

  test("両側とも変えた・別々に足した同じ鍵は、決めた時刻の新しいほう", () => {
    const older = { decidedAt: "2026-12-02T00:00:00.000Z", after: "赤" };
    const newer = { decidedAt: "2026-12-03T00:00:00.000Z", after: "青" };
    const input = {
      base: 控え([登録("変えた")]),
      ours: 控え([登録("変えた", older), 登録("足した", newer)]),
      theirs: 控え([登録("変えた", newer), 登録("足した", older)]),
    };
    expect(中身(input)?.entries).toEqual([登録("変えた", newer), 登録("足した", newer)]);
    入れ替えても同じ(input);
  });

  test.each([
    ["同じ", "2026-12-02T00:00:00.000Z", "2026-12-02T00:00:00.000Z"],
    ["片方が読めない", "きのう", "2026-12-02T00:00:00.000Z"],
    ["片方が無い", undefined, "2026-12-02T00:00:00.000Z"],
  ])("中身が違う同じ鍵で、決めた時刻が%sなら訊く", (_name, left, right) => {
    const input = {
      base: 控え([]),
      ours: 控え([登録("甲", { decidedAt: left, after: "赤" })]),
      theirs: 控え([登録("甲", { decidedAt: right, after: "青" })]),
    };
    expect(決める(input).side).toBe("conflict");
    expect(決める({ ...input, ours: input.theirs, theirs: input.ours }).side).toBe("conflict");
  });

  test("合わせた中身が片側と同じなら、その側を残す（書き直さない）", () => {
    const base = 控え([登録("甲")]);
    const more = 控え([登録("甲"), 登録("乙")]);
    expect(決める({ base, ours: more, theirs: base }).side).toBe("ours");
    expect(決める({ base, ours: base, theirs: more }).side).toBe("theirs");
  });

  test("並びだけが違う2つは同じとみなす（2台で別々に合わせても行き来しない）", () => {
    const decision = 決める({
      base: 控え([]),
      ours: 控え([登録("甲"), 登録("乙")]),
      theirs: 控え([登録("乙"), 登録("甲")]),
    });
    expect(decision.side).toBe("ours");
  });
});

describe("共通の祖先が無い・読めないとき", () => {
  test("両方で新しく作られたなら和を取る", () => {
    const input = {
      ours: 控え([登録("甲"), 登録("こちら")]),
      theirs: 控え([登録("甲"), 登録("むこう")]),
    };
    expect(鍵(input)).toEqual(["甲", "こちら", "むこう"]);
    入れ替えても同じ(input);
  });

  test.each([
    ["壊れている", { base: "<<<<<<< ours" }],
    ["形が違う", { base: JSON.stringify({ schemaVersion: 1 }) }],
    ["新しい形", { base: 控え([], { schemaVersion: 2 }) }],
    ["中身を取り出せない", { baseUnreadable: true }],
  ])("祖先があるのに%sなら、外した登録が戻りうるので訊く", (_name, base) => {
    const ours = 控え([登録("甲")]);
    const decision = 決める({ ...base, ours, theirs: 控え([登録("甲"), 登録("乙")]) });
    expect(decision.side).toBe("conflict");
    // 両側の件が同じなら、祖先が読めなくても訊くことが無い
    expect(決める({ ...base, ours, theirs: ours }).side).toBe("ours");
  });
});

describe("読めないもの・新しい形には触らない", () => {
  test.each([
    ["JSONとして壊れている", "{ こわれ"],
    ["entries が無い", JSON.stringify({ schemaVersion: 1 })],
    ["entries が配列でない", JSON.stringify({ schemaVersion: 1, entries: {} })],
    ["形の番号が新しい", 控え([登録("甲")], { schemaVersion: 2 })],
    ["形の番号が数でない", 控え([登録("甲")], { schemaVersion: "2" })],
  ])("片方の%sなら訊く", (_name, broken) => {
    const base = 控え([登録("甲")]);
    const good = 控え([登録("甲"), 登録("乙")]);
    expect(決める({ base, ours: good, theirs: broken }).side).toBe("conflict");
    expect(決める({ base, ours: broken, theirs: good }).side).toBe("conflict");
    // 祖先と片側が同じでも、読めない中身を「変わっていない側」として扱わない
    expect(決める({ base: broken, ours: broken, theirs: good }).side).toBe("conflict");
  });
});

describe("読み飛ばした件と、知らない欄を消さない", () => {
  test("鍵の無い件・同じ鍵の2件目・知らない欄が残り、読み飛ばした件は後ろに並ぶ", () => {
    const second = 登録("甲", { after: "2件目" });
    const input = {
      base: 控え([登録("甲")]),
      ours: 控え([登録("甲"), { memo: "手書き" }, 登録("乙", { note: "知らない欄" })], {
        追記: "上",
      }),
      theirs: 控え([登録("甲"), second, "文字だけ", 登録("丙")]),
    };
    expect(中身(input)).toEqual({
      schemaVersion: 1,
      entries: [
        登録("甲"),
        登録("乙", { note: "知らない欄" }),
        登録("丙"),
        { memo: "手書き" },
        second,
        "文字だけ",
      ],
      追記: "上",
    });
    入れ替えても同じ(input);
  });

  test("両側にある読み飛ばした件は、件数も変えない", () => {
    const skipped = [{ memo: "同じ" }, { memo: "同じ" }];
    const input = {
      base: 控え([...skipped]),
      ours: 控え([登録("甲"), ...skipped]),
      theirs: 控え([登録("乙"), ...skipped]),
    };
    expect(中身(input)?.entries).toEqual([登録("甲"), 登録("乙"), ...skipped]);
  });

  test("外した登録の2件目も一緒に外れる（残すと効き直す）", () => {
    const second = 登録("甲", { after: "2件目" });
    const input = {
      base: 控え([登録("甲"), second]),
      ours: 控え([登録("こちら")]),
      theirs: 控え([登録("甲"), second, 登録("むこう")]),
    };
    expect(鍵(input)).toEqual(["こちら", "むこう"]);
    入れ替えても同じ(input);
  });

  test("外した登録の2件目を、相手が新しく足していたら訊く", () => {
    const input = {
      base: 控え([登録("甲")]),
      ours: 控え([登録("こちら")]),
      theirs: 控え([登録("甲"), 登録("甲", { after: "2件目" })]),
    };
    expect(決める(input).side).toBe("conflict");
  });

  test("一番上の知らない欄を両側が違う値にしたら訊く", () => {
    const input = {
      base: 控え([], { 追記: "元" }),
      ours: 控え([登録("甲")], { 追記: "こちら" }),
      theirs: 控え([登録("乙")], { 追記: "むこう" }),
    };
    expect(決める(input).side).toBe("conflict");
  });
});

test("改行と末尾の形は、この端末の側に合わせる", () => {
  const toCrlf = (text: string) => text.split(LF).join(CRLF);
  const base = 控え([]);
  const ours = 控え([登録("甲")]);
  const theirs = 控え([登録("乙")]);
  const expected = 控え([登録("甲"), 登録("乙")]);
  expect(決める({ base, ours, theirs: toCrlf(theirs) })).toMatchObject({ text: expected });
  expect(決める({ base, ours: toCrlf(ours), theirs })).toMatchObject({ text: toCrlf(expected) });
  expect(決める({ base, ours: ours.trimEnd(), theirs })).toMatchObject({
    text: expected.trimEnd(),
  });
});

describe("ほかのファイルの扱いは変えない", () => {
  const input = {
    base: 控え([]),
    ours: 控え([登録("甲")]),
    theirs: 控え([登録("乙")]),
  };
  test.each([
    undefined,
    "短編/設定/keep_words.json",
    "短編/設定/iji_dokun_choices.json",
    "短編/設定/notation_choices.json",
    "短編/設定/custom_fields.json",
    "短編/設定/my_allowed_fact_contradictions.json",
  ])("%s は今までどおり訊く", (path) => {
    expect(decideSettingsConflict({ ...input, path })).toEqual(decideSettingsConflict(input));
    expect(decideSettingsConflict({ ...input, path }).side).toBe("conflict");
  });

  test("道の区切りが円記号でも、ファイル名で見分ける", () => {
    const path = FILE.split("/").join(String.fromCharCode(92));
    expect(decideSettingsConflict({ ...input, path }).side).toBe("merged");
  });
});

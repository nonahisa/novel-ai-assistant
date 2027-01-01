import { describe, expect, test } from "vitest";
import { findParenRubies, parenRubyLineMark, parenRubyWord, restoreParenRubies, rewriteParenRubies, spotsOf, undecidedParenRubies } from "../../../src/core/parenRuby";
import { parenRubyKeptFileBody, parseParenRubyKeptSet, withParenRubyKeepChanges } from "../../../src/models/parenRubyKept";
import { escapeNeopageParenRuby } from "../../../src/core/neopageParenRuby";

/** 丸括弧のルビ（設計書6.12.9）。作者の原稿を書き換えるので、選んでいない字が変わらないことを主に見る */
const words = (text: string) => findParenRubies(text).map(parenRubyWord);
const all = (text: string) => spotsOf(findParenRubies(text));

describe("見つける物", () => {
  test.each([
    ["全角と半角", "刻守（ときもり）と霧笛(むてき)", ["刻守（ときもり）", "霧笛（むてき）"]],
    ["カタカナの読み", "酒(アルコール)", ["酒（アルコール）"]],
    ["1行にいくつも", "港（みなと）の灯（ひ）", ["港（みなと）", "灯（ひ）"]],
    ["漢字の並びだけを親文字にする", "その刻守（ときもり）", ["刻守（ときもり）"]],
    ["縦線つきは、縦線からが親文字", "｜思い出（おもいで）", ["思い出（おもいで）"]],
    ["表の区切りの縦線は、親文字に入れない", "| 港（みなと） | 灯 |", ["港（みなと）"]],
    ["補足（中に漢字）", "時計（祖父の形見）", []],
    ["漢字のあとでない", "ふたり（かな）、「（まさか）」", []],
    ["混ざった括弧", "港（みなと)", []],
    ["中黒だけは傍点になってしまう", "港（・・）", []],
    ["長音だけ", "港（ーー）", []],
    ["もうルビになっている所", "{港|みなと}（みなと）と｜灯《ひ》（ひ）", []],
    ["傍点・ルビの読みの中", "《《港（みなと）》》と{{灯（ひ）}}", []],
    ["ルビにしない印（ネオページの逃がし）", "酒|(アルコール)", []],
    ["行をまたぐ括弧", "港（みな\nと）", []],
  ])("%s", (_name, text, expected) => {
    expect(words(text)).toEqual(expected);
  });

  test("題と頭書き・後書きは出さない", () => {
    expect(words("# 港（みなと）の話\n\n灯（ひ）\n")).toEqual(["灯（ひ）"]);
    expect(words("【タイトル】\n港（みなと）\n【本文】\n灯（ひ）\n")).toEqual(["灯（ひ）"]);
  });

  test("ネオページが勝手にルビにする所は、全部見つける（漢字と読みの範囲がずれていない）", () => {
    const text = "刻守（ときもり）、酒(ｱﾙｺｰﾙ)、々々（のま）、港（みなと・こう）";
    expect(findParenRubies(text)).toHaveLength(escapeNeopageParenRuby(text).split("|").length - 1);
  });
});

describe("直す", () => {
  test(".txt と .md で書き方を分け、選んでいない所は1字も変えない", () => {
    const text = "　刻守(ときもり)は酒（アルコール）を置いた。\n　刻守（ときもり）。\n";
    const [first] = all(text);
    expect(rewriteParenRubies(text, [first], "site-bar")).toEqual({
      text: "　｜刻守《ときもり》は酒（アルコール）を置いた。\n　刻守（ときもり）。\n",
      count: 1,
      missed: 0,
      lines: [{ before: "　刻守(ときもり)は酒（アルコール）を置いた。", after: "　｜刻守《ときもり》は酒（アルコール）を置いた。" }],
    });
    expect(rewriteParenRubies(text, [first], "internal").text).toContain("{刻守|ときもり}は酒（アルコール）");
  });

  test("縦線を2つにしない", () => {
    expect(rewriteParenRubies("｜霧笛(むてき)", all("｜霧笛(むてき)"), "site-bar").text).toBe("｜霧笛《むてき》");
  });

  test("選んだあとに前の行が増えても、同じ行を直す", () => {
    const [spot] = all("港（みなと）へ。\n");
    expect(rewriteParenRubies("足した行。\n港（みなと）へ。\n", [spot], "site-bar")).toMatchObject({ text: "足した行。\n｜港《みなと》へ。\n", count: 1 });
  });

  test("選んだあとにその行が変わった・同じ行が増えたら、直さずに数える", () => {
    const [spot] = all("港（みなと）へ。\n");
    for (const now of ["港（みなと）から。\n", "港（みなと）へ。\n港（みなと）へ。\n"]) {
      expect(rewriteParenRubies(now, [spot], "site-bar")).toEqual({ text: now, count: 0, missed: 1, lines: [] });
    }
  });

  test("同じ行がいくつもあっても、選んだ1つだけを直す", () => {
    const text = "港（みなと）。\nはい。\n港（みなと）。\n";
    expect(rewriteParenRubies(text, [all(text)[1]], "site-bar").text).toBe("港（みなと）。\nはい。\n｜港《みなと》。\n");
  });
});

describe("元へ戻す", () => {
  test("あとから書いた分を消さずに、直した行だけを元の字（全角・半角とも）へ戻す", () => {
    const text = "刻守(ときもり)と港（みなと）。\n次。\n";
    const done = rewriteParenRubies(text, all(text), "site-bar");
    expect(restoreParenRubies(done.text + "書き足した。\n", done.lines)).toEqual({ text: `${text}書き足した。\n`, count: 1, missed: 0 });
  });

  test("手を入れた行は戻さない", () => {
    const text = "港（みなと）。\n灯（ひ）。\n";
    const done = rewriteParenRubies(text, all(text), "site-bar");
    const edited = done.text.replace("》。\n｜灯", "》へ。\n｜灯");
    expect(restoreParenRubies(edited, done.lines)).toEqual({ text: "｜港《みなと》へ。\n灯（ひ）。\n", count: 1, missed: 1 });
  });

  test("元から同じ字の行があると、どれを直したか言えないので戻さない", () => {
    const text = "港（みなと）。\n｜港《みなと》。\n";
    const done = rewriteParenRubies(text, all(text), "site-bar");
    expect(restoreParenRubies(done.text, done.lines)).toEqual({ text: done.text, count: 0, missed: 1 });
  });
});

test("でたらめな本文で、選んだ所のほかは変わらず、戻すと元の本文になる", () => {
  let seed = 20261231;
  const random = (most: number): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * most);
  };
  const parts = ["港", "刻守", "（", "）", "(", ")", "みなと", "ヨル", "｜", "|", "《", "》", "{", "}", "、", "は", "・", "港（みなと）", "酒(アルコール)", "\n", "\n", "＃", "#", "【", "】", "タイトル"];
  let changed = 0;
  let undone = 0;
  for (let round = 0; round < 20_000; round++) {
    const text = Array.from({ length: 3 + random(25) }, () => parts[random(parts.length)]).join("");
    const found = findParenRubies(text);
    const picks = found.map(() => random(2) === 0);
    const spots = spotsOf(found);
    const notation = random(2) === 0 ? "site-bar" : "internal";
    const done = rewriteParenRubies(text, spots.filter((_, i) => picks[i]), notation);
    // 前から1つずつ作った答えと比べる
    let expected = "";
    let at = 0;
    for (const [i, one] of found.entries()) {
      if (!picks[i]) continue;
      expected += text.slice(at, one.start) + (notation === "internal" ? `{${one.base}|${one.reading}}` : `｜${one.base}《${one.reading}》`);
      at = one.end;
    }
    expect(done.text).toBe(expected + text.slice(at));
    expect(done.missed).toBe(0);
    changed += done.count;
    const back = restoreParenRubies(done.text, done.lines);
    if (back.missed === 0) {
      expect(back.text).toBe(text);
      if (done.count > 0) undone++;
    }
  }
  expect(changed).toBeGreaterThan(5_000);
  expect(undone).toBeGreaterThan(3_000);
}, 180_000);

describe("投稿用のコピーに残る丸括弧", () => {
  const body = "　刻守(ときもり)は港（みなと）へ。\r\n　港（みなと）の灯。\r\n";
  test("ルビにならないサイトで、決めていない所だけを数える", () => {
    expect(undecidedParenRubies(body, "kakuyomu", [])).toBe(3);
    expect(undecidedParenRubies(body, "alphapolis", [{ word: "港（みなと）", line: "", decidedAt: "" }])).toBe(1);
    expect(undecidedParenRubies(body, "kakuyomu", [{ word: "港（みなと）", line: parenRubyLineMark("港（みなと）", "　港（みなと）の灯。"), decidedAt: "" }])).toBe(2);
    // なろうでは、言い添えの丸括弧までルビになる
    expect(undecidedParenRubies(body, "narou", [])).toBe(3);
    // note はどのルビも括弧で書く
    for (const site of ["note", undefined] as const) expect(undecidedParenRubies(body, site, [])).toBe(0);
  });
});

describe("「そのまま」の出し入れ", () => {
  test("同じ所を何度変えても最後の答えだけが残り、変わらなければ書かない", () => {
    const set = parseParenRubyKeptSet({ schemaVersion: 1, kept: [{ word: "甲（こう）", line: "", decidedAt: "2026-12-01", 色: "赤" }, { word: "甲（こう）", line: "" }, "読めない件"] });
    const on = { on: true, word: "乙（おつ）", line: "" };
    const both = withParenRubyKeepChanges(set, [on, { ...on, on: false }, on], "2027-01-01")!;
    expect(parenRubyKeptFileBody(both)).toEqual({
      schemaVersion: 1,
      kept: [{ word: "甲（こう）", line: "", decidedAt: "2026-12-01", 色: "赤" }, { word: "乙（おつ）", line: "", decidedAt: "2027-01-01" }, { word: "甲（こう）", line: "" }, "読めない件"],
    });
    expect(withParenRubyKeepChanges(both, [on], "2027-01-02")).toBeUndefined();
    // 2件目も一緒に外す。残すと、次に読んだとき効き直す
    expect(parenRubyKeptFileBody(withParenRubyKeepChanges(set, [{ on: false, word: "甲（こう）", line: "" }], "")!).kept).toEqual(["読めない件"]);
  });
});

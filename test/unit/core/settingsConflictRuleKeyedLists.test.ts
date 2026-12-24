import * as fs from "node:fs";
import * as nodePath from "node:path";
import { describe, expect, test } from "vitest";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";

/**
 * 1ファイルに一覧を持つ作者の設定を、2台が別々に書き換えたときの合わせ方（設計書5.5.18）。
 *
 * いちばん守りたいのは、**どちらかの機械で足した件が黙って消えないこと**と、
 * **外した件が同期で黙って戻らないこと**。前は「どちらを残しますか」と訊き、片側を選ぶと、
 * もう片方で足した語がファイルから落ちていた（2026-12-24）。
 */

type Fields = Record<string, unknown>;

interface Case {
  name: string;
  base?: unknown;
  baseUnreadable?: boolean;
  ours: unknown;
  theirs: unknown;
  side: "ours" | "theirs" | "merged" | "conflict";
  words?: unknown[];
  swap: boolean;
}

/** 字ならそのままのファイルの中身、物なら製品が書く形の JSON（例の一覧の「説明」のとおり） */
const fileText = (value: unknown): string =>
  typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`;

/** 決めた答えと、残る中身（決めなかったなら無い） */
function settle(path: string, input: Pick<Case, "base" | "baseUnreadable" | "ours" | "theirs">) {
  const ours = fileText(input.ours);
  const theirs = fileText(input.theirs);
  const decided = decideSettingsConflict({
    path,
    ...(input.base === undefined ? {} : { base: fileText(input.base) }),
    ...(input.baseUnreadable === undefined ? {} : { baseUnreadable: input.baseUnreadable }),
    ours,
    theirs,
  });
  if (decided.side === "conflict") return { side: decided.side, reason: decided.reason };
  const text = decided.side === "merged" ? decided.text : decided.side === "ours" ? ours : theirs;
  return { side: decided.side, reason: decided.reason, value: JSON.parse(text) as Fields };
}

/** 並びを問わずに比べる形 */
const asSet = (items: unknown): string[] =>
  (items as unknown[]).map((item) => JSON.stringify(item)).sort();

describe("指摘対象外の語（設定/keep_words.json）——モバイル版と共有する例", () => {
  const FILE = "短編/設定/keep_words.json";
  // モバイル版の `test/fixtures/keepWordMergeCases.json` と同じ中身。片方だけ直すと2つの製品の
  // 決まりがずれるので、直すときは両方へ写す
  const { cases } = JSON.parse(
    fs.readFileSync(nodePath.join(__dirname, "../../fixtures/keepWordMergeCases.json"), "utf8")
  ) as { cases: Case[] };

  test("例は31件ある（読み落としていない）", () => {
    expect(cases).toHaveLength(31);
  });

  test.each(cases)("$name", (one) => {
    const decided = settle(FILE, one);
    expect(decided.side).toBe(one.side);
    if (one.words) expect(decided.value?.words).toEqual(one.words);
    // 作者に見せる理由と、作品のログに残る理由。空では何が起きたか分からない
    expect(decided.reason).not.toBe("");

    if (!one.swap) return;
    const swapped = settle(FILE, { ...one, ours: one.theirs, theirs: one.ours });
    // 並びだけ・形だけの違いは、入れ替えても「いま居る側を残す」（書き直さない）
    expect(swapped.side).toBe(one.side);
    if (one.side === "merged") {
      expect(asSet(swapped.value?.words)).toEqual(asSet(decided.value?.words));
    }
  });
});

/** 決めた答えを、入れ替えた答えと一緒に返す（どちらの機械で合わせても同じか） */
function bothWays(path: string, input: Pick<Case, "base" | "baseUnreadable" | "ours" | "theirs">) {
  return [settle(path, input), settle(path, { ...input, ours: input.theirs, theirs: input.ours })] as const;
}

describe("表記の決めごと（設定/notation_choices.json）——鍵は読み", () => {
  const FILE = "短編/設定/notation_choices.json";
  const choice = (surface: string, reading: string, extra: Fields = {}): Fields => ({
    surface,
    reading,
    decidedAt: "2026-12-01",
    ...extra,
  });
  const file = (...choices: unknown[]): Fields => ({ schemaVersion: 1, choices });
  const dekiru = choice("出来る", "できる");

  test("別々の読みを足したなら両方残し、片側で外した読みは戻さない", () => {
    const [decided, swapped] = bothWays(FILE, {
      base: file(dekiru, choice("事", "こと")),
      ours: file(dekiru, choice("分かる", "わかる")),
      theirs: file(dekiru, choice("事", "こと"), choice("綺麗", "きれい")),
    });
    expect(decided.side).toBe("merged");
    expect(decided.value?.choices).toEqual([dekiru, choice("分かる", "わかる"), choice("綺麗", "きれい")]);
    expect(asSet(swapped.value?.choices)).toEqual(asSet(decided.value?.choices));
  });

  test("同じ読みを違う表記に決めていたら、決めた日が違っても訊く（作者の決めが割れている）", () => {
    for (const base of [undefined, file(), file(choice("わかる", "わかる"))]) {
      const answers = bothWays(FILE, {
        base,
        ours: file(choice("分かる", "わかる", { decidedAt: "2026-12-02" })),
        theirs: file(choice("解る", "わかる", { decidedAt: "2026-12-05" })),
      });
      expect(answers.map((one) => one.side)).toEqual(["conflict", "conflict"]);
      expect(answers[0].reason).toContain("表記の決めごと");
    }
  });

  test("片側だけが決め直したなら、その側を採る", () => {
    const [decided] = bothWays(FILE, {
      base: file(dekiru),
      ours: file(dekiru, choice("分かる", "わかる")),
      theirs: file(choice("できる", "できる")),
    });
    expect(decided.value?.choices).toEqual([choice("できる", "できる"), choice("分かる", "わかる")]);
  });

  test("同じ読みを同じ表記に決めたなら、日付は新しいほう", () => {
    const [decided, swapped] = bothWays(FILE, {
      base: file(),
      ours: file(dekiru),
      theirs: file({ ...dekiru, decidedAt: "2026-12-03" }),
    });
    expect([decided.side, swapped.side]).toEqual(["theirs", "ours"]);
  });

  test("製品が書き直しただけの件（日付の欄を足した・空白を落とした）は、外したほうが効く", () => {
    const [decided] = bothWays(FILE, {
      base: file({ surface: "出来る ", reading: "できる" }),
      ours: file(),
      theirs: file({ surface: "出来る", reading: "できる", decidedAt: "" }, choice("綺麗", "きれい")),
    });
    expect(decided.value?.choices).toEqual([choice("綺麗", "きれい")]);
  });
});

describe("異字同訓の通す字（設定/iji_dokun_choices.json）——鍵は組と字", () => {
  const FILE = "短編/設定/iji_dokun_choices.json";
  const choice = (group: string, kanji: string, extra: Fields = {}): Fields => ({
    group,
    kanji,
    reading: "",
    decidedAt: "2026-12-01",
    ...extra,
  });
  const file = (...choices: unknown[]): Fields => ({ schemaVersion: 1, choices });

  test("同じ組の別の字は別の件。両側の足しを両方残し、片側で外した字は戻さない", () => {
    const [decided, swapped] = bothWays(FILE, {
      base: file(choice("kiku", "聞"), choice("miru", "観")),
      ours: file(choice("kiku", "聞"), choice("kiku", "聴")),
      theirs: file(choice("kiku", "聞"), choice("miru", "観"), choice("au", "逢")),
    });
    expect(decided.side).toBe("merged");
    expect(decided.value?.choices).toEqual([choice("kiku", "聞"), choice("kiku", "聴"), choice("au", "逢")]);
    expect(asSet(swapped.value?.choices)).toEqual(asSet(decided.value?.choices));
  });

  test("片側で外し、もう片側で書き換えた字は訊く", () => {
    const answers = bothWays(FILE, {
      base: file(choice("kiku", "聞")),
      ours: file(),
      theirs: file(choice("kiku", "聞", { memo: "台詞だけ" })),
    });
    expect(answers.map((one) => one.side)).toEqual(["conflict", "conflict"]);
  });

  test("字の無い件（製品が読み飛ばす件）も、消さずに後ろへ並べる", () => {
    const broken = { group: "kiku", memo: "書きかけ" };
    const [decided] = bothWays(FILE, {
      base: file(broken),
      ours: file(broken, choice("kiku", "聞")),
      theirs: file(broken, choice("au", "逢")),
    });
    expect(decided.value?.choices).toEqual([choice("kiku", "聞"), choice("au", "逢"), broken]);
  });
});

describe("どの一覧でも守ること", () => {
  const LISTS: Array<[string, string, unknown, unknown]> = [
    ["keep_words.json", "words", { word: "はよ" }, { word: "ほな" }],
    ["notation_choices.json", "choices", { surface: "出来る", reading: "できる" }, { surface: "事", reading: "こと" }],
    ["iji_dokun_choices.json", "choices", { group: "kiku", kanji: "聞" }, { group: "au", kanji: "逢" }],
    ["allowed_fact_contradictions.json", "entries", { key: "甲" }, { key: "乙" }],
  ];
  test.each(LISTS)("%s：新しい版で書かれた形・壊れた形・読めない祖先では、決めずに訊く", (name, field, one, other) => {
    const path = `短編/設定/${name}`;
    const file = (version: unknown, ...items: unknown[]): Fields => ({ schemaVersion: version, [field]: items });
    const ours = file(1, one);
    const theirs = file(1, other);
    expect(settle(path, { ours, theirs }).side).toBe("merged");
    for (const input of [
      { ours, theirs: file(2, other) },
      { ours: "{ こわれ", theirs },
      { ours, theirs: { schemaVersion: 1 } },
      { ours, theirs, baseUnreadable: true },
      { ours, theirs, base: "<<<<<<< HEAD" },
    ]) {
      expect(settle(path, input).side).toBe("conflict");
    }
  });

  test.each(LISTS)("%s：件とファイルの頭の知らない欄を落とさない", (name, field, one, other) => {
    const decided = settle(`短編/設定/${name}`, {
      ours: { schemaVersion: 1, [field]: [{ ...(one as Fields), 色: "赤" }] },
      theirs: { schemaVersion: 1, [field]: [other], 追記: "上" },
    });
    expect(decided.value).toEqual({
      schemaVersion: 1,
      [field]: [{ ...(one as Fields), 色: "赤" }, other],
      追記: "上",
    });
  });
});

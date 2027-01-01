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

describe("表記の決めごと・異字同訓の通す字——モバイル版へ渡せる例", () => {
  const { lists } = JSON.parse(
    fs.readFileSync(nodePath.join(__dirname, "../../fixtures/keyedListMergeCases.json"), "utf8")
  ) as { lists: Array<{ file: string; listField: string; cases: Array<Case & { entries?: unknown[] }> }> };
  const OTHER_SIDE = { ours: "theirs", theirs: "ours", merged: "merged", conflict: "conflict" } as const;

  test.each(lists.flatMap((list) => list.cases.map((one) => [list.file, one.name, list, one] as const)))(
    "%s：%s",
    (_file, _name, list, one) => {
      const path = `短編/設定/${list.file}`;
      const decided = settle(path, one);
      expect(decided.side).toBe(one.side);
      if (one.entries) expect(decided.value?.[list.listField]).toEqual(one.entries);
      if (!one.swap) return;
      const swapped = settle(path, { ...one, ours: one.theirs, theirs: one.ours });
      expect(swapped.side).toBe(OTHER_SIDE[one.side]);
      if (one.entries) expect(asSet(swapped.value?.[list.listField])).toEqual(asSet(one.entries));
    }
  );
});

describe("どの一覧でも守ること", () => {
  const LISTS: Array<[string, string, unknown, unknown]> = [
    ["keep_words.json", "words", { word: "はよ" }, { word: "ほな" }],
    ["notation_choices.json", "choices", { surface: "出来る", reading: "できる" }, { surface: "事", reading: "こと" }],
    ["iji_dokun_choices.json", "choices", { group: "kiku", kanji: "聞" }, { group: "au", kanji: "逢" }],
    ["allowed_fact_contradictions.json", "entries", { key: "甲" }, { key: "乙" }],
    ["paren_ruby_kept.json", "kept", { word: "港（みなと）", line: "" }, { word: "港（みなと）", line: "0123" }],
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

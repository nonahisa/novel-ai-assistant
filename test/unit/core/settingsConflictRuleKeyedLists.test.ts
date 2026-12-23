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

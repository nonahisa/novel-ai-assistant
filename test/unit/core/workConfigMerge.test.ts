import * as fs from "node:fs";
import * as nodePath from "node:path";
import { describe, expect, test } from "vitest";
import { classifyConflicts } from "../../../src/core/divergenceScan";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";

/**
 * 作品の設定（`.aiwriter/config.json`）を、2台が別々に書き換えたときの合わせ方（設計書5.5.18）。
 *
 * 前は「自動で書かれるもの」に入っていて、訊かれずにこのパソコンの側だけになっていた。告知のハッシュタグ・
 * シリーズ・種類・名前の系統・メモの印は、どれも作者が決めたものである（2026-12-24）。
 */

const FILE = "短編/.aiwriter/config.json";

interface Case {
  name: string;
  base?: unknown;
  baseUnreadable?: boolean;
  ours: unknown;
  theirs: unknown;
  side: "ours" | "theirs" | "merged" | "conflict";
  value?: unknown;
  swap: boolean;
}
const { cases } = JSON.parse(
  fs.readFileSync(nodePath.join(__dirname, "../../fixtures/workConfigMergeCases.json"), "utf8")
) as { cases: Case[] };

const fileText = (value: unknown): string =>
  typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`;

function settle(one: Pick<Case, "base" | "baseUnreadable" | "ours" | "theirs">) {
  const [ours, theirs] = [fileText(one.ours), fileText(one.theirs)];
  const decided = decideSettingsConflict({
    path: FILE,
    ...(one.base === undefined ? {} : { base: fileText(one.base) }),
    ...(one.baseUnreadable === undefined ? {} : { baseUnreadable: one.baseUnreadable }),
    ours,
    theirs,
  });
  if (decided.side === "conflict") return { side: decided.side, reason: decided.reason };
  const text = decided.side === "merged" ? decided.text : decided.side === "ours" ? ours : theirs;
  return { side: decided.side, reason: decided.reason, value: JSON.parse(text) as unknown };
}

describe("作品の設定の合わせ（例は test/fixtures/workConfigMergeCases.json）", () => {
  test.each(cases)("$name", (one) => {
    const decided = settle(one);
    expect(decided.side).toBe(one.side);
    if (one.value !== undefined) expect(decided.value).toEqual(one.value);
    if (!one.swap) return;
    const swapped = settle({ ...one, ours: one.theirs, theirs: one.ours });
    expect(swapped.side === "conflict").toBe(one.side === "conflict");
    if (one.value !== undefined) expect(swapped.value).toEqual(one.value);
  });

  test("note の記事の印：片側だけが決めたらそちら、「はい」と「いいえ」に分かれたら訊く（設計書6.69）", () => {
    const base = { schemaVersion: "0.1", workTitle: "日々", manuscriptDir: "本文", settingsDir: "設定", createdAt: "x" };
    const no = { ...base, noteArticles: false };
    // 「いいえ」を、決めていないのと同じに読まない
    expect(settle({ base, ours: base, theirs: no }).value).toEqual(no);
    const split = settle({ base, ours: { ...base, noteArticles: true }, theirs: no });
    expect(split.side).toBe("conflict");
    expect(split.reason).toContain("note の記事");
  });

  test("訊くときは、どの欄が違うかを作者に分かる言葉で言う", () => {
    const one = cases.find((item) => item.name.startsWith("ハッシュタグを"));
    expect(settle(one as Case).reason).toContain("告知の設定");
  });
});

test("「自動で書かれるもの」ではなく、設定の側に数える（訊かずにこのパソコンの側にしない）", () => {
  expect(classifyConflicts([FILE])).toEqual({
    autoWritten: [],
    appendOnly: [],
    settings: [FILE],
    manuscripts: [],
  });
});

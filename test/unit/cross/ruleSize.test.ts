import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

/**
 * 決まりの大きさの上限（作者 2026-12-25「減らす前に足さないことが重要」）。
 * 会話を圧縮したあとに戻るスキルは、1つにつき先頭の5,000トークンまで。それより長いと後ろの決まりが消える。
 * 落ちたら上限を上げず、ある作業のときだけ要る行を同じフォルダーの 手順.md へ移すか、代わりの行を外す
 */
const SKILL_LIMIT = 13_000;
const CLAUDE_MD_LIMIT = 11_000;
const sizeOf = (path: string) => Buffer.byteLength(readFileSync(path, "utf8").replace(/\r\n/g, "\n"));

test.each(readdirSync(".claude/skills"))("スキル %s の SKILL.md は、圧縮のあとも全部戻る大きさ", (name) => {
  expect(sizeOf(`.claude/skills/${name}/SKILL.md`)).toBeLessThanOrEqual(SKILL_LIMIT);
});

test("CLAUDE.md は上限を超えない", () => {
  expect(sizeOf("CLAUDE.md")).toBeLessThanOrEqual(CLAUDE_MD_LIMIT);
});

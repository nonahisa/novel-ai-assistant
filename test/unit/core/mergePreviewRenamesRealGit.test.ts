import { afterAll, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as os from "node:os";
import { execFileSync } from "node:child_process";
import { runGit } from "../../../src/core/git";
import { mergeTreeArgs, parseMergeTree } from "../../../src/core/mergePreview";

/**
 * 2台で名前を変えた話の衝突を、本物の git の答えで数える（設計書5.5.18 ①）。
 * **1組は1件に数えるが、別の話の分まで引いて0件にしない**（0件だと「衝突はありません」と出る）
 */
const home = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-merge-count-"));
afterAll(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const story = (which: string): string => Array.from({ length: 12 }, (_, line) => `話${which}の${line}行目、ここは${which}の文。`).join("\n") + "\n";
const [A, B, C] = ["甲", "乙", "丙"].map(story);

async function count(name: string, base: object, here: object, there: object): Promise<string[]> {
  const folder = nodePath.join(home, name);
  fs.mkdirSync(folder);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "試験"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]]) git("config", key, value);
  const record = (files: object): void => {
    for (const one of fs.readdirSync(folder)) if (one !== ".git") fs.rmSync(nodePath.join(folder, one));
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(nodePath.join(folder, file), text as string);
    git("add", "-A");
    git("commit", "-qm", "記録");
  };
  record(base);
  git("checkout", "-qb", "there");
  record(there);
  git("checkout", "-q", "main");
  record(here);
  const preview = parseMergeTree(await runGit(mergeTreeArgs("main", "there"), folder, 30_000));
  expect(preview.kind).toBe("conflicted");
  return [...preview.conflicts].sort();
}

test.each([
  ["1つの話を別々の名前に変えたら1件", { "a.txt": A }, { "c.txt": A }, { "d.txt": A }, ["c.txt"]],
  ["2つの話を互い違いの名前に変えたら、0件でなく2件", { "a.txt": A, "b.txt": B }, { "c.txt": A, "d.txt": B }, { "d.txt": A, "c.txt": B }, ["c.txt", "d.txt"]],
  ["番号をずらして変えたら、ぶつかった名前を落とさない", { "a.txt": A, "b.txt": B }, { "3.txt": A, "4.txt": B }, { "4.txt": A, "5.txt": B }, ["3.txt", "4.txt"]],
  ["もう1台の名前に、このパソコンの新しい話があれば、それも数える", { "a.txt": A }, { "c.txt": A, "d.txt": C }, { "d.txt": A }, ["c.txt", "d.txt"]],
])("%s", { timeout: 60_000 }, async (name, base, here, there, expected) => {
  expect(await count(name, base, here, there)).toEqual(expected);
});

import { afterEach, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { pullFastForwardAutostash, readSyncStatus, runGit, type GitSyncStatus } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { pullBeforeRecording } from "../../../src/features/gitSync";

/**
 * 2台で同じ話の同じ行を直したときの［保存・同期］（設計書5.5.18。2026-12-23）。
 *
 * **本物の git で確かめる。** `pull --ff-only --autostash` は、退避した書きかけを戻すときに
 * 食い違っても**終了コード0**を返す（git 2.51）。作り物の git は1を返していたので、試験は通るのに、
 * 本物では「取り込めた」と読み、競合マーカー入りの本文をそのまま記録して GitHub へ送っていた。
 */

let base: string | undefined;

afterEach(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  base = undefined;
});

const EPISODE = "第1話.txt";
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

function clone(root: string, name: string): string {
  git(root, "clone", "--quiet", "origin.git", name);
  const folder = nodePath.join(root, name);
  git(folder, "config", "user.name", "試験");
  git(folder, "config", "user.email", "test@example.invalid");
  git(folder, "config", "core.autocrlf", "false");
  return folder;
}
const write = (folder: string, text: string): void => fs.writeFileSync(nodePath.join(folder, EPISODE), text, "utf8");
const read = (folder: string): string => fs.readFileSync(nodePath.join(folder, EPISODE), "utf8");

/** もう1台が `theirs` を送ったあと、手元には記録していない `mine` がある形 */
async function twoMachines(theirs: string, mine: string): Promise<{ here: string; status: GitSyncStatus }> {
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-conflict-"));
  git(base, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  const there = clone(base, "there");
  git(there, "checkout", "--quiet", "-B", "main");
  write(there, "一行目\n二行目\n三行目\n四行目\n五行目\n六行目\n");
  git(there, "add", "-A");
  git(there, "commit", "--quiet", "-m", "最初の記録");
  git(there, "push", "--quiet", "-u", "origin", "main");
  const here = clone(base, "here");
  write(there, theirs);
  git(there, "commit", "--quiet", "-am", "もう1台の直し");
  git(there, "push", "--quiet");
  write(here, mine);
  git(here, "fetch", "--quiet");
  return { here, status: await readSyncStatus(here, runGit) };
}

const CONFLICT = [
  "一行目\nもう1台が直した二行目\n三行目\n四行目\n五行目\n六行目\n",
  "一行目\n手元で直した二行目\n三行目\n四行目\n五行目\n六行目\n",
] as const;

describe("記録の前の取り込みで、書きかけと食い違ったとき（本物の git）", () => {
  test("同じ行を直していたら、取り込めたと読まずに止める。両方の文は残る", async () => {
    const { here, status } = await twoMachines(...CONFLICT);
    expect(await pullBeforeRecording(here, status, runGit)).toEqual({ kind: "conflicted" });
    expect(read(here)).toContain("もう1台が直した二行目");
    expect(read(here)).toContain("手元で直した二行目");
    expect(git(here, "stash", "list").trim()).not.toBe("");
  });

  test("離れた行なら、両方の直しが入って先へ進む", async () => {
    const { here, status } = await twoMachines(
      "もう1台が直した一行目\n二行目\n三行目\n四行目\n五行目\n六行目\n",
      "一行目\n二行目\n三行目\n四行目\n五行目\n手元で直した六行目\n"
    );
    expect(await pullBeforeRecording(here, status, runGit)).toEqual({ kind: "pulled", behind: 1 });
    expect(read(here)).toBe("もう1台が直した一行目\n二行目\n三行目\n四行目\n五行目\n手元で直した六行目\n");
  });

  test("編集者へ渡すフォルダーの取り寄せも、同じ所で止まる", async () => {
    const { here } = await twoMachines(...CONFLICT);
    expect(await pullFastForwardAutostash(here, runGit)).toEqual({ ok: false, failure: { kind: "conflicted" } });
  });
});

describe("競合マーカーの残った本文は、どの道からも記録しない（本物の git）", () => {
  test("食い違ったまま記録を頼まれたら断り、履歴を増やさない", async () => {
    const { here } = await twoMachines(...CONFLICT);
    await pullFastForwardAutostash(here, runGit);
    const before = git(here, "rev-parse", "HEAD");
    const result = await commitAll(here, "記録", runGit);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("食い違ったまま");
    expect(git(here, "rev-parse", "HEAD")).toBe(before);
  });

  test("作者が手で印を消してあれば、記録できる", async () => {
    const { here } = await twoMachines(...CONFLICT);
    await pullFastForwardAutostash(here, runGit);
    write(here, "一行目\n両方を合わせた二行目\n三行目\n四行目\n五行目\n六行目\n");
    expect(await commitAll(here, "記録", runGit)).toEqual({ ok: true });
    expect(git(here, "status", "--porcelain").trim()).toBe("");
  });
});

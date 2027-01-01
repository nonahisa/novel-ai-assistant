import { describe, expect, test } from "vitest";
import type { GitCommandRunner } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { findUnreadableFolders, findUnreadablePaths, type EntryState } from "../../../src/core/recordGuard";

/**
 * 「読めない」を「消した」と記録しない（設計書5.5.22）。git の答えと、ファイルの調べを差し込んで見る。
 *
 * git for Windows は、知らない失敗（回線・ドライブ）を全部「無い」と読むので、本物のディスクでは起こせない。
 * 本物の git は `recordGuardRealGit.test.ts`。
 */

const NUL = String.fromCharCode(0);

/** 消えたという道を `rounds` の順に答える git。最後の答えを繰り返す */
function gitWithDeleted(rounds: string[][]): { run: GitCommandRunner; calls: string[] } {
  const calls: string[] = [];
  let asked = 0;
  const run: GitCommandRunner = async (args) => {
    calls.push(args.join(" "));
    if (args.includes("--deleted")) {
      const found = rounds[Math.min(asked++, rounds.length - 1)];
      return { code: 0, stdout: found.map((one) => one + NUL).join(""), stderr: "" };
    }
    if (args[0] === "rev-parse") return { code: 0, stdout: "C:/書庫\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}
const states = (table: Record<string, EntryState>) => async (absolute: string): Promise<EntryState> =>
  Object.entries(table).find(([name]) => absolute.endsWith(name))?.[1] ?? "gone";

describe("git が消えたと言う道を、1つずつ調べる", () => {
  test("在るファイル・調べに失敗したファイルがあれば、索引へ載せる前に止める", async () => {
    for (const state of ["present", "unreadable"] as const) {
      const { run, calls } = gitWithDeleted([["本文/第1話.txt", "本文/第2話.txt"]]);
      const result = await commitAll("C:/書庫", "記録", run, { stateOf: states({ "第2話.txt": state }) });
      expect(result.ok).toBe(false);
      expect(result.detail).toContain("本文/第2話.txt");
      expect(result.detail).not.toContain("本文/第1話.txt");
      expect(calls.some((line) => line.startsWith("add"))).toBe(false);
    }
  });

  test("本当に無いなら、今までどおり記録へ進む", async () => {
    const { run, calls } = gitWithDeleted([["本文/第1話.txt"]]);
    expect(await findUnreadablePaths("C:/書庫", run, states({}))).toEqual({ ok: true, value: [] });
    await commitAll("C:/書庫", "記録", run, { stateOf: states({}) });
    expect(calls.some((line) => line.startsWith("add -A"))).toBe(true);
  });

  test("書き戻しの最中の一瞬だけ無かった話は、待って見直すと在るので、止めない", async () => {
    const { run } = gitWithDeleted([["本文/第1話.txt"], []]);
    expect(await findUnreadablePaths("C:/書庫", run, states({ "第1話.txt": "present" }))).toEqual({ ok: true, value: [] });
  });

  test("git が答えなければ、消えた物は無いと決めずに止める", async () => {
    const run: GitCommandRunner = async (args) =>
      args.includes("--deleted") ? { code: 128, stdout: "", stderr: "fatal: 索引が壊れている" } : { code: 0, stdout: "", stderr: "" };
    expect(await commitAll("C:/書庫", "記録", run)).toMatchObject({ ok: false, detail: "fatal: 索引が壊れている" });
  });
});

describe("一覧を読めなかったフォルダー", () => {
  const warned = (folder: string, reason: string): string => `warning: could not open directory '${folder}': ${reason}\n`;
  const tracking = (prefix: string): GitCommandRunner => async (args) => ({
    code: 0,
    stdout: args.at(-1) === `:(top,literal)${prefix}` ? `${prefix}/第1話.txt${NUL}` : "",
    stderr: "",
  });

  test("前の記録に中身があるフォルダーだけを挙げる", async () => {
    const output =
      warned("書庫's/本文/", "Permission denied") +
      warned("System Volume Information/", "Permission denied") +
      "warning: in the working copy of 'memo.md', LF will be replaced by CRLF the next time Git touches it\n";
    expect(await findUnreadableFolders(output, "C:/書庫", tracking("書庫's/本文"))).toEqual({
      ok: true,
      value: ["書庫's/本文/"],
    });
  });

  test("調べている間に消えたフォルダーは、読めないと言わない", async () => {
    expect(await findUnreadableFolders(warned("本文/", "No such file or directory"), "C:/書庫", tracking("本文"))).toEqual({
      ok: true,
      value: [],
    });
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import { runGit } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { defaultReturnDeps, returnDecisionsIfFinished } from "../../../src/features/editingAutomation";
import { finishReviewAndReturn } from "../../../src/features/finishReview";
import { twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";
import { FileSystemError, workspace } from "../support/vscodeStub";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 台帳を読めないのに「できた」と言わない（2026-12-24。モバイル版で見つかった形の点検）。
 *
 * - 採否の自動の送り返し：提案の台帳を読めないと「未決0件」と読み、決め終えたことにして送り返していた
 * - 校閲終了・返却：鍵の台帳を読めないと「押さえている話は無い」と読み、校閲中のまま「返しました」と言っていた
 */

const screen = useRealFilesAndScreen();
const template = twoMachinesTemplate("作品が置き場");
const LOCKS = ".aiwriter/locks/locks.jsonl";
const PROPOSALS = ".aiwriter/proposals/proposals.jsonl";
const originalConfiguration = workspace.getConfiguration;
let two: TwoMachines;

beforeEach(() => {
  screen.reset();
  setFileReaderForTests(undefined);
  two = template.copy();
}, 60_000);
afterEach(() => {
  workspace.getConfiguration = originalConfiguration;
});

/** この名前で終わるファイルを、ほかのアプリがつかんでいて読めない */
function lockedByOtherApp(name: string): void {
  const read = workspace.fs.readFile as unknown as (uri: { fsPath: string }) => Promise<Uint8Array>;
  Object.assign(workspace.fs, {
    readFile: async (uri: { fsPath: string }) => {
      if (uri.fsPath.endsWith(name)) throw new FileSystemError("使用中です", "Unavailable");
      return read(uri);
    },
  });
}

describe("採否の自動の送り返し", () => {
  const notes: string[] = [];
  const deps = {
    ...defaultReturnDeps,
    hasPointer: async () => true,
    isEditorMode: () => false,
    resend: async () => ({ ok: true, detail: "" }),
    notifyDone: (text: string) => void notes.push(text),
    notifyFailure: (_work: unknown, detail: string) => void notes.push(`失敗：${detail}`),
  };
  beforeEach(() => {
    notes.length = 0;
    two.here.write(
      PROPOSALS,
      `${JSON.stringify({ kind: "proposal", id: "p1", time: "2026-12-24T00:00:00.000Z", proposer: "編集者", file: "本文/第1話.txt", line: 1, original: "一行目", target: "一", suggestion: "1", reason: "", category: "修正提案" })}\n`
    );
  });

  test("未決の提案があれば、送り返さない", async () => {
    expect(await returnDecisionsIfFinished(two.work, deps)).toBe("skipped");
  });

  test("提案の台帳を読めなければ、決め終えたと読まず、送り返したと言わない", async () => {
    lockedByOtherApp("proposals.jsonl");
    expect(await returnDecisionsIfFinished(two.work, deps)).toBe("failed");
    expect(notes.join()).toContain("proposals.jsonl");
    expect(notes.join()).not.toContain("送り返しました");
  });
});

describe("校閲終了・返却（本物の git）", { timeout: 60_000 }, () => {
  const acquire = { kind: "acquire", file: "本文/第1話.txt", holder: "編集者", holderKind: "editor", time: "2026-12-24T00:00:00.000Z", note: "" };
  const finish = () =>
    finishReviewAndReturn(two.work, { run: runGit, works: two.works, confirm: async () => true, whoAmI: async () => "編集者" });

  beforeEach(() => {
    workspace.getConfiguration = (() => ({
      get: <T>(key: string, fallback: T): T => (key === "mode" ? ("editor" as T) : fallback),
    })) as typeof workspace.getConfiguration;
    two.here.write(LOCKS, `${JSON.stringify(acquire)}\n`);
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "校閲の範囲");
    two.here.git("push", "-q", "origin", "HEAD:main");
  });

  test("読めるなら、鍵を外して返す", async () => {
    expect(await finish()).toMatchObject({ kind: "done", released: 1 });
    expect(two.remoteText(LOCKS).trim().split("\n")).toHaveLength(2);
  });

  test.each([
    ["鍵の台帳", "locks.jsonl"],
    ["提案の台帳", "proposals.jsonl"],
  ])("%sを読めなければ、返したと言わず、何も送らない", async (_name, file) => {
    two.here.write(PROPOSALS, "");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "台帳");
    two.here.git("push", "-q", "origin", "HEAD:main");
    const before = two.here.git("rev-parse", "HEAD");
    lockedByOtherApp(file);
    expect(await finish()).toMatchObject({ kind: "failed" });
    expect(screen.text()).toContain("返せませんでした");
    expect(screen.text()).toContain(file);
    expect(two.here.git("rev-parse", "HEAD")).toBe(before);
    expect(fs.readFileSync(`${two.here.work}/${LOCKS}`, "utf8").trim().split("\n")).toHaveLength(1);
  });
});

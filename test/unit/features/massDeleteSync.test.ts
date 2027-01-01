import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { runGit, readSyncStatus, type GitCommandRunner } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { AutoResender } from "../../../src/features/autoResend";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { PushRejectionMemory } from "../../../src/features/pushRejectionMemory";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { WorkEntry } from "../../../src/models/types";
import { configureTestRepo, git } from "../support/gitTemplate";
import { window } from "../support/vscodeStub";
import { removeTempFolder } from "../support/tempFolder";

vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));

/**
 * ［保存・同期］と自動の送り直しを、**本物の git** で通す（設計書5.5.22）。
 * GitHub 役（手元の裸の置き場）から話が消えないことを見る。
 */

let base: string;
let here: string;
let work: WorkEntry;
/** 窓・知らせに出た文と、確かめの窓への答え */
let shown: string[] = [];
let answer: string | undefined;

beforeEach(() => {
  setFileReaderForTests(undefined);
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yomenai_"));
  git(base, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  git(base, "clone", "--quiet", "origin.git", "here");
  here = nodePath.join(base, "here");
  configureTestRepo(here);
  git(here, "checkout", "--quiet", "-B", "main");
  fs.mkdirSync(nodePath.join(here, "本文"));
  for (let number = 1; number <= 6; number++) fs.writeFileSync(episode(number), `第${number}話の本文。\n`);
  git(here, "add", "-A");
  git(here, "commit", "--quiet", "-m", "最初の記録");
  git(here, "push", "--quiet", "-u", "origin", "main");
  work = { id: "w1", title: "書庫の作品", folderPath: here } as WorkEntry;
  shown = [];
  answer = undefined;
  const show = async (message: string, options: unknown, ...buttons: string[]): Promise<string | undefined> => {
    const detail = typeof options === "object" && options !== null ? (options as { detail?: string }).detail : undefined;
    shown.push([message, detail].filter(Boolean).join("\n"));
    const all = typeof options === "string" ? [options, ...buttons] : buttons;
    return all.includes("同期する") ? "同期する" : all.includes("自分で消した（同期する）") ? answer : undefined;
  };
  Object.assign(window, {
    withProgress: async (_: unknown, task: (progress: unknown, token: unknown) => unknown) =>
      task({ report: () => undefined }, { isCancellationRequested: false }),
    showInformationMessage: show,
    showWarningMessage: show,
    showErrorMessage: show,
  });
});
afterEach(() => removeTempFolder(base));

const episode = (number: number): string => nodePath.join(here, "本文", `第${number}話.txt`);
const onGithub = (): number =>
  git(nodePath.join(base, "origin.git"), "ls-tree", "-r", "-z", "--name-only", "main").split("\0").filter(Boolean).length;
const registry = () => ({ list: () => [work] }) as unknown as WorkRegistry;
const monitor = { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike;
const dropAll = (): void => fs.rmSync(nodePath.join(here, "本文"), { recursive: true });

describe("［保存・同期］", () => {
  test("まとめて消えた形で押したら訊き、［消していない］なら GitHub の話は残る。わけと戻し方を言う", async () => {
    dropAll();
    answer = "消していない（同期をやめる）";
    await syncAllWorks({ registry: registry(), monitor, run: runGit });
    expect(shown.some((one) => one.startsWith("原稿が6話、この端末で見つからなくなっています。"))).toBe(true);
    expect(onGithub()).toBe(6);
    const report = shown.at(-1) ?? "";
    expect(report).toContain("原稿が6話、この端末で見つからなくなっているため、同期を中止しました");
    expect(report).toContain("変更を破棄");
  });

  test("［自分で消した］なら、1回だけ訊いて送る", async () => {
    dropAll();
    answer = "自分で消した（同期する）";
    await syncAllWorks({ registry: registry(), monitor, run: runGit });
    expect(shown.filter((one) => one.includes("ご自身で削除しましたか？"))).toHaveLength(1);
    expect(onGithub()).toBe(0);
  });
});

describe("自動の送り直し", () => {
  const resender = (run: GitCommandRunner, rejections = new PushRejectionMemory()) => async () => {
    const status = await readSyncStatus(here, runGit);
    const one = new AutoResender({
      registry: registry(),
      monitor: { statusFor: () => status, refreshAll: async () => undefined, refresh: async () => status } as unknown as GitSyncMonitorLike,
      run,
      isSyncBusy: () => false,
      settings: () => ({ enabled: true, intervalMinutes: 5 }),
      rejections,
    });
    return one.attempt("interval");
  };

  test("ほかの道で消えた形のまま記録されていたら、訊かずに送らず、1回だけ知らせる", async () => {
    dropAll();
    git(here, "add", "-A");
    git(here, "commit", "--quiet", "-m", "ほかの道の記録");
    const attempt = resender(runGit);
    expect((await attempt())?.sent).toEqual([]);
    await attempt();
    expect(onGithub()).toBe(6);
    expect(shown.filter((one) => one.includes("原稿が6話、削除された形で記録に入っているため、GitHub への自動の送信を中止しました"))).toHaveLength(1);
  });

  test("［自分で消した］と答えたあと送れなかった分は、自動で送る", async () => {
    dropAll();
    answer = "自分で消した（同期する）";
    const offline: GitCommandRunner = async (args, cwd, timeoutMs, options) =>
      args[0] === "push" ? { code: 128, stdout: "", stderr: "fatal: unable to access" } : runGit(args, cwd, timeoutMs, options);
    await syncAllWorks({ registry: registry(), monitor, run: offline });
    expect(onGithub()).toBe(6);
    expect((await resender(runGit)())?.sent).toHaveLength(1);
    expect(onGithub()).toBe(0);
  });
});

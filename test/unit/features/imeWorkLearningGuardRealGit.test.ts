import * as fs from "node:fs";
import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { pullFastForward, readPendingPaths, readSyncStatus, runGit } from "../../../src/core/git";
import { commitAll, countTrackableFiles } from "../../../src/core/gitSetup";
import { workPaths } from "../../../src/core/workRegistry";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { copyForEditor } from "../../../src/features/shareWithEditor";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import { CONFIG, config, EPISODE, PLACE_SHAPES, episode, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";
import { workspace } from "../support/vscodeStub";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one]));
});

/**
 * 学習した文字変換の記録（`.aiwriter/ime/`）は、**ふつうは無いものとして扱う**（設計書5.5.23）。
 * 作品のフォルダーに在るだけでは、数えない・記録しない・送らない・訊かない・編集者へ渡さない。
 */
const screen = useRealFilesAndScreen();
const MINE = ".aiwriter/ime/0123456789abcdef.jsonl";
const THEIRS = ".aiwriter/ime/fedcba9876543210.jsonl";

describe.each(PLACE_SHAPES)("学習した文字変換の記録は、無いものとして扱う（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    two = template.copy();
  }, 60_000);
  const sync = async (): Promise<void> => {
    screen.answers.push("同期する");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
      autoResend: false,
    });
  };
  const inRemote = (): string => two.here.git("ls-tree", "-r", "--name-only", "-z", "origin/main");

  test("学習だけが在っても、未送信に数えず、同期するものは無い", async () => {
    two.here.write(MINE, "学習\n");
    const status = await readSyncStatus(two.here.work, runGit);
    expect(status).toMatchObject({ kind: "tracked", dirty: 0, dirtyHere: 0, ahead: 0 });
    expect(await countTrackableFiles(two.here.root, runGit)).toBe(0);
    expect(await readPendingPaths(two.here.root, status, runGit)).toEqual([]);
    const head = two.here.git("rev-parse", "HEAD");
    await sync();
    expect(screen.text()).toContain("同期するものはありませんでした");
    expect(two.here.git("rev-parse", "HEAD")).toBe(head);
  });

  test("原稿と一緒に在っても、記録にも GitHub にも入らない", async () => {
    two.here.write(MINE, "学習\n");
    two.here.write(EPISODE, episode("書き足し"));
    two.here.write("本文/第3話.txt", "新しい話\n");
    await sync();
    expect(two.remoteText(EPISODE)).toBe(episode("書き足し"));
    expect(two.remoteText("本文/第3話.txt")).toBe("新しい話\n");
    expect(inRemote()).not.toContain("aiwriter/ime");
    expect(two.here.read(MINE)).toBe("学習\n");
  });

  test("作品の中から記録しても、置き場ぜんぶが入り、学習だけが外れる", async () => {
    two.here.write(MINE, "学習\n");
    two.here.write(EPISODE, episode("書き足し"));
    expect((await commitAll(two.here.work, "記録", runGit)).ok).toBe(true);
    const names = two.here.git("show", "--name-only", "--format=", "-z", "HEAD");
    expect(names).toContain("第1話.txt");
    expect(names).not.toContain("aiwriter/ime");
  });

  test("記録にある学習を手元で消しても、消したと数えない・送らない", async () => {
    two.sendFromThere({ [THEIRS]: "もう1台の学習\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.here.remove(THEIRS);
    expect(await readSyncStatus(two.here.root, runGit)).toMatchObject({ dirty: 0 });
    two.here.write(EPISODE, episode("書き足し"));
    await sync();
    expect(inRemote()).toContain("fedcba9876543210.jsonl");
  });

  test("手元の学習が変わっていても、受信は止まらない（書きかけの原稿はそのまま）", async () => {
    two.sendFromThere({ [THEIRS]: "一\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [THEIRS]: "一\n二\n", [MINE]: "前に送った学習\n", "本文/第3話.txt": "もう1台の話\n" });
    two.here.write(THEIRS, "手元で壊れた\n");
    two.here.write(MINE, "置きっぱなし\n");
    expect(await pullFastForward(two.here.root, runGit)).toEqual({ ok: true });
    expect(two.here.read(THEIRS)).toBe("一\n二\n");
    expect(two.here.read(MINE)).toBe("前に送った学習\n");
  });

  test("原稿に書きかけがあるときの受信も、学習では止まらない", async () => {
    two.sendFromThere({ [THEIRS]: "一\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [THEIRS]: "一\n二\n" });
    two.here.write(THEIRS, "手元で壊れた\n");
    two.here.write(EPISODE, episode("書き足し"));
    await sync();
    expect(two.here.read(THEIRS)).toBe("一\n二\n");
    expect(two.remoteText(EPISODE)).toBe(episode("書き足し"));
    expect(screen.text()).not.toMatch(/残す文|食い違/u);
  });

  test.each([
    ["中身が違う", "あちらの学習\n"],
    ["あちらが消した", undefined],
  ])("学習が食い違っても訊かずに、あちらを取る（%s）", async (_name, theirs) => {
    two.sendFromThere({ [MINE]: "もと\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [MINE]: theirs, "本文/第3話.txt": "もう1台の話\n" });
    // ほかの git の道具で、手元の学習まで記録してしまった形
    two.here.write(MINE, "手元の学習\n");
    two.here.write(EPISODE, episode("書き足し"));
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "ほかの道具の記録");
    await sync();
    expect(screen.quickPicks).toEqual([]);
    expect(two.remoteText(EPISODE)).toBe(episode("書き足し"));
    expect(two.here.exists(MINE) ? two.here.read(MINE) : undefined).toBe(theirs);
  });

  test("編集者へ渡す写しに入らない", async () => {
    two.here.write(CONFIG, config("もと"));
    two.here.write(MINE, "学習\n");
    two.here.write(THEIRS, "学習\n");
    Object.assign(workspace.fs, {
      copy: async (from: { fsPath: string }, to: { fsPath: string }) => fs.cpSync(from.fsPath, to.fsPath, { recursive: true }),
    });
    const destination = nodePath.join(nodePath.dirname(two.here.root), "渡す写し");
    await copyForEditor(workPaths(two.work), destination, "本文", "設定");
    const copied = fs.readdirSync(destination, { recursive: true }).map((one) => String(one).replaceAll("\\", "/"));
    expect(copied).toContain(EPISODE);
    expect(copied.filter((one) => one.includes("ime"))).toEqual([]);
  });
});

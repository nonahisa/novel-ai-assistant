import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { runGit } from "../../../src/core/git";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { episode, PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type Machine, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * フォルダーごと2台で別々の名前に変えたときの、訊き方（設計書5.5.18 ①）。
 *
 * git は中の話を1つずつ「別々の名前に変えた」と渡すので、前は全部の話を1つずつ訊いていた。
 */
const screen = useRealFilesAndScreen();
const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";

describe.each(PLACE_SHAPES)("フォルダーを2台で別々の名前に変えたときは、フォルダーの名前を1回だけ訊く（%s・本物の git）", { timeout: 120_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  // 作品のフォルダーごと名前を変えられるのは書庫だけ。作品が置き場のときは、中の本文のフォルダーで見る
  const [before, here, there, first, second] =
    shape === "書庫"
      ? ["作品B", "作品B_手元", "作品B_もう1台", "本文/第1話.txt", "本文/第2話.txt"]
      : ["本文", "本文_手元", "本文_もう1台", "第1話.txt", "第2話.txt"];
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する（1件ずつ選ぶ）", "同期する", "1件ずつ選ぶ", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 120_000);

  const renameFolder = (machine: Machine, to: string, text?: string): void => {
    machine.git("mv", before, to);
    if (text !== undefined) fs.writeFileSync(nodePath.join(machine.root, to, first), text);
    machine.git("add", "-A");
    machine.git("commit", "-qm", `${to} に変えた`);
  };
  const renameBoth = (hereText?: string, thereText?: string): void => {
    renameFolder(two.there, there, thereText);
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("fetch", "-q");
    renameFolder(two.here, here, hereText);
    if (shape === "書庫") two.works[1] = { ...two.works[1], folderPath: nodePath.join(two.here.root, here) };
  };
  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  const tracked = (): string[] => two.here.git("-c", "core.quotePath=false", "ls-files").split("\n").filter(Boolean);
  /** フォルダーの中の、作者の物。自動の記録（編集の記録）は、訊かずに両方のフォルダーへ残す決まりなので除く */
  const inFolder = (folder: string): string[] =>
    tracked()
      .filter((file) => file.startsWith(`${folder}/`) && !file.includes(".aiwriter/history/"))
      .map((file) => file.slice(folder.length + 1));
  const read = (folder: string, file: string): string => fs.readFileSync(nodePath.join(two.here.root, folder, file), "utf8");
  const expectSent = (): void => {
    expect(two.here.git("status", "--porcelain").trim(), screen.text()).toBe("");
    expect(two.here.git("rev-parse", "HEAD"), screen.text()).toBe(two.here.git("rev-parse", "@{u}"));
    expect(two.here.git("log", "--all", "-p", "--format=%h")).not.toMatch(/^\+(<{7,}|>{7,})/m);
  };

  test.each([["左の名前", 0], ["右の名前", 1]] as const)("名前だけの違いなら、%sを1回選べば全部の話がそのフォルダーに入る", async (pick, index) => {
    renameBoth();
    const files = inFolder(here);
    expect(files.length).toBeGreaterThan(1);
    screen.picks.push(pick);
    await sync();
    expect(screen.quickPicks.map((one) => one.title)).toHaveLength(1);
    expect(screen.quickPicks[0].title).toContain(before);
    expect(inFolder([here, there][index])).toEqual(files);
    expect(inFolder([there, here][index])).toEqual([]);
    expectSent();
  });

  test.each([
    ["左の名前", "右の文", 0, THERE],
    ["左の名前", "左の文", 0, HERE],
    ["右の名前", "左の文", 1, HERE],
  ] as const)("%sを選び、同じ行も直した話で%sを選んでも、話は選んだフォルダーに入る", async (name, text, index, line) => {
    renameBoth(episode(HERE), episode(THERE));
    const files = inFolder(here);
    screen.picks.push(name, text);
    await sync();
    expect(screen.quickPicks).toHaveLength(2);
    expect(screen.quickPicks[1].title).toContain("第1話.txt");
    const chosen = [here, there][index];
    expect(read(chosen, first)).toBe(episode(line));
    expect(read(chosen, second)).toBe("別の話。\n");
    expect(inFolder(chosen)).toEqual(files);
    expect(inFolder([there, here][index])).toEqual([]);
    expectSent();
  });

  test("同じ行も直した話で「両方とも残す」なら、2台の文がそれぞれのフォルダーに残る", async () => {
    renameBoth(episode(HERE), episode(THERE));
    screen.picks.push("左の名前", "両方とも残す");
    await sync();
    expect(read(here, first)).toBe(episode(HERE));
    expect(read(there, first)).toBe(episode(THERE));
    expect(inFolder(there)).toEqual([first]);
    expectSent();
  });

  test("中のフォルダーも両方で変えていれば、訊くのは上のフォルダーの1回だけ。作品が2か所に割れない", async () => {
    const inner = nodePath.join(before, "章");
    fs.mkdirSync(nodePath.join(two.there.root, inner), { recursive: true });
    for (const name of ["ア", "イ"]) fs.writeFileSync(nodePath.join(two.there.root, inner, `${name}.txt`), `${name}の話。\n`.repeat(8));
    two.there.git("add", "-A");
    two.there.git("commit", "-qm", "章を足した");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("pull", "-q", "--ff-only");
    two.there.git("mv", inner, `${before}/章_もう1台`);
    two.here.git("mv", inner, `${before}/章_手元`);
    renameBoth();
    const files = inFolder(here);
    expect(files.some((file) => file.startsWith("章_手元/"))).toBe(true);
    screen.picks.push("左の名前", "右の名前");
    await sync();
    expect(screen.quickPicks).toHaveLength(1);
    expect(inFolder(here)).toEqual(files);
    expect(inFolder(there)).toEqual([]);
    expectSent();
  });

  test.each([["左の名前", 0], ["右の名前", 1]] as const)("[ ] のある名前の話があっても、手元だけで足した話は%sで残る", async (pick, index) => {
    fs.writeFileSync(nodePath.join(two.there.root, before, nodePath.dirname(first), "第[3]話.txt"), "かっこの話。\n".repeat(8));
    two.there.git("add", "-A");
    two.there.git("commit", "-qm", "足した");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("pull", "-q", "--ff-only");
    const added = nodePath.posix.join(nodePath.posix.dirname(first), "第3話.txt");
    fs.writeFileSync(nodePath.join(two.here.root, before, added), "手元だけの話。\n");
    renameBoth();
    screen.picks.push(pick);
    await sync();
    expect(read(here, added)).toBe("手元だけの話。\n");
    expect(tracked()).toContain(`${here}/${added}`);
    expect(inFolder([here, there][index])).toContain(nodePath.posix.join(nodePath.posix.dirname(first), "第[3]話.txt"));
    expectSent();
  });

  test("「1件ずつ選ぶ」なら、今までどおり1件ずつ訊く", async () => {
    renameBoth();
    const files = inFolder(here);
    screen.picks.push("1件ずつ選ぶ", ...Array.from({ length: 12 }, () => "左の名前"));
    await sync();
    expect(screen.quickPicks.length).toBeGreaterThan(2);
    expect(inFolder(here)).toEqual(files);
    expect(inFolder(there)).toEqual([]);
    expectSent();
  });

  test("選ばずにやめれば、手元の名前のまま。送らない", async () => {
    renameBoth(episode(HERE), episode(THERE));
    const files = inFolder(here);
    const remote = two.here.git("rev-parse", "origin/main");
    screen.picks.push("左の名前", undefined as never);
    screen.answers.push("そろえるのをやめる");
    await sync();
    expect(inFolder(here)).toEqual(files);
    expect(inFolder(there)).toEqual([]);
    expect(read(here, first)).toBe(episode(HERE));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    two.here.git("fetch", "-q");
    expect(two.here.git("rev-parse", "origin/main")).toBe(remote);
  });
});

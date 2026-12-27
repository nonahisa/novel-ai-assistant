import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { runGit, settleAsIs, settleAsRemoved } from "../../../src/core/git";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { window } from "../support/vscodeStub";
import { EPISODE, episode, OTHER_EPISODE, PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 話の名前に半角の [ ] があるとき（設計書5.5.18 ①）。
 *
 * git は渡された道の `[2]` を「2 のどれか1字」と読むので、`第[2]話.txt` だけのつもりの命令が
 * `第2話.txt` にも当たり、別の話の直しや話そのものが消えていた（2026-12-27）。
 */
const screen = useRealFilesAndScreen();
const BRACKET = "本文/第[2]話.txt";
const HERE = episode("手元で直した二行目");
const THERE = episode("もう1台が直した二行目");

describe.each(PLACE_SHAPES)("名前に [ ] のある話が、別の話を巻き込まない（%s・本物の git）", { timeout: 120_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する（1件ずつ選ぶ）", "同期する", "次へ", "そろえるのをやめる");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 120_000);

  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  const duringPick = (at: number, act: () => void): void => {
    const picker = window.showQuickPick;
    let count = 0;
    window.showQuickPick = async (items: unknown, options?: unknown) => {
      const picked = await picker(items, options);
      if (++count === at) act();
      return picked;
    };
  };
  const recovered = (): string[] =>
    fs
      .readdirSync(two.here.work, { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile() && one.parentPath.includes(".novelai-recovery"))
      .map((one) => fs.readFileSync(nodePath.join(one.parentPath, one.name), "utf8"));

  test("選ぶのをやめて戻すとき、書き換えを控えるのはその話だけ", async () => {
    two.sendFromThere({ [EPISODE]: THERE, [BRACKET]: "もう1台が足した話。\n" });
    two.here.write(EPISODE, HERE);
    duringPick(1, () => {
      two.here.write(BRACKET, "足した話の直し。\n");
      two.here.write(OTHER_EPISODE, "窓の間に直した別の話。\n");
    });
    screen.picks.push(undefined as never);
    await sync();
    expect(two.here.read(EPISODE)).toBe(HERE);
    expect(two.here.read(OTHER_EPISODE)).toBe("窓の間に直した別の話。\n");
    expect(recovered()).toContain("足した話の直し。\n");
  });

  test("1件決めたあとでやめても、別の話の直しは原稿に残る", async () => {
    // 訊かれるのは名前の順。[ ] の話が先に決まるように、あとの話を足す
    const LAST = "本文/終章.txt";
    two.here.write(BRACKET, episode("二行目"));
    two.here.write(LAST, episode("二行目"));
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "足した");
    two.here.git("push", "-q", "origin", "HEAD:main");
    two.there.git("pull", "-q", "--ff-only", "origin", "main");
    two.sendFromThere({ [BRACKET]: THERE, [LAST]: THERE });
    two.here.write(BRACKET, HERE);
    two.here.write(LAST, HERE);
    duringPick(1, () => two.here.write(OTHER_EPISODE, "窓の間に直した別の話。\n"));
    screen.picks.push("左の文を残す", undefined as never);
    await sync();
    expect(screen.quickPicks.map((one) => one.title)[0]).toContain("第[2]話.txt");
    expect(screen.quickPicks).toHaveLength(2);
    expect(two.here.read(OTHER_EPISODE)).toBe("窓の間に直した別の話。\n");
    expect(fs.existsSync(nodePath.join(two.here.root, ".git", "MERGE_HEAD"))).toBe(false);
  });

  test("外す・決める命令は、名前のとおりの1件だけに当たる", async () => {
    two.here.write(BRACKET, "かっこの話。\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "足した");
    two.here.write(BRACKET, "かっこの話の直し。\n");
    two.here.write(OTHER_EPISODE, "別の話の直し。\n");
    expect((await settleAsIs(two.here.root, two.inRepo(BRACKET))).ok).toBe(true);
    const staged = (): string => two.here.git("-c", "core.quotePath=false", "diff", "--cached", "--name-only").trim();
    expect(staged()).toBe(two.inRepo(BRACKET));
    two.here.git("reset", "-q", "--hard");
    expect((await settleAsRemoved(two.here.root, two.inRepo(BRACKET))).ok).toBe(true);
    expect(staged()).toBe(two.inRepo(BRACKET));
    expect(two.here.exists(OTHER_EPISODE)).toBe(true);
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { sideFileName } from "../../../src/core/conflictFile";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { runGit } from "../../../src/core/git";
import { scanWork } from "../../../src/core/scanner";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { findLeftMarkers } from "../../../src/features/leftMarkers";
import {
  ConflictContentProvider,
  findConflictedFiles,
  resolveWorkConflicts,
  useConflictProvider,
} from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import { EPISODE, PLACE_SHAPES, episode, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * note の記事を取り込むとき、［別のファイルで追加］で置く写しは、競合の「両方とも残す」と同じ名前
 * （`<元の名前>.conflict-<日時>.md`）にする（設計書6.121）。**同期の食い違いではない**ので、同期のあとの知らせも、
 * 残す文を選ぶ画面も、これを見つけて「食い違いがあります」と言ってはいけない。本物の git で見る。
 */
const screen = useRealFilesAndScreen();
const ARTICLE = "本文/2026-11-28_春の雨.md";
const SIDE = `本文/${sideFileName("2026-11-28_春の雨.md", new Date(2026, 11, 24, 9, 15))}`;

describe.each(PLACE_SHAPES)("note の本文を横に置いた写し（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let provider: ConflictContentProvider;
  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    provider = new ConflictContentProvider();
    useConflictProvider(provider);
    two = template.copy();
    two.here.write(ARTICLE, "# 春の雨\n\n手元で書き直した本文。\n");
    two.here.write(SIDE, "# 春の雨\n\nnote から届いた本文。\n");
  }, 60_000);
  const sync = async (): Promise<void> => {
    screen.answers.push("同期する");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  };

  test("［保存・同期］は止まらず、食い違いとも言わない。写しも送られる", async () => {
    expect(SIDE).toContain(".conflict-");
    await sync();
    await sync();
    expect(two.remoteText(SIDE)).toBe("# 春の雨\n\nnote から届いた本文。\n");
    expect(screen.text()).not.toMatch(/食い違|2台|残す文を選ぶ|どちらの文/u);
    expect(screen.buttons).not.toContain("残す文を選ぶ");
    expect(await findLeftMarkers(two.here.root, two.works, runGit)).toEqual([]);
  });

  test("残す文を選ぶ画面の一覧にも、話の一覧にも出ない", async () => {
    await sync();
    screen.reset();
    expect(await findConflictedFiles(two.work, runGit)).toEqual([]);
    await resolveWorkConflicts(two.work, { provider });
    expect(screen.text()).toContain("どちらの文を残すか決まっていない話はありません");
    const names = (await scanWork(two.work)).episodes.map((one) => one.fileName);
    expect(names).toContain("2026-11-28_春の雨.md");
    expect(names.filter((name) => name.includes(".conflict-"))).toEqual([]);
  });

  test("ほかの話が本当に食い違っていても、一覧に出るのはその話だけ", async () => {
    two.here.write(EPISODE, episode("<<<<<<< HEAD\n手元\n=======\nもう1台\n>>>>>>> origin/main"));
    const files = (await findConflictedFiles(two.work, runGit)).map((one) => one.relativePath);
    expect(files).toEqual([EPISODE]);
  });
});

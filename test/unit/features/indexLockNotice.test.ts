import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * git の作業中の印（`index.lock`）が残った置き場で出る知らせ（設計書5.5.20）。本物の git。
 * 前は「fatal: Unable to create '…/index.lock': File exists.」だけが出て、作者には何のことか分からなかった。
 */
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("git の作業中の印が残っているとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    screen.answers.push("同期する");
    two = template.copy();
  }, 60_000);
  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });

  test.each(["記録するとき", "取り込むだけのとき", "2台の直しを合わせるとき"])("%s：わけと次の一手を日本語で言い、git の英語の文を出さない", async (when) => {
    if (when === "記録するとき") two.here.write(EPISODE, episode("書き足した二行目"));
    else two.sendFromThere({ [EPISODE]: episode("もう1台が直した二行目") });
    if (when === "2台の直しを合わせるとき") {
      two.here.write(OTHER_EPISODE, "手元で直して記録した別の話。\n");
      two.here.git("commit", "-qam", "手元の記録");
    }
    const before = two.here.read(EPISODE);
    fs.writeFileSync(nodePath.join(two.here.root, ".git", "index.lock"), "");

    await sync();

    expect(screen.text()).toContain("前の操作が途中で止まったまま");
    expect(screen.text()).toContain("もう一度お試しください");
    expect(screen.text()).not.toMatch(/fatal|Unable to create|削除|消して/);
    expect(two.here.read(EPISODE)).toBe(before);
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  EPISODE,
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
 * 同じ話を、2台で別々の名前に変えたとき（設計書5.5.18 ①）。
 *
 * git は新しい名前を2つとも「片方にしか無い」と渡してくる。1つずつ訊くと、左と右を別々に選んだときに
 * 両方とも消えた。同じ行も直していると、git は印を8文字で書き、7文字を探す見張りをすり抜けた（2026-12-25）。
 */
const screen = useRealFilesAndScreen();
const HERE_NAME = "本文/第1話_手元の題.txt";
const THERE_NAME = "本文/第1話_もう1台の題.txt";
const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";
/** git が書く印。名前の変更が絡むと、7文字より長い */
const ANY_MARKER = /^(<{7,}|>{7,})/m;

describe.each(PLACE_SHAPES)("同じ話を2台で別々の名前に変えたとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  const renameApart = (here: string, there: string): void => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: there });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, here);
  };
  const onlyNames = (...names: string[]): void => {
    for (const name of [EPISODE, HERE_NAME, THERE_NAME]) {
      expect(two.here.exists(name), name).toBe(names.includes(name));
    }
    for (const name of names) expect(two.here.read(name)).not.toMatch(ANY_MARKER);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  };

  test("訊くのは1回だけで、左を選べば手元の名前、右を選べばもう1台の名前で残る", async () => {
    for (const [pick, name] of [["左", HERE_NAME], ["右", THERE_NAME]] as const) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ");
      renameApart(episode("二行目"), episode("二行目"));
      screen.picks.push(pick, "右", "左");
      await sync();
      expect(screen.quickPicks).toHaveLength(1);
      onlyNames(name);
      expect(two.here.read(name)).toBe(episode("二行目"));
    }
  });

  test("離れた行をそれぞれ直していれば、どちらの名前でも両方の直しが入る", async () => {
    renameApart(episode(HERE), episode("二行目", "もう1台の六行目"));
    screen.picks.push("右");
    await sync();
    onlyNames(THERE_NAME);
    expect(two.here.read(THERE_NAME)).toBe(episode(HERE, "もう1台の六行目"));
  });

  test("同じ行も直していれば、選んだ側の名前と文で残り、印は入らない", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push("左", "左");
    await sync();
    onlyNames(HERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
  });

  test("「両方とも残す」なら、それぞれの名前に、それぞれの文が残る", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push("両方とも残す");
    await sync();
    onlyNames(HERE_NAME, THERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.read(THERE_NAME)).toBe(episode(THERE));
  });

  test("選ばずにやめれば、手元の名前と文のまま", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync();
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.exists(THERE_NAME)).toBe(false);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });
});

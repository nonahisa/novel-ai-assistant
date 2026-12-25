import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, resolveWorkConflicts, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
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

  test("Shift_JIS の話でも、選んだ側のバイトがそのまま残る", async () => {
    // 「あ」= 82 A0・「い」= 82 A2・「う」= 82 A4
    const sjis = (second: number): Uint8Array =>
      Uint8Array.from([0x82, 0xa0, 0x0d, 0x0a, 0x82, second, 0x0d, 0x0a, 0x82, 0xa0, 0x82, 0xa0, 0x0d, 0x0a, 0x82, 0xa0, 0x82, 0xa0, 0x82, 0xa0]);
    two.sendFromThere({ [EPISODE]: sjis(0xa0) as unknown as string });
    two.here.git("merge", "-q", "--ff-only", "@{u}");
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: sjis(0xa2) as unknown as string });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, sjis(0xa4));
    screen.picks.push("右");
    await sync();
    expect(two.here.bytes(THERE_NAME).equals(Buffer.from(sjis(0xa2)))).toBe(true);
    expect(two.here.exists(HERE_NAME)).toBe(false);
  });

  test("別の話の食い違いが混ざっていても、1組は1回だけ訊く", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE), [OTHER_EPISODE]: "もう1台の別の話。\n" });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, episode(HERE));
    two.here.write(OTHER_EPISODE, "手元の別の話。\n");
    screen.picks.push("右", "右");
    await sync();
    expect(screen.quickPicks).toHaveLength(2);
    onlyNames(THERE_NAME);
    expect(two.here.read(THERE_NAME)).toBe(episode(THERE));
    expect(two.here.read(OTHER_EPISODE)).toBe("もう1台の別の話。\n");
  });

  test("選ぶ間に手で直して保存したら、訊き直し、直した文は控えにも残る", async () => {
    renameApart(episode(HERE), episode(THERE));
    const byHand = episode("手で合わせた二行目");
    const { window } = await import("../support/vscodeStub");
    const pick = window.showQuickPick;
    let first = true;
    (window as { showQuickPick: unknown }).showQuickPick = async (...args: unknown[]) => {
      if (first) two.here.write(HERE_NAME, byHand);
      first = false;
      return (pick as (...given: unknown[]) => unknown)(...args);
    };
    screen.answers.push("もう一度選ぶ");
    screen.picks.push("左", "左");
    await sync();
    onlyNames(HERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(byHand);
    const recovery = nodePath.join(two.here.work, "本文/.novelai-recovery");
    const copies = fs.readdirSync(recovery).map((name) => fs.readFileSync(nodePath.join(recovery, name), "utf8"));
    expect(copies).toContain(byHand);
  });

  test("食い違ったまま止まった置き場でも、［残す文を選ぶ］から1回で決まる", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => two.here.git("merge", "--no-commit", "--no-ff", "@{u}")).toThrow();
    screen.picks.push("第1話", "左");
    await resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.exists(THERE_NAME)).toBe(false);
  });

  test("別々の話を同じ名前に変えて、中に長い印が残っても、印ごと送らない", async () => {
    const same = "本文/まとめ.txt";
    two.sendFromThere({ [EPISODE]: episode("もう1台の元の直し"), [OTHER_EPISODE]: undefined, [same]: "別の話。\nもう1台\n" });
    two.here.write(OTHER_EPISODE, "別の話。\n手元\n");
    two.here.remove(EPISODE);
    two.here.write(same, episode("手元の元の直し"));
    screen.picks.push("左", "左", "左");
    await sync();
    for (const name of two.here.git("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "@{u}").split("\n").filter(Boolean)) {
      expect(two.here.git("show", `@{u}:${name}`), name).not.toMatch(ANY_MARKER);
    }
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

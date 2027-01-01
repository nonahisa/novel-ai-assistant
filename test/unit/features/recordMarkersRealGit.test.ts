import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { GitSyncMonitor } from "../../../src/features/gitSync";
import type { WorkEntry } from "../../../src/models/types";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { ConflictContentProvider, resolveWorkConflicts, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import {
  CHARACTER,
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
 * 競合の印だけが本文に残り、git は食い違いと言わない形（設計書5.5.18 ①）。合わせる途中で電源が落ちた・
 * ほかの道具で「決まった」ことにした、で起きる。**前の記録に無かった印の組が増えるなら、記録も送信もしない。**
 */
const screen = useRealFilesAndScreen();
const HERE = "手元の二行目";
const THERE = "もう1台の二行目";
const marked = (sixth = "六行目"): string => episode(`<<<<<<< HEAD\n${HERE}\n=======\n${THERE}\n>>>>>>> origin/main`, sixth);

describe.each(PLACE_SHAPES)("印だけが本文に残った話（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let provider: ConflictContentProvider;
  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    provider = new ConflictContentProvider();
    useConflictProvider(provider);
    two = template.copy();
  }, 60_000);
  const sync = async (): Promise<void> => {
    screen.answers.push("同期する");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  };
  /** 知らせの［残す文を選ぶ］が渡した作品で、選ぶ画面を開いて決める */
  const chooseFromButton = async (): Promise<void> => {
    const pressed = screen.executed.filter((one) => one.command === "novelai.resolveConflicts").at(-1);
    screen.answers.length = 0;
    screen.picks.push("第1話.txt", "左の文を残す");
    await resolveWorkConflicts((pressed?.args[0] as { work: WorkEntry }).work, { provider });
  };
  const subjects = (): string[] => two.here.git("log", "--format=%s").trim().split("\n");

  test("［保存・同期］は記録も送信もせずに止め、［残す文を選ぶ］で決めれば送れる", async () => {
    two.here.write(EPISODE, marked());
    two.here.write(OTHER_EPISODE, "書き足した別の話。\n");
    await sync();
    expect(subjects()).toEqual(["最初の記録"]);
    expect(two.remoteText(EPISODE)).toBe(episode("二行目"));
    // 止める前の形へ戻す（索引に載せたままにしない）
    expect(two.here.git("diff", "--cached", "--name-only")).toBe("");
    expect(two.here.read(EPISODE)).toBe(marked());
    expect(screen.text()).toContain("（第1話.txt）、まだ記録していません。");
    expect(screen.buttons).toContain("残す文を選ぶ");

    // 知らせのボタンが渡す作品で開く（書庫では、印のある作品）
    screen.answers.push("残す文を選ぶ");
    await sync();
    await chooseFromButton();
    await sync();
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("書き足した別の話。\n");
  });

  test("作者がわざと書いた印の行なら、直し方のとおり行の頭に空白を入れれば記録して送れる", async () => {
    const lines = ["<<<<<<< 記号の飾り", "上の段", "=======", "下の段", ">>>>>>> 終わり"];
    two.here.write(EPISODE, episode(lines.join("\n")));
    await sync();
    expect(subjects()).toEqual(["最初の記録"]);
    expect(screen.text()).toContain("自分で書いた行なら、それぞれの行の頭に空白を入れて保存すると、記録できます。");
    expect(screen.text()).not.toContain("2台で同じ箇所を直した");

    const spaced = episode(lines.map((one) => (/^[<=>]/.test(one) ? ` ${one}` : one)).join("\n"));
    two.here.write(EPISODE, spaced);
    screen.reset();
    await sync();
    expect(two.remoteText(EPISODE)).toBe(spaced);
    expect(screen.buttons).not.toContain("残す文を選ぶ");
  });

  test("［記録してから取り込む］でも止める。書庫でほかの作品から押しても、ボタンは印のある作品を開く", async () => {
    // 作者の設定で、git の答える道が「呼んだフォルダーから」になっていても見落とさない
    two.here.git("config", "diff.relative", "true");
    two.sendFromThere({ [CHARACTER]: "{}\n" });
    two.here.write(EPISODE, marked());
    two.here.write(CHARACTER, "{ }\n");
    const monitor = new GitSyncMonitor({ list: () => two.works, onDidChange: () => ({ dispose: () => undefined }) } as never, {
      run: runGit,
    });
    screen.answers.push("記録してから取り込む", "残す文を選ぶ");
    try {
      await monitor.pull(two.works[0]);
      await vi.waitFor(() => expect(screen.executed.map((one) => one.command)).toContain("novelai.resolveConflicts"), 20_000);
    } finally {
      monitor.dispose();
    }
    expect(screen.text()).toContain("自分で書いた行なら、");
    expect(subjects()).toEqual(["最初の記録"]);
    await chooseFromButton();
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
  });

  describe("前の記録に無かった組が増えないものは、止めない", () => {
    const tail = Array.from({ length: 20 }, (_, index) => `${index + 7}行目\n`).join("");
    /** 前のバージョンが、印ごと記録して送った話 */
    const recordedBefore = (): void => {
      two.here.write(EPISODE, marked() + tail);
      two.here.git("commit", "-qam", "印ごと記録した");
      two.here.git("push", "-q");
    };
    const record = () => commitAll(two.here.root, "記録", runGit);

    test("前から印の残っている話を書き進めた・印のある段落を動かした・名前を変えて動かした", async () => {
      recordedBefore();
      two.here.write(EPISODE, marked("書き進めた六行目") + tail);
      expect(await record()).toEqual({ ok: true });
      // 印の行そのものが差分に出る形。組の数は増えていない
      two.here.write(EPISODE, tail + marked("書き進めた六行目"));
      expect(await record()).toEqual({ ok: true });
      two.here.git("mv", two.inRepo(EPISODE), two.inRepo("本文/第1話 題.txt"));
      two.here.write("本文/第1話 題.txt", marked("書き進めた六行目") + tail);
      expect(await record()).toEqual({ ok: true });
    });

    test("前から1組ある話に、もう1組増えたら止める", async () => {
      recordedBefore();
      two.here.write(EPISODE, marked() + tail + marked());
      expect(await record()).toMatchObject({ ok: false, undecided: [two.inRepo(EPISODE)] });
    });

    test("印の1行だけ・本文の中の飾りの線", async () => {
      two.here.write(EPISODE, episode("<<<<<<< 左の飾り"));
      two.here.write(OTHER_EPISODE, "前\n=======\n後\n");
      expect(await record()).toEqual({ ok: true });
    });

    test("もう1台から届いた、印の残った話を合わせている途中", async () => {
      two.sendFromThere({ [EPISODE]: marked() });
      two.here.write(OTHER_EPISODE, "手元の別の話。\n");
      two.here.git("commit", "-qam", "手元");
      two.here.git("merge", "-q", "--no-commit", "--no-ff", "origin/main");
      expect(await record()).toEqual({ ok: true });
    });
  });
});

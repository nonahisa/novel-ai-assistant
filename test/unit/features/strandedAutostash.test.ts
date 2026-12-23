import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import {
  EPISODE,
  LEDGER,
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
 * 前のバージョンの取り込みが途中で止まり、書きかけが `.git/MERGE_AUTOSTASH` だけに取り残された置き場
 * （設計書5.5.18 ①。2026-12-24）。`git stash list` にも出ない。
 *
 * **git は次の早送りや、ただの記録（commit）のあとに、それを勝手に当て直す。** 食い違えば原稿に競合の印が入る。
 * 本物の git で、印が入らないこと・書きかけがなくならないこと・作者に知らせることを見る。
 */

const screen = useRealFilesAndScreen();
const DRAFT = "止まる前に書いた二行目";

describe.each(PLACE_SHAPES)("取り残された書きかけがある置き場（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    screen.answers.push("同期する");
    two = template.copy();
  }, 60_000);

  /** 書きかけを退避した所で止まった形にする */
  function strand(file: string, body: string): void {
    two.here.write(file, body);
    const kept = two.here.git("stash", "create", "autostash").trim();
    two.here.git("checkout", "--", ":/");
    two.here.git("update-ref", "MERGE_AUTOSTASH", kept);
  }
  const sync = async (editor = false): Promise<void> => {
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
      ...(editor ? { editor } : {}),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const expectKept = (): void => {
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect(two.here.git("stash", "list", "--format=%gs").trim()).toBe("autostash");
    expect(two.here.git("show", `stash@{0}:${two.inRepo(EPISODE)}`)).toBe(episode(DRAFT));
  };

  test("もう1台の直しを取り込んでも、原稿に印を入れない。書きかけは退避に残り、話の名前を知らせる", async () => {
    strand(EPISODE, episode(DRAFT));
    two.sendFromThere({ [EPISODE]: episode("もう1台が直した二行目") });

    await sync();

    expect(two.here.read(EPISODE)).toBe(episode("もう1台が直した二行目"));
    expectKept();
    expect(screen.text()).toContain("第1話");
    expect(screen.buttons).toContain("退避の文を見る");
  });

  test("記録して送るだけのときも、記録のあとに古い書きかけを当て直させない", async () => {
    strand(EPISODE, episode(DRAFT));
    two.here.write(EPISODE, episode("そのあと書き直した二行目"));

    await sync();

    expect(two.here.read(EPISODE)).toBe(episode("そのあと書き直した二行目"));
    expect(two.remoteText(EPISODE)).toBe(episode("そのあと書き直した二行目"));
    expectKept();
  });

  test("［退避の文を見る］で、VS Code のスタッシュの一覧を開く。次の同期では、もう知らせない", async () => {
    strand(EPISODE, episode(DRAFT));
    two.here.write(OTHER_EPISODE, "書き足した。\n");
    screen.answers.push("退避の文を見る");
    await sync();
    expect(screen.executed.map((one) => one.command)).toContain("git.stashView");

    screen.shown.length = 0;
    two.here.write(OTHER_EPISODE, "もっと書き足した。\n");
    await sync();
    expect(screen.text()).not.toContain("書きかけ");
  });

  test("残っていたのが機械の記録だけなら、知らせない", async () => {
    strand(LEDGER, '{"at":"0"}\n{"at":"9"}\n');
    two.here.write(OTHER_EPISODE, "書き足した。\n");
    await sync();
    expect(two.here.git("stash", "list", "--format=%gs").trim()).toBe("autostash");
    expect(screen.buttons).not.toContain("退避の文を見る");
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import iconv from "iconv-lite";
import { runGit } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { runStartupHandoff } from "../../../src/features/handoffSync";
import { leftDraftMemory } from "../../../src/features/strandedDraftNotice";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import { workspace } from "../support/vscodeStub";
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
    // 覚えを空にする（同じ秒に同じ中身で作った退避は、別の試験でも同じ番号になる）
    leftDraftMemory.attach({ get: (_key, fallback) => fallback, update: async () => undefined });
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

  test("［退避の文を見る］で、残っている話を選ぶ一覧を出す。次の同期では、もう知らせない", async () => {
    strand(EPISODE, episode(DRAFT));
    two.here.write(OTHER_EPISODE, "書き足した。\n");
    screen.answers.push("退避の文を見る");
    await sync();
    await vi.waitFor(() => expect(screen.quickPicks.map((one) => one.title)).toContain("退避の文"));
    expect(screen.quickPicks.at(-1)?.items.map((one) => one.label)).toEqual(["第1話", "$(close) 取りやめる"]);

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

  test("作者の git の設定で退避が入っていても、合わせる間に保存した別の話を、git に退避させない", async () => {
    two.here.git("config", "merge.autoStash", "true");
    two.sendFromThere({ [EPISODE]: episode("もう1台の二行目") });
    two.here.write(EPISODE, episode("手元の二行目"));
    const saved = "合わせている間に保存した文。\n";
    let during = "";
    const racing: typeof runGit = async (args, ...rest) => {
      const merging = args.includes("merge") && args.includes("--no-commit");
      if (merging) two.here.write(OTHER_EPISODE, saved);
      const result = await runGit(args, ...rest);
      if (merging) during = two.here.read(OTHER_EPISODE);
      return result;
    };
    screen.picks.push("左の文を残す");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: racing,
    });
    // 退避されると、合わせ終わるまで（窓が出ている間ずっと）原稿が前の文に戻って見える
    expect(during).toBe(saved);
    expect(two.here.read(OTHER_EPISODE)).toBe(saved);
    expect(two.here.git("stash", "list")).toBe("");
  });

  /**
   * 退避（スタッシュ）の一覧に、製品の取り込みが作った退避が残っている置き場。1.32.0 までの［保存・同期］は、
   * 戻すときに食い違うと書きかけを退避に残し、残す文を選んだあともそのままにしていた
   */
  describe("退避の一覧に残っている書きかけ", () => {
    const startup = async (): Promise<void> => {
      const store: Record<string, unknown> = {};
      await runStartupHandoff({
        registry: { list: () => two.works } as unknown as WorkRegistry,
        monitor: {
          refreshAll: async () => undefined,
          refreshRepoRoots: async () => undefined,
          refresh: async () => ({ kind: "not_a_repo" }),
          statusFor: () => undefined,
        } as unknown as GitSyncMonitorLike,
        storage: {
          get: <T>(key: string) => store[key] as T | undefined,
          update: async (key: string, value: unknown) => void (store[key] = value),
        },
        run: runGit,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    /** `changes` を書いて退避し、原稿はもとへ戻す */
    function leave(changes: Record<string, string>, label = "autostash"): void {
      for (const [file, body] of Object.entries(changes)) two.here.write(file, body);
      const kept = two.here.git("stash", "create", label).trim();
      two.here.git("checkout", "--", ":/");
      two.here.git("stash", "store", "-m", label, kept);
    }
    const noticed = (): number => screen.shown.filter((one) => one.includes("書きかけ")).length;

    test("作品を開いたときに、今の本文に無い文が残っていれば、話の名前を出して1度だけ知らせる", async () => {
      leave({ [EPISODE]: episode(DRAFT), [LEDGER]: '{"at":"0"}\n{"at":"9"}\n' });
      const before = two.here.git("status", "--porcelain");
      await startup();
      expect(noticed()).toBe(1);
      expect(screen.text()).toContain("第1話");
      expect(screen.buttons).toContain("退避の文を見る");
      await startup();
      expect(noticed()).toBe(1);
      // 読むだけ。原稿も退避も変えない
      expect(two.here.git("status", "--porcelain")).toBe(before);
      expect(two.here.git("stash", "list", "--format=%gs").trim()).toBe("autostash");
    });

    test("UTF-16 の原稿（git が中身を比べずに済ませる形）でも、残っていれば知らせる", async () => {
      two.here.write(EPISODE, Buffer.from("\uFEFF一行目\r\n二行目\r\n", "utf16le"));
      two.here.git("commit", "-qam", "UTF-16 の原稿");
      two.here.write(EPISODE, Buffer.from("\uFEFF一行目\r\n書きかけの二行目\r\n", "utf16le"));
      const kept = two.here.git("stash", "create", "autostash").trim();
      two.here.git("checkout", "--", ":/");
      two.here.git("stash", "store", "-m", "autostash", kept);
      await startup();
      expect(noticed()).toBe(1);
    });

    test.each([
      ["もう今の本文に入っているなら、知らせない", true, 0],
      ["今の本文に無いなら、知らせる", false, 1],
    ])("Shift_JIS の原稿でも、残っていた文が%s", async (_name, kept, count) => {
      const sjis = (text: string): Buffer => iconv.encode(text, "Shift_JIS");
      two.here.write(EPISODE, sjis("一行目\r\n二行目\r\n"));
      two.here.git("commit", "-qam", "Shift_JIS の原稿");
      const draft = sjis("一行目\r\n「ソ」と表示した書きかけの二行目\r\n");
      two.here.write(EPISODE, draft);
      const id = two.here.git("stash", "create", "autostash").trim();
      two.here.git("checkout", "--", ":/");
      two.here.git("stash", "store", "-m", "autostash", id);
      if (kept) two.here.write(EPISODE, Buffer.concat([draft, sjis("三行目\r\n")]));
      await startup();
      expect(noticed()).toBe(count);
    });

    test("［保存・同期］のあとにも知らせる", async () => {
      leave({ [EPISODE]: episode(DRAFT) });
      two.here.write(OTHER_EPISODE, "書き足した。\n");
      await sync();
      expect(noticed()).toBe(1);
    });

    test.each([
      ["入っているのが機械の記録だけ", { [LEDGER]: '{"at":"0"}\n{"at":"9"}\n' }, "autostash", undefined],
      ["残っていた文が、もう今の本文に全部入っている", { [EPISODE]: episode(DRAFT) }, "autostash", episode(DRAFT, "六行目も直した")],
      ["作者が自分で作った退避", { [EPISODE]: episode(DRAFT) }, "あとで使う", undefined],
      ["頭に BOM のある原稿で、残っていた文が今の本文に入っている", { [EPISODE]: "\uFEFF直した一行目\n二行目\n" }, "autostash", "\uFEFF直した一行目\n二行目\n三行目\n"],
      ["違うのが行の頭と終わりの空白だけ（並べても差分に出ない）", { [EPISODE]: episode(DRAFT) }, "autostash", episode(`　${DRAFT} `)],
    ])("%sなら、知らせない", async (_name, changes, label, now) => {
      leave(changes as Record<string, string>, label);
      if (now) two.here.write(EPISODE, now);
      await startup();
      expect(noticed()).toBe(0);
    });

    test("今の本文を読めなかったら、無いと決めずに黙り、次に読めたときに知らせる", async () => {
      leave({ [EPISODE]: episode(DRAFT) });
      const read = workspace.fs.readFile;
      const { setFileReaderForTests: set, vscodeFileReaderForTests } = await import("../../../src/core/fileRead");
      set({ ...vscodeFileReaderForTests(), readFile: async () => Promise.reject(new Error("使用中です")) });
      await startup();
      expect(noticed()).toBe(0);
      set(undefined);
      workspace.fs.readFile = read;
      await startup();
      expect(noticed()).toBe(1);
    });

    test("調べる途中で落ちても、［保存・同期］は終わりの報告まで進む", async () => {
      two.here.write(OTHER_EPISODE, "書き足した。\n");
      const broken: typeof runGit = async (args, ...rest) => {
        if (args[0] === "stash") throw new Error("調べられない");
        return runGit(args, ...rest);
      };
      await syncAllWorks({
        registry: { list: () => two.works } as unknown as WorkRegistry,
        monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
        run: broken,
      });
      expect(two.remoteText(OTHER_EPISODE)).toBe("書き足した。\n");
      expect(screen.text()).toMatch(/送信|送りました/);
      expect(noticed()).toBe(0);
    });

    test("編集者モードでは知らせない", async () => {
      leave({ [EPISODE]: episode(DRAFT) });
      const original = workspace.getConfiguration;
      workspace.getConfiguration = (() => ({
        get: <T>(key: string, fallback: T): T => (key === "mode" ? ("editor" as T) : fallback),
      })) as typeof workspace.getConfiguration;
      try {
        await startup();
      } finally {
        workspace.getConfiguration = original;
      }
      expect(noticed()).toBe(0);
    });

    test("知らせた退避は、起動し直しても覚えている", async () => {
      const saved: Record<string, unknown> = {};
      const store = {
        get: <T>(key: string, fallback: T): T => (key in saved ? (saved[key] as T) : fallback),
        update: async (key: string, value: unknown) => void (saved[key] = value),
      };
      leftDraftMemory.attach(store);
      leave({ [EPISODE]: episode(DRAFT) });
      await startup();
      leftDraftMemory.attach(store);
      await startup();
      expect(noticed()).toBe(1);
      expect(Object.values(saved).flat()).toContain(two.here.git("rev-parse", "stash@{0}").trim());
    });
  });
});

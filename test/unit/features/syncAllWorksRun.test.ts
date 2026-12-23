import { beforeEach, describe, expect, test, vi } from "vitest";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitCommandRunner } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import type { SyncPresave } from "../../../src/features/presaveBeforeSync";
import type { WorkEntry } from "../../../src/models/types";
import { window } from "../support/vscodeStub";
import { cancelRunningTask } from "../../../src/views/progress";
import { isFastForward, noConflictAnswer, READ_UNMERGED, syncStepOf } from "../support/conflictCheck";

// 作品のフォルダーは在るものとして扱う（作り物の道はディスクに無い）。無いときの決まりは
// `syncAllWorksMissingWork.test.ts`・`syncLog.test.ts` が見る（2026-11-14）
vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));

/**
 * 「作品をすべて同期」を、作り物の git で一通り走らせる（設計書5.5.14）。
 *
 * 実機確認リスト A-15 のうち、**画面に出る中身**——確認が何回出るか、
 * 進捗に何と書くか、どの順に git を呼ぶか、中止したときに何も起きないか
 * ——を機械で見るためのもの。QuickPick や通知が実際に画面へ出ることは
 * 実機に残る。
 *
 * **本物の git は呼ばない。** ここで確かめたいのは手順の並びであって、
 * git そのものの振る舞いではない（そちらは `resolveDivergence.test.ts` が
 * 本物のリポジトリで見ている）。
 */

const library = "C:/書庫";

/** 同じ置き場（書庫）に入っている2作品 */
const works: WorkEntry[] = [
  { id: "w1", title: "いじめられっ子", folderPath: "C:/書庫/いじめられっ子" },
  { id: "w2", title: "ハイエルフ未亡人", folderPath: "C:/書庫/ハイエルフ未亡人" },
] as WorkEntry[];

const registry = { list: () => works } as unknown as WorkRegistry;

let refreshedAll = 0;
const monitor = {
  refreshAll: async () => {
    refreshedAll += 1;
  },
} as unknown as GitSyncMonitorLike;

/** 呼ばれた git の副コマンド（順番どおり） */
let calls: string[][] = [];

/**
 * 記録するものが2件あり、1件遅れていて、1件送っていない置き場。
 *
 * 記録・取り込み・送信の3つが全部立つので、**順番が見える。**
 */
const busyRepo: GitCommandRunner = async (args) => {
  const clean = noConflictAnswer(args);
  if (clean) return clean;
  calls.push(args);
  const joined = args.join(" ");
  if (args[0] === "--version") {
    return { code: 0, stdout: "git version 2.55", stderr: "" };
  }
  // 作業ツリーの中かと根は1回で読む（2行出る。2026-10-29）
  if (joined === "rev-parse --is-inside-work-tree --show-toplevel") {
    return { code: 0, stdout: `true\n${library}`, stderr: "" };
  }
  if (joined === "rev-parse --show-toplevel") {
    return { code: 0, stdout: library, stderr: "" };
  }
  // 記録できる件数（未追跡も含めて数える）。作業ツリーは「きれい」に見せる
  // ——取り込みは未記録の変更が残っていると走らない決まりだからである
  if (joined === "status --porcelain --untracked-files=all") {
    return { code: 0, stdout: " M 本文/001.txt\n M 本文/002.txt\n", stderr: "" };
  }
  // この回に関わる作品を決める材料（作者の指摘、2026-10-12 夜）。
  // 書きかけは「いじめられっ子」の中だけ。ハイエルフ未亡人には何も無い
  if (joined === "status --porcelain -z --untracked-files=all") {
    return {
      code: 0,
      stdout: " M いじめられっ子/本文/001.txt\u0000 M いじめられっ子/本文/002.txt\u0000",
      stderr: "",
    };
  }
  if (args[0] === "status") return { code: 0, stdout: "", stderr: "" };
  // 送信待ち・取り込み待ちの道。書庫の直下だけ（どの作品にも当たらない）
  if (joined.startsWith("diff --name-only -z")) {
    return { code: 0, stdout: "README.md\u0000", stderr: "" };
  }
  if (joined === "remote") return { code: 0, stdout: "origin", stderr: "" };
  if (args[0] === "symbolic-ref") return { code: 0, stdout: "main", stderr: "" };
  if (joined.startsWith("rev-parse --abbrev-ref")) {
    return { code: 0, stdout: "origin/main", stderr: "" };
  }
  if (args[0] === "rev-list") return { code: 0, stdout: "1\t1", stderr: "" };
  if (args[0] === "config") return { code: 0, stdout: "作者", stderr: "" };
  if (args[0] === "diff") return { code: 1, stdout: "", stderr: "" };
  return { code: 0, stdout: "", stderr: "" };
};

/** 出た確認・通知の本文（detail も含める） */
let shown: string[] = [];
/** 進捗に出た文言 */
let progressed: string[] = [];
/** 確認の答え（「同期する」で進み、undefined で中止） */
let answer: string | undefined = "同期する";

beforeEach(() => {
  calls = [];
  shown = [];
  progressed = [];
  refreshedAll = 0;
  answer = "同期する";

  Object.assign(window, {
    withProgress: (
      _options: unknown,
      task: (
        progress: { report(value: { message?: string }): void },
        token: { isCancellationRequested: boolean }
      ) => unknown
    ) =>
      Promise.resolve(
        task(
          {
            report: (value) => {
              if (value.message) progressed.push(value.message);
            },
          },
          { isCancellationRequested: false }
        )
      ),
    showInformationMessage: async (message: string, ...rest: unknown[]) => {
      const detail = rest.find(
        (item): item is { detail?: string } =>
          typeof item === "object" && item !== null && "detail" in item
      )?.detail;
      shown.push(detail ? `${message}\n${detail}` : message);
      // ボタンが並んでいるものだけが確認。ただの知らせには答えない
      return rest.some((item) => typeof item === "string") ? answer : undefined;
    },
    showWarningMessage: async (message: string) => {
      shown.push(message);
      return undefined;
    },
  });
});

describe("作品をすべて同期", () => {
  test("置き場が同じなら、確認は1回だけ（実機確認リスト A-15 の代わり）", async () => {
    await syncAllWorks({ registry, monitor, run: busyRepo });

    // ボタン付きの問いは1つ。作品が2つあっても、置き場は1つだから
    const confirms = shown.filter((text) => text.includes("か所を同期します"));
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toContain("1か所を同期します");
    // 一覧には、置き場と**この回に関わる作品だけ**が出る（作者の指摘、2026-10-12 夜：
    // 「書庫の全部作品名がでるのはわかりにくいです」）
    expect(confirms[0]).toContain("・いじめられっ子（書庫 書庫）：");
    expect(confirms[0]).not.toContain("ハイエルフ未亡人");
    expect(confirms[0]).toContain("記録 2件");
  });

  test("記録 → 取り込み → 送信の順に進む（実機確認リスト A-15 の代わり）", async () => {
    await syncAllWorks({ registry, monitor, run: busyRepo });

    const order = calls
      .map(syncStepOf)
      .filter((name) => name !== undefined);
    expect(order).toEqual(["commit", "pull", "push"]);
  });

  test("進捗に置き場の名前が出る（実機確認リスト A-15 の代わり）", async () => {
    await syncAllWorks({ registry, monitor, run: busyRepo });

    expect(progressed).toContain("いじめられっ子（書庫 書庫）（1/1）");
  });

  test("中止すると、記録も取り込みも送信もしない（実機確認リスト A-15 の代わり）", async () => {
    answer = undefined;
    await syncAllWorks({ registry, monitor, run: busyRepo });

    const wrote = calls.filter(
      (args) =>
        args[0] === "commit" ||
        syncStepOf(args) === "pull" ||
        args[0] === "push" ||
        args[0] === "add"
    );
    expect(wrote).toEqual([]);
    // 状態表示も作り直さない（何も起きていないため）
    expect(refreshedAll).toBe(0);
  });

  test("済んだら、同期の印を作り直す（実機確認リスト A-15 の代わり）", async () => {
    await syncAllWorks({ registry, monitor, run: busyRepo });
    expect(refreshedAll).toBe(1);
  });
});

/**
 * 分かれていたときの流れ（設計書5.5.18、実機確認リスト A-17）。
 *
 * 0.45.0 より前は、報告に「『分かれた分を合わせる』でお試しください」と
 * 出すだけだった。**作者にとって、そこが行き止まりだった**——
 * 「競合がぜんぜん消えません」。**いまは同期の中で合わせにいく。**
 */
describe("分かれている置き場があるとき", () => {
  /** 記録も送信もできるが、`pull` だけ早送りできない置き場 */
  const divergedRepo: GitCommandRunner = async (args, cwd, timeout) => {
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    if (args[0] === "pull") {
      calls.push(args);
      return { code: 1, stdout: "", stderr: "not possible to fast-forward" };
    }
    if (args.includes("merge") || args[0] === "branch") {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    }
    return busyRepo(args, cwd, timeout);
  };

  beforeEach(() => {
    Object.assign(window, {
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const detail = rest.find(
          (item): item is { detail?: string } =>
            typeof item === "object" && item !== null && "detail" in item
        )?.detail;
        shown.push(detail ? `${message}\n${detail}` : message);
        return undefined;
      },
    });
  });

  test("その場で合わせにいく（設計書5.5.18）", async () => {
    await syncAllWorks({ registry, monitor, run: divergedRepo });

    // 退避の枝を作ってから、確定させずに畳む
    expect(calls.some((args) => args[0] === "branch")).toBe(true);
    expect(
      calls.some(
        (args) => args.includes("merge") && args.includes("--no-commit")
      )
    ).toBe(true);
  });

  test("合わせたあとも、送信まで進む（設計書5.5.18）", async () => {
    // **同期の流れを途中で止めない。** 合わせただけで終わると、
    // 作者はもう一度同じボタンを押すことになる
    await syncAllWorks({ registry, monitor, run: divergedRepo });

    const order = calls
      .map(syncStepOf)
      .filter((name) => name !== undefined);
    expect(order[order.length - 1]).toBe("push");
  });

  test("報告に、合わせた件数が出る（作者の指摘「件数が出ない」）", async () => {
    await syncAllWorks({ registry, monitor, run: divergedRepo });

    expect(shown.join("\n")).toContain("別の環境の変更を 1か所で合わせました");
  });

  test("押す前の確認に、分かれていることが出る", async () => {
    await syncAllWorks({ registry, monitor, run: divergedRepo });

    const confirms = shown.filter((text) => text.includes("か所を同期します"));
    expect(confirms[0]).toContain("分かれています");
  });
});

/**
 * 遅れているだけの置き場を、記録より先に取り込む（設計書5.5.18）。
 *
 * **分岐は、遅れている側が先にコミットした瞬間に生まれる。** 21件遅れた
 * ままの置き場が「取り込む前の自動保存」を通り、「25件先・21件遅れ」に
 * なって抜けられなくなった（2026-09-11、作者のノートPC）。単独の「同期」
 * には入った直しを、「作品をすべて同期」でも同じ関数で入れる。
 */
describe("記録の前の早送り", () => {
  /** 2件遅れているが、こちらは先へ進んでいない置き場 */
  const behindOnlyRepo: GitCommandRunner = async (args, cwd, timeout) => {
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    if (args[0] === "rev-list") {
      calls.push(args);
      return { code: 0, stdout: "2\t0", stderr: "" };
    }
    return busyRepo(args, cwd, timeout);
  };

  test("記録より先に、早送りで取り込む", async () => {
    await syncAllWorks({ registry, monitor, run: behindOnlyRepo });

    const order = calls
      .map(syncStepOf)
      .filter((name) => name !== undefined);
    // **取り込みが記録より前にある。** 逆だと、その1件で分岐が生まれる
    expect(order).toEqual(["pull", "commit", "push"]);
    // 取り込みは1回だけ。書きかけを退避しない（戻すときに食い違うと、原稿に印が入る）
    const pulls = calls.filter((args) => syncStepOf(args) === "pull");
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toContain("--ff-only");
    expect(calls.some((args) => args[0] === "stash" || args.includes("--autostash"))).toBe(false);
  });

  test("報告に、先に取り込んだ置き場と件数が出る", async () => {
    await syncAllWorks({ registry, monitor, run: behindOnlyRepo });

    expect(shown.join("\n")).toContain("記録より先に、GitHubの分を取り込みました");
    expect(shown.join("\n")).toContain("（2件）");
  });

  test("分かれている置き場では、早送りを試さない（従来どおり記録から）", async () => {
    // busyRepo は 1件先・1件遅れ。早送りは必ず失敗するので、回線を使わない
    await syncAllWorks({ registry, monitor, run: busyRepo });

    const order = calls
      .map(syncStepOf)
      .filter((name) => name !== undefined);
    expect(order).toEqual(["commit", "pull", "push"]);
    expect(calls.some(isFastForward)).toBe(false);
  });
});

/**
 * 取り込んだあとに食い違ったままのファイルがあったら、その置き場だけ止める。
 *
 * この製品の取り込みでは起きない形で、別の git が割り込んだときの最後の守り。そのまま
 * 記録へ進むと `git add -A` がマーカーごと履歴へ入れてしまう
 * （CLAUDE.md「作者の原稿を壊さない」）。**他の置き場は続ける。**
 */
describe("取り込んだあとに食い違ったままのファイルがあったとき", () => {
  const libraries: WorkEntry[] = [
    { id: "wa", title: "こじれた作品", folderPath: "C:/書庫A" },
    { id: "wb", title: "無事な作品", folderPath: "C:/書庫B" },
  ] as WorkEntry[];
  const twoRegistry = { list: () => libraries } as unknown as WorkRegistry;

  /** 書庫Aで食い違ったあとか（gitがマージ未解決として残す） */
  let conflictedInA = false;

  const twoLibraries: GitCommandRunner = async (args, cwd) => {
    const inA = cwd.includes("書庫A");
    if (args.join(" ") === READ_UNMERGED && inA && conflictedInA) {
      return { code: 0, stdout: "100644 0123 2\t本文/001.txt\u0000100644 4567 3\t本文/001.txt\u0000", stderr: "" };
    }
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    const root = inA ? "C:/書庫A" : "C:/書庫B";
    const joined = args.join(" ");
    calls.push([inA ? "A" : "B", ...args]);
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });

    if (args[0] === "--version") return ok("git version 2.55");
    if (joined === "rev-parse --is-inside-work-tree --show-toplevel") {
      return ok(`true\n${root}`);
    }
    if (joined === "rev-parse --show-toplevel") return ok(root);
    if (joined === "status --porcelain --untracked-files=all") {
      return ok(" M 本文/001.txt\n");
    }
    if (args[0] === "status") {
      return ok(inA && conflictedInA ? "UU 本文/001.txt\n" : "");
    }
    if (joined === "remote") return ok("origin");
    if (args[0] === "symbolic-ref") return ok("main");
    if (joined.startsWith("rev-parse --abbrev-ref")) return ok("origin/main");
    // どちらも2件遅れているだけ。早送りできる形
    if (args[0] === "rev-list") return ok("2\t0");
    if (args[0] === "config") return ok("作者");
    if (args[0] === "diff") return { code: 1, stdout: "", stderr: "" };
    if (isFastForward(args) && inA) conflictedInA = true;
    return ok("");
  };

  beforeEach(() => {
    conflictedInA = false;
    Object.assign(window, {
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const detail = rest.find(
          (item): item is { detail?: string } =>
            typeof item === "object" && item !== null && "detail" in item
        )?.detail;
        shown.push(detail ? `${message}\n${detail}` : message);
        return undefined;
      },
    });
  });

  test("食い違った置き場は、記録も送信もしない", async () => {
    await syncAllWorks({ registry: twoRegistry, monitor, run: twoLibraries });

    const inA = calls.filter((args) => args[0] === "A").map((args) => args[1]);
    expect(inA).not.toContain("commit");
    expect(inA).not.toContain("push");
  });

  test("他の置き場は続ける", async () => {
    await syncAllWorks({ registry: twoRegistry, monitor, run: twoLibraries });

    const inB = calls.filter((args) => args[0] === "B").map((args) => args[1]);
    expect(inB).toContain("commit");
    expect(inB).toContain("push");
  });

  test("報告に、止めた理由と、まだ記録していないことが出る", async () => {
    await syncAllWorks({ registry: twoRegistry, monitor, run: twoLibraries });

    const text = shown.join("\n");
    expect(text).toContain("こじれた作品");
    expect(text).toContain("2台で同じ所を直したファイルがあり、どちらの文を残すか決まっていません");
    expect(text).toContain("まだ記録していません");
    // 開発の言葉（退避・stash）を画面に出さない
    expect(text).not.toMatch(/stash|退避/);
  });

  /*
    行き止まりの直し（作者の判断 2026-11-01、洗い出しの3）。「食い違いを直してから、
    もう一度同期してください」と言うだけで、直す画面へ行く道が無かった。
    **残す文を選ぶ画面を、知らせのボタンで直に開く。**
  */
  test("報告に「残す文を選ぶ」ボタンが出て、押すと食い違った作品で競合解決を開く", async () => {
    const executed: Array<{ command: string; args: unknown[] }> = [];
    const { commands } = await import("../support/vscodeStub");
    const original = commands.executeCommand;
    commands.executeCommand = async (command: string, ...args: unknown[]) => {
      executed.push({ command, args });
      return undefined;
    };
    const buttons: string[] = [];
    Object.assign(window, {
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const detail = rest.find(
          (item): item is { detail?: string } =>
            typeof item === "object" && item !== null && "detail" in item
        )?.detail;
        shown.push(detail ? `${message}\n${detail}` : message);
        const labels = rest.filter((item): item is string => typeof item === "string");
        buttons.push(...labels);
        return labels.find((label) => label === "残す文を選ぶ");
      },
    });
    try {
      await syncAllWorks({ registry: twoRegistry, monitor, run: twoLibraries });
    } finally {
      commands.executeCommand = original;
    }

    expect(buttons).toContain("残す文を選ぶ");
    expect(shown.join("\n")).toContain("残す文を選んでください");
    const opened = executed.find((one) => one.command === "novelai.resolveConflicts");
    expect(opened?.args[0]).toEqual({ type: "work", work: libraries[0] });
  });
});

/**
 * 編集者モードの「保存・同期」（作者の判断 2026-11-01）。
 *
 * **編集者が送るのは「校閲終了・返却」だけ。** 保存・同期は作者の最新の原稿と
 * 採否を受け取るだけにし、記録も送信もしない（編集部の書きかけを作者の原稿の
 * 履歴へ流さない）。
 */
describe("編集者モードの保存・同期", () => {
  const copies: WorkEntry[] = [
    { id: "e1", title: "預かった作品", folderPath: "C:/写し" },
  ] as WorkEntry[];
  const copyRegistry = { list: () => copies } as unknown as WorkRegistry;

  /** 作者が2件先へ進んでいて、手元には提案（台帳）の書きかけがある写し */
  const editorCopy: GitCommandRunner = async (args) => {
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    calls.push(args);
    const joined = args.join(" ");
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
    if (args[0] === "--version") return ok("git version 2.55");
    if (joined === "rev-parse --is-inside-work-tree --show-toplevel") return ok("true\nC:/写し");
    if (joined === "rev-parse --show-toplevel") return ok("C:/写し");
    if (joined === "status --porcelain --untracked-files=all") {
      return ok(" M .aiwriter/proposals.json\n");
    }
    if (args[0] === "status") return ok(" M .aiwriter/proposals.json\n");
    if (joined === "remote") return ok("origin");
    if (args[0] === "symbolic-ref") return ok("main");
    if (joined.startsWith("rev-parse --abbrev-ref")) return ok("origin/main");
    if (args[0] === "rev-list") return ok("2\t0");
    if (args[0] === "config") return ok("編集者");
    if (args[0] === "diff") return { code: 1, stdout: "", stderr: "" };
    return ok("");
  };

  test("受け取るだけで、記録も送信もしない", async () => {
    await syncAllWorks({ registry: copyRegistry, monitor, run: editorCopy, editor: true });

    const names = calls.map((args) => args[0]);
    expect(calls.some(isFastForward)).toBe(true);
    expect(names).not.toContain("commit");
    expect(names).not.toContain("push");
    expect(names).not.toContain("add");
  });

  test("確認の窓は、送るのは「校閲終了・返却」だと言う", async () => {
    await syncAllWorks({ registry: copyRegistry, monitor, run: editorCopy, editor: true });

    const confirm = shown.find((text) => text.includes("受け取ります")) ?? "";
    expect(confirm).not.toBe("");
    expect(confirm).not.toContain("送信します");
    expect(confirm).toContain("「校閲終了・返却」");
  });

  /**
   * 取りに行けないとき（2026-11-02）。以前は fetch の失敗をログに残すだけで、読み直した
   * 遅れが0件なので「同期するものはありませんでした。」だけで終わり、受け取れなかったことが
   * 作者に伝わらなかった（原稿箱の受け取りと同じ形）
   */
  test("取りに行けなければ、受け取れなかったことを理由の行に出す（「同期は取れています」で済ませない）", async () => {
    const offline: GitCommandRunner = async (args) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      calls.push(args);
      const joined = args.join(" ");
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
      if (args[0] === "fetch") return { code: 128, stdout: "", stderr: "fatal: unable to access" };
      if (args[0] === "--version") return ok("git version 2.55");
      if (joined === "rev-parse --is-inside-work-tree --show-toplevel") return ok("true\nC:/写し");
      if (joined === "rev-parse --show-toplevel") return ok("C:/写し");
      if (args[0] === "status") return ok("");
      if (joined === "remote") return ok("origin");
      if (args[0] === "symbolic-ref") return ok("main");
      if (joined.startsWith("rev-parse --abbrev-ref")) return ok("origin/main");
      // 手元が知っている範囲では遅れていない（取りに行けなかったので古いまま）
      if (args[0] === "rev-list") return ok("0\t0");
      if (args[0] === "config") return ok("編集者");
      if (args[0] === "diff") return { code: 1, stdout: "", stderr: "" };
      return ok("");
    };

    await syncAllWorks({ registry: copyRegistry, monitor, run: offline, editor: true });

    expect(calls.map((args) => args[0])).toContain("fetch");
    const said = shown.join("\n");
    expect(said).toContain("同期するものはありませんでした。");
    expect(said).toContain("GitHub から受け取れませんでした");
    // エラー文は画面に出さない（ログだけ。実装ルール5）
    expect(said).not.toContain("fatal");
  });

  /**
   * 理由を GitHub の API で見分けたとき（設計書5.7.5.4。作者の決定 2026-11-07「分けて知らせる」）。
   * 「同期するものはありませんでした。」で始めず、専用の知らせ（［この作品の編集終了］付き）を出す
   */
  test("置き場に届かないと分かったら、専用の知らせだけを出す。見分けは取りに行けなかった作品だけ", async () => {
    const unreachable: GitCommandRunner = async (args, cwd, timeoutMs, options) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      if (args[0] === "fetch") {
        calls.push(args);
        return { code: 128, stdout: "", stderr: "remote: Repository not found." };
      }
      if (args[0] === "rev-list") {
        calls.push(args);
        return { code: 0, stdout: "0\t0", stderr: "" };
      }
      return editorCopy(args, cwd, timeoutMs, options);
    };
    const diagnosed: string[] = [];
    const troubles: Array<{ title: string; trouble: string }> = [];
    await syncAllWorks({
      registry: copyRegistry,
      monitor,
      run: unreachable,
      editor: true,
      diagnoseFetch: async (work) => {
        diagnosed.push(work.title);
        return "revoked";
      },
      showFetchTrouble: (work, trouble) => troubles.push({ title: work.title, trouble }),
    });

    expect(diagnosed).toEqual(["預かった作品"]);
    expect(troubles).toEqual([{ title: "預かった作品", trouble: "revoked" }]);
    expect(shown.join("\n")).not.toContain("同期するものはありませんでした。");
  });

  test("見分けて分からなかったときは、今までの「受け取れませんでした」のまま", async () => {
    const offline: GitCommandRunner = async (args, cwd, timeoutMs, options) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      if (args[0] === "fetch") return { code: 128, stdout: "", stderr: "fatal: unable to access" };
      if (args[0] === "rev-list") return { code: 0, stdout: "0\t0", stderr: "" };
      return editorCopy(args, cwd, timeoutMs, options);
    };
    const troubles: string[] = [];
    await syncAllWorks({
      registry: copyRegistry,
      monitor,
      run: offline,
      editor: true,
      diagnoseFetch: async () => "unknown",
      showFetchTrouble: (_work, trouble) => troubles.push(trouble),
    });
    expect(troubles).toEqual([]);
    expect(shown.join("\n")).toContain("GitHub から受け取れませんでした");
  });

  /**
   * 作者の側と分かれているとき（0.122.0 の実機確認の項目。e2e/editorModeSaveSyncDiverged で
   * 見つけた不具合）。計画の段で外した置き場は結果（`outcome.diverged`）を持たないので、
   * 次の手を結果からしか拾わないと、知らせにボタンが1つも付かなかった
   */
  test("作者の側と分かれていれば、受け取らずに済んだ知らせへ［校閲終了・返却］を付け、押すとその作品で開く", async () => {
    const divergedCopy: GitCommandRunner = async (args, cwd, timeoutMs, options) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      if (args[0] === "rev-list") {
        calls.push(args);
        return { code: 0, stdout: "1\t1", stderr: "" };
      }
      return editorCopy(args, cwd, timeoutMs, options);
    };
    const executed: Array<{ command: string; args: unknown[] }> = [];
    const { commands } = await import("../support/vscodeStub");
    const original = commands.executeCommand;
    commands.executeCommand = async (command: string, ...args: unknown[]) => {
      executed.push({ command, args });
      return undefined;
    };
    const buttons: string[] = [];
    Object.assign(window, {
      showInformationMessage: async (message: string, ...rest: unknown[]) => {
        shown.push(message);
        const labels = rest.filter((item): item is string => typeof item === "string");
        buttons.push(...labels);
        return labels.find((label) => label === "校閲終了・返却");
      },
    });
    try {
      await syncAllWorks({ registry: copyRegistry, monitor, run: divergedCopy, editor: true });
      // ボタンの答えは待たずに後から動く（whenNoticePicked）ので、一巡り待ってから見る
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      commands.executeCommand = original;
    }

    const names = calls.map((args) => args[0]);
    expect(calls.some((args) => syncStepOf(args) === "pull")).toBe(false);
    expect(names).not.toContain("commit");
    expect(names).not.toContain("push");
    expect(shown.join("\n")).toContain("同期するものはありませんでした。");
    expect(buttons).toContain("校閲終了・返却");
    expect(buttons).not.toContain("どちらを残すか選ぶ");
    const opened = executed.find((one) => one.command === "novelai.finishReviewAndReturn");
    expect(opened?.args[0]).toEqual({ type: "work", work: copies[0] });
    expect(executed.map((one) => one.command)).not.toContain("novelai.resolveDivergence");
  });
});

/**
 * 記録の前の保存（設計書5.5.19。作者の裁定 2026-10-04「記録の前に自動で保存する」）。
 *
 * 作者の画面で「未記録1」が、同期しても1に戻る件が続いていた
 * （`files.autoSave: afterDelay`）。同期の時点で保存されていない話は記録に
 * 入らない。**記録の前に、その置き場の作品の中の未保存を保存する。**
 */
describe("記録の前の保存", () => {
  /** 保存の段で渡されたフォルダーと、そのときまでに呼ばれた git の数 */
  let presaveCalls: string[][] = [];
  let presaveAt: number[] = [];

  function fakePresave(options: { unsaved?: number; failIn?: string }): SyncPresave {
    return {
      countUnsaved: () => options.unsaved ?? 0,
      saveInside: async (folders) => {
        presaveCalls.push([...folders]);
        presaveAt.push(calls.length);
        const failIn = options.failIn;
        if (failIn && folders.some((one) => one.includes(failIn))) {
          return {
            saved: 0,
            failures: [{ filePath: `${folders[0]}/本文/003.txt`, reason: "saveFailed" }],
          };
        }
        return { saved: options.unsaved ?? 0, failures: [] };
      },
    };
  }

  beforeEach(() => {
    presaveCalls = [];
    presaveAt = [];
    Object.assign(window, {
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const detail = rest.find(
          (item): item is { detail?: string } =>
            typeof item === "object" && item !== null && "detail" in item
        )?.detail;
        shown.push(detail ? `${message}\n${detail}` : message);
        return undefined;
      },
    });
  });

  test("記録より先に、作品のフォルダーを渡して保存する", async () => {
    await syncAllWorks({
      registry,
      monitor,
      run: busyRepo,
      presave: fakePresave({ unsaved: 1 }),
    });

    // 置き場の根（C:/書庫）ではなく、登録された作品のフォルダーを渡す
    expect(presaveCalls).toEqual([[works[0].folderPath, works[1].folderPath]]);
    // 保存は、記録（commit）・取り込み（pull）より前
    const firstWrite = calls.findIndex(
      (args) => args[0] === "commit" || syncStepOf(args) === "pull" || args[0] === "add"
    );
    expect(firstWrite).toBeGreaterThanOrEqual(0);
    expect(presaveAt[0]).toBeLessThanOrEqual(firstWrite);
  });

  test("押す前の確認に、先に保存することが出る", async () => {
    await syncAllWorks({
      registry,
      monitor,
      run: busyRepo,
      presave: fakePresave({ unsaved: 2 }),
    });

    const confirms = shown.filter((text) => text.includes("か所を同期します"));
    expect(confirms[0]).toContain("未保存 2件を先に保存");
  });

  test("中止したら、保存もしない", async () => {
    answer = undefined;
    await syncAllWorks({
      registry,
      monitor,
      run: busyRepo,
      presave: fakePresave({ unsaved: 1 }),
    });
    expect(presaveCalls).toEqual([]);
  });

  test("ディスクに変更が無くても、未保存があれば記録まで進む", async () => {
    /** 作業ツリーはきれいで、遅れも先行も無い置き場 */
    const cleanRepo: GitCommandRunner = async (args, cwd, timeout) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      if (args.join(" ") === "status --porcelain --untracked-files=all") {
        calls.push(args);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "rev-list") {
        calls.push(args);
        return { code: 0, stdout: "0\t0", stderr: "" };
      }
      return busyRepo(args, cwd, timeout);
    };
    await syncAllWorks({
      registry,
      monitor,
      run: cleanRepo,
      presave: fakePresave({ unsaved: 1 }),
    });

    expect(presaveCalls).toHaveLength(1);
    expect(calls.some((args) => args[0] === "commit")).toBe(true);
  });

  test("保存できなかった話がある置き場は、記録も取り込みも送信もしない", async () => {
    const libraries: WorkEntry[] = [
      { id: "wa", title: "保存できない作品", folderPath: "C:/書庫A" },
      { id: "wb", title: "無事な作品", folderPath: "C:/書庫B" },
    ] as WorkEntry[];
    const twoRegistry = { list: () => libraries } as unknown as WorkRegistry;
    /** busyRepo と同じ答えで、どちらの置き場への呼び出しかを印にして残す */
    const twoLibraries: GitCommandRunner = async (args, cwd, timeout) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      const tag = cwd.includes("書庫A") ? "A" : "B";
      if (args.join(" ") === "rev-parse --show-toplevel") {
        calls.push([tag, ...args]);
        return { code: 0, stdout: tag === "A" ? "C:/書庫A" : "C:/書庫B", stderr: "" };
      }
      // 状態を読むときの根の確かめ（作業ツリーの中かと根を1回で読む。2026-10-29）
      if (args.join(" ") === "rev-parse --is-inside-work-tree --show-toplevel") {
        calls.push([tag, ...args]);
        return { code: 0, stdout: tag === "A" ? "true\nC:/書庫A" : "true\nC:/書庫B", stderr: "" };
      }
      const result = await busyRepo(args, cwd, timeout);
      calls[calls.length - 1] = [tag, ...args];
      return result;
    };

    await syncAllWorks({
      registry: twoRegistry,
      monitor,
      run: twoLibraries,
      presave: fakePresave({ unsaved: 1, failIn: "書庫A" }),
    });

    const inA = calls.filter((args) => args[0] === "A").map((args) => args[1]);
    expect(inA).not.toContain("commit");
    expect(inA).not.toContain("pull");
    expect(calls.some((args) => args[0] === "A" && isFastForward(args))).toBe(false);
    expect(inA).not.toContain("push");
    // 他の置き場は続ける
    const inB = calls.filter((args) => args[0] === "B").map((args) => args[1]);
    expect(inB).toContain("commit");
    expect(inB).toContain("push");
    // どの話が保存できなかったかを知らせる
    const text = shown.join("\n");
    expect(text).toContain("保存できない作品");
    expect(text).toContain("「003.txt」（保存できませんでした）");
  });
});

/**
 * ネットにつながらないまま押した「保存・同期」（作者の実機 2026-11-03 夜、ノートPC・0.122.2）。
 *
 * Wi-Fi を切ったまま押すと、記録はできたが送信は届かず、届いていないことが作者に
 * 伝わらなかった。作者の裁定：**作者が押した同期で GitHub へ届かなかったときは1回だけ
 * 知らせる。** 原因は当てない（git の文はログだけ。実装ルール5）
 */
describe("送信が届かなかったとき", () => {
  /** 取りに行くのも送るのも通らない（回線が無い）。記録するものは「いじめられっ子」に2件 */
  const offlineRepo: GitCommandRunner = async (args, cwd, timeout) => {
    const clean = noConflictAnswer(args);
    if (clean) return clean;
    if (args[0] === "fetch" || args[0] === "push") {
      calls.push(args);
      return { code: 128, stdout: "", stderr: "fatal: unable to access 'https://github.com/'" };
    }
    if (args[0] === "rev-list") {
      calls.push(args);
      return { code: 0, stdout: "0\t0", stderr: "" };
    }
    return busyRepo(args, cwd, timeout);
  };

  let warnings: Array<{ message: string; modal: boolean }> = [];
  beforeEach(() => {
    warnings = [];
    Object.assign(window, {
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const options = rest.find(
          (item): item is { modal?: boolean; detail?: string } =>
            typeof item === "object" && item !== null
        );
        warnings.push({ message, modal: options?.modal === true });
        shown.push(options?.detail ? `${message}\n${options.detail}` : message);
        return undefined;
      },
    });
  });

  test("届いていないことと作品の数を1回だけ知らせ、自動で送ることを言う", async () => {
    await syncAllWorks({ registry, monitor, run: offlineRepo, autoResend: true });

    expect(calls.some((args) => args[0] === "commit")).toBe(true);
    expect(calls.some((args) => args[0] === "push")).toBe(true);
    const told = warnings.filter((one) => one.message.includes("GitHub へは届いていません"));
    expect(told).toHaveLength(1);
    expect(told[0].message).toContain("手元には記録しました。GitHub へは届いていません（1作品）。");
    expect(told[0].message).toContain("ネットにつながったら自動で送ります。");
    // git の文（原因の当て推量の材料）は画面に出さない
    expect(shown.join("\n")).not.toContain("fatal");
  });

  test("自動の送り直しが切ってあれば、もう一度押すように言う", async () => {
    await syncAllWorks({ registry, monitor, run: offlineRepo, autoResend: false });

    const said = warnings.map((one) => one.message).join("\n");
    expect(said).toContain("GitHub へは届いていません（1作品）。");
    expect(said).toContain("もう一度押してください");
    expect(said).not.toContain("自動で送ります");
  });
});

/**
 * 同期の途中で［中止］を押す（実機確認リスト A-15「実行中に中止を押すと、途中で止まるか
 * （それまでの記録・送信は残る）」。2026-10-11 作者の指示「機械でできる実機確認」）。
 *
 * 上の「中止すると…」は**始める前の確認で断った**形で、走っている最中ではない。
 * ここでは本物の進捗（`withCancellableProgress`）とステータスバーの［中止］が呼ぶ
 * `cancelRunningTask` を通し、**1か所目の送信が済んだところで押す**。
 */
describe("同期の途中で中止する", () => {
  test("1か所目を送ったところで中止すると、2か所目には手を付けず、1か所目の記録と送信は残る", async () => {
    const libraries: WorkEntry[] = [
      { id: "wa", title: "先に回る作品", folderPath: "C:/書庫A" },
      { id: "wb", title: "後に回る作品", folderPath: "C:/書庫B" },
    ] as WorkEntry[];
    const twoRegistry = { list: () => libraries } as unknown as WorkRegistry;
    const twoLibraries: GitCommandRunner = async (args, cwd, timeout) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      const tag = cwd.includes("書庫A") ? "A" : "B";
      if (args.join(" ") === "rev-parse --show-toplevel") {
        calls.push([tag, ...args]);
        return { code: 0, stdout: tag === "A" ? "C:/書庫A" : "C:/書庫B", stderr: "" };
      }
      // 状態を読むときの根の確かめ（作業ツリーの中かと根を1回で読む。2026-10-29）
      if (args.join(" ") === "rev-parse --is-inside-work-tree --show-toplevel") {
        calls.push([tag, ...args]);
        return { code: 0, stdout: tag === "A" ? "true\nC:/書庫A" : "true\nC:/書庫B", stderr: "" };
      }
      const result = await busyRepo(args, cwd, timeout);
      calls[calls.length - 1] = [tag, ...args];
      // 1か所目の送信が終わった瞬間に、作者が［中止］を押す
      if (tag === "A" && args[0] === "push") await cancelRunningTask();
      return result;
    };

    await syncAllWorks({ registry: twoRegistry, monitor, run: twoLibraries });

    const inA = calls.filter((args) => args[0] === "A").map((args) => args[1]);
    expect(inA).toContain("commit");
    expect(inA).toContain("push");
    // 2か所目は、状態を読んだだけで書き込みには進まない
    const wroteB = calls.filter(
      (args) =>
        args[0] === "B" &&
        (args[1] === "add" || isFastForward(args) || args[1] === "commit" || args[1] === "pull" || args[1] === "push")
    );
    expect(wroteB).toEqual([]);
    // 済んだ分は報告し、同期の印も作り直す（何も起きなかった扱いにしない）
    expect(refreshedAll).toBe(1);
    expect(shown.join("\n")).toContain("先に回る作品");
  });
});

import { afterEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import type { GitSyncStatus } from "../../../src/core/git";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 「GitHubと同期」を押したときの一覧の文（実機確認リスト「0.102.7 の画面の見直し」の
 * 【文言】、作者の裁定 2026-10-13 夜「案A」）。
 *
 * 作者の指摘：一覧に開発の言葉（main・分かれています・衝突・退避の枝・未コミット・
 * リモート／ローカル）が出る。題は「◯◯ を GitHub とそろえる」、状態は
 * 「このPCと GitHub の両方で書き換えがあります（GitHub から来る分 N件・
 * このPCから送る分 N件）。同じ所を両方で直した話が N つあります」、項目は
 * 「両方の書き換えを合わせる」「保存してそろえる（ほかの作品もまとめて）」
 * 「いまの原稿を履歴に残す（送らない）」「このPCの書き換えだけ送る」
 * 「GitHub の様子を読み直す（原稿は変えない）」「記録を見る」「取りやめる」。
 *
 * あわせて、一覧がほかの窓へ移っても閉じないこと（`ignoreFocusOut`。同じ見直しの【不具合】）。
 */

const showLog = vi.fn();
vi.mock("../../../src/core/logger", () => ({
  logFailure: vi.fn(),
  logStep: vi.fn(),
  logLine: vi.fn(),
  useLogFile: vi.fn(),
  showLog: () => showLog(),
}));

const { showGitSyncActions } = await import("../../../src/features/gitSync");
// 直近の窓は作られるたびに差し替わるので、分割代入せず名前空間から読む（値を写すと古いまま）
const stub = await import("../support/vscodeStub");
const { nextSetupStep } = await import("../../../src/features/gitOnboarding");

const WORK: WorkEntry = {
  id: "w",
  title: "短編",
  folderPath: "C:\\novels\\短編",
  registeredAt: "2026-10-13T00:00:00.000Z",
};

function tracked(
  over: Partial<Extract<GitSyncStatus, { kind: "tracked" }>> = {}
): GitSyncStatus {
  return {
    kind: "tracked",
    root: "C:/novels/短編",
    branch: "main",
    upstream: "origin/main",
    behind: 0,
    ahead: 0,
    behindHere: 0,
    aheadHere: 0,
    dirty: 0,
    dirtyHere: 0,
    unmerged: 0,
    ...over,
  };
}

const NO_CONFLICTS = { settings: [], manuscripts: [], autoWritten: [], appendOnly: [] };

interface ShownPick {
  items: Array<{ label?: string; description?: string; detail?: string }>;
  options?: vscode.QuickPickOptions;
}

/**
 * 一覧を開いて、状態が届いたあとに出ているもの（項目と設定）を返す。何も選ばずに閉じる。
 *
 * 一覧は GitHub の様子を待たずに開く（作者の要望 2026-12-05）ので、確かめ中の印
 * （busy）が下りるまで待ってから読む
 */
async function openMenu(status: GitSyncStatus): Promise<ShownPick> {
  stub.resetLastQuickPick();
  const monitor = {
    refresh: async () => status,
    statusFor: () => undefined,
    knownWorks: () => [WORK],
  };
  const done = showGitSyncActions(monitor as never, WORK);
  await vi.waitFor(() => expect(stub.lastQuickPick?.shown).toBe(true));
  const picker = stub.lastQuickPick!;
  await vi.waitFor(() => expect(picker.busy).toBe(false));
  const shown: ShownPick = {
    items: picker.items as ShownPick["items"],
    options: { title: picker.title, placeHolder: picker.placeholder, ignoreFocusOut: picker.ignoreFocusOut },
  };
  picker.hide();
  await done;
  return shown;
}

/** 画面に出る文をまとめて1つに（題・状態・項目の名前と説明） */
function screenText(pick: ShownPick): string {
  return [
    pick.options?.title ?? "",
    pick.options?.placeHolder ?? "",
    ...pick.items.flatMap((item) => [item.label ?? "", item.description ?? "", item.detail ?? ""]),
  ].join("\n");
}

/** 作者が「開発の言葉」と挙げたもの */
const DEV_WORDS = [
  "main",
  "分かれています",
  "衝突",
  "退避の枝",
  "未コミット",
  "リモート",
  "ローカル",
  "コミット",
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("「GitHubと同期」の一覧の文（案A）", () => {
  test("両方で書き換えがあるとき：題・状態・項目が作者の選んだ文になる", async () => {
    const pick = await openMenu(
      tracked({
        behind: 3,
        ahead: 2,
        behindHere: 3,
        aheadHere: 2,
        conflicts: { ...NO_CONFLICTS, manuscripts: ["短編/本文/第1話.txt"] },
      })
    );

    expect(pick.options?.title).toBe("短編 を GitHub とそろえる");
    expect(pick.options?.placeHolder).toBe(
      "このPCと GitHub の両方で書き換えがあります（GitHub から来る分 3件・このPCから送る分 2件）。" +
        "同じ所を両方で直した話が 1 つあります"
    );
    const labels = pick.items.map((item) => (item.label ?? "").replace(/^\$\([^)]+\)\s*/, ""));
    expect(labels).toEqual([
      "保存・同期（ほかの作品もまとめて）",
      "いまの原稿を履歴に残す（送らない）",
      "両方の書き換えを合わせる",
      "このPCの書き換えだけ送る",
      "GitHub の様子を読み直す（原稿は変えない）",
      "記録を見る",
      "取りやめる",
    ]);
    const merge = pick.items.find((item) => item.label?.includes("両方の書き換えを合わせる"));
    expect(`${merge?.description ?? ""}${merge?.detail ?? ""}`).toBe(
      "GitHub の書き換えをこのPCへ持ってきて合わせます。" +
        "同じ所を直した話は、どちらを残すか選べます。" +
        "合わせる前の状態は控えておくので、あとで戻せます。"
    );
  });

  test("どの状態でも、開発の言葉を画面に出さない", async () => {
    const states: GitSyncStatus[] = [
      tracked({ behind: 3, ahead: 2, conflicts: { ...NO_CONFLICTS, manuscripts: ["a.txt"], settings: ["b.json"] } }),
      tracked({ behind: 3, ahead: 2, conflicts: NO_CONFLICTS }),
      tracked({ behind: 3, ahead: 2 }),
      tracked({ behind: 3 }),
      tracked({ ahead: 2 }),
      tracked({ dirty: 4 }),
      tracked({ unmerged: 1 }),
      tracked(),
      { kind: "no_upstream", root: "C:/novels/短編", branch: "main", dirty: 0, dirtyHere: 0 },
      { kind: "no_remote", root: "C:/novels/短編", dirty: 0, dirtyHere: 0 },
      { kind: "detached", root: "C:/novels/短編" } as GitSyncStatus,
      { kind: "failed" } as GitSyncStatus,
    ];
    for (const status of states) {
      const pick = await openMenu(status);
      // 初めての人へ出す準備の項目（「Gitで管理を始める」など）は、この見直しの外
      const setup = nextSetupStep(status)?.label;
      const text = screenText({
        ...pick,
        items: pick.items.filter((item) => item.label !== setup),
      });
      for (const word of DEV_WORDS) {
        expect(text, `${status.kind} の画面に「${word}」が出る：\n${text}`).not.toContain(word);
      }
      vi.restoreAllMocks();
    }
  });

  test("状態ごとの文が同じ調子になる（受け取るだけ・送るだけ・そろっている・履歴に残していない）", async () => {
    expect((await openMenu(tracked({ behind: 3 }))).options?.placeHolder).toBe(
      "GitHub に、このPCへまだ来ていない書き換えが 3件あります"
    );
    vi.restoreAllMocks();
    expect((await openMenu(tracked({ ahead: 2 }))).options?.placeHolder).toBe(
      "このPCに、GitHub へまだ送っていない書き換えが 2件あります"
    );
    vi.restoreAllMocks();
    expect((await openMenu(tracked())).options?.placeHolder).toBe(
      "このPCと GitHub の原稿はそろっています"
    );
    vi.restoreAllMocks();
    expect((await openMenu(tracked({ dirty: 4, ahead: 1 }))).options?.placeHolder).toBe(
      "このPCに、GitHub へまだ送っていない書き換えが 1件あります。" +
        "履歴に残していない書き換えが 4件あります"
    );
  });

  test("受け取るだけのときは「GitHub の書き換えを受け取る」、合わせる項目は出さない", async () => {
    const pick = await openMenu(tracked({ behind: 3 }));
    const labels = pick.items.map((item) => item.label ?? "");
    expect(labels.some((label) => label.includes("GitHub の書き換えを受け取る"))).toBe(true);
    expect(labels.some((label) => label.includes("両方の書き換えを合わせる"))).toBe(false);
  });

  test("同じ所を直したものが調べられなかったときは、そう書く（0件と言わない）", async () => {
    const pick = await openMenu(tracked({ behind: 3, ahead: 2 }));
    expect(pick.options?.placeHolder).toContain(
      "同じ所を両方で直した話があるかは、調べられませんでした"
    );
  });

  test("一覧はほかの窓へ移っても閉じない（ignoreFocusOut）", async () => {
    const pick = await openMenu(tracked({ behind: 3, ahead: 2, conflicts: NO_CONFLICTS }));
    expect(pick.options?.ignoreFocusOut).toBe(true);
  });
});

describe("GitHub の様子を待たずに一覧を開く（作者の要望 2026-12-05）", () => {
  /** 取りに行くのが終わらない見張り。`finish` で状態を返す */
  function slowMonitor(previous: GitSyncStatus | undefined) {
    let finish: (status: GitSyncStatus) => void = () => undefined;
    const refresh = vi.fn(
      () => new Promise<GitSyncStatus>((resolve) => (finish = resolve))
    );
    return {
      monitor: { refresh, statusFor: () => previous, knownWorks: () => [WORK] },
      refresh,
      finish: (status: GitSyncStatus) => finish(status),
    };
  }

  async function opened() {
    await vi.waitFor(() => expect(stub.lastQuickPick?.shown).toBe(true));
    return stub.lastQuickPick!;
  }

  test("取りに行く前から窓が出て、確かめ中の印と前回の状態を出す。行は［記録を見る］と取りやめるだけ", async () => {
    stub.resetLastQuickPick();
    const slow = slowMonitor(tracked({ behind: 3, ahead: 2, dirty: 1 }));
    const done = showGitSyncActions(slow.monitor as never, WORK);
    const picker = await opened();
    expect(slow.refresh).toHaveBeenCalledWith(WORK, { fetch: true, notify: false });
    expect(picker.busy).toBe(true);
    expect(picker.title).toBe("短編 を GitHub とそろえる");
    expect(picker.placeholder).toBe(
      "GitHub の様子を確かめています…（前回の状態：GitHub から来る分 3件・送る分 2件・履歴に残していない分 1件）"
    );
    expect(picker.ignoreFocusOut).toBe(true);
    const labels = picker.items.map((item) => item.label.replace(/^\$\([^)]+\)\s*/, ""));
    expect(labels).toEqual(["記録を見る", "取りやめる"]);
    for (const word of DEV_WORDS) expect(picker.placeholder).not.toContain(word);

    // 届いたら、いまの状態の行と文に替わる
    slow.finish(tracked({ behind: 1 }));
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(picker.placeholder).toBe("GitHub に、このPCへまだ来ていない書き換えが 1件あります");
    expect(picker.items.some((item) => item.label.includes("GitHub の書き換えを受け取る"))).toBe(true);
    picker.hide();
    await done;
  });

  test("読み込みが終わって行が替わっても、選ばれているのは［記録を見る］のまま", async () => {
    stub.resetLastQuickPick();
    const slow = slowMonitor(undefined);
    const done = showGitSyncActions(slow.monitor as never, WORK);
    const picker = await opened();
    const label = (item: { label: string } | undefined) => item?.label.replace(/^\$\([^)]+\)\s*/, "");
    expect(label(picker.activeItems[0])).toBe("記録を見る");
    // 先頭に「保存・同期」が来る状態が届いても、選ばれた行を先頭へ動かさない
    slow.finish(tracked({ behind: 3, ahead: 2, dirty: 1 }));
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(label(picker.items[0])).toContain("保存・同期");
    expect(picker.activeItems).toHaveLength(1);
    expect(label(picker.activeItems[0])).toBe("記録を見る");
    expect(picker.items).toContain(picker.activeItems[0]);
    picker.hide();
    await done;
  });

  test("前回の状態が無ければ「確かめています」だけ。そろっていたなら、そう添える", async () => {
    stub.resetLastQuickPick();
    let slow = slowMonitor(undefined);
    let done = showGitSyncActions(slow.monitor as never, WORK);
    let picker = await opened();
    expect(picker.placeholder).toBe("GitHub の様子を確かめています…");
    picker.hide();
    await done;

    stub.resetLastQuickPick();
    slow = slowMonitor(tracked());
    done = showGitSyncActions(slow.monitor as never, WORK);
    picker = await opened();
    expect(picker.placeholder).toBe("GitHub の様子を確かめています…（前回の状態：そろっていました）");
    picker.hide();
    await done;
  });

  test("確かめている間に［記録を見る］を選べる。閉じても取りに行くのは止めない", async () => {
    showLog.mockReset();
    stub.resetLastQuickPick();
    const slow = slowMonitor(undefined);
    const done = showGitSyncActions(slow.monitor as never, WORK);
    const picker = await opened();
    picker.accept(picker.items[0]);
    await done;
    expect(showLog).toHaveBeenCalledTimes(1);
    // 閉じたあとに届いても、窓へは足さない（例外も出ない）
    slow.finish(tracked({ behind: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(picker.items).toHaveLength(2);
  });

  test("取りに行くのが例外で終わっても、「確かめられませんでした」の文で一覧を出す", async () => {
    stub.resetLastQuickPick();
    const monitor = {
      refresh: async () => {
        throw new Error("こわれた");
      },
      statusFor: () => undefined,
      knownWorks: () => [WORK],
    };
    const done = showGitSyncActions(monitor as never, WORK);
    const picker = await opened();
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(picker.placeholder).toBe("GitHub とそろっているかを確かめられませんでした");
    picker.hide();
    await done;
  });
});

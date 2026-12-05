import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GitSyncStatus } from "../../../src/core/git";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

/**
 * 開いたときの点検のあいだの同期の札（作者の要望 2026-12-05「確認中はその旨を記載した上で表示し」）。
 *
 * これまでは点検が終わるまで札が隠れたままで、「確かめ中」と「異常なし」が同じ見た目だった。
 * 確かめている間は「$(sync~spin) 同期を確かめています…」を出し、終わったら今の決まり
 * （警告があれば警告、無ければ隠す）へ戻す。押したときの行き先（保存・同期）は変えない。
 * すぐ終わる点検（同期を使わない作者）では、札をちらつかせない。
 */

vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));

const readSyncStatus = vi.fn<(cwd: string) => Promise<GitSyncStatus>>();
vi.mock("../../../src/core/git", async (original) => ({
  ...(await original<typeof import("../../../src/core/git")>()),
  readSyncStatus: (cwd: string) => readSyncStatus(cwd),
  readAutoCrlf: async () => {
    throw new Error("テストでは読まない");
  },
  headCommit: async () => undefined,
}));

vi.mock("../../../src/core/logger", () => ({
  logFailure: vi.fn(),
  logStep: vi.fn(),
  logLine: vi.fn(),
  useLogFile: vi.fn(),
  showLog: vi.fn(),
}));

const { GitSyncMonitor, SYNC_CHECKING_SHOW_DELAY_MS, SYNC_CHECKING_STATUS_TEXT, SYNC_CHECKING_SUFFIX } = await import(
  "../../../src/features/gitSync"
);
const { SAVE_AND_SYNC_COMMAND } = await import("../../../src/core/syncEntryNames");

const A: WorkEntry = {
  id: "a",
  title: "作品A",
  folderPath: absPath("novels", "a"),
  registeredAt: "2026-12-05T00:00:00.000Z",
};

const registry = {
  list: () => [A],
  get: (id: string) => (id === A.id ? A : undefined),
  onDidChange: () => ({ dispose: () => undefined }),
};

interface Bar {
  text: string;
  command: { command: string };
  backgroundColor: unknown;
  show(): void;
  hide(): void;
}

const visible = new Set<object>();

function newMonitor(): { monitor: InstanceType<typeof GitSyncMonitor>; bar: Bar } {
  const monitor = new GitSyncMonitor(registry as never);
  const bar = (monitor as unknown as { statusBar: Bar }).statusBar;
  bar.show = () => visible.add(bar);
  bar.hide = () => visible.delete(bar);
  return { monitor, bar };
}

beforeEach(() => {
  vi.useFakeTimers();
  visible.clear();
  readSyncStatus.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("確かめ中の札", () => {
  test("点検のあいだ「同期を確かめています…」を出し、終わって警告が無ければ隠す", async () => {
    const { monitor, bar } = newMonitor();
    const checkingChanged = vi.fn();
    monitor.onDidChangeChecking(checkingChanged);
    // 状態の知らせ（未送信の印の付け直しの受け手がいる）は撃たない。状態の無い間に
    // 撃つと、前回の「送らずに閉じた」印が消える
    const changed = vi.fn();
    monitor.onDidChange(changed);
    monitor.setChecking(true);
    vi.advanceTimersByTime(SYNC_CHECKING_SHOW_DELAY_MS);
    expect(bar.text).toBe("$(sync~spin) 同期を確かめています…");
    expect(SYNC_CHECKING_STATUS_TEXT).toBe(bar.text);
    expect(visible.has(bar)).toBe(true);
    // 押したときの行き先は今と同じ（保存・同期）
    expect(bar.command.command).toBe(SAVE_AND_SYNC_COMMAND);
    expect(monitor.isChecking()).toBe(true);
    // 書庫の見出しは別の知らせで描き直させる
    expect(checkingChanged).toHaveBeenCalledTimes(1);

    monitor.setChecking(false);
    expect(visible.has(bar)).toBe(false);
    expect(monitor.isChecking()).toBe(false);
    expect(checkingChanged).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    monitor.dispose();
  });

  function dirtyStatus(dirty: number, ahead = 0): GitSyncStatus {
    return {
      kind: "tracked",
      root: A.folderPath,
      branch: "main",
      upstream: "origin/main",
      behind: 0,
      ahead,
      behindHere: 0,
      aheadHere: ahead,
      dirty,
      dirtyHere: dirty,
      unmerged: 0,
    };
  }

  test("前回の未送信・未記録の警告は、確かめている間も隠さず「（確かめています…）」を添える", async () => {
    const { monitor, bar } = newMonitor();
    // 前回の状態：未記録3・未送信2
    readSyncStatus.mockResolvedValue(dirtyStatus(3, 2));
    await monitor.refresh(A, { fetch: false, notify: false });
    const warning = bar.text;
    expect(warning).toContain("未記録 3");
    expect(warning).toContain("未送信 2");

    monitor.setChecking(true);
    vi.advanceTimersByTime(SYNC_CHECKING_SHOW_DELAY_MS);
    // 警告の文と色はそのまま。後ろに確かめ中を添える
    expect(bar.text).toBe(`${warning}${SYNC_CHECKING_SUFFIX}`);
    expect(SYNC_CHECKING_SUFFIX).toBe("（確かめています…）");
    expect(bar.backgroundColor).toBeDefined();
    expect(visible.has(bar)).toBe(true);

    monitor.setChecking(false);
    expect(bar.text).toBe(warning);
    monitor.dispose();
  });

  test("確かめている間に警告が届けば警告に替え、終われば添え書きを外す", async () => {
    const { monitor, bar } = newMonitor();
    monitor.setChecking(true);
    vi.advanceTimersByTime(SYNC_CHECKING_SHOW_DELAY_MS);
    expect(bar.text).toBe(SYNC_CHECKING_STATUS_TEXT);
    readSyncStatus.mockResolvedValue(dirtyStatus(3));
    await monitor.refresh(A, { fetch: false, notify: false });
    expect(bar.text).toContain("未記録 3");
    expect(bar.text.endsWith(SYNC_CHECKING_SUFFIX)).toBe(true);
    monitor.setChecking(false);
    expect(bar.text).toContain("未記録 3");
    expect(bar.text).not.toContain(SYNC_CHECKING_SUFFIX);
    expect(visible.has(bar)).toBe(true);
    monitor.dispose();
  });

  test("すぐ終わる点検では札を出さない（ちらつかせない）", () => {
    const { monitor, bar } = newMonitor();
    const changed = vi.fn();
    monitor.onDidChangeChecking(changed);
    monitor.setChecking(true);
    vi.advanceTimersByTime(SYNC_CHECKING_SHOW_DELAY_MS - 1);
    monitor.setChecking(false);
    vi.advanceTimersByTime(SYNC_CHECKING_SHOW_DELAY_MS);
    expect(visible.has(bar)).toBe(false);
    expect(monitor.isChecking()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    monitor.dispose();
  });
});

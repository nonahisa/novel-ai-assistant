import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/**
 * 外部AIの告知文を足すとき、前に出した告知の控え（`.aiwriter/cache/announcements.json`）を
 * **読めなかったのを「まだ無い」とみなして、新しい1件だけで書き直さない**（共通設計書2.8）。
 * 製品の側（`core/announcementHistory.ts`）は `ledgerUnreadable.test.ts` が見る。
 */
const disk = vi.hoisted(() => ({ refuse: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (String(args[0]).endsWith("announcements.json") && disk.refuse > 0) {
      disk.refuse -= 1;
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    }
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  return { ...actual, default: { ...actual, readFileSync }, readFileSync };
});
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const { novelValidate } = await import("../../../src/mcp/tools/features");

let folder = "";
let history = "";
const BEFORE = `${JSON.stringify(["前に出した告知の言い回し"], null, 2)}\n`;

beforeEach(() => {
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-announce-held-"));
  history = nodePath.join(folder, ".aiwriter", "cache", "announcements.json");
  fs.mkdirSync(nodePath.dirname(history), { recursive: true });
  fs.mkdirSync(nodePath.join(folder, "本文"));
  fs.writeFileSync(
    nodePath.join(folder, ".aiwriter", "config.json"),
    JSON.stringify({ schemaVersion: "1", workTitle: "灯の町", manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-01-01T00:00:00.000Z" })
  );
  fs.writeFileSync(nodePath.join(folder, "本文", "001_灯.txt"), "　港の灯が消えた夜。\n");
  fs.writeFileSync(history, BEFORE);
});
afterEach(() => {
  disk.refuse = 0;
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const validate = () =>
  novelValidate({
    folder,
    feature: "announce",
    filePath: "本文/001_灯.txt",
    response: JSON.stringify({
      xPost: "冬の終わり、少年のもとに一通の便りが届く。",
      activityReport: "第1話を更新しました。".repeat(15),
      afterword: "読んでくださり、ありがとうございます。",
    }),
  }) as { historyAdded: boolean };

test("読めないままなら足さず、前の控えを残して、足せなかったと返す", () => {
  disk.refuse = Infinity;
  expect(validate().historyAdded).toBe(false);
  disk.refuse = 0;
  expect(fs.readFileSync(history, "utf8")).toBe(BEFORE);
});

test("一瞬だけなら、読み直して前の分のうしろへ足す", () => {
  disk.refuse = 1;
  expect(validate().historyAdded).toBe(true);
  expect(JSON.parse(fs.readFileSync(history, "utf8"))).toEqual([
    "前に出した告知の言い回し",
    "冬の終わり、少年のもとに一通の便りが届く。",
  ]);
});

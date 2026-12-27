import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SHARED_LOCK_STALE_MS, tryTakeSharedAiLock } from "../../../src/core/sharedAiLockNode";
import { removeTempFolder } from "../support/tempFolder";

/** ほかのプログラムとのロック。**本物の %TEMP%\novelai-ollama.lock は触らない**（場所を渡す） */
let root: string;
let lock: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-shared-lock-"));
  lock = path.join(root, "ollama.lock");
});
afterEach(() => removeTempFolder(root));

function takenBy(owner: string): void {
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner.txt"), owner);
}

describe("ほかのプログラムとのロック", () => {
  test("空いていれば取り、返すとフォルダーごと消える", async () => {
    const entry = await tryTakeSharedAiLock("試験", lock);
    expect(entry.kind).toBe("held");
    expect(fs.readFileSync(path.join(lock, "owner.txt"), "utf8")).toMatch(/^試験\n/);
    expect((await tryTakeSharedAiLock("別", lock)).kind).toBe("busy");
    if (entry.kind === "held") await entry.release();
    expect(fs.existsSync(lock)).toBe(false);
  });

  test("持たれていれば取らず、名乗りの1行目を返す。相手のロックは消さない", async () => {
    takenBy("\uFEFF測りの台本 gemma4:26b\r\n2026-12-28");
    expect(await tryTakeSharedAiLock("試験", lock)).toEqual({ kind: "busy", owner: "測りの台本 gemma4:26b" });
    expect(fs.existsSync(path.join(lock, "owner.txt"))).toBe(true);
  });

  test("置き去りのロックでは止めないが、消さない。Strata のロックは古くても持ち主が居るとみなす", async () => {
    takenBy("古い測り");
    const later = Date.now() + SHARED_LOCK_STALE_MS + 60_000;
    const entry = await tryTakeSharedAiLock("試験", lock, later);
    expect(entry.kind).toBe("held");
    if (entry.kind === "held") await entry.release();
    expect(fs.existsSync(path.join(lock, "owner.txt"))).toBe(true);

    fs.writeFileSync(path.join(lock, "owner.txt"), "Strata・qwen4");
    expect((await tryTakeSharedAiLock("試験", lock, later)).kind).toBe("busy");
  });

  test("ほかのプログラムが取り直していたら、返すときに触らない", async () => {
    const entry = await tryTakeSharedAiLock("試験", lock);
    fs.writeFileSync(path.join(lock, "owner.txt"), "あとから取った人");
    if (entry.kind === "held") await entry.release();
    expect(fs.existsSync(lock)).toBe(true);
  });
});

import { describe, expect, test, vi } from "vitest";
import { retryAfterKeyRejection } from "../../../src/ai/optionalApiKey";

/**
 * 鍵が無くても使えるAI（Strata）で、401・403 で断られたときだけ鍵を訊いて試し直す
 * （作者の頼み 2026-12-18「StrataのAPIキーの欄を足してください」）。
 * 窓は作り物で、訊く→保存→試し直す、取りやめたら止まる、を見る。
 */

type Outcome = { ok: boolean; kind?: string };
const rejected: Outcome = { ok: false, kind: "authentication_failed" };
const passed: Outcome = { ok: true };

function deps(input: { key?: string; hadKey?: boolean; second?: Outcome }) {
  return {
    rejectedByKey: (outcome: Outcome) => !outcome.ok && outcome.kind === "authentication_failed",
    hasKey: vi.fn(async () => input.hadKey ?? false),
    askKey: vi.fn(async (_hadKey: boolean) => input.key),
    saveKey: vi.fn(async (_key: string) => undefined),
    attempt: vi.fn(async () => input.second ?? passed),
  };
}

describe("鍵で断られたときだけ訊いて試し直す", () => {
  test("断られていなければ訊かない（鍵が無くても選べる）", async () => {
    const d = deps({ key: "x" });
    expect(await retryAfterKeyRejection(passed, d)).toBe(passed);
    expect(d.askKey).not.toHaveBeenCalled();
    expect(d.attempt).not.toHaveBeenCalled();
  });

  test("鍵の問題でない失敗（つながらない）でも訊かない", async () => {
    const d = deps({ key: "x" });
    const notRunning = { ok: false, kind: "not_running" };
    expect(await retryAfterKeyRejection(notRunning, d)).toBe(notRunning);
    expect(d.askKey).not.toHaveBeenCalled();
  });

  test("401 なら訊き、入れたら保存して試し直す", async () => {
    const d = deps({ key: "strata-fake-key-0123456789" });
    const result = await retryAfterKeyRejection(rejected, d);
    expect(d.askKey).toHaveBeenCalledWith(false);
    expect(d.saveKey).toHaveBeenCalledWith("strata-fake-key-0123456789");
    expect(d.attempt).toHaveBeenCalledTimes(1);
    expect(result).toBe(passed);
  });

  test("鍵を入れてあったなら「入れ直し」として訊く", async () => {
    const d = deps({ key: "strata-fake-key-0123456789", hadKey: true });
    await retryAfterKeyRejection(rejected, d);
    expect(d.askKey).toHaveBeenCalledWith(true);
  });

  test("取りやめたら保存も試し直しもせず、元の失敗を返す（今までどおり止まる）", async () => {
    const d = deps({ key: undefined });
    expect(await retryAfterKeyRejection(rejected, d)).toBe(rejected);
    expect(d.saveKey).not.toHaveBeenCalled();
    expect(d.attempt).not.toHaveBeenCalled();
  });

  test("試し直しでまた断られても、もう一度は訊かない（回し続けない）", async () => {
    const d = deps({ key: "strata-fake-key-0123456789", second: rejected });
    expect(await retryAfterKeyRejection(rejected, d)).toBe(rejected);
    expect(d.askKey).toHaveBeenCalledTimes(1);
  });
});

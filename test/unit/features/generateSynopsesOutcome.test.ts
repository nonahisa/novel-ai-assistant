import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { commands } from "../support/vscodeStub";
import { settleLogWrites } from "../../../src/core/logger";
import { registerProgressCancelCommand } from "../../../src/views/progress";
import { AIError } from "../../../src/ai/types";

/**
 * 各話あらすじの終わりの知らせ（2026-12-24 の点検）。**作れた話の数だけを「保存した」と言う。**
 * 直す前は、10話のうち2話目で中止しても「10 話ぶんは保存しています」と出た（頼んだ数から
 * 失敗の数を引いていたので、まだ頼んでいない話まで作れたことになった）。
 */

let harness: ExtractHarness;
let confirms: ConfirmPicker;
vi.mock("../../../src/ai/registry", () => ({ ensureConfigured: async () => harness.resolved() }));
const { generateSynopses } = await import("../../../src/features/generateSynopses");

const EPISODES = 10;
const messages = (): string => harness.notices.map((notice) => notice.message).join("\n");
const reply = { synopsis: "灯が橋を渡る。", subtitles: [], confidence: "high", emotion: null };
let pressCancel: () => void;

async function savedCount(): Promise<number> {
  const set = await harness.readJson<{ episodes: unknown[] }>("設定/chapter_synopses.json");
  return set?.episodes.length ?? 0;
}

beforeEach(async () => {
  harness = await createExtractHarness();
  confirms = answerConfirms("実行");
  Object.assign(commands, {
    registerCommand: (_id: string, run: () => void) => {
      pressCancel = run;
      return { dispose: () => undefined };
    },
  });
  registerProgressCancelCommand();
  for (let chapter = 1; chapter <= EPISODES; chapter++) {
    await harness.put(`本文/${String(chapter).padStart(3, "0")}_橋.txt`, `灯は${chapter}本目の橋を渡った。\n`);
  }
});

afterEach(async () => {
  confirms.restore();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

/** n 回目の頼みで［中止］を押す。頼みは途中で切れる（本物の AI の口と同じ形） */
function cancelAt(n: number): void {
  harness.answer = () => {
    if (harness.sent.length < n) return reply;
    pressCancel();
    throw new AIError("処理を中止しました。", "aborted");
  };
}

describe("途中で中止したとき", () => {
  test("3話目で中止したら、作れた2話だけを保存したと言い、残りの数と続け方を言う", async () => {
    cancelAt(3);

    expect(await generateSynopses(harness.work, harness.registry())).toBe("cancelled");

    expect(await savedCount()).toBe(2);
    expect(messages()).toContain("中止しました。10話のうち、あらすじを作れたのは2話で、その分は保存しています。");
    expect(messages()).toContain("残りの8話");
    // 止めたのは作者なので、途中で切れた話を失敗に数えない
    expect(messages()).not.toContain("作れなかった");
  });

  test("1話目で中止したら、保存したとは言わない", async () => {
    cancelAt(1);
    await generateSynopses(harness.work, harness.registry());
    expect(messages()).toContain("中止しました。あらすじは1話も作っていません。");
    expect(messages()).not.toContain("保存して");
  });
});

describe("最後まで回したとき", () => {
  test("全部作れたら、その数を言う", async () => {
    harness.answer = () => reply;
    expect(await generateSynopses(harness.work, harness.registry())).toBe("done");
    expect(await savedCount()).toBe(EPISODES);
    expect(messages()).toContain("10 話のあらすじを作りました。");
  });

  test("作れない話があれば、それを先に言う", async () => {
    harness.answer = () => (harness.sent.length === 4 ? { ...reply, synopsis: "" } : reply);
    await generateSynopses(harness.work, harness.registry());
    expect(await savedCount()).toBe(9);
    expect(messages()).toContain("あらすじを作れなかった話が1話あります。作れた9話は保存しました。");
  });
});

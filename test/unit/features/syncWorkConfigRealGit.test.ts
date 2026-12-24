import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  CONFIG,
  EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 作品の設定と、更新時刻の無い一覧を2台で別々に直したあとの［保存・同期］を、**本物の git で**
 * 終わりの状態と、画面に出た文まで見る（設計書5.5.18）。
 *
 * 前は、作品の設定は訊かれずにこのパソコンの側だけになり「同じ箇所の衝突はありませんでした」、
 * 更新時刻の無い一覧は［全部、新しいほうを採る］でいつもこのパソコンの側になり「新しいほうに
 * 揃えました」と出ていた（2026-12-24）。
 */

const screen = useRealFilesAndScreen();
type Fields = Record<string, unknown>;

describe.each(PLACE_SHAPES)("作品の設定と、更新時刻の無い一覧（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  const startFrom = (file: string, text: string): void => {
    two.sendFromThere({ [file]: text }, "はじめ");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
  };
  const configWith = (extra: Fields): string =>
    `${JSON.stringify({ ...(JSON.parse(two.here.read(CONFIG)) as Fields), ...extra }, null, 2)}\n`;
  const fields = (text: string): Fields => JSON.parse(text) as Fields;

  test("違う欄を変えていたら、訊かずに両方の変更が残って送られる", async () => {
    startFrom(CONFIG, configWith({}));
    two.sendFromThere({ [CONFIG]: configWith({ announce: { hashtags: ["創作"], workUrl: "" } }) });
    two.here.write(CONFIG, configWith({ memoMarkers: ["slash"] }));
    await sync();

    expect(screen.quickPicks).toEqual([]);
    expect(fields(two.here.read(CONFIG))).toMatchObject({
      announce: { hashtags: ["創作"], workUrl: "" },
      memoMarkers: ["slash"],
    });
    expect(two.remoteText(CONFIG)).toBe(two.here.read(CONFIG));
    expect(screen.text()).not.toContain("衝突はありませんでした");
    expect(screen.text()).toContain("設定資料など 1件は自動で合わせました");
  });

  test("同じ欄を違うように変えていたら、決めずに訊き、選んだほうが送られる", async () => {
    startFrom(CONFIG, configWith({}));
    two.sendFromThere({ [CONFIG]: configWith({ announce: { hashtags: ["創作"], workUrl: "" } }) });
    two.here.write(CONFIG, configWith({ announce: { hashtags: ["短編"], workUrl: "" } }));
    screen.answers.unshift("1件ずつ選ぶ");
    screen.picks.push("右の文を残す");
    await sync();

    expect(screen.quickPicks.map((one) => one.title)).toEqual(["config.json：どちらの文を残しますか"]);
    expect(fields(two.remoteText(CONFIG)).announce).toEqual({ hashtags: ["創作"], workUrl: "" });
  });

  test("機械の記録だけがぶつかったときは、「衝突はありませんでした」と言い切らない", async () => {
    const pending = ".aiwriter/pending-characters/char_002.json";
    startFrom(pending, '{"v":0}\n');
    two.sendFromThere({ [pending]: '{"v":"there"}\n', [EPISODE]: episode("もう1台が直した二行目") });
    two.here.write(pending, '{"v":"here"}\n');
    await sync();
    expect(screen.quickPicks).toEqual([]);
    expect(screen.text()).toContain("本文と設定資料に、同じ箇所の衝突はありませんでした");
  });

  describe("［全部、新しいほうを採る］", () => {
    const FIELDS = "設定/custom_fields.json";
    const custom = (...labels: string[]): string =>
      `${JSON.stringify(
        { schemaVersion: "0.1", fields: labels.map((label, index) => ({ key: `field_00${index + 1}`, label })) },
        null,
        2
      )}\n`;

    test("更新時刻の無い一覧は、新しいほうと言わずに1件ずつ選んでもらい、件数を言う", async () => {
      startFrom(FIELDS, custom("誕生日"));
      two.here.write(FIELDS, custom("誕生日", "身長"));
      two.sendFromThere({ [FIELDS]: custom("誕生日", "あとから足した家紋") });
      screen.answers.unshift("全部、新しいほうを採る");
      screen.picks.push("右の文を残す");
      await sync();

      expect(screen.quickPicks.map((one) => one.title)).toEqual(["custom_fields.json：どちらの文を残しますか"]);
      expect(two.remoteText(FIELDS)).toBe(custom("誕生日", "あとから足した家紋"));
      expect(screen.text()).toContain("設定資料 1件は、更新時刻が無く新しいほうを決められないので、1件ずつ選んでください");
      expect(screen.text()).not.toContain("新しいほうに揃えました");
    });
  });
});

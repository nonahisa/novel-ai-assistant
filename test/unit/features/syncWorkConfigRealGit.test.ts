import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
import { readRememberedFace } from "../../../src/core/manuscriptFaceStore";
import { readWorkConfig, type WorkRegistry } from "../../../src/core/workRegistry";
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
import { window } from "../support/vscodeStub";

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

  test("開く画面を2台が違うように選んでいたら、訊かずに新しいほうが残って送られる（台帳 D0289）", async () => {
    startFrom(CONFIG, configWith({}));
    const note = { manuscriptFace: { face: "note", chosenAt: "2027-01-01T10:00:00.000Z" }, noteArticles: true };
    const vertical = { manuscriptFace: { face: "vertical", chosenAt: "2027-01-01T11:00:00.000Z" }, noteArticles: false };
    two.sendFromThere({ [CONFIG]: configWith({ ...note, announce: { hashtags: ["創作"], workUrl: "" } }) });
    two.here.write(CONFIG, configWith(vertical));
    await sync();

    expect(screen.quickPicks).toEqual([]);
    expect(fields(two.here.read(CONFIG))).toMatchObject({ ...vertical, announce: { hashtags: ["創作"] } });
    expect(two.remoteText(CONFIG)).toBe(two.here.read(CONFIG));
  });

  test("もう1台だけが開く画面を選んでいたら、その画面が届く", async () => {
    startFrom(CONFIG, configWith({}));
    const note = { manuscriptFace: { face: "note", chosenAt: "2027-01-01T10:00:00.000Z" }, noteArticles: true };
    two.sendFromThere({ [CONFIG]: configWith(note) });
    two.here.write(CONFIG, configWith({ memoMarkers: ["slash"] }));
    await sync();

    expect(screen.quickPicks).toEqual([]);
    expect(fields(two.remoteText(CONFIG))).toMatchObject({ ...note, memoMarkers: ["slash"] });
    expect(await readRememberedFace(two.work)).toBe("note");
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

  /*
    前は、訊いている間ずっと設定ファイルに食い違いの印が入っていた。その間は作品の設定を読めず、
    本文の置き場を変えてある作品でも既定の「本文」を見に行く機能があり、作品の種類は「決めていない」と
    覚えられて、同期のあとも戻らなかった（2026-12-24）
  */
  describe("訊いている間と、途中でやめたあと", () => {
    /** 選ぶ窓が出ている間に設定を読んでみて、読めた置き場（読めなければ、わけ）を控える */
    const readWhileAsking = (): string[] => {
      const seen: string[] = [];
      const show = window.showQuickPick;
      window.showQuickPick = (async (...args: Parameters<typeof show>) => {
        seen.push(
          await readWorkConfig(two.work).then(
            (config) => config?.manuscriptDir ?? "（設定が無い）",
            (error: unknown) => String(error)
          )
        );
        return show(...args);
      }) as typeof show;
      return seen;
    };
    const bothChanged = (): string => {
      startFrom(CONFIG, configWith({ manuscriptDir: "原稿" }));
      two.sendFromThere({ [CONFIG]: configWith({ workTitle: "もう1台の題" }) });
      const mine = configWith({ workTitle: "手元の題" });
      two.here.write(CONFIG, mine);
      return mine;
    };

    test("訊いている間も、作品の設定はこのパソコンの中身で読める", async () => {
      bothChanged();
      screen.answers.unshift("1件ずつ選ぶ");
      screen.picks.push("右の文を残す");
      const seen = readWhileAsking();
      await sync();
      expect(seen).toEqual(["原稿"]);
      expect(fields(two.remoteText(CONFIG)).workTitle).toBe("もう1台の題");
      expect(screen.text()).not.toContain("手で入力した文");
    });

    test("選ばずにやめたら、作品の設定は前とまったく同じ中身に戻る", async () => {
      const mine = bothChanged();
      screen.answers.unshift("1件ずつ選ぶ");
      screen.picks.push(undefined);
      const seen = readWhileAsking();
      await sync();
      expect(seen).toEqual(["原稿"]);
      expect(two.here.read(CONFIG)).toBe(mine);
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
      expect(() => two.here.git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
      expect(screen.text()).not.toContain("手で入力した文");
    });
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
      expect(screen.text()).toContain("設定資料 1件は、更新時刻がなく、新しいほうを判別できないため、1件ずつ選んでください");
      expect(screen.text()).not.toContain("新しいほうに統一しました");
    });
  });
});

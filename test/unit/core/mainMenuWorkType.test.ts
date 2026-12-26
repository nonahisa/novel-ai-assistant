import { describe, expect, test } from "vitest";
import { processCommandsUsableHere, processRequiredCommands } from "../../../src/core/processAvailability";
import { canRunProcesses } from "../../../src/core/runtime";
import { buildMenuCategories, searchMenu, WORK_TYPE_HINT } from "../../../src/core/mainMenuModel";
import { buildMainMenuView, buildMenuFoundOne, judgeMenuPress, locateMenuCommand, type MainMenuState } from "../../../src/core/mainMenuView";
import { DETAIL_MENU_ARGS } from "../../../src/core/workTarget";
import { listedCommands, menuInput, shownItems } from "../support/mainMenuItems";

/**
 * メニューを、選んだ作品の形式（設計書6.70.1）・種類（6.109.7）と、動く環境（5.8.16）で絞る。
 *
 * 合わない操作は、同じ所に灰色で並ぶ（作者の決定 2026-12-26、台帳 D0084）。ここの `listedCommands` は
 * 灰色を除いた「その作品に使う操作」。作品を選んでいなければ絞らない。
 */
const novel = listedCommands();

describe("選んだ作品の形式で絞る", () => {
  test("小説・脚本・形式を決めていない作品では、同じものが並ぶ", () => {
    expect(listedCommands({ column: "novel" })).toEqual(novel);
    expect(listedCommands({ column: "script" })).toEqual(novel);
  });

  test("創作メモ集では物語向けの操作が消え、書く・直す・使い方は残る", () => {
    const memo = listedCommands({ column: "memo" });
    for (const command of [
      "novelai.createPlot",
      "novelai.generatePlot",
      "novelai.generateSynopses",
      "novelai.checkContradictions",
      "novelai.checkForeshadows",
      "novelai.checkDeviations",
      "novelai.extractSettings",
      "novelai.openSettingsPanel",
    ]) {
      expect(novel, command).toContain(command);
      expect(memo, command).not.toContain(command);
    }
    for (const command of [
      "novelai.checkTypos",
      "novelai.checkNotation",
      "novelai.checkProofread",
      "novelai.showWritingStats",
      "novelai.copyForPosting",
      "novelai.openManual",
    ]) {
      expect(memo, command).toContain(command);
    }
  });

  test("作品を選んでいなければ絞らない", () => {
    expect(listedCommands({ hasSelectedWork: false, column: "memo", kind: "lyrics" })).toEqual(
      listedCommands({ hasSelectedWork: false })
    );
  });
});

describe("選んだ作品の種類で絞る", () => {
  test("エッセイでは人物・筋・伏線の操作が消え、プロット・校正・書き出しは残る", () => {
    const essay = listedCommands({ column: "novel", kind: "essay" });
    for (const command of [
      "novelai.checkContradictions",
      "novelai.checkForeshadows",
      "novelai.checkDeviations",
      "novelai.extractSettings",
      "novelai.openSettingsPanel",
      "novelai.createEpisodePlot",
    ]) {
      expect(essay, command).not.toContain(command);
    }
    for (const command of [
      "novelai.createPlot",
      "novelai.checkTypos",
      "novelai.checkProofread",
      "novelai.showWritingStats",
      "novelai.openPlotMode",
      "novelai.generateSynopses",
      "novelai.openEpubEditor",
      // 種類を変える入口は残る
      "novelai.setWorkKind",
    ]) {
      expect(essay, command).toContain(command);
    }
  });

  test("漫画の原作・台本は物語なので、小説と同じものが並ぶ", () => {
    for (const kind of ["manga", "script", "novel"] as const) {
      expect(listedCommands({ kind }), kind).toEqual(expect.arrayContaining(novel));
    }
  });

  test("形式を決めていなくても、種類が歌詞なら絞る", () => {
    expect(listedCommands({ kind: "lyrics" })).not.toContain("novelai.checkForeshadows");
    expect(listedCommands({ kind: "lyrics" })).toContain("novelai.checkTypos");
  });

  test("並びから外した操作も、探せばわけと戻し方が出る。種類が合わなければ押せない", () => {
    const found = searchMenu("伏線検知", menuInput({ kind: "essay" })).find((item) => item.command === "novelai.checkForeshadows");
    expect(found).toMatchObject({ state: "blocked", hint: WORK_TYPE_HINT });
    expect(found?.nextStep).toContain("変えられます");
  });
});

/*
  「メモ集から物語が生まれた」ような越境の道を塞がない（`workTypeVisibility.ts` の冒頭）。
  形式だけの食い違いは、押したあとの関門も断らない
*/
describe("形式だけが合わない操作は、探せば押せる", () => {
  const foreshadows = "novelai.checkForeshadows";
  const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
    mode: "author",
    runtimeAllowsProcesses: true,
    aiGray: () => undefined,
    works: [{ id: "a", title: "雨の駅" }],
    selectedId: "a",
    column: "memo",
    ...over,
  });

  test("探すと、わけを添えて、灰色にしない。並びでは灰色", () => {
    const found = searchMenu("伏線検知", menuInput({ column: "memo" })).find((item) => item.command === foreshadows);
    expect(found?.state).toBe("ready");
    expect(found?.hint).toContain("形式");
    expect(found?.nextStep).toContain("変えられます");
    expect(shownItems({ column: "memo" }).find((item) => item.command === foreshadows)?.state).toBe("blocked");
  });

  test("並びの灰色は、押しても動かさず、わけと動かし方を言う", () => {
    const verdict = judgeMenuPress({ command: foreshadows, workId: "a" }, { view: buildMainMenuView(state()) }, "a");
    expect(verdict).toMatchObject({ kind: "refused", refusal: { reason: "blocked", nextStep: expect.stringContaining("「操作を探す」") } });
  });

  test("光らせるときは、灰色の行でなく、押せる探した形で出す", () => {
    const now = state();
    expect(locateMenuCommand(foreshadows, buildMainMenuView(now), now)).toMatchObject({
      key: `found:${foreshadows}`,
      found: { items: [{ state: "ready" }] },
    });
  });

  test("光らせて出した1件も押せて、選んだ作品で動く", () => {
    const found = buildMenuFoundOne(foreshadows, state());
    expect(found?.items[0]).toMatchObject({ state: "ready" });
    expect(judgeMenuPress({ command: foreshadows, workId: "a" }, { view: buildMainMenuView(state()), found }, "a")).toEqual({
      kind: "run",
      command: foreshadows,
      args: [DETAIL_MENU_ARGS],
    });
  });

  test("AI に届かないときは、AI の灰色のまま（押せば確かめ直す）", () => {
    const [item] = buildMenuFoundOne(foreshadows, state({ aiGray: () => "unreachable" }))?.items ?? [];
    expect(item.state).toBe("aiGray");
    expect(item.tip).toContain("形式");
  });

  test("種類も合わなければ、種類の関門が断るので押せない", () => {
    expect(buildMenuFoundOne(foreshadows, state({ kind: "lyrics" }))?.items[0].state).toBe("blocked");
  });

  test("よく使う4つは、合わない形式では出さないまま", () => {
    const quick = (over: Partial<MainMenuState>): string[] => buildMainMenuView(state(over)).quick.map((one) => one.command);
    for (const command of quick({})) expect([...listedCommands({ column: "memo" }), "novelai.openWorkFolder"]).toContain(command);
  });
});

describe("中身が全部隠れた分類・小分類は、見出しごと出さない", () => {
  test.each([
    ["ブラウザ版", { runtimeAllowsProcesses: false }],
    ["創作メモ集", { column: "memo" }],
    ["歌詞", { kind: "lyrics" }],
    ["作品を選んでいない", { hasSelectedWork: false }],
  ] as const)("%s", (_name, over) => {
    const categories = buildMenuCategories(menuInput(over));
    expect(categories.length).toBeGreaterThan(0);
    for (const category of categories) {
      expect(category.sections.length, category.label).toBeGreaterThan(0);
      for (const section of category.sections) expect(section.items.length, category.label).toBeGreaterThan(0);
    }
  });
});

/*
  ブラウザ版で使えない操作は並べない（作者の裁定、2026-10-31「ブラウザー版も隠す」）。
  画面がブラウザかでは分けない（同日「動くものは出す」）。Codespaces など、拡張機能が
  Node で動く所では出す
*/
describe("外部プロセスを起こせるかで絞る", () => {
  test("起こせない環境では、要る操作は探しても出ない", () => {
    const needs = new Set(processRequiredCommands());
    const web = menuInput({ runtimeAllowsProcesses: false });
    for (const command of needs) {
      expect(listedCommands({ runtimeAllowsProcesses: false }), command).not.toContain(command);
    }
    expect(searchMenu("復元", web).filter((item) => needs.has(item.command))).toEqual([]);
    expect(searchMenu("復元", menuInput()).some((item) => needs.has(item.command))).toBe(true);
  });

  test("出す・隠すは、外部プロセスを起こせるかだけで決まる", () => {
    expect(processCommandsUsableHere()).toBe(canRunProcesses());
  });
});

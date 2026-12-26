import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { isCommandAllowed } from "../../../src/core/editorMode";
import { judgeEditorProgress, type EditorProgressFacts } from "../../../src/core/editorProgress";
import {
  buildMainMenuView,
  EDITOR_JOIN_FIRST_HINT,
  judgeMenuPress,
  type MainMenuState,
} from "../../../src/core/mainMenuView";
import { SELECT_WORK_HINT } from "../../../src/core/mainMenuModel";
import { resolveEditorEntry } from "../../../src/core/menuPath";
import {
  EDITOR_END_WORK_COMMAND,
  EDITOR_JOIN_COMMAND,
  EDITOR_STEP_DEFS,
  EDITOR_STEP_REFERENCED_COMMANDS,
  EDITOR_WORK_COMMAND,
} from "../../../src/core/stepDefs";
import { DETAIL_MENU_ARGS } from "../../../src/core/workTarget";

/**
 * 編集者モードの手順（作者の指示 2026-11-05 夜「編集者用のメニューは専用のものを表示するようにして、
 * 上から順番に処理したら終わるようにしたほうがよさそうです」。設計書5.6.6・6.124.5）。
 *
 * メニューの上に、作品・状態の行・手順1〜7・ヘルプ・作者モードへ切替 が並ぶ。
 * 手順に並べる操作は、編集者モードで押せる操作だけ。
 */
const facts: EditorProgressFacts = {
  sync: { behind: 0, ahead: 0, dirty: 0 },
  myLocks: [],
  myProposals: [],
  seenDecisions: new Set(),
};
const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
  mode: "editor",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  works: [
    { id: "a", title: "氷の街" },
    { id: "b", title: "砂の塔" },
  ],
  selectedId: "a",
  editor: { progress: judgeEditorProgress(facts), lines: [] },
  ...over,
});

describe("編集者メニューの手順の定義", () => {
  test("手順は上から順に7つ", () => {
    expect(EDITOR_STEP_DEFS.map((def) => def.label)).toEqual([
      "1. 最新原稿の受け取り",
      "2. 校閲範囲の選択",
      "3. 機械による検出",
      "4. 修正提案・メモ（意見）",
      "5. 置いた提案の見直し",
      "6. 校閲終了・作者へ返却",
      "7. 作者の採否",
    ]);
  });

  test("並べる操作は、詳細メニューに実在するか、ここで名前と説明を持つ", () => {
    for (const def of EDITOR_STEP_DEFS) {
      for (const entry of def.entries) {
        expect(resolveEditorEntry(entry), JSON.stringify(entry)).toBeDefined();
      }
    }
  });

  test("並べる操作は、package.json に実在し、編集者モードで押せる", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      contributes: { commands: Array<{ command: string }> };
    };
    const known = new Set(pkg.contributes.commands.map((entry) => entry.command));
    for (const command of [
      ...EDITOR_STEP_REFERENCED_COMMANDS,
      EDITOR_WORK_COMMAND,
      EDITOR_END_WORK_COMMAND,
      EDITOR_JOIN_COMMAND,
    ]) {
      expect(known.has(command), `${command} が package.json に無い`).toBe(true);
      expect(isCommandAllowed(command, "editor"), `${command} が編集者モードで押せない`).toBe(true);
    }
  });

  test("受け取りは「保存・同期」（編集者は受け取るだけ）、4は修正とメモの両方を並べる", () => {
    const byKey = new Map(EDITOR_STEP_DEFS.map((def) => [def.key, def]));
    expect(byKey.get("receive")?.entries).toEqual(["novelai.saveAndSync"]);
    const propose = (byKey.get("propose")?.entries ?? []).map((entry) =>
      typeof entry === "string" ? entry : entry.command
    );
    expect(propose).toEqual(["novelai.proposeEditByHand", "novelai.addSceneMemo"]);
    const detect = (byKey.get("detect")?.entries ?? []).map((entry) =>
      typeof entry === "string" ? entry : entry.command
    );
    // AI を使わない表記ゆれ検知から並べ、説明にそう書く
    expect(detect[0]).toBe("novelai.checkNotation");
    expect(byKey.get("detect")?.detail).toContain("AI");
  });

  test("説明の1行目は40字以内で、強調の印と内輪の呼び名を置かない", () => {
    for (const def of EDITOR_STEP_DEFS) {
      const head = def.detail.split("\n")[0];
      expect(head.length, def.label).toBeLessThanOrEqual(40);
      expect(def.detail.includes("*".repeat(2)), def.label).toBe(false);
      expect(def.detail.includes("母艦"), def.label).toBe(false);
    }
  });
});

describe("手順の並び", () => {
  const editorOf = (over: Partial<MainMenuState> = {}) => buildMainMenuView(state(over)).editor!;
  const stepOf = (key: string, over: Partial<MainMenuState> = {}) =>
    editorOf(over).steps.find((step) => step.key === `step:${key}`)!;

  test("手順1〜7・ヘルプ・作者モードへ切替。作者モードには出さない", () => {
    const editor = editorOf();
    expect(editor.steps.map((step) => step.label)).toEqual(EDITOR_STEP_DEFS.map((def) => def.label));
    expect([editor.help.label, editor.back.label]).toEqual(["ヘルプ", "作者モードへ切替"]);
    expect(buildMainMenuView(state({ mode: "author" })).editor).toBeUndefined();
  });

  test("作品の欄に、招待から作品を追加と、選んだ作品の登録解除がある", () => {
    const actions = (over: Partial<MainMenuState>) => buildMainMenuView(state(over)).works.actions.map((button) => button.command);
    expect(actions({})).toEqual([EDITOR_JOIN_COMMAND, EDITOR_END_WORK_COMMAND]);
    expect(actions({ selectedId: undefined })).toEqual([EDITOR_JOIN_COMMAND]);
  });

  test("作品がまだ無いときは受け取る操作を一番上に出し、手順は押せない", () => {
    const none = { works: [], selectedId: undefined };
    expect(buildMainMenuView(state(none)).quick.map((button) => button.command)).toEqual([EDITOR_JOIN_COMMAND]);
    expect(stepOf("range", none).button).toMatchObject({ state: "blocked", hint: EDITOR_JOIN_FIRST_HINT });
  });

  test("作品を選んでいないときは、手順は押せず、作品を選ぶよう言う", () => {
    expect(stepOf("range", { selectedId: undefined }).button).toMatchObject({ state: "blocked", hint: SELECT_WORK_HINT });
  });

  test("印が出る（済み・次はここ・まだ）。次の手順だけ開いて見せる", () => {
    expect(stepOf("receive").markText).toContain("済み");
    expect(stepOf("range").markText).toContain("次はここ");
    expect(stepOf("detect").markText).toContain("まだ");
    expect(editorOf().steps.filter((step) => step.open).map((step) => step.key)).toEqual(["step:range"]);
  });

  test("押すだけの手順は、行そのものが選んだ作品で命令を走らせる", () => {
    const view = buildMainMenuView(state());
    expect(stepOf("range").button?.command).toBe("novelai.toggleReviewLock");
    expect(judgeMenuPress({ command: "novelai.toggleReviewLock", workId: "a" }, { view }, "a")).toEqual({
      kind: "run",
      command: "novelai.toggleReviewLock",
      args: [DETAIL_MENU_ARGS],
    });
  });

  test("いくつか並ぶ手順は、開くと操作が並ぶ", () => {
    expect(stepOf("propose").button).toBeUndefined();
    expect(stepOf("propose").items.map((button) => button.label)).toEqual(["修正提案", "ここにメモ（意見）を追加"]);
  });
});

test("設定 novelai.mode の変化を見て、選べる作品とメニューを読み直し、編集者モードなら前へ出す", () => {
  const source = readFileSync("src/extension.ts", "utf8");
  const at = source.indexOf('affectsConfiguration("novelai.mode")');
  expect(at, "novelai.mode の変化を見ていない").toBeGreaterThan(-1);
  const body = source.slice(at, at + 1000);
  expect(body).toContain("refreshSelectableWorks().then(() => mainMenu.refresh())");
  expect(body).toContain("`${MAIN_MENU_VIEW_ID}.focus`");
});

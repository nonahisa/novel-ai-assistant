import { describe, expect, test } from "vitest";
import { allActions, commandsHiddenForMode, findAction, isItemVisibleInRuntime } from "../../../src/core/actionTree";
import type { WorkMode } from "../../../src/core/editorMode";
import { searchMenu } from "../../../src/core/mainMenuModel";
import {
  buildMainMenuView,
  buildMenuFound,
  judgeMenuPress,
  menuInputOf,
  shownMenuButtons,
  type MainMenuState,
} from "../../../src/core/mainMenuView";
import {
  EDITOR_END_WORK_COMMAND,
  EDITOR_JOIN_COMMAND,
  EDITOR_MENU_BACK_COMMAND,
  EDITOR_MENU_HELP,
  EDITOR_STEP_DEFS,
  STEP_DEFS,
  STEP_REFERENCED_COMMANDS,
} from "../../../src/core/stepDefs";
import { FRONT_MANUSCRIPT_COMMANDS, isDetailMenuArgs } from "../../../src/core/workTarget";

/**
 * 前の3つのメニュー（簡単ステップメニュー・詳細メニュー・編集者メニュー）から押せた操作が、
 * 新しいメニューの並びか探す欄に全部あり、**実際に動かしてよいと判定される**こと（設計書6.124.5）。
 *
 * 前の並びは画面ごと無くなったので、その元の表（`ACTION_TREE`・`STEP_DEFS`・`EDITOR_STEP_DEFS`）と
 * 突き合わせる。
 */
const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
  mode: "author",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  works: [{ id: "a", title: "雨の駅" }],
  selectedId: "a",
  ...over,
});

/** 作品を選んだ画面で押せるか。並びに無ければ、名前で探して押す */
function press(command: string, now: MainMenuState) {
  const view = buildMainMenuView(now);
  const inList = shownMenuButtons({ view }).some((button) => button.command === command);
  const label = findAction(command)?.label ?? "";
  const found = inList ? undefined : buildMenuFound(label, searchMenu(label, menuInputOf(now)), now);
  return judgeMenuPress({ command, workId: now.selectedId ?? null }, { view, found }, now.selectedId ?? null);
}

/** 詳細メニューに並んでいた操作 */
function oldList(mode: WorkMode, runtimeAllowsProcesses: boolean): string[] {
  const hidden = commandsHiddenForMode(mode);
  return allActions()
    .filter((item) => !item.hiddenFromActionList && !hidden.has(item.command))
    .filter((item) => isItemVisibleInRuntime(item, runtimeAllowsProcesses))
    .map((item) => item.command);
}

const commandOf = (entry: string | { command: string }): string => (typeof entry === "string" ? entry : entry.command);

describe("前のメニューから押せた操作は、新しいメニューからも押せる", () => {
  test.each([
    ["手元", true],
    ["ブラウザ版", false],
  ] as const)("作者モード：段と詳細メニュー（%s）", (_name, runtimeAllowsProcesses) => {
    const before = new Set([
      ...oldList("author", runtimeAllowsProcesses),
      ...STEP_REFERENCED_COMMANDS.filter((command) => isItemVisibleInRuntime(findAction(command)!, runtimeAllowsProcesses)),
    ]);
    expect(before.size).toBeGreaterThan(80);
    const now = state({ runtimeAllowsProcesses });
    expect([...before].filter((command) => press(command, now).kind !== "run")).toEqual([]);
  });

  test("編集者モード：手順・ヘルプ・参加・登録解除・作者モードへ戻る・詳細メニュー", () => {
    const now = state({ mode: "editor" });
    const editorMenu = [
      ...EDITOR_STEP_DEFS.flatMap((def) => def.entries.map(commandOf)),
      ...EDITOR_MENU_HELP.map(commandOf),
      EDITOR_JOIN_COMMAND,
      EDITOR_END_WORK_COMMAND,
      EDITOR_MENU_BACK_COMMAND,
    ];
    expect(editorMenu.filter((command) => press(command, now).kind !== "run")).toEqual([]);
    // 編集者モードで押せない操作は、前も灰色だった。わけを言えれば落ちていない
    const silent = oldList("editor", true).filter((command) => {
      const verdict = press(command, now);
      return verdict.kind === "refused" && verdict.refusal.reason !== "blocked";
    });
    expect(silent).toEqual([]);
  });

  test("段の表に、操作の木に無い物が混ざっていない（突き合わせが空振りしない）", () => {
    expect(STEP_DEFS.length).toBeGreaterThan(0);
    expect(STEP_REFERENCED_COMMANDS.filter((command) => !findAction(command))).toEqual([]);
  });
});

/**
 * 作品が要る操作には「作品名の見えているメニューから押した」印を渡す（作者の判断 2026-11-02）。
 * **印が無いと、コマンドの側はコマンドパレットから呼ばれたのと見分けられない。** 要らない操作へ
 * 渡すと、開いているファイルに効く操作の相手がすり替わる。
 */
describe("メニューから押した印", () => {
  test("作品が要る操作と、前に出ている原稿を書き換える操作にだけ渡す", () => {
    const now = state();
    let requiring = 0;
    for (const button of shownMenuButtons({ view: buildMainMenuView(now) })) {
      const verdict = press(button.command, now);
      if (verdict.kind !== "run") throw new Error(button.command);
      const item = findAction(button.command);
      if (!item) continue;
      const marked = (Boolean(item.requiresWork) || FRONT_MANUSCRIPT_COMMANDS.has(item.command)) && item.command.startsWith("novelai.");
      if (marked) requiring += 1;
      expect(isDetailMenuArgs(verdict.args[0]), button.command).toBe(marked);
      if (!marked) expect(verdict.args, button.command).toEqual([]);
    }
    expect(requiring).toBeGreaterThan(20);
  });
});

/*
  灰色でも押せる（作者の決め 2026-11-30「灰色で残し、押すと理由と次の操作」。設計書6.120）
*/
describe("AI に届かないときの灰色", () => {
  const typo = (aiGray: MainMenuState["aiGray"]) =>
    shownMenuButtons({ view: buildMainMenuView(state({ aiGray })) }).find((b) => b.command === "novelai.checkTypos");

  test("わけの短い言葉を出し、押す口は残す。届けば出さない", () => {
    expect(typo(() => "unreachable")).toMatchObject({ state: "aiGray", hint: "AIに届かない" });
    expect(typo(() => "keyRejected")).toMatchObject({ state: "aiGray", hint: "鍵が使えない" });
    expect(typo(() => undefined)?.hint).toBeUndefined();
    expect(typo(() => "unreachable")?.tip).not.toContain("作品を登録すると使えます");
    expect(press("novelai.checkTypos", state({ aiGray: () => "unreachable" })).kind).toBe("run");
  });

  test("AI を使わない操作は、灰色にしない", () => {
    const plain = shownMenuButtons({ view: buildMainMenuView(state({ aiGray: () => "unreachable" })) }).filter(
      (button) => !button.usesAI && button.state !== "ready"
    );
    expect(plain.map((button) => button.label)).toEqual([]);
  });
});

import { describe, expect, test, vi } from "vitest";
import { describeEditorStatus, judgeEditorProgress } from "../../../src/core/editorProgress";
import { searchMenu } from "../../../src/core/mainMenuModel";
import {
  buildMainMenuView,
  buildMenuFound,
  menuInputOf,
  REGISTER_WORK_COMMANDS,
  shownMenuButtons,
  type MainMenuState,
} from "../../../src/core/mainMenuView";

/**
 * メニューが、1つの失敗や、作品の無い環境で、押す物を失わないこと（設計書6.124.5）。
 *
 * まっさらな環境で作品を続けて登録したとき、前の詳細メニューの一部の行が消え、開き直すまで
 * 戻らなかったことがある（実機確認 A-21、2026-09-08）。1つの項目の失敗で、ほかの項目まで
 * 失わないことを、新しいメニューでも見張る。
 */

const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
  mode: "author",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  works: [{ id: "a", title: "雨の駅" }],
  selectedId: "a",
  ...over,
});
const none = (over: Partial<MainMenuState> = {}): MainMenuState => state({ works: [], selectedId: undefined, ...over });
const commands = (one: MainMenuState): string[] =>
  shownMenuButtons({ view: buildMainMenuView(one) }).map((button) => button.command);

describe("1つの項目の組み立てで例外が起きても、並びは欠けない", () => {
  /** この操作だけ、灰色かを調べる所で落ちる */
  const broken = (command: string) => (asked: string) => {
    if (asked === command) throw new Error("調べられない");
    return undefined;
  };

  test("落ちた項目だけが外れ、どれが何で落ちたかを知らせる", () => {
    const onItemFailure = vi.fn();
    const whole = commands(state());
    const rest = commands(state({ aiGray: broken("novelai.checkTypos"), onItemFailure }));
    expect(whole).toContain("novelai.checkTypos");
    expect(rest).toEqual(whole.filter((command) => command !== "novelai.checkTypos"));
    expect(onItemFailure).toHaveBeenCalledWith("novelai.checkTypos", expect.objectContaining({ message: "調べられない" }));
  });

  test("件数を数える所で落ちても同じ", () => {
    const whole = commands(state());
    const rest = commands(
      state({
        counts: (counter) => {
          if (counter === "mergeCandidates") throw new Error("数えられない");
          return 1;
        },
      })
    );
    expect(rest.length).toBeGreaterThan(0);
    expect(whole.filter((command) => !rest.includes(command))).toEqual(["novelai.unifyCharacters"]);
  });

  test("編集者の手順の中で落ちても、手順は7つとも残る", () => {
    const view = buildMainMenuView(state({ mode: "editor", aiGray: broken("novelai.checkTypos") }));
    expect(view.editor?.steps).toHaveLength(7);
    const detect = view.editor?.steps.find((step) => step.key === "step:detect");
    expect(detect?.items.map((item) => item.command)).toEqual([
      "novelai.checkNotation",
      "novelai.checkProofread",
      "novelai.manageKeepWords",
    ]);
  });

  test("手順の組み立てで落ちても、分類と「作者モードへ切替」は残る", () => {
    const facts = { myLocks: [], myProposals: [], seenDecisions: new Set<string>() };
    const progress = judgeEditorProgress(facts);
    const view = buildMainMenuView(
      state({
        mode: "editor",
        editor: { progress: { ...progress, notes: undefined as never }, lines: describeEditorStatus(facts, progress, undefined) },
      })
    );
    expect(view.categories.length).toBeGreaterThan(0);
    expect(view.editor?.back.command).toBe("novelai.switchMode");
  });

  test("探した答えでも同じ", () => {
    const now = state({ aiGray: broken("novelai.checkTypos") });
    const { items } = buildMenuFound("検知", searchMenu("検知", menuInputOf(now)), now);
    expect(items.length).toBeGreaterThan(1);
    expect(items.map((item) => item.command)).not.toContain("novelai.checkTypos");
  });
});

describe("作品が1つも登録されていないとき、作品の欄に登録の入口を出す", () => {
  test("作品一覧の案内と同じ4つを、同じ順で出す。欄は開いて見せる", () => {
    const { works } = buildMainMenuView(none());
    expect(works.actions.map((button) => [button.label, button.state])).toEqual([
      ["バックアップ取込", "ready"],
      ["フォルダー登録", "ready"],
      ["新規作品を作成", "ready"],
      ["GitHubから追加", "ready"],
    ]);
    expect(works.actions.map((button) => button.command)).toEqual(REGISTER_WORK_COMMANDS);
    expect(works.open).toBe(true);
  });

  test("作品があれば出さない（閉じているときも）", () => {
    expect(buildMainMenuView(state()).works).toMatchObject({ actions: [], open: false });
    expect(buildMainMenuView(state({ selectedId: undefined })).works).toMatchObject({ actions: [], open: false });
  });

  test("ブラウザ版で使えない物は出さない。編集者モードは参加の入口のまま", () => {
    const web = buildMainMenuView(none({ runtimeAllowsProcesses: false })).works.actions;
    expect(web.every((button) => button.state === "ready")).toBe(true);
    expect(web.map((button) => button.command)).toContain("novelai.addWork");
    const editor = buildMainMenuView(none({ mode: "editor" })).works;
    expect(editor.actions.map((button) => button.command)).toEqual(["novelai.joinAsEditor"]);
    expect(editor.open).toBe(false);
  });
});

import { describe, expect, test } from "vitest";
import { judgeEditorProgress } from "../../../src/core/editorProgress";
import { searchMenu } from "../../../src/core/mainMenuModel";
import {
  buildMainMenuView,
  buildMenuFound,
  buildMenuFoundOne,
  EDITOR_JOIN_FIRST_HINT,
  judgeMenuPress,
  locateMenuCommand,
  MENU_QUERY_MAX,
  menuInputOf,
  parseMenuMessage,
  shownMenuButtons,
  type MainMenuState,
} from "../../../src/core/mainMenuView";
import { proceduresForMode } from "../../../src/core/procedures";
import { EDITOR_STEP_REFERENCED_COMMANDS } from "../../../src/core/stepDefs";
import { DETAIL_MENU_ARGS } from "../../../src/core/workTarget";

/** メニューの画面との受け渡しと、押された操作の判定（設計書6.124.5 の「2-2 の決まり」） */

const state = (over: Partial<MainMenuState> = {}): MainMenuState => ({
  mode: "author",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  works: [
    { id: "a", title: "雨の駅" },
    { id: "b", title: "月の舟" },
  ],
  selectedId: "a",
  ...over,
});
const closed = (over: Partial<MainMenuState> = {}): MainMenuState => state({ selectedId: undefined, ...over });
const editor = (over: Partial<MainMenuState> = {}): MainMenuState => state({ mode: "editor", ...over });

describe("描く物", () => {
  test("よく使う4つは、この順。作品を選んでいない間は、作品の要る2つを出さない", () => {
    expect(buildMainMenuView(state()).quick.map((button) => button.label)).toEqual([
      "保存・同期",
      "AIに相談",
      "校正・メモ",
      "フォルダー",
    ]);
    expect(buildMainMenuView(closed()).quick.map((button) => button.label)).toEqual(["保存・同期", "AIに相談"]);
    expect(buildMainMenuView(editor()).quick).toEqual([]);
  });

  test("登録から外れた作品を選んでいても、選んでいない扱いにする", () => {
    const view = buildMainMenuView(state({ selectedId: "gone" }));
    expect(view.works).toMatchObject({ selectedId: null, title: "作品選択" });
  });

  test("作品の並びには、要る欄だけを渡す（フォルダーの場所などを画面へ出さない）", () => {
    const rows = [{ id: "a", title: "雨の駅", folderPath: "C:/secret" }];
    expect(buildMainMenuView(state({ works: rows })).works.rows).toEqual([{ id: "a", title: "雨の駅" }]);
  });

  test("見分けの鍵は、画面の中で重ならない", () => {
    for (const one of [state(), closed(), editor(), editor({ works: [], selectedId: undefined })]) {
      const view = buildMainMenuView(one);
      const steps = view.editor?.steps ?? [];
      const keys = [
        ...shownMenuButtons({ view }).map((button) => button.key),
        // 中を開く手順の行。押せる手順と同じ形の鍵を使う
        ...steps.filter((step) => !step.button).map((step) => step.key),
      ];
      expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
    }
  });

  test("探した答えに同じ名前が並ぶときだけ、見分ける補足を名前の後ろへ出す", () => {
    const now = state();
    const { items } = buildMenuFound("検知", searchMenu("検知", menuInputOf(now)), now);
    const twice = items.filter((item) => item.label === "矛盾検知");
    expect(twice.length).toBeGreaterThan(1);
    expect(twice.some((item) => item.suffix === "事実の照合")).toBe(true);
    expect(items.find((item) => item.command === "novelai.checkTypos")?.suffix).toBeUndefined();
  });

  test("お金がかかることは、重ねたときの説明から落とさない。説明に Markdown の印を残さない", () => {
    const buttons = shownMenuButtons({ view: buildMainMenuView(state()) });
    const typo = buttons.find((button) => button.command === "novelai.checkTypos");
    expect(typo?.tip).toContain("クラウドのAIは実行のたびに課金");
    expect(buttons.filter((button) => /\*\*|`/.test(button.tip)).map((button) => button.label)).toEqual([]);
  });

  test("件数は、閉じた分類にも合計を付ける", () => {
    const view = buildMainMenuView(state({ counts: () => 2 }));
    const some = view.categories.find((category) => category.count > 0);
    expect(some?.count).toBe(some?.sections.flatMap((section) => section.items).reduce((sum, item) => sum + item.count, 0));
    expect(buildMainMenuView(closed({ counts: () => 2 })).categories.every((category) => category.count === 0)).toBe(true);
  });
});

describe("編集者モードの中身", () => {
  test("前の編集者メニューの操作が、1つも落ちていない", () => {
    const has = new Set(shownMenuButtons({ view: buildMainMenuView(editor()) }).map((button) => button.command));
    expect([...EDITOR_STEP_REFERENCED_COMMANDS, "novelai.removeWork", "novelai.joinAsEditor"].filter((c) => !has.has(c))).toEqual([]);
  });

  test("進み具合を読めていない間・作品を選んでいない間は、どれも「まだ」", () => {
    const progress = judgeEditorProgress({ sync: { behind: 0, ahead: 0, dirty: 0 }, myLocks: [], myProposals: [], seenDecisions: new Set() });
    const steps = (one: MainMenuState) => buildMainMenuView(one).editor?.steps ?? [];
    expect(steps(editor()).every((step) => step.mark === "todo")).toBe(true);
    expect(steps(editor({ editor: { progress, lines: [] } })).some((step) => step.mark === "done")).toBe(true);
    expect(steps(editor({ selectedId: undefined, editor: { progress, lines: [] } })).every((step) => step.mark === "todo")).toBe(true);
  });

  test("作品の種類が合わなくても、手順は使える", () => {
    const steps = buildMainMenuView(editor({ kind: "lyrics", column: "memo" as MainMenuState["column"] })).editor?.steps ?? [];
    expect(steps.flatMap((step) => [...step.items, ...(step.button ? [step.button] : [])]).filter((b) => b.state !== "ready").map((b) => b.label)).toEqual([]);
  });

  test("作品がまだ無い編集者には、登録でなく、受け取るよう言う", () => {
    const view = buildMainMenuView(editor({ works: [], selectedId: undefined }));
    expect(view.editor?.steps.find((step) => step.key === "step:range")?.button?.hint).toBe(EDITOR_JOIN_FIRST_HINT);
    expect(JSON.stringify(view)).not.toContain("作品を登録すると使えます");
  });
});

describe("押された操作の判定", () => {
  const press = (command: string, workId: string | null = "a") => ({ command, workId });

  test("出していて、押せて、作品が同じなら動かす。作品の要る操作には、メニューから押した印を付ける", () => {
    const view = buildMainMenuView(state());
    expect(judgeMenuPress(press("novelai.checkTypos"), { view }, "a")).toEqual({
      kind: "run",
      command: "novelai.checkTypos",
      args: [DETAIL_MENU_ARGS],
    });
    expect(judgeMenuPress(press("novelai.openWorkFolder"), { view }, "a")).toMatchObject({ args: [DETAIL_MENU_ARGS] });
    expect(judgeMenuPress(press("novelai.openChat"), { view }, "a")).toMatchObject({ kind: "run", args: [] });
    const edit = buildMainMenuView(editor());
    for (const command of ["novelai.removeWork", "novelai.listPlacedProposals"]) {
      expect(judgeMenuPress(press(command), { view: edit }, "a"), command).toMatchObject({ args: [DETAIL_MENU_ARGS] });
    }
  });

  test("画面が見せていた作品と、いまの作品が違えば動かさない（閉じた・まだ選んでいないも比べる）", () => {
    const view = buildMainMenuView(state());
    for (const [shown, now] of [["a", "b"], ["a", null], [null, "a"]] as const) {
      expect(judgeMenuPress(press("novelai.openChat", shown), { view }, now)).toMatchObject({
        kind: "refused",
        refusal: { reason: "work" },
      });
    }
    expect(judgeMenuPress(press("novelai.openChat", null), { view }, null).kind).toBe("run");
  });

  test("並びに無い操作・知らない操作は動かさない。まだ何も出していないときも", () => {
    const view = buildMainMenuView(state());
    for (const command of ["novelai.addWork", "workbench.action.files.delete", "__proto__"]) {
      expect(judgeMenuPress(press(command), { view }, "a"), command).toMatchObject({ refusal: { reason: "unknown" } });
    }
    expect(judgeMenuPress(press("novelai.checkTypos"), {}, "a")).toMatchObject({ refusal: { reason: "unknown" } });
  });

  test("探した答えと、光らせて出した1件も「出している物」。灰色なら、わけを返す", () => {
    const now = closed();
    const view = buildMainMenuView(now);
    const found = buildMenuFound("誤字脱字検知", searchMenu("誤字脱字検知", menuInputOf(now)), now);
    expect(judgeMenuPress(press("novelai.checkTypos", null), { view, found }, null)).toMatchObject({
      refusal: { reason: "blocked", title: "誤字脱字検知：作品を選ぶと使えます" },
    });
    const open = state();
    const spot = locateMenuCommand("novelai.addWork", buildMainMenuView(open), open);
    expect(judgeMenuPress(press("novelai.addWork"), { view: buildMainMenuView(open), spot }, "a").kind).toBe("run");
  });

  test("AI に届かない灰色は動かす（包みの側が確かめ直す）", () => {
    const view = buildMainMenuView(state({ aiGray: () => "unreachable" }));
    expect(judgeMenuPress(press("novelai.checkTypos"), { view }, "a").kind).toBe("run");
  });
});

describe("届いた知らせを読む", () => {
  test("形の合う物だけを通す", () => {
    expect(parseMenuMessage({ type: "ready", fresh: false, query: "統計" })).toEqual({ type: "ready", fresh: false, query: "統計" });
    expect(parseMenuMessage({ type: "ready" })).toEqual({ type: "ready", fresh: true, query: "" });
    expect(parseMenuMessage({ type: "run", command: "novelai.x", workId: null, extra: 1 })).toEqual({ type: "run", command: "novelai.x", workId: null });
    expect(parseMenuMessage({ type: "search", query: "あ".repeat(500) })).toEqual({ type: "search", query: "あ".repeat(MENU_QUERY_MAX) });
    expect(parseMenuMessage({ type: "closeWork", workId: "a" })).toEqual({ type: "closeWork", workId: "a" });
  });

  test("壊れた物は捨てる", () => {
    for (const broken of [
      undefined,
      null,
      "run",
      [],
      {},
      { type: "run" },
      { type: "run", command: "novelai.x" },
      { type: "run", command: 1, workId: "a" },
      { type: "run", command: "novelai.x", workId: "" },
      { type: "run", command: { toString: "x" }, workId: "a" },
      { type: "selectWork", id: 3 },
      { type: "closeWork" },
      { type: "search", query: null },
      { type: "focusWithoutPointer" },
    ]) {
      expect(parseMenuMessage(broken), JSON.stringify(broken)).toBeUndefined();
    }
  });
});

describe("光らせる場所", () => {
  test("手順書きの全部の段で、どの作品の選び方でも場所が返る", () => {
    for (const mode of ["author", "editor"] as const) {
      for (const over of [{}, { selectedId: undefined }, { selectedId: undefined, works: [] }]) {
        const one = state({ mode, ...over });
        const view = buildMainMenuView(one);
        const missing = proceduresForMode(mode)
          .flatMap((procedure) => procedure.steps.map((step) => step.command))
          .filter((command): command is string => command !== undefined)
          .filter((command) => !locateMenuCommand(command, view, one));
        expect(missing, `${mode} ${JSON.stringify(over)}`).toEqual([]);
      }
    }
  });

  test("並んでいれば分類、いなければ探した形の1件", () => {
    const open = state();
    expect(locateMenuCommand("novelai.checkTypos", buildMainMenuView(open), open)).toEqual({
      key: "item:novelai.checkTypos",
      command: "novelai.checkTypos",
      openCategory: "自己校正",
    });
    const shut = closed();
    const spot = locateMenuCommand("novelai.checkTypos", buildMainMenuView(shut), shut);
    expect(spot?.found).toMatchObject({ query: "誤字脱字検知" });
    expect(spot?.found?.items.map((item) => item.command)).toEqual(["novelai.checkTypos"]);
    expect(spot?.key).toBe(spot?.found?.items[0].key);
  });

  test("フォルダーと作品の選び手も指せる。知らない操作は undefined", () => {
    const open = state();
    const view = buildMainMenuView(open);
    expect(locateMenuCommand("novelai.openWorkFolder", view, open)?.key).toBe("quick:novelai.openWorkFolder");
    expect(locateMenuCommand("novelai.chooseStepWork", view, open)?.key).toBe("work");
    expect(locateMenuCommand("novelai.nothing", view, open)).toBeUndefined();
    expect(buildMenuFoundOne("novelai.nothing", open)).toBeUndefined();
  });

  test("編集者モードでは、いちばん上の手順を先に指す", () => {
    const one = editor();
    const view = buildMainMenuView(one);
    expect(locateMenuCommand("novelai.saveAndSync", view, one)).toMatchObject({ key: "step:receive" });
    expect(locateMenuCommand("novelai.checkTypos", view, one)).toMatchObject({ openStep: "step:detect" });
  });
});

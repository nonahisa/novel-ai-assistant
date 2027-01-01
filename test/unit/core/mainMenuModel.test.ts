import { describe, expect, test } from "vitest";
import { ACTION_TREE, allActions, commandsHiddenForMode, findAction, setWorkLearningAvailable } from "../../../src/core/actionTree";
import type { WorkMode } from "../../../src/core/editorMode";
import {
  buildMenuCategories,
  findMenuPlace,
  MENU_SEARCH_LIMIT,
  ONLY_WITHOUT_WORK,
  searchMenu,
  SELECT_WORK_HINT,
  SHOWN_THOUGH_HIDDEN,
  WITH_OR_WITHOUT_WORK,
  WORK_FORMAT_HINT,
  WORK_TYPE_HINT,
  type MainMenuInput,
  type MainMenuItem,
} from "../../../src/core/mainMenuModel";
import { proceduresForMode } from "../../../src/core/procedures";
import { STEP_REFERENCED_COMMANDS } from "../../../src/core/stepDefs";

/** 新しいメニューの並び（設計書6.124.5 の 2-2 ア） */

const input = (over: Partial<MainMenuInput> = {}): MainMenuInput => ({
  hasSelectedWork: true,
  hasAnyWork: true,
  mode: "author",
  runtimeAllowsProcesses: true,
  aiGray: () => undefined,
  ...over,
});
const closed = (over: Partial<MainMenuInput> = {}): MainMenuInput => input({ hasSelectedWork: false, ...over });
const itemsOf = (one: MainMenuInput): MainMenuItem[] =>
  buildMenuCategories(one).flatMap((category) => category.sections.flatMap((section) => section.items));
const commandsOf = (one: MainMenuInput): string[] => itemsOf(one).map((item) => item.command);
const labels = (commands: Iterable<string>): string[] => [...commands].map((command) => findAction(command)?.label ?? command);

describe("今のメニューから、入口が消えない", () => {
  const either = new Set([...commandsOf(input()), ...commandsOf(closed())]);

  test("簡単ステップメニューの段にあった操作は、どれも、どれかの分類にある", () => {
    expect(labels(STEP_REFERENCED_COMMANDS.filter((command) => !either.has(command)))).toEqual([]);
  });

  test("詳細メニューに出ていた操作は、どれも、作品を選んでいるときか、いないときに並ぶ", () => {
    const byMode = commandsHiddenForMode("author");
    const before = allActions().filter(
      (item) => !item.hiddenFromActionList && !item.browserOnly && !item.needsWorkLearning && !byMode.has(item.command)
    );
    expect(before.filter((item) => !either.has(item.command)).map((item) => item.label)).toEqual([]);
  });

  test("学習した文字変換の同期は、対応する Rittoku IME があるときだけ、作品を選んでいる間に並ぶ（設計書5.5.23）", () => {
    const shown = () => commandsOf(input()).includes("novelai.imeWorkLearning");
    expect(shown()).toBe(false);
    try {
      expect(setWorkLearningAvailable(true)).toBe(true);
      expect(shown()).toBe(true);
      expect(commandsOf(closed())).not.toContain("novelai.imeWorkLearning");
    } finally {
      setWorkLearningAvailable(false);
    }
  });

  test("印があっても並べる操作は、段だけにあった物に限る（詳細メニューから外した物を戻さない）", () => {
    for (const command of SHOWN_THOUGH_HIDDEN) {
      expect(findAction(command)?.hiddenFromActionList, command).toBe(true);
      expect(STEP_REFERENCED_COMMANDS, command).toContain(command);
    }
  });
});

describe("作品を選んでいるか・いないか", () => {
  test("選んでいないときに並ぶのは、全作品に関わる操作・環境設定・ヘルプだけ。作品が要る操作は混ざらない", () => {
    const items = itemsOf(closed());
    expect(items.filter((item) => item.state !== "ready").map((item) => item.label)).toEqual([]);
    // 「全作品執筆統計」だけは、登録した作品があることを「作品が要る」と書いている
    expect(
      items
        .filter((item) => findAction(item.command)?.requiresWork && item.command !== "novelai.showAllWorksWritingStats")
        .map((item) => item.label)
    ).toEqual([]);
  });

  test("一覧に書いた操作は、どれも木にある", () => {
    for (const command of [...ONLY_WITHOUT_WORK, ...WITH_OR_WITHOUT_WORK, ...SHOWN_THOUGH_HIDDEN]) {
      expect(findAction(command), command).toBeDefined();
    }
  });

  test("選んでいるときは、全作品に関わる操作を並べない。探せば見つかり、そのまま押せる", () => {
    expect(commandsOf(input()).filter((command) => ONLY_WITHOUT_WORK.has(command))).toEqual([]);
    const found = searchMenu("全作品執筆統計", input());
    expect(found[0]).toMatchObject({ command: "novelai.showAllWorksWritingStats", state: "ready" });
  });

  test("作品が1つも無ければ、「全作品執筆統計」は登録の道を添えて灰色", () => {
    const stats = itemsOf(closed({ hasAnyWork: false })).find((item) => item.command === "novelai.showAllWorksWritingStats");
    expect(stats).toMatchObject({ state: "blocked", hint: "作品を登録すると使えます" });
  });

  test("選んでいないとき、作品の要る操作は探すと見つかり、作品を選ぶよう言う", () => {
    const typo = searchMenu("誤字脱字検知", closed())[0];
    expect(typo).toMatchObject({ command: "novelai.checkTypos", state: "blocked", hint: SELECT_WORK_HINT });
    expect(typo.nextStep).toContain("いちばん上で、作品を選んで");
  });
});

describe("作品の種類・形式", () => {
  test("種類に合わない操作も灰色で並べ、わけと戻し方を持たせる。探しても同じ", () => {
    const lyrics = input({ kind: "lyrics" });
    const listed = itemsOf(lyrics).find((item) => item.command === "novelai.extractCharactersOnly");
    expect(listed).toMatchObject({ state: "blocked", unfit: true, hint: WORK_TYPE_HINT });
    expect(listed?.nextStep).toContain("「作品の種類」で変えられます");
    const found = searchMenu("人物抽出", lyrics).find((item) => item.command === "novelai.extractCharactersOnly");
    expect(found).toMatchObject({ state: "blocked", hint: WORK_TYPE_HINT });
    expect(found?.nextStep).toContain("「作品の種類」で変えられます");
  });

  test("読み終えていない間（undefined）は絞らない", () => {
    expect(commandsOf(input())).toContain("novelai.extractCharactersOnly");
  });
});

describe("選んだ作品に合わない操作の灰色（作者の決定 2026-12-26、台帳 D0084）", () => {
  test.each([
    ["歌詞", { kind: "lyrics" }],
    ["エッセイ", { kind: "essay", column: "novel" }],
    ["創作メモ集", { column: "memo" }],
    ["SNS記事", { column: "sns" }],
    ["編集者モードの歌詞", { kind: "lyrics", mode: "editor" }],
  ] as const)("%sでも、並ぶ操作と順は、絞らないときと1つも違わない", (_name, over) => {
    const mode = "mode" in over ? over.mode : "author";
    const shape = (one: MainMenuInput) =>
      buildMenuCategories(one).map((category) => [
        category.label,
        category.sections.map((section) => [section.label, section.items.map((item) => item.command)]),
      ]);
    expect(shape(input(over))).toEqual(shape(input({ mode })));
    expect(itemsOf(input(over)).some((item) => item.unfit)).toBe(true);
  });

  test("灰色の物は押せず、わけと次にすることが必ず付き、件数は数えない", () => {
    for (const over of [{ kind: "lyrics" }, { column: "memo" }, { column: "sns" }] as const) {
      for (const item of itemsOf(input({ ...over, counts: () => 3 })).filter((one) => one.unfit)) {
        expect(item.state, item.label).toBe("blocked");
        expect(item.hint, item.label).toBeTruthy();
        expect(item.nextStep, item.label).toBeTruthy();
        expect(item.count, item.label).toBe(0);
      }
    }
  });

  test("形式だけが合わない物は、探す欄から動かせることを言う", () => {
    const item = itemsOf(input({ column: "memo" })).find((one) => one.command === "novelai.checkForeshadows");
    expect(item).toMatchObject({ state: "blocked", unfit: true, hint: WORK_FORMAT_HINT });
    expect(item?.nextStep).toContain("「操作を探す」");
    // 案内する先は、メニューに在る名前。どの形式の作品でも、そこは灰色にならない
    expect(item?.nextStep).toContain(`形式は、メニューの「${findAction("novelai.setPlotBasics")?.label}」で変えられます。`);
    for (const over of [{ column: "memo" }, { column: "sns" }, { kind: "lyrics", column: "sns" }] as const) {
      expect(itemsOf(input(over)).find((one) => one.command === "novelai.setPlotBasics")?.state).toBe("ready");
    }
  });

  test("種類も形式も合わない物は、両方の変え方を言う（種類だけ変えても灰色のままなので）", () => {
    const item = itemsOf(input({ kind: "lyrics", column: "sns" })).find((one) => one.command === "novelai.checkForeshadows");
    expect(item).toMatchObject({ state: "blocked", hint: WORK_TYPE_HINT });
    expect(item?.nextStep).toContain("「作品の種類」で変えられます");
    expect(item?.nextStep).toContain("「形式・ジャンル」で変えられます");
    const kindOnly = itemsOf(input({ kind: "lyrics" })).find((one) => one.command === "novelai.checkForeshadows");
    expect(kindOnly?.nextStep).not.toContain("形式");
  });

  test("AI に届かないときも、合わないわけのほうを言う", () => {
    const item = itemsOf(input({ column: "memo", aiGray: () => "unreachable" })).find((one) => one.command === "novelai.checkForeshadows");
    expect(item).toMatchObject({ state: "blocked", hint: WORK_FORMAT_HINT });
    const lyric = itemsOf(input({ kind: "lyrics", aiGray: () => "unreachable" })).find((one) => one.command === "novelai.checkForeshadows");
    expect(lyric).toMatchObject({ state: "blocked", unfit: true, hint: WORK_TYPE_HINT });
  });

  test("編集者モードで隠す操作は、灰色でも出さない", () => {
    const hidden = commandsHiddenForMode("editor");
    expect(hidden.size).toBeGreaterThan(0);
    expect(commandsOf(input({ mode: "editor", kind: "lyrics", column: "memo" })).filter((command) => hidden.has(command))).toEqual([]);
  });

  test("作品を選んでいないときの並びは、種類や形式で変わらない", () => {
    expect(itemsOf(closed({ kind: "lyrics", column: "memo" }))).toEqual(itemsOf(closed()));
  });
});

describe("AI に届かない灰色と、件数", () => {
  test("AI に届かない操作は、押せる灰色。わけと次の手が付く", () => {
    const gray = input({ aiGray: () => "unreachable" });
    const typo = itemsOf(gray).find((item) => item.command === "novelai.checkTypos");
    expect(typo?.state).toBe("aiGray");
    expect(typo?.hint).toBeTruthy();
    expect(typo?.nextStep).toBeTruthy();
    // AI を使わない操作は、そのまま
    expect(itemsOf(gray).find((item) => item.command === "novelai.showWritingStats")?.state).toBe("ready");
  });

  test("件数は選んだ作品の分だけ。選んでいなければ数えない", () => {
    const counts = (): number => 3;
    const counted = (one: MainMenuInput): number =>
      [...itemsOf(one), ...searchMenu("設定資料更新分反映", one)].reduce((sum, item) => sum + item.count, 0);
    expect(counted(input({ counts }))).toBeGreaterThan(0);
    expect(counted(closed({ counts }))).toBe(0);
  });
});

describe("探す", () => {
  test("かな・カナ、全角・半角、大文字・小文字、空白の違いを問わない", () => {
    const names = (query: string): string[] => searchMenu(query, input()).map((item) => item.label);
    expect(names("ＡＩ 設定")).toContain("AI設定");
    expect(names("ぷろっと")).toEqual(names("プロット"));
    expect(names("   ")).toEqual([]);
  });

  test("名前に入っている物が、説明にだけ入っている物より先。数は上限まで", () => {
    const found = searchMenu("プロット", input());
    const inName = found.map((item) => item.label.includes("プロット"));
    expect(inName.lastIndexOf(true)).toBeLessThan(inName.includes(false) ? inName.indexOf(false) : inName.length);
    expect(found.length).toBeLessThanOrEqual(MENU_SEARCH_LIMIT);
  });

  test("まとめた旧い入口は出さない", () => {
    const old = allActions().find((item) => item.supersededBy);
    expect(old).toBeDefined();
    expect(searchMenu(old?.label ?? "", input()).map((item) => item.command)).not.toContain(old?.command);
  });
});

describe("案内が指す操作の場所", () => {
  const cases = (["author", "editor"] as const).flatMap((mode: WorkMode) =>
    [true, false].map((hasSelectedWork) => [mode, hasSelectedWork] as const)
  );
  test.each(cases)("手順書きの段の操作は、どれも場所が返る（%s・作品を選んでいる=%s）", (mode, hasSelectedWork) => {
    const one = input({ mode, hasSelectedWork });
    const commands = new Set(
      proceduresForMode(mode).flatMap((procedure) => procedure.steps.map((step) => step.command))
    );
    const lost = [...commands].filter((command) => findAction(command) && !findMenuPlace(command, one));
    expect(labels(lost)).toEqual([]);
  });

  test("並んでいれば分類と小分類、並んでいなければ探した形で、わけを添える", () => {
    expect(findMenuPlace("novelai.checkTypos", input())).toMatchObject({ kind: "category", category: "自己校正" });
    expect(findMenuPlace("novelai.checkTypos", closed())).toMatchObject({ kind: "search", item: { hint: SELECT_WORK_HINT } });
    expect(findMenuPlace("novelai.addWork", input())).toMatchObject({ kind: "search", item: { state: "ready" } });
    // 灰色で並んでいる物は、わけの見える探した形で見せる（形式だけなら、そこから押せる）
    expect(findMenuPlace("novelai.checkForeshadows", input({ kind: "essay" }))).toMatchObject({ kind: "search", item: { state: "blocked" } });
    expect(findMenuPlace("novelai.checkForeshadows", input({ column: "memo" }))).toMatchObject({ kind: "search", item: { state: "ready" } });
  });

  test("知らない操作・別のモードの操作は、場所を言わない", () => {
    expect(findMenuPlace("novelai.nothing", input())).toBeUndefined();
    expect(findMenuPlace("novelai.finishReviewAndReturn", input())).toBeUndefined();
  });
});

test("分類の順は木のまま。中身の無い分類と小分類は出さない", () => {
  const order = ACTION_TREE.map((group) => group.label);
  for (const one of [input(), closed(), input({ kind: "lyrics" }), input({ mode: "editor" }), closed({ runtimeAllowsProcesses: false })]) {
    const categories = buildMenuCategories(one);
    const shown = categories.map((category) => category.label);
    expect(shown).toEqual(order.filter((label) => shown.includes(label)));
    for (const category of categories) for (const section of category.sections) expect(section.items.length).toBeGreaterThan(0);
  }
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { searchMenu } from "../../../src/core/mainMenuModel";
import type { MainMenuState, MenuToScreen } from "../../../src/core/mainMenuView";
import { DETAIL_MENU_ARGS } from "../../../src/core/workTarget";
import { MAIN_MENU_READY_TIMEOUT_MS, MainMenuPanel, type MainMenuPanelDeps } from "../../../src/features/mainMenuPanel";

/**
 * メニューのビューの持ち主（設計書6.124.5 の 2-2 イ）。隠れて出直したとき・用意の前に届いた物・
 * 光らせる頼みが先に来たときに、取りこぼさないことを見る。
 */

const WORKS = [
  { id: "a", title: "雨の駅" },
  { id: "b", title: "月の舟" },
];

/** 作り物のビュー。`load()` が、画面の読み込み（＝新しい画面の「用意ができた」）にあたる */
function fakeView() {
  const posted: MenuToScreen[] = [];
  const receivers: Array<(message: unknown) => void> = [];
  const visibility: Array<() => void> = [];
  const disposal: Array<() => void> = [];
  const view = {
    visible: true,
    description: undefined as string | undefined,
    show: vi.fn(),
    onDidChangeVisibility: (listener: () => void) => (visibility.push(listener), { dispose() {} }),
    onDidDispose: (listener: () => void) => (disposal.push(listener), { dispose() {} }),
    webview: {
      options: {},
      html: "",
      cspSource: "csp",
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: (listener: (message: unknown) => void) => (receivers.push(listener), { dispose() {} }),
      postMessage: (message: MenuToScreen) => (posted.push(JSON.parse(JSON.stringify(message))), Promise.resolve(true)),
    },
  };
  const send = async (message: unknown): Promise<void> => {
    for (const receiver of receivers) receiver(message);
    await settle();
  };
  return {
    view,
    posted,
    types: () => posted.map((message) => message.type),
    send,
    load: () => send({ type: "ready", fresh: true, query: "" }),
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const listener of visibility) listener();
    },
    dispose: () => disposal.forEach((listener) => listener()),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

function harness(over: Partial<MainMenuPanelDeps> = {}) {
  const now = { selected: "a" as string | undefined, mode: "author" as "author" | "editor", state: {} as Partial<MainMenuState> };
  const deps = {
    extensionUri: vscode.Uri.parse("file:///ext"),
    readState: vi.fn(
      (): MainMenuState => ({
        mode: now.mode,
        runtimeAllowsProcesses: true,
        aiGray: () => undefined,
        works: WORKS,
        version: "1.36.0",
        ...(now.selected ? { selectedId: now.selected } : {}),
        ...now.state,
      })
    ),
    currentWorkId: () => now.selected,
    currentMode: () => now.mode,
    runCommand: vi.fn(async () => undefined),
    selectWork: vi.fn(async (id: string) => {
      now.selected = id;
    }),
    closeWork: vi.fn(async () => {
      now.selected = undefined;
    }),
    search: vi.fn(searchMenu),
    openView: vi.fn(async () => undefined),
  };
  const panel = new MainMenuPanel({ ...deps, ...over });
  const open = () => {
    const fake = fakeView();
    panel.resolveWebviewView(fake.view as unknown as vscode.WebviewView);
    return fake;
  };
  return { panel, deps, now, open };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("描く物を渡す", () => {
  test("用意ができるまで送らず、できたら渡す。バージョンは見出しの脇へ", async () => {
    const h = harness();
    const fake = h.open();
    await h.panel.refresh();
    expect(fake.posted).toEqual([]);
    expect(h.deps.readState).not.toHaveBeenCalled();
    await fake.load();
    expect(fake.types()).toEqual(["view"]);
    expect(fake.view.description).toBe("v1.36.0");
    expect(fake.view.webview.html).toContain("codicons/codicon.css");
  });

  test("中身が同じなら送り直さない。替わったら送る", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.refresh();
    expect(fake.posted).toHaveLength(1);
    h.now.state = { counts: () => 4 };
    await h.panel.refresh();
    expect(fake.posted).toHaveLength(2);
  });

  test("読んでいる間に作品が替わったら、替わったあとの並びだけを出す", async () => {
    let release: (() => void) | undefined;
    const h = harness();
    const read = h.deps.readState.getMockImplementation() as () => MainMenuState;
    h.deps.readState.mockImplementationOnce((() => {
      const old = read();
      return new Promise<MainMenuState>((resolve) => (release = () => resolve(old)));
    }) as unknown as () => MainMenuState);
    const fake = h.open();
    await fake.load();
    h.now.selected = "b";
    release?.();
    await settle();
    expect(fake.posted.map((m) => (m.type === "view" ? m.view.works.selectedId : m.type))).toEqual(["b"]);
  });

  /*
    読み終わりと重なる合図は、どの瞬間に来るか決められないので、少しずつずらして全部見る
  */
  test("読み直しの終わり際に来た合図も落とさない", async () => {
    const lost: number[] = [];
    for (let steps = 0; steps < 24; steps++) {
      const h = harness();
      const fake = h.open();
      await fake.load();
      let release: () => void = () => undefined;
      const read = h.deps.readState.getMockImplementation() as () => MainMenuState;
      h.deps.readState.mockImplementationOnce((() => {
        const old = read();
        return new Promise<MainMenuState>((resolve) => (release = () => resolve(old)));
      }) as never);
      void h.panel.refresh();
      await settle();
      release();
      for (let i = 0; i < steps; i++) await Promise.resolve();
      h.now.state = { counts: () => 7 };
      void h.panel.refresh();
      await settle();
      const last = fake.posted.at(-1);
      if (last?.type !== "view" || !JSON.stringify(last.view).includes('"count":7')) lost.push(steps);
    }
    expect(lost).toEqual([]);
  });

  test("読めなかったら、空のまま黙らない。出ていた並びは残す", async () => {
    const h = harness();
    h.deps.readState.mockImplementationOnce(() => {
      throw new Error("読めない");
    });
    const fake = h.open();
    await fake.load();
    expect(fake.posted).toMatchObject([{ type: "refused", refusal: { reason: "failed" } }]);
    await h.panel.refresh();
    expect(fake.types()).toEqual(["refused", "view"]);
    h.deps.readState.mockImplementationOnce(() => {
      throw new Error("読めない");
    });
    await h.panel.refresh();
    expect(fake.types()).toEqual(["refused", "view"]);
  });
});

describe("隠れて出直す", () => {
  test("画面が作り直されたら、全部を渡し直す（隠れている間に替わった分を含む）", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    fake.setVisible(false);
    h.now.selected = "b";
    await h.panel.refresh();
    expect(fake.posted).toHaveLength(1);
    fake.setVisible(true);
    expect(fake.types().at(-1)).toBe("hello");
    await fake.load();
    const last = fake.posted.at(-1);
    expect(last?.type === "view" && last.view.works.selectedId).toBe("b");
  });

  test("生きていた画面が返事をしたら、欄の字の答えも渡し直す", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    fake.setVisible(false);
    fake.setVisible(true);
    await fake.send({ type: "ready", fresh: false, query: "統計" });
    expect(fake.posted.at(-1)).toMatchObject({ type: "found", found: { query: "統計" } });
  });

  test("ビューごと作り直されたら、前の画面から遅れて届いた物は捨てる", async () => {
    const h = harness();
    const old = h.open();
    await old.load();
    const fresh = h.open();
    await fresh.load();
    await old.send({ type: "run", command: "novelai.openChat", workId: "a" });
    old.dispose();
    expect(h.deps.runCommand).not.toHaveBeenCalled();
    await fresh.send({ type: "run", command: "novelai.openChat", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenCalledTimes(1);
  });
});

describe("届いた知らせ", () => {
  test("押された操作を、印を付けて動かす。失敗したら知らせる", async () => {
    const h = harness();
    const said = vi.spyOn(vscode.window, "showErrorMessage").mockResolvedValue(undefined);
    h.deps.runCommand.mockRejectedValueOnce(new Error("失敗"));
    const fake = h.open();
    await fake.load();
    await fake.send({ type: "run", command: "novelai.checkTypos", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenCalledWith("novelai.checkTypos", [DETAIL_MENU_ARGS]);
    expect(said).toHaveBeenCalledWith("「誤字脱字検知」の途中で失敗しました：失敗");
    said.mockRestore();
  });

  test("画面の作品名が替わる前に押されたら、動かさず、いまの並びを送ってからわけを言う", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    h.now.selected = "b";
    await fake.send({ type: "run", command: "novelai.checkTypos", workId: "a" });
    expect(h.deps.runCommand).not.toHaveBeenCalled();
    expect(fake.types()).toEqual(["view", "view", "refused"]);
    expect(fake.posted.at(-1)).toMatchObject({ refusal: { reason: "work" } });
  });

  test("編集者モードで許していない操作は、替わる前の画面から届いても動かさない", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    h.now.mode = "editor";
    // 使えない操作（わけを言う）と、編集者モードのメニューには出さない操作
    for (const [command, reason] of [["novelai.generatePlot", "blocked"], ["novelai.viewEditorProposals", "unknown"]]) {
      await fake.send({ type: "run", command, workId: "a" });
      expect(fake.posted.at(-1), command).toMatchObject({ type: "refused", refusal: { reason } });
    }
    expect(h.deps.runCommand).not.toHaveBeenCalled();
    // 許している操作は、そのまま動く
    await fake.send({ type: "run", command: "novelai.checkTypos", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenCalledTimes(1);
  });

  test("並びにある作品だけを選べる。断られても、画面はいまの作品のまま", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await fake.send({ type: "selectWork", id: "zzz" });
    expect(h.deps.selectWork).not.toHaveBeenCalled();
    expect(fake.posted.at(-1)).toMatchObject({ refusal: { reason: "unknown" } });
    h.deps.selectWork.mockRejectedValueOnce(new Error("変換中"));
    await fake.send({ type: "selectWork", id: "b" });
    expect(h.now.selected).toBe("a");
    await fake.send({ type: "selectWork", id: "b" });
    const last = fake.posted.at(-1);
    expect(last?.type === "view" && last.view.works.selectedId).toBe("b");
  });

  test("見せていた作品と違うときは、閉じない", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await fake.send({ type: "closeWork", workId: "b" });
    expect(h.deps.closeWork).not.toHaveBeenCalled();
    await fake.send({ type: "closeWork", workId: "a" });
    expect(h.deps.closeWork).toHaveBeenCalledTimes(1);
  });

  test("探している間に次の字が届いたら、前の答えは送らない", async () => {
    const waits: Array<() => void> = [];
    const h = harness({
      search: (query, input) => new Promise((resolve) => waits.push(() => resolve(searchMenu(query, input)))),
    });
    const fake = h.open();
    await fake.load();
    await fake.send({ type: "search", query: "統" });
    await fake.send({ type: "search", query: "統計" });
    waits.reverse().forEach((go) => go());
    await settle();
    expect(fake.posted.filter((m) => m.type === "found")).toMatchObject([{ found: { query: "統計" } }]);
  });
});

describe("光らせる", () => {
  test("出ている画面なら、焦点を取らずに前へ出して渡す", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    expect(await h.panel.show("novelai.checkTypos")).toBe("shown");
    expect(fake.view.show).toHaveBeenCalledWith(true);
    expect(fake.posted.at(-1)).toMatchObject({ type: "spotlight", spot: { openCategory: "自己校正" } });
  });

  test("まだ開いていなければ開き、用意ができてから、並びのあとに渡す", async () => {
    const h = harness();
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    expect(h.deps.openView).toHaveBeenCalledTimes(1);
    const fake = h.open();
    await fake.load();
    expect(await result).toBe("shown");
    expect(fake.types()).toEqual(["view", "spotlight"]);
  });

  test("画面の用意ができたら、並びの読み直しを待たずに光らせて返す", async () => {
    const h = harness();
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    // 用意ができたあとの読み直しが、終わらないほど遅い
    h.deps.readState.mockImplementation((() => new Promise(() => undefined)) as never);
    const fake = h.open();
    await fake.load();
    expect(fake.types()).toEqual(["view", "spotlight"]);
    await vi.advanceTimersByTimeAsync(MAIN_MENU_READY_TIMEOUT_MS);
    expect(await result).toBe("shown");
  });

  test("用意を待つ間に作品が替わっていたら、読み直したあとの場所で光らせ直す", async () => {
    const h = harness();
    h.now.selected = undefined;
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    h.now.selected = "a";
    const fake = h.open();
    await fake.load();
    expect(await result).toBe("shown");
    expect(fake.posted.filter((m) => m.type === "spotlight").at(-1)).toMatchObject({ spot: { openCategory: "自己校正" } });
  });

  test("用意が間に合わなければ、動かせないのとは分けて返す。あとからできた画面では光る", async () => {
    const h = harness();
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    await vi.advanceTimersByTimeAsync(MAIN_MENU_READY_TIMEOUT_MS);
    expect(await result).toBe("preparing");
    const fake = h.open();
    await fake.load();
    expect(fake.types()).toContain("spotlight");
  });

  test("並びに無い操作は1件だけ渡す。その1件は押せて、作品が替わればわけも替わる", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.addWork");
    expect(fake.posted.at(-1)).toMatchObject({ spot: { found: { items: [{ command: "novelai.addWork" }] } } });
    await fake.send({ type: "run", command: "novelai.addWork", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenCalledWith("novelai.addWork", []);

    h.now.selected = undefined;
    await h.panel.refresh();
    await h.panel.show("novelai.checkTypos");
    h.now.selected = "a";
    await h.panel.refresh();
    expect(fake.posted.filter((m) => m.type === "found").at(-1)).toMatchObject({
      found: { items: [{ command: "novelai.checkTypos", state: "ready" }] },
    });
  });

  test("作り直された画面でも光が戻る。消したら戻らない", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.checkTypos");
    fake.setVisible(false);
    fake.setVisible(true);
    await fake.load();
    expect(fake.types().at(-1)).toBe("spotlight");
    h.panel.clearSpot();
    expect(fake.types().at(-1)).toBe("spotlightOff");
    await fake.load();
    expect(fake.types().at(-1)).toBe("view");
  });

  test("隠れている間に消した光は、生きていた画面が戻ったときに消す", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.checkTypos");
    fake.setVisible(false);
    h.panel.clearSpot();
    fake.setVisible(true);
    await fake.send({ type: "ready", fresh: false, query: "" });
    expect(fake.types()).toContain("spotlightOff");
  });

  test("動かせない操作なら false で、前の光も消す。開けなくても落ちない", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.checkTypos");
    expect(await h.panel.show("novelai.nothing")).toBe("unavailable");
    expect(fake.types().at(-1)).toBe("spotlightOff");
    const shut = harness({ openView: () => Promise.reject(new Error("無い")) });
    expect(await shut.panel.show("novelai.checkTypos")).toBe("unavailable");
  });

  test("光っている操作が押されたら消す。作り直された画面でも、もう光らない", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.checkTypos");
    await fake.send({ type: "run", command: "novelai.openChat", workId: "a" });
    expect(fake.types().at(-1)).toBe("spotlight");
    await fake.send({ type: "run", command: "novelai.checkTypos", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenLastCalledWith("novelai.checkTypos", [DETAIL_MENU_ARGS]);
    expect(fake.types().at(-1)).toBe("spotlightOff");
    await fake.load();
    expect(fake.types().at(-1)).toBe("view");
  });

  test("光らせて出した1件は、押したあとも、もう一度押せる", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    await h.panel.show("novelai.addWork");
    await fake.send({ type: "run", command: "novelai.addWork", workId: "a" });
    await fake.send({ type: "run", command: "novelai.addWork", workId: "a" });
    expect(h.deps.runCommand).toHaveBeenCalledTimes(2);
  });

  test("光らせて出した1件が、替えたモードで使えない操作なら、光も答えも消して画面に知らせる", async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    h.now.selected = undefined;
    await h.panel.show("novelai.viewEditorProposals");
    expect(fake.posted.at(-1)).toMatchObject({ spot: { found: { items: [{ command: "novelai.viewEditorProposals" }] } } });
    h.now.mode = "editor";
    await h.panel.refresh();
    await settle();
    // 探す欄に入れた字も消す。残すと、何も出ない答えが分類を隠したままになる
    expect(fake.posted.filter((m) => m.type === "spotlightOff").at(-1)).toEqual({ type: "spotlightOff", drop: "編集者の提案一覧" });
    // 画面が作り直されても戻らない
    const before = fake.posted.length;
    await fake.load();
    expect(fake.posted.slice(before).map((m) => m.type)).toEqual(["view"]);
  });
});

test("隠れている間にモードが替わって消えた1件は、残っていた画面が戻ったときに字ごと消す", async () => {
  const h = harness();
  h.now.selected = undefined;
  const fake = h.open();
  await fake.load();
  await h.panel.show("novelai.viewEditorProposals");
  fake.setVisible(false);
  h.now.mode = "editor";
  const from = fake.posted.length;
  // 隠れている間は、光らせる頼みのときだけ読む
  await h.panel.show("novelai.nothing");
  fake.setVisible(true);
  await fake.send({ type: "ready", fresh: false, query: "編集者の提案一覧" });
  expect(fake.posted.slice(from).filter((m) => m.type === "spotlightOff")[0]).toEqual({ type: "spotlightOff", drop: "編集者の提案一覧" });
  expect(fake.posted.slice(from).filter((m) => m.type === "found")).toEqual([]);
});

/*
  ビューは `when`（novelai.showMenu）で隠れる。戻したときに中身が作り直されるか、残っているかは
  VS Code の側で決まるので、どちらでも光らせる頼みが届くことを見る
*/
describe("隠れている間に届いた、光らせる頼み", () => {
  const hidden = async () => {
    const h = harness();
    const fake = h.open();
    await fake.load();
    fake.setVisible(false);
    const from = fake.posted.length;
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    expect(fake.posted).toHaveLength(from);
    return { h, fake, result, after: () => fake.types().slice(from) };
  };

  test("戻った画面が作り直されたとき", async () => {
    const { fake, result, after } = await hidden();
    fake.setVisible(true);
    await fake.load();
    expect(await result).toBe("shown");
    expect(after()).toEqual(["hello", "view", "spotlight"]);
  });

  test("戻った画面の中身が残っていたとき", async () => {
    const { fake, result, after } = await hidden();
    fake.setVisible(true);
    await fake.send({ type: "ready", fresh: false, query: "" });
    expect(await result).toBe("shown");
    expect(after()).toEqual(["hello", "view", "spotlight"]);
  });

  test("ビューごと捨てられて、新しいビューになったとき", async () => {
    const { h, fake, result } = await hidden();
    fake.dispose();
    const fresh = h.open();
    await fresh.load();
    expect(await result).toBe("shown");
    expect(fresh.types()).toEqual(["view", "spotlight"]);
  });

  test("戻るのが遅くて間に合わなくても、どちらの戻り方でも光る", async () => {
    for (const back of [{ type: "ready", fresh: true, query: "" }, { type: "ready", fresh: false, query: "" }]) {
      const { fake, result, after } = await hidden();
      await vi.advanceTimersByTimeAsync(MAIN_MENU_READY_TIMEOUT_MS);
      expect(await result).toBe("preparing");
      fake.setVisible(true);
      await fake.send(back);
      expect(after()).toContain("spotlight");
    }
  });
});

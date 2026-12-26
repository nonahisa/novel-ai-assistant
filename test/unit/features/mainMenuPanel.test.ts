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
  const now = { selected: "a" as string | undefined, state: {} as Partial<MainMenuState> };
  const deps = {
    extensionUri: vscode.Uri.parse("file:///ext"),
    readState: vi.fn(
      (): MainMenuState => ({
        mode: "author",
        runtimeAllowsProcesses: true,
        aiGray: () => undefined,
        works: WORKS,
        version: "1.36.0",
        ...(now.selected ? { selectedId: now.selected } : {}),
        ...now.state,
      })
    ),
    currentWorkId: () => now.selected,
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
    expect(await h.panel.show("novelai.checkTypos")).toBe(true);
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
    expect(await result).toBe(true);
    expect(fake.types()).toEqual(["view", "spotlight"]);
  });

  test("用意が間に合わなければ false。それでも、あとからできた画面では光る", async () => {
    const h = harness();
    const result = h.panel.show("novelai.checkTypos");
    await settle();
    await vi.advanceTimersByTimeAsync(MAIN_MENU_READY_TIMEOUT_MS);
    expect(await result).toBe(false);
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
    expect(await h.panel.show("novelai.nothing")).toBe(false);
    expect(fake.types().at(-1)).toBe("spotlightOff");
    const shut = harness({ openView: () => Promise.reject(new Error("無い")) });
    expect(await shut.panel.show("novelai.checkTypos")).toBe(false);
  });
});

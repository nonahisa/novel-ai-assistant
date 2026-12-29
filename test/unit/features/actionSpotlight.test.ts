import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { searchMenu } from "../../../src/core/mainMenuModel";
import type { MainMenuState, MenuToScreen } from "../../../src/core/mainMenuView";
import { createActionSpotlight, describeSpotlight } from "../../../src/features/actionSpotlight";
import { MainMenuPanel } from "../../../src/features/mainMenuPanel";

/**
 * 相談・案内・外部AI が光らせる口（設計書6.104・6.118）を、**製品と同じメニューにつないで**見る。
 *
 * 光らせ方の細かい所（隠れて出直したとき・瞬き・印が残ること）は `mainMenuPanel.test.ts` と
 * `mainMenuHtml.test.ts` が見る。ここは、頼む側から見て何が起きるか。
 */
type Spot = Extract<MenuToScreen, { type: "spotlight" }>["spot"];

async function menu(over: Partial<MainMenuState> = {}, opens = true) {
  const posted: MenuToScreen[] = [];
  let receive: (message: unknown) => void = () => undefined;
  const panel = new MainMenuPanel({
    extensionUri: vscode.Uri.parse("file:///ext"),
    readState: () => ({
      mode: "author",
      runtimeAllowsProcesses: true,
      aiGray: () => undefined,
      works: [{ id: "a", title: "雨の駅" }],
      selectedId: "a",
      ...over,
    }),
    currentWorkId: () => ("selectedId" in over ? over.selectedId : "a"),
    currentMode: () => over.mode ?? "author",
    runCommand: async () => undefined,
    selectWork: () => undefined,
    closeWork: () => undefined,
    search: searchMenu,
    openView: async () => {
      if (!opens) throw new Error("ビューが無い");
    },
  });
  if (opens) {
    panel.resolveWebviewView({
      visible: true,
      show: () => undefined,
      onDidChangeVisibility: () => ({ dispose() {} }),
      onDidDispose: () => ({ dispose() {} }),
      webview: {
        options: {},
        html: "",
        cspSource: "csp",
        asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: (listener: (message: unknown) => void) => ((receive = listener), { dispose() {} }),
        postMessage: async (message: MenuToScreen) => (posted.push(message), true),
      },
    } as unknown as vscode.WebviewView);
    receive({ type: "ready", fresh: true, query: "" });
    await vi.advanceTimersByTimeAsync(0);
  }
  const spots = (): Spot[] => posted.flatMap((message) => (message.type === "spotlight" ? [message.spot] : []));
  return { spotlight: createActionSpotlight(panel), posted, spots };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("光らせる", () => {
  test("何度頼んでも、そのたびに光らせる（「もう一度光らせる」）", async () => {
    const { spotlight, spots } = await menu();
    expect(await spotlight.show("novelai.checkContradictions")).toEqual({ shown: true });
    expect(await spotlight.show("novelai.checkContradictions")).toEqual({ shown: true });
    expect(spots()).toHaveLength(2);
    expect(spots()[0]).toMatchObject({ key: "item:novelai.checkContradictions", openCategory: "自己校正" });
  });

  test("いまの並びに無い操作も、探した形の1件で光る", async () => {
    const { spotlight, spots } = await menu({ selectedId: undefined });
    expect(await spotlight.show("novelai.checkContradictions")).toEqual({ shown: true });
    expect(spots()[0].found?.items[0]).toMatchObject({ command: "novelai.checkContradictions", hint: "作品を選ぶと使えます" });
  });

  test("clear で光を消す（案内が終わったとき）", async () => {
    const { spotlight, posted } = await menu();
    await spotlight.show("novelai.checkContradictions");
    spotlight.clear();
    expect(posted[posted.length - 1]).toEqual({ type: "spotlightOff" });
  });
});

describe("光らせられなかったことを隠さない", () => {
  test("知らない操作は shown: false で、前の光も消す", async () => {
    const { spotlight, posted } = await menu();
    await spotlight.show("novelai.checkContradictions");
    expect(await spotlight.show("novelai.存在しない操作")).toEqual({ shown: false });
    expect(posted[posted.length - 1]).toEqual({ type: "spotlightOff" });
  });

  test("ビューを出せなくても投げない（案内は文でも伝えてある）", async () => {
    const { spotlight } = await menu({}, false);
    await expect(spotlight.show("novelai.checkContradictions")).resolves.toEqual({ shown: false });
    expect(() => spotlight.clear()).not.toThrow();
  });

  test("用意が5秒に間に合わなかったら、「見当たらない」とは言わない（あとで光る）", async () => {
    const waiting = createActionSpotlight({ show: async () => "preparing", clearSpot: () => undefined } as never);
    const result = await waiting.show("novelai.checkContradictions");
    expect(result).toEqual({ shown: false, preparing: true });
    expect(describeSpotlight(result)).toContain("用意に時間がかかっています");
    expect(describeSpotlight(result)).not.toContain("見当たりません");
  });

  test("言い方", () => {
    expect(describeSpotlight({ shown: true })).toBe("メニューで光らせました。");
    expect(describeSpotlight({ shown: false })).toContain("見当たりません");
  });
});

/*
  編集者モードでは、編集者が見ている手順の行を光らせる。前は、両方のメニューにある操作
  （校閲終了・返却）で、編集者が見ていないほうが光った（設計書6.118）
*/
describe("編集者モードでは、手順の行を光らせる", () => {
  test.each([
    ["手順にしか無い操作", "novelai.listPlacedProposals", { openStep: "step:review" }],
    ["押すとそのまま走る手順", "novelai.finishReviewAndReturn", { key: "step:return" }],
    ["ヘルプの中", "novelai.showLog", { openStep: "step:help" }],
    ["作者モードへ切替", "novelai.switchMode", { key: "step:back" }],
  ])("%s", async (_name, command, expected) => {
    const { spotlight, spots } = await menu({ mode: "editor" });
    expect(await spotlight.show(command)).toEqual({ shown: true });
    expect(spots()[0]).toMatchObject(expected);
  });

  test("作者モードでは、編集者だけの操作は見当たらないと答える", async () => {
    const { spotlight, spots } = await menu();
    expect(await spotlight.show("novelai.listPlacedProposals")).toEqual({ shown: false });
    expect(spots()).toEqual([]);
  });
});

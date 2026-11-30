import { afterEach, describe, expect, test } from "vitest";
import { MarkdownString } from "vscode";
import {
  ActionListProvider,
  allActions,
  type ActionNode,
} from "../../../src/views/actionList";
import { stepDisabledHint } from "../../../src/views/stepMenu";
import { setAiGrayResolver } from "../../../src/core/aiReachability";
import type { WorkRegistry } from "../../../src/core/workRegistry";

/*
  詳細メニュー・簡単ステップメニューの AI の灰色（設計書6.120）。

  **灰色でも押せる**（作者の決め 2026-11-30「灰色で残し、押すと理由と次の操作」）。
  名前の右に短い理由、押す口（command）は残す。届くときは今までどおり。
*/

function fakeRegistry(): WorkRegistry {
  return {
    list: () => [{ id: "w1" }],
    onDidChange: () => undefined,
  } as unknown as WorkRegistry;
}

function node(command: string): ActionNode {
  const item = allActions().find((entry) => entry.command === command);
  if (!item) throw new Error(command);
  return { type: "action", item };
}

afterEach(() => setAiGrayResolver(undefined));

describe("詳細メニューの AI の灰色", () => {
  test("届かないと、名前の右に「AIに届かない」を出し、押す口は残す", () => {
    setAiGrayResolver(() => "unreachable");
    const item = new ActionListProvider(fakeRegistry()).getTreeItem(node("novelai.checkTypos"));
    expect(item.description).toBe("AIに届かない");
    expect(item.command?.command).toBe("novelai.checkTypos");
    const tooltip = (item.tooltip as MarkdownString).value;
    expect(tooltip).toContain("AIに届かない");
    expect(tooltip).not.toContain("作品を登録すると使えます");
  });

  test("届くときは今までどおり（理由を出さない）", () => {
    setAiGrayResolver(() => undefined);
    const item = new ActionListProvider(fakeRegistry()).getTreeItem(node("novelai.checkTypos"));
    expect(item.description).not.toBe("AIに届かない");
    expect(item.command?.command).toBe("novelai.checkTypos");
  });

  test("AI を使わない項目は、AI に届かなくても灰色にしない", () => {
    setAiGrayResolver(() => "unreachable");
    const plain = allActions().find((entry) => !entry.usesAI && !entry.requiresWork)!;
    const item = new ActionListProvider(fakeRegistry()).getTreeItem({
      type: "action",
      item: plain,
    });
    expect(item.description).not.toBe("AIに届かない");
  });
});

describe("簡単ステップメニューの AI の灰色", () => {
  const typo = allActions().find((entry) => entry.command === "novelai.checkTypos")!;

  test("作品を選んでいれば、AI の理由が出る", () => {
    setAiGrayResolver(() => "keyRejected");
    expect(
      stepDisabledHint(typo, { hasAnyWork: true, hasSelectedWork: true })
    ).toBe("鍵が使えない");
  });

  test("届けば理由を出さない", () => {
    setAiGrayResolver(() => undefined);
    expect(
      stepDisabledHint(typo, { hasAnyWork: true, hasSelectedWork: true })
    ).toBeUndefined();
  });
});

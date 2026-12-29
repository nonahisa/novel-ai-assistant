import { describe, expect, test } from "vitest";
import { SHOWN_THOUGH_HIDDEN } from "../../../src/core/mainMenuModel";
import {
  ACTION_TREE,
  type ActionItem,
  type ActionSection,
} from "../../../src/core/actionTree";
import { everListed } from "../support/mainMenuItems";

/**
 * メニューに見えている名前は、全角9字ぶんに収める（作者の裁定
 * 「長い名前を短くする」、2026-10-03。設計書6.17.8）。
 *
 * サイドバーの既定の幅（約240px）では、「統合小説執筆環境設定」が
 * 「統合小説執筆…」に、「AIチューニング実測一覧」が途中で切れていた。
 *
 * **半角は全角の半分と数える**（「AI」で全角1字ぶん）。見るのは画面に
 * 出るものだけ——並びから外した操作は数えない。
 *
 * 9字で切れないとは限らない。右に出る薄字（「AIを使わない」、押せない理由）
 * も同じ行の幅を使う。ここが見張るのは名前の側だけである。
 */
const MAX_WIDTH = 9;

function width(label: string): number {
  return [...label].reduce(
    (total, char) => total + ((char.codePointAt(0) ?? 0) < 0x2000 ? 0.5 : 1),
    0
  );
}

const listed = new Set([
  ...everListed(),
  ...everListed({ runtimeAllowsProcesses: false }),
  ...everListed({ mode: "editor" }),
]);

/** 手元のVS Codeか、ブラウザ版のどちらかで画面に並ぶか */
function shownSomewhere(item: ActionItem): boolean {
  // 段にだけ出ていた操作の長い名前は、右クリックなどほかの入口と揃えたもの（作者の裁定、2026-10-03）。
  // いまのメニューは名前を折り返すので切れない
  return listed.has(item.command) && !SHOWN_THOUGH_HIDDEN.has(item.command);
}

function shownLabels(): string[] {
  const labels: string[] = [];
  const visit = (entry: ActionItem | ActionSection) => {
    if (entry.kind === "section") {
      labels.push(entry.label);
      entry.items.filter(shownSomewhere).forEach(visit);
      return;
    }
    if (shownSomewhere(entry)) labels.push(entry.label);
  };
  for (const group of ACTION_TREE) {
    labels.push(group.label);
    group.entries.forEach(visit);
  }
  return labels;
}

describe("狭いサイドバーで切れない名前", () => {
  test("見えている束・小分類・操作の名前は全角9字ぶん以内", () => {
    const tooWide = shownLabels()
      .filter((label) => width(label) > MAX_WIDTH)
      .map((label) => `${label}（${width(label)}字ぶん）`);
    expect(tooWide, "意味の通じる範囲で短くし、外した語は note へ").toEqual([]);
  });

  test("数え方：半角は全角の半分", () => {
    expect(width("AI設定")).toBe(3);
    expect(width("環境設定")).toBe(4);
  });
});

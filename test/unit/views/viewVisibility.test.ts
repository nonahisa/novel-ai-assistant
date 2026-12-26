import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  FOCUS_CHAT_KEY,
  SOLO_VIEW_KEY,
  chatHiddenBySolo,
  initialViewContext,
  menuHiddenBySolo,
  resetViewVisibility,
  soloViewName,
} from "../../../src/views/viewVisibility";

/**
 * 左側の3つのビューの出し入れ（作者の報告、2026-09-03）。
 *
 * 「VSCodeを再起動したとき、詳細メニューの下に『AIに相談』が無いことがある」。
 *
 * 出し入れは `package.json` のビューの `when` 式が、2つの印
 * （`novelai.focusChat`・`novelai.soloView`）を見て決めている。印は
 * `setContext` だけで持っており、**拡張機能は起動時に初期値を入れていなかった。**
 * 印が前の状態のまま残っていると（拡張機能ホストだけが再起動した場合など）、
 * 相談のビューだけ消えた状態で立ち上がる。
 *
 * ここでは**実際の `when` 式を `package.json` から読んで**評価する。
 * 式を試験側へ書き写すと、`package.json` を直したときに嘘をつく。
 */

interface Manifest {
  contributes: { views: { novelai: Array<{ id: string; when?: string }> } };
}

const VIEWS = (
  JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
  ) as Manifest
).contributes.views.novelai;

/**
 * `when` 式を評価する。
 *
 * 式に出てくる語は**印の名前か、引用符つきの文字列**しかないので、
 * 印の名前だけを表の引きに置き換えればJavaScriptとして読める。
 */
function evaluateWhen(
  expression: string | undefined,
  context: Record<string, unknown>
): boolean {
  if (!expression) return true;
  const js = expression.replace(
    /'[^']*'|[A-Za-z_][\w.]*/g,
    (token) =>
      token.startsWith("'") ? token : `ctx[${JSON.stringify(token)}]`
  );
  return Boolean(new Function("ctx", `return (${js});`)(context));
}

/**
 * 出るビュー。モード（設定 `novelai.mode`）も式に出てくるので、既定は作者モードで評価する。
 * どちらのモードでも同じ3つが出る（編集者モードで替わるのは、メニューの中身。設計書6.124.5）
 */
function visibleViews(
  context: Record<string, unknown>,
  mode: "author" | "editor" = "author"
): string[] {
  return VIEWS.filter((view) =>
    evaluateWhen(view.when, { "novelai.editorMode": mode === "editor", ...context })
  ).map((view) => view.id);
}

/** 印が立っていないときに出るビュー。メニューがいちばん上 */
const ALL_VIEWS = ["novelai.menu", "novelai.works", "novelai.chatView"];

describe("起動直後は、3つのビューがすべて出る", () => {
  test("印の初期値では、どのビューも隠れない", () => {
    const shown = visibleViews(initialViewContext());

    expect(shown).toEqual(ALL_VIEWS);
    expect(visibleViews(initialViewContext(), "editor")).toEqual(ALL_VIEWS);
    // 相談のビューが落ちるのが、作者の見た症状である
    expect(shown).toContain("novelai.chatView");
  });

  test("3つとも `package.json` に在る（式の取り違えを防ぐ）", () => {
    expect(VIEWS.map((view) => view.id)).toEqual(ALL_VIEWS);
  });
});

describe("印が残っていると、相談のビューが消える", () => {
  test("「他のメニュー非表示」の残りで、相談だけ落ちる", () => {
    // これが作者の見た状態。メニューは出ているのに相談が無い
    const shown = visibleViews({
      [FOCUS_CHAT_KEY]: false,
      [SOLO_VIEW_KEY]: "menu",
    });

    expect(shown).toContain("novelai.menu");
    expect(shown).not.toContain("novelai.chatView");
  });

  test("相談に集中する表示の残りでは、ほかが全部落ちる", () => {
    const shown = visibleViews({
      [FOCUS_CHAT_KEY]: true,
      [SOLO_VIEW_KEY]: undefined,
    });

    expect(shown).toEqual(["novelai.chatView"]);
  });
});

describe("起動のたびに素の状態へ戻す", () => {
  test("2つの印を、両方とも入れ直す", async () => {
    const written: Array<{ key: string; value: unknown }> = [];
    await resetViewVisibility((key, value) => {
      written.push({ key, value });
    });

    expect(written).toEqual([
      { key: FOCUS_CHAT_KEY, value: false },
      { key: SOLO_VIEW_KEY, value: undefined },
    ]);
  });

  test("入れ直した印で、3つのビューがすべて出る", async () => {
    // **「戻した」と「出る」を別々に見る。** 印を入れ直しても、
    // 値が when 式の期待と食い違っていれば意味がない
    const context: Record<string, unknown> = {
      [FOCUS_CHAT_KEY]: true,
      [SOLO_VIEW_KEY]: "works",
    };
    await resetViewVisibility((key, value) => {
      context[key] = value;
    });

    expect(visibleViews(context)).toEqual(ALL_VIEWS);
    expect(visibleViews(context, "editor")).toEqual(ALL_VIEWS);
  });
});

/**
 * 「他のメニュー非表示」で相談のビューが隠れていても、相談を開く操作で出し直す
 * （作者の判断 2026-11-01）。
 *
 * 以前は相談パネルを開けず「左の『AIに相談』を開いてから、もう一度」と言うだけで、
 * 隠れているビューは作者には開きようがなかった（`novelai.openChat` は印に触れなかった）。
 */
describe("相談を開くときに、隠れた相談のビューを出し直す", () => {
  const SOLO_VALUES = [undefined, "menu", "works", "chat", "steps", "editorMenu", "actions"] as const;

  test("出し直しが要るかの判断は、package.json の when 式と食い違わない", () => {
    for (const solo of SOLO_VALUES) {
      const shown = visibleViews({ [FOCUS_CHAT_KEY]: false, [SOLO_VIEW_KEY]: solo });
      expect(chatHiddenBySolo(solo), String(solo)).toBe(!shown.includes("novelai.chatView"));
      expect(menuHiddenBySolo(solo), String(solo)).toBe(!shown.includes("novelai.menu"));
    }
  });

  test("出し直す印（すべて出す）で、相談のビューが出る", () => {
    for (const solo of SOLO_VALUES) {
      if (!chatHiddenBySolo(solo)) continue;
      const shown = visibleViews({ [FOCUS_CHAT_KEY]: false, [SOLO_VIEW_KEY]: undefined });
      expect(shown).toContain("novelai.chatView");
    }
  });
});

/**
 * 前の3つのメニューの名前で残っている印（設計書6.124.5）。印は VS Code の側に残ることがあり、
 * 知らない名前のままだと、更新した瞬間に左の列が空になる。
 */
describe("前のメニューの名前で残った印は、メニューと読む", () => {
  test.each(["steps", "actions", "editorMenu"])("%s：メニューだけが出る", (old) => {
    expect(soloViewName(old)).toBe("menu");
    for (const mode of ["author", "editor"] as const) {
      expect(visibleViews({ [FOCUS_CHAT_KEY]: false, [SOLO_VIEW_KEY]: old }, mode)).toEqual(["novelai.menu"]);
    }
  });

  test("いまの名前と「すべて出す」は、そのまま", () => {
    for (const now of ["menu", "works", "chat", undefined]) expect(soloViewName(now)).toBe(now);
  });
});

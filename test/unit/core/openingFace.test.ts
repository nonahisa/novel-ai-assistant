import { describe, expect, test } from "vitest";
import type { ManuscriptFace } from "../../../src/core/manuscriptFace";
import {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE as HORIZONTAL,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE as NOTE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE as SCRIPT,
  MANUSCRIPT_EDITOR_VIEW_TYPE as VERTICAL,
  decidedViewTypeFor,
  rememberedDirection,
} from "../../../src/core/manuscriptViewTypes";
import { resolveInitialAppearance } from "../../../src/core/manuscriptAppearance";
import type { WorkKindKey } from "../../../src/core/workKind";

/**
 * 話を開くときの画面の決め方（設計書6.25.5。台帳 D0286・D0290・D0075）。
 * 並べた面ごとの向き → 作品で選んだ画面 → 同じ種類で最後に選んだ向き → 既定。
 */
const decide = (input: {
  remembered?: ManuscriptFace;
  kind?: WorkKindKey;
  kindVertical?: boolean;
  file?: string;
}): string | undefined =>
  decidedViewTypeFor({
    filePath: input.file ?? "C:/作品/本文/001.md",
    kind: input.kind ?? "novel",
    remembered: input.remembered,
    kindVertical: input.kindVertical,
  });

describe("開く入口", () => {
  test("作品で選んだ画面は、種類の向きより強い", () => {
    for (const kindVertical of [true, false, undefined]) {
      expect(decide({ remembered: "vertical", kindVertical })).toBe(VERTICAL);
      expect(decide({ remembered: "horizontal", kindVertical })).toBe(HORIZONTAL);
      expect(decide({ remembered: "script", kindVertical })).toBe(SCRIPT);
      expect(decide({ remembered: "note", kindVertical })).toBe(NOTE);
    }
  });

  test("まだ選んでいない作品は、同じ種類で最後に選んだ向き。それも無ければ決めない（種類の既定へ）", () => {
    expect(decide({ kindVertical: true })).toBe(VERTICAL);
    expect(decide({ kindVertical: false })).toBe(HORIZONTAL);
    expect(decide({})).toBeUndefined();
  });

  test("note を選んだ作品の .txt は横書", () => {
    expect(decide({ remembered: "note", kindVertical: true, file: "C:/作品/本文/001.txt" })).toBe(HORIZONTAL);
    expect(decide({ remembered: "note", file: "C:/作品/本文/001.MD" })).toBe(NOTE);
  });

  test("台本の作品は、note を選んだときのほかは脚本のまま", () => {
    for (const remembered of [undefined, "vertical", "horizontal", "script"] as const) {
      expect(decide({ kind: "script", remembered, kindVertical: false })).toBe(SCRIPT);
      expect(rememberedDirection(remembered, "script")).toBeUndefined();
    }
    expect(decide({ kind: "script", remembered: "note" })).toBe(NOTE);
    expect(decide({ kind: "script", remembered: "note", file: "C:/作品/本文/001.txt" })).toBe(SCRIPT);
  });
});

describe("開いたときの向き", () => {
  const base = { verticalDefault: true };
  test("作品で選んだ向きは、種類の記録・入口・原稿ごとの控えより強い", () => {
    expect(
      resolveInitialAppearance({ ...base, work: false, kind: { vertical: true }, saved: { vertical: true } }).vertical
    ).toBe(false);
    expect(
      resolveInitialAppearance({ ...base, work: true, kind: { vertical: false }, forceVertical: false }).vertical
    ).toBe(true);
  });

  test("同じ話を並べていたときの面ごとの向きは、作品で選んだ向きより強い。1枚だけなら作品に従う", () => {
    const saved = { vertical: false, ownDirection: true };
    expect(resolveInitialAppearance({ ...base, saved, work: true, facesOpen: 2 }).vertical).toBe(false);
    expect(resolveInitialAppearance({ ...base, saved, work: true, facesOpen: 1 }).vertical).toBe(true);
  });

  test("前後の話へ持って行く見た目は、作品で選んだ向きより強い", () => {
    const carry = { vertical: false, size: 20, compose: true };
    expect(resolveInitialAppearance({ ...base, carry, work: true }).vertical).toBe(false);
  });

  test("「エディターを再度開く」で選んだ向きは、どれよりも強い", () => {
    const rest = { work: true, kind: { vertical: true }, saved: { vertical: true, ownDirection: true }, facesOpen: 2 };
    expect(resolveInitialAppearance({ ...base, ...rest, chosen: false }).vertical).toBe(false);
  });
});

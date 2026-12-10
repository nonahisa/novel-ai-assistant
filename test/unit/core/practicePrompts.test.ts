/**
 * 修行のお題（設計書6.110.2）。同梱の題材と縛りから1枚を引く関数。
 *
 * 何千枚も引いて「合わない型の縛りが出ない・ぶつかる縛りが並ばない・題材が続けて出ない」を見る。
 * 乱数は引数なので、決まった並びで引く。
 */
import { describe, expect, test } from "vitest";
import type { PracticeKind } from "../../../src/core/practiceFile";
import {
  canCombineConstraint,
  drawPracticePrompt,
  PRACTICE_CONSTRAINTS,
  PRACTICE_RECENT_THEMES,
  PRACTICE_THEMES,
  type PracticeConstraint,
  type PracticePrompt,
} from "../../../src/core/practicePrompts";

/** 種から決まる乱数（線形合同法。試験の中だけで使う） */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function drawMany(kind: PracticeKind, count: number): PracticePrompt[] {
  const random = seeded(7);
  const recent: string[] = [];
  return Array.from({ length: count }, () => {
    const prompt = drawPracticePrompt(kind, recent, random);
    recent.push(prompt.theme);
    return prompt;
  });
}

const byId = (id: string): PracticeConstraint => {
  const found = PRACTICE_CONSTRAINTS.find((constraint) => constraint.id === id);
  if (!found) throw new Error(`縛りがありません: ${id}`);
  return found;
};

describe("同梱の表", () => {
  test("題材は60以上・縛りは20以上で、重なりが無い", () => {
    expect(PRACTICE_THEMES.length).toBeGreaterThanOrEqual(60);
    expect(new Set(PRACTICE_THEMES).size).toBe(PRACTICE_THEMES.length);
    expect(PRACTICE_CONSTRAINTS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(PRACTICE_CONSTRAINTS.map((entry) => entry.id)).size).toBe(PRACTICE_CONSTRAINTS.length);
  });

  test("ぶつかる相手の名前は、どれも実在する縛り", () => {
    for (const constraint of PRACTICE_CONSTRAINTS) {
      for (const id of constraint.conflicts ?? []) expect(byId(id).id).toBe(id);
    }
  });

  test("避ける数を引いても題材が残る", () => {
    expect(PRACTICE_THEMES.length).toBeGreaterThan(PRACTICE_RECENT_THEMES);
  });
});

describe.each<PracticeKind>(["opening", "short"])("引いたお題（%s）", (kind) => {
  const prompts = drawMany(kind, 4000);

  test("題材は表の中、縛りは1〜3個で、型に合うものだけ", () => {
    for (const { theme, constraints } of prompts) {
      expect(PRACTICE_THEMES).toContain(theme);
      expect(constraints.length).toBeGreaterThanOrEqual(1);
      expect(constraints.length).toBeLessThanOrEqual(3);
      for (const constraint of constraints) expect(constraint.kinds).toContain(kind);
    }
  });

  test("同じ仲間・ぶつかる縛りが並ばず、使ってはいけない語が題材に入らない", () => {
    for (const { theme, constraints } of prompts) {
      const groups = constraints.map((constraint) => constraint.group);
      expect(new Set(groups).size).toBe(groups.length);
      const ids = constraints.map((constraint) => constraint.id);
      for (const constraint of constraints) {
        expect(ids.filter((id) => constraint.conflicts?.includes(id))).toEqual([]);
        expect((constraint.bannedWords ?? []).filter((word) => theme.includes(word))).toEqual([]);
      }
    }
  });

  test("直近に出した題材は出ない（だから同じ組み合わせも続かない）", () => {
    prompts.forEach(({ theme }, index) => {
      const recent = prompts.slice(Math.max(0, index - PRACTICE_RECENT_THEMES), index);
      expect(recent.map((prompt) => prompt.theme)).not.toContain(theme);
    });
  });

  test("型に合う縛りは、どれもいつかは出る", () => {
    const seen = new Set(prompts.flatMap((prompt) => prompt.constraints.map((constraint) => constraint.id)));
    const usable = PRACTICE_CONSTRAINTS.filter((constraint) => constraint.kinds.includes(kind));
    expect(usable.filter((constraint) => !seen.has(constraint.id)).map((constraint) => constraint.id)).toEqual([]);
  });
});

describe("一緒に出してよいか", () => {
  test("「結論から始める」は書き出しだけ", () => {
    expect(canCombineConstraint(byId("begin-conclusion"), "opening", "落とし物", [])).toBe(true);
    expect(canCombineConstraint(byId("begin-conclusion"), "short", "落とし物", [])).toBe(false);
  });

  test("ぶつかりは、どちらの側に書いてあっても効く", () => {
    const line = byId("begin-line");
    const none = byId("no-dialogue");
    expect(canCombineConstraint(line, "opening", "落とし物", [none])).toBe(false);
    expect(canCombineConstraint(none, "opening", "落とし物", [line])).toBe(false);
  });

  test("「雨」を使わない縛りは、題材「雨宿り」とは組まない", () => {
    expect(canCombineConstraint(byId("ban-rain"), "opening", "雨宿り", [])).toBe(false);
    expect(canCombineConstraint(byId("ban-rain"), "opening", "落とし物", [])).toBe(true);
  });
});

test("乱数が端の値でも引ける", () => {
  for (const value of [0, 0.999_999_999]) {
    expect(PRACTICE_THEMES).toContain(drawPracticePrompt("opening", [], () => value).theme);
  }
});

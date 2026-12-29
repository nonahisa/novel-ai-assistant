import { describe, expect, test } from "vitest";
import type { RelationEdge, RelationGraph, RelationNode } from "../../../src/core/relationGraph";
import { FAR_ROWS_MAX, layoutStar, type StarLayout } from "../../../src/core/relationGraphStar";
import { starScene, wholeScene } from "../../../src/core/relationGraphScene";

/** 1人を中心にした図の置き方（作者の答え 2026-12-29、D0174。設計書6.38.3） */

const WORDS = ["父", "義理の母", "師匠", "同級生", "過去に助けようとした相手", "敵対", "前の婚約者", "使用人"];
const WHO = ["教師", "コンストラクタ家当主", "", "冒険者パーティのリーダー", "狩人"];

function sample(near: number, far: number): RelationGraph {
  const node = (index: number): RelationNode => ({
    id: `p${String(index).padStart(3, "0")}`,
    name: index % 5 === 0 ? `長い名前のひと・その${index}` : `人物${index}`,
    affiliation: null,
    chapterCount: (index * 7) % 30,
    appearedChapters: [],
    provisional: false,
    who: WHO[index % WHO.length] || undefined,
  });
  const nodes = Array.from({ length: 1 + near + far }, (_, index) => node(index));
  const edges = nodes.slice(1, near + 1).map(
    (other, index): RelationEdge => ({
      a: "p000",
      b: other.id,
      weight: 1,
      labels: [{ from: "p000", to: other.id, kind: "relation", text: WORDS[index % WORDS.length], firstChapter: null }],
    })
  );
  return { nodes, edges, unresolved: [] };
}

function boxesOf(layout: StarLayout): Array<{ name: string; x: number; y: number; width: number; height: number }> {
  return [
    ...layout.cards.map((card) => ({ name: card.id, ...card })),
    ...layout.lines.flatMap((line) => (line.label ? [{ name: line.label.text, ...line.label }] : [])),
    ...(layout.moreAt ? [{ name: "ほか", ...layout.moreAt }] : []),
  ];
}

function overlapping(layout: StarLayout): string[] {
  const boxes = boxesOf(layout);
  return boxes.flatMap((a, index) =>
    boxes
      .slice(index + 1)
      .filter((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.name}と${b.name}`)
  );
}

describe("1人を中心にした図", () => {
  test.each([
    [1, 0], [2, 3], [6, 10], [11, 20], [22, 13], [30, 0], [36, 42], [45, 45],
  ])("相手%i人・退いた人%i人で、札も線の言葉も重ならず、言葉を1つも省かない", (near, far) => {
    for (const [width, height] of [[1100, 760], [800, 640], [600, 700]]) {
      const layout = layoutStar(sample(near, far), "p000", { width, height, far: true });
      expect(overlapping(layout), `${width}×${height}`).toEqual([]);
      expect(layout.omittedLabels).toBe(0);
      expect(layout.lines).toHaveLength(near);
      for (const box of boxesOf(layout)) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(layout.width);
        expect(box.y + box.height).toBeLessThanOrEqual(layout.height);
      }
    }
  });

  test("同じ材料からは、いつも同じ図になる", () => {
    const run = () => layoutStar(sample(20, 20), "p000", { width: 900, height: 700, far: true });
    expect(run()).toEqual(run());
  });

  test("同じ種類の人が隣り合う（家族 → 師弟 → 仲間 → そのほか）", () => {
    const kinds = layoutStar(sample(16, 0), "p000", { width: 900, height: 700, far: true }).lines.map((line) => line.kind);
    expect(kinds).toEqual([...kinds].sort((a, b) => ["family", "mentor", "fellow", "other"].indexOf(a) - ["family", "mentor", "fellow", "other"].indexOf(b)));
  });

  test("退いた人の列は2段まで。入らない人は、登場の少ない人から「ほか N人」にまとめる", () => {
    const graph = sample(5, 80);
    const layout = layoutStar(graph, "p000", { width: 900, height: 700, far: true });
    const far = layout.cards.filter((card) => card.role === "far");
    expect(new Set(far.map((card) => card.y)).size).toBe(FAR_ROWS_MAX);
    expect(far.length + layout.hiddenFar.length).toBe(80);
    expect(layout.moreAt).not.toBeNull();
    const count = (id: string) => graph.nodes.find((node) => node.id === id)?.chapterCount ?? 0;
    expect(Math.min(...far.map((card) => count(card.id)))).toBeGreaterThanOrEqual(Math.max(...layout.hiddenFar.map(count)));
  });

  test("つながりの無い人が中心でも、中心の人だけは出る。図に居ない人なら空", () => {
    const alone = layoutStar(sample(0, 4), "p000", { width: 800, height: 600, far: true });
    expect(alone.cards.filter((card) => card.role === "center")).toHaveLength(1);
    expect(alone.lines).toEqual([]);
    expect(layoutStar(sample(3, 0), "居ない", { width: 800, height: 600, far: true }).cards).toEqual([]);
  });
});

describe("画面と印刷へ渡す形", () => {
  test("全体の図は、線に言葉を付けない。人の札には、その人が何者かが入る", () => {
    const scene = wholeScene(sample(6, 4), { width: 900, height: 700 });
    expect(scene.lines).toHaveLength(6);
    expect(scene.lines.every((line) => line.label === null)).toBe(true);
    expect(scene.cards.find((card) => card.id === "p004")?.note).toBe("狩人");
    expect(scene.frames.map((frame) => frame.fullTitle)).toEqual(["所属なし"]);
  });

  test("中心の図は、線ごとに言葉と種類が付く", () => {
    const scene = starScene(sample(6, 80), "p000", { width: 900, height: 700 });
    expect(scene.lines.every((line) => line.label !== null)).toBe(true);
    expect(scene.more?.count).toBeGreaterThan(0);
  });
});

import { describe, expect, test } from "vitest";
import type { RelationGraph, RelationNode } from "../../../src/core/relationGraph";
import { relationPages } from "../../../src/core/relationGraphPrint";

/** 相関図の印刷用の紙（作者の答え 2026-12-29、D0175。設計書6.38.6） */

function node(index: number, extra: Partial<RelationNode> = {}): RelationNode {
  return {
    id: `p${index}`,
    name: `人物${index}`,
    affiliation: `組${index % 6}`,
    chapterCount: 100 - index,
    appearedChapters: [],
    provisional: false,
    ...extra,
  };
}

/** 0番の人が全員とつながる図 */
function graphOf(nodes: RelationNode[], linked = nodes.length): RelationGraph {
  return {
    nodes,
    edges: nodes.slice(1, linked).map((other, index) => ({
      a: nodes[0].id,
      b: other.id,
      weight: 1,
      labels: [
        {
          from: nodes[0].id,
          to: other.id,
          kind: "relation" as const,
          text: ["父", "師匠", "友人", "敵対"][index % 4],
          firstChapter: null,
        },
      ],
    })),
    unresolved: [],
  };
}

const people = (count: number) => Array.from({ length: count }, (_, index) => node(index));

describe("紙の並び", () => {
  test("A4横で、全体・主人公が中心・主な人物の3枚。関係の一覧は付けない", () => {
    const pages = relationPages(graphOf(people(12)));
    expect(pages.map((page) => page.title)).toEqual(["人物相関図　全体", "人物0を中心に", "主な人物"]);
    for (const [index, page] of pages.entries()) {
      expect(page.svg).toContain('viewBox="0 0 1123 794"');
      expect(page.svg).toContain(`${index + 1} / 3`);
    }
  });

  test("主人公の印のある人を中心にする。無ければ、登場のいちばん多い人", () => {
    const nodes = people(8);
    nodes[5] = node(5, { isProtagonist: true });
    expect(relationPages(graphOf(nodes))[1].title).toBe("人物5を中心に");
  });

  test("主な人物は4人まで。相手の多い人は、登場の多い相手だけを出して残りの数を書く", () => {
    const graph = graphOf(people(30));
    // 1番の人も全員とつなぐ（主な人物の図に入る人）
    graph.edges.push(...graph.nodes.slice(2).map((other) => ({
      a: "p1",
      b: other.id,
      weight: 1,
      labels: [{ from: "p1", to: other.id, kind: "relation" as const, text: "同僚", firstChapter: null }],
    })));
    const main = relationPages(graph).at(-1)!.svg;
    expect(main.match(/rx="8" fill="none"/g)).toHaveLength(4);
    expect(main).toContain("ほか19人");
  });

  test("人が多い作品は、字を小さくせずに、全体の図の紙を増やす", () => {
    const pages = relationPages(graphOf(people(150)));
    const whole = pages.filter((page) => page.title.startsWith("人物相関図　全体"));
    expect(whole.length).toBeGreaterThan(1);
    const names = whole.flatMap((page) => [...page.svg.matchAll(/>(人物\d+)</g)].map((match) => match[1]));
    expect(new Set(names).size).toBe(150);
    expect(names).toHaveLength(150);
    for (const page of whole) expect(page.svg).toContain("scale(1.0000)");
    // 網羅率を取る CI の遅い機械で13秒かかった（2026-12-30。既定の上限は20秒）
  }, 120_000);

  test("関係の無い人は図に入れず、人数を書く。関係が1つも無ければ紙を作らない", () => {
    const pages = relationPages(graphOf(people(10), 7));
    expect(pages[0].svg).toContain("関係の記録がない人（3人）は省いています");
    expect(pages[0].svg).not.toContain("人物9<");
    expect(relationPages(graphOf(people(3), 0))).toEqual([]);
  });

  test("2人だけの作品でも作れる", () => {
    expect(relationPages(graphOf(people(2)))).toHaveLength(3);
  });
});

describe("白黒の紙", () => {
  test("色を使わず、線の種類は太さと破線で分ける", () => {
    const svg = relationPages(graphOf(people(9))).map((page) => page.svg).join("");
    const colors = new Set([...svg.matchAll(/#[0-9a-f]{6}/g)].map((match) => match[0]));
    for (const color of colors) expect(new Set([color.slice(1, 3), color.slice(3, 5), color.slice(5, 7)]).size, color).toBe(1);
    const strokes = new Set([...svg.matchAll(/<polyline[^>]*stroke-width="([^"]+)"(?: stroke-dasharray="([^"]+)")?/g)].map((m) => `${m[1]}/${m[2] ?? ""}`));
    expect(strokes.size).toBe(4);
  });

  test("名前の記号と、XML に入れられない制御文字で壊れない", () => {
    const nodes = people(3);
    nodes[1] = node(1, { name: "A<b>&\"\u0001終" });
    const svg = relationPages(graphOf(nodes))[1].svg;
    expect(svg).toContain("A&lt;b&gt;&amp;&quot;終");
    expect(svg).not.toContain("\u0001");
  });

  test("所属を出さない提供先では、全員を1つの枠に入れる", () => {
    const nodes = people(5).map((entry) => ({ ...entry, affiliation: null }));
    const svg = relationPages(graphOf(nodes), false)[0].svg;
    expect(svg).toContain("登場人物");
    expect(svg).not.toContain("所属なし");
  });
});

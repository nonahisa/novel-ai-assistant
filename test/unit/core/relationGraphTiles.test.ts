import { describe, expect, it } from "vitest";
import type { RelationEdge, RelationGraph, RelationNode } from "../../../src/core/relationGraph";
import {
  crosses,
  fitCardNote,
  foldName,
  layoutTiles,
  TILE_FONT,
  type TileLayout,
} from "../../../src/core/relationGraphTiles";
import { gapTo, sharedLength } from "../../../src/core/relationGraphLanes";
import { estimateTextWidth } from "../../../src/core/textWidth";

/** 相関図の並べ方：所属ごとの枠を、欄いっぱいに敷き詰める（D0153。設計書6.38.2） */

function person(id: number, affiliation: string | null, chapterCount = 1): RelationNode {
  return {
    id: `char_${String(id).padStart(3, "0")}`,
    name: `人物${id}`,
    affiliation,
    chapterCount,
    appearedChapters: [],
    provisional: false,
  };
}

function edge(a: RelationNode, b: RelationNode): RelationEdge {
  return { a: a.id, b: b.id, weight: 1, labels: [] };
}

/** 所属の人数の並びから、決まった手順で線を引いた図を作る */
function graphOf(sizes: readonly number[], none: number, linkEvery = 3): RelationGraph {
  const nodes: RelationNode[] = [];
  sizes.forEach((size, group) => {
    for (let i = 0; i < size; i++) nodes.push(person(nodes.length + 1, `所属${group + 1}`, (i * 7) % 20));
  });
  for (let i = 0; i < none; i++) nodes.push(person(nodes.length + 1, null));
  const edges: RelationEdge[] = [];
  nodes.forEach((node, i) => {
    const mate = nodes[(i * linkEvery + 1) % nodes.length];
    if (mate !== node) edges.push(edge(node, mate));
    if (i > 0) edges.push(edge(nodes[0], node));
  });
  return { nodes, edges, unresolved: [] };
}

const WIDE = { width: 1240, height: 720 };
const PHONE = { width: 360, height: 640 };
const WORKS = [graphOf([6, 2, 1, 1], 6), graphOf([10, 1, 1, 1, 1, 1, 1, 1, 1], 17), graphOf([30, 12, 5], 0), graphOf([], 4)];

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function pairs<T>(items: readonly T[]): Array<[T, T]> {
  return items.flatMap((a, i) => items.slice(i + 1).map((b): [T, T] => [a, b]));
}

const cardOf = (layout: TileLayout, id: string) => {
  const card = layout.cards.find((item) => item.id === id);
  if (!card) throw new Error(`${id} の名札が無い`);
  return card;
};

describe("所属ごとの枠を敷き詰める", () => {
  for (const [name, pane] of [["広い欄", WIDE], ["スマホの幅", PHONE]] as const) {
    it(`${name}：全員の名札があり、枠も名札も重ならず、欄の幅からはみ出さない`, () => {
      for (const graph of WORKS) {
        const layout = layoutTiles(graph, pane);
        expect(layout.cards.map((card) => card.id).sort()).toEqual(graph.nodes.map((node) => node.id).sort());
        expect(pairs(layout.cards).filter(([a, b]) => overlaps(a, b))).toEqual([]);
        expect(pairs(layout.frames).filter(([a, b]) => overlaps(a, b))).toEqual([]);
        for (const box of [...layout.cards, ...layout.frames]) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(pane.width + 0.01);
          expect(box.y + box.height).toBeLessThanOrEqual(layout.height + 0.01);
        }
      }
    });

    it(`${name}：名札は自分の所属の枠の中にあり、枠の名前に掛からない`, () => {
      for (const graph of WORKS) {
        const layout = layoutTiles(graph, pane);
        for (const node of graph.nodes) {
          const card = cardOf(layout, node.id);
          const frame = layout.frames.find((item) => item.affiliation === node.affiliation);
          expect(frame).toBeDefined();
          if (!frame) continue;
          expect(card.x).toBeGreaterThanOrEqual(frame.x);
          expect(card.x + card.width).toBeLessThanOrEqual(frame.x + frame.width + 0.01);
          expect(card.y).toBeGreaterThanOrEqual(frame.y + frame.titleHeight - 0.01);
          expect(card.y + card.height).toBeLessThanOrEqual(frame.y + frame.height + 0.01);
        }
      }
    });

    it(`${name}：線は、結ぶ2人のほかの名札の上を通らない`, () => {
      for (const graph of WORKS) {
        const layout = layoutTiles(graph, pane);
        expect(layout.edges).toHaveLength(graph.edges.length);
        for (const line of layout.edges) {
          for (const card of layout.cards) {
            if (card.id === line.a || card.id === line.b) continue;
            const rect = { left: card.x, top: card.y, right: card.x + card.width, bottom: card.y + card.height };
            line.points.slice(1).forEach((point, i) => {
              expect(crosses(line.points[i], point, rect), `${line.a}→${line.b} が ${card.id} を横切る`).toBe(false);
            });
          }
        }
      }
    });
  }

  /*
    同じ段の2人へ向かう線が、間の名札の同じ角を伝って重なり、片方の色が隠れた（受付 T0134、2027-01-02）。
    10人・所属3つ。1人から、ほかの全員へ線がある。直す前は 300画素ほど重なった。角を伝わないまっすぐな線は動かせず、
    細い角度で分かれる2本は、分かれるまでの 40画素ほどが残る
  */
  it.each([[3200, 1400], [1600, 900], [1240, 720], [900, 700]])("幅 %i：同じ人から出る線どうしが、同じ所を通らず、ほかの名札の枠にも触れて見えない", (width, height) => {
    const nodes = [5, 3, 2].flatMap((size, group) => Array.from({ length: size }, (_, i) => person(group * 10 + i, `所属${group + 1}`)));
    for (const from of nodes) {
      const graph: RelationGraph = { nodes, edges: nodes.filter((node) => node !== from).map((node) => edge(from, node)), unresolved: [] };
      const layout = layoutTiles(graph, { width, height });
      const own = cardOf(layout, from.id);
      const near = { left: own.x - 16, top: own.y - 16, right: own.x + own.width + 16, bottom: own.y + own.height + 16 };
      for (const line of layout.edges) {
        for (const card of layout.cards.filter(({ id }) => id !== line.a && id !== line.b)) {
          const box = { left: card.x, top: card.y, right: card.x + card.width, bottom: card.y + card.height };
          expect(gapTo(line.points, box), `${line.a}→${line.b} と ${card.id} の枠`).toBeGreaterThanOrEqual(3.9);
        }
      }
      for (const [one, other] of pairs(layout.edges)) {
        expect(sharedLength(one.points, other.points, near), `${from.id} から ${one.b} と ${other.b}`).toBeLessThan(45);
      }
    }
  });

  it("欄に収まる人数なら、欄の高さに収め、欄の8割を枠で埋める", () => {
    for (const graph of WORKS.slice(0, 2)) {
      const layout = layoutTiles(graph, WIDE);
      expect(layout.height).toBeLessThanOrEqual(WIDE.height + 0.01);
      const filled = layout.frames.reduce((sum, frame) => sum + frame.width * frame.height, 0);
      expect(filled / (WIDE.width * WIDE.height)).toBeGreaterThan(0.8);
    }
  });

  it("人が少なければ字を大きく、収まらない人数なら字を下限にして縦へ伸ばす", () => {
    expect(layoutTiles(graphOf([3], 0), WIDE).fontSize).toBe(TILE_FONT.max);
    const many = layoutTiles(graphOf([60, 40], 20), PHONE);
    expect(many.fontSize).toBe(TILE_FONT.min);
    expect(many.height).toBeGreaterThan(PHONE.height);
  });

  it("狭い欄では、大きい枠が縦に積まれる", () => {
    const layout = layoutTiles(graphOf([6, 6], 6), PHONE);
    expect(new Set(layout.frames.map((frame) => frame.y)).size).toBe(3);
    expect(new Set(layout.frames.map((frame) => frame.x)).size).toBe(1);
  });

  it("人の渡し方の順が違っても、同じ並びになる", () => {
    const graph = WORKS[1];
    const shuffled = { ...graph, nodes: [...graph.nodes].reverse() };
    const byId = (layout: TileLayout) => [...layout.cards].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(byId(layoutTiles(shuffled, WIDE))).toEqual(byId(layoutTiles(graph, WIDE)));
  });

  it("人が1人増えても、枠の並び順は変わらない", () => {
    const graph = WORKS[1];
    const before = layoutTiles(graph, WIDE).frames.map((frame) => frame.affiliation);
    const grown = { ...graph, nodes: [...graph.nodes, person(900, "所属4")] };
    expect(layoutTiles(grown, WIDE).frames.map((frame) => frame.affiliation)).toEqual(before);
    expect(before.at(-1)).toBeNull();
  });

  it("登場の多い人ほど、枠線の太さの段が上がる", () => {
    const nodes = [person(1, "A", 20), person(2, "A", 6), person(3, "A", 1), person(4, null, 0)];
    const layout = layoutTiles({ nodes, edges: [], unresolved: [] }, WIDE);
    expect(nodes.map((node) => cardOf(layout, node.id).weight)).toEqual([3, 2, 1, 1]);
  });

  it("人がいなければ、空の図を返す", () => {
    expect(layoutTiles({ nodes: [], edges: [], unresolved: [] }, WIDE)).toMatchObject({ frames: [], cards: [], edges: [] });
  });

  it("人の多い作品（200人・線400本）でも、待たせない", () => {
    const started = performance.now();
    layoutTiles(graphOf([40, 30, 30, 20, 20], 60), WIDE);
    const took = performance.now() - started;
    console.log(`200人：${Math.round(took)}ミリ秒`);
    // 手元は3秒ほど。網羅率を取る CI の遅い機械では20秒かかった（2026-12-30）ので、その3倍まで。桁違いに重くなったときだけ落とす
    expect(took).toBeLessThan(60_000);
  }, 120_000);
});

describe("名札の字", () => {
  it("長い名前は「・」か真ん中で2行に折り、入りきらない分だけ省く", () => {
    expect(foldName("三門太志")).toEqual(["三門太志"]);
    expect(foldName("ヴォイド・コンストラクタ")).toEqual(["ヴォイド・", "コンストラクタ"]);
    expect(foldName("あいうえおかきくけこ")).toEqual(["あいうえお", "かきくけこ"]);
    expect(foldName("あいうえおかきくけこさしすせそたちつてと")).toEqual(["あいうえおかきく", "けこさしすせそ…"]);
  });

  it("関係の言葉は名札の幅に収め、「ほかN」の数は残す", () => {
    const card = { width: 90 };
    const text = fitCardNote("憑依（転生）された相手 ほか5", card, 10);
    expect(text).toMatch(/^憑依.*… ほか5$/);
    expect(estimateTextWidth(text, 10)).toBeLessThanOrEqual(90);
    expect(fitCardNote("師匠", card, 10)).toBe("師匠");
  });
});

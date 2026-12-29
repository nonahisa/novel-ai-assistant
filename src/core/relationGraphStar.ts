import type { RelationGraph, RelationNode } from "./relationGraph";
import { estimateTextWidth } from "./textWidth";
import { crosses, foldName, type TilePoint } from "./relationGraphTiles";
import { lineWord, RELATION_KINDS, type RelationKind } from "./relationLine";

/**
 * 人物相関図の並べ方：1人を中心にした図（作者の答え 2026-12-29、D0174。設計書6.38.3）。
 *
 * 中心の人から、つながりのある人へ1本ずつ線を引き、線の上に中心の人から見た関係を1語で出す。
 * つながりの無い人は、下の列に小さく退く。
 *
 * - 置き方は計算で決める（ばねや反発で動かさない）。同じ材料と同じ欄からは、いつも同じ図になる。
 *   画面は、前の図の場所からここで決めた場所まで動かすだけ
 * - 札どうし・札と線の言葉・言葉どうしが重ならない置き方を、大きい字から順に探す。
 *   欄に収まらない人数のときは図を欄より大きくする（言葉を省かない）
 * - 印刷（relationGraphPrint.ts）も同じ計算を使う
 */

export interface StarOptions {
  /** 図を描く欄の幅と高さ（画素） */
  width: number;
  height: number;
  /** つながりの無い人の列を置くか。印刷では置かない */
  far: boolean;
  /** 字の大きさの上限（既定は `STAR_FONT.max`） */
  maxFont?: number;
}

export type StarRole = "center" | "near" | "far";

export interface StarCard {
  id: string;
  role: StarRole;
  x: number;
  y: number;
  width: number;
  height: number;
  nameLines: string[];
  /** 名前の下の1行（その人が何者か）。無ければ空文字 */
  note: string;
  fontSize: number;
  noteFontSize: number;
}

export interface StarLine {
  /** 中心でないほうの人 */
  id: string;
  from: TilePoint;
  to: TilePoint;
  kind: RelationKind;
  /** 線の上の言葉。置き場が無かったときは null */
  label: {
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    fontSize: number;
    /** 線の上の場所（中心の札の真ん中が0、相手の札の真ん中が1） */
    at: number;
  } | null;
}

export interface StarLayout {
  width: number;
  height: number;
  cards: StarCard[];
  lines: StarLine[];
  /** 下の列に入りきらなかった人（登場の少ない人から外す） */
  hiddenFar: string[];
  /** 「ほか N人」を書く場所。入りきっていれば null */
  moreAt: { x: number; y: number; width: number; height: number; fontSize: number } | null;
  /** 言葉を置けなかった線の数。画面はこの数を隠さず出す */
  omittedLabels: number;
}

export const STAR_FONT = { min: 11, max: 17 } as const;
/** 下の列の段の数の上限。90人の作品で全員を並べると、中心の図の場所が無くなる */
export const FAR_ROWS_MAX = 2;
/** 名前の下の1行は、この字数の幅まで。長い役どころは「…」で切り、全文は人を押したときの詳細で読む */
const NOTE_MAX_CHARS = 10;
const FAR_FONT = 11;
const FAR_NAME_CHARS = 8;
/** 札と札・札と言葉の間 */
const GAP = 5;
/** 図を欄より大きくするときの伸ばし方。少しなら縦横とも、足りなければ縦だけ、それでも足りなければ両方 */
const GROW = { step: 1.12, slight: 1.3, tall: 2.5, max: 4 } as const;
/** 言葉を置いてみる場所（線の見えている部分の、中心からの割合）。真ん中の少し外から試す */
const LABEL_AT = [0.55, 0.65, 0.45, 0.75, 0.35, 0.85, 0.25] as const;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Sized {
  node: RelationNode;
  nameLines: string[];
  note: string;
  width: number;
  height: number;
  font: number;
  noteFont: number;
}

interface Placement {
  cards: StarCard[];
  lines: StarLine[];
  /** 札の重なり・札を横切る線・置けない言葉。0 ならきれいに収まっている */
  cost: number;
  omitted: number;
}

export function layoutStar(graph: RelationGraph, centerId: string, options: StarOptions): StarLayout {
  const center = graph.nodes.find((node) => node.id === centerId);
  const width = Math.max(240, options.width);
  if (!center) {
    return { width, height: options.height, cards: [], lines: [], hiddenFar: [], moreAt: null, omittedLabels: 0 };
  }
  const near = neighboursOf(graph, centerId);
  const nearIds = new Set(near.map((entry) => entry.node.id));
  const others = graph.nodes.filter((node) => node.id !== centerId && !nearIds.has(node.id));
  const farOf = (paneWidth: number) => placeFar(options.far ? others : [], paneWidth);

  let far = farOf(width);
  const maxFont = options.maxFont ?? STAR_FONT.max;
  let paneWidth = width;
  let paneHeight = Math.max(200, options.height);
  let best: Placement | null = null;
  for (let font = maxFont; font >= STAR_FONT.min && best?.cost !== 0; font--) {
    const next = arrange(center, near, paneWidth, paneHeight - far.height, font);
    if (!best || next.cost < best.cost) best = next;
  }
  const sizes: Array<[number, number]> = [];
  for (let grow = GROW.step; grow <= GROW.slight; grow *= GROW.step) sizes.push([grow, grow]);
  for (let grow = GROW.step; grow <= GROW.tall; grow *= GROW.step) sizes.push([1, grow]);
  for (let grow = GROW.slight; grow <= GROW.max; grow *= GROW.step) sizes.push([grow, Math.max(grow, 1.6)]);
  for (const [wide, tall] of sizes) {
    if (best?.cost === 0) break;
    const grownWidth = width * wide;
    const grownHeight = Math.max(200, options.height) * tall;
    const grownFar = farOf(grownWidth);
    const next = arrange(center, near, grownWidth, grownHeight - grownFar.height, Math.min(maxFont, STAR_FONT.min + 1));
    if (!best || next.cost < best.cost) {
      best = next;
      far = grownFar;
      paneWidth = grownWidth;
      paneHeight = grownHeight;
    }
  }
  const placed = best ?? { cards: [], lines: [], cost: 0, omitted: 0 };
  const top = paneHeight - far.height;
  return {
    width: paneWidth,
    height: paneHeight,
    cards: [...placed.cards, ...far.cards.map((card) => ({ ...card, y: card.y + top }))],
    lines: placed.lines,
    hiddenFar: far.hidden,
    moreAt: far.more && { ...far.more, y: far.more.y + top },
    omittedLabels: placed.omitted,
  };
}

interface Neighbour {
  node: RelationNode;
  kind: RelationKind;
  text: string;
}

/** つながりのある人。同じ種類の人を隣り合わせにし、その中は登場の多い順にする */
export function neighboursOf(graph: RelationGraph, centerId: string): Neighbour[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const order = RELATION_KINDS.map((entry) => entry.kind);
  const found: Neighbour[] = [];
  for (const edge of graph.edges) {
    if (edge.a !== centerId && edge.b !== centerId) continue;
    const node = byId.get(edge.a === centerId ? edge.b : edge.a);
    if (!node || node.id === centerId) continue;
    const word = lineWord(edge, centerId, (id) => byId.get(id)?.gender ?? null);
    found.push({ node, kind: word?.kind ?? "other", text: word?.text ?? "" });
  }
  return found.sort(
    (a, b) =>
      order.indexOf(a.kind) - order.indexOf(b.kind) ||
      b.node.chapterCount - a.node.chapterCount ||
      a.node.name.localeCompare(b.node.name, "ja") ||
      (a.node.id < b.node.id ? -1 : 1)
  );
}

function arrange(
  center: RelationNode,
  near: readonly Neighbour[],
  width: number,
  height: number,
  font: number
): Placement {
  const middle = sizeOf(center, font * 1.2);
  const sized = near.map((entry) => sizeOf(entry.node, font));
  let best: Placement | null = null;
  // 環の数と、並べ始める向きを変えて試す。人数が多いと1つの環では札が重なる
  for (let rings = 1; rings <= 4; rings++) {
    for (const turn of [0.5, 0, 0.25]) {
      for (const inner of rings === 1 ? [1] : [0.62, 0.52, 0.72, 0.45]) {
        const next = tryRings(middle, sized, near, width, height, font, rings, turn, inner);
        if (!best || next.cost < best.cost) best = next;
        if (best.cost === 0) return best;
      }
    }
    if (near.length <= rings) break;
  }
  return best ?? { cards: [], lines: [], cost: 0, omitted: 0 };
}

function tryRings(
  middle: Sized,
  sized: readonly Sized[],
  near: readonly Neighbour[],
  width: number,
  height: number,
  font: number,
  rings: number,
  turn: number,
  inner: number
): Placement {
  const cx = width / 2;
  const cy = height / 2;
  const cards: StarCard[] = [cardAt(middle, "center", cx, cy)];
  sized.forEach((item, index) => {
    const angle = -Math.PI + ((index + turn) * 2 * Math.PI) / sized.length;
    const ring = index % rings;
    const scale = rings === 1 ? 1 : 1 - ((1 - inner) * ring) / (rings - 1);
    const rx = Math.max(0, cx - item.width / 2 - GAP) * scale;
    const ry = Math.max(0, cy - item.height / 2 - GAP) * scale;
    cards.push(cardAt(item, "near", cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry));
  });

  const boxes = cards.map((card) => boxOf(card, GAP / 2));
  let cost = 0;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j])) cost += 100;
  }

  const lines: StarLine[] = [];
  const labels: Box[] = [];
  let omitted = 0;
  const from = { x: cx, y: cy };
  near.forEach((entry, index) => {
    const card = cards[index + 1];
    const to = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
    boxes.forEach((box, at) => {
      if (at !== 0 && at !== index + 1 && crosses(from, to, box)) cost += 10;
    });
    let label: StarLine["label"] = null;
    if (entry.text !== "") {
      const size = Math.max(10, Math.round(font * 0.8));
      const labelWidth = estimateTextWidth(entry.text, size) + size;
      const labelHeight = size * 1.5;
      const start = leaveAt(from, to, cards[0]);
      const end = 1 - leaveAt(to, from, card);
      for (const part of LABEL_AT) {
        const at = start + (end - start) * part;
        const x = from.x + (to.x - from.x) * at - labelWidth / 2;
        const y = from.y + (to.y - from.y) * at - labelHeight / 2;
        const box = { left: x - 1, top: y - 1, right: x + labelWidth + 1, bottom: y + labelHeight + 1 };
        if (boxes.some((other) => overlaps(box, other)) || labels.some((other) => overlaps(box, other))) continue;
        labels.push(box);
        label = { text: entry.text, x, y, width: labelWidth, height: labelHeight, fontSize: size, at };
        break;
      }
      if (!label) {
        omitted++;
        cost += 1;
      }
    }
    lines.push({ id: entry.node.id, from, to, kind: entry.kind, label });
  });
  return { cards, lines, cost, omitted };
}

/** from から to へ向かう線が、from の札から出る所（0〜1） */
function leaveAt(from: TilePoint, to: TilePoint, card: StarCard): number {
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  return Math.min(1, dx === 0 ? 1 : card.width / 2 / dx, dy === 0 ? 1 : card.height / 2 / dy);
}

function sizeOf(node: RelationNode, fontSize: number): Sized {
  const font = Math.round(fontSize);
  const noteFont = Math.max(9, Math.round(font * 0.75));
  const nameLines = foldName(node.name);
  const note = clip(node.who ?? "", NOTE_MAX_CHARS);
  const inner = Math.max(
    font * 2,
    ...nameLines.map((line) => estimateTextWidth(line, font)),
    estimateTextWidth(note, noteFont)
  );
  return {
    node,
    nameLines,
    note,
    font,
    noteFont,
    width: Math.ceil(inner + font),
    height: Math.ceil(nameLines.length * font * 1.3 + (note ? noteFont * 1.4 : 0) + font * 0.6),
  };
}

function cardAt(item: Sized, role: StarRole, x: number, y: number): StarCard {
  return {
    id: item.node.id,
    role,
    x: x - item.width / 2,
    y: y - item.height / 2,
    width: item.width,
    height: item.height,
    nameLines: item.nameLines,
    note: item.note,
    fontSize: item.font,
    noteFontSize: item.noteFont,
  };
}

/** つながりの無い人の列。登場の多い人から並べ、段の上限を超えた人は「ほか N人」にまとめる */
function placeFar(
  nodes: readonly RelationNode[],
  width: number
): { cards: StarCard[]; hidden: string[]; more: StarLayout["moreAt"]; height: number } {
  if (nodes.length === 0) return { cards: [], hidden: [], more: null, height: 0 };
  const height = FAR_FONT * 1.9;
  const step = height + 6;
  const ordered = [...nodes].sort(
    (a, b) => b.chapterCount - a.chapterCount || a.name.localeCompare(b.name, "ja") || (a.id < b.id ? -1 : 1)
  );
  const moreWidth = estimateTextWidth(`ほか${nodes.length}人`, FAR_FONT) + FAR_FONT;
  const cards: StarCard[] = [];
  let row = 0;
  let x = 8;
  let at = 0;
  for (; at < ordered.length; at++) {
    const node = ordered[at];
    const name = clip(node.name, FAR_NAME_CHARS);
    const cardWidth = estimateTextWidth(name, FAR_FONT) + FAR_FONT;
    const last = row === FAR_ROWS_MAX - 1;
    const reserve = last && at < ordered.length - 1 ? moreWidth + 6 : 0;
    if (x + cardWidth + reserve > width - 8 && x > 8) {
      if (last) break;
      row++;
      x = 8;
      at--;
      continue;
    }
    cards.push({
      id: node.id,
      role: "far",
      x,
      y: 6 + row * step,
      width: cardWidth,
      height,
      nameLines: [name],
      note: "",
      fontSize: FAR_FONT,
      noteFontSize: FAR_FONT,
    });
    x += cardWidth + 6;
  }
  const hidden = ordered.slice(at).map((node) => node.id);
  return {
    cards,
    hidden,
    more: hidden.length > 0 ? { x, y: 6 + row * step, width: moreWidth, height, fontSize: FAR_FONT } : null,
    height: 12 + (row + 1) * step,
  };
}

function clip(text: string, max: number): string {
  const chars = [...text.trim()];
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

function boxOf(card: StarCard, margin: number): Box {
  return {
    left: card.x - margin,
    top: card.y - margin,
    right: card.x + card.width + margin,
    bottom: card.y + card.height + margin,
  };
}

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

import { isUnresolvedId, type RelationGraph, type RelationNode } from "./relationGraph";
import { layoutStar, type StarRole } from "./relationGraphStar";
import {
  fitCardNote,
  frameTitleFont,
  layoutTiles,
  NO_AFFILIATION_TITLE,
  type TilePoint,
} from "./relationGraphTiles";
import { relationKind, type RelationKind } from "./relationLine";

/**
 * 相関図の1枚を、描くだけの形にしたもの（設計書6.38.2・6.38.3）。
 *
 * 全体の図（所属の枠）と、1人が中心の図を同じ形にそろえる。画面と印刷は、これをそのまま描く。
 */
export interface GraphScene {
  mode: "all" | "ego";
  width: number;
  height: number;
  frames: SceneFrame[];
  cards: SceneCard[];
  lines: SceneLine[];
  /** 退いた人のうち、列に入りきらなかった人をまとめた「ほか N人」 */
  more: { x: number; y: number; width: number; height: number; fontSize: number; count: number } | null;
  /** 言葉を置けなかった線の数 */
  omittedLabels: number;
}

export interface SceneFrame {
  /** 枠の幅に収めた名前 */
  title: string;
  fullTitle: string;
  x: number;
  y: number;
  width: number;
  height: number;
  titleHeight: number;
  fontSize: number;
}

export interface SceneCard {
  id: string;
  role: StarRole;
  x: number;
  y: number;
  width: number;
  height: number;
  nameLines: string[];
  note: string;
  fontSize: number;
  noteFontSize: number;
  /** 枠線の太さ（登場の多さ）。中心の図では使わない */
  weight: 1 | 2 | 3;
  provisional: boolean;
}

export interface SceneLine {
  a: string;
  b: string;
  kind: RelationKind;
  /** 名札を避けて通る道。中心の図では、札の真ん中どうし */
  points: TilePoint[];
  label: { text: string; at: number; width: number; height: number; fontSize: number } | null;
}

export interface SceneSize {
  width: number;
  height: number;
}

/** 全体の図。線は、画面では人にマウスを載せたときだけ出し、印刷では出さない */
export function wholeScene(graph: RelationGraph, size: SceneSize): GraphScene {
  const tiles = layoutTiles(graph, size);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const kinds = new Map(
    graph.edges.map((edge) => [
      `${edge.a}\n${edge.b}`,
      relationKind(edge.labels.find((label) => label.kind === "relation")?.text ?? ""),
    ])
  );
  return {
    mode: "all",
    width: tiles.width,
    height: tiles.height,
    frames: tiles.frames.map((frame) => ({
      title: fitCardNote(frame.affiliation ?? NO_AFFILIATION_TITLE, { width: frame.width - 8 }, frameTitleFont(frame)),
      fullTitle: frame.affiliation ?? NO_AFFILIATION_TITLE,
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      titleHeight: frame.titleHeight,
      fontSize: frameTitleFont(frame),
    })),
    cards: tiles.cards.map((card) => ({
      id: card.id,
      role: "near" as const,
      x: card.x,
      y: card.y,
      width: card.width,
      height: card.height,
      nameLines: card.nameLines,
      note: noteOf(byId.get(card.id), card.width, tiles.noteFontSize),
      fontSize: tiles.fontSize,
      noteFontSize: tiles.noteFontSize,
      weight: card.weight,
      provisional: isUnresolvedId(card.id),
    })),
    lines: tiles.edges.map((edge) => ({
      a: edge.a,
      b: edge.b,
      kind: kinds.get(`${edge.a}\n${edge.b}`) ?? "other",
      points: edge.points,
      label: null,
    })),
    more: null,
    omittedLabels: 0,
  };
}

function noteOf(node: RelationNode | undefined, width: number, fontSize: number): string {
  return node?.who ? fitCardNote(node.who, { width }, fontSize) : "";
}

export function starScene(
  graph: RelationGraph,
  centerId: string,
  size: SceneSize,
  options: { far?: boolean; maxFont?: number } = {}
): GraphScene {
  const star = layoutStar(graph, centerId, { ...size, far: options.far ?? true, maxFont: options.maxFont });
  return {
    mode: "ego",
    width: star.width,
    height: star.height,
    frames: [],
    cards: star.cards.map((card) => ({ ...card, weight: 1 as const, provisional: isUnresolvedId(card.id) })),
    lines: star.lines.map((line) => ({
      a: centerId,
      b: line.id,
      kind: line.kind,
      points: [line.from, line.to],
      label: line.label && {
        text: line.label.text,
        at: line.label.at,
        width: line.label.width,
        height: line.label.height,
        fontSize: line.label.fontSize,
      },
    })),
    more: star.moreAt && { ...star.moreAt, count: star.hiddenFar.length },
    omittedLabels: star.omittedLabels,
  };
}

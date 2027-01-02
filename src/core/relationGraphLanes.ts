import type { TilePoint } from "./relationGraphTiles";

/**
 * 同じ人から出る線どうしが、同じ所を通って重ならないようにずらす（受付 T0134。設計書6.38.2）。
 *
 * 線の道は1本ずつ別々に決めるので、同じ段の2人へ向かう線は、どちらも間の名札の同じ角を伝い、片方の色が
 * もう片方に隠れた。図に一度に出る線は1人ぶん（マウスを載せた人）だけなので、比べるのも端の人が同じ線どうしでよい。
 */

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 名札の角。`right`・`bottom` は、名札のどちら側か */
export interface LaneCorner {
  card: Box;
  right: boolean;
  bottom: boolean;
}

export interface LaneEdge {
  a: string;
  b: string;
  /** 途中で伝う角（無ければまっすぐ） */
  corners: readonly LaneCorner[];
}

export interface LaneRules {
  /** 名札から角までの離れ（ずらす前） */
  clearance: number;
  /** 途中の点を渡すと、両端を名札の縁に付けた道を返す */
  ends(edge: LaneEdge, middle: readonly TilePoint[]): TilePoint[];
  /** その道が、2人のほかの名札と枠の名前に掛からないか */
  isClear(edge: LaneEdge, points: readonly TilePoint[]): boolean;
  /** その人の名札 */
  boxOf(id: string): Box | undefined;
}

/** これより近ければ、1本に見える（線の太さは2） */
const TOUCHING = 2.6;
/**
 * 名札の縁から線までの離れ。先にあるものほど選びたい。縁のすぐ脇を通ると名札の枠と見分けにくいので、
 * 空いていれば 12 離す。狭い所では縁へ寄り、並べきれなければ外へ 3.5 ずつ広げる
 */
const DISTANCES = [12, 8.5, 15.5, 5, 3, 19, 22.5, 26, 29.5, 33];
/** 重なりの残った線を置き直す回数 */
const RETRIES = 3;
/** これより短い重なりは、線が集まる所の見た目として残す */
const ALLOWED = 8;
/** 同じ人の名札のそばでは、線が1点から広がるので重なってよい */
const FAN_OUT = 16;

/** 角を、名札の外へ distance だけ離した点 */
function pointAt(corner: LaneCorner, distance: number): TilePoint {
  const { card } = corner;
  return {
    x: corner.right ? card.right + distance : card.left - distance,
    y: corner.bottom ? card.bottom + distance : card.top - distance,
  };
}

/** 渡した順の道を返す。ずらす先が無い線は、元の道のまま */
export function spreadLanes(edges: readonly LaneEdge[], rules: LaneRules): TilePoint[][] {
  const placed = new Map<string, TilePoint[][]>();
  const result: TilePoint[][] = new Array<TilePoint[]>(edges.length);
  const overlapOf = (edge: LaneEdge, points: readonly TilePoint[], limit: number): number => {
    let total = 0;
    for (const id of [edge.a, edge.b]) {
      const near = rules.boxOf(id);
      for (const other of placed.get(id) ?? []) {
        total += sharedLength(points, other, near && grow(near, FAN_OUT));
        if (total >= limit) return total;
      }
    }
    return total;
  };
  const choose = (edge: LaneEdge): TilePoint[] => {
    const through = (corners: readonly LaneCorner[], distance: number): TilePoint[] =>
      rules.ends(edge, corners.map((corner) => pointAt(corner, distance)));
    if (edge.corners.length === 0) return through([], 0);
    let best = through(edge.corners, rules.clearance);
    const plainLength = lengthOf(best);
    let least = Infinity;
    const sides = [
      edge.corners,
      // 名札の反対側を回る道。間が狭くて並べきれないときに使う
      edge.corners.map((corner) => ({ ...corner, bottom: !corner.bottom })),
      edge.corners.map((corner) => ({ ...corner, right: !corner.right })),
    ];
    for (const distance of DISTANCES) {
      for (const side of sides) {
        const points = through(side, distance);
        // 遠回りになる分は、重なりと同じに数える（離した分は数えない）
        const detour = Math.max(0, lengthOf(points) - plainLength - distance * 2);
        if (detour >= least || !rules.isClear(edge, points)) continue;
        const cost = detour + overlapOf(edge, points, least - detour);
        if (cost < least) {
          best = points;
          least = cost;
        }
      }
      if (least <= ALLOWED) break;
    }
    return best;
  };
  // まっすぐな線はずらせないので先に置く。あとは渡された順（同じ材料なら、いつも同じ図になる）
  const order = edges.map((_, index) => index).sort((i, j) => Number(edges[i].corners.length > 0) - Number(edges[j].corners.length > 0) || i - j);
  const put = (index: number): void => {
    const points = choose(edges[index]);
    result[index] = points;
    for (const id of [edges[index].a, edges[index].b]) placed.set(id, [...(placed.get(id) ?? []), points]);
  };
  const take = (index: number): void => {
    for (const id of [edges[index].a, edges[index].b]) {
      placed.set(id, (placed.get(id) ?? []).filter((points) => points !== result[index]));
    }
  };
  for (const index of order) put(index);
  // 先に置いた線が、あとの線の通れる所を塞いでいることがある。全部を見たうえで置き直す
  for (let retry = 0; retry < RETRIES; retry++) {
    let moved = false;
    for (const index of order) {
      if (edges[index].corners.length === 0) continue;
      const before = result[index];
      take(index);
      if (overlapOf(edges[index], before, Infinity) <= ALLOWED) {
        for (const id of [edges[index].a, edges[index].b]) placed.set(id, [...(placed.get(id) ?? []), before]);
        continue;
      }
      put(index);
      if (lengthOf(result[index]) !== lengthOf(before)) moved = true;
    }
    if (!moved) break;
  }
  return result;
}

function grow(box: Box, by: number): Box {
  return { left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by };
}

function lengthOf(points: readonly TilePoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return total;
}

/** 2本の道が1本に見える長さ。`except` の中は数えない */
export function sharedLength(one: readonly TilePoint[], other: readonly TilePoint[], except?: Box): number {
  let total = 0;
  for (let i = 1; i < one.length; i++) {
    for (let j = 1; j < other.length; j++) total += sharedBySegments(one[i - 1], one[i], other[j - 1], other[j], except);
  }
  return total;
}

type Span = readonly [number, number];

function sharedBySegments(a: TilePoint, b: TilePoint, c: TilePoint, d: TilePoint, except: Box | undefined): number {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return 0;
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  // c・d を、a から b への向きに沿った長さ（t）と、そこからの離れ（n）で表す
  const t0 = (c.x - a.x) * ux + (c.y - a.y) * uy;
  const t1 = (d.x - a.x) * ux + (d.y - a.y) * uy;
  const n0 = (c.y - a.y) * ux - (c.x - a.x) * uy;
  const n1 = (d.y - a.y) * ux - (d.x - a.x) * uy;
  if (t0 === t1 || Math.min(n0, n1) > TOUCHING || Math.max(n0, n1) < -TOUCHING) return 0;
  let span: Span = [Math.max(0, Math.min(t0, t1)), Math.min(length, Math.max(t0, t1))];
  const slope = (n1 - n0) / (t1 - t0);
  if (slope !== 0) {
    const atLow = t0 + (-TOUCHING - n0) / slope;
    const atHigh = t0 + (TOUCHING - n0) / slope;
    span = [Math.max(span[0], Math.min(atLow, atHigh)), Math.min(span[1], Math.max(atLow, atHigh))];
  }
  if (span[1] <= span[0]) return 0;
  return span[1] - span[0] - (except ? insideLength(a, ux, uy, span, except) : 0);
}

/** a から向き (ux, uy) へ進む線のうち、span の中で四角に入っている長さ */
function insideLength(a: TilePoint, ux: number, uy: number, span: Span, box: Box): number {
  let [low, high] = span;
  for (const [start, step, least, most] of [
    [a.x, ux, box.left, box.right],
    [a.y, uy, box.top, box.bottom],
  ] as const) {
    if (step === 0) {
      if (start < least || start > most) return 0;
      continue;
    }
    const first = (least - start) / step;
    const second = (most - start) / step;
    low = Math.max(low, Math.min(first, second));
    high = Math.min(high, Math.max(first, second));
  }
  return Math.max(0, high - low);
}

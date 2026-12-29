import {
  LOCATION_PLACEMENT_KINDS,
  type Location,
  type LocationPlacementKind,
  type LocationRelation,
} from "../models/location";
import { buildLocationResolver, regionStatement } from "./locationConsistency";

/**
 * 場所を「外の図」と「建物の中の図」に分ける（設計書6.93.11。作者の答え 2026-12-29、D0151・D0165）。
 *
 * - **作者が決めたもの（`placement`）が先。** 無ければ、名前・地域・「〜の中」だけから見立てる
 * - **見立ては保存しない。** 毎回計算し、画面では「まだ確かめていない」と分かる形で見せる。
 *   保存すると、見立ての表を直しても前の答えが残り、作者が決めたものとも見分けにくくなる
 * - どの建物の中かは、今ある「〜の中」と地域をたどる（新しい欄を作らない）
 * - 学校や屋敷のように敷地と建物を兼ねる場所は1つの建物として扱い、その中にある別の建物
 *   （体育館など）は、敷地として中の図の横に並べる
 *
 * AI は使わない。VS Code にも依存しない。
 */

export interface PlacedLocation {
  id: string;
  name: string;
  /** どこに置くか。null は決め手が無い（外の図に出す） */
  kind: LocationPlacementKind | null;
  /** 本文の言い方のままの階。分からなければ null */
  floor: string | null;
  /** 中か敷地のとき、どの建物か。分からなければ null */
  building: string | null;
  /** 名前と関係から見立てただけで、作者は決めていない */
  guessed: boolean;
}

export interface BuildingFloor {
  /** 「三階」「屋上」など。階が分からない段は null */
  label: string | null;
  /** 「三階」という場所の資料があれば、その場所 */
  locationId: string | null;
  rooms: PlacedLocation[];
}

export interface BuildingInterior {
  id: string;
  name: string;
  /** 上の階から。階が分からない段は最後 */
  floors: BuildingFloor[];
  /** 敷地の中で、建物の外 */
  grounds: PlacedLocation[];
}

export interface LocationArrangement {
  /** 台帳の順 */
  places: PlacedLocation[];
  buildings: BuildingInterior[];
  /** 建物の中か敷地だが、どの建物か分からない */
  homeless: PlacedLocation[];
  /** 図に出さないと決めた場所 */
  omitted: PlacedLocation[];
}

/* ── 名前からの見立て ─────────────────────────────── */

/** 名前の終わりの言葉。上から順に見る（「地下室」は「室」、「体育倉庫」は「倉庫」より先に） */
const NAME_ENDINGS: ReadonlyArray<{ kind: LocationPlacementKind; words: readonly string[] }> = [
  {
    kind: "grounds",
    words: [
      "門", "庭", "校庭", "庭園", "グラウンド", "運動場", "体育倉庫", "駐車場", "駐輪場", "花壇", "校舎裏",
      "玄関先", "玄関前", "門前", "敷地",
    ],
  },
  {
    kind: "inside",
    words: [
      "教室", "廊下", "階段", "踊り場", "玄関", "部屋", "室", "居間", "広間", "客間", "応接間", "土間", "大広間",
      "台所", "厨房", "キッチン", "リビング", "ダイニング", "寝室", "書斎", "トイレ", "便所", "風呂", "風呂場",
      "浴場", "脱衣所", "ロビー", "ベランダ", "バルコニー", "屋根裏", "牢", "地下牢", "昇降口", "下駄箱",
      "エレベーター", "受付", "控えの間", "謁見の間", "玉座の間", "ホール", "調理場", "一室",
    ],
  },
  {
    kind: "building",
    words: [
      "学校", "小学校", "中学校", "高校", "大学", "学園", "学院", "校舎", "病院", "医院", "屋敷", "館", "城", "城館", "塔",
      "駅", "店", "宿", "宿屋", "寺", "神社", "教会", "神殿", "聖堂", "家", "実家", "自宅", "宅", "邸", "ビル",
      "マンション", "アパート", "寮", "倉庫", "工房", "酒場", "ホテル", "旅館", "役所", "役場", "警察署", "砦", "要塞",
      "小屋", "工場", "スーパー", "コンビニ", "宮", "宮殿", "王宮", "皇宮", "院", "ギルド", "支部", "郵便局", "施設",
      "ステーション", "劇場", "闘技場",
    ],
  },
  { kind: "terrain", words: ["川", "山", "山脈", "海", "湖", "森", "林", "坂", "丘", "谷", "峠", "池", "沼", "街道", "砂漠", "草原", "平原", "海岸", "泉", "沢", "滝", "洞窟", "道", "草むら", "稜線", "浜"] },
  { kind: "area", words: ["町", "村", "街", "市", "都", "国", "県", "区", "公園", "広場", "大陸", "島", "通り", "市場", "領", "領内", "港", "の外", "側"] },
];

function guessKind(name: string): LocationPlacementKind | null {
  let best: { kind: LocationPlacementKind; length: number } | null = null;
  for (const { kind, words } of NAME_ENDINGS) {
    for (const word of words) {
      // いちばん長く当たった言葉を採る（「体育倉庫」は敷地、「倉庫」は建物）
      if (name.endsWith(word) && (!best || word.length > best.length)) best = { kind, length: word.length };
    }
  }
  return best?.kind ?? null;
}

const FLOOR = /地下[0-9０-９一二三四五六七八九十]*階|[0-9０-９一二三四五六七八九十]+階(?!段)|最上階|屋上|地下(?!室|牢|道|街|鉄|水)/u;

/** 名前の中の階の言い方（「三階の教室」→「三階」）。無ければ null */
export function floorInName(name: string): string | null {
  return FLOOR.exec(name)?.[0] ?? null;
}

/** 階の並べ順（大きいほど上）。読めなければ null */
export function floorOrder(label: string): number | null {
  const text = label.normalize("NFKC").trim();
  if (text === "屋上") return 1001;
  if (text === "最上階") return 1000;
  if (text === "地下") return -1;
  const matched = /^(地下)?([0-9]+|[一二三四五六七八九十]+)階$/u.exec(text);
  if (!matched) return null;
  const value = /^[0-9]/u.test(matched[2]) ? Number(matched[2]) : kanjiNumber(matched[2]);
  if (value === null) return null;
  return matched[1] ? -value : value;
}

function kanjiNumber(text: string): number | null {
  const digits = "一二三四五六七八九";
  const matched = /^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/u.exec(text);
  if (!matched) return null;
  const digit = (char: string | undefined): number => (char ? digits.indexOf(char) + 1 : 0);
  if (!matched[2]) return matched[3] ? null : digit(matched[1]);
  return (digit(matched[1]) || 1) * 10 + digit(matched[3]);
}

/* ── 組み立て ─────────────────────────────────────── */

/**
 * その場所が入っている場所（近い順の候補）。作者が決めた「〜の中」、本文の「〜の中」、地域の順。
 * どれも無ければ、名前の頭にある場所（「商館の一室」→「商館」）
 */
function parentsOf(
  location: Location,
  resolver: ReturnType<typeof buildLocationResolver>,
  locations: readonly Location[]
): string[] {
  const latest = (relation: LocationRelation): number => Math.max(-1, ...relation.chapters);
  const withins = (location.relations ?? [])
    .map((relation, index) => ({ relation, index }))
    .filter((entry) => entry.relation.kind === "within")
    .sort(
      (a, b) =>
        Number(b.relation.authorLocked) - Number(a.relation.authorLocked) ||
        latest(b.relation) - latest(a.relation) ||
        b.index - a.index
    )
    .map((entry) => resolver.resolve(entry.relation.target, entry.relation.targetId));
  const region = regionStatement(location, resolver)?.targetKey ?? null;
  const stated = [...new Set([...withins, region])].filter(
    (id): id is string => id !== null && id !== location.id
  );
  if (stated.length > 0) return stated;
  const named = locations
    .filter((other) => other.id !== location.id && other.name.trim() && location.name.startsWith(`${other.name.trim()}の`))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return named ? [named.id] : [];
}

export function arrangeLocations(locations: readonly Location[]): LocationArrangement {
  const resolver = buildLocationResolver(locations);
  const byId = new Map(locations.map((location) => [location.id, location]));
  const parents = new Map(locations.map((location) => [location.id, parentsOf(location, resolver, locations)]));

  const decided = (location: Location): LocationPlacementKind | null => {
    const kind = location.placement?.kind;
    return LOCATION_PLACEMENT_KINDS.find((known) => known === kind) ?? null;
  };
  /** 階だけの場所（「三階」）か */
  const isFloor = (location: Location): boolean => floorInName(location.name) === location.name.trim();
  const own = new Map<string, LocationPlacementKind | null>(
    locations.map((location) => [
      location.id,
      decided(location) ?? (floorInName(location.name) ? "inside" : guessKind(location.name)),
    ])
  );
  const indoors = (kind: LocationPlacementKind | null | undefined): boolean =>
    kind === "inside" || kind === "grounds";

  /**
   * その場所が入っている場所を1つ選ぶ。「港町の中」と「宿屋の中」の両方があれば、建物につながるほう
   * （建物・部屋・敷地）を採る。町のほうを採ると、部屋がどの建物の物か分からなくなる
   */
  const parentOf = (id: string): string | undefined => {
    const all = parents.get(id) ?? [];
    return all.find((parent) => own.get(parent) === "building" || indoors(own.get(parent))) ?? all[0];
  };

  // 種類の決め手が無い場所でも、中に部屋や敷地があるなら建物とみなす
  for (const location of locations) {
    if (!indoors(own.get(location.id))) continue;
    const parent = parentOf(location.id);
    if (parent && own.get(parent) === null) own.set(parent, "building");
  }

  /** 近い順にたどって、最初に当たる「部屋でも敷地でもない場所」 */
  const containerOf = (id: string): { container: string | null; floor: string | null } => {
    const seen = new Set([id]);
    let floor: string | null = null;
    let current = parentOf(id);
    while (current && !seen.has(current)) {
      seen.add(current);
      if (!indoors(own.get(current))) return { container: current, floor };
      const location = byId.get(current)!;
      floor ??= location.placement?.floor ?? floorInName(location.name);
      current = parentOf(current);
    }
    return { container: null, floor };
  };

  const floorOf = (location: Location, byAuthor: boolean, inherited: string | null): string | null => {
    // 「三階」という場所は、どの段へ落としても三階の段になる。ただの部屋にすると、三階の段が作れない
    if (isFloor(location)) return floorInName(location.name);
    // 作者が決めた場所では、階が空なのも作者の答え（「階が不明」へ置いた）
    if (byAuthor) return location.placement?.floor ?? null;
    return floorInName(location.name) ?? inherited;
  };

  const places = locations.map((location): PlacedLocation => {
    const authorKind = decided(location);
    let kind = own.get(location.id) ?? null;
    let building: string | null = null;
    let inherited: string | null = null;
    if (kind !== "none" && kind !== "terrain" && kind !== "area") {
      const found = containerOf(location.id);
      const inBuilding = found.container !== null && own.get(found.container) === "building";
      if (indoors(kind)) {
        if (inBuilding) building = found.container;
        // 町の門・港の倉庫番の小屋のように、建物でない場所の中にある物は外の図に置く
        else if (found.container !== null && authorKind === null) kind = "area";
        inherited = found.floor;
      } else if (inBuilding && authorKind === null) {
        // 学校の中の体育館は敷地の側へ。種類の決め手が無いものは部屋とみなす
        kind = kind === "building" ? "grounds" : "inside";
        building = found.container;
        inherited = found.floor;
      }
    }
    return {
      id: location.id,
      name: location.name,
      kind,
      floor: kind === "inside" ? floorOf(location, authorKind !== null, inherited) : null,
      building,
      guessed: authorKind === null,
    };
  });

  const buildings = places
    .filter((place) => place.kind === "building")
    .map((place): BuildingInterior => {
      const inside = places.filter((other) => other.building === place.id);
      return {
        id: place.id,
        name: place.name,
        floors: floorsOf(inside.filter((other) => other.kind === "inside"), (id) => isFloor(byId.get(id)!)),
        grounds: inside.filter((other) => other.kind === "grounds"),
      };
    });
  return {
    places,
    buildings,
    homeless: places.filter((place) => indoors(place.kind) && place.building === null),
    omitted: places.filter((place) => place.kind === "none"),
  };
}

function floorsOf(rooms: readonly PlacedLocation[], isFloor: (id: string) => boolean): BuildingFloor[] {
  const floors = new Map<string, BuildingFloor & { order: number }>();
  let unknown: BuildingFloor | null = null;
  for (const room of rooms) {
    if (room.floor === null) {
      unknown ??= { label: null, locationId: null, rooms: [] };
      unknown.rooms.push(room);
      continue;
    }
    // 「三階」と「3階」は同じ段。数に直せない言い方は、言葉ごとに1段
    const order = floorOrder(room.floor);
    const key = order === null ? room.floor : String(order);
    const floor = floors.get(key) ?? { label: room.floor, locationId: null, rooms: [], order: order ?? 0.5 };
    floors.set(key, floor);
    if (isFloor(room.id) && floor.locationId === null) floor.locationId = room.id;
    else floor.rooms.push(room);
  }
  return [
    ...[...floors.values()]
      .sort((a, b) => b.order - a.order)
      .map(({ label, locationId, rooms: inFloor }) => ({ label, locationId, rooms: inFloor })),
    ...(unknown ? [unknown] : []),
  ];
}

/** 外の図に出さない場所（建物の中・敷地・図に出さない物） */
export function hiddenFromOutside(arrangement: LocationArrangement): Set<string> {
  return new Set(
    arrangement.places
      .filter((place) => place.kind === "inside" || place.kind === "grounds" || place.kind === "none")
      .map((place) => place.id)
  );
}

/* ── 作者が決める ─────────────────────────────────── */

export interface PlacementDecision {
  kind: LocationPlacementKind;
  floor: string | null;
  /** 中か敷地のとき、どの建物か。null は分からないまま */
  building: string | null;
}

/**
 * 作者の答えを場所の記録へ入れる。変えるのは `placement` と、作者が固定した「〜の中」だけ。
 *
 * 本文から読んだ「〜の中」は消さない（作者が固定したほうが先に効く）。前に作者がここで選んだ
 * 建物は、選び直したものに置き換える。残すと、押すたびに「〜の中」が増える
 */
export function decidePlacement(
  record: Location,
  decision: PlacementDecision,
  locations: readonly Location[]
): Location {
  const indoors = decision.kind === "inside" || decision.kind === "grounds";
  const floor = decision.kind === "inside" ? decision.floor?.trim() || null : null;
  const next: Location = {
    ...record,
    placement: {
      ...record.placement,
      kind: decision.kind,
      floor,
      evidence: null,
      authorLocked: true,
    },
  };
  if (!indoors || !decision.building || decision.building === record.id) return next;
  const before = arrangeLocations(locations);
  const current = arrangeLocations(locations.map((entry) => (entry.id === record.id ? next : entry)))
    .places.find((place) => place.id === record.id)?.building;
  if (current === decision.building) return next;
  const target = locations.find((entry) => entry.id === decision.building);
  if (!target) return next;
  const resolver = buildLocationResolver(locations);
  const buildingIds = new Set(before.buildings.map((building) => building.id));
  const kept = (record.relations ?? []).filter((relation) => {
    if (relation.kind !== "within" || !relation.authorLocked) return true;
    const id = resolver.resolve(relation.target, relation.targetId);
    return id === null || !buildingIds.has(id);
  });
  next.relations = [
    ...kept,
    {
      kind: "within",
      target: target.name,
      targetId: target.id,
      value: null,
      chapters: [],
      evidence: null,
      authorLocked: true,
    },
  ];
  return next;
}

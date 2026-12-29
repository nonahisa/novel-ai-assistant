import { describe, expect, test } from "vitest";
import {
  arrangeLocations,
  decidePlacement,
  floorInName,
  floorOrder,
  hiddenFromOutside,
  type LocationArrangement,
} from "../../../src/core/locationPlacement";
import { buildLocationSketch } from "../../../src/core/locationSketch";
import { emptyLocation, type Location, type LocationRelation } from "../../../src/models/location";

/** 場所を外の図と建物の中の図に分ける（設計書6.93.11） */

let serial = 0;
const place = (name: string, extra: Partial<Location> = {}): Location => ({
  ...emptyLocation(`loc_${String(++serial).padStart(3, "0")}`, name),
  ...extra,
});
const within = (target: string, extra: Partial<LocationRelation> = {}): LocationRelation => ({
  kind: "within",
  target,
  targetId: null,
  value: null,
  chapters: [1],
  evidence: `${target}の中`,
  authorLocked: false,
  ...extra,
});
const author = (kind: string, floor: string | null = null) => ({ kind, floor, evidence: null, authorLocked: true });

const kindOf = (arranged: LocationArrangement, name: string) => arranged.places.find((one) => one.name === name)?.kind;
/** 建物ごとに「階：部屋」と敷地を字にする */
const insideOf = (arranged: LocationArrangement, name: string) => {
  const building = arranged.buildings.find((one) => one.name === name);
  return building && {
    floors: building.floors.map((floor) => `${floor.label ?? "不明"}：${floor.rooms.map((room) => room.name).join("・")}`),
    grounds: building.grounds.map((one) => one.name),
  };
};

describe("名前からの見立て", () => {
  test.each([
    ["病院", "building"],
    ["久山小学校", "building"],
    ["冒険者ギルド", "building"],
    ["体育倉庫", "grounds"],
    ["校門", "grounds"],
    ["地下室", "inside"],
    ["階段", "inside"],
    ["三階", "inside"],
    ["黒い森", "terrain"],
    ["山道", "terrain"],
    ["港町", "area"],
    ["公園", "area"],
    ["帝都の西側", "area"],
    ["鏡", null],
  ])("%s → %s", (name, kind) => {
    const [one] = arrangeLocations([place(name)]).places;
    // 門や庭も、どこの物か分からなければ「どの建物か不明」に並ぶ（外の図には混ぜない）
    expect(one).toMatchObject({ kind, guessed: true });
  });

  test("階の言い方を名前から読む。階段・地下室・地下道は階ではない", () => {
    expect(["三階の教室", "3階", "屋上", "地下一階の倉庫", "地下"].map(floorInName)).toEqual(["三階", "3階", "屋上", "地下一階", "地下"]);
    expect(["階段", "三階段", "地下室", "地下道", "教室"].map(floorInName)).toEqual([null, null, null, null, null]);
  });

  test("階の順は、屋上がいちばん上で、地下は下へ", () => {
    const labels = ["地下二階", "一階", "屋上", "十二階", "地下", "３階", "最上階"];
    expect([...labels].sort((a, b) => floorOrder(b)! - floorOrder(a)!)).toEqual(["屋上", "最上階", "十二階", "３階", "一階", "地下", "地下二階"]);
    expect(floorOrder("中二階あたり")).toBeNull();
  });
});

describe("建物の中", () => {
  test("階ごとの段に分け、「三階」は段の見出し、「3階」は同じ段になる", () => {
    const arranged = arrangeLocations([
      place("学校"),
      place("一階の保健室", { relations: [within("学校")] }),
      place("三階", { relations: [within("学校")] }),
      place("教室", { relations: [within("三階")] }),
      place("3階の図書室", { region: "学校" }),
      place("屋上", { relations: [within("学校")] }),
      place("廊下", { region: "学校" }),
    ]);
    expect(insideOf(arranged, "学校")).toEqual({
      floors: ["屋上：", "三階：教室・3階の図書室", "一階：一階の保健室", "不明：廊下"],
      grounds: [],
    });
    expect(arranged.buildings[0].floors[1].locationId).toBe(arranged.places.find((one) => one.name === "三階")!.id);
    expect(arranged.homeless).toEqual([]);
  });

  test("学校の中の体育館は敷地、町の門は外の図、町の中の屋敷は建物のまま", () => {
    const arranged = arrangeLocations([
      place("港町"),
      place("学校", { region: "港町" }),
      place("体育館", { region: "学校" }),
      place("校庭", { region: "学校" }),
      place("大きな門", { region: "港町" }),
      place("領主の屋敷", { region: "港町" }),
    ]);
    expect(insideOf(arranged, "学校")).toEqual({ floors: [], grounds: ["体育館", "校庭"] });
    expect(kindOf(arranged, "大きな門")).toBe("area");
    expect(kindOf(arranged, "領主の屋敷")).toBe("building");
    expect([...hiddenFromOutside(arranged)]).toHaveLength(2);
  });

  test("種類の分からない場所でも、中に部屋があれば建物、建物の中にあれば部屋とみなす", () => {
    const arranged = arrangeLocations([
      place("黒猫亭"),
      place("二階の客間", { region: "黒猫亭" }),
      place("大鏡", { region: "黒猫亭" }),
    ]);
    expect(insideOf(arranged, "黒猫亭")).toEqual({ floors: ["二階：二階の客間", "不明：大鏡"], grounds: [] });
  });

  test("どの建物か分からない部屋は、外の図にも出さず別に並べる", () => {
    const arranged = arrangeLocations([place("病院"), place("廊下")]);
    expect(arranged.homeless.map((one) => one.name)).toEqual(["廊下"]);
    expect(insideOf(arranged, "病院")).toEqual({ floors: [], grounds: [] });
  });

  test("関係も地域も無ければ、名前の頭にある場所の中とみなす", () => {
    const arranged = arrangeLocations([place("商館"), place("帝都"), place("商館の一室"), place("帝都の門")]);
    expect(insideOf(arranged, "商館")!.floors).toEqual(["不明：商館の一室"]);
    expect(kindOf(arranged, "帝都の門")).toBe("area");
  });

  test("「〜の中」が輪になっていても止まらない", () => {
    const arranged = arrangeLocations([
      place("教室", { relations: [within("廊下")] }),
      place("廊下", { relations: [within("教室")] }),
    ]);
    expect(arranged.homeless).toHaveLength(2);
  });
});

describe("作者の答え", () => {
  test("名前からの見立てより勝ち、階を空にしたのも答えとして残る", () => {
    const arranged = arrangeLocations([
      place("病院"),
      place("三階の庭", { region: "病院", placement: author("inside") }),
      place("鏡", { placement: author("none") }),
      place("森", { placement: author("building") }),
    ]);
    expect(insideOf(arranged, "病院")!.floors).toEqual(["不明：三階の庭"]);
    expect(arranged.omitted.map((one) => one.name)).toEqual(["鏡"]);
    expect(arranged.places.find((one) => one.name === "森")).toMatchObject({ kind: "building", guessed: false });
  });

  test("知らない種類は、まだ分けていない場所として見立てる", () => {
    expect(arrangeLocations([place("森", { placement: author("cloud") })]).places[0]).toMatchObject({ kind: "terrain", guessed: true });
  });

  test("建物を選ぶと固定の「〜の中」が付き、選び直しても増えない。本文から読んだ分は消えない", () => {
    const hospital = place("病院");
    const school = place("学校");
    const corridor = place("廊下", { relations: [within("学校")], authorNotes: "作者のメモ" });
    const all = [hospital, school, corridor];
    const moved = decidePlacement(corridor, { kind: "inside", floor: " 二階 ", building: hospital.id }, all);
    expect(insideOf(arrangeLocations([hospital, school, moved]), "病院")!.floors).toEqual(["二階：廊下"]);
    expect(moved.relations![0]).toEqual(corridor.relations![0]);
    expect(moved.relations).toHaveLength(2);

    // 同じ建物の別の階へ：関係は増えない。学校へ戻す：前に選んだ病院は外れる
    const up = decidePlacement(moved, { kind: "inside", floor: "三階", building: hospital.id }, [hospital, school, moved]);
    expect(up.relations).toEqual(moved.relations);
    const back = decidePlacement(up, { kind: "grounds", floor: "三階", building: school.id }, [hospital, school, up]);
    expect(insideOf(arrangeLocations([hospital, school, back]), "学校")).toEqual({ floors: [], grounds: ["廊下"] });
    expect(back.relations!.filter((one) => one.authorLocked).map((one) => one.target)).toEqual(["学校"]);
    expect(back.placement!.floor).toBeNull();
    // placement と関係のほかは変えない
    const { placement: _p, relations: _r, ...rest } = back;
    const { relations: _before, ...original } = corridor;
    expect(rest).toEqual(original);
  });

  test("建物の分からない「三階」は、どの段へ入れても三階の段になり、部屋をそこへ置ける", () => {
    const school = place("学校");
    const third = place("三階");
    const room = place("教室");
    const all = [school, third, room];
    expect(arrangeLocations(all).homeless.map((one) => one.name)).toEqual(["三階", "教室"]);
    for (const floor of [null, "一階"]) {
      const placed = decidePlacement(third, { kind: "inside", floor, building: school.id }, all);
      const arranged = arrangeLocations([school, placed, room]);
      expect(insideOf(arranged, "学校")!.floors).toEqual(["三階："]);
      expect(arranged.buildings[0].floors[0].locationId).toBe(third.id);
      const moved = decidePlacement(room, { kind: "inside", floor: "三階", building: school.id }, [school, placed, room]);
      expect(insideOf(arrangeLocations([school, placed, moved]), "学校")!.floors).toEqual(["三階：教室"]);
    }
  });

  test("作者が別の所へ固定した「〜の中」（建物でない）は、建物を選んでも消さない", () => {
    const town = place("港町");
    const inn = place("宿屋");
    const room = place("客間", { relations: [within("港町", { authorLocked: true })] });
    const moved = decidePlacement(room, { kind: "inside", floor: null, building: inn.id }, [town, inn, room]);
    expect(moved.relations!.map((one) => one.target)).toEqual(["港町", "宿屋"]);
    expect(arrangeLocations([town, inn, moved]).places[2].building).toBe(inn.id);
  });
});

test("外の図には建物の中の場所を出さず、外と中にまたがる方角は、使えないと知らせる", () => {
  const locations = [
    place("港"),
    place("学校", { relations: [{ ...within("港"), kind: "direction", value: "北", evidence: "港の北" }] }),
    place("教室", { relations: [within("学校"), { ...within("港"), kind: "direction", value: "北", evidence: "港の北" }] }),
  ];
  const sketch = buildLocationSketch(locations, { hidden: hiddenFromOutside(arrangeLocations(locations)) });
  expect([...sketch.points, ...sketch.shelf].map((one) => one.name).sort()).toEqual(["学校", "港"]);
  expect(sketch.unused.map((one) => one.locationId)).toEqual([locations[2].id]);
});

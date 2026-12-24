import { describe, expect, test } from "vitest";
import {
  DUPLICATE_ID_KINDS,
  filesBlockingRepair,
  findDuplicateIds,
  findIdReferences,
  firstMadeMember,
  memberByRecordedName,
  mentionsId,
  nextFreeId,
  parseRepairNote,
  planDuplicateIdRepair,
  resumeNotedRepair,
  type DuplicateIdDecision,
  type DuplicateIdFile,
} from "../../../src/core/duplicateIds";
import { travelDistanceDismissKey } from "../../../src/core/travelCues";
import { emptyAbility, nextAbilityId } from "../../../src/models/ability";
import { emptyCharacter, nextCharacterId } from "../../../src/models/character";
import { emptyForeshadow, nextForeshadowId } from "../../../src/models/foreshadow";
import { emptyLocation, nextLocationId } from "../../../src/models/location";
import { emptyOrganization, nextOrganizationId } from "../../../src/models/organization";
import { emptyWorldItem, nextWorldItemId } from "../../../src/models/world";

function file(path: string, value: unknown): DuplicateIdFile {
  return { path, text: `${JSON.stringify(value, null, 2)}\n` };
}

const KOU = "settings/characters/char_013_甲.json";
const OTSU = "settings/characters/char_013_乙.json";

function pair(): DuplicateIdFile[] {
  return [
    file(KOU, { ...emptyCharacter("char_013", "甲"), appearedChapters: [3, 2] }),
    file(OTSU, { ...emptyCharacter("char_013", "乙"), aliases: ["乙さん"] }),
  ];
}

/** 指している所を全部 `answer` のファイルにする */
function decide(
  files: readonly DuplicateIdFile[],
  keep: string,
  answer: (recordedName: string, label: string) => string
): DuplicateIdDecision[] {
  return findDuplicateIds(files).map((group) => ({
    group,
    keep,
    references: new Map(
      findIdReferences(files, group).map((reference) => [
        reference.key,
        answer(reference.recordedName, reference.label),
      ])
    ),
  }));
}

describe("重なりを見つける", () => {
  const makers: Record<string, (id: string, name: string) => object> = {
    characters: emptyCharacter,
    abilities: emptyAbility,
    organizations: emptyOrganization,
    locations: emptyLocation,
    world: emptyWorldItem,
    foreshadows: emptyForeshadow,
  };

  test.each(DUPLICATE_ID_KINDS.map((kind) => [kind.directory, kind] as const))(
    "%s：2件に同じ番号があれば1組になり、空いた番号へ替えられる",
    (directory, kind) => {
      const id = `${kind.prefix}_002`;
      const files = [
        file(`settings/${directory}/${kind.prefix}_001_子.json`, makers[directory](`${kind.prefix}_001`, "子")),
        file(`settings/${directory}/${id}_甲.json`, makers[directory](id, "甲")),
        file(`settings/${directory}/${id}_乙.json`, makers[directory](id, "乙")),
      ];
      const [group, ...rest] = findDuplicateIds(files);
      expect(rest).toEqual([]);
      expect(group.members.map((member) => member.name).sort()).toEqual(["乙", "甲"]);
      const plan = planDuplicateIdRepair(files, [
        { group, keep: `settings/${directory}/${id}_甲.json`, references: new Map() },
      ]);
      expect(plan.changes).toHaveLength(1);
      const [change] = plan.changes;
      if (change.kind !== "move") throw new Error("移す計画になっていない");
      expect(change.to).toBe(`settings/${directory}/${kind.prefix}_003_乙.json`);
      expect(kind.parse(JSON.parse(change.text)).id).toBe(`${kind.prefix}_003`);
    }
  );

  test("ファイル名と番号が合わないもの・壊れたものは、重なりに数えない", () => {
    expect(
      findDuplicateIds([
        file(KOU, emptyCharacter("char_013", "甲")),
        file("settings/characters/char_014_乙.json", emptyCharacter("char_013", "乙")),
        { path: "settings/characters/char_013_丙.json", text: "{" },
      ])
    ).toEqual([]);
  });
});

describe("どちらが先に作ったものか", () => {
  const group = (first: string, second: string) =>
    findDuplicateIds([
      file("settings/foreshadows/foreshadow_002_甲.json", { ...emptyForeshadow("foreshadow_002", "甲"), createdAt: first }),
      file("settings/foreshadows/foreshadow_002_乙.json", { ...emptyForeshadow("foreshadow_002", "乙"), createdAt: second }),
    ])[0];

  test("作った時刻が両方にあって違えば、早いほう（時差の書き方が違っても）", () => {
    expect(firstMadeMember(group("2026-12-01T09:00:00+09:00", "2026-12-01T00:30:00Z"))?.name).toBe("甲");
  });

  test.each([
    ["片方に無い", "2026-12-01T00:00:00Z", ""],
    ["同じ", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00.000Z"],
    ["読めない", "2026-12-01T00:00:00Z", "きのう"],
  ])("%sなら決めない", (_, first, second) => {
    expect(firstMadeMember(group(first, second))).toBeUndefined();
  });

  test("人物は作った時刻を持たないので決めない（更新の時刻は使わない）", () => {
    const files = [
      file(KOU, { ...emptyCharacter("char_013", "甲"), updatedAt: "2026-01-01T00:00:00Z" }),
      file(OTSU, { ...emptyCharacter("char_013", "乙"), updatedAt: "2026-02-01T00:00:00Z" }),
    ];
    expect(firstMadeMember(findDuplicateIds(files)[0])).toBeUndefined();
  });
});

describe("空いた番号", () => {
  test("読めないファイルが無ければ、いまの採番と同じ答え", () => {
    const [characters, abilities, organizations, locations, world, foreshadows] = DUPLICATE_ID_KINDS;
    const ids = (prefix: string) => [`${prefix}_001`, `${prefix}_007`, `${prefix}_0012`];
    const cases = [
      [characters, ids("char").map((id) => emptyCharacter(id, "名")), nextCharacterId],
      [abilities, ids("abil").map((id) => emptyAbility(id, "名")), nextAbilityId],
      [organizations, ids("org").map((id) => emptyOrganization(id, "名")), nextOrganizationId],
      [locations, ids("loc").map((id) => emptyLocation(id, "名")), nextLocationId],
      [world, ids("world").map((id) => emptyWorldItem(id, "名")), nextWorldItemId],
      [foreshadows, ids("foreshadow").map((id) => emptyForeshadow(id, "名")), nextForeshadowId],
    ] as const;
    for (const [kind, records, next] of cases) {
      const files = records.map((record) => file(`settings/${kind.directory}/${record.id}_名.json`, record));
      const expected = (next as (existing: readonly object[]) => string)(records);
      expect(nextFreeId(files, kind)).toBe(expected);
      expect(expected).toBe(`${kind.prefix}_013`);
    }
  });

  test("読めなかったファイルの名前にある番号も「在る」に数える", () => {
    const files = [...pair(), { path: "settings/characters/char_020_壊れ.json", text: "{" }];
    expect(nextFreeId(files, DUPLICATE_ID_KINDS[0])).toBe("char_021");
  });

  test("もう無い資料の番号を指す記録が残っていれば、その番号は飛ばす", () => {
    const files = [
      ...pair(),
      file("settings/abilities/abil_001_火.json", { ...emptyAbility("abil_001", "火"), userIds: ["char_014"] }),
    ];
    expect(nextFreeId(files, DUPLICATE_ID_KINDS[0])).toBe("char_015");
  });
});

describe("その番号を指す記録の付け替え", () => {
  test("指す記録が無ければ、訊くものも無い", () => {
    const files = pair();
    expect(findIdReferences(files, findDuplicateIds(files)[0])).toEqual([]);
  });

  test("答えの足りない参照があれば、計画を立てずに止める", () => {
    const files = [
      ...pair(),
      file("settings/abilities/abil_001_火.json", { ...emptyAbility("abil_001", "火"), userIds: ["char_013"] }),
    ];
    const [group] = findDuplicateIds(files);
    expect(() => planDuplicateIdRepair(files, [{ group, keep: KOU, references: new Map() }])).toThrow(
      "決まっていません"
    );
  });

  test("番号と選んだ参照の文字列だけを替え、ほかは1字も変えない", () => {
    const own = [
      "{\r\n",
      '\t"id" : "char_013", "name": "乙", "isProtagonist": false,\r\n',
      '\t"authorNotes": "char_013 は仮の番号",  "exportNote":"補足", "知らない欄": {"targetId": "char_013", "n": 1.0},\r\n',
      '\t"customFields": {"cf_1": "char_013"}, "aliasReadings": {"もう無い別名": "よみ"}, "updatedAt": "そのまま"\r\n}',
    ].join("");
    const third = {
      ...emptyCharacter("char_001", "丙"),
      addressTerms: [
        { targetName: "甲", targetId: "char_013", forms: [], authorLocked: true },
        { targetName: "乙", targetId: "char_013", forms: [], authorLocked: true },
      ],
    };
    const files = [
      pair()[0],
      { path: OTSU, text: own },
      file("settings/characters/char_001_丙.json", third),
    ];
    const plan = planDuplicateIdRepair(files, decide(files, KOU, (name) => (name === "甲" ? KOU : OTSU)));
    const moved = plan.changes.find((change) => change.kind === "move");
    expect(moved?.text).toBe(own.replace('"id" : "char_013"', '"id" : "char_014"'));
    const rewritten = plan.changes.find((change) => change.kind === "rewrite");
    expect(JSON.parse(rewritten?.text ?? "")).toEqual({
      ...third,
      addressTerms: [third.addressTerms[0], { ...third.addressTerms[1], targetId: "char_014" }],
    });
    // 甲のファイルは触らない
    expect(plan.changes).toHaveLength(2);
    expect(plan.movedReferences).toBe(1);
  });

  test("距離の見送りの鍵は、製品が作る鍵と同じ形に組み直す", () => {
    const a = "settings/locations/loc_001_港.json";
    const b = "settings/locations/loc_001_駅.json";
    const files = [
      file(a, emptyLocation("loc_001", "港")),
      file(b, emptyLocation("loc_001", "駅")),
      file("settings/locations/loc_002_丘.json", emptyLocation("loc_002", "丘")),
      file("aiwriter/cache/travel_distance_dismissed.json", [
        travelDistanceDismissKey("loc_001", "loc_002", "徒歩10分"),
        travelDistanceDismissKey("loc_001", "loc_001", "馬で1日"),
      ]),
    ];
    const [group] = findDuplicateIds(files);
    const references = findIdReferences(files, group);
    expect(references.map((reference) => reference.owner)).toEqual(["徒歩10分", "馬で1日", "馬で1日"]);
    const plan = planDuplicateIdRepair(files, [
      { group, keep: a, references: new Map(references.map((item, index) => [item.key, index === 2 ? a : b])) },
    ]);
    const rewritten = plan.changes.find((change) => change.kind === "rewrite");
    expect(JSON.parse(rewritten?.text ?? "")).toEqual([
      travelDistanceDismissKey("loc_003", "loc_002", "徒歩10分"),
      travelDistanceDismissKey("loc_003", "loc_001", "馬で1日"),
    ]);
  });

  test("承認待ちの案は、番号と一緒にファイル名の頭も替える", () => {
    const files = [
      ...pair(),
      file("aiwriter/pending-characters/char_013.json", { source: "plot", character: emptyCharacter("char_013", "乙") }),
      file("aiwriter/pending-moves/char_013_abc.json", {
        kind: "narratorMove",
        sourceId: "char_013",
        sourceName: "乙",
        item: { destination: { kind: "named", id: "char_013", name: "甲", candidates: [{ id: "char_013", name: "甲" }] } },
      }),
    ];
    const plan = planDuplicateIdRepair(files, decide(files, KOU, (name) => (name === "甲" ? KOU : OTSU)));
    const moves = plan.changes.flatMap((change) => (change.kind === "move" ? [change] : []));
    expect(moves.map((move) => move.to).sort()).toEqual([
      "aiwriter/pending-characters/char_014.json",
      "aiwriter/pending-moves/char_014_abc.json",
      "settings/characters/char_014_乙.json",
    ]);
    const narrator = JSON.parse(moves.find((move) => move.to.includes("pending-moves"))?.text ?? "");
    expect(narrator.sourceId).toBe("char_014");
    expect(narrator.item.destination).toMatchObject({ id: "char_013", candidates: [{ id: "char_013" }] });
  });

  test("新しい人物の案の仮の番号は、参照に数えない", () => {
    const files = [
      file("settings/characters/char_000_甲.json", emptyCharacter("char_000", "甲")),
      file("settings/characters/char_000_乙.json", emptyCharacter("char_000", "乙")),
      file("aiwriter/pending-characters/new_丁.json", { kind: "creation", character: emptyCharacter("char_000", "丁") }),
    ];
    expect(findIdReferences(files, findDuplicateIds(files)[0])).toEqual([]);
  });

  test("名前の手がかりは、1人に決まるときだけ返す", () => {
    const [group] = findDuplicateIds(pair());
    expect(memberByRecordedName(group, { recordedName: "甲" })?.path).toBe(KOU);
    expect(memberByRecordedName(group, { recordedName: "乙さん" })?.path).toBe(OTSU);
    expect(memberByRecordedName(group, { recordedName: "丁" })).toBeUndefined();
    expect(memberByRecordedName(group, { recordedName: "" })).toBeUndefined();
  });
});

describe("3つ以上・ほかの重なりと一緒", () => {
  test("3つ重なっていれば、保つ1つのほかに別々の番号を付ける。ほかの種類の重なりも一度に直せる", () => {
    const fire = "settings/abilities/abil_001_火.json";
    const water = "settings/abilities/abil_001_水.json";
    const files = [
      file(KOU, {
        ...emptyCharacter("char_013", "甲"),
        abilities: [{ abilityId: "abil_001", name: "水", mastery: "習得済み", note: null, firstChapter: null, appearedChapters: [], evidence: null, autoGenerated: true }],
      }),
      file(OTSU, emptyCharacter("char_013", "乙")),
      file("settings/characters/char_013_丙.json", emptyCharacter("char_013", "丙")),
      file(fire, emptyAbility("abil_001", "火")),
      file(water, { ...emptyAbility("abil_001", "水"), userIds: ["char_013"] }),
    ];
    const groups = findDuplicateIds(files);
    expect(groups.map((group) => group.id)).toEqual(["abil_001", "char_013"]);
    const plan = planDuplicateIdRepair(
      files,
      groups.map((group) => ({
        group,
        keep: group.id === "char_013" ? KOU : fire,
        references: new Map(
          findIdReferences(files, group).map((item) => [
            item.key,
            group.id === "char_013" ? "settings/characters/char_013_丙.json" : water,
          ])
        ),
      }))
    );
    expect(plan.renumbered.map((record) => [record.name, record.newId])).toEqual([
      ["水", "abil_002"],
      ["丙", "char_014"],
      ["乙", "char_015"],
    ]);
    // 水のファイルは、自分の番号と使い手の番号の両方が1回で替わる
    const moved = plan.changes.find((change) => change.kind === "move" && change.from === water);
    expect(moved?.kind === "move" && JSON.parse(moved.text)).toMatchObject({ id: "abil_002", userIds: ["char_014"] });
    const kou = plan.changes.find((change) => change.kind === "rewrite" && change.path === KOU);
    expect(kou?.kind === "rewrite" && JSON.parse(kou.text).abilities[0].abilityId).toBe("abil_002");
  });
});

describe("前の直しが途中で止まったあと", () => {
  test("控えの写しが置けていれば、もう1つ写しを作らず、古いほうを移すだけにする", () => {
    const [first] = findDuplicateIds(pair());
    const { note } = planDuplicateIdRepair(pair(), [{ group: first, keep: KOU, references: new Map() }]);
    const written = { version: 1, device: "desktop-aaaa", ...note };
    expect(parseRepairNote(JSON.stringify(written))).toEqual(written);
    const files = [
      ...pair(),
      // 写しは、中身が元と違っていてもよい（作者が直した・ほかの番号も替わった）
      file("settings/characters/char_014_乙.json", { ...emptyCharacter("char_014", "乙"), aliases: ["乙様"] }),
    ];
    const resumed = resumeNotedRepair(files, findDuplicateIds(files), note);
    expect(resumed).toMatchObject({ mismatched: [], pending: note.groups });
    const [group] = resumed.groups;
    expect(group.members.find((member) => member.name === "乙")?.copiedAs?.id).toBe("char_014");
    expect(firstMadeMember(group)?.name).toBe("甲");
    const plan = planDuplicateIdRepair(files, [{ group, keep: KOU, references: new Map() }]);
    expect(plan.changes).toEqual([
      { kind: "retire", from: OTSU, copy: "settings/characters/char_014_乙.json" },
    ]);
  });

  test("3件のうち1件だけ写しがあれば、残りには、ほかの資料が増えていても控えの番号を付ける", () => {
    const three = [...pair(), file("settings/characters/char_013_丙.json", emptyCharacter("char_013", "丙"))];
    const [first] = findDuplicateIds(three);
    const { note } = planDuplicateIdRepair(three, [{ group: first, keep: KOU, references: new Map() }]);
    const files = [
      ...three,
      file("settings/characters/char_014_丙.json", emptyCharacter("char_014", "丙")),
      file("settings/characters/char_020_丁.json", emptyCharacter("char_020", "丁")),
    ];
    const { groups, mismatched } = resumeNotedRepair(files, findDuplicateIds(files), note);
    expect(mismatched).toEqual([]);
    const plan = planDuplicateIdRepair(files, [{ group: groups[0], keep: KOU, references: new Map() }]);
    expect(plan.renumbered.map((record) => [record.name, record.newId]).sort()).toEqual([
      ["丙", "char_014"],
      ["乙", "char_015"],
    ]);
  });

  test("写しも、付けるはずの番号を指す記録も無ければ、控えは無かったことにする", () => {
    const [first] = findDuplicateIds(pair());
    const { note } = planDuplicateIdRepair(pair(), [{ group: first, keep: KOU, references: new Map() }]);
    expect(resumeNotedRepair(pair(), findDuplicateIds(pair()), note)).toMatchObject({ mismatched: [], pending: [] });
    expect(resumeNotedRepair(pair(), findDuplicateIds(pair()), note).groups[0].keep).toBeUndefined();
  });

  test("番号を保つほうが消え、元と写しだけが残っていれば、合わないと知らせる", () => {
    const [first] = findDuplicateIds(pair());
    const { note } = planDuplicateIdRepair(pair(), [{ group: first, keep: KOU, references: new Map() }]);
    const files = [pair()[1], file("settings/characters/char_014_乙.json", emptyCharacter("char_014", "乙"))];
    expect(resumeNotedRepair(files, findDuplicateIds(files), note).mismatched).toEqual(["char_013_乙.json"]);
  });
});

describe("先に作者が直さないといけないファイル", () => {
  test("重なった番号の書いてある壊れたファイルだけを挙げる", () => {
    const files = [
      ...pair(),
      { path: "aiwriter/voices.json", text: '{"characters": {"char_013": ' },
      { path: "aiwriter/voiceCast/1.json", text: '{"speakerId": "char_0130"' },
      { path: "settings/characters/char_013_丁.json", text: '{"id": "char_013"}' },
    ];
    expect(filesBlockingRepair(files, findDuplicateIds(files))).toEqual([
      "aiwriter/voices.json",
      "settings/characters/char_013_丁.json",
    ]);
  });

  test("桁の違う番号に当てない", () => {
    expect(mentionsId("char_0130", "char_013")).toBe(false);
    expect(mentionsId("char_0130 と char_013_甲", "char_013")).toBe(true);
    expect(mentionsId("oldchar_013", "char_013")).toBe(false);
  });
});

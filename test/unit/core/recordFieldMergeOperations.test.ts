import { describe, expect, test } from "vitest";
import { mergeExtractedCharacters } from "../../../src/core/characterMerge";
import { applyMappingToRecord, buildRenameMapping } from "../../../src/core/nameRename";
import { markPersonalityChange, restorePersonalityFacet } from "../../../src/core/personalityFacets";
import {
  applyPromotion,
  changeEntryKey,
  confirmHeldChanges,
  dropChanges,
  dropConflictValue,
  promoteConflictToChanges,
  undoRejectedValue,
} from "../../../src/core/recordChanges";
import { forgetRejectedRelation } from "../../../src/core/rejectedRelations";
import { appendAiNote, applyCharacterEdits, removeAiNote, type RecordEdits } from "../../../src/core/settingsEdit";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";
import { mergeLocationRelations } from "../../../src/core/settingsMerge";
import { emptyCharacter, parseCharacter, type Character } from "../../../src/models/character";
import { emptyLocation, parseLocation, type Location } from "../../../src/models/location";

/**
 * 総当たり。**製品の操作の関数で**2台の資料を作り、「どちらかの直しが、訊かれずに結果から消えた」ものを数える。
 *
 * 欄を直に書き換えて作る総当たり（`recordFieldMerge.test.ts`）は、製品が実際に書く形（空の `{}`・欄ごと外す・
 * 1つの操作で3つの欄が動く）を思いつけず、語り手の印や、確定した変化が消える形を見落とした（2026-12-24）。
 *
 * **残ったかどうかは、製品が読んだ形（`parseCharacter`）で見る。** 合わせの側の「同じか」の見方
 * （`sameRecord`）を使うと、同じ見落としをする。
 */

type Side = "こちら" | "あちら";
interface Operation {
  name: string;
  /** 作者の操作か、抽出か */
  by: "作者" | "抽出";
  apply(from: Character, side: Side): Character;
  /** その直しが、資料に入っているか */
  kept(one: Character, side: Side): boolean;
}

const PATH = "短編/設定/characters/char_001_ミナト.json";
const FIRST = "2026-12-01T00:00:00.000Z";
const AT: Record<Side, string> = { こちら: "2026-12-02T01:00:00.000Z", あちら: "2026-12-02T02:00:00.000Z" };
const fileText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const extract = (from: Character, chapter: number, side: string): Character =>
  mergeExtractedCharacters(
    [from],
    [
      {
        data: {
          name: from.name,
          aliases: [`${side}の子`],
          personality: `${side}を怖がる`,
          relations: [{ name: `${side}の親方`, relation: "師匠" }],
          addressTerms: [{ targetName: "カイ", term: `${side}の兄貴` }],
          evidence: "震えていた",
        },
        chapters: [chapter],
      },
    ]
  ).characters[0];

/** 分かれる前の資料。操作ごとに、押せるもの（食い違い・要確認の変化・過去の面・退けた記録）を1つずつ持つ */
const readBefore = ((): Character => {
  const read = extract(extract(emptyCharacter("char_001", "ミナト"), 1, "港"), 2, "森");
  const change = { timepointId: null, note: null, evidence: null, source: "extracted" as const };
  const made = parseCharacter({
    ...read,
    summary: "ミナトは灯台守の弟",
    aliases: [...read.aliases, "姫", "湊"],
    aliasReadings: { 姫: "ひめ", 湊: "みなと" },
    appearance: "黒髪",
    affiliation: "港の組合",
    speechStyle: null,
    role: "漁師",
    relations: [...read.relations, { name: "カイ", relation: "兄" }],
    rejectedRelations: [{ target: "ナギ", relation: "母", rejectedAt: FIRST, via: "panel" }],
    rejectedValues: [{ field: "role", value: "船長", chapters: [1], rejectedAt: FIRST }],
    conflicts: [
      {
        field: "appearance",
        values: ["黒髪", "白髪"],
        chapters: [2, 5],
        note: null,
        observations: [{ value: "黒髪", chapters: [2] }, { value: "白髪", chapters: [5] }],
      },
      // 値が3つの食い違い。1つ落としても、まだ食い違いのまま
      {
        field: "role",
        values: ["漁師", "水夫", "番人"],
        chapters: [2, 3],
        note: null,
        observations: [{ value: "漁師", chapters: [2] }, { value: "水夫", chapters: [2] }, { value: "番人", chapters: [3] }],
      },
    ],
    changes: [
      { field: "affiliation", value: "港の組合", chapters: [1], ...change, evidence: "組合の札" },
      { field: "affiliation", value: "灯台局", chapters: [4], ...change },
    ],
    customFields: { field_001: "十月一日", field_002: "百七十" },
    updatedAt: FIRST,
  });
  return appendAiNote(made, { topic: "弟", text: "兄を待っている", model: "m", source: "deep_dive" }, new Date(FIRST));
})();
const panel = (from: Character, edits: RecordEdits, side: Side): Character =>
  applyCharacterEdits(from, edits, { characters: [from], now: AT[side] });
/** 作者の手が入ったあとの資料。語り手・主人公の印と、過去の面がある */
const fixedBefore: Character = {
  ...panel(
    markPersonalityChange(readBefore, readBefore.personalityFacets[0].value, readBefore.personalityFacets[1].value)?.character ??
      readBefore,
    { authorNotes: "はじめのメモ", narrates: "1", narratesChapters: "", isProtagonist: "1" },
    "こちら"
  ),
  updatedAt: FIRST,
};

const edit = (
  name: string,
  edits: (side: Side) => RecordEdits,
  kept: (one: Character, side: Side) => boolean
): Operation => ({ name, by: "作者", apply: (from, side) => panel(from, edits(side), side), kept });
const has = (list: readonly { field: string; value: string }[], value: string): boolean => list.some((one) => one.value === value);

const operations: Operation[] = [
  edit("メモを書く", (side) => ({ authorNotes: `${side}のメモ` }), (one, side) => one.authorNotes === `${side}のメモ`),
  edit("紹介を直す", (side) => ({ summary: `${side}で直した紹介` }), (one, side) => one.summary === `${side}で直した紹介`),
  edit("紹介を空にする", () => ({ summary: "" }), (one) => one.summary === null),
  edit("語り手の印（すべての話）", () => ({ narrates: "1", narratesChapters: "" }), (one) => JSON.stringify(one.narrates) === "{}"),
  edit("語り手の印（第3話から）", () => ({ narrates: "1", narratesChapters: "第3話〜" }), (one) => one.narrates?.fromChapter === 3),
  edit("語り手の印を外す", () => ({ narrates: "" }), (one) => one.narrates === undefined),
  edit("主人公の印", () => ({ isProtagonist: "1" }), (one) => one.isProtagonist === true),
  edit("主人公の印を外す", () => ({ isProtagonist: "" }), (one) => one.isProtagonist === undefined),
  edit("宿り", (side) => ({ dwellings: `${side}の体` }), (one, side) => (one.dwellings ?? []).some((item) => item.body === `${side}の体`)),
  edit("追加項目を1つ消す", () => ({ customFields: { field_001: "" } }), (one) => one.customFields.field_001 === undefined),
  edit("追加項目をもう1つ消す", () => ({ customFields: { field_002: "" } }), (one) => one.customFields.field_002 === undefined),
  edit("追加項目を足す", (side) => ({ customFields: { [`${side}_3`]: "左利き" } }), (one, side) => one.customFields[`${side}_3`] === "左利き"),
  edit("別名の読みを1つ消す", () => ({ aliasReadings: "湊=みなと" }), (one) => one.aliasReadings?.姫 === undefined),
  edit("別名の読みをもう1つ消す", () => ({ aliasReadings: "姫=ひめ" }), (one) => one.aliasReadings?.湊 === undefined),
  edit("関係を足す", (side) => ({ relations: `カイ=兄\n${side}のナミ=友人` }), (one, side) => one.relations.some((item) => item.name === `${side}のナミ`)),
  edit(
    "関係を消す",
    () => ({ relations: "港の親方=師匠" }),
    (one) => !one.relations.some((item) => item.name === "カイ") && one.rejectedRelations.some((item) => item.target === "カイ")
  ),
  {
    name: "掘り下げメモの承認",
    by: "作者",
    apply: (from, side) => appendAiNote(from, { topic: "海", text: `${side}の掘り下げ`, model: "m", source: "deep_dive" }, new Date(AT[side])),
    kept: (one, side) => one.aiNotes.some((note) => note.text === `${side}の掘り下げ`),
  },
  { name: "掘り下げメモを消す", by: "作者", apply: (from) => removeAiNote(from, "note_001"), kept: (one) => !one.aiNotes.some((note) => note.text === "兄を待っている") },
  {
    name: "食い違いを変化として記録",
    by: "作者",
    apply: (from) => {
      const promoted = promoteConflictToChanges(from, "appearance", { confirmedByAuthor: true });
      return promoted ? applyPromotion(from, "appearance", promoted) : from;
    },
    kept: (one) => one.changes.some((item) => item.value === "白髪" && item.confirmed === true && item.chapters.includes(5)) && !one.conflicts.some((item) => item.field === "appearance"),
  },
  ...(["白髪", "黒髪"] as const).map(
    (wrong): Operation => ({
      name: `2つの食い違いの「${wrong}」を誤りとして落とす`,
      by: "作者",
      apply: (from, side) => dropConflictValue(from, "appearance", wrong, AT[side])?.character ?? from,
      kept: (one) =>
        has(one.rejectedValues ?? [], wrong) && one.appearance !== wrong && !has(one.changes, wrong) && !one.conflicts.some((item) => item.values.includes(wrong)),
    })
  ),
  ...(["漁師", "水夫", "番人"] as const).map(
    (wrong): Operation => ({
      name: `3つの食い違いの「${wrong}」を誤りとして落とす`,
      by: "作者",
      apply: (from, side) => dropConflictValue(from, "role", wrong, AT[side])?.character ?? from,
      // 本体の値を落とすと、残りから選ぶまで本体は変わらない。残りの値を選べなくなっていないかも見る
      kept: (one) => {
        const open = one.conflicts.find((item) => item.field === "role")?.values ?? [];
        return has(one.rejectedValues ?? [], wrong) && !open.includes(wrong) && (open.length >= 2 || (open.length === 0 && one.role !== wrong));
      },
    })
  ),
  {
    name: "要確認の変化を認める",
    by: "作者",
    apply: (from) => confirmHeldChanges(from, "affiliation").character,
    kept: (one) => one.changes.some((item) => item.value === "灯台局" && item.confirmed === true),
  },
  {
    name: "変化の記録から誤りを落とす",
    by: "作者",
    apply: (from) => ({ ...from, changes: dropChanges(from.changes, from.changes.filter((item) => item.value === "灯台局").map(changeEntryKey)).changes }),
    kept: (one) => !has(one.changes, "灯台局"),
  },
  {
    name: "性格の面を過去の面にする",
    by: "作者",
    apply: (from) => markPersonalityChange(from, "港を怖がる", "森を怖がる")?.character ?? from,
    kept: (one) => one.personalityFacets.some((facet) => facet.value === "港を怖がる" && (facet.supersededBy ?? "").endsWith("森を怖がる")),
  },
  {
    name: "過去の面を戻す",
    by: "作者",
    apply: (from) => restorePersonalityFacet(from, "港を怖がる")?.character ?? from,
    kept: (one) => one.personalityFacets.some((facet) => facet.value === "港を怖がる" && facet.supersededBy === undefined),
  },
  { name: "落とした値の記録を外す", by: "作者", apply: (from) => undoRejectedValue(from, "role", "船長") ?? from, kept: (one) => !has(one.rejectedValues ?? [], "船長") },
  {
    name: "退けた関係の記録を外す",
    by: "作者",
    apply: (from) => forgetRejectedRelation(from, "ナギ", "母"),
    kept: (one) => !one.rejectedRelations.some((item) => item.target === "ナギ"),
  },
  {
    name: "名前の一括置き換え",
    by: "作者",
    apply: (from, side) => {
      const newName = side === "こちら" ? "ソウタ" : "ハルト";
      return applyMappingToRecord(from, buildRenameMapping(from, newName), { newName, dropAliases: [from.name], applyCharacterLinks: true });
    },
    kept: (one, side) => one.name === (side === "こちら" ? "ソウタ" : "ハルト"),
  },
  // 変わった先の面が詳しくなる。過去の面の印は、新しい言い方を指すようになる
  {
    name: "性格の言い方が詳しくなる抽出",
    by: "抽出",
    apply: (from, side) =>
      mergeExtractedCharacters([from], [{ data: { name: from.name, personality: "ひどく森を怖がる", evidence: "根拠" }, chapters: [side === "こちら" ? 7 : 8] }])
        .characters[0],
    kept: (one) => one.personalityFacets.some((facet) => facet.value === "ひどく森を怖がる"),
  },
  {
    name: "別の話の抽出",
    by: "抽出",
    apply: (from, side) => extract(from, side === "こちら" ? 7 : 8, side),
    kept: (one, side) =>
      one.appearedChapters.includes(side === "こちら" ? 7 : 8) &&
      one.aliases.includes(`${side}の子`) &&
      one.relations.some((item) => item.name === `${side}の親方`) &&
      one.addressTerms.some((item) => item.forms.some((form) => form.term === `${side}の兄貴`)),
  },
];

interface Made {
  names: string[];
  record: Character;
  /** その操作で資料に入った直し（押しても何も変わらなかったもの・次の操作で自分が消したものは除く） */
  did: Operation[];
}

/** 1つ・続けて2つの操作をした資料。2つの組は間引く（数千通りに収める） */
function makeAll(before: Character, side: Side): { singles: Made[]; doubles: Made[] } {
  const make = (chosen: Operation[]): Made => {
    const record = chosen.reduce((from, one) => one.apply(from, side), structuredClone(before));
    return {
      names: chosen.map((one) => one.name),
      record,
      did: chosen.filter((one) => !one.kept(before, side) && one.kept(parseCharacter(structuredClone(record)), side)),
    };
  };
  const usable = (one: Made): boolean => one.did.length === one.names.length;
  return {
    singles: operations.map((one) => make([one])).filter(usable),
    doubles: [3, 10]
      .flatMap((step) => operations.map((one, index) => make([one, operations[(index + step) % operations.length]])))
      .filter(usable),
  };
}

/** 合わせた結果（訊くなら undefined） */
function decide(before: Character, ours: Character, theirs: Character): Character | undefined {
  const texts = { ours: fileText(ours), theirs: fileText(theirs) };
  const decided = decideSettingsConflict({ path: PATH, base: fileText(before), ...texts });
  if (decided.side === "conflict") return undefined;
  return parseCharacter(JSON.parse(decided.side === "merged" ? decided.text : texts[decided.side]));
}

/** どちらを先に見るかで変わってよい控えの欄（退けた・落とした時刻と、どこで押したか） */
const MEMOS = new Set(["rejectedAt", "via"]);
/** 並びの順と控えの欄を問わずに比べる形 */
function unordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unordered).map((one) => JSON.stringify(one)).sort();
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !MEMOS.has(key))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, one]) => [key, unordered(one)])
  );
}

/** 数千通りを試す。手元では数秒だが、網羅率を取る CI の機械では20秒（既定の上限）を越えた（2026-12-24） */
const SLOW_MS = 180_000;

describe.each([
  ["抽出の読みのままの資料", readBefore],
  ["作者が手直しした資料", fixedBefore],
])("製品の操作で作った2台の資料（分かれる前は%s）", (_name, before) => {
  const [mine, other] = [makeAll(before, "こちら"), makeAll(before, "あちら")];
  const pairs = [
    ...mine.singles.flatMap((one) => [...other.singles, ...other.doubles].map((two) => [one, two] as const)),
    ...mine.doubles.flatMap((one) => other.singles.map((two) => [one, two] as const)),
  ];
  const label = (one: Made, two: Made): string => `こちら＝${one.names.join("→")}／あちら＝${two.names.join("→")}`;

  test("どちらかの直しが、訊かれずに消えることは無い", () => {
    const lost: string[] = [];
    let settled = 0;
    for (const [one, two] of pairs) {
      for (const later of ["あちら", "こちら"] as const) {
        const result = decide(
          before,
          { ...one.record, updatedAt: later === "こちら" ? AT.あちら : AT.こちら },
          { ...two.record, updatedAt: later === "こちら" ? AT.こちら : AT.あちら }
        );
        if (!result) continue;
        settled++;
        for (const [made, against, side] of [[one, two, "こちら"], [two, one, "あちら"]] as const) {
          for (const did of made.did) {
            const intoFixed = made.record.autoGenerated && !against.record.autoGenerated;
            // 抽出の読みを手直し済みの資料へ入れないのは決まりなので、別に扱う
            if (intoFixed && did.by === "抽出") continue;
            if (!did.kept(result, side)) lost.push(`${side}の「${did.name}」（${label(one, two)}）`);
          }
        }
      }
    }
    expect(lost).toEqual([]);
    // 全部訊いてしまえば何も消えない。訊かずに合わせた組が十分にあることも見る
    expect(settled).toBeGreaterThan(pairs.length);
  }, SLOW_MS);

  test("こちらとあちらを入れ替えても、同じ答えになる", () => {
    const differ: string[] = [];
    for (const [one, two] of pairs) {
      const [ours, theirs] = [{ ...one.record, updatedAt: AT.こちら }, { ...two.record, updatedAt: AT.あちら }];
      const [straight, swapped] = [decide(before, ours, theirs), decide(before, theirs, ours)];
      if (JSON.stringify(unordered(straight)) !== JSON.stringify(unordered(swapped))) differ.push(label(one, two));
    }
    expect(differ).toEqual([]);
  }, SLOW_MS);
});

/** 相手が手直し済みでも、印の付かない操作（食い違いの片づけ・過去の面・名前の置き換え）が残ること */
describe("手直しの印の付かない操作と、もう片側の手直し", () => {
  const RENAMED = "ソウタ";
  const rename = (from: Character): Character =>
    applyMappingToRecord(from, buildRenameMapping(from, RENAMED, "そうた"), {
      newName: RENAMED,
      newReading: "そうた",
      dropAliases: [from.name],
      applyCharacterLinks: true,
    });
  const both = (operated: Character, fixed: Character): Array<Character | undefined> => [
    decide(readBefore, { ...operated, updatedAt: AT.こちら }, { ...fixed, updatedAt: AT.あちら }),
    decide(readBefore, { ...fixed, updatedAt: AT.こちら }, { ...operated, updatedAt: AT.あちら }),
  ];

  test("名前を置き換えると、紹介の中の名前と読みも一緒に入る。もう片側で直した欄はそのまま", () => {
    const fixed = panel(readBefore, { role: "船大工" }, "あちら");
    for (const result of both(rename(readBefore), fixed)) {
      expect(result).toMatchObject({ name: RENAMED, reading: "そうた", summary: "ソウタは灯台守の弟", role: "船大工", autoGenerated: false });
    }
  });

  /** 分かれる前の資料を差し替えて、向きを入れ替えた2通りを合わせる */
  const bothFrom = (before: Character, operated: Character, fixed: Character): Array<Character | undefined> => [
    decide(before, { ...operated, updatedAt: AT.こちら }, { ...fixed, updatedAt: AT.あちら }),
    decide(before, { ...fixed, updatedAt: AT.こちら }, { ...operated, updatedAt: AT.あちら }),
  ];

  test("置き換えたあとに抽出も走っていれば、名前だけが入り、抽出の読みは入らない", () => {
    const before = { ...readBefore, affiliation: "ミナトの船" };
    const operated = extract(rename(before), 7, "こちら");
    for (const result of bothFrom(before, { ...operated, summary: "ソウタは灯台守の弟で、泳げない" }, panel(before, { role: "船大工" }, "あちら"))) {
      expect(result).toMatchObject({ summary: "ソウタは灯台守の弟", affiliation: "ソウタの船" });
      expect(result?.aliases).not.toContain("こちらの子");
    }
  });

  test("作者が選ばなかった組は当てない（姓だけを置き換えたとき、「灯の番」の灯を書き換えない）", () => {
    const before = { ...readBefore, name: "真田 灯", summary: "真田は灯の番をする", affiliation: "真田家の長男", aliases: [], aliasReadings: {} };
    const mapping = buildRenameMapping(before, "源 光").map((one) => ({ ...one, enabled: one.from === "真田" }));
    const operated = applyMappingToRecord(before, mapping, { newName: "源 光", dropAliases: ["真田 灯"], applyCharacterLinks: true });
    // 抽出が紹介を読み直していても、証拠のある組だけを当てる
    for (const summary of [operated.summary, "源は灯の番をする男"]) {
      for (const result of bothFrom(before, { ...operated, summary }, panel(before, { authorNotes: "メモ" }, "あちら"))) {
        expect(result).toMatchObject({ name: "源 光", summary: "源は灯の番をする", affiliation: "源家の長男" });
      }
    }
  });

  test("名前だけを替えた（文は置き換えていない）なら、文には触らない", () => {
    const before = { ...readBefore, name: "門番の男", summary: "門番の男は無口だ" };
    for (const summary of [before.summary, "ソウタは無口な男だ"]) {
      const operated = { ...before, name: RENAMED, summary };
      for (const result of bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら"))) {
        expect(result).toMatchObject({ name: RENAMED, summary: "門番の男は無口だ" });
      }
    }
  });

  test("変化と決めたあとに抽出が進んでいても、本体は作者が決めた最後の値になる", () => {
    const promoted = applyPromotion(readBefore, "appearance", promoteConflictToChanges(readBefore, "appearance", { confirmedByAuthor: true })!);
    for (const appearance of ["短く切った白髪", "赤毛"]) {
      const operated = mergeExtractedCharacters([promoted], [{ data: { name: "ミナト", appearance, evidence: "根拠" }, chapters: [9] }]).characters[0];
      expect(operated.appearance).toBe(appearance);
      for (const result of both(operated, panel(readBefore, { role: "船大工" }, "あちら"))) {
        expect(result?.appearance).toBe(appearance === "赤毛" ? "白髪" : appearance);
        expect(result?.conflicts.some((one) => one.field === "appearance")).toBe(false);
      }
    }
  });

  test("片方を誤りとして落としたあとに、残りの言い方が詳しくなっていても、残りの値になる", () => {
    const dropped = dropConflictValue(readBefore, "appearance", "黒髪", AT.こちら)!.character;
    const operated = mergeExtractedCharacters([dropped], [{ data: { name: "ミナト", appearance: "短く切った白髪", evidence: "根拠" }, chapters: [9] }]).characters[0];
    for (const result of both(operated, panel(readBefore, { role: "船大工" }, "あちら"))) expect(result?.appearance).toBe("白髪");
  });

  test("前に認めた別の値があっても、誤りを落としたら残りの値になる", () => {
    const gold = { ...readBefore.changes[0], field: "appearance", value: "金髪", chapters: [1], confirmed: true };
    const before = { ...readBefore, changes: [...readBefore.changes, gold] };
    const dropped = dropConflictValue(before, "appearance", "黒髪", AT.こちら)!.character;
    const operated = mergeExtractedCharacters([dropped], [{ data: { name: "ミナト", appearance: "短く切った白髪", evidence: "根拠" }, chapters: [9] }]).characters[0];
    for (const result of bothFrom(before, operated, panel(before, { role: "船大工" }, "あちら"))) expect(result?.appearance).toBe("白髪");
  });

  test("誤りを落としたあとに認めた変化があれば、認めた値になる", () => {
    const dropped = dropConflictValue(readBefore, "appearance", "黒髪", AT.こちら)!.character;
    const red = { ...readBefore.changes[0], field: "appearance", value: "赤毛", chapters: [9], confirmed: true };
    const operated = { ...dropped, appearance: "赤毛", changes: [...dropped.changes, red] };
    for (const result of both(operated, panel(readBefore, { role: "船大工" }, "あちら"))) expect(result?.appearance).toBe("赤毛");
  });

  test("名前を置き換えたあとに選んだ値の、名前と同じ字は書き換えない", () => {
    const values = ["黒髪", "灯のような赤毛"];
    const clash = { field: "appearance", values, chapters: [1], note: null, observations: values.map((value) => ({ value, chapters: [1] })) };
    const before = { ...readBefore, name: "真田 灯", summary: "灯は無口だ", appearance: "黒髪", aliases: [], aliasReadings: {}, conflicts: [clash], changes: [] };
    const mapping = buildRenameMapping(before, "真田 光").map((one) => ({ ...one, enabled: one.from === "灯" }));
    const named = applyMappingToRecord(before, mapping, { newName: "真田 光", dropAliases: [before.name], applyCharacterLinks: true });
    const operated = { ...dropConflictValue(named, "appearance", "黒髪", AT.こちら)!.character, appearance: "短く切った灯のような赤毛" };
    for (const result of bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら"))) {
      expect(result).toMatchObject({ name: "真田 光", summary: "光は無口だ", appearance: "灯のような赤毛" });
    }
  });

  test("別名に新しい名前があるだけでは、文を置き換えた証拠にしない", () => {
    const before = { ...readBefore, name: "門番の男", aliases: [RENAMED], aliasReadings: {}, summary: "門番の男は無口だ" };
    const operated = { ...before, name: RENAMED, aliases: [], summary: "無口な男" };
    for (const result of bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら"))) {
      expect(result).toMatchObject({ name: RENAMED, aliases: [], summary: "門番の男は無口だ" });
    }
  });

  test("食い違いを片づけたあとに名前を置き換えても、新しい名前と読みが残る", () => {
    const clash = (field: string, values: string[]) => ({ field, values, chapters: [1], note: null, observations: values.map((value) => ({ value, chapters: [1] })) });
    const before = { ...readBefore, reading: "かなと", affiliation: "灯台局", conflicts: [clash("reading", ["かなと", "みなと"]), clash("affiliation", ["灯台局", "ミナトの船"])] };
    const settled = dropConflictValue(dropConflictValue(before, "reading", "かなと", AT.こちら)!.character, "affiliation", "灯台局", AT.こちら)!.character;
    for (const result of bothFrom(before, rename(settled), panel(before, { authorNotes: "メモ" }, "あちら"))) {
      expect(result).toMatchObject({ name: RENAMED, reading: "そうた", affiliation: "ソウタの船", conflicts: [] });
    }
  });

  test("手で書いた変化（作者の印だけの件）を、もう片側が誤りとして落としていたら訊く", () => {
    const written = { field: "appearance", value: "白髪", chapters: [9], timepointId: null, note: null, evidence: null, source: "author" as const };
    const fixed = panel({ ...readBefore, changes: [...readBefore.changes.filter((one) => one.value !== "白髪"), written] }, { authorNotes: "メモ" }, "あちら");
    for (const result of both(dropConflictValue(readBefore, "appearance", "白髪", AT.こちら)!.character, fixed)) expect(result).toBeUndefined();
  });

  test("前のバージョンが、確定した変化と「誤り」を両方残して合わせた資料でも、別の値を誤りにしただけで、確定した変化は消えない", () => {
    const confirmed = { field: "appearance", value: "白髪", chapters: [5], timepointId: null, note: null, evidence: null, source: "extracted" as const, confirmed: true };
    const before: Character = {
      ...readBefore,
      changes: [...readBefore.changes, confirmed],
      rejectedValues: [...(readBefore.rejectedValues ?? []), { field: "appearance", value: "白髪", chapters: [5], rejectedAt: FIRST }],
    };
    const dropped = dropConflictValue(before, "role", "番人", AT.こちら)!.character;
    const kept = (one: Character | undefined): boolean => one?.changes.some((item) => item.value === "白髪" && item.confirmed === true) ?? true;
    expect(kept(dropped)).toBe(true);
    const others = [
      extract(before, 8, "あちら"),
      panel(before, { authorNotes: "メモ" }, "あちら"),
      appendAiNote(before, { topic: "海", text: "掘り下げ", model: "m", source: "deep_dive" }, new Date(AT.あちら)),
    ];
    for (const other of others) {
      for (const result of bothFrom(before, dropped, other)) {
        // 訊かずに合わさり、どちらの直しも残る
        expect(result).toBeDefined();
        expect(kept(result)).toBe(true);
        expect(has(result!.rejectedValues ?? [], "番人")).toBe(true);
      }
    }
  });

  test("手直しした側に抽出も入っていても、落とした値を訊かずに外す", () => {
    const read = { field: "appearance", value: "白髪", chapters: [9], timepointId: null, note: null, evidence: "白い髪", source: "extracted" as const };
    const fixed = panel({ ...readBefore, changes: [...readBefore.changes, read] }, { authorNotes: "メモ" }, "あちら");
    for (const result of both(dropConflictValue(readBefore, "appearance", "白髪", AT.こちら)!.character, fixed)) {
      expect(result).toMatchObject({ appearance: "黒髪", authorNotes: "メモ" });
      expect(has(result!.changes, "白髪")).toBe(false);
    }
  });

  describe("過去の面", () => {
    const facet = (value: string, chapter: number, supersededBy?: string) => ({ value, chapters: [chapter], evidence: null, ...(supersededBy ? { supersededBy } : {}) });
    const marks = (one: Character | undefined): Array<string | undefined>[] => (one?.personalityFacets ?? []).map((item) => [item.value, item.supersededBy]).sort();
    const memo = (from: Character): Character => panel(from, { authorNotes: "メモ" }, "あちら");
    const mark = (from: Character, before: string, after: string): Character => markPersonalityChange(from, before, after)!.character;

    test("向きの直しも、2回続けた変化も、そろって移る", () => {
      const turned = { ...readBefore, personalityFacets: [facet("勇敢", 1, "臆病"), facet("臆病", 2)], personality: "臆病" };
      const back = mark(restorePersonalityFacet(turned, "勇敢")!.character, "臆病", "勇敢");
      for (const result of bothFrom(turned, back, memo(turned))) {
        expect(marks(result)).toEqual(marks(back));
        expect(result?.personality).toBe("勇敢");
      }
      const three = { ...readBefore, personalityFacets: [facet("勇敢", 2), facet("臆病", 1), facet("無謀", 3)], personality: "勇敢／臆病／無謀" };
      const twice = mark(mark(three, "臆病", "勇敢"), "勇敢", "無謀");
      for (const result of bothFrom(three, twice, memo(three))) {
        expect(marks(result)).toEqual(marks(twice));
        expect(result?.personality).toBe("無謀");
      }
    });

    test("変わった先が抽出の新しい面なら、作者が選んだその面も移る。過去の面が詳しくなっていても印が残る", () => {
      const before = { ...readBefore, personalityFacets: [facet("臆病", 1)], personality: "臆病" };
      const read = (from: Character, personality: string, chapter: number): Character =>
        mergeExtractedCharacters([from], [{ data: { name: "ミナト", personality, evidence: "根拠" }, chapters: [chapter] }]).characters[0];
      const added = mark(read(read(before, "勇敢", 5), "寡黙", 6), "臆病", "勇敢");
      for (const result of bothFrom(before, added, memo(before))) {
        expect(marks(result)).toEqual([["勇敢", undefined], ["臆病", "勇敢"]].sort());
        expect(result?.personality).toBe("勇敢");
      }
      const twice = mark(added, "勇敢", "寡黙");
      for (const result of bothFrom(before, twice, memo(before))) {
        expect(marks(result)).toEqual([["勇敢", "寡黙"], ["寡黙", undefined], ["臆病", "勇敢"]].sort());
        expect(result?.personality).toBe("寡黙");
      }
      // 変わった先がさらに詳しくなっていても、作者が選んだ言い方で移る
      for (const result of bothFrom(before, read(added, "勇敢で無謀", 8), memo(before))) expect(marks(result)).toEqual([["勇敢", undefined], ["臆病", "勇敢"]].sort());
      const refined = read(added, "臆病で人見知り", 7);
      for (const result of bothFrom(before, refined, memo(before))) expect(marks(result)).toEqual([["勇敢", undefined], ["臆病", "勇敢"]].sort());
    });
  });

  test("変わった先や元の面が、どちらかの側で詳しくなっていても、同じ面を2つにしない", () => {
    const facet = (value: string, chapter: number) => ({ value, chapters: [chapter], evidence: null });
    const before = { ...readBefore, personalityFacets: [facet("臆病", 1), facet("勇敢", 2)], personality: "臆病／勇敢" };
    const read = (from: Character, personality: string): Character =>
      mergeExtractedCharacters([from], [{ data: { name: "ミナト", personality, evidence: "根拠" }, chapters: [7] }]).characters[0];
    const marks = (one: Character | undefined): Array<string | undefined>[] => (one?.personalityFacets ?? []).map((item) => [item.value, item.supersededBy]).sort();
    const memo = (from: Character): Character => panel(from, { authorNotes: "メモ" }, "あちら");
    const refined = markPersonalityChange(read(before, "勇敢で無謀"), "臆病", "勇敢で無謀")!.character;
    for (const result of bothFrom(before, refined, memo(before))) {
      expect(marks(result)).toEqual([["勇敢", undefined], ["臆病", "勇敢"]].sort());
      expect(result?.personality).toBe("勇敢");
    }
    const detailed = { value: "臆病で人見知り", chapters: [1, 7], evidence: "根拠" };
    const other = memo({ ...before, personalityFacets: [detailed, facet("勇敢", 2)], personality: "臆病で人見知り／勇敢" });
    for (const [from, to, body, expected] of [
      ["勇敢", "臆病", "臆病で人見知り", [["勇敢", "臆病で人見知り"], ["臆病で人見知り", undefined]]],
      ["臆病", "勇敢", "勇敢", [["勇敢", undefined], ["臆病で人見知り", "勇敢"]]],
    ] as const) {
      for (const result of bothFrom(before, markPersonalityChange(before, from, to)!.character, other)) {
        expect(marks(result)).toEqual([...expected].map((one) => [...one]).sort());
        expect(result?.personality).toBe(body);
      }
    }
  });

  test("名前の似た別の面がもとからあれば、そちらを過去の面にしない", () => {
    const facet = (value: string, chapters: number[]) => ({ value, chapters, evidence: null });
    const before = { ...readBefore, personalityFacets: [facet("優しいが臆病", [1, 3]), facet("臆病", [1]), facet("勇敢", [2])], personality: "優しいが臆病／臆病／勇敢" };
    const detailed = panel(
      { ...before, personalityFacets: [before.personalityFacets[0], facet("臆病で人見知り", [1, 7]), before.personalityFacets[2]], personality: "優しいが臆病／臆病で人見知り／勇敢" },
      { authorNotes: "メモ" },
      "あちら"
    );
    for (const result of bothFrom(before, markPersonalityChange(before, "臆病", "勇敢")!.character, detailed)) {
      expect(result?.personalityFacets.filter((one) => one.supersededBy).map((one) => one.value)).toEqual(["臆病で人見知り"]);
      expect(result?.personality).toBe("優しいが臆病／勇敢");
    }
  });

  test("手で書いた性格の文は、面をつないだ形と同じになっていても書き換えない", () => {
    const facet = (value: string, chapter: number) => ({ value, chapters: [chapter], evidence: null });
    const before = { ...readBefore, personalityFacets: [facet("臆病", 1), facet("勇敢", 2)], personality: "臆病／勇敢／海を愛する" };
    const fixed = panel(before, { personality: "臆病／勇敢" }, "あちら");
    for (const result of bothFrom(before, markPersonalityChange(before, "臆病", "勇敢")!.character, fixed)) {
      expect(result?.personality).toBe("臆病／勇敢");
    }
  });

  test("前に認めた後ろの話の値があっても、いま変化と決めた値になる", () => {
    const gold = { ...readBefore.changes[0], field: "appearance", value: "金髪", chapters: [8], confirmed: true };
    const before = { ...readBefore, changes: [...readBefore.changes, gold] };
    const promoted = applyPromotion(before, "appearance", promoteConflictToChanges(before, "appearance", { confirmedByAuthor: true })!);
    expect(promoted.appearance).toBe("白髪");
    for (const appearance of ["赤毛", "明るい金髪"]) {
      const operated = mergeExtractedCharacters([promoted], [{ data: { name: "ミナト", appearance, evidence: "根拠" }, chapters: [10] }]).characters[0];
      for (const result of bothFrom(before, operated, panel(before, { role: "船大工" }, "あちら"))) expect(result?.appearance).toBe("白髪");
    }
  });

  describe("前から認めていた値が、食い違いの値と重なるとき", () => {
    const change = (value: string, chapters: number[]) => ({ ...readBefore.changes[0], field: "appearance", value, chapters, confirmed: true });
    const clash = (values: Array<[string, number[]]>) => ({
      field: "appearance",
      values: values.map(([value]) => value),
      chapters: [...new Set(values.flatMap(([, chapters]) => chapters))],
      note: null,
      observations: values.map(([value, chapters]) => ({ value, chapters })),
    });
    const settle = (before: Character, chosen: string, appearance: string): Array<[unknown, unknown]> => {
      const promoted = applyPromotion(before, "appearance", promoteConflictToChanges(before, "appearance", { confirmedByAuthor: true, currentValue: chosen })!);
      const operated = mergeExtractedCharacters([promoted], [{ data: { name: "ミナト", appearance, evidence: "根拠" }, chapters: [10] }]).characters[0];
      return bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら")).map((one) => [one?.appearance, one?.conflicts.length]);
    };

    test("選んだ値を前にも認めていたら、選ばなかった値にしない", () => {
      const before = { ...readBefore, appearance: "黒髪", changes: [change("黒髪", [5, 8]), change("赤毛", [5])], conflicts: [clash([["黒髪", [5, 8]], ["白髪", [5]]])] };
      expect(settle(before, "黒髪", "金髪")).toEqual([["黒髪", 0], ["黒髪", 0]]);
      expect(settle(before, "黒髪", "短く切った黒髪")).toEqual([["短く切った黒髪", 0], ["短く切った黒髪", 0]]);
    });

    test("選んだ値が、前に認めた別の値の字を含んでいても、食い違いを片づける", () => {
      const before = {
        ...readBefore,
        appearance: "赤毛",
        changes: [change("黒髪", [2]), change("赤毛", [2, 5])],
        conflicts: [clash([["赤毛", [2, 5]], ["白髪まじりの黒髪", [2, 7]]])],
      };
      expect(settle(before, "白髪まじりの黒髪", "金髪")).toEqual([["白髪まじりの黒髪", 0], ["白髪まじりの黒髪", 0]]);
    });

    test("最後の話が同じ値どうしで、どれを選んだか分からなければ、黙って決めずに食い違いを残す", () => {
      const before = { ...readBefore, appearance: "黒髪", changes: [change("黒髪", [8])], conflicts: [clash([["黒髪", [8]], ["金髪", [3, 8]]])] };
      expect(settle(before, "金髪", "銀髪")).toEqual([["黒髪", 1], ["黒髪", 1]]);
      // 前から認めていた値の話数が、足した話数と混ざる形。画面で選んだのは黒髪
      const mixed = { ...readBefore, appearance: "黒髪", changes: [change("黒髪", []), change("茶髪", [2])], conflicts: [clash([["黒髪", [4]], ["茶髪", [4]]])] };
      expect(settle(mixed, "黒髪", "坊主")).toEqual([["黒髪", 1], ["黒髪", 1]]);
      // あとの抽出が本体を変えていなければ、選んだ値が分かる
      const promoted = applyPromotion(before, "appearance", promoteConflictToChanges(before, "appearance", { confirmedByAuthor: true })!);
      for (const result of bothFrom(before, promoted, panel(before, { authorNotes: "メモ" }, "あちら"))) expect(result).toMatchObject({ appearance: "金髪", conflicts: [] });
    });

    test("1つを誤りとして落としたあと、前から認めていた値だけが残ったら、作者が変化と決めたとは読まず、食い違いを残す", () => {
      // 落としたあとの片づけは、作者が［変化］を押した形と、抽出が畳んだ形とが、記録から見分けられない
      const before = { ...readBefore, appearance: "茶髪", changes: [change("赤毛", [4]), change("金髪", [6])], conflicts: [clash([["黒髪", [3]], ["赤毛", [4]], ["金髪", [6]]])] };
      const dropped = dropConflictValue(before, "appearance", "黒髪", AT.こちら)!.character;
      const promoted = applyPromotion(dropped, "appearance", promoteConflictToChanges(dropped, "appearance", { confirmedByAuthor: true })!);
      for (const result of bothFrom(before, promoted, panel(before, { authorNotes: "メモ" }, "あちら"))) {
        expect(result).toMatchObject({ appearance: "茶髪", conflicts: [{ values: ["赤毛", "金髪"] }] });
      }
    });

    test("本体の前後に空白があっても、落とした値とみなす", () => {
      const before = { ...readBefore, appearance: " 黒髪", changes: [], conflicts: [clash([["黒髪", [1]], ["金髪", [1]]])] };
      const operated = { ...dropConflictValue(before, "appearance", "黒髪", AT.こちら)!.character, appearance: "金髪" };
      for (const result of bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら"))) expect(result).toMatchObject({ appearance: "金髪", conflicts: [] });
    });

    test("本体に無い値を誤りとして落としただけなら、本体は変えない", () => {
      const before = { ...readBefore, appearance: "白髪", changes: [], conflicts: [clash([["赤毛", [1]], ["金髪", [1]]])] };
      const operated = dropConflictValue(before, "appearance", "赤毛", AT.こちら)!.character;
      expect(operated.appearance).toBe("白髪");
      for (const result of bothFrom(before, operated, panel(before, { authorNotes: "メモ" }, "あちら"))) {
        expect(result).toMatchObject({ appearance: "白髪", conflicts: [] });
      }
    });
  });

  test("過去の面を戻して、本体の文と面の並び順がずれていても、過去の面にした性格を本体から外す", () => {
    const facet = (value: string, chapter: number) => ({ value, chapters: [chapter], evidence: null });
    const mark = (from: Character, before: string, after: string): Character => markPersonalityChange(from, before, after)!.character;
    const first = { ...readBefore, personalityFacets: [facet("優しい", 1), facet("勇敢", 2), facet("寡黙", 3)], personality: "優しい／勇敢／寡黙" };
    const before = restorePersonalityFacet(mark(first, "優しい", "勇敢"), "優しい")!.character;
    expect(before.personality).toBe("勇敢／寡黙／優しい");
    const other = panel(mark(before, "優しい", "勇敢"), { authorNotes: "メモ" }, "あちら");
    for (const result of bothFrom(before, mark(before, "勇敢", "寡黙"), other)) expect(result?.personality).toBe("寡黙");
  });

  test("区切りの「／」を含む性格があっても、過去の面にした性格を本体から外し、戻した性格を本体へ入れる", () => {
    const facet = (value: string, chapter: number) => ({ value, chapters: [chapter], evidence: null });
    const before = { ...readBefore, personalityFacets: [facet("優しい", 1), facet("陽気／短気", 2)], personality: "優しい／陽気／短気" };
    const marked = markPersonalityChange(before, "優しい", "陽気／短気")!.character;
    const read = (from: Character): Character => ({ ...from, personalityFacets: [...from.personalityFacets, facet("寡黙", 3)], personality: `${from.personality}／寡黙` });
    for (const result of bothFrom(before, marked, panel(read(before), { authorNotes: "メモ" }, "あちら"))) expect(result?.personality).toBe("陽気／短気／寡黙");
    const restored = restorePersonalityFacet(marked, "優しい")!.character;
    for (const result of bothFrom(marked, restored, panel(read(marked), { authorNotes: "メモ" }, "あちら"))) expect(result?.personality).toBe("陽気／短気／寡黙／優しい");
  });

  test("もう片側で書き直した紹介は、名前の置き換えで書き換えない", () => {
    for (const result of both(rename(readBefore), panel(readBefore, { summary: "ミナトは泳げない" }, "あちら"))) {
      expect(result).toMatchObject({ name: RENAMED, summary: "ミナトは泳げない" });
    }
  });

  test("抽出だけで本体の値が変わっていても、手直し済みの資料へは入れない", () => {
    const operated = { ...readBefore, appearance: "白髪", summary: "抽出が読み直した紹介" };
    for (const result of both(operated, panel(readBefore, { role: "船大工" }, "あちら"))) {
      expect(result).toMatchObject({ appearance: "黒髪", summary: "ミナトは灯台守の弟" });
      expect(result?.conflicts).toEqual(panel(readBefore, { role: "船大工" }, "あちら").conflicts);
    }
  });

  test("もう片側で外見を書き直していれば、食い違いは片づき、書いた外見は残る", () => {
    const promoted = promoteConflictToChanges(readBefore, "appearance", { confirmedByAuthor: true });
    const fixed = panel(readBefore, { appearance: "栗色の髪" }, "あちら");
    for (const result of both(applyPromotion(readBefore, "appearance", promoted!), fixed)) {
      expect(result?.appearance).toBe("栗色の髪");
      expect(result?.conflicts.some((one) => one.field === "appearance")).toBe(false);
    }
  });
});

describe("抽出が言い方を詳しくした項目（「黒髪」→「短く切った黒髪」）", () => {
  const read = (from: Character, chapter: number, data: Record<string, string>): Character =>
    mergeExtractedCharacters([from], [{ data: { name: from.name, evidence: "根拠の文", ...data }, chapters: [chapter] }]).characters[0];
  const first = { ...read(emptyCharacter("char_001", "ミナト"), 1, { appearance: "黒髪", personality: "臆病" }), updatedAt: FIRST };
  const decideBoth = (one: Character, two: Character): Array<Character | undefined> => [
    decide(first, { ...one, updatedAt: AT.こちら }, { ...two, updatedAt: AT.あちら }),
    decide(first, { ...two, updatedAt: AT.こちら }, { ...one, updatedAt: AT.あちら }),
  ];

  test("もう1台で足した話数が残り、2つの件に割れない", () => {
    const refined = read(first, 3, { appearance: "短く切った黒髪", personality: "臆病で人見知り" });
    const again = read(first, 5, { appearance: "黒髪", personality: "臆病" });
    for (const result of decideBoth(refined, again)) {
      expect(result?.changes.map((one) => [one.value, one.chapters])).toEqual([["短く切った黒髪", [1, 3, 5]]]);
      expect(result?.personalityFacets.map((one) => [one.value, one.chapters])).toEqual([["臆病で人見知り", [1, 3, 5]]]);
      expect(result).toMatchObject({ appearance: "短く切った黒髪", personality: "臆病で人見知り" });
    }
  });

  test("もう1台で認めた変化の印と、過去の面の印が残る", () => {
    const refined = read(first, 3, { appearance: "短く切った黒髪", personality: "臆病で人見知り" });
    const marked = read(first, 5, { personality: "勇敢" });
    const decided = markPersonalityChange(marked, "臆病", "勇敢")!.character;
    const confirmed = { ...decided, changes: decided.changes.map((one) => ({ ...one, confirmed: true })) };
    for (const result of decideBoth(refined, confirmed)) {
      expect(result?.changes.find((one) => one.field === "appearance")).toMatchObject({ value: "短く切った黒髪", confirmed: true });
      expect(result?.personalityFacets.find((one) => one.value.startsWith("臆病"))).toMatchObject({ value: "臆病で人見知り", supersededBy: "勇敢" });
      expect(result?.personality).toBe("勇敢");
    }
  });

  test("もう1台が詳しい言い方の件も持っていれば、同じ値の件を2つにしない", () => {
    const one = read(first, 3, { appearance: "短く切った黒髪" });
    const two = read(read(first, 4, { appearance: "赤毛" }), 5, { appearance: "短く切った黒髪" });
    for (const result of decideBoth(one, two)) {
      const values = result!.changes.map((item) => item.value);
      expect(values).toEqual([...new Set(values)]);
      expect(result!.changes.find((item) => item.value === "短く切った黒髪")?.chapters).toEqual(expect.arrayContaining([3, 5]));
    }
  });

  test("作者が誤りとして落としたあとの、字の似た別の値は、詳しくなった件とみなさない", () => {
    const drop = (from: Character): Character => ({ ...from, changes: from.changes.filter((one) => one.value !== "黒髪") });
    const one = { ...drop(first), appearance: "白髪まじりの黒髪", changes: [{ ...first.changes[0], value: "白髪まじりの黒髪", chapters: [7] }] };
    const two = { ...first, changes: first.changes.map((item) => ({ ...item, confirmed: true })) };
    // 片側で落とし、もう片側で認めた。作者の2つの決めが食い違うので訊く
    for (const result of decideBoth(one, two)) expect(result).toBeUndefined();
  });

  test("落とした値と同じ話を読み直していても、認めた印を別の値へ移さない", () => {
    const clash = { ...first, conflicts: [{ field: "appearance", values: ["黒髪", "白髪"], chapters: [1], note: null, observations: [{ value: "黒髪", chapters: [1] }, { value: "白髪", chapters: [1] }] }] };
    const again = read(dropConflictValue(clash, "appearance", "黒髪", AT.こちら)!.character, 1, { appearance: "黒髪まじりの白髪" });
    const approved = { ...clash, changes: clash.changes.map((item) => ({ ...item, confirmed: true })) };
    expect(again.changes.some((item) => item.value === "黒髪まじりの白髪")).toBe(true);
    expect(decide(clash, { ...again, updatedAt: AT.こちら }, { ...approved, updatedAt: AT.あちら })).toBeUndefined();
    expect(decide(clash, { ...approved, updatedAt: AT.こちら }, { ...again, updatedAt: AT.あちら })).toBeUndefined();
  });

  test("変化の記録から誤りを落とし、同じ話から別の値を読んでいたら、認めた印を移さずに訊く", () => {
    const one = { ...first, appearance: "黒髪まじりの白髪", changes: [{ ...first.changes[0], value: "黒髪まじりの白髪" }] };
    const two = { ...first, changes: first.changes.map((item) => ({ ...item, confirmed: true })) };
    for (const result of decideBoth(one, two)) expect(result).toBeUndefined();
  });

  describe("話数の無い古い資料", () => {
    const facet = (value: string) => ({ value, chapters: [] as number[], evidence: null });
    const old: Character = { ...first, changes: [], personalityFacets: [facet("臆病"), facet("勇敢")], personality: "臆病／勇敢" };
    const refined = read(old, 7, { personality: "臆病で人見知り" });
    const past = (one: Character | undefined): string[] => (one?.personalityFacets ?? []).filter((item) => item.supersededBy !== undefined).map((item) => item.value);
    const bothOf = (one: Character, two: Character): Array<Character | undefined> => [
      decide(old, { ...one, updatedAt: AT.こちら }, { ...two, updatedAt: AT.あちら }),
      decide(old, { ...two, updatedAt: AT.こちら }, { ...one, updatedAt: AT.あちら }),
    ];

    test("詳しくなった面を過去の面にしていれば、手直しした側へ知らせずに落とさない", () => {
      const marked = markPersonalityChange(refined, "臆病で人見知り", "勇敢")!.character;
      expect(past(marked)).toEqual(["臆病で人見知り"]);
      for (const result of bothOf(marked, panel(old, { authorNotes: "メモ" }, "あちら"))) {
        expect(result === undefined || past(result).length === 1).toBe(true);
      }
    });

    test("片方で過去の面にし、もう片方で言い方が詳しくなったとき、今の面と過去の面に割れない", () => {
      const marked = markPersonalityChange(old, "臆病", "勇敢")!.character;
      for (const other of [refined, panel(refined, { authorNotes: "メモ" }, "あちら")]) {
        for (const result of bothOf(marked, other)) {
          const now = (result?.personalityFacets ?? []).filter((item) => item.supersededBy === undefined).map((item) => item.value);
          expect(now.some((value) => value.startsWith("臆病"))).toBe(false);
        }
      }
    });

    test("変わった先の面が、どちらかの側で詳しくなっていたら、同じ性格を2つの面に割らずに訊く", () => {
      const marked = markPersonalityChange(old, "臆病", "勇敢")!.character;
      const brave = read(old, 7, { personality: "勇敢で無謀" });
      expect(brave.personalityFacets.map((one) => one.value)).toEqual(["臆病", "勇敢で無謀"]);
      const memo = (from: Character): Character => panel(from, { authorNotes: "メモ" }, "あちら");
      for (const result of [...bothOf(marked, memo(brave)), ...bothOf(marked, brave)]) expect(result).toBeUndefined();
      // 詳しくしたあとに印を付け、もう片側は手直しだけ
      const later = markPersonalityChange(brave, "臆病", "勇敢で無謀")!.character;
      for (const result of bothOf(later, memo(old))) expect(result).toBeUndefined();
    });

    test("変わった先が詳しくなっても、分かれる前からの印なら訊かない", () => {
      const before = markPersonalityChange(old, "臆病", "勇敢")!.character;
      const brave = read(before, 7, { personality: "勇敢で無謀" });
      for (const other of [panel(before, { authorNotes: "メモ" }, "あちら"), read(before, 8, { personality: "寡黙" })]) {
        for (const [one, two] of [[brave, other], [other, brave]] as const) {
          expect(decide(before, { ...one, updatedAt: AT.こちら }, { ...two, updatedAt: AT.あちら })).toBeDefined();
        }
      }
    });

    test("過去の面の印が無いなら、詳しくなっただけでは訊かない", () => {
      for (const result of bothOf(refined, panel(old, { authorNotes: "メモ" }, "あちら"))) expect(result?.authorNotes).toBe("メモ");
      for (const result of bothOf(refined, read(old, 8, { personality: "寡黙" }))) expect(result).toBeDefined();
    });
  });

  test("変わった先の面が詳しくなっていたら、過去の面の印も新しい言い方を指す", () => {
    const facet = (value: string, chapter: number) => ({ value, chapters: [chapter], evidence: null });
    const before: Character = { ...first, changes: [], personalityFacets: [facet("臆病", 1), facet("勇敢", 2)], personality: "臆病／勇敢" };
    const marked = markPersonalityChange(before, "臆病", "勇敢")!.character;
    const brave = read(before, 7, { personality: "勇敢で無謀" });
    for (const [one, two] of [[marked, brave], [brave, marked]] as const) {
      const result = decide(before, { ...one, updatedAt: AT.こちら }, { ...two, updatedAt: AT.あちら });
      expect(result?.personalityFacets.map((item) => [item.value, item.supersededBy])).toEqual([["臆病", "勇敢で無謀"], ["勇敢で無謀", undefined]]);
      expect(result?.personality).toBe("勇敢で無謀");
    }
  });

  test("2台が別々に詳しくしたら、どちらの言い方も残る", () => {
    const one = read(first, 3, { appearance: "短く切った黒髪" });
    const two = read(first, 5, { appearance: "黒髪で癖がある" });
    for (const result of decideBoth(one, two)) {
      expect(result?.changes.map((item) => item.value).sort()).toEqual(["短く切った黒髪", "黒髪で癖がある"].sort());
    }
  });
});

describe("場所の方角・距離が、2台の抽出で違うとき", () => {
  const LOCATION = "短編/設定/locations/loc_001_港町.json";
  const base = { ...emptyLocation("loc_001", "港町"), updatedAt: FIRST };
  const read = (from: Location, kind: "direction" | "distance", value: string, chapter: number): Location => {
    const next = structuredClone(from);
    mergeLocationRelations(next, [{ kind, target: "灯台", value, evidence: `${value}の文` } as never], [chapter], []);
    return next;
  };
  const settle = (before: Location, one: Location, two: Location): Location => {
    const texts = { ours: fileText({ ...one, updatedAt: AT.こちら }), theirs: fileText({ ...two, updatedAt: AT.あちら }) };
    const decided = decideSettingsConflict({ path: LOCATION, base: fileText(before), ...texts });
    if (decided.side === "conflict") throw new Error(decided.reason);
    return parseLocation(JSON.parse(decided.side === "merged" ? decided.text : texts[decided.side]));
  };

  test.each(["direction", "distance"] as const)("%s：1台で続けて抽出したときと同じ食い違いとして、両方の値と話数が残る", (kind) => {
    const [one, two] = kind === "direction" ? ["北", "南"] : ["徒歩10分", "徒歩1時間"];
    const result = settle(base, read(base, kind, one, 3), read(base, kind, two, 5));
    // 新しいほうを今の値にし、もう片方は食い違いに残る。1台で「後の値 → 前の値」の順に読んだのと同じ形
    const single = read(read(base, kind, two, 5), kind, one, 3);
    expect(result.relations).toEqual(single.relations);
    expect(result.conflicts).toEqual(single.conflicts);
  });

  test("同じ値なら食い違いにせず、話数を足す。固定した関係は、固定した側のまま", () => {
    const same = settle(base, read(base, "direction", "北", 3), read(base, "direction", "北", 5));
    expect([same.relations?.[0].chapters, same.conflicts]).toEqual([[3, 5], []]);
    const locked = read(base, "direction", "北", 3);
    locked.relations![0].authorLocked = true;
    const kept = settle(base, locked, read(base, "direction", "南", 5));
    expect([kept.relations?.[0].value, kept.conflicts]).toEqual(["北", []]);
  });

  test("片側が両方の値を読んでいても、もう片側が読んだ話数が残る", () => {
    const result = settle(base, read(read(base, "direction", "北", 3), "direction", "南", 4), read(base, "direction", "南", 5));
    const chapters = Object.fromEntries((result.conflicts[0].observations ?? []).map((one) => [one.value, one.chapters]));
    expect(chapters).toEqual({ 北: [3], 南: [4, 5] });
  });

  test("分かれる前からある食い違いへは、無い値だけを足す", () => {
    const before = { ...read(read(base, "direction", "北", 1), "direction", "南", 2), updatedAt: FIRST };
    const result = settle(before, read(before, "direction", "東", 3), read(before, "direction", "西", 5));
    expect(result.relations?.[0].value).toBe("北");
    expect([...result.conflicts[0].values].sort()).toEqual(["北", "南", "東", "西"].sort());
  });
});

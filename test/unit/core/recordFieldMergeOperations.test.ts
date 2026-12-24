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
import { emptyCharacter, parseCharacter, type Character } from "../../../src/models/character";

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
    kept: (one) => one.personalityFacets.some((facet) => facet.value === "港を怖がる" && facet.supersededBy === "森を怖がる"),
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

/**
 * 手直しの印の付かない資料でした操作のうち、**相手が手直し済みだと落ちると分かっているもの**（docs/実装の残り.md の
 * 1.33.0）。直したら、ここから外す。抽出の読みを手直し済みの資料へ入れないのは決まりなので、別に扱う
 */
const LOST_INTO_FIXED = new Set([
  "食い違いを変化として記録",
  ...["白髪", "黒髪"].map((wrong) => `2つの食い違いの「${wrong}」を誤りとして落とす`),
  ...["漁師", "水夫", "番人"].map((wrong) => `3つの食い違いの「${wrong}」を誤りとして落とす`),
  "性格の面を過去の面にする",
]);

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
            if (intoFixed && (did.by === "抽出" || LOST_INTO_FIXED.has(did.name))) continue;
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

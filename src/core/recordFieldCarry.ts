import { CHARACTER_TEXT_FIELDS, type Character } from "../models/character";
import {
  normalizeLocationName,
  relationNeedsValue,
  type LocationRelation,
  type LocationRelationKind,
} from "../models/location";
import { isRecord } from "./isRecord";
import { applyMappingToRecord, buildRenameMapping } from "./nameRename";
import { markPersonalityChange, restorePersonalityFacet } from "./personalityFacets";
import { relationConflictField } from "./settingsMerge";

/**
 * 2台の設定資料を合わせるとき、欄ごとに見ただけでは分からないものを移す（設計書5.5.18「手直しの印の
 * 付かない操作」）。**純粋関数だけ。** 呼ぶのは `recordFieldMerge.ts`。
 */

type Fields = Record<string, unknown>;

/** 欄の決まりで見て、同じ中身か（`recordFieldMerge.ts` の `sameBy`） */
type SameField = (key: string, left: unknown, right: unknown) => boolean;

const itemsOf = (record: Fields, key: string): Fields[] =>
  Array.isArray(record[key]) ? (record[key] as unknown[]).filter(isRecord) : [];
const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? (value as unknown[]).filter((one): one is string => typeof one === "string") : [];
const at = (one: Fields): string => JSON.stringify([one.field, one.value]);

/**
 * 作者が手直しした資料（`confirmed`）へ、もう片側（`reading`）で**作者がした操作**を当てる。`value` を書き換える。
 *
 * 食い違いの片づけ・過去の面・名前の置き換えは、手直しの印を付けない。もう片側の欄をそのまま採ると抽出の
 * 読みまで入るので、**操作が残した証拠**（確定した変化・落とした値・過去の面の印・変わった名前）を見て、
 * 同じ操作だけを当てる。証拠の無い違いは抽出の読みとみなし、入れない（CLAUDE.md）。作者が手直しした側で
 * 書き換えた値は、どの操作でも書き換えない
 */
export function carryDecisions(
  base: Fields,
  confirmed: Fields,
  reading: Fields,
  value: Fields,
  same: SameField
): void {
  if (typeof base.id !== "string" || !base.id.startsWith("char_")) return;
  const untouched = (key: string): boolean => same(key, base[key], confirmed[key]);
  carryRename(base, reading, value, same, untouched);
  carrySettledConflicts(base, reading, value, untouched);
  carryPastFacets(base, reading, value, untouched);
}

/** 食い違いを「作中の変化」と決めた・「誤り」として落とした */
function carrySettledConflicts(
  base: Fields,
  reading: Fields,
  value: Fields,
  untouched: (key: string) => boolean
): void {
  const confirmedIn = (record: Fields): Set<string> =>
    new Set(itemsOf(record, "changes").filter((one) => one.confirmed === true).map(at));
  const newlyIn = (now: Set<string>, before: Set<string>, field: unknown, text: string): boolean =>
    now.has(at({ field, value: text })) && !before.has(at({ field, value: text }));
  const [nowConfirmed, wasConfirmed] = [confirmedIn(reading), confirmedIn(base)];
  const [nowRejected, wasRejected] = [reading, base].map((one) => new Set(itemsOf(one, "rejectedValues").map(at)));

  for (const before of itemsOf(base, "conflicts")) {
    const field = before.field;
    const choices = textsOf(before.values);
    const open = itemsOf(value, "conflicts").find((one) => one.field === field);
    const stillOpen = itemsOf(reading, "conflicts").some((one) => one.field === field);
    const settledAsChange =
      !stillOpen && choices.some((text) => newlyIn(nowConfirmed, wasConfirmed, field, text));
    const dropped = choices.filter((text) => newlyIn(nowRejected, wasRejected, field, text));
    if (!settledAsChange && dropped.length === 0) continue;

    if (open) {
      // 手直しした側で値が増えていれば、その値はまだ誰も決めていないので、食い違いのまま残す
      const added = textsOf(open.values).some((text) => !choices.includes(text));
      const left = textsOf(open.values).filter((text) => !dropped.includes(text));
      const others = itemsOf(value, "conflicts").filter((one) => one !== open);
      if (left.length < 2 || (settledAsChange && !added)) value.conflicts = others;
      else if (dropped.length > 0) {
        value.conflicts = itemsOf(value, "conflicts").map((one) =>
          one === open
            ? {
                ...open,
                values: left,
                ...(Array.isArray(open.observations)
                  ? { observations: itemsOf(open, "observations").filter((item) => !dropped.includes(String(item.value))) }
                  : {}),
              }
            : one
        );
      }
    }
    if (dropped.length > 0 && Array.isArray(value.changes)) {
      value.changes = (value.changes as unknown[]).filter(
        (one) => !isRecord(one) || one.confirmed === true || one.field !== field || !dropped.includes(String(one.value))
      );
    }
    // 本体の値は、作者がこの操作で選んだもの（食い違いに並んでいた値）だけを移す。ほかの値は抽出の読み
    const chosen = reading[String(field)];
    if (
      (CHARACTER_TEXT_FIELDS as readonly string[]).includes(String(field)) &&
      untouched(String(field)) &&
      typeof chosen === "string" &&
      choices.includes(chosen) &&
      !dropped.includes(chosen)
    ) {
      value[String(field)] = chosen;
    }
  }
}

/** 性格の面を過去の面にした・戻した。変化の記録は、欄の決まり（`changes`）が先に移している */
function carryPastFacets(
  base: Fields,
  reading: Fields,
  value: Fields,
  untouched: (key: string) => boolean
): void {
  const before = new Map(itemsOf(base, "personalityFacets").map((one) => [one.value, one.supersededBy]));
  for (const facet of itemsOf(reading, "personalityFacets")) {
    if (typeof facet.value !== "string" || !before.has(facet.value)) continue;
    const was = before.get(facet.value);
    if (was === facet.supersededBy) continue;
    // 手で書いた資料の、形の違う面には触らない（読み手が投げる）
    const facets = value.personalityFacets;
    if (!Array.isArray(facets) || !facets.every((one) => isRecord(one) && typeof one.value === "string" && Array.isArray(one.chapters))) return;
    const holder = { ...value, changes: [] } as unknown as Character;
    const settled =
      typeof facet.supersededBy === "string"
        ? markPersonalityChange(holder, facet.value, facet.supersededBy)
        : restorePersonalityFacet(holder, facet.value);
    if (!settled) continue;
    value.personalityFacets = settled.character.personalityFacets;
    if (untouched("personality")) value.personality = settled.character.personality;
  }
}

/**
 * 名前の置き換え。名前そのものは欄の決まりが移すので、ここでは紹介の中の名前・読み・関係の相手を直す。
 *
 * **もう片側の欄は採らず、分かれる前の欄へ同じ置き換えを当てる。** 置き換えのあとに抽出も走っていると、
 * もう片側の欄には抽出の読みが混ざっているため。どの組を当てたか（短い名前は作者が選ぶ）は資料に
 * 残らないので、もう片側の欄を多く言い当てる組を採る。同じなら既定の組（短い名前を外したもの）
 */
function carryRename(
  base: Fields,
  reading: Fields,
  value: Fields,
  same: SameField,
  untouched: (key: string) => boolean
): void {
  const [before, after] = [base.name, reading.name];
  if (typeof before !== "string" || typeof after !== "string" || before.trim() === "" || after.trim() === "") return;
  if (before === after || value.name !== after) return;
  const newReading = typeof reading.reading === "string" ? reading.reading : null;
  // 読みは名前に付くもの。前の名前の読みを、新しい名前に残さない
  if (untouched("reading") && ("reading" in value || newReading !== null)) value.reading = newReading;

  let mapping;
  try {
    mapping = buildRenameMapping(
      { name: before, reading: typeof base.reading === "string" ? base.reading : null, aliases: textsOf(base.aliases) },
      after,
      newReading
    );
  } catch {
    return;
  }
  const options = { newName: after, newReading, dropAliases: [before], applyCharacterLinks: true };
  const keys = Object.keys(base).filter((key) => key !== "name" && key !== "reading" && untouched(key));
  let best: { renamed: Fields; hits: number } | undefined;
  for (const tried of [mapping, mapping.map((one) => ({ ...one, enabled: true }))]) {
    const renamed = applyMappingToRecord(base, tried, options);
    const hits = keys.filter((key) => !same(key, base[key], renamed[key]) && same(key, renamed[key], reading[key])).length;
    if (!best || hits > best.hits) best = { renamed, hits };
  }
  if (!best) return;
  for (const key of keys) {
    // もう片側が触っていない欄は、置き換えの対象から外した欄かもしれない
    if (same(key, base[key], reading[key]) || same(key, base[key], best.renamed[key])) continue;
    // 作者が決める欄（退けた関係など）は、欄の決まりがもう片側の分を移している
    if (same(key, value[key], base[key])) value[key] = best.renamed[key];
  }
}

/**
 * 場所の方角・距離が2台の抽出で違うとき、新しいほうを今の値にし、もう片方を食い違いとして残す。
 * 1台で続けて抽出したとき（`settingsMerge.ts` の `mergeLocationRelations`）と同じ形にする——値だけを
 * 選ぶと、もう片方は記録も無く消え、話数だけが混ざる
 *
 * @returns 書き換えた欄。違いが無ければ undefined
 */
export function relationDisagreements(
  base: Fields,
  newer: Fields,
  older: Fields,
  value: Fields
): { relations: unknown[]; conflicts: unknown[] } | undefined {
  const keyOf = (one: Fields): string | undefined =>
    typeof one.target === "string" && typeof one.value === "string" && relationNeedsValue(one.kind as LocationRelationKind)
      ? JSON.stringify([one.kind, one.target.trim()])
      : undefined;
  const byKey = (record: Fields): Map<string | undefined, Fields> =>
    new Map(itemsOf(record, "relations").map((one) => [keyOf(one), one]));
  const [was, latest, other] = [byKey(base), byKey(newer), byKey(older)];
  const sameText = (left: unknown, right: unknown): boolean =>
    normalizeLocationName(String(left ?? "")) === normalizeLocationName(String(right ?? ""));

  let relations = Array.isArray(value.relations) ? [...(value.relations as unknown[])] : [];
  let conflicts = Array.isArray(value.conflicts) ? [...(value.conflicts as unknown[])] : [];
  let found = false;
  for (const [key, now] of latest) {
    const before = other.get(key);
    if (key === undefined || !before || now.authorLocked === true || before.authorLocked === true) continue;
    if (sameText(now.value, before.value)) continue;
    // 片側だけが変えた値は、欄の決まりがその側を採っている
    const old = was.get(key);
    if (old && (sameText(old.value, now.value) || sameText(old.value, before.value))) continue;
    found = true;
    const targetId = now.targetId ?? before.targetId ?? null;
    relations = relations.map((one) => (isRecord(one) && keyOf(one) === key ? { ...now, targetId } : one));
    const field = relationConflictField(now as unknown as LocationRelation);
    const seen = [now, before].map((one) => ({
      value: one.value as string,
      chapters: Array.isArray(one.chapters) ? [...(one.chapters as unknown[])] : [],
      ...(one.evidence ? { evidence: one.evidence } : {}),
    }));
    const open = conflicts.find((one): one is Fields => isRecord(one) && one.field === field);
    const added = seen.filter((one) => !textsOf(open?.values).includes(one.value));
    const next = {
      ...(open ?? { field, values: [], chapters: [], note: null, observations: [] }),
      values: [...textsOf(open?.values), ...added.map((one) => one.value)],
      observations: [...(open ? itemsOf(open, "observations") : []), ...added],
    };
    conflicts = open ? conflicts.map((one) => (one === open ? next : one)) : [...conflicts, next];
  }
  return found ? { relations, conflicts } : undefined;
}

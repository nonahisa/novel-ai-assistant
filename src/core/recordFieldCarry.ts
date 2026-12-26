import { CHARACTER_TEXT_FIELDS, type Character } from "../models/character";
import {
  normalizeLocationName,
  relationNeedsValue,
  type LocationRelation,
  type LocationRelationKind,
} from "../models/location";
import { isRecord } from "./isRecord";
import { applyMappingToRecord, applyMappingToText, buildRenameMapping } from "./nameRename";
import {
  markPersonalityChange,
  PERSONALITY_SEPARATOR,
  restorePersonalityFacet,
} from "./personalityFacets";
import { relationConflictField } from "./settingsMerge";

/**
 * 2台の設定資料を合わせるとき、欄ごとに見ただけでは分からないものを移す（設計書5.5.18「手直しの印の
 * 付かない操作」）。**純粋関数だけ。** 呼ぶのは `recordFieldMerge.ts`。
 */

type Fields = Record<string, unknown>;

/** 欄の決まりで見て、同じ中身か（`recordFieldMerge.ts` の `sameBy`） */
type SameField = (key: string, left: unknown, right: unknown) => boolean;

/** 総当たりする置き換えの組の上限（全体・姓・名・読み。中黒で3つに分かれる名前まで） */
const MAX_RENAME_PAIRS = 6;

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
 *
 * @returns 書き換えた欄と、作者の操作があったのに移せなかった欄（呼ぶ側が作者に訊く）
 */
export function carryDecisions(
  base: Fields,
  confirmed: Fields,
  reading: Fields,
  value: Fields,
  same: SameField
): { touched: ReadonlySet<string>; stuck: string[] } {
  if (typeof base.id !== "string" || !base.id.startsWith("char_")) return { touched: new Set(), stuck: [] };
  const start = { ...value };
  const unsure = isPastFacetUnsure(base, reading, value);
  const untouched = (key: string): boolean => same(key, base[key], confirmed[key]);
  const renamed = carryRename(base, reading, value, same, untouched);
  carrySettledConflicts(base, reading, value, untouched, renamed);
  // 面を手直しした側の並びが、もう片側の操作と合わないのは当たり前なので、そのときは手直しした側のまま
  const moved = !unsure && (carryPastFacets(base, reading, value, untouched) || !untouched("personalityFacets"));
  return {
    touched: new Set(Object.keys(value).filter((key) => value[key] !== start[key])),
    stuck: moved ? [] : ["personalityFacets"],
  };
}

/** 食い違いを「作中の変化」と決めた・「誤り」として落とした */
function carrySettledConflicts(
  base: Fields,
  reading: Fields,
  value: Fields,
  untouched: (key: string) => boolean,
  renamed: (text: string) => string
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
    const dropped = choices.filter((text) => newlyIn(nowRejected, wasRejected, field, text));
    const isText = (CHARACTER_TEXT_FIELDS as readonly string[]).includes(String(field));
    // 本体へ移すのは、作者がこの操作で決めた値だけ。操作のあとに抽出が進むと、もう片側の本体は抽出の読みに
    // なっているので、そのときは確定した変化の最後の値か、落とさなかった残りの1つから決める
    const written = reading[String(field)];
    const rest = choices.filter((text) => !nowRejected.has(at({ field, value: text })));
    // 認めた変化のうち、後ろの話の値。無ければ、誤りを落として残った1つ。前に認めただけの、食い違いに無い値は
    // （あとの抽出が言い方を詳しくしたものも）、作者がいま選んだ値ではないので見ない。食い違いに在る値は、
    // 前から認めていても見る（いまの操作で選んだ値かもしれない）
    const outside = itemsOf(base, "changes").filter(
      (one) => one.field === field && one.confirmed === true && !rest.includes(String(one.value))
    );
    const approved = itemsOf(reading, "changes").filter(
      (one) =>
        one.field === field &&
        one.confirmed === true &&
        (rest.includes(String(one.value)) ||
          !outside.some((old) => old.value === one.value || isReworded(old, one, "value")))
    );
    const decided = lastValue(approved) ?? (rest.length === 1 ? rest[0] : undefined);
    // 食い違いの値は名前の置き換えで変わらない。置き換えた形で本体に入っているときだけ、その形を採る
    // （置き換えのあとに選んだ値へ当てると、名前と同じ字まで変わる）
    const inNewName =
      decided !== undefined &&
      typeof written === "string" &&
      !written.includes(decided) &&
      written.includes(renamed(decided));
    const chosen =
      typeof written === "string" && rest.some((text) => text === written || renamed(text) === written)
        ? written
        : inNewName
          ? renamed(decided)
          : decided;
    const settledAsChange =
      !stillOpen &&
      // 誤りを落としたあと、前から認めていた値だけが残って片づいた形は、ここに入れない。作者が［変化］を押したのか、
      // あとの抽出が畳んだのかを、記録から見分けられない
      choices.some((text) => newlyIn(nowConfirmed, wasConfirmed, field, text)) &&
      // 本体を決められないなら、食い違いを残して作者に選んでもらう
      (!isText || !untouched(String(field)) || chosen !== undefined);
    if (!settledAsChange && dropped.length === 0) continue;

    if (open) {
      // 手直しした側で値が増えていれば、その値はまだ誰も決めていないので、食い違いのまま残す
      const added = textsOf(open.values).some((text) => !choices.includes(text));
      const left = textsOf(open.values).filter((text) => !dropped.includes(text));
      const next = {
        ...open,
        values: left,
        ...(Array.isArray(open.observations)
          ? { observations: itemsOf(open, "observations").filter((item) => !dropped.includes(String(item.value))) }
          : {}),
      };
      const solved = left.length < 2 || (settledAsChange && !added);
      value.conflicts = itemsOf(value, "conflicts").flatMap((one) => (one !== open ? [one] : solved ? [] : [next]));
    }
    if (dropped.length > 0 && Array.isArray(value.changes)) {
      const kept = (value.changes as unknown[]).filter(
        // 作者が認めた・作者が書いた変化は外さない（落とした値と食い違うので、あとで訊く）
        (one) =>
          !isRecord(one) ||
          one.confirmed === true ||
          one.source === "author" ||
          one.field !== field ||
          !dropped.includes(String(one.value))
      );
      if (kept.length < value.changes.length) value.changes = kept;
    }
    // 読みは名前に付くもの。名前も置き換えたなら、新しい名前の読みがもう入っている
    const ofOldName = field === "reading" && base.name !== value.name;
    // 落としただけの操作が本体を変えるのは、本体の値が誤りとされたときだけ（`dropConflictValue` と同じ）
    const was = base[String(field)];
    const bodyMoves =
      settledAsChange || (typeof was === "string" && [was, was.trim()].some((text) => nowRejected.has(at({ field, value: text }))));
    if (isText && !ofOldName && untouched(String(field)) && chosen !== undefined && !stillOpen && bodyMoves) {
      value[String(field)] = chosen;
    }
  }
}

/**
 * 変化のうち、いちばん後ろの話の値。話数が無ければ決められない。**違う値が同じ話で並んでも決めない**——画面は
 * 食い違いの話数で選ぶが、変化の記録では前からの話数と混ざるので、選んだ値を言い当てられない
 */
function lastValue(changes: readonly Fields[]): string | undefined {
  const read = changes.flatMap((one) => {
    const chapters = Array.isArray(one.chapters) ? (one.chapters as unknown[]).filter((item): item is number => typeof item === "number") : [];
    return typeof one.value === "string" && chapters.length > 0
      ? [{ value: one.value, last: Math.max(...chapters) }]
      : [];
  });
  const latest = Math.max(...read.map((one) => one.last));
  const values = new Set(read.filter((one) => one.last === latest).map((one) => one.value));
  return values.size === 1 ? [...values][0] : undefined;
}

/**
 * 抽出が言い方を詳しくした件か（「黒髪」→「短く切った黒髪」）。字が含まれるだけでなく、**元の件の話数を
 * 引き継いでいる**ことを見る。作者が元の件を誤りとして落としたあとに読んだ、字の似た別の値と分けるため
 */
export function isReworded(before: Fields, after: Fields, text: string): boolean {
  if (!holdsText(before, after, text)) return false;
  const [had, has] = [before.chapters, after.chapters];
  return Array.isArray(had) && Array.isArray(has) && had.length > 0 && had.every((one) => (has as unknown[]).includes(one));
}

/** `before` の字を、`after` がそっくり含むか（同じ字は数えない） */
function holdsText(before: Fields, after: Fields, text: string): boolean {
  const plain = (one: Fields): string => (typeof one[text] === "string" ? (one[text] as string).replace(/\s+/g, "") : "");
  const [old, now] = [plain(before), plain(after)];
  return old !== "" && old !== now && now.includes(old);
}

/**
 * 話数の無い古い件で、言い方が詳しくなったのか、字の似た別の件なのかを**決められない**か。`isReworded` は話数で
 * 見分けるので、話数が無いといつも「違う」と答える。作者の印が掛かっているときは、そう読まずに訊く
 */
export function mayBeReworded(before: Fields, after: Fields, text: string): boolean {
  const undated = !Array.isArray(before.chapters) || before.chapters.length === 0;
  return undated && holdsText(before, after, text);
}

/**
 * もう片側で過去の面にした・戻した面が、**話数が無くて、手直しした側のどの面か（もう片側の元のどの面か）を
 * 決められない**か。どちらかの側の抽出が、言い方を詳しくしたらしい形。移さずに済ませると、作者の操作が消える。
 * 変わった先の面が言い換わったらしいときも、古い言い方の面を足すと同じ性格が2つに割れるので、決められないとみなす
 */
function isPastFacetUnsure(base: Fields, reading: Fields, value: Fields): boolean {
  const [known, now, here] = [base, reading, value].map((one) => itemsOf(one, "personalityFacets"));
  const has = (list: readonly Fields[], one: Fields): boolean => list.some((item) => item.value === one.value);
  /** 詳しくなったらしい面。分かれる前からある別の面は、字を含んでいても違う */
  const candidates = (list: readonly Fields[], before: Fields): Fields[] =>
    list.filter((one) => !has(known, one) && mayBeReworded(before, one, "value"));
  const rewordedHere = (before: Fields): boolean => !has(here, before) && candidates(here, before).length > 0;
  /** 変わった先の面が、手直しした側と、もう片側とで言い方が違うらしいか */
  const isTargetUnsure = (next: unknown): boolean => {
    const target = known.find((one) => one.value === next);
    if (target) return rewordedHere(target);
    // もう片側で詳しくなったあとの言い方を指している。手直しした側にもその言い方が在れば、迷わない
    if (here.some((one) => one.value === next)) return false;
    return known.some((before) => !has(now, before) && candidates(now, before).some((one) => one.value === next));
  };
  return known.some((before) => {
    const after = now.find((one) => one.value === before.value);
    if (!after) return candidates(now, before).some((one) => one.supersededBy !== before.supersededBy);
    if (after.supersededBy === before.supersededBy) return false;
    return rewordedHere(before) || (typeof after.supersededBy === "string" && isTargetUnsure(after.supersededBy));
  });
}

/**
 * 性格の面を過去の面にした・戻した。変化の記録は、欄の決まり（`changes`）が先に移している。
 *
 * **そろって移せるときだけ移す。** 半分だけ移すと、過去の面と今の面がどちらも今の面になる
 *
 * @returns 移すものが無いか、移せたか
 */
function carryPastFacets(
  base: Fields,
  reading: Fields,
  value: Fields,
  untouched: (key: string) => boolean
): boolean {
  const now = itemsOf(reading, "personalityFacets");
  const known = itemsOf(base, "personalityFacets");
  const moved = known.flatMap((before) => {
    const after = now.find((one) => one.value === before.value) ??
      now.find((one) => !known.some((item) => item.value === one.value) && isReworded(before, one, "value"));
    return after && after.supersededBy !== before.supersededBy && typeof before.value === "string"
      ? [{ facet: before.value, was: before.supersededBy, next: after.supersededBy }]
      : [];
  });
  // 手で書いた資料の、形の違う面には触らない（操作の関数が投げる）
  const wellFormed = (list: unknown): boolean =>
    Array.isArray(list) && (list as unknown[]).every((one) => isRecord(one) && typeof one.value === "string" && Array.isArray(one.chapters));
  if (moved.length === 0) return true;
  if (!wellFormed(value.personalityFacets) || !wellFormed(reading.personalityFacets)) return false;

  let holder = { ...value, changes: [] } as unknown as Character;
  /** その面の、手直しした側での言い方。どちらかの側の抽出が言い方を詳しくしていても、同じ面を2つにしない */
  const calledHere = (text: string): string => {
    const has = (one: unknown): boolean => holder.personalityFacets.some((item) => item.value === one);
    if (has(text)) return text;
    const there = now.find((one) => one.value === text);
    const old =
      known.find((one) => one.value === text) ??
      known.find((one) => there && !now.some((item) => item.value === one.value) && isReworded(one, there, "value"));
    if (!old) return text;
    if (has(old.value)) return String(old.value);
    // 分かれる前からある別の面は、字を含んでいても（「優しいが臆病」と「臆病」）、詳しくした言い方ではない
    const here = itemsOf(holder as unknown as Fields, "personalityFacets").find(
      (one) => !known.some((item) => item.value === one.value) && isReworded(old, one, "value")
    );
    return here ? String(here.value) : text;
  };
  for (const { facet: name, was } of moved) {
    if (was === undefined) continue;
    const facet = calledHere(name);
    const restored = restorePersonalityFacet(holder, facet);
    if (!restored) return false;
    holder = restored.character;
  }
  const waiting = moved.filter(({ next }) => typeof next === "string").map(({ facet, next }) => ({ facet: calledHere(facet), next: calledHere(String(next)) }));
  // 回しながら後ろへ足す（新しい面が、さらに別の面へ変わっていることがある）
  for (const { next } of waiting) {
    // 変わった先が抽出の新しい面なら、作者が選んだ面なので一緒に移す
    if (holder.personalityFacets.some((one) => one.value === next)) continue;
    // あとの抽出が言い方を詳しくしていても、作者が選んだ言い方で移す
    const chosen =
      now.find((one) => one.value === next) ??
      now.find((one) => String(one.value).includes(next) && !known.some((old) => old.value === one.value));
    if (!chosen) return false;
    const { supersededBy: later, ...found } = chosen;
    const plain = { ...found, value: next };
    if (typeof later === "string") waiting.push({ facet: next, next: calledHere(later) });
    holder = {
      ...holder,
      personalityFacets: [...holder.personalityFacets, plain as unknown as Character["personalityFacets"][number]],
      personality: [holder.personality, next].filter(Boolean).join(PERSONALITY_SEPARATOR),
    };
  }
  // 続けて変わった面（臆病 → 勇敢 → 無謀）は、変わった先が今の面であるうちに、前から順に付ける
  while (waiting.length > 0) {
    const first = waiting.findIndex(({ facet }) => !waiting.some(({ next }) => next === facet));
    if (first < 0) return false;
    const [{ facet, next }] = waiting.splice(first, 1);
    const marked = markPersonalityChange(holder, facet, next);
    if (!marked) return false;
    holder = marked.character;
  }
  // 本体の文が面をつないだだけのものなら、面と一緒に直す。作者が書いた文には触らない。分かれる前が手で書いた
  // 文なら、いまの形がつないだ形と同じでも、作者が書き直したもの
  const composed = [base, value].every(isBodyOfFacets);
  value.personalityFacets = holder.personalityFacets;
  if (composed || untouched("personality")) value.personality = holder.personality;
  return true;
}

/** 本体の文が、いまの面をつないだだけのものか。**順は問わない**（過去の面を戻すと、本体では末尾に付く） */
function isBodyOfFacets(record: Fields): boolean {
  if (typeof record.personality !== "string") return false;
  // 面の値そのものに区切りの字が入っていることがあるので、面も割ってから比べる
  const split = (text: string): string[] => text.split(PERSONALITY_SEPARATOR).map((one) => one.trim());
  const written = split(record.personality);
  const facets = itemsOf(record, "personalityFacets")
    .filter((one) => !one.supersededBy)
    .flatMap((one) => split(String(one.value)));
  return written.length === facets.length && JSON.stringify(written.sort()) === JSON.stringify(facets.sort());
}

/**
 * 名前の置き換え。名前そのものは欄の決まりが移すので、ここでは紹介の中の名前・読み・関係の相手を直す。
 *
 * **もう片側の欄は採らず、分かれる前の欄へ同じ置き換えを当てる。** 置き換えのあとに抽出も走っていると、
 * もう片側の欄には抽出の読みが混ざっているため。どの組を当てたか（姓だけ、など）は作者が選び、資料には残らない。
 * **もう片側の欄を言い当てるのに要る組だけを当てる。** 選ばなかった組を当てると、「灯の番」の灯まで名前とみなして
 * 書き換える。1つも言い当てなければ、名前だけを替えた操作かもしれないので、文には触らない
 *
 * @returns 選んだ組を文へ当てる関数
 */
function carryRename(
  base: Fields,
  reading: Fields,
  value: Fields,
  same: SameField,
  untouched: (key: string) => boolean
): (text: string) => string {
  const asIs = (text: string): string => text;
  const [before, after] = [base.name, reading.name];
  if (typeof before !== "string" || typeof after !== "string" || before.trim() === "" || after.trim() === "") return asIs;
  if (before === after || value.name !== after) return asIs;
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
    return asIs;
  }
  const options = { newName: after, newReading, dropAliases: [before], applyCharacterLinks: true };
  const keys = Object.keys(base).filter((key) => key !== "name" && key !== "reading" && untouched(key));
  const choices = mapping.filter((one) => one.to !== "").slice(0, MAX_RENAME_PAIRS);
  // 組を1つも当てない形と比べる。別名から新しい名前が外れるのは、どの組を選んでも起きるので証拠にならない
  const plain = applyMappingToRecord(base, [], options);
  let best = { renamed: plain, hits: 0, size: 0, tried: [] as typeof choices };
  for (let bits = 1; bits < 1 << choices.length; bits++) {
    const tried = choices.map((one, index) => ({ ...one, enabled: (bits & (1 << index)) !== 0 }));
    const size = tried.filter((one) => one.enabled).length;
    const renamed = applyMappingToRecord(base, tried, options);
    const hits = keys.filter((key) => !same(key, plain[key], renamed[key]) && same(key, renamed[key], reading[key])).length;
    if (hits > best.hits || (hits === best.hits && size < best.size)) best = { renamed, hits, size, tried };
  }
  for (const key of keys) {
    // もう片側が触っていない欄は、置き換えの対象から外した欄かもしれない
    if (same(key, base[key], reading[key]) || same(key, base[key], best.renamed[key])) continue;
    // 作者が決める欄（退けた関係など）は、欄の決まりがもう片側の分を移している
    if (same(key, value[key], base[key])) value[key] = best.renamed[key];
  }
  return (text) => applyMappingToText(text, best.tried);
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
    const noted = (open ? itemsOf(open, "observations") : []).map((item) => {
      const again = seen.find((one) => one.value === item.value);
      if (!again || !Array.isArray(item.chapters)) return item;
      const chapters = [...new Set([...(item.chapters as unknown[]), ...again.chapters])] as number[];
      return { ...item, chapters: chapters.sort((left, right) => left - right) };
    });
    const next = {
      ...(open ?? { field, values: [], chapters: [], note: null, observations: [] }),
      values: [...textsOf(open?.values), ...added.map((one) => one.value)],
      observations: [...noted, ...added],
    };
    conflicts = open ? conflicts.map((one) => (one === open ? next : one)) : [...conflicts, next];
  }
  return found ? { relations, conflicts } : undefined;
}

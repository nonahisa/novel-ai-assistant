import type { Ability } from "../models/ability";
import type { Character } from "../models/character";
import { isCharacterTextField } from "../models/character";
import { fieldsFor, type CustomFieldSet } from "../models/customField";
import type { RecordChange, RecordConflict } from "../models/jsonValidation";
import { describeLocationRelation, type Location } from "../models/location";
import { membersOf, normalizeOrganizationName, type Organization } from "../models/organization";
import { WORLD_CATEGORY_LABELS, type WorldItem } from "../models/world";
import { buildAddressPairs, describeUse, type AddressUse } from "./addressPairs";
import { narrowToChapter, type AddressScope, type AddressToggle } from "./addressPairsView";
import { describeDwellings, splitDwellingChanges } from "./characterDwelling";
import { CHARACTER_FIELD_LABELS } from "./characterFieldLabels";
import { introductionOf } from "./characterIntroduction";
import { personalityToRead } from "./personalitySummary";
import { looksAsText } from "./characterLooks";
import { normalizeName } from "./characterMerge";
import { createNameResolver } from "./characterNameResolve";
import { settledGender } from "./gender";
import { buildLocationResolver } from "./locationConsistency";
import { PERSONALITY_SEPARATOR } from "./personalityFacets";
import { changedFields, changesOfField, heldChangesOfField, sortChanges } from "./recordChanges";
import { incomingRelations } from "./relationGraph";
import { describeRelationHistory, summarizeRelations, type RelationResolver } from "./relationHistory";
import { RELATION_KINDS, relationKind, type RelationKind } from "./relationLine";
import { foldSameChanges, formatChapters } from "./settingsMarkdown";
import type { SettingsKind } from "./settingsSummary";

/**
 * 設定資料の読む画面（設計書6.125。作者の決定 D0231・D0256）に出す中身を組む。
 *
 * **画面は並べるだけにする。** リンク先の引き当ても、関係の分け方も、何話から何話までかも
 * ここで決める（WebView のスクリプトは単体テストから触りにくい）。値は文字のまま渡す。
 *
 * リンクは、いまある記録だけで引く。AI は使わない。**資料に無い名前と、2つ以上に当たる名前は
 * リンクにしない**——違う資料へ飛ぶより、字のままのほうがよい。
 */

/** 読む画面が使う資料ぜんぶ */
export interface ReadingRecords {
  characters: readonly Character[];
  abilities: readonly Ability[];
  organizations: readonly Organization[];
  locations: readonly Location[];
  worldItems: readonly WorldItem[];
  customFields: CustomFieldSet;
}

export interface ReadingLink {
  kind: SettingsKind;
  id: string;
}

/** 文の一部。`link` があれば押せる */
export interface ReadingPiece {
  text: string;
  link?: ReadingLink;
}

export interface ReadingRow {
  label: string;
  pieces: ReadingPiece[];
}

/** 登場の帯の1こま。話数の多い作品では、1こまが何話ぶんかになる */
export interface ReadingStripCell {
  title: string;
  on: boolean;
}

export interface ReadingPerson {
  /** 相手。資料に無ければリンクが付かない */
  who: ReadingPiece;
  kind: RelationKind;
  /** いまの関係。相手の側にだけ書かれていれば先頭に「← 」が付く */
  relation: string;
  /** この人が相手を呼ぶときの、いまの呼び方 */
  calls: string;
  /** この人が相手から呼ばれるときの、いまの呼び方 */
  calledBy: string;
  /** 行を開いたときの内訳（何話から呼ぶか、関係の移り変わり、相手の側の記録） */
  details: string[];
}

export interface ReadingPeople {
  people: ReadingPerson[];
  /** 絞り込みのボタン。1種類しか無ければ空（押しても変わらない） */
  kinds: Array<{ kind: RelationKind; label: string }>;
  /** 開いている本文の話で絞っているときの断り。絞っていなければ空文字 */
  notice: string;
  /** 話の絞りの切り替え。本文から開いていなければ label は空文字 */
  toggle: AddressToggle;
}

export interface ReadingChange {
  label: string;
  /** いまの値（最後の話の値）と、その話 */
  latest: { when: string; value: string };
  /** 新しい話から順に並べる */
  items: Array<{ when: string; value: string; unconfirmed: boolean }>;
}

export type ReadingBlock =
  | { type: "text"; title: string; text: string }
  | { type: "rows"; title: string; rows: ReadingRow[] }
  | { type: "links"; title: string; count: string; items: Array<{ pieces: ReadingPiece[]; note: string }> }
  | { type: "people"; title: string; count: string; view: ReadingPeople }
  | { type: "changes"; title: string; changes: ReadingChange[] };

export interface ReadingPage {
  kind: SettingsKind;
  id: string;
  name: string;
  reading: string;
  /** 名前の下の1文（紹介） */
  lead: string;
  facts: ReadingRow[];
  strip: ReadingStripCell[];
  /** 作者の確認を待っている件数（食い違いと、根拠の無い変化） */
  checks: number;
  blocks: ReadingBlock[];
}

/** 読む画面の一覧の1件 */
export interface ReadingListItem {
  id: string;
  name: string;
  sub: string;
  /** 探すときに見る字（名前・読み・別名） */
  keys: string;
  isMob: boolean;
}

/** 帯のこまの上限。1000話の作品で1000こまを並べても、1こまが1ピクセルを割って見えない */
const STRIP_MAX_CELLS = 120;

export function buildReadingList(records: ReadingRecords): Record<SettingsKind, ReadingListItem[]> {
  const item = (
    record: { id: string; name: string; reading: string | null; aliases: readonly string[] },
    sub: string | null | undefined,
    isMob = false
  ): ReadingListItem => ({
    id: record.id,
    name: record.name,
    sub: sub?.trim() ?? "",
    keys: [record.name, record.reading ?? "", ...record.aliases].join("\n"),
    isMob,
  });
  const characters = records.characters.map((one) => item(one, one.role, one.isMob));
  return {
    // 目当ての人物の間にモブを挟まない（`buildCharacterListItems` と同じ並び）
    character: [...characters.filter((one) => !one.isMob), ...characters.filter((one) => one.isMob)],
    ability: records.abilities.map((one) => item(one, one.category)),
    organization: records.organizations.map((one) => item(one, one.category)),
    location: records.locations.map((one) => item(one, one.region)),
    world: records.worldItems.map((one) => item(one, one.group || WORLD_CATEGORY_LABELS[one.category])),
  };
}

/** 1件の読む画面。資料に無ければ undefined */
export function buildReadingPage(
  records: ReadingRecords,
  kind: SettingsKind,
  id: string,
  scope: AddressScope = { chapter: null, showAll: false }
): ReadingPage | undefined {
  const find = createFinder(records);
  switch (kind) {
    case "character": {
      const record = records.characters.find((one) => one.id === id);
      return record && characterPage(records, record, find, scope);
    }
    case "ability": {
      const record = records.abilities.find((one) => one.id === id);
      return record && abilityPage(records, record, find);
    }
    case "organization": {
      const record = records.organizations.find((one) => one.id === id);
      return record && organizationPage(records, record, find);
    }
    case "location": {
      const record = records.locations.find((one) => one.id === id);
      return record && locationPage(records, record, find);
    }
    case "world": {
      const record = records.worldItems.find((one) => one.id === id);
      return record && worldPage(records, record);
    }
  }
}

/** 判断を待っている物の数（食い違いと、根拠の無い変化のある項目）。編集の画面の「確認」も同じ数を出す */
export function checksOf(records: ReadingRecords, kind: SettingsKind, id: string): number {
  const group = {
    character: records.characters,
    ability: records.abilities,
    organization: records.organizations,
    location: records.locations,
    world: records.worldItems,
  }[kind] as ReadonlyArray<{ id: string; conflicts: readonly RecordConflict[] }>;
  const record = group.find((one) => one.id === id);
  if (!record) return 0;
  const character = kind === "character" ? records.characters.find((one) => one.id === id) : undefined;
  const held = new Set((character?.changes ?? []).map((change) => change.field));
  return (
    record.conflicts.length +
    [...held].filter((field) => character !== undefined && heldOf(character, field).length > 0).length
  );
}

// ---------------------------------------------------------------- 名前の引き当て

type Finder = Record<"character" | "ability" | "organization" | "location", (name: string, id?: string | null) => string | null>;

/** 名前から資料の番号を引く。無い・2つ以上に当たるときは null */
function createFinder(records: ReadingRecords): Finder {
  const people = createNameResolver(records.characters);
  const places = buildLocationResolver(records.locations);
  const characterIds = new Set(records.characters.map((one) => one.id));
  const abilityIds = new Set(records.abilities.map((one) => one.id));
  const ability = uniqueNames(records.abilities, normalizeName);
  const organization = uniqueNames(records.organizations, normalizeOrganizationName);
  return {
    character: (name, id) => (id && characterIds.has(id) ? id : people(name).id),
    ability: (name, id) => (id && abilityIds.has(id) ? id : ability(name)),
    organization: (name) => organization(name),
    location: (name, id) => places.resolve(name, id ?? null),
  };
}

function uniqueNames(
  records: ReadonlyArray<{ id: string; name: string; aliases: readonly string[] }>,
  normalize: (name: string) => string
): (name: string) => string | null {
  const owners = new Map<string, string | null>();
  for (const record of records) {
    for (const name of [record.name, ...record.aliases]) {
      const key = normalize(name);
      if (!key) continue;
      const known = owners.get(key);
      owners.set(key, known === undefined || known === record.id ? record.id : null);
    }
  }
  return (name) => owners.get(normalize(name)) ?? null;
}

const linked = (text: string, kind: SettingsKind, id: string | null): ReadingPiece =>
  id ? { text, link: { kind, id } } : { text };

function joined(pieces: readonly ReadingPiece[]): ReadingPiece[] {
  return pieces.flatMap((piece, index) => (index === 0 ? [piece] : [{ text: "、" }, piece]));
}

// ---------------------------------------------------------------- どの種類にも要るもの

const row = (label: string, value: string | null | undefined): ReadingRow => ({
  label,
  pieces: value?.trim() ? [{ text: value.trim() }] : [],
});
const filled = (rows: readonly ReadingRow[]): ReadingRow[] => rows.filter((one) => one.pieces.length > 0);

type AnyRecord = {
  id: string;
  name: string;
  reading: string | null;
  aliases: readonly string[];
  appearedChapters: readonly number[];
  authorNotes: string;
  conflicts: readonly RecordConflict[];
};

function pageOf(
  records: ReadingRecords,
  kind: SettingsKind,
  record: AnyRecord,
  parts: {
    lead: string | null;
    facts: ReadingRow[];
    custom: Record<string, string> | undefined;
    blocks: ReadingBlock[];
  }
): ReadingPage {
  const custom = filled(
    fieldsFor(records.customFields, kind).map((definition) =>
      row(definition.label, parts.custom?.[definition.key])
    )
  );
  return {
    kind,
    id: record.id,
    name: record.name,
    reading: record.reading?.trim() ?? "",
    lead: parts.lead?.trim() ?? "",
    facts: filled([
      ...parts.facts,
      row("別名", record.aliases.join("、")),
      row("登場", appearanceText(record.appearedChapters)),
    ]),
    strip: stripOf(record.appearedChapters, lastChapterOf(records)),
    checks: checksOf(records, kind, record.id),
    blocks: [
      ...parts.blocks,
      { type: "rows" as const, title: "そのほかの項目", rows: custom },
      { type: "text" as const, title: "作者メモ", text: record.authorNotes.trim() },
    ].filter(hasContent),
  };
}

function hasContent(block: ReadingBlock): boolean {
  switch (block.type) {
    case "text":
      return block.text !== "";
    case "rows":
      return block.rows.length > 0;
    case "links":
      return block.items.length > 0;
    case "people":
      // 話で絞って空になったときは残す。節ごと消すと、絞りを外すボタンも一緒に消える
      return block.view.people.length > 0 || block.view.notice !== "";
    case "changes":
      return block.changes.length > 0;
  }
}

function chaptersOf(chapters: readonly number[]): number[] {
  return [...new Set(chapters.filter((at) => Number.isSafeInteger(at)))].sort((a, b) => a - b);
}

/** 「57話（第1話〜第60話）」。1話だけなら「第3話」 */
function appearanceText(raw: readonly number[]): string {
  const chapters = chaptersOf(raw);
  if (chapters.length === 0) return "";
  if (chapters.length === 1) return `第${chapters[0]}話`;
  return `${chapters.length}話（第${chapters[0]}話〜第${chapters[chapters.length - 1]}話）`;
}

/** 資料に出てくるいちばん後ろの話。帯の右端になる */
function lastChapterOf(records: ReadingRecords): number {
  let last = 0;
  for (const group of [
    records.characters,
    records.abilities,
    records.organizations,
    records.locations,
    records.worldItems,
  ]) {
    for (const record of group) for (const at of chaptersOf(record.appearedChapters)) last = Math.max(last, at);
  }
  return last;
}

function stripOf(raw: readonly number[], last: number): ReadingStripCell[] {
  const chapters = new Set(chaptersOf(raw));
  if (chapters.size === 0 || last < 2) return [];
  const size = Math.ceil(last / STRIP_MAX_CELLS);
  const cells: ReadingStripCell[] = [];
  for (let from = 1; from <= last; from += size) {
    const to = Math.min(last, from + size - 1);
    let on = false;
    for (let at = from; at <= to; at += 1) if (chapters.has(at)) on = true;
    cells.push({ title: from === to ? `第${from}話` : `第${from}話〜第${to}話`, on });
  }
  return cells;
}

// ---------------------------------------------------------------- 人物

function characterPage(
  records: ReadingRecords,
  character: Character,
  find: Finder,
  scope: AddressScope
): ReadingPage {
  const affiliation = character.affiliation?.trim() ?? "";
  const people = peopleOf(records.characters, character, scope);
  const split = splitDwellingChanges(character, records.characters);
  const own = split.dwellers.length > 0 ? split.own : character.changes;
  const abilities = abilitiesOf(records.abilities, character, find);
  return pageOf(records, "character", character, {
    lead: introductionOf(character),
    facts: [
      row("役割", character.role),
      { label: "所属", pieces: affiliation ? [linked(affiliation, "organization", find.organization(affiliation))] : [] },
      row("性別", character.gender),
      row("一人称", character.firstPerson.default),
      ...describeDwellings(character, records.characters).map((line) => row(line.label, line.value)),
    ],
    custom: character.customFields,
    blocks: [
      {
        type: "rows",
        title: "人となり",
        rows: filled([
          row("性格", personalityToRead(character) ?? facetsAsText(character.personality)),
          row("口調", facetsAsText(character.speechStyle)),
          row("外見", character.appearance),
          row("容姿の細目", looksAsText(character.physical)),
          { label: "能力", pieces: abilities },
        ]),
      },
      {
        type: "people",
        title: "関係と呼び方",
        count: people.people.length > 0 ? `${people.people.length}人` : "",
        view: people,
      },
      { type: "changes", title: "作中での変化", changes: changesView(character, own) },
      ...(split.dwelling.length > 0
        ? [
            {
              type: "changes" as const,
              title: `入っている心（${split.dwellers.map((one) => one.name).join("・")}）の記述`,
              changes: changesView(character, split.dwelling, 1),
            },
          ]
        : []),
    ],
  });
}

/** 面を「／」でつないだ文章を、読める文にする。面が1つなら、書かれたまま出す */
function facetsAsText(body: string | null): string {
  const parts = (body ?? "")
    .split(PERSONALITY_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  return parts.map((part) => (/[。！？!?…」』）)]$/u.test(part) ? part : `${part}。`)).join("");
}

/** 人物の側の記録と、能力の側の使い手の、どちらに書かれていても出す */
function abilitiesOf(abilities: readonly Ability[], character: Character, find: Finder): ReadingPiece[] {
  const pieces: ReadingPiece[] = [];
  const shown = new Set<string>();
  for (const held of character.abilities) {
    const id = find.ability(held.name, held.abilityId);
    if (shown.has(id ?? held.name)) continue;
    shown.add(id ?? held.name);
    pieces.push(linked(held.mastery === "習得済み" ? held.name : `${held.name}（${held.mastery}）`, "ability", id));
  }
  for (const ability of abilities) {
    if (shown.has(ability.id) || !ability.userIds.includes(character.id)) continue;
    pieces.push(linked(ability.name, "ability", ability.id));
  }
  return joined(pieces);
}

function heldOf(character: Character, field: string): RecordChange[] {
  return heldChangesOfField(
    character.changes,
    field,
    isCharacterTextField(field) ? character[field] : null
  );
}

/** @param atLeast 何件から出すか。1件だけの項目は変わっていないので、ふつうは2件から */
function changesView(character: Character, changes: RecordChange[], atLeast = 2): ReadingChange[] {
  const fields =
    atLeast < 2 ? [...new Set(changes.map((change) => change.field))] : changedFields(changes);
  return fields.flatMap((field) => {
    const held = new Set(heldOf(character, field));
    const items = foldSameChanges(sortChanges(changesOfField(changes, field)))
      .map((change) => ({
        when: change.chapters.length > 0 ? formatChapters(change.chapters) : "それ以前",
        value: change.value,
        unconfirmed: held.has(change),
      }))
      .reverse();
    // 同じ話の同じ値が2度記録されていただけなら、変わっていない
    if (items.length < atLeast) return [];
    const latest = items.find((item) => !item.unconfirmed) ?? items[0];
    return [
      {
        label: CHARACTER_FIELD_LABELS[field] ?? field,
        latest: { when: latest.when, value: latest.value },
        items,
      },
    ];
  });
}

// ---------------------------------------------------------------- 関係と呼び方

interface PersonDraft extends ReadingPerson {
  chapters: number;
}

/**
 * 相手1人を1行にまとめる。関係はお互いの記録から、呼び方は呼び合いの記録から引く。
 * 自分が相手になっている呼び方（抽出の取り違え）は出さない（編集の画面の「要確認」で見る）
 */
function peopleOf(
  characters: readonly Character[],
  character: Character,
  scope: AddressScope
): ReadingPeople {
  const resolve = createNameResolver(characters);
  const byId = new Map(characters.map((one) => [one.id, one]));
  const drafts = new Map<string, PersonDraft>();
  const at = (id: string | null, name: string): PersonDraft => {
    const key = id ? `id:${id}` : `name:${name}`;
    const known = drafts.get(key);
    if (known) return known;
    const record = id ? byId.get(id) : undefined;
    const made: PersonDraft = {
      who: linked(record?.name ?? name, "character", record?.id ?? null),
      kind: "other",
      relation: "",
      calls: "",
      calledBy: "",
      details: [],
      chapters: record ? chaptersOf(record.appearedChapters).length : 0,
    };
    drafts.set(key, made);
    return made;
  };

  // 引き当ては呼び合い・相手の側の記録と同じにする。違うと、同じ相手が2行に分かれる
  const target: RelationResolver = (name) => {
    const found = byId.get(resolve(name).id ?? "");
    return found ? { id: found.id, gender: settledGender(found) } : null;
  };
  for (const entry of summarizeRelations(character.relations, target)) {
    const id = resolve(entry.name).id;
    if (id === character.id) continue;
    const person = at(id, entry.name);
    person.relation = entry.main.text;
    person.kind = relationKind(entry.main.text);
    if (entry.main.firstChapter !== null) {
      person.details.push(`関係：${entry.main.text}（第${entry.main.firstChapter}話から）`);
    }
    if (entry.others.length > 0) {
      person.details.push(`関係の移り変わり：${describeRelationHistory(entry.others)}`);
    }
  }
  for (const [fromId, words] of backRelations(characters, character.id)) {
    const person = at(fromId, "");
    if (!person.relation) {
      person.relation = `← ${words[0]}`;
      person.kind = relationKind(words[0]);
    }
    person.details.push(`${person.who.text}の記録では：${words.join("、")}`);
  }

  const all = buildAddressPairs(characters);
  const filtered = scope.chapter !== null && !scope.showAll;
  const usable = filtered ? narrowToChapter(all.usable, scope.chapter!, characters) : all.usable;
  for (const pair of usable) {
    if (pair.fromId === character.id) {
      const person = at(pair.toId, pair.toName);
      person.calls = currentTerm(pair.uses);
      person.details.push(`呼ぶとき：${pair.uses.map(describeUse).join("、")}`);
    } else if (pair.toId === character.id) {
      const person = at(pair.fromId, pair.fromName);
      person.calledBy = currentTerm(pair.uses);
      person.details.push(`呼ばれるとき：${pair.uses.map(describeUse).join("、")}`);
    }
  }

  const here = (person: PersonDraft): boolean => {
    if (!filtered || !person.who.link) return true;
    const chapters = byId.get(person.who.link.id)?.appearedChapters ?? [];
    // 登場話の無い人物は「まだ数えていない」だけのことがある（`pairsInChapter` と同じ）
    return chapters.length === 0 || chapters.includes(scope.chapter!);
  };
  const before = drafts.size;
  const people = [...drafts.values()]
    .filter(here)
    .sort(
      (a, b) =>
        Number(b.calls !== "") + Number(b.calledBy !== "") - Number(a.calls !== "") - Number(a.calledBy !== "") ||
        b.chapters - a.chapters
    )
    .map(({ chapters: _chapters, ...person }) => person);
  const kinds = RELATION_KINDS.filter(({ kind }) => people.some((person) => person.kind === kind));

  return {
    people,
    kinds: kinds.length > 1 ? kinds.map(({ kind, label }) => ({ kind, label })) : [],
    notice: filtered && (before > 0 || people.length > 0)
      ? people.length > 0
        ? `第${scope.chapter}話に出る人だけを出しています。`
        : `第${scope.chapter}話には、関係や呼び方のある人が出ていません。`
      : "",
    toggle:
      scope.chapter === null || before === 0
        ? { label: "", all: false }
        : filtered
          ? { label: "全部を見る", all: true }
          : { label: `第${scope.chapter}話に出る人だけ`, all: false },
  };
}

function backRelations(characters: readonly Character[], targetId: string): Map<string, string[]> {
  const words = new Map<string, string[]>();
  for (const entry of incomingRelations(characters, targetId)) {
    const known = words.get(entry.fromId) ?? [];
    if (!known.includes(entry.relation)) known.push(entry.relation);
    words.set(entry.fromId, known);
  }
  return words;
}

/** いまの呼び方。いちばん後に始まったものを採る。前に使っていた呼び方しか無ければ、そう添える */
function currentTerm(uses: readonly AddressUse[]): string {
  const current = uses.filter((use) => use.status === "current");
  let picked: AddressUse | undefined;
  for (const use of current.length > 0 ? current : uses) {
    if (!picked || (use.firstChapter ?? -1) > (picked.firstChapter ?? -1)) picked = use;
  }
  if (!picked) return "";
  return current.length > 0 ? `「${picked.term}」` : `「${picked.term}」（前の呼び方）`;
}

// ---------------------------------------------------------------- 能力・組織・場所・世界観

function abilityPage(records: ReadingRecords, ability: Ability, find: Finder): ReadingPage {
  const users: ReadingPiece[] = [];
  const shown = new Set<string>();
  const add = (name: string, id: string | null): void => {
    if (shown.has(id ?? name)) return;
    shown.add(id ?? name);
    users.push(linked(id ? records.characters.find((one) => one.id === id)!.name : name, "character", id));
  };
  for (const id of ability.userIds) if (find.character("", id) === id) add("", id);
  for (const name of ability.userNames) add(name, find.character(name));
  for (const character of records.characters) {
    if (character.abilities.some((held) => find.ability(held.name, held.abilityId) === ability.id)) {
      add(character.name, character.id);
    }
  }
  return pageOf(records, "ability", ability, {
    lead: ability.summary,
    facts: [row("分類", ability.category), { label: "使い手", pieces: joined(users) }],
    custom: ability.customFields,
    blocks: [
      {
        type: "rows",
        title: "決まり",
        rows: filled([
          row("説明", ability.description),
          row("代償", ability.cost),
          row("制約", ability.limitation),
        ]),
      },
    ],
  });
}

function organizationPage(records: ReadingRecords, organization: Organization, find: Finder): ReadingPage {
  const parent = organization.parent?.trim() ?? "";
  const parentId = parent ? find.organization(parent) : null;
  const members = records.characters.filter((one) => membersOf(organization, [one]).length > 0);
  const children = records.organizations.filter(
    (one) => one.id !== organization.id && one.parent && find.organization(one.parent) === organization.id
  );
  return pageOf(records, "organization", organization, {
    lead: organization.summary,
    facts: [
      row("種別", organization.category),
      {
        label: "上位組織",
        pieces: parent ? [linked(parent, "organization", parentId === organization.id ? null : parentId)] : [],
      },
    ],
    custom: organization.customFields,
    blocks: [
      { type: "text", title: "説明", text: organization.description?.trim() ?? "" },
      {
        type: "links",
        title: "所属する人物",
        count: `${members.length}人`,
        items: members.map((one) => ({
          pieces: [linked(one.name, "character", one.id)],
          note: one.role?.trim() ?? "",
        })),
      },
      {
        type: "links",
        title: "下の組織",
        count: "",
        items: children.map((one) => ({
          pieces: [linked(one.name, "organization", one.id)],
          note: one.category?.trim() ?? "",
        })),
      },
      sameName("location", "同じ名前の場所", find.location(organization.name), organization.name),
    ],
  });
}

function locationPage(records: ReadingRecords, location: Location, find: Finder): ReadingPage {
  const region = location.region?.trim() ?? "";
  const regionId = region ? find.location(region) : null;
  const placed = (location.relations ?? []).map((relation) => {
    const id = find.location(relation.target, relation.targetId);
    const text = describeLocationRelation(relation);
    return {
      pieces: [
        linked(relation.target, "location", id === location.id ? null : id),
        { text: text.slice(relation.target.length) },
      ],
      note: relation.chapters.length > 0 ? formatChapters(relation.chapters) : "",
    };
  });
  const back = records.locations.flatMap((other) =>
    other.id === location.id
      ? []
      : (other.relations ?? [])
          .filter((relation) => find.location(relation.target, relation.targetId) === location.id)
          .map((relation) => ({
            pieces: [
              linked(other.name, "location", other.id),
              { text: `は${describeLocationRelation(relation)}` },
            ],
            note: relation.chapters.length > 0 ? formatChapters(relation.chapters) : "",
          }))
  );
  return pageOf(records, "location", location, {
    lead: location.summary,
    facts: [
      {
        label: "地域",
        pieces: region ? [linked(region, "location", regionId === location.id ? null : regionId)] : [],
      },
    ],
    custom: location.customFields,
    blocks: [
      { type: "text", title: "説明", text: location.description?.trim() ?? "" },
      { type: "links", title: "位置", count: "", items: [...placed, ...back] },
      sameName("organization", "同じ名前の組織", find.organization(location.name), location.name),
    ],
  });
}

function sameName(kind: SettingsKind, title: string, id: string | null, name: string): ReadingBlock {
  return {
    type: "links",
    title,
    count: "",
    items: id ? [{ pieces: [linked(name, kind, id)], note: "" }] : [],
  };
}

function worldPage(records: ReadingRecords, item: WorldItem): ReadingPage {
  const siblings = item.group
    ? records.worldItems.filter(
        (one) => one.id !== item.id && one.group === item.group && one.category === item.category
      )
    : [];
  return pageOf(records, "world", item, {
    lead: null,
    facts: [row("分類", WORLD_CATEGORY_LABELS[item.category]), row("まとまり", item.group)],
    custom: item.customFields,
    blocks: [
      { type: "text", title: "内容", text: item.description?.trim() ?? "" },
      {
        type: "links",
        title: "同じまとまり",
        count: "",
        items: siblings.map((one) => ({ pieces: [linked(one.name, "world", one.id)], note: "" })),
      },
    ],
  });
}

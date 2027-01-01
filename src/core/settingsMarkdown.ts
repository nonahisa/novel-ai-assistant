import type { Ability, AbilitySystem } from "../models/ability";
import { describeLocationRelation, type Location } from "../models/location";
import type { Character, PersonalityFacet } from "../models/character";
import {
  PERSONALITY_SEPARATOR,
  activeFacets,
  isBodyComposedOfFacets,
} from "./personalityFacets";
import { introductionOf } from "./characterIntroduction";
import { relationKeyOf, relationLines, type RelationResolver } from "./relationHistory";
import type { AiNote } from "../models/aiNote";
import type { CustomFieldDefinition } from "../models/customField";
import { membersOf, type Organization } from "../models/organization";
import type {
  ConflictObservation,
  RecordChange,
  RecordConflict,
} from "../models/jsonValidation";
import { changedFields, changesOfField, sortChanges } from "./recordChanges";
import { describeResemblance } from "./characterResemblance";
import { arrangeWorldGroups } from "./worldGrouping";
import {
  WORLD_CATEGORIES,
  WORLD_CATEGORY_LABELS,
  type WorldItem,
} from "../models/world";
import { firstChapter } from "./firstChapter";

/**
 * 設定資料としてそのまま渡せるMarkdownを組み立てる。
 *
 * 生成のたびにファイル全体を書き直すため、
 * 作者が手を入れる前提の文書ではない。
 * 手を入れたい記述は各JSONの authorNotes / exportNote に書く。
 */

export interface SettingsMarkdownOptions {
  /** 作品名。見出しに使う */
  workTitle: string;
  /** 公開範囲。指定した水準までを出力する */
  spoilerLevel?: "public" | "staff_only" | "author_only";
  /** 作者が足した項目の定義。人物一覧でのみ使う */
  customFields?: CustomFieldDefinition[];
  /**
   * 人物以外の追加項目の定義（2026-09-23〜）。種類ごと。
   * 無ければ追加項目の行を出さない（これまでの資料と同じ）
   */
  customFieldsByKind?: Partial<
    Record<"ability" | "organization" | "location" | "world", CustomFieldDefinition[]>
  >;
}

/**
 * 追加項目の行。定義された順に並べ、値の無いものは出さない（人物と同じ）。
 */
function customFieldLines(
  values: Record<string, string> | undefined,
  definitions: CustomFieldDefinition[] | undefined
): string[] {
  const lines: string[] = [];
  for (const field of definitions ?? []) {
    const value = values?.[field.key]?.trim();
    if (value) lines.push(`- **${field.label}**: ${value}`);
  }
  return lines;
}

const SPOILER_ORDER: Record<string, number> = {
  public: 0,
  staff_only: 1,
  author_only: 2,
};

/**
 * 指定した公開範囲に含めてよいか。
 *
 * 提供先別の書き出し（`settingsExportProfiles.ts`、設計書6.75）も同じ
 * 判断を要る。**写しを作らない**——片方だけ直すと「編集部向けには出ないのに
 * 全部入りには出る」といったずれが、画面を見比べるまで分からない。
 */
export function isVisibleAtSpoilerLevel(
  level: string,
  limit: SettingsMarkdownOptions["spoilerLevel"]
): boolean {
  const max = SPOILER_ORDER[limit ?? "author_only"] ?? 2;
  return (SPOILER_ORDER[level] ?? 0) <= max;
}

/**
 * 能力一覧。
 *
 * 総称は作品側の呼称を使う。現代ものを書いているのに
 * 「魔法一覧」と表示されるのを避けるため。
 */
export function buildAbilityMarkdown(
  abilities: Ability[],
  system: AbilitySystem,
  options: SettingsMarkdownOptions
): string {
  const visible = abilities.filter((ability) =>
    isVisibleAtSpoilerLevel(ability.spoilerLevel, options.spoilerLevel)
  );
  const term = system.abilityTerm || "能力";
  const lines: string[] = [`# ${options.workTitle} ${term}一覧`, ""];

  if (system.description) {
    lines.push(system.description, "");
  }
  if (system.rules.length > 0) {
    lines.push(`## ${term}の規則`, "");
    for (const rule of system.rules) lines.push(`- ${rule}`);
    lines.push("");
  }
  if (system.authorNotes.trim()) {
    lines.push("## 作者メモ", "", system.authorNotes.trim(), "");
  }

  if (visible.length === 0) {
    lines.push(`まだ${term}が登録されていません。`, "");
    return lines.join("\n");
  }

  for (const [category, items] of groupByCategory(visible)) {
    lines.push(`## ${category}`, "");
    for (const ability of items) {
      lines.push(
        ...describeAbility(ability, options.customFieldsByKind?.ability)
      );
    }
  }

  return lines.join("\n");
}

function describeAbility(
  ability: Ability,
  customFields: CustomFieldDefinition[] = []
): string[] {
  const lines: string[] = [];
  const reading = ability.reading ? `（${ability.reading}）` : "";
  lines.push(`### ${ability.name}${reading}`, "");

  if (ability.summary) {
    lines.push(ability.summary, "");
  }

  if (ability.aliases.length > 0) {
    lines.push(`- **別名**: ${ability.aliases.join("、")}`);
  }
  if (ability.description) lines.push(`- **効果**: ${ability.description}`);
  if (ability.cost) lines.push(`- **代償**: ${ability.cost}`);
  if (ability.limitation) lines.push(`- **制約**: ${ability.limitation}`);
  if (ability.userNames.length > 0) {
    lines.push(`- **使い手**: ${ability.userNames.join("、")}`);
  }
  lines.push(...customFieldLines(ability.customFields, customFields));
  if (ability.appearedChapters.length > 0) {
    lines.push(`- **登場話**: ${formatChapters(ability.appearedChapters)}`);
  }
  if (ability.status === "未登場") {
    lines.push("- **状態**: 未登場（設定のみ）");
  }
  if (ability.exportNote.trim()) {
    lines.push(`- **補足**: ${ability.exportNote.trim()}`);
  }
  // 作者の判断待ちを資料に残す。黙って片方だけ載せない
  for (const conflict of ability.conflicts) {
    lines.push(
      `- **変化かもしれない（${conflict.field}）**: ${describeConflictValues(conflict)}`
    );
  }
  lines.push(...aiNoteLines(ability.aiNotes));
  lines.push("");
  return lines;
}

/**
 * 承認済みの掘り下げメモ。
 *
 * 引用形式にして、抽出した事実と見た目で区別する。
 * 掘り下げは本文からの解釈であり、根拠の逐語照合ができない。
 * 事実と同じ体裁で並べると、作者が読み返したときに
 * どこまでが本文に書いてあることなのか分からなくなる。
 *
 * 提供先別の書き出し（6.75）も同じ体裁で並べるので公開している。
 */
export function aiNoteLines(notes: AiNote[]): string[] {
  if (notes.length === 0) return [];

  const lines: string[] = ["", "**AIによる掘り下げ**（作者が承認したもの。本文からの解釈を含みます）", ""];
  for (const note of notes) {
    const label = [note.topic || "全体", note.model].filter((p) => p).join(" / ");
    lines.push(`> _${label}_`, ">");
    for (const line of note.text.split("\n")) {
      lines.push(`> ${line}`);
    }
    lines.push("");
  }
  return lines;
}

/**
 * 組織一覧。上位組織ごとにまとめる。
 *
 * 所属する人物も出す。人物一覧は所属で章を分けているので、
 * 組織側からも辿れるようにすると、どちらから読んでも繋がる。
 */
export function buildOrganizationMarkdown(
  organizations: Organization[],
  characters: Array<{ name: string; affiliation: string | null }>,
  options: SettingsMarkdownOptions
): string {
  const visible = organizations.filter((organization) =>
    isVisibleAtSpoilerLevel(organization.spoilerLevel, options.spoilerLevel)
  );
  const lines: string[] = [`# ${options.workTitle} 組織一覧`, ""];

  if (visible.length === 0) {
    lines.push("まだ組織が登録されていません。", "");
    return lines.join("\n");
  }

  for (const [parent, items] of groupByParent(visible)) {
    lines.push(`## ${parent}`, "");
    for (const organization of items) {
      const reading = organization.reading ? `（${organization.reading}）` : "";
      lines.push(`### ${organization.name}${reading}`, "");
      if (organization.summary) {
        lines.push(organization.summary, "");
      }
      if (organization.aliases.length > 0) {
        lines.push(`- **別名**: ${organization.aliases.join("、")}`);
      }
      if (organization.category) {
        lines.push(`- **種別**: ${organization.category}`);
      }
      if (organization.description) {
        lines.push(`- **説明**: ${organization.description}`);
      }
      const members = membersOf(organization, characters);
      if (members.length > 0) {
        lines.push(`- **所属する人物**: ${members.join("、")}`);
      }
      lines.push(
        ...customFieldLines(
          organization.customFields,
          options.customFieldsByKind?.organization
        )
      );
      if (organization.appearedChapters.length > 0) {
        lines.push(
          `- **登場話**: ${formatChapters(organization.appearedChapters)}`
        );
      }
      if (organization.status === "未登場") {
        lines.push("- **状態**: 未登場（設定のみ）");
      }
      if (organization.exportNote.trim()) {
        lines.push(`- **補足**: ${organization.exportNote.trim()}`);
      }
      for (const conflict of organization.conflicts) {
        lines.push(
          `- **変化かもしれない（${conflict.field}）**: ${describeConflictValues(conflict)}`
        );
      }
      lines.push(...aiNoteLines(organization.aiNotes));
      lines.push("");
    }
  }

  return lines.join("\n");
}

/**
 * 上位組織ごとに分ける。
 * 上位が読み取れなかった組織は末尾へまとめ、
 * 「上位組織なし」という架空の組織があるように見せない。
 */
function groupByParent(
  organizations: Organization[]
): Map<string, Organization[]> {
  const groups = new Map<string, Organization[]>();
  const others: Organization[] = [];

  for (const organization of organizations) {
    const parent = organization.parent?.trim();
    if (!parent) {
      others.push(organization);
      continue;
    }
    const list = groups.get(parent) ?? [];
    list.push(organization);
    groups.set(parent, list);
  }

  if (others.length > 0) groups.set("上位組織の記載なし", others);
  return groups;
}

/**
 * 世界観一覧。分類ごとにまとめる。
 *
 * 並びは `WORLD_CATEGORIES` の順に固定する。名前順や件数順にすると、
 * 抽出のたびに節の位置が入れ替わり、作者が場所を覚えられない。
 * 該当が1件も無い分類の見出しは出さない。
 */
export function buildWorldMarkdown(
  items: WorldItem[],
  options: SettingsMarkdownOptions
): string {
  const visible = items.filter((item) =>
    isVisibleAtSpoilerLevel(item.spoilerLevel, options.spoilerLevel)
  );
  const lines: string[] = [`# ${options.workTitle} 世界観`, ""];

  if (visible.length === 0) {
    lines.push("まだ世界観が登録されていません。", "");
    return lines.join("\n");
  }

  for (const category of WORLD_CATEGORIES) {
    const group = visible.filter((item) => item.category === category);
    if (group.length === 0) continue;

    lines.push(`## ${WORLD_CATEGORY_LABELS[category]}`, "");
    for (const { heading, item, first } of arrangeWorldGroups(group).flatMap((part) =>
      part.items.map((item, index) => ({ heading: part.heading, item, first: index === 0 }))
    )) {
      // まとまりのある項目は、その見出しの下に1段下げて並べる（設計書6.5.14）
      if (heading !== null && first) lines.push(`### ${heading}`, "");
      const level = heading === null ? "###" : "####";
      // 読みを持つのは基本「固有の用語」だけ。見出しには要らないので、
      // 他の種別と同じく「あれば出す」に留める
      const reading = item.reading ? `（${item.reading}）` : "";
      lines.push(`${level} ${item.name}${reading}`, "");
      if (item.description) {
        lines.push(item.description, "");
      }
      if (item.aliases.length > 0) {
        lines.push(`- **別の言い方**: ${item.aliases.join("、")}`);
      }
      lines.push(
        ...customFieldLines(item.customFields, options.customFieldsByKind?.world)
      );
      if (item.appearedChapters.length > 0) {
        lines.push(`- **登場話**: ${formatChapters(item.appearedChapters)}`);
      }
      if (item.exportNote.trim()) {
        lines.push(`- **補足**: ${item.exportNote.trim()}`);
      }
      for (const conflict of item.conflicts) {
        lines.push(
          `- **変化かもしれない（${conflict.field}）**: ${describeConflictValues(conflict)}`
        );
      }
      lines.push(...aiNoteLines(item.aiNotes));
      lines.push("");
    }
  }

  return lines.join("\n");
}

/** 場所一覧。地域ごとにまとめる */
export function buildLocationMarkdown(
  locations: Location[],
  options: SettingsMarkdownOptions
): string {
  const visible = locations.filter((location) =>
    isVisibleAtSpoilerLevel(location.spoilerLevel, options.spoilerLevel)
  );
  const lines: string[] = [`# ${options.workTitle} 場所一覧`, ""];

  if (visible.length === 0) {
    lines.push("まだ場所が登録されていません。", "");
    return lines.join("\n");
  }

  for (const [region, items] of groupByRegion(visible)) {
    lines.push(`## ${region}`, "");
    for (const location of items) {
      const reading = location.reading ? `（${location.reading}）` : "";
      lines.push(`### ${location.name}${reading}`, "");
      if (location.summary) {
        lines.push(location.summary, "");
      }
      if (location.aliases.length > 0) {
        lines.push(`- **別名**: ${location.aliases.join("、")}`);
      }
      if (location.description) {
        lines.push(`- **説明**: ${location.description}`);
      }
      // 位置関係（設計書6.93.7）。パネルの欄と同じ書き方で並べる
      // （`describeLocationRelation`）。地図の絵は描かない
      const relations = location.relations ?? [];
      if (relations.length > 0) {
        lines.push(
          `- **位置関係**: ${relations.map(describeLocationRelation).join("／")}`
        );
      }
      lines.push(
        ...customFieldLines(
          location.customFields,
          options.customFieldsByKind?.location
        )
      );
      if (location.appearedChapters.length > 0) {
        lines.push(`- **登場話**: ${formatChapters(location.appearedChapters)}`);
      }
      if (location.status === "未登場") {
        lines.push("- **状態**: 未登場（設定のみ）");
      }
      if (location.exportNote.trim()) {
        lines.push(`- **補足**: ${location.exportNote.trim()}`);
      }
      for (const conflict of location.conflicts) {
        lines.push(
          `- **変化かもしれない（${conflict.field}）**: ${describeConflictValues(conflict)}`
        );
      }
      lines.push(...aiNoteLines(location.aiNotes));
      lines.push("");
    }
  }

  return lines.join("\n");
}

/**
 * 登場人物一覧。
 * モブは末尾へまとめ、ネームドキャラを探す妨げにしない。
 */
export function buildCharacterMarkdown(
  characters: Character[],
  options: SettingsMarkdownOptions
): string {
  const visible = characters.filter((character) =>
    isVisibleAtSpoilerLevel(character.spoilerLevel, options.spoilerLevel)
  );
  const named = visible.filter((character) => !character.isMob);
  const mobs = visible.filter((character) => character.isMob);

  const lines: string[] = [`# ${options.workTitle} 登場人物一覧`, ""];

  if (visible.length === 0) {
    lines.push("まだ登場人物が登録されていません。", "");
    return lines.join("\n");
  }

  const relationKey = relationKeyOf(characters);
  // 所属ごとにまとめる。人数が増えると、名前だけ並んでいても
  // 誰がどの立場なのか掴めなくなるため
  for (const [affiliation, members] of groupByAffiliation(named)) {
    lines.push(`## ${affiliation}`, "");
    for (const character of members) {
      lines.push(...describeCharacter(character, options.customFields ?? [], relationKey));
    }
  }

  if (mobs.length > 0) {
    lines.push("## モブ・集団", "");
    for (const character of mobs) {
      const chapters =
        character.appearedChapters.length > 0
          ? `（${formatChapters(character.appearedChapters)}）`
          : "";
      lines.push(`- ${character.name}${chapters}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * 所属ごとに分ける。
 * 所属が読み取れなかった人物は末尾へまとめ、
 * 「所属不明」という架空の組織があるように見せない。
 */
function groupByAffiliation(characters: Character[]): Map<string, Character[]> {
  const groups = new Map<string, Character[]>();
  const others: Character[] = [];

  for (const character of characters) {
    const affiliation = character.affiliation?.trim();
    if (!affiliation) {
      others.push(character);
      continue;
    }
    const list = groups.get(affiliation) ?? [];
    list.push(character);
    groups.set(affiliation, list);
  }

  if (others.length > 0) groups.set("所属の記載なし", others);
  return groups;
}

function describeCharacter(
  character: Character,
  customFields: CustomFieldDefinition[],
  relationKey: RelationResolver
): string[] {
  const lines: string[] = [];
  const reading = character.reading ? `（${character.reading}）` : "";
  lines.push(`### ${character.name}${reading}`, "");

  // 一目で誰なのか分かる1行を先頭に置く
  const introduction = introductionOf(character);
  if (introduction) {
    lines.push(introduction, "");
  }

  if (character.aliases.length > 0) {
    lines.push(`- **別名**: ${character.aliases.join("、")}`);
  }
  if (character.gender) lines.push(`- **性別**: ${character.gender}`);
  if (character.role) lines.push(`- **役割**: ${character.role}`);
  if (character.personality) {
    // 面ごとに積んだ性格（2026-09-24 夜）は、どの話で見えた面かを添える。
    // 本体が面の外で書き換えられていたら、本体の文章をそのまま載せる
    const facets = isBodyComposedOfFacets(character)
      ? describePersonalityFacets(activeFacets(character.personalityFacets))
      : "";
    lines.push(`- **性格**: ${facets || character.personality}`);
  }
  if (character.speechStyle) {
    // 口調（2026-09-25）も性格と同じ書き方にする。面の形は同じなので、
    // 性格の面を調べる関数へ口調の組を渡して見る
    const speech = {
      personality: character.speechStyle,
      personalityFacets: character.speechStyleFacets ?? [],
    };
    const facets = isBodyComposedOfFacets(speech)
      ? describePersonalityFacets(activeFacets(speech.personalityFacets))
      : "";
    lines.push(`- **口調**: ${facets || character.speechStyle}`);
  }
  if (character.appearance) lines.push(`- **外見**: ${character.appearance}`);
  if (character.firstPerson.default) {
    const variants = character.firstPerson.variants
      .map((variant) =>
        variant.context ? `${variant.form}（${variant.context}）` : variant.form
      )
      .join("、");
    lines.push(
      `- **一人称**: ${character.firstPerson.default}` +
        (variants ? `／${variants}` : "")
    );
  }
  if (character.defaultSecondPerson) {
    lines.push(`- **二人称**: ${character.defaultSecondPerson}`);
  }

  // 呼び分けは作品の要。相手ごとにまとめて残す
  for (const term of character.addressTerms) {
    const forms = term.forms
      .map((form) => {
        const period = formatPeriod(form.firstChapter, form.lastChapter);
        const context = form.context ? `／${form.context}` : "";
        const past = form.status === "past" ? "（現在は使われない）" : "";
        return `${form.term}${period}${context}${past}`;
      })
      .join("、");
    if (forms) {
      lines.push(`- **${term.targetName}への呼称**: ${forms}`);
    }
  }

  if (character.abilities.length > 0) {
    const abilities = character.abilities
      .map((ability) =>
        ability.mastery === "習得済み"
          ? ability.name
          : `${ability.name}（${ability.mastery}）`
      )
      .join("、");
    lines.push(`- **能力**: ${abilities}`);
  }
  if (character.relations.length > 0) {
    // 同じ相手への関係は1つに選び、残りは話の順に並べる（作者の答え 2026-12-29、D0176）
    const { current, history } = relationLines(character.relations, relationKey);
    if (current) lines.push(`- **関係**: ${current}`);
    if (history) lines.push(`- **関係の移り変わり**: ${history}`);
  }
  // 作者が足した項目。定義された順に並べ、値の無い人物では出さない
  for (const field of customFields) {
    const value = character.customFields[field.key]?.trim();
    if (value) lines.push(`- **${field.label}**: ${value}`);
  }

  if (character.appearedChapters.length > 0) {
    lines.push(`- **登場話**: ${formatChapters(character.appearedChapters)}`);
  }
  if (character.status === "未登場") {
    lines.push("- **状態**: 未登場（設定のみ）");
  }
  if (character.exportNote.trim()) {
    lines.push(`- **補足**: ${character.exportNote.trim()}`);
  }
  // 作者が確定させた変化を、判断待ちの食い違いより先に置く。
  // こちらは事実として読んでよいものなので、疑いの残るものと混ぜない
  for (const field of changedFields(character.changes)) {
    lines.push(
      `- **変化（${field}）**: ${describeChangeValues(
        changesOfField(character.changes, field)
      )}`
    );
  }
  for (const conflict of character.conflicts) {
    lines.push(
      `- **変化かもしれない（${conflict.field}）**: ${describeConflictValues(conflict)}`
    );
  }
  lines.push(...aiNoteLines(character.aiNotes));
  lines.push("");
  return lines;
}

/**
 * 食い違いを「作中での変化」として読める形にする。
 *
 * **小説では登場人物が作中で変わる。** 髪を切る、立場が変わる、口調が変わる。
 * 値が2つ並んでいるだけでは、AIの取り違えなのか作中での変化なのか
 * 読み分けられない。**話数と並べれば読み分けられる**（作者の指摘、2026-08-11）。
 *
 *   黒髪（それ以前）→ 銀髪（第7話）
 *
 * 話数の無い値を「それ以前」と書くのは、
 * 食い違いに気づく前から入っていた値で、どの話で書かれたかの記録が無いためである。
 * 推測で埋めると、書いていない話まで含んだ表示になってしまう。
 */
export function describeConflictValues(conflict: RecordConflict): string {
  const observations = conflict.observations;
  if (!observations || observations.length === 0) {
    // 古いデータには値ごとの話数が無い。これまでどおり値だけを並べる
    return conflict.values.join(" / ");
  }
  // 話数を持たなかった頃のデータに新しい値が足されると、記録は一部の値にしか
  // 付かない。**記録のある値だけを並べると、既にあった食い違いが表示から消える。**
  // 値は必ず全部出す。記録の無いものは「それ以前」として扱う
  const missing: ConflictObservation[] = conflict.values
    .filter((value) => !observations.some((item) => item.value === value))
    .map((value) => ({ value, chapters: [] as number[] }));

  return [...observations, ...missing]
    .sort((a, b) => firstChapter(a.chapters) - firstChapter(b.chapters))
    .map((item) => {
      const chapters =
        item.chapters.length > 0 ? formatChapters(item.chapters) : "それ以前";
      // 別の人物の記述に似ていた値には、その相手を添える（精査 F4）。
      // 「変化かもしれない」とだけ出すと、取り違えだと作者が見抜けない
      const resembles = item.resembles
        ? `。${describeResemblance(item.resembles)}`
        : "";
      return `${item.value}（${chapters}${resembles}）`;
    })
    // 全角の閉じ括弧が右に余白を持つので、矢印の前に空白は入れない
    .join("→ ");
}

/**
 * 作中での変化を1行にする。
 *
 * 書き方は `describeConflictValues` と揃える。作者にとっては同じ「変化」で
 * あり、確定したかどうかが違うだけなので、読み方まで変えない。
 *
 *   黒髪（それ以前）→ 銀髪（第7話）
 *
 * **同じ話の同じ値は1件にまとめて見せる**（作者の指摘、2026-09-06）。
 * 第1話の変化に、紹介・役割・性格が2回ずつ並んでいた。畳むのは**読むとき
 * だけ**で、台帳の `changes` からは消さない（追記だけの原則。抽出のたびに
 * 同じ値が積まれることはあっても、記録そのものは作者の資産である）。
 *
 * **同じ値でも話が違えば残す。** 「黒髪→銀髪→黒髪」は、戻ったという変化
 * であり、畳むと物語の動きが消える。
 */
export function describeChangeValues(changes: RecordChange[]): string {
  return foldSameChanges(sortChanges(changes))
    .map((change) => {
      const chapters =
        change.chapters.length > 0
          ? formatChapters(change.chapters)
          : "それ以前";
      return `${change.value}（${chapters}）`;
    })
    // 全角の閉じ括弧が右に余白を持つので、矢印の前に空白は入れない
    .join("→ ");
}

/**
 * 同じ話・同じ値の変化を1件にまとめる（表示のためだけの処理）。
 *
 * **並び順は変えない。** 畳むのは隣り合ったものだけでなく、同じ組み合わせ
 * が離れて記録されていることもあるので、見た組み合わせを覚えておいて
 * 2件目以降を落とす。
 */
export function foldSameChanges(changes: RecordChange[]): RecordChange[] {
  const seen = new Set<string>();
  return changes.filter((change) => {
    // 区切りは、値に現れない文字にする（「村の少女 1」という値と、
    // 「村の少女」の第1話とを取り違えないため）。**NULはエスケープで書く**
    // ——生の制御文字を置くと、gitやgrepがこのファイルをバイナリとして扱う
    const key = `${change.value}\u0000${[...change.chapters]
      .sort((left, right) => left - right)
      .join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 性格の面を「面（第1話）／面（第5話）」の形にする（2026-09-24 夜）。
 * 話を持たない面（面の仕組みより前からあった値）には話数を付けない。
 * 設定資料集と設定資料パネルが同じ書き方をする。
 */
export function describePersonalityFacets(
  facets: readonly PersonalityFacet[]
): string {
  return facets
    .map((facet) =>
      facet.chapters.length > 0
        ? `${facet.value}（${formatChapters(facet.chapters)}）`
        : facet.value
    )
    .join(PERSONALITY_SEPARATOR);
}

/** 連番は範囲にまとめる。「1, 2, 3, 7」→「1〜3, 7」 */
export function formatChapters(chapters: number[]): string {
  const sorted = [...new Set(chapters)].sort((a, b) => a - b);
  if (sorted.length === 0) return "";

  const parts: string[] = [];
  let start = sorted[0];
  let previous = sorted[0];

  for (const chapter of sorted.slice(1)) {
    if (chapter === previous + 1) {
      previous = chapter;
      continue;
    }
    parts.push(formatRange(start, previous));
    start = chapter;
    previous = chapter;
  }
  parts.push(formatRange(start, previous));
  return `第${parts.join("、")}話`;
}

function formatRange(start: number, end: number): string {
  if (start === end) return String(start);
  // 2話だけの連続を「1〜2」と書くより「1、2」の方が読みやすい
  if (end - start === 1) return `${start}、${end}`;
  return `${start}〜${end}`;
}

/** 呼称が使われていた期間。提供先別の書き出し（6.75）も同じ書き方をする */
export function formatPeriod(
  firstChapter: number | null,
  lastChapter: number | null
): string {
  if (firstChapter === null && lastChapter === null) return "";
  if (firstChapter !== null && lastChapter === null) {
    return `（第${firstChapter}話〜）`;
  }
  if (firstChapter === null) return `（〜第${lastChapter}話）`;
  if (firstChapter === lastChapter) return `（第${firstChapter}話）`;
  return `（第${firstChapter}〜${lastChapter}話）`;
}

function groupByCategory(abilities: Ability[]): Array<[string, Ability[]]> {
  const groups = new Map<string, Ability[]>();
  for (const ability of abilities) {
    const key = ability.category?.trim() || "分類なし";
    const list = groups.get(key) ?? [];
    list.push(ability);
    groups.set(key, list);
  }
  return sortGroups(groups, "分類なし");
}

function groupByRegion(locations: Location[]): Array<[string, Location[]]> {
  const groups = new Map<string, Location[]>();
  for (const location of locations) {
    const key = location.region?.trim() || "地域未設定";
    const list = groups.get(key) ?? [];
    list.push(location);
    groups.set(key, list);
  }
  return sortGroups(groups, "地域未設定");
}

/** 分類済みを先に、未分類を末尾へ置く */
function sortGroups<T>(
  groups: Map<string, T[]>,
  fallbackKey: string
): Array<[string, T[]]> {
  return [...groups.entries()].sort(([a], [b]) => {
    if (a === fallbackKey) return 1;
    if (b === fallbackKey) return -1;
    return a.localeCompare(b, "ja");
  });
}

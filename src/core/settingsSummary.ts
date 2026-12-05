import type { Character } from "../models/character";
import type { Ability, AbilitySystem } from "../models/ability";
import { describeLocationRelation, type Location } from "../models/location";
import type { Organization } from "../models/organization";
import type { CustomFieldDefinition } from "../models/customField";
import { WORLD_CATEGORY_LABELS, type WorldItem } from "../models/world";
import { describeChangeValues, formatChapters } from "./settingsMarkdown";
import { hashText } from "./hash";
import { changesOfField } from "./recordChanges";
import { describeDwellings, splitDwellingChanges } from "./characterDwelling";
import {
  describeInvolvement,
  scoreCharacterChanges,
} from "./changeSignificance";

/**
 * 1件分の設定を、人が読める短い文章にする。
 *
 * AIへ「現在の設定」として渡す用途。JSONをそのまま渡すと
 * 空の項目やid・ハッシュのような内部事情まで読ませることになり、
 * 肝心の内容が埋もれる。値の入っている項目だけを並べる。
 */

/**
 * 組織は場所の手前に置く。人物の所属から辿る流れに合わせる。
 * 世界観は末尾に置く。個々の人物・場所を見たあとに読むものであり、
 * 探し物として開かれる回数がいちばん少ない。
 */
export type SettingsKind =
  | "character"
  | "ability"
  | "organization"
  | "location"
  | "world";

export const SETTINGS_KINDS: SettingsKind[] = [
  "character",
  "ability",
  "organization",
  "location",
  "world",
];

export const KIND_LABELS: Record<SettingsKind, string> = {
  character: "登場人物",
  ability: "能力",
  organization: "組織",
  location: "場所",
  world: "世界観",
};

export function describeCharacter(
  character: Character,
  customFields: CustomFieldDefinition[] = [],
  options: {
    /**
     * 変化の記録を渡さない（AIで再読込に作者の留意点があるとき。作者の裁定
     * 2026-10-15 の6、`describeEnrichTarget`）。既定は渡す——相談（P-18）では
     * 変化もどれも事実として要る
     */
    omitChanges?: boolean;
    /**
     * 各話あらすじの本文。関与度の「あらすじの半分以上に名前が出る +5」に使う
     * （`changeSignificance.ts` の `characterCentrality`、2026-10-17）。
     * 渡さなければその加点は付かない（主人公の印の加点は人物だけで決まる）
     */
    synopses?: readonly string[];
    /**
     * 同じ作品の人物（2026-10-18）。宿り（設計書6.5.13）の行を出し、体の記録に
     * 混ざった心の側の記述を、本人の変化と分けて渡すのに使う。渡さなければ
     * 宿りの行は出ず、変化は今までどおり全部を本人の変化として渡す
     */
    characters?: readonly Character[];
  } = {}
): string {
  const lines: string[] = [`名前: ${character.name}`];
  push(lines, "紹介", character.summary);
  push(lines, "別名", character.aliases.join("、"));
  push(lines, "読み", character.reading);
  push(lines, "性別", character.gender);
  push(lines, "所属", character.affiliation);
  push(lines, "役割", character.role);
  push(lines, "性格", character.personality);
  // 口調（2026-09-25）。矛盾検知・相談の材料になる。古い資料には無い
  push(lines, "口調", character.speechStyle ?? null);
  push(lines, "外見", character.appearance);
  push(lines, "一人称", character.firstPerson.default);

  if (character.firstPerson.variants.length > 0) {
    push(
      lines,
      "一人称の使い分け",
      character.firstPerson.variants
        .map((v) => `${v.form}（${v.context ?? "場面不明"}）`)
        .join("、")
    );
  }
  if (character.relations.length > 0) {
    push(
      lines,
      "関係",
      character.relations.map((r) => `${r.name}=${r.relation}`).join("、")
    );
  }
  // 宿り（2026-10-18）。どの心がどの体にいるかを、心の側にも体の側にも書く。
  // 書かないと、AIは「体を共有＝同じ人物」と読み、紹介に前世と今を混ぜる
  for (const line of options.characters ? describeDwellings(character, options.characters) : []) {
    push(lines, line.label, line.value);
  }
  if (character.abilities.length > 0) {
    push(
      lines,
      "能力",
      character.abilities.map((a) => `${a.name}（${a.mastery}）`).join("、")
    );
  }
  if (character.addressTerms.length > 0) {
    push(
      lines,
      "呼称",
      character.addressTerms
        .map(
          (term) =>
            `${term.targetName}を「${term.forms
              .map((form) => form.term)
              .join("」「")}」`
        )
        .join("、")
    );
  }
  // 作中での変化は、AIにも渡す。項目の値だけを見せると
  // 「今の姿」しか分からず、過去の話について相談したときに食い違う。
  //
  // **関与度を添えて、高い順に並べる**（`changeSignificance.ts`）。
  // 紹介は80字しかないので、どの変化に紙幅を使うかをここで示す。
  // **変化そのものは低いものも全部渡す。** 相談（P-18）ではどれも事実であり、
  // ふるいにかけると「髪を切った話」を聞かれたときに答えられなくなる
  //
  // 体の記録に混ざった心の側の記述（宿り、2026-10-18）は、本人の変化から外して
  // 別の行で渡す。消すと相談で「前世」の話に答えられなくなる
  const split = options.characters
    ? splitDwellingChanges(character, options.characters)
    : { own: character.changes, dwelling: [], dwellers: [] };
  for (const significance of options.omitChanges
    ? []
    : scoreCharacterChanges(character, {
        synopses: options.synopses,
        characters: options.characters,
      })) {
    const values = describeChangeValues(
      changesOfField(split.own, significance.field)
    );
    push(
      lines,
      `変化（${significance.field}）`,
      `${values}［${describeInvolvement(significance)}］`
    );
  }
  if (!options.omitChanges && split.dwelling.length > 0) {
    const who = split.dwellers.map((dweller) => dweller.name).join("・");
    // 1件だけの記述も渡す（本人の変化と違い「変わったか」を問わない。心の過去そのもの）
    for (const field of [...new Set(split.dwelling.map((entry) => entry.field))]) {
      push(
        lines,
        `入っている心（${who}）の記述（${field}）`,
        describeChangeValues(changesOfField(split.dwelling, field))
      );
    }
  }
  // 作者が足した項目は、定義された順に並べる。
  // 値が入っていないものは出さない（AIに「なし」と読ませないため）
  for (const field of customFields) {
    push(lines, field.label, character.customFields[field.key] ?? null);
  }
  push(lines, "登場話", formatChapters(character.appearedChapters));
  push(lines, "作者メモ", character.authorNotes);
  return lines.join("\n");
}

export function describeAbility(
  ability: Ability,
  system?: AbilitySystem
): string {
  const lines: string[] = [`名前: ${ability.name}`];
  push(lines, "紹介", ability.summary);
  push(lines, "別名", ability.aliases.join("、"));
  push(lines, "読み", ability.reading);
  push(lines, "分類", ability.category);
  push(lines, "説明", ability.description);
  push(lines, "代償", ability.cost);
  push(lines, "制約", ability.limitation);
  push(lines, "使い手", ability.userNames.join("、"));
  push(lines, "登場話", formatChapters(ability.appearedChapters));
  push(lines, "作者メモ", ability.authorNotes);
  if (system) {
    push(lines, "この作品での総称", system.abilityTerm);
    if (system.rules.length > 0) {
      push(lines, "体系の規則", system.rules.join(" / "));
    }
  }
  return lines.join("\n");
}

/**
 * 組織の説明。所属する人物も添える。
 *
 * 所属は人物側の `affiliation` にしかない。組織だけを見ても
 * 誰がいるのか分からないので、ここで引いて渡す。
 */
export function describeOrganization(
  organization: Organization,
  memberNames: string[] = []
): string {
  const lines: string[] = [`名前: ${organization.name}`];
  push(lines, "紹介", organization.summary);
  push(lines, "別名", organization.aliases.join("、"));
  push(lines, "読み", organization.reading);
  push(lines, "種別", organization.category);
  push(lines, "上位組織", organization.parent);
  push(lines, "説明", organization.description);
  push(lines, "所属する人物", memberNames.join("、"));
  push(lines, "登場話", formatChapters(organization.appearedChapters));
  push(lines, "作者メモ", organization.authorNotes);
  return lines.join("\n");
}

export function describeLocation(location: Location): string {
  const lines: string[] = [`名前: ${location.name}`];
  push(lines, "紹介", location.summary);
  push(lines, "別名", location.aliases.join("、"));
  push(lines, "読み", location.reading);
  push(lines, "地域", location.region);
  // **位置関係も渡す**（設計書6.93.5、順3）。渡さないと、矛盾検知（P-12）は
  // 「港の北」と決めた設定を知らないまま、本文だけで移動や位置を読む。
  // 書き方はパネルの欄・設定資料集と同じ `describeLocationRelation` に揃え、
  // 1行に「／」でつなぐ（設定資料集の「位置関係」の行と同じ形）。
  // 関係の無い場所は行を出さず、これまでの文面と1文字も変えない
  push(
    lines,
    "位置関係",
    (location.relations ?? []).map(describeLocationRelation).join("／")
  );
  push(lines, "説明", location.description);
  push(lines, "登場話", formatChapters(location.appearedChapters));
  push(lines, "作者メモ", location.authorNotes);
  return lines.join("\n");
}

export function describeWorldItem(item: WorldItem): string {
  const lines: string[] = [`見出し: ${item.name}`];
  push(lines, "分類", WORLD_CATEGORY_LABELS[item.category]);
  push(lines, "別の言い方", item.aliases.join("、"));
  push(lines, "内容", item.description);
  push(lines, "登場話", formatChapters(item.appearedChapters));
  push(lines, "作者メモ", item.authorNotes);
  return lines.join("\n");
}

function push(lines: string[], label: string, value: string | null): void {
  // 空の項目を「なし」と書くと、AIがそれを事実として扱いかねない
  if (!value || !value.trim()) return;
  lines.push(`${label}: ${value.trim()}`);
}

/**
 * 設定の「中身」から作る短い指紋。矛盾検知のキャッシュ鍵に使う。
 *
 * **更新時刻ではなく中身で見る。** 抽出は中身が同じでも `updatedAt` を
 * 書き換えるため、時刻を混ぜると抽出を回すたびに全チャンクのキャッシュが
 * 飛ぶ（人物の行だけ `updatedAt` が混ざっていた。設計書6.27.6）。
 * ここで描き出す文章はプロンプトへ渡る形そのものなので、
 * これが同じなら答えも変わらない。
 */
export function settingsFingerprint(options: {
  people: readonly Character[];
  places: readonly Location[];
  worldItems: readonly WorldItem[];
  /** 矛盾検知の材料に載る組織・能力（2026-11-15）。省くと混ぜない */
  organizations?: readonly Organization[];
  abilities?: readonly Ability[];
}): string {
  const parts: unknown[] = [
    options.people.map((c) => [c.id, describeCharacter(c, [])]),
    options.places.map((l) => [l.id, describeLocation(l)]),
    options.worldItems.map((w) => [w.id, describeWorldItem(w)]),
  ];
  // **渡されたときだけ足す。** 渡さない呼び手の指紋は以前と同じままにする。
  // 空の並びでも渡されたら足す——矛盾検知は材料の形が変わったので、
  // 組織・能力を持たない作品でも一度は作り直してよい（版も上げてある）
  if (options.organizations || options.abilities) {
    parts.push(
      (options.organizations ?? []).map((o) => [o.id, describeOrganization(o)]),
      (options.abilities ?? []).map((a) => [a.id, describeAbility(a)])
    );
  }
  return hashText(JSON.stringify(parts)).slice(0, 16);
}

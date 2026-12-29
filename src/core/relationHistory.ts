import { relationFirstChapter } from "../models/character";
import { normalizeName } from "./characterMerge";
import { settledGender, type GenderSource } from "./gender";
import { headWord, pickRelation, type DatedRelation } from "./relationLine";

/**
 * 同じ相手への関係がいくつもあるとき、いまの関係を1つ選び、残りを移り変わりとして話の順に並べる
 * （作者の答え 2026-12-29、D0176③。設計書6.38.7）。
 *
 * **記録は書き換えない。** 見せるときに毎回選ぶ。選んだ結果を保存すると、選ばれなかった関係を
 * 消すか、二重に持つことになる。前に作った資料にも、抽出し直さずに効く。
 * 選び方（`pickRelation`）は相関図の線と同じ
 */
export interface RelationSummary {
  /** 相手の名前（この人物の記録に最初に書かれた形） */
  name: string;
  main: DatedRelation;
  /**
   * 選んだもののほかの関係。始まった話の順で、話の分からないものは先頭。
   * 言い添えだけが違うもの（「息子」と「息子（跡取り）」）は、先に始まった1つにまとめる
   */
  others: DatedRelation[];
}

/** 名前から引いた相手。`gender` は「男性」「女性」に決まっているときだけ */
export interface RelationTarget {
  id: string;
  gender: string | null;
}
export type RelationResolver = (name: string) => RelationTarget | null;

/**
 * 人物の関係を、相手ごとにまとめる。
 *
 * @param resolve 名前から相手を引く（別名を1人に寄せる）。引けなければ null
 */
export function summarizeRelations(
  relations: ReadonlyArray<{ name: string; relation: string; firstChapter?: number }>,
  resolve: RelationResolver = () => null
): RelationSummary[] {
  const groups = new Map<string, { name: string; gender: string | null; items: DatedRelation[] }>();
  for (const relation of relations) {
    const name = relation.name.trim();
    const text = relation.relation.trim();
    if (!name || !text) continue;
    const target = resolve(name);
    const key = target === null ? `name:${name}` : `id:${target.id}`;
    const group = groups.get(key) ?? { name, gender: target?.gender ?? null, items: [] };
    group.items.push({ text, firstChapter: relationFirstChapter(relation) });
    groups.set(key, group);
  }
  return [...groups.values()].map(({ name, gender, items }) => {
    const main = pickRelation(items, gender)!;
    const seen = new Set([headWord(main.text)]);
    const others = items
      .filter((item) => item !== main)
      .map((item, index) => ({ item, index }))
      .sort((a, b) => (a.item.firstChapter ?? -1) - (b.item.firstChapter ?? -1) || a.index - b.index)
      .map(({ item }) => item)
      .filter((item) => {
        const word = headWord(item.text);
        if (seen.has(word)) return false;
        seen.add(word);
        return true;
      });
    return { name, main, others };
  });
}

/** 「第3話 家庭教師 → 第12話 命の恩人」。話の分からないものは言葉だけ */
export function describeRelationHistory(others: readonly DatedRelation[]): string {
  return others
    .map((entry) => (entry.firstChapter === null ? entry.text : `第${entry.firstChapter}話 ${entry.text}`))
    .join(" → ");
}

/** 資料に並べる2行。関係が無い・移り変わりが無いときは空文字 */
export function relationLines(
  relations: Parameters<typeof summarizeRelations>[0],
  resolve: RelationResolver
): { current: string; history: string } {
  const summaries = summarizeRelations(relations, resolve);
  return {
    current: summaries.map((entry) => `${entry.name}（${entry.main.text}）`).join("、"),
    history: summaries
      .filter((entry) => entry.others.length > 0)
      .map((entry) => `${entry.name}（${describeRelationHistory(entry.others)}）`)
      .join("、"),
  };
}

/**
 * 名前と別名から人物を引く。**2人に当たる名前は引かない**（別の人の関係を1つにまとめないため）
 */
export function relationKeyOf(
  characters: ReadonlyArray<GenderSource & { id: string; name: string; aliases: readonly string[] }>
): RelationResolver {
  const owners = new Map<string, RelationTarget | null>();
  for (const character of characters) {
    const target: RelationTarget = { id: character.id, gender: settledGender(character) };
    for (const name of [character.name, ...character.aliases]) {
      const key = normalizeName(name);
      if (!key) continue;
      const known = owners.get(key);
      owners.set(key, known === undefined || known?.id === target.id ? target : null);
    }
  }
  return (name) => owners.get(normalizeName(name)) ?? null;
}

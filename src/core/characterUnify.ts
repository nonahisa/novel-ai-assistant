import type { Character, NarratorMark } from "../models/character";
import { pruneAliasReadings } from "../models/aliasReading";
import { unifyPhysical } from "./characterLooks";
import { mergeChangeLists, mergeConflicts } from "../models/jsonValidation";
import { dwellingBlockedNames, unifyDwellings } from "./characterDwelling";
import {
  dedupeRelations,
  normalizeName,
  normalizeSpacing,
} from "./characterMerge";

/**
 * 同一人物として登録されてしまった2件を1件にまとめる。
 *
 * **作者が書いた内容は絶対に失わない。** 片方にしかない記述は残し、
 * 両方にある場合も捨てずに併記する。まとめる操作は作者の判断だが、
 * 「まとめたら作者メモが消えた」は取り返しがつかない。
 *
 * 取り下げる側のファイルは呼び出し側が回復用の場所へ退避する
 * （`CharacterStore.retire`）。消さないのは、別人をまとめてしまったときに
 * 元へ戻せるようにするため。
 */

export interface UnifyResult {
  /** まとめた結果。keep 側のIDを引き継ぐ */
  unified: Character;
  /** 取り下げる側のID */
  retiredId: string;
}

export function unifyCharacters(
  keep: Character,
  absorb: Character,
  /**
   * まとめる2人以外の、いま存在するレコード。
   *
   * **そこに載っている「名前」は別名にしない**（設計書6.5.9）。
   * 別人の名前が別名に残ると、次の「重複をまとめる」でその別人との組が
   * 候補に並び、まとめるたびに別人が引き寄せられる（実データで12件）。
   */
  others: readonly Character[] = []
): UnifyResult {
  if (keep.id === absorb.id) {
    throw new Error("同じ人物どうしはまとめられません。");
  }

  const rest = others.filter(
    (character) => character.id !== keep.id && character.id !== absorb.id
  );
  const blocked = new Set(rest.map((character) => normalizeSpacing(character.name)));
  // 宿り（2026-10-18。設計書6.5.13）で結ばれた相手の呼び名も別名にしない。
  // 文佳の体の記録をまとめるとき、汚染で入っていた「太志」（宿った心の呼び名）を
  // まとめた先へ運ぶと、次の抽出で太志の場面が文佳へ寄せられる
  const everyone = [keep, absorb, ...rest];
  for (const name of [
    ...dwellingBlockedNames(keep, everyone),
    ...dwellingBlockedNames(absorb, everyone),
  ]) {
    blocked.add(name);
  }
  const keepKey = normalizeSpacing(keep.name);
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const alias of [...keep.aliases, absorb.name, ...absorb.aliases]) {
    const key = normalizeSpacing(alias);
    // 「密倉文佳」と「密倉 文佳」を、別の呼び名として2つ残さない
    if (!key || key === keepKey || seen.has(key) || blocked.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }

  // 宿りは `unifyDwellings` の結果だけを使う。残す側の欄を広げて持ち込むと、
  // まとめる相手を体とする宿り（意味を失ったもの）が残る
  const { dwellings: _keepDwellings, aliasReadings: _keepAliasReadings, ...keepRest } = keep;
  // 別名の読み（設計書6.42.2）は両方から引き継ぐ。残す側が勝つ。吸収される側の
  // 名前は別名になるので、その名前の読みはその別名の読みへ移す（読みが迷子に
  // ならない）。最後にまとめた後の別名で刈り込む
  const aliasReadings = pruneAliasReadings(
    {
      ...(absorb.reading?.trim() ? { [absorb.name.trim()]: absorb.reading.trim() } : {}),
      ...(absorb.aliasReadings ?? {}),
      ...(keep.aliasReadings ?? {}),
    },
    keep.name,
    aliases
  );
  return {
    unified: {
      ...keepRest,
      ...(Object.keys(aliasReadings).length > 0 ? { aliasReadings } : {}),
      aliases,
      // 別人の記録（設計書6.5.8）は両方から引き継ぐ。吸収される側の分を
      // 落とすと、「アジャーノは別人」という作者の判断がまとめる操作1回で
      // 消え、次の抽出で別名が戻る。ただし**互いを指す記録は消す**——
      // まとめた後も残すと「自分の別名は別人だ」という矛盾になり、
      // その別名では二度と照合されなくなる
      distinctFrom: unifyDistinctFrom(keep, absorb),
      summary: keep.summary ?? absorb.summary,
      gender: keep.gender ?? absorb.gender,
      affiliation: keep.affiliation ?? absorb.affiliation,
      reading: keep.reading ?? absorb.reading,
      romaji: keep.romaji ?? absorb.romaji,
      icon: keep.icon ?? absorb.icon,
      iconSource: keep.icon ? keep.iconSource : absorb.iconSource,
      role: keep.role ?? absorb.role,
      personality: keep.personality ?? absorb.personality,
      // 性格の面（2026-09-24 夜）は両方から引き継ぐ。同じ面は話数を合わせて
      // 1つにする。吸収される側の面を落とすと、見えた話と根拠が消える
      personalityFacets: unifyPersonalityFacets(keep, absorb),
      // 口調（2026-09-25）も性格と同じく、本体は残す側、面は両方から引き継ぐ
      speechStyle: keep.speechStyle ?? absorb.speechStyle ?? null,
      speechStyleFacets: unifyFacets(
        keep.speechStyleFacets ?? [],
        absorb.speechStyleFacets ?? []
      ),
      appearance: keep.appearance ?? absorb.appearance,
      physical: unifyPhysical(keep.physical, absorb.physical),
      firstPerson: {
        default: keep.firstPerson.default ?? absorb.firstPerson.default,
        variants: [
          ...keep.firstPerson.variants,
          ...absorb.firstPerson.variants,
        ],
      },
      defaultSecondPerson:
        keep.defaultSecondPerson ?? absorb.defaultSecondPerson,
      // 呼称は「誰が誰をどう呼ぶか」なので、取り下げ側の名前で
      // 記録されていた分は、まとめた後の名前へ付け替える
      addressTerms: [
        ...keep.addressTerms,
        ...absorb.addressTerms.map((term) =>
          // 空白の有無だけが違う書き方も、同じ相手として付け替える
          normalizeSpacing(term.targetName) === normalizeSpacing(absorb.name)
            ? { ...term, targetName: keep.name }
            : term
        ),
      ],
      // 同じ相手との重複はここでもまとめる（設計書6.5.9）。
      // まとめる操作は2人ぶんの関係を足すので、重複がいちばん出やすい。
      // 名前の揺れ（「ばあさん」「おばあさん」）も1つに寄せる
      relations: dedupeRelations([...keep.relations, ...absorb.relations]),
      // 退けた関係（2026-09-23）は両方から引き継ぐ。吸収される側の分を落とすと、
      // その人物で作者が消した関係が、まとめたあとの次の抽出で戻る。
      // 文字どおり同じ記録だけ畳む（一致の判定で寄せると、記録が勝手に減る）
      rejectedRelations: unifyRejectedRelations(keep, absorb),
      // 誤りとして落とした値（2026-09-26 深夜）も両方から引き継ぐ。落とすと、
      // 吸収される側で作者が落とした値が、まとめたあとの次の抽出で戻る。
      // どちらも持っていなければ欄ごと置かない（空の配列を増やさない）
      ...unifyRejectedValues(keep, absorb),
      // 名前の出てこない語り手の印（2026-10-10）は、どちらかにあれば引き継ぐ。
      // 「語り手（僕）」を名前のある人物へまとめたときに落とすと、次の抽出で
      // 仮の名前の記録がまた作られる。どちらにも無ければ欄ごと置かない
      ...unifyUnnamedNarrator(keep, absorb),
      // 主人公の印（2026-10-17）は、どちらかに付いていれば引き継ぐ。作者が付けた
      // 印なので、まとめる操作で黙って落とさない。どちらにも無ければ欄ごと置かない
      ...(keep.isProtagonist || absorb.isProtagonist ? { isProtagonist: true } : {}),
      // 宿り（2026-10-18）も、両方から引き継ぐ。作者が書いた記録なので黙って落とさない。
      // まとめる相手そのものを体とする宿りだけは意味を失うので落とす（`unifyDwellings`）
      ...withDwellings(unifyDwellings(keep, absorb)),
      // 地の文の語り手の印（2026-12-06）も、どちらかにあれば引き継ぐ。両方にあれば
      // 2つの範囲を覆う範囲にする（同じ人物が語る話を、まとめる操作で狭めない）
      ...unifyNarratorMarks(keep, absorb),
      abilities: dedupeBy(
        [...keep.abilities, ...absorb.abilities],
        (ability) => ability.name
      ),
      appearedChapters: [
        ...new Set([...keep.appearedChapters, ...absorb.appearedChapters]),
      ].sort((a, b) => a - b),
      // 未登場どうしのときだけ未登場のまま
      status:
        keep.status === "登場済み" || absorb.status === "登場済み"
          ? "登場済み"
          : "未登場",
      // 公開範囲は狭いほうに合わせる。広げると意図せず外へ出る
      spoilerLevel: narrowerSpoiler(keep.spoilerLevel, absorb.spoilerLevel),
      // 作者が書いた文章は片方を捨てず両方残す
      authorNotes: joinAuthorText(keep.authorNotes, absorb.authorNotes),
      exportNote: joinAuthorText(keep.exportNote, absorb.exportNote),
      // まとめるのは作者の判断。以後の抽出で作り直させない
      autoGenerated: false,
      // 名前のある人物とモブをまとめたなら、モブ扱いをやめる
      isMob: keep.isMob && absorb.isMob,
      evidence: keep.evidence ?? absorb.evidence,
      // 同じ項目の食い違いは1つにまとめる。並べるだけだと、
      // 以後のマージが最初の1件しか見ないため取り残しになる
      conflicts: mergeConflicts(keep.conflicts, absorb.conflicts),
      // 作者が確定させた変化。片方にしか無いものも必ず残す
      changes: mergeChangeLists(keep.changes, absorb.changes),
      aiNotes: [...keep.aiNotes, ...absorb.aiNotes],
      customFields: unifyCustomFields(keep.customFields, absorb.customFields),
    },
    retiredId: absorb.id,
  };
}

/** 性格の面を1つにまとめる。値が同じ面は話数を合わせ、根拠は先のものを残す */
function unifyPersonalityFacets(
  keep: Character,
  absorb: Character
): Character["personalityFacets"] {
  return unifyFacets(keep.personalityFacets ?? [], absorb.personalityFacets ?? []);
}

/** 面（性格・口調）を1つにまとめる。値が同じ面は話数を合わせ、根拠は先のものを残す */
function unifyFacets(
  keepFacets: Character["personalityFacets"],
  absorbFacets: Character["personalityFacets"]
): Character["personalityFacets"] {
  const merged: Character["personalityFacets"] = [];
  for (const facet of [...keepFacets, ...absorbFacets]) {
    const found = merged.find(
      (entry) => normalizeSpacing(entry.value) === normalizeSpacing(facet.value)
    );
    if (!found) {
      merged.push({ ...facet, chapters: [...facet.chapters] });
      continue;
    }
    found.chapters = [...new Set([...found.chapters, ...facet.chapters])].sort(
      (a, b) => a - b
    );
    found.evidence = found.evidence ?? facet.evidence;
    // 作者が「変わった」と決めた印は、片方で決めていれば残す
    if (!found.supersededBy && facet.supersededBy) {
      found.supersededBy = facet.supersededBy;
    }
  }
  return merged;
}

/** 語り手の印を合わせる。どちらにも無ければ欄ごと置かない */
function unifyNarratorMarks(
  keep: Character,
  absorb: Character
): { narrates?: NarratorMark } {
  const marks = [keep.narrates, absorb.narrates].filter(
    (mark): mark is NarratorMark => mark !== undefined
  );
  if (marks.length === 0) return {};
  if (marks.length === 1) return { narrates: { ...marks[0] } };
  // 片方でも端が開いていれば（「最初から」「最後まで」）、合わせた範囲も開く
  const froms = marks.map((mark) => mark.fromChapter);
  const untils = marks.map((mark) => mark.untilChapter);
  const narrates: NarratorMark = {};
  if (froms.every((from) => from !== undefined)) {
    narrates.fromChapter = Math.min(...(froms as number[]));
  }
  if (untils.every((until) => until !== undefined)) {
    narrates.untilChapter = Math.max(...(untils as number[]));
  }
  return { narrates };
}

const SPOILER_ORDER = ["public", "staff_only", "author_only"] as const;

/** 宿りがあるときだけ欄を置く（空の配列を増やさない） */
function withDwellings(
  dwellings: ReturnType<typeof unifyDwellings>
): { dwellings?: NonNullable<ReturnType<typeof unifyDwellings>> } {
  return dwellings ? { dwellings } : {};
}

function narrowerSpoiler(
  left: Character["spoilerLevel"],
  right: Character["spoilerLevel"]
): Character["spoilerLevel"] {
  return SPOILER_ORDER.indexOf(left) >= SPOILER_ORDER.indexOf(right)
    ? left
    : right;
}

/** 作者が足した項目。作者が書いた値なので、両方にあって違うときは並べて残す */
function unifyCustomFields(keep: Record<string, string>, absorb: Record<string, string>): Record<string, string> {
  const out = { ...keep };
  for (const [key, value] of Object.entries(absorb)) {
    const mine = out[key]?.trim() ?? "";
    if (mine === "") out[key] = value;
    else if (value.trim() !== "" && !mine.split("／").includes(value.trim())) out[key] = `${mine}／${value.trim()}`;
  }
  return out;
}

/** 両方に文章があれば区切って併記する。片方を捨てない */
function joinAuthorText(keep: string, absorb: string): string {
  const left = keep.trim();
  const right = absorb.trim();
  if (!right) return left;
  if (!left) return right;
  if (left.includes(right)) return left;
  return `${left}\n\n${right}`;
}

function dedupeBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(item);
  }
  return result;
}

/** 退けた関係を2人ぶん合わせる。文字どおり同じ相手・同じ言葉だけ畳む */
function unifyRejectedRelations(
  keep: Character,
  absorb: Character
): Character["rejectedRelations"] {
  const result: Character["rejectedRelations"] = [];
  const seen = new Set<string>();
  for (const entry of [
    ...(keep.rejectedRelations ?? []),
    ...(absorb.rejectedRelations ?? []),
  ]) {
    // 区切りにNULを使うのは、名前にも関係にも現れない文字だから（エスケープで書く）
    const key = `${entry.target}\u0000${entry.relation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

/** 名前の出てこない語り手の印を引き継ぐ（残す側を優先）。どちらにも無ければ空 */
function unifyUnnamedNarrator(
  keep: Character,
  absorb: Character
): Pick<Character, "unnamedNarrator"> {
  const mark = keep.unnamedNarrator ?? absorb.unnamedNarrator;
  return mark ? { unnamedNarrator: { ...mark } } : {};
}

/** 誤りとして落とした値を2人ぶん合わせる。文字どおり同じ項目・同じ値だけ畳む */
function unifyRejectedValues(
  keep: Character,
  absorb: Character
): Pick<Character, "rejectedValues"> {
  if (!keep.rejectedValues && !absorb.rejectedValues) return {};
  const result: NonNullable<Character["rejectedValues"]> = [];
  const seen = new Set<string>();
  for (const entry of [
    ...(keep.rejectedValues ?? []),
    ...(absorb.rejectedValues ?? []),
  ]) {
    // 区切りにNULを使うのは、項目名にも値にも現れない文字だから（エスケープで書く）
    const key = `${entry.field}\u0000${entry.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return { rejectedValues: result };
}

/**
 * 別人の記録（distinctFrom）を、2人ぶん合わせる。
 *
 * - 互いを指す記録は消す（idか、敬称を落とした名前が相手の呼び名と一致するもの）
 * - 残りは重複なく合わせる（照合は characterMerge と同じ、敬称を落とした形）
 */
function unifyDistinctFrom(
  keep: Character,
  absorb: Character
): Character["distinctFrom"] {
  const counterpartIds = new Set([keep.id, absorb.id]);
  const counterpartNames = new Set(
    [keep.name, ...keep.aliases, absorb.name, ...absorb.aliases].map(
      normalizeName
    )
  );

  const seen = new Set<string>();
  const merged: Character["distinctFrom"] = [];
  for (const entry of [
    ...(keep.distinctFrom ?? []),
    ...(absorb.distinctFrom ?? []),
  ]) {
    if (entry.id !== null && counterpartIds.has(entry.id)) continue;
    const key = normalizeName(entry.name);
    if (counterpartNames.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

import type { PersonalityFacet } from "../models/character";
import type { RecordChange } from "../models/jsonValidation";
import {
  personalityAsOf,
  personalityRevealedAfter,
} from "./personalityFacets";
import {
  authorSpeechStyleAsOf,
  isAuthorSpeechStyleChange,
  speechStyleAsOf,
  speechStyleRevealedAfter,
} from "./speechStyle";

/**
 * 性格を面で巻き戻せる記録か（2026-09-24 夜）。
 *
 * 性格は面ごとに見えた話を持つ（`personalityFacets.ts`）。変化の記録には
 * 作者が「変わった」と決めたものしか残らないので、**面を見ないと、後の話で
 * 初めて見えた面まで前の話の材料に混ざる**（設計書6.10.3と同じ落とし穴）。
 */
function personalityRecord(
  record: object
): { personality: string | null; personalityFacets: PersonalityFacet[] } | undefined {
  const source = record as {
    personality?: unknown;
    personalityFacets?: unknown;
  };
  if (!Array.isArray(source.personalityFacets)) return undefined;
  if (typeof source.personality !== "string" && source.personality !== null) {
    return undefined;
  }
  return {
    personality: source.personality,
    personalityFacets: source.personalityFacets as PersonalityFacet[],
  };
}

/**
 * 口調を面で巻き戻せる記録か（2026-09-25）。性格と同じ理由で、面を見ないと
 * 後の話で初めて見えた口調の面まで前の話の材料に混ざる。
 */
function speechStyleRecord(
  record: object
): { speechStyle: string | null; speechStyleFacets: PersonalityFacet[] } | undefined {
  const source = record as {
    speechStyle?: unknown;
    speechStyleFacets?: unknown;
  };
  if (!Array.isArray(source.speechStyleFacets)) return undefined;
  if (typeof source.speechStyle !== "string" && source.speechStyle !== null) {
    return undefined;
  }
  return {
    speechStyle: source.speechStyle,
    speechStyleFacets: source.speechStyleFacets as PersonalityFacet[],
  };
}

/**
 * 設定資料を「第N話の時点で分かっていること」に絞る（設計書6.10.3）。
 *
 * 作者の指摘（2026-08-23）：「矛盾検知の時系列把握が甘いです。4話で判明する
 * 内容を3話で矛盾として検知していました」。
 *
 * ## なぜ起きたか
 *
 * **設定資料は作品全体から作られている。** 第4話で「退学扱いになった」と
 * 明かされれば、資料の役割欄には「定時制高校生（退学扱い）」と入る。
 * その資料をそのまま第3話と突き合わせれば、**まだ明かされていない事実**と
 * 食い違って見えるのは当たり前である。
 *
 * これは本文の誤りではなく、**読者がまだ知らないことを先に知っている**
 * こちらの落ち度である。
 *
 * ## いつ分かったかは、記録されている
 *
 * `characterMerge.ts` は**空欄を埋めるときにも話数を残す**（`recordValue`）。
 * つまり `changes` は「どの値が何話で出てきたか」の記録になっている。
 * それを使って、第N話の時点の値へ巻き戻せる。
 *
 * **記録の無い項目は落とさない。** この仕組みが入る前に作られた資料や、
 * 作者が手で書いた項目には話数が無い。**分からないものを消すと、
 * 作者の書いたものが黙って消える。**
 *
 * VS Code APIに依存しない。
 */

/**
 * その項目が、第N話の時点でどう書かれていたか。
 *
 * @param current いまの値（いちばん後ろの話の値）
 * @param chapter どの話の時点で見るか。`null` なら絞らない
 * @returns その時点の値。まだ分かっていなければ `null`
 */
export function valueAsOf(
  changes: readonly RecordChange[],
  field: string,
  current: string | null,
  chapter: number | null
): string | null {
  if (chapter === null) return current;

  const history = changes.filter((change) => change.field === field);
  // **記録が無ければ、そのまま通す。** 話数の分からない項目を消すと、
  // 作者が手で書いたものまで消える
  if (history.length === 0) return current;

  let best: { value: string; at: number } | undefined;
  for (const change of history) {
    const known = change.chapters.filter((at) => Number.isFinite(at));
    // 話数の分からない記録は「それ以前」とみなす（0扱い）
    const at = known.length > 0 ? Math.min(...known) : 0;
    if (at > chapter) continue;
    if (!best || at >= best.at) best = { value: change.value, at };
  }

  // どの記録も先の話のものだった＝この時点ではまだ分かっていない
  return best ? best.value : null;
}

/**
 * その記録は、第N話の時点で登場しているか。
 *
 * **まだ出ていない人物や場所は、そもそも突き合わせる相手ではない。**
 * 登場話数が空のものは判断できないので、通す（落とさない側へ倒す）。
 */
export function hasAppearedBy(
  appearedChapters: readonly number[],
  chapter: number | null
): boolean {
  if (chapter === null) return true;
  const known = appearedChapters.filter((at) => Number.isFinite(at));
  if (known.length === 0) return true;
  return Math.min(...known) <= chapter;
}

/**
 * その記録は、**まさに第N話に登場する**と記録されているか
 * （設計書6.10.6「落としたことを言う」）。
 *
 * **`hasAppearedBy` とは向きが逆である。** あちらは「この話までに出て
 * いるか」＝突き合わせる相手になりうるか、こちらは「この話に居るはずか」
 * ＝載らなかったときに断るべきか、を見る。
 *
 * **記録が無ければ `false`（黙る側へ倒す）。** `hasAppearedBy` が空を
 * 通すのは「作者の書いたものを消さない」ためだが、断りの方は逆で、
 * 登場話数を持たない古い資料の作品で**全員が毎回並ぶ**と読まれなくなる。
 *
 * **話数が読めないとき（`null`）も `false`。** どの話の一部かを決められ
 * ないものに「この話に居るはず」は言えない。
 */
export function appearsIn(
  appearedChapters: readonly number[],
  chapter: number | null
): boolean {
  if (chapter === null) return false;
  return appearedChapters.some((at) => Number.isFinite(at) && at === chapter);
}

/** 巻き戻しの対象にする項目 */
export type AsOfField = string;

/**
 * レコードの文字列項目を、第N話の時点へ巻き戻す。
 *
 * **項目を消すことがある。** その時点でまだ分かっていない項目は、
 * 突き合わせの材料にしてはいけない。
 */
export function recordAsOf<T extends object>(
  record: T,
  fields: readonly AsOfField[],
  chapter: number | null
): T {
  if (chapter === null) return record;

  const source = record as { changes?: RecordChange[] };
  // **変化の記録を持たない種類がある**（場所など）。そこは巻き戻せないので
  // そのまま通す。登場話数での絞り込み（`hasAppearedBy`）は効く
  const changes = source.changes;
  if (!changes) return record;

  const rolled = { ...record } as Record<string, unknown>;
  const facetSource = personalityRecord(record);
  const speechSource = speechStyleRecord(record);
  for (const field of fields) {
    const current = rolled[field];
    if (typeof current !== "string" && current !== null) continue;
    // 性格は面で巻き戻す。面で扱えない記録（面が無い・本体が手で書き換え
    // られている）は、これまでどおり変化の記録で巻き戻す
    if (field === "personality" && facetSource && chapter !== null) {
      const asOf = personalityAsOf(facetSource, chapter);
      if (asOf !== undefined) {
        rolled[field] = asOf;
        continue;
      }
    }
    /*
      **作者が「第N話から口調が変わった」と記録していれば、それが先**
      （作者の裁定、2026-09-26 夕。J9）。記録した話からは、材料の口調を
      記録した値にする——前の口調のままの面を載せると、AIは変わった後の
      台詞を「設定と食い違う」と読む。記録より前の話は、下の面で巻き戻す
    */
    if (field === "speechStyle" && chapter !== null) {
      const recorded = authorSpeechStyleAsOf(changes, chapter);
      if (recorded !== undefined) {
        rolled[field] = recorded;
        continue;
      }
    }
    // 口調も面で巻き戻す（2026-09-25。性格と同じ）
    if (field === "speechStyle" && speechSource && chapter !== null) {
      const asOf = speechStyleAsOf(speechSource, chapter);
      if (asOf !== undefined) {
        rolled[field] = asOf;
        continue;
      }
    }
    rolled[field] = valueAsOf(
      // 作者の口調の記録（J9）は上で見た。ここへ混ぜると、面で巻き戻せない
      // 資料で「記録した話より前は、まだ分かっていない」と読まれ、口調が消える
      field === "speechStyle"
        ? changes.filter((change) => !isAuthorSpeechStyleChange(change))
        : changes,
      field,
      (current as string | null) ?? null,
      chapter
    );
  }
  /*
    **変化の履歴も、その話の時点へ切り詰める**（2026-09-25 精査 F1）。

    項目の値だけを巻き戻して `changes` を丸ごと残すと、`describeCharacter`
    がそれを「変化（role）: 両腕の剣士（第1話）→ 片腕の剣士（第4話）」と
    書き出し、**第2話の材料にまだ起きていない変化が載っていた。** AIは
    それを根拠に「第2話で両腕なのは第4話と矛盾」と言いうる。

    「あとで分かる事実」（6.10.4）は `factsRevealedAfter` が**巻き戻す前の
    記録**から別に拾うので、ここで削っても失われない。

    **登場話数（`appearedChapters`）はここでは切り詰めない。** 「登場話:
    第1〜5話」は先の話に出ることを示すが、値の食い違いの根拠にはならない。
    切り詰めると、先の話にも出る人物すべての材料の文字列が変わり、矛盾検知の
    答えの使い回しがほぼ全部飛ぶ（変化を持つ人物だけに留めた）。
  */
  rolled.changes = changesAsOf(changes, chapter);
  // 人物のまとめた紹介は、先の話の紹介も材料にしている。その話まで届かない範囲では使わない（設計書6.18）
  // 性格の要約も同じ（6.5.10）
  for (const key of ["introduction", "personalitySummary"] as const) {
    const made = rolled[key] as { throughChapter?: unknown } | undefined;
    if (made && !(typeof made.throughChapter === "number" && made.throughChapter <= chapter)) delete rolled[key];
  }
  return rolled as T;
}

/**
 * 変化の履歴に、第N話より**先の話**の記録が含まれるか。
 *
 * 矛盾検知が「先の話の変化を材料から削った回」だけキャッシュの鍵に印を
 * 付けるために見る（`promptVersionWithAsOfChanges`）。話数の分からない記録は
 * 「それ以前」扱いなので数えない。
 */
export function hasChangesAfter(
  changes: readonly { chapters: readonly number[] }[] | undefined,
  chapter: number | null
): boolean {
  if (chapter === null || !changes) return false;
  return changes.some((change) =>
    change.chapters.some((at) => Number.isFinite(at) && at > chapter)
  );
}

/**
 * 話数の並びを、第N話までに切り詰める。`null` なら絞らない。
 *
 * もとは設定資料エクスポート（`settingsExportProfiles.ts`）の中にあった。
 * 矛盾検知の材料も同じ切り詰めが要るので、2か所で食い違わないようここへ出した。
 */
export function chaptersAsOf(
  chapters: readonly number[],
  chapter: number | null
): number[] {
  if (chapter === null) return [...chapters];
  return chapters.filter((at) => Number.isFinite(at) && at <= chapter);
}

/**
 * 第N話までに書かれた変化だけを残す。残した変化の話数も第N話までに切り詰める
 * ——「第2・6話」のままだと、第6話にも同じ値で書かれることが先に分かってしまう。
 */
export function changesAsOf<T extends { chapters: number[] }>(
  changes: readonly T[],
  chapter: number | null
): T[] {
  if (chapter === null) return [...changes];
  return changes
    .filter((change) => {
      const known = change.chapters.filter((at) => Number.isFinite(at));
      // 話数の記録が無い値は「それ以前」。落とすと作者が書いた値が消える
      return known.length === 0 || Math.min(...known) <= chapter;
    })
    .map((change) => ({
      ...change,
      chapters: chaptersAsOf(change.chapters, chapter),
    }));
}

/** あとの話で分かった事実の1件 */
export interface FutureFact {
  field: string;
  value: string;
  /** 何話で分かったか */
  chapter: number;
}

/**
 * その話より**あと**で分かった事実を集める（設計書6.10.4）。
 *
 * 作者の要望（2026-08-23）：「将来判明する事実と、それ以前の記述が
 * 矛盾している場合も検出したいです」。
 *
 * **「まだ知らない」と「両立しない」は別である。**
 * 第4話で「3ヶ月前に退学した」と分かったとき、
 *
 * - 第3話で母がその件に触れていない → **まだ知らないだけ。矛盾ではない**
 * - 第3話で「先週、学校で表彰された」と書いてある → **両立しない。矛盾である**
 *
 * 前者を消すのが `valueAsOf`、後者を拾うのがこちらである。
 * **同じ材料を、逆向きに使う。**
 */
export function factsRevealedAfter<T extends object>(
  record: T,
  fields: readonly AsOfField[],
  chapter: number | null
): FutureFact[] {
  if (chapter === null) return [];
  const source = record as { changes?: RecordChange[] };
  const changes = source.changes;
  if (!changes) return [];

  const found: FutureFact[] = [];
  const facetSource = personalityRecord(record);
  const speechSource = speechStyleRecord(record);
  for (const field of fields) {
    // 性格は面で見る。変化の記録（作者が決めたもの）は面と同じ値の写しなので、
    // 両方から拾うと同じ事実が2件並ぶ
    if (field === "personality" && facetSource) {
      const revealed = personalityRevealedAfter(facetSource, chapter);
      if (revealed !== undefined) {
        for (const facet of revealed) {
          found.push({ field, value: facet.value, chapter: facet.chapter });
        }
        continue;
      }
    }
    if (field === "speechStyle" && speechSource) {
      const revealed = speechStyleRevealedAfter(speechSource, chapter);
      if (revealed !== undefined) {
        for (const facet of revealed) {
          found.push({ field, value: facet.value, chapter: facet.chapter });
        }
        continue;
      }
    }
    for (const change of changes) {
      if (change.field !== field) continue;
      const known = change.chapters.filter((at) => Number.isFinite(at));
      if (known.length === 0) continue;
      const at = Math.min(...known);
      if (at <= chapter) continue;
      const value = change.value.trim();
      if (!value) continue;
      found.push({ field, value, chapter: at });
    }
  }
  // 近い先の話から順に。遠い先の話ほど、突き合わせる意味が薄れる
  return found.sort((left, right) => left.chapter - right.chapter);
}

/**
 * 巻き戻した結果、何も残らなかったか。
 *
 * **名前しか分かっていない記録を送っても、突き合わせる材料にならない。**
 * 送るだけ指示が長くなり、AIが「材料がある」と誤解する。
 */
export function isEmptyAfterRollback(
  record: object,
  fields: readonly AsOfField[]
): boolean {
  const values = record as Record<string, unknown>;
  return fields.every((field) => {
    const value = values[field];
    return typeof value !== "string" || value.trim().length === 0;
  });
}

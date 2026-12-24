/**
 * 異字同訓で作者が「この字で通す」と決めた字（作者の答え 2026-12-06 の B。設計書6.9.4）。
 *
 * 提案パネルの異字同訓の指摘で［この字で通す］を押すと、その作品ではその組（訓）の
 * その字への提案を出さなくなる。**作者が書いたデータとして扱い、自動で消さない**
 * （実装ルール2）。外すのは作者が手でファイルから消すときだけ。
 *
 * 置き場は `設定/iji_dokun_choices.json`（表記の決めごと `notation_choices.json` と同じく
 * 設定資料の側。作者が読んで手で直せ、GitHub の同期で両方の機械へ届く）。
 *
 * **「直さない語」（`keep_words.json`）は使わない。** あちらは部分一致で誤字脱字・推敲・
 * 表記ゆれの3つに効き、1字は登録できない。「聞」だけを異字同訓から外す用には合わない。
 */

import {
  unknownFieldsOf,
  withUnknownFieldsRestored,
  type WithUnknownFields,
} from "./unknownFields";

export const IJI_DOKUN_CHOICE_SCHEMA_VERSION = 1;

/** 置き場のファイル名（設定フォルダーの直下） */
export const IJI_DOKUN_CHOICES_FILE = "iji_dokun_choices.json";

export interface IjiDokunChoice extends WithUnknownFields {
  /** 組の印（`ijiDokunTable.ts` の `id`。例：「kiku」） */
  group: string;
  /** 通す字（1字。例：「聞」） */
  kanji: string;
  /** 作者が読むための訓（例：「きく」）。照合には使わない */
  reading: string;
  /** いつ決めたか（作者の時計の日付） */
  decidedAt: string;
}

export interface IjiDokunChoiceSet extends WithUnknownFields {
  schemaVersion: number;
  choices: IjiDokunChoice[];
  /**
   * 読み飛ばした件（形の合わない件・同じ組と字の2件目）。**書き戻すときに消さない**
   * （作者が手で書いたもので、捨てると次の保存で黙って消える）
   */
  skipped?: unknown[];
}

export function emptyIjiDokunChoiceSet(): IjiDokunChoiceSet {
  return { schemaVersion: IJI_DOKUN_CHOICE_SCHEMA_VERSION, choices: [] };
}

/** ファイルへ書く中身。使う件のあとに、読み飛ばした件を元の形のまま並べる */
export function ijiDokunChoiceFileBody(set: IjiDokunChoiceSet): {
  schemaVersion: number;
  choices: unknown[];
} {
  return {
    // 新しい形の番号を、この版の番号へ書き下ろさない（書き下ろすと、2台の合わせが古い形だと読む）
    schemaVersion: Math.max(set.schemaVersion, IJI_DOKUN_CHOICE_SCHEMA_VERSION),
    choices: [...set.choices.map(withUnknownFieldsRestored), ...(set.skipped ?? [])],
    ...set.unknownFields,
  };
}

/**
 * 1件の鍵（組と字）。組か字の欠けた件（読み飛ばす件）なら undefined。**2台の同期で合わせるときの
 * 鍵もこれ**（`core/settingsConflictRule.ts`）
 */
export function ijiDokunChoiceKeyOf(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  const group = asString(entry, "group");
  const kanji = asString(entry, "kanji");
  return group && [...kanji].length === 1 ? choiceKey(group, kanji) : undefined;
}

/**
 * 作者が手で書いた JSON を読む。**壊れていたら例外を投げる**（空として扱って書き足すと、
 * 作者が決めた字がまるごと消える。実装ルール2）。組か字の欠けた1件は読み飛ばす。
 */
export function parseIjiDokunChoiceSet(raw: unknown): IjiDokunChoiceSet {
  if (!isRecord(raw)) {
    throw new Error("JSONの形が違います（オブジェクトではありません）。");
  }
  if (!Array.isArray(raw.choices)) {
    throw new Error("choices が配列ではありません。");
  }
  const choices: IjiDokunChoice[] = [];
  const skipped: unknown[] = [];
  const seen = new Set<string>();
  for (const entry of raw.choices) {
    const key = ijiDokunChoiceKeyOf(entry);
    if (key === undefined || !isRecord(entry) || seen.has(key)) {
      skipped.push(entry);
      continue;
    }
    seen.add(key);
    choices.push({
      group: asString(entry, "group"),
      kanji: asString(entry, "kanji"),
      reading: asString(entry, "reading"),
      decidedAt: asString(entry, "decidedAt"),
      ...unknownFieldsOf(entry, ["group", "kanji", "reading", "decidedAt"]),
    });
  }
  return {
    schemaVersion:
      typeof raw.schemaVersion === "number"
        ? raw.schemaVersion
        : IJI_DOKUN_CHOICE_SCHEMA_VERSION,
    choices,
    ...(skipped.length > 0 ? { skipped } : {}),
    ...unknownFieldsOf(raw, ["schemaVersion", "choices"]),
  };
}

/**
 * 1件入れる。同じ組・同じ字が既にあれば何もしない（undefined。書かない）。
 * 同じ組の別の字は残す——「会う」と「合う」の両方を通すこともある
 */
export function withIjiDokunChoice(
  set: IjiDokunChoiceSet,
  choice: IjiDokunChoice
): IjiDokunChoiceSet | undefined {
  if (set.choices.some((entry) => choiceKey(entry.group, entry.kanji) === choiceKey(choice.group, choice.kanji))) {
    return undefined;
  }
  return { ...set, choices: [...set.choices, choice] };
}

/** その候補（組と字）を、作者が「この字で通す」と決めているか */
export function isFixedIjiDokun(
  candidate: { groupId: string; kanji: string },
  choices: readonly Pick<IjiDokunChoice, "group" | "kanji">[]
): boolean {
  return choices.some(
    (choice) => choice.group === candidate.groupId && choice.kanji === candidate.kanji
  );
}

/**
 * 組と字の鍵。**区切りは `\u0000` とエスケープで書く**（生の NUL を置くと git と grep が
 * このファイルをバイナリ扱いする。`sourceHygiene.test.ts`）
 */
function choiceKey(group: string, kanji: string): string {
  return `${group}\u0000${kanji}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

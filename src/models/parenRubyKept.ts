import { unknownFieldsOf, withUnknownFieldsRestored, type WithUnknownFields } from "./unknownFields";

/**
 * 丸括弧ルビ一覧で「そのまま」と決めた所（`設定/paren_ruby_kept.json`。設計書6.12.9）。
 *
 * 設定資料の側に置くのは、同期でほかのパソコンへ届けるため。1件ずつ独立しているので、
 * 2台の合わせは鍵ごとの足し合わせで済む（`core/settingsConflictRule.ts` の `KEYED_LISTS`）
 */
export const PAREN_RUBY_KEPT_FILE = "paren_ruby_kept.json";
export const PAREN_RUBY_KEPT_SCHEMA_VERSION = 1;

export interface ParenRubyKept extends WithUnknownFields {
  /** 「漢字（かんじ）」の形 */
  word: string;
  /** その行だけのときの、行の指紋（行の文は写さない）。空なら、その語の全部 */
  line: string;
  decidedAt: string;
}

export interface ParenRubyKeptSet extends WithUnknownFields {
  schemaVersion: number;
  kept: ParenRubyKept[];
  /** 読み飛ばした件（語の無い件・同じ鍵の2件目）。書き戻すときに消さない */
  skipped?: unknown[];
}

/** 決めた・取りやめた1件 */
export interface ParenRubyKeepChange {
  on: boolean;
  word: string;
  line: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
export const parenRubyKeptKey = (word: string, line: string): string => `${word}\u0000${line}`;

export function parenRubyKeptKeyOf(entry: unknown): string | undefined {
  const word = isRecord(entry) ? textOf(entry.word) : "";
  return word ? parenRubyKeptKey(word, textOf((entry as Record<string, unknown>).line)) : undefined;
}

export function emptyParenRubyKeptSet(): ParenRubyKeptSet {
  return { schemaVersion: PAREN_RUBY_KEPT_SCHEMA_VERSION, kept: [] };
}

/** 壊れていたら投げる。空として扱って書き足すと、決めた分がまるごと消える */
export function parseParenRubyKeptSet(raw: unknown): ParenRubyKeptSet {
  if (!isRecord(raw)) throw new Error("JSONの形が違います（オブジェクトではありません）。");
  if (!Array.isArray(raw.kept)) throw new Error("kept が配列ではありません。");
  const kept: ParenRubyKept[] = [];
  const skipped: unknown[] = [];
  const seen = new Set<string>();
  for (const entry of raw.kept as unknown[]) {
    const key = parenRubyKeptKeyOf(entry);
    if (key === undefined || !isRecord(entry) || seen.has(key)) {
      skipped.push(entry);
      continue;
    }
    seen.add(key);
    kept.push({ word: textOf(entry.word), line: textOf(entry.line), decidedAt: textOf(entry.decidedAt), ...unknownFieldsOf(entry, ["word", "line", "decidedAt"]) });
  }
  return {
    schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : PAREN_RUBY_KEPT_SCHEMA_VERSION,
    kept,
    ...(skipped.length > 0 ? { skipped } : {}),
    ...unknownFieldsOf(raw, ["schemaVersion", "kept"]),
  };
}

export function parenRubyKeptFileBody(set: ParenRubyKeptSet): Record<string, unknown> {
  return {
    // 新しい形の番号を、このバージョンの番号へ書き下ろさない
    schemaVersion: Math.max(set.schemaVersion, PAREN_RUBY_KEPT_SCHEMA_VERSION),
    kept: [...set.kept.map(withUnknownFieldsRestored), ...(set.skipped ?? [])],
    ...set.unknownFields,
  };
}

/** 順に当てる。何も変わらなければ undefined（書かない） */
export function withParenRubyKeepChanges(set: ParenRubyKeptSet, changes: readonly ParenRubyKeepChange[], today: string): ParenRubyKeptSet | undefined {
  const last = new Map(changes.map((one) => [parenRubyKeptKey(one.word, one.line), one]));
  const off = (entry: unknown): boolean => last.get(parenRubyKeptKeyOf(entry) ?? "")?.on === false;
  const kept = set.kept.filter((one) => !off(one));
  const has = new Set(kept.map(parenRubyKeptKeyOf));
  const added = [...last].filter(([key, one]) => one.on && !has.has(key)).map(([, one]) => ({ word: one.word, line: one.line, decidedAt: today }));
  if (added.length === 0 && kept.length === set.kept.length) return undefined;
  // 読み飛ばした同じ鍵の2件目も外す。残すと、次に読んだとき効き直す
  const { skipped, ...rest } = set;
  const left = (skipped ?? []).filter((entry) => !off(entry));
  return { ...rest, kept: [...kept, ...added], ...(left.length > 0 ? { skipped: left } : {}) };
}

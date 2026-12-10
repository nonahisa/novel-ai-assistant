/**
 * 矛盾検知（事実の照合）で、作者が「これは意図的」と決めた食い違いの一覧（設計書6.88.8）。
 *
 * 置き場は `設定/allowed_fact_contradictions.json`（`keep_words.json`・
 * `iji_dokun_choices.json` と同じく設定資料の側。作者が読んで手で直せ、GitHub の同期で
 * 両方の機械へ届く）。**作者が書いたデータとして扱い、自動で消さない**（実装ルール2）。
 *
 * **効かせる鍵は指紋（`fingerprint`）だけ**（`core/contradictionMatch.ts` の
 * `fingerprintOf`＝型・主語・項目・両側の値）。行も引用も入らないので、本文のその行を
 * 直しても効き、同じ行の別の食い違いは隠さない。ほかの欄は、あとで作者が読んで
 * 外せるように残す写しで、照合には使わない。
 *
 * `vscode` に触らない（拡張機能の Store と MCP の口が同じ読み方を通す）。
 */

export const ALLOWED_FACT_CONTRADICTION_SCHEMA_VERSION = 1;

/** 置き場のファイル名（設定フォルダーの直下）。拡張機能と MCP が同じ名前を見る */
export const ALLOWED_FACT_CONTRADICTIONS_FILE = "allowed_fact_contradictions.json";

/** 指摘1件が持ち歩く、食い違いの中身（指紋と、作者が読むための写し） */
export interface FactContradictionMark {
  /** 候補の指紋。**これだけが照合の鍵** */
  fingerprint: string;
  /** 候補の型（設定・時系列・状態・知識） */
  type: string;
  /** 対象（人物の名前。結べなかった主語は本文の表記のまま） */
  subject: string;
  /** 項目（「怪我」「髪の色」など） */
  predicate: string;
  /** 前側の値 */
  before: string;
  /** 後ろ側の値 */
  after: string;
  /** 前側の話数。分からない・設定資料の側なら null */
  beforeChapter: number | null;
  /** 後ろ側の話数。分からない・設定資料の側なら null */
  afterChapter: number | null;
}

export interface AllowedFactContradiction extends FactContradictionMark {
  /** いつ決めたか（ISO 8601） */
  decidedAt: string;
}

export interface AllowedFactContradictionSet {
  schemaVersion: number;
  entries: AllowedFactContradiction[];
  /** 読み飛ばした件（指紋の無い件・同じ指紋の2件目）。**書き戻すときに消さない** */
  skipped?: unknown[];
}

export function emptyAllowedFactContradictionSet(): AllowedFactContradictionSet {
  return { schemaVersion: ALLOWED_FACT_CONTRADICTION_SCHEMA_VERSION, entries: [] };
}

/** ファイルへ書く中身。使う件のあとに、読み飛ばした件を元の形のまま並べる */
export function allowedFactContradictionFileBody(set: AllowedFactContradictionSet): {
  schemaVersion: number;
  entries: unknown[];
} {
  return {
    schemaVersion: ALLOWED_FACT_CONTRADICTION_SCHEMA_VERSION,
    entries: [...set.entries, ...(set.skipped ?? [])],
  };
}

/**
 * 読む。**壊れていたら例外を投げる**——空として扱うと、外した指摘が黙って戻り、
 * 書き足したときには作者の判断がまるごと消える（実装ルール2）。
 */
export function parseAllowedFactContradictionSet(raw: unknown): AllowedFactContradictionSet {
  if (!isRecord(raw)) {
    throw new Error("JSONの形が違います（オブジェクトではありません）。");
  }
  if (!Array.isArray(raw.entries)) {
    throw new Error("entries が配列ではありません。");
  }
  const entries: AllowedFactContradiction[] = [];
  const skipped: unknown[] = [];
  const seen = new Set<string>();
  for (const entry of raw.entries) {
    const mark = parseFactContradictionMark(entry);
    if (!mark || seen.has(mark.fingerprint)) {
      skipped.push(entry);
      continue;
    }
    seen.add(mark.fingerprint);
    entries.push({
      ...mark,
      decidedAt: isRecord(entry) ? asString(entry, "decidedAt") : "",
    });
  }
  return {
    schemaVersion:
      typeof raw.schemaVersion === "number"
        ? raw.schemaVersion
        : ALLOWED_FACT_CONTRADICTION_SCHEMA_VERSION,
    entries,
    ...(skipped.length > 0 ? { skipped } : {}),
  };
}

/**
 * 指摘の置き場（`findings.jsonl`）の行と、この一覧の1件が持つ中身を読む。
 * 指紋が無ければ `undefined`（何を容認したのか決められない）
 */
export function parseFactContradictionMark(value: unknown): FactContradictionMark | undefined {
  if (!isRecord(value)) return undefined;
  const fingerprint = asString(value, "fingerprint");
  if (!fingerprint) return undefined;
  return {
    fingerprint,
    type: asString(value, "type"),
    subject: asString(value, "subject"),
    predicate: asString(value, "predicate"),
    before: asString(value, "before"),
    after: asString(value, "after"),
    beforeChapter: asChapter(value, "beforeChapter"),
    afterChapter: asChapter(value, "afterChapter"),
  };
}

/** 1件入れる。同じ指紋が既にあれば何もしない（undefined。書かない） */
export function withAllowedFactContradiction(
  set: AllowedFactContradictionSet,
  entry: AllowedFactContradiction
): AllowedFactContradictionSet | undefined {
  if (set.entries.some((item) => item.fingerprint === entry.fingerprint)) return undefined;
  return { ...set, entries: [...set.entries, entry] };
}

/**
 * 1件外す。無ければ何もしない（undefined。書かない）。
 *
 * **読み飛ばした件に同じ指紋があれば、それも外す**——残すと、外したはずの
 * 食い違いが次に読んだとき1件目として効き直す
 */
export function withoutAllowedFactContradiction(
  set: AllowedFactContradictionSet,
  fingerprint: string
): AllowedFactContradictionSet | undefined {
  const entries = set.entries.filter((item) => item.fingerprint !== fingerprint);
  if (entries.length === set.entries.length) return undefined;
  const { skipped, ...rest } = set;
  const kept = (skipped ?? []).filter(
    (item) => parseFactContradictionMark(item)?.fingerprint !== fingerprint
  );
  return { ...rest, entries, ...(kept.length > 0 ? { skipped: kept } : {}) };
}

/** 一覧の見出しにする1行（「春人の怪我」） */
export function allowedFactContradictionTitle(
  mark: Pick<FactContradictionMark, "subject" | "predicate" | "type">
): string {
  if (mark.subject && mark.predicate) return `${mark.subject}の${mark.predicate}`;
  return mark.subject || mark.predicate || mark.type || "（中身の分からない食い違い）";
}

/** 両側の値を1行にする（「第2話：左の足首 ／ 第4話：右足のギプス」） */
export function allowedFactContradictionSides(mark: FactContradictionMark): string {
  return `${side(mark.beforeChapter, mark.before)} ／ ${side(mark.afterChapter, mark.after)}`;
}

function side(chapter: number | null, value: string): string {
  return chapter === null ? value : `第${chapter}話：${value}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function asChapter(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

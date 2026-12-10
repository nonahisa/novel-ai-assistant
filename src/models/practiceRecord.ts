/**
 * 修行の千本ノックの記録（設計書6.110.4）。`修行/記録.json` の中身。
 *
 * 1本ごとに1件。**書き終えていない1本**（［書き終える］を押さずに閉じた・VS Code が落ちた）は、
 * `finishedAt` が null のまま残る。書いた文はファイルのほうにある。
 *
 * ここは VS Code に依存しない（時間と字数の計算も、時刻を受け取って答えるだけ）。
 */

export const PRACTICE_RECORD_SCHEMA_VERSION = 1;

export interface PracticeEntry {
  /** 修行フォルダーの中のファイル名（1件を見分ける鍵） */
  readonly fileName: string;
  readonly kind: "opening" | "short";
  /** お題：題材 */
  readonly theme: string;
  /** お題：縛りの文（作者に見せた形のまま） */
  readonly constraints: readonly string[];
  /** 始めた時刻（ISO 8601） */
  readonly startedAt: string;
  /** 決めた時間（分） */
  readonly limitMinutes: number;
  /**
   * 時間内に書けた字数。**まだ時間が来ていない・時間が来たときに数えられなかったら null。**
   * 分からないときに今の字数で埋めない（速さの記録が嘘になる）
   */
  readonly inTimeChars: number | null;
  /** 書き終えた時刻（ISO 8601）。書き終えていなければ null */
  readonly finishedAt: string | null;
  /** 書き終えたときの字数 */
  readonly totalChars: number | null;
}

/**
 * ファイルの中身。**読めない件も、知らない欄も、元の形のまま持つ**
 * （作者や新しい版が書いたものを、次の保存で黙って消さない）
 */
export interface PracticeBook {
  readonly root: Readonly<Record<string, unknown>>;
  readonly rows: readonly unknown[];
}

export function emptyPracticeBook(): PracticeBook {
  return { root: {}, rows: [] };
}

/** JSON を読む。**形が違えば例外**（空として扱って書き足すと、それまでの記録が消える） */
export function parsePracticeBook(raw: unknown): PracticeBook {
  if (!isRecord(raw)) throw new Error("JSONの形が違います（オブジェクトではありません）。");
  if (typeof raw.schemaVersion === "number" && raw.schemaVersion > PRACTICE_RECORD_SCHEMA_VERSION) {
    throw new Error("新しいバージョンの拡張機能で書かれた記録です。拡張機能を更新してください。");
  }
  const { entries, ...root } = raw;
  if (!Array.isArray(entries)) throw new Error("entries が配列ではありません。");
  return { root, rows: entries as unknown[] };
}

export function practiceBookBody(book: PracticeBook): Record<string, unknown> {
  return { ...book.root, schemaVersion: PRACTICE_RECORD_SCHEMA_VERSION, entries: book.rows };
}

/** 読めた件だけを、書いてある順に */
export function practiceEntriesOf(book: PracticeBook): PracticeEntry[] {
  return book.rows.map(entryOf).filter((entry): entry is PracticeEntry => entry !== undefined);
}

export function findPracticeEntry(book: PracticeBook, fileName: string): PracticeEntry | undefined {
  const wanted = fileName.normalize("NFC");
  return practiceEntriesOf(book).find((entry) => entry.fileName.normalize("NFC") === wanted);
}

export function withPracticeEntry(book: PracticeBook, entry: PracticeEntry): PracticeBook {
  return { ...book, rows: [...book.rows, { ...entry }] };
}

/** 1件の欄を書き換える。無ければ undefined（書かない） */
export function patchPracticeEntry(
  book: PracticeBook,
  fileName: string,
  patch: Partial<Pick<PracticeEntry, "inTimeChars" | "finishedAt" | "totalChars">>
): PracticeBook | undefined {
  const wanted = fileName.normalize("NFC");
  let found = false;
  const rows = book.rows.map((row) => {
    const entry = entryOf(row);
    if (found || !entry || entry.fileName.normalize("NFC") !== wanted) return row;
    found = true;
    return { ...(row as Record<string, unknown>), ...patch };
  });
  return found ? { ...book, rows } : undefined;
}

/** 書き終えた本数 */
export function finishedPracticeCount(book: PracticeBook): number {
  return practiceEntriesOf(book).filter((entry) => entry.finishedAt !== null).length;
}

// ── 時間と字数 ──

/** 決めた時間が来る時刻（ミリ秒）。**始めた時刻から出す**——数えた回数には頼らない */
export function practiceDeadline(entry: Pick<PracticeEntry, "startedAt" | "limitMinutes">): number {
  return Date.parse(entry.startedAt) + entry.limitMinutes * 60_000;
}

/** 書き終えたときに記録へ入れる値 */
export function finishPracticePatch(
  entry: PracticeEntry,
  chars: number,
  now: number,
  /** 時間が来たときに数えたが、記録へは書けなかった字数 */
  heldInTimeChars?: number
): { inTimeChars: number | null; finishedAt: string; totalChars: number } {
  const inTime = now <= practiceDeadline(entry);
  return {
    inTimeChars: inTime ? chars : (entry.inTimeChars ?? heldInTimeChars ?? null),
    finishedAt: new Date(now).toISOString(),
    totalChars: chars,
  };
}

/**
 * 開き直したとき、もう過ぎている時間の「時間内の字数」を、いまの字数で言えるか。
 *
 * 言えるのは、**ファイルが時間の来る前から変わっていないとき**だけ（時間の前に VS Code が
 * 閉じていた）。時間のあとに書き足されていれば、どこまでが時間内かは分からない。
 */
export function canCountInTimeLate(entry: PracticeEntry, modifiedAt: number, now: number): boolean {
  const deadline = practiceDeadline(entry);
  return (
    entry.finishedAt === null &&
    entry.inTimeChars === null &&
    now > deadline &&
    modifiedAt <= deadline
  );
}

function entryOf(row: unknown): PracticeEntry | undefined {
  if (!isRecord(row)) return undefined;
  const { fileName, kind, theme, startedAt, limitMinutes } = row;
  if (typeof fileName !== "string" || fileName === "") return undefined;
  if (kind !== "opening" && kind !== "short") return undefined;
  if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) return undefined;
  if (typeof limitMinutes !== "number" || !(limitMinutes > 0)) return undefined;
  return {
    fileName,
    kind,
    theme: typeof theme === "string" ? theme : "",
    constraints: Array.isArray(row.constraints)
      ? row.constraints.filter((text): text is string => typeof text === "string")
      : [],
    startedAt,
    limitMinutes,
    inTimeChars: countOrNull(row.inTimeChars),
    finishedAt: typeof row.finishedAt === "string" ? row.finishedAt : null,
    totalChars: countOrNull(row.totalChars),
  };
}

function countOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

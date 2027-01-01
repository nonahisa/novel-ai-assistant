/**
 * ヘルパー（Chrome 拡張「統合小説執筆環境ヘルパー」1.4.0）から届く、note の記事のバックアップ
 * （`novelai-note-backup` 版1。設計書6.121「前からある記事の取り込み」）の検査。
 *
 * 形の約束は投稿ヘルパーの設計書「4.9の3」が正。`kind` で4つに分かれる：
 * `article`（記事の題と本文）・`list`（自分の記事の一覧）・`magazines`（マガジンの一覧）・
 * `magazine`（マガジンの中の並び）。
 *
 * **直して受け取らない。** 封筒は誰でも作れる（ウェブページがクリップボードへ置ける）ので、1つでも約束に
 * 外れていれば封筒ごと断り、理由を言う。一部だけ取り込むと、作者には「取り込んだ」としか見えず、抜けに
 * 気づけない。断る理由には封筒の中身を混ぜない（ログに残るため）。
 *
 * **読めなかった欄は無いまま渡す。** ヘルパーは読めない欄を入れないので、0 や空に直すと「読めなかった」と
 * 「無い」が混ざる。題だけは空の字で届き、それが「読めなかった」の印。
 *
 * VS Code API には依存しない。
 */

export const NOTE_BACKUP_MARKER = "novelai-note-backup";
export const NOTE_BACKUP_VERSION = 1;

/** 記事の番号（`note.com/<アカウント名>/n/<ここ>`） */
export const NOTE_ARTICLE_ID = /^n[0-9a-z]{6,24}$/u;
/** マガジンの番号（`note.com/<アカウント名>/m/<ここ>`） */
export const NOTE_MAGAZINE_ID = /^m[0-9a-z]{6,24}$/u;
/** note のアカウント名。**そのままフォルダー名に使う**ので、この形のほかは通さない */
export const NOTE_ACCOUNT = /^[A-Za-z0-9_]{1,40}$/u;

const IMAGE_REF = /^[A-Za-z0-9_-]{1,32}$/u;
/** 引用符・山括弧・空白を含まない https だけ（そのまま属性や記法の中へ入る） */
const HTTPS_URL = /^https:\/\/[^\s"<>]+$/u;
const MAX_URL = 2000;
const PUBLISHED_AT = /^\d{4}-\d{2}-\d{2}T[0-9:.+\-Z]{5,30}$/u;

const MAX_HTML = 2_000_000;
const MAX_IMAGES = 20;
const MAX_TITLE = 1000;
const MAX_ITEMS = 2000;
const MAX_LIST_DATE = 40;
const MAX_COUNT = 1_000_000;
/**
 * クリップボードの長さの上限。本文200万字は、JSON にすると逃がした字で数倍に伸びうるので広めに取る
 * （ふつうの封筒の上限を写すと、長い記事が「封筒でない」になる）
 */
const MAX_CLIPBOARD = 13_000_000;

interface Common {
  /** 画面を読んだ時刻（ISO） */
  readonly readAt: string;
  /** 読めなければ欄なし */
  readonly account?: string;
}

export interface NoteBackupImage {
  readonly ref: string;
  readonly url: string;
}

export interface NoteBackupArticle extends Common {
  readonly kind: "article";
  readonly id: string;
  /** 空の字は「読めなかった」 */
  readonly title: string;
  readonly html: string;
  readonly images: readonly NoteBackupImage[];
  readonly cover?: string;
  /** 公開日時（時差つき） */
  readonly date?: string;
}

export interface NoteBackupListItem {
  readonly id: string;
  readonly title: string;
  /** 画面の字のまま（「2026年11月28日 16:16」）。照合には使わない */
  readonly date?: string;
}

export interface NoteBackupList extends Common {
  readonly kind: "list";
  readonly articles: readonly NoteBackupListItem[];
}

export interface NoteBackupMagazineSummary {
  readonly id: string;
  readonly title: string;
  readonly count?: number;
}

export interface NoteBackupMagazines extends Common {
  readonly kind: "magazines";
  readonly magazines: readonly NoteBackupMagazineSummary[];
}

export interface NoteBackupMagazineItem {
  readonly id: string;
  readonly title: string;
  /** 無いのは「分からない」。false と同じにしない */
  readonly own?: boolean;
}

export interface NoteBackupMagazine extends Common {
  readonly kind: "magazine";
  readonly id: string;
  readonly title: string;
  /** 画面の「N件」。`articles` より多ければ、まだ途中 */
  readonly total?: number;
  readonly articles: readonly NoteBackupMagazineItem[];
}

export type NoteBackupEnvelope =
  | NoteBackupArticle
  | NoteBackupList
  | NoteBackupMagazines
  | NoteBackupMagazine;

export type NoteBackupClipboardResult =
  | { readonly ok: true; readonly envelope: NoteBackupEnvelope }
  /** この封筒ではない（中身には触れない。クリップボードは作者の私物） */
  | { readonly ok: false; readonly kind: "notFound" }
  /** この封筒だが、約束に外れている */
  | { readonly ok: false; readonly kind: "invalid"; readonly reason: string };

/** 検査の途中で断る合図。外へは出さない */
class Refused extends Error {}

function refuse(reason: string): never {
  throw new Refused(reason);
}

export function parseNoteBackupClipboard(text: string): NoteBackupClipboardResult {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes(JSON.stringify(NOTE_BACKUP_MARKER))) {
    return { ok: false, kind: "notFound" };
  }
  if (trimmed.length > MAX_CLIPBOARD) {
    return { ok: false, kind: "invalid", reason: "note のバックアップが大きすぎるため、取り込みませんでした。" };
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      kind: "invalid",
      reason:
        "note のバックアップのデータが途中で切れているか、破損しています。" +
        "note の画面で、統合小説執筆環境もう一度ヘルパーのボタンを押してください。",
    };
  }
  if (!isObject(value) || !(NOTE_BACKUP_MARKER in value)) return { ok: false, kind: "notFound" };
  try {
    return { ok: true, envelope: readEnvelope(value) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, kind: "invalid", reason: error.message };
    throw error;
  }
}

function readEnvelope(value: Record<string, unknown>): NoteBackupEnvelope {
  if (value[NOTE_BACKUP_MARKER] !== NOTE_BACKUP_VERSION) {
    refuse(
      `note のバックアップの形式のバージョンが、この拡張機能で読み込めるもの（${NOTE_BACKUP_VERSION}）と違います。` +
        "統合小説執筆環境ヘルパーと統合小説執筆環境の両方を更新してから、もう一度お試しください。"
    );
  }
  const { readAt, account } = value;
  if (typeof readAt !== "string" || !Number.isFinite(Date.parse(readAt))) {
    refuse("note のバックアップの、取得した時刻を読み込めませんでした。");
  }
  if (account !== undefined && (typeof account !== "string" || !NOTE_ACCOUNT.test(account))) {
    refuse("note のバックアップの、アカウント名の形が正しくありません。");
  }
  const common: Common = {
    readAt: readAt as string,
    ...(typeof account === "string" ? { account } : {}),
  };
  switch (value.kind) {
    case "article":
      return readArticle(value, common);
    case "list":
      return { kind: "list", ...common, articles: onceEach(readItems(value.articles, readListItem)) };
    case "magazines":
      return { kind: "magazines", ...common, magazines: onceEach(readItems(value.magazines, readSummary)) };
    case "magazine": {
      const total = readCount(value.total);
      return {
        kind: "magazine",
        ...common,
        id: magazineId(value.id),
        title: readTitle(value.title),
        ...(total !== undefined ? { total } : {}),
        articles: onceEach(readItems(value.articles, readMagazineItem)),
      };
    }
    default:
      return refuse("note のバックアップの種類が分かりませんでした。統合小説執筆環境を新しくしてください。");
  }
}

function readArticle(value: Record<string, unknown>, common: Common): NoteBackupArticle {
  const { html, cover, date } = value;
  const id = articleId(value.id);
  const title = readTitle(value.title);
  if (typeof html !== "string" || html.trim() === "") return refuse("note の記事の本文が入っていませんでした。");
  if (html.length > MAX_HTML) return refuse("note の記事の本文が200万字を超えているため、取り込みませんでした。");
  if (cover !== undefined && !isHttps(cover)) return refuse("note の記事の扉絵のアドレスの形が正しくありません。");
  if (date !== undefined && (typeof date !== "string" || !PUBLISHED_AT.test(date) || !Number.isFinite(Date.parse(date)))) {
    return refuse("note の記事の公開日時の形が正しくありません。");
  }
  return {
    kind: "article",
    ...common,
    id,
    title,
    html,
    images: readImages(value.images),
    ...(typeof cover === "string" ? { cover } : {}),
    ...(typeof date === "string" ? { date } : {}),
  };
}

function readImages(value: unknown): NoteBackupImage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return refuse("note の記事の画像の形が正しくありません。");
  if (value.length > MAX_IMAGES) return refuse(`note の記事の画像が${MAX_IMAGES}枚を超えているため、取り込みませんでした。`);
  const seen = new Set<string>();
  return value.map((image: unknown) => {
    if (
      !isObject(image) ||
      typeof image.ref !== "string" ||
      !IMAGE_REF.test(image.ref) ||
      seen.has(image.ref) ||
      !isHttps(image.url)
    ) {
      return refuse("note の記事の画像の形が正しくありません。");
    }
    seen.add(image.ref);
    return { ref: image.ref, url: image.url };
  });
}

function readItems<T>(value: unknown, read: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value)) return refuse("note のバックアップの並びの形が正しくありません。");
  if (value.length === 0) return refuse("note のバックアップの並びに、1件も入っていませんでした。");
  if (value.length > MAX_ITEMS) return refuse(`note のバックアップの並びが${MAX_ITEMS}件を超えているため、取り込みませんでした。`);
  return value.map((item: unknown) =>
    isObject(item) ? read(item) : refuse("note のバックアップの並びの形が正しくありません。")
  );
}

function readListItem(item: Record<string, unknown>): NoteBackupListItem {
  const { date } = item;
  const listed = { id: articleId(item.id), title: readTitle(item.title) };
  if (date === undefined) return listed;
  if (typeof date !== "string" || date.trim() === "" || date.length > MAX_LIST_DATE) {
    return refuse("note の記事の一覧の、日時の形が正しくありません。");
  }
  return { ...listed, date: oneLine(date) };
}

function readSummary(item: Record<string, unknown>): NoteBackupMagazineSummary {
  const count = readCount(item.count);
  return { id: magazineId(item.id), title: readTitle(item.title), ...(count !== undefined ? { count } : {}) };
}

/** 本人でない記事のアカウント名は受けても渡さない（番号と題だけを持つ決まり。設計書6.121） */
function readMagazineItem(item: Record<string, unknown>): NoteBackupMagazineItem {
  const { own, account } = item;
  if (own !== undefined && typeof own !== "boolean") {
    return refuse("note のマガジンの、本人の記事かどうかの形が正しくありません。");
  }
  if (account !== undefined && (typeof account !== "string" || !NOTE_ACCOUNT.test(account))) {
    return refuse("note のマガジンの、記事のアカウント名の形が正しくありません。");
  }
  return { id: articleId(item.id), title: readTitle(item.title), ...(own !== undefined ? { own } : {}) };
}

/** 同じ番号が重なっていたら、はじめの所にまとめる（題が空なら、あとの題で埋める） */
function onceEach<T extends { readonly id: string; readonly title: string }>(items: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    const before = byId.get(item.id);
    if (!before) byId.set(item.id, item);
    else if (before.title === "" && item.title !== "") byId.set(item.id, { ...before, title: item.title });
  }
  return [...byId.values()];
}

function articleId(value: unknown): string {
  return typeof value === "string" && NOTE_ARTICLE_ID.test(value)
    ? value
    : refuse("note の記事の番号が入っていないか、形が正しくありません。");
}

function magazineId(value: unknown): string {
  return typeof value === "string" && NOTE_MAGAZINE_ID.test(value)
    ? value
    : refuse("note のマガジンの番号が入っていないか、形が正しくありません。");
}

function readTitle(value: unknown): string {
  if (typeof value !== "string") return refuse("note のバックアップに、題の欄がありませんでした。");
  if (value.length > MAX_TITLE) return refuse(`note のバックアップの題が${MAX_TITLE}字を超えているため、取り込みませんでした。`);
  return oneLine(value);
}

function readCount(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < MAX_COUNT
    ? value
    : refuse("note のマガジンの件数の形が正しくありません。");
}

/** 題と日時は1行の字にする（改行のまま `# 題` の行へ置くと、残りが本文になる） */
function oneLine(value: string): string {
  return value.replace(/\p{Cc}+/gu, " ").trim();
}

function isHttps(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_URL && HTTPS_URL.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// `./paths` ではなく `./pathText`（vscode を持ち込まない。モバイル版にも同じ形を写す。設計書6.121）
import * as path from "./pathText";
import { isConflictSideFile } from "./conflictFile";
import { nextDatedName, parseEpisodeFileName, sanitizeFileName } from "./episodeParser";
import { readNoteImageSources } from "./noteImageLinks";
import { fitsFileNameLength, isReservedFileName, planNoteTitleRename } from "./noteTitleFileName";
import {
  NOTE_ACCOUNT,
  NOTE_ARTICLE_ID,
  NOTE_MAGAZINE_ID,
  type NoteBackupArticle,
  type NoteBackupList,
  type NoteBackupMagazineItem,
} from "./noteBackupEnvelope";

/**
 * note のアカウントの作品の置き方（設計書6.121）：記事のファイルの名前と中の形、記事の一覧の控え
 * （`設定/note記事一覧.json`）、マガジンの並び（`マガジン/<名前>.json`）。**判断と合わせ方だけ**の純関数で、
 * 読み書きは `noteLibraryStore.ts`、画面は `features/importNoteBackup.ts` が持つ。
 *
 * ## 並びに無いことは「消えた」ではない
 *
 * 一覧は画面に並んだ分だけ、マガジンは下まで送る前なら途中までしか届かない（投稿ヘルパーの設計書「4.9の3」）。
 * 合わせるときは足すだけで、届かなかった記事を外さない。
 *
 * ## 読めなかった欄で、分かっている値を消さない
 *
 * 題が空の字・`own` が無いのは「読めなかった」「分からない」。前の値を残す。前より古い封筒（ヘルパーの
 * 渡し直し）は、足りない所を埋めるだけにする。
 *
 * ## 知らない欄・知らない項目はそのまま残す
 *
 * マガジンは note の記事のほかに同じ書庫の小説の話も指す（設計書6.121。まだ作っていない）。先に新しい
 * バージョンが書いた項目を、このバージョンの取り込みが落とさないようにする。
 */

export const NOTE_ARTICLE_DIR = "記事";
export const NOTE_MAGAZINE_DIR = "マガジン";
/** エクスポートから入れた、まだ公開していない記事の置き場（「記事」の下） */
export const NOTE_DRAFT_DIR = "下書き";
/** `設定/` の直下に置く（Git で同期する） */
export const NOTE_ARTICLES_FILE = "note記事一覧.json";
export const NOTE_LIBRARY_SCHEMA_VERSION = "1";
const SCHEMA_VERSION = NOTE_LIBRARY_SCHEMA_VERSION;

/** アカウントの作品のフォルダーの名前 */
export function noteAccountFolderName(account: string): string {
  return `note_${account}`;
}

/* ── 記事のファイル ─────────────────────────────── */

/**
 * 記事のファイルの中身。題は、原稿（note）の書く面と同じ頭の `# 題`（題が読めなければ行ごと置かない）。
 * 新しいファイルは UTF-8・LF で末尾に改行（新しい話を作るときと同じ）
 */
export function noteArticleText(title: string, body: string): string {
  return `${title === "" ? "" : `# ${title}\n\n`}${body}\n`;
}

/** 手元の記事の題（頭の `# 題` の字）。無ければ空の字 */
export function noteLocalTitle(text: string): string {
  const first = toLf(text).split("\n").find((line) => line.trim() !== "") ?? "";
  return /^#[ \t\u3000]+(\S.*)$/u.exec(first)?.[1].trim() ?? "";
}

/** 同じ中身か。改行コードと末尾の空の行は見ない（書き戻しの道が揃えることがある） */
export function sameNoteText(a: string, b: string): boolean {
  return toLf(a).replace(/\n+$/u, "") === toLf(b).replace(/\n+$/u, "");
}

function toLf(text: string): string {
  return text.replace(/^\ufeff/u, "").replace(/\r\n?/gu, "\n");
}

/**
 * ファイル名に使う公開日（`2026-11-28`）。**時差が書いてあれば、書いてある日付のまま**——note の画面に出る
 * 日付と同じになる。時差が `Z` のときだけ、この機械の日付へ直す
 */
export function noteDateKey(date: string): string {
  if (!/z$/iu.test(date)) return date.slice(0, 10);
  const at = new Date(date);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/**
 * 記事のファイル名（`2026-11-28_春の雨.md`）。
 *
 * 日付の部分は「新規投稿」と同じ決まり（同じ日の2本目からは `_2`）、題の部分は保存のときの
 * 「記事の題をファイル名へ」と同じ組み立てを通す。**別の組み立てにすると、取り込んだ記事を最初に保存した
 * ときに名前の変更を訊かれる。** 公開日時が読めなければ題だけ、題をファイル名にできなければ記事の番号。
 */
export function noteArticleFileName(input: {
  folder: string;
  id: string;
  /** 公開日（`noteDateKey`）。読めなければ無い */
  dateKey?: string;
  text: string;
  /** そのフォルダーに今ある名前 */
  existing: readonly string[];
}): string {
  const manuscripts = input.existing.filter((name) => /\.(?:md|txt)$/iu.test(name) && !isConflictSideFile(name));
  const base = input.dateKey ? nextDatedName(manuscripts.map(parseEpisodeFileName), input.dateKey) : input.id;
  const plan = planNoteTitleRename({ filePath: path.join(input.folder, `${base}.md`), text: input.text });
  const wanted = plan.kind === "rename" ? plan.fileName : `${base}.md`;
  return freeName(wanted.slice(0, -".md".length), ".md", input.existing);
}

/** 空いている名前。大小の違いだけの名前は、Windows と Mac では同じファイルになるので空いていないとみなす */
function freeName(stem: string, extension: string, existing: readonly string[]): string {
  for (let n = 1; ; n++) {
    const candidate = `${stem}${n === 1 ? "" : `_${n}`}${extension}`;
    if (!existing.some((name) => sameName(name, candidate))) return candidate;
  }
}

function sameName(a: string, b: string): boolean {
  return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
}

/* ── JSON の共通 ─────────────────────────────────── */

export type JsonObject = Record<string, unknown>;

/** 読めない形。**直さずに止める**（呼ぶ側がファイルの名前を添えて作者に言う） */
export class NoteLibraryFormatError extends Error {}

function objectOf(raw: unknown, what: string): JsonObject {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new NoteLibraryFormatError(`${what}の形が正しくありません`);
  }
  return raw as JsonObject;
}

function listOf(raw: unknown, what: string): JsonObject[] {
  if (!Array.isArray(raw)) throw new NoteLibraryFormatError(`${what}が並びになっていません`);
  return raw.map((item: unknown) => objectOf(item, what));
}

function checkVersion(raw: JsonObject): void {
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new NoteLibraryFormatError("このバージョンでは読み込めない形式です（schemaVersion）");
  }
}

/**
 * 前の並びと届いた並びを合わせる。**届いた順を主にし、届かなかったものは前の並びでの隣のあとに残す。**
 *
 * `keyOf` が undefined を返す項目（このバージョンの知らない項目）も、届かなかったものとして同じ所に残る
 */
export function mergeOrdered<T>(
  existing: readonly T[],
  arrived: readonly T[],
  keyOf: (item: T) => string | undefined,
  combine: (before: T, now: T) => T
): T[] {
  const arrivedKeys = new Set(arrived.map(keyOf));
  const before = new Map<string, T>();
  /** 届かなかった項目を、前の並びで直前にあった「届いた項目」ごとに集める（先頭のものは ""） */
  const followers = new Map<string, T[]>();
  let anchor = "";
  for (const item of existing) {
    const key = keyOf(item);
    if (key !== undefined && arrivedKeys.has(key)) {
      before.set(key, item);
      anchor = key;
      continue;
    }
    followers.set(anchor, [...(followers.get(anchor) ?? []), item]);
  }
  const out = [...(followers.get("") ?? [])];
  for (const item of arrived) {
    const key = keyOf(item) ?? "";
    const old = before.get(key);
    out.push(old === undefined ? item : combine(old, item), ...(key === "" ? [] : (followers.get(key) ?? [])));
  }
  return out;
}

/**
 * 分かっている値に、届いた値を重ねる。題の空の字は「読めなかった」なので、前の題を消さない。
 * 古い封筒なら、まだ無い欄だけを埋める
 */
function overlay(before: JsonObject, arrived: JsonObject, older: boolean): JsonObject {
  const next: JsonObject = { ...before };
  for (const [key, value] of Object.entries(arrived)) {
    if (value === undefined) continue;
    const known = next[key] !== undefined && next[key] !== "";
    if (known && (older || value === "")) continue;
    next[key] = value;
  }
  return next;
}

/** 届いたほうが前より古いか。時刻が読めなければ、届いたほうを新しいとみなす */
function isOlder(arrivedReadAt: string, before: unknown): boolean {
  return typeof before === "string" && Date.parse(arrivedReadAt) < Date.parse(before);
}

const idOf = (item: JsonObject): string | undefined => (typeof item.id === "string" ? item.id : undefined);

/* ── 記事の一覧の控え（設定/note記事一覧.json） ───────────── */

/**
 * 控えの形を確かめる。中身は知らない欄ごとそのまま返す。
 *
 * ```json
 * { "schemaVersion": "1", "account": "sample_writer",
 *   "articles": [ { "id": "n…", "title": "…", "listDate": "2026年11月28日 16:16",
 *                   "publishedAt": "2026-11-28T16:16:35.000+09:00", "cover": "https://…", "readAt": "…",
 *                   "images": [ { "url": "https://…", "src": "画像/2026-11-28_春の雨-1.png" } ] } ] }
 * ```
 *
 * `images` は、手元に保存した本文の画像の組（note のアドレスと、本文に書いた道）。もう一度取り込んだときに、
 * 比べる前に両側をそろえる。**形が違っても読めない控えとはしない**（比べが外れるだけで、記事の番号や日時は使える）
 *
 * 記事のファイルの場所は持たない。場所の正は投稿の記録（`posts[]` の `siteEpisodeId`）1つで、
 * ファイル名の変更に付いていくのもそちらだけのため
 */
export function readNoteArticles(raw: unknown): JsonObject {
  const value = objectOf(raw, "記事の一覧の記録");
  checkVersion(value);
  if (value.account !== undefined && (typeof value.account !== "string" || !NOTE_ACCOUNT.test(value.account))) {
    throw new NoteLibraryFormatError("アカウント名（account）の形が正しくありません");
  }
  for (const article of listOf(value.articles, "記事（articles）")) {
    if (typeof article.id !== "string" || !NOTE_ARTICLE_ID.test(article.id) || typeof article.title !== "string") {
      throw new NoteLibraryFormatError("記事（articles）の番号か題の形が正しくありません");
    }
  }
  return value;
}

export function noteAccountOf(articles: JsonObject | undefined): string | undefined {
  return typeof articles?.account === "string" ? articles.account : undefined;
}

/** どのアカウントの作品かを書き留める。**もう書いてあれば替えない**（ほかのアカウントの作品にしない） */
export function withNoteAccount(current: JsonObject | undefined, account: string | undefined): JsonObject {
  const base = current ?? { schemaVersion: SCHEMA_VERSION, articles: [] };
  if (account === undefined || noteAccountOf(base) !== undefined) return base;
  const { schemaVersion, ...rest } = base;
  return { schemaVersion, account, ...rest };
}

/** 記事1本の公開日時・扉絵のアドレスなどを控える */
export function withNoteArticle(current: JsonObject | undefined, envelope: NoteBackupArticle): JsonObject {
  return withArticles(withNoteAccount(current, envelope.account), envelope.readAt, [
    { id: envelope.id, title: envelope.title, publishedAt: envelope.date, cover: envelope.cover, readAt: envelope.readAt },
  ], false);
}

/**
 * エクスポートから入れた下書きの場所（番号 → 作品からの道）。投稿の記録には書けない（投稿済みに見える）ので、
 * もう一度取り込んだときに重ねないための控えとしてここに持つ
 */
export function noteDraftPaths(articles: JsonObject | undefined): Map<string, string> {
  const list: unknown[] = Array.isArray(articles?.drafts) ? articles.drafts : [];
  return new Map(
    list.flatMap((item) => {
      const { id, path } = (typeof item === "object" && item !== null ? item : {}) as { id?: unknown; path?: unknown };
      return typeof id === "string" && NOTE_ARTICLE_ID.test(id) && typeof path === "string" ? [[id, path] as const] : [];
    })
  );
}

export function withNoteDraft(current: JsonObject, id: string, episodePath: string, readAt: string): JsonObject {
  // 並びでない `drafts`（知らない形）には触らない
  if (current.drafts !== undefined && !Array.isArray(current.drafts)) return current;
  const others = ((current.drafts as unknown[] | undefined) ?? []).filter(
    (item) => typeof item !== "object" || item === null || (item as JsonObject).id !== id
  );
  return { ...current, drafts: [...others, { id, path: episodePath, readAt }] };
}

/** その記事の、保存した画像の組（アドレス → 本文に書いた道） */
export function noteArticleImages(articles: JsonObject | undefined, id: string): Map<string, string> {
  const list: unknown[] = Array.isArray(articles?.articles) ? articles.articles : [];
  const found = list.find((item) => typeof item === "object" && item !== null && (item as JsonObject).id === id);
  return readNoteImageSources((found as JsonObject | undefined)?.images);
}

/**
 * 保存した画像の組を足す。同じアドレスは新しい道に替え、ほかの組と知らない件・知らない欄は残す。
 * 控えに無い記事と、並びでない `images`（知らない形）には足さない
 */
export function withNoteArticleImages(
  current: JsonObject,
  id: string,
  pairs: ReadonlyMap<string, string>
): JsonObject {
  if (pairs.size === 0) return current;
  const articles = listOf(current.articles, "記事（articles）").map((article) => {
    if (article.id !== id || (article.images !== undefined && !Array.isArray(article.images))) return article;
    const rest = new Map(pairs);
    const images = ((article.images as unknown[] | undefined) ?? []).map((item) => {
      const url = typeof item === "object" && item !== null ? (item as JsonObject).url : undefined;
      const src = typeof url === "string" ? rest.get(url) : undefined;
      if (src === undefined) return item;
      rest.delete(url as string);
      return { ...(item as JsonObject), src };
    });
    return { ...article, images: [...images, ...[...rest].map(([url, src]) => ({ url, src }))] };
  });
  return { ...current, articles };
}

/** 記事の一覧の画面の並びを控える */
export function withNoteList(current: JsonObject | undefined, envelope: NoteBackupList): JsonObject {
  return withArticles(
    withNoteAccount(current, envelope.account),
    envelope.readAt,
    envelope.articles.map((item) => ({ id: item.id, title: item.title, listDate: item.date, readAt: envelope.readAt })),
    true
  );
}

function withArticles(base: JsonObject, readAt: string, arrived: readonly JsonObject[], ordered: boolean): JsonObject {
  const existing = listOf(base.articles, "記事（articles）");
  const fresh = arrived.map((item) => overlay({}, item, false));
  const combine = (before: JsonObject, now: JsonObject) => overlay(before, now, isOlder(readAt, before.readAt));
  const merged = ordered
    ? mergeOrdered(existing, fresh, idOf, combine)
    : // 1本だけ届いたときは、並びを変えない（無ければ頭に足す。一覧は新しい順）
      existing.some((item) => item.id === fresh[0].id)
      ? existing.map((item) => (item.id === fresh[0].id ? combine(item, fresh[0]) : item))
      : [...fresh, ...existing];
  return { ...base, articles: merged };
}

/* ── マガジンの並び（マガジン/<名前>.json） ───────────────── */

/** マガジンについて届いたこと（中の並びの画面か、マガジンの一覧の画面） */
export interface NoteMagazineArrival {
  id: string;
  title: string;
  total?: number;
  readAt: string;
  /** マガジンの一覧の画面からは並びが届かない */
  items?: readonly NoteBackupMagazineItem[];
}

/**
 * マガジンのファイルの形を確かめる。
 *
 * ```json
 * { "schemaVersion": "1", "id": "m…", "title": "短編集", "total": 3, "readAt": "…",
 *   "items": [ { "kind": "note", "id": "n…", "title": "…", "own": true } ] }
 * ```
 *
 * `items` の `kind` は、あとで同じ書庫の小説の話を同じ並びに入れるため（設計書6.121）。知らない `kind` は
 * 読まずに残す
 */
export function readNoteMagazine(raw: unknown): JsonObject & { id: string } {
  const value = objectOf(raw, "マガジンの並び");
  checkVersion(value);
  if (typeof value.id !== "string" || !NOTE_MAGAZINE_ID.test(value.id) || typeof value.title !== "string") {
    throw new NoteLibraryFormatError("マガジンの番号か題の形が正しくありません");
  }
  for (const item of listOf(value.items, "マガジンの並び（items）")) {
    if (item.kind === "note" && (typeof item.id !== "string" || !NOTE_ARTICLE_ID.test(item.id))) {
      throw new NoteLibraryFormatError("マガジンの並び（items）の記事の番号の形が正しくありません");
    }
  }
  return value as JsonObject & { id: string };
}

const noteItemKey = (item: JsonObject): string | undefined => (item.kind === "note" ? idOf(item) : undefined);

export function mergeNoteMagazine(current: JsonObject | undefined, arrival: NoteMagazineArrival): JsonObject {
  const base = current ?? { schemaVersion: SCHEMA_VERSION, id: arrival.id, title: "" };
  const older = isOlder(arrival.readAt, base.readAt);
  const next = overlay(base, { title: arrival.title, total: arrival.total, readAt: arrival.readAt }, older);
  const existing = base.items === undefined ? [] : listOf(base.items, "マガジンの並び（items）");
  const arrived = (arrival.items ?? []).map((item) =>
    overlay({ kind: "note" }, { id: item.id, title: item.title, own: item.own }, false)
  );
  const { items: _items, ...head } = next;
  return {
    ...head,
    // 古い封筒では、前の並びの順を主にする
    items: older
      ? mergeOrdered(arrived, existing, noteItemKey, (now, before) => overlay(before, now, true))
      : mergeOrdered(existing, arrived, noteItemKey, (before, now) => overlay(before, now, false)),
  };
}

/**
 * マガジンのファイル名。**名前を題から決めるのは初めて作るときだけ**で、あとは番号（`id`）で照らす
 * （題は変わるし、読めないこともある）。題をファイル名にできなければ番号
 */
export function noteMagazineFileName(input: {
  folder: string;
  id: string;
  title: string;
  existing: readonly string[];
}): string {
  const safe = sanitizeFileName(input.title);
  const usable =
    safe !== "" &&
    !safe.startsWith(".") &&
    !isConflictSideFile(`${safe}.json`) &&
    !isReservedFileName(`${safe}.json`) &&
    // 同じ名前があって番号が付いても収まるように、少し余らせる
    fitsFileNameLength(path.join(input.folder, `${safe}_99.json`), `${safe}_99.json`);
  return freeName(usable ? safe : input.id, ".json", input.existing);
}

/** 届いた並びのうち、まだ手元に無い本人の記事の数（本人の記事か分からないものは数える） */
export function missingNoteArticles(
  items: ReadonlyArray<{ readonly id: string; readonly own?: boolean }>,
  held: ReadonlySet<string>
): number {
  return items.filter((item) => item.own !== false && !held.has(item.id)).length;
}

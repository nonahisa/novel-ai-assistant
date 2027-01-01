import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { KeepingReplaceError, replaceKeepingRecovery } from "./atomicWrite";
import { isConflictSideFile } from "./conflictFile";
import { hashBytes } from "./hash";
import { detectJsonFileFormat, formatJsonForFile, NEW_JSON_FILE_FORMAT } from "./jsonFileFormat";
import { readBytesIfExists } from "./ledgerRead";
import {
  mergeNoteMagazine,
  NOTE_ARTICLES_FILE,
  NOTE_MAGAZINE_DIR,
  noteMagazineFileName,
  readNoteArticles,
  readNoteMagazine,
  type JsonObject,
  type NoteMagazineArrival,
} from "./noteLibrary";
import { hasUnsavedChanges } from "./textFile";
import { isNotFound } from "./fileRead";
import { readWorkConfig, workPaths } from "./workRegistry";

/**
 * note のアカウントの作品の控え（記事の一覧・マガジンの並び）の読み書き（設計書6.121）。
 *
 * - **読めないファイルを「無い」とみなさない**（`ledgerRead.ts`）。無いとみなすと、いま届いた分だけの
 *   新しいファイルで、それまでの並びを置き換える
 * - **壊れた JSON は直さずに止める**（実装ルール2）
 * - 在るファイルの書き換えは `replaceKeepingRecovery`（控えを残し、読んだあとに変わっていたら書かない）
 * - 中身が同じなら書かない（同じ封筒を2度受けても、1バイトも変わらない）
 */

/** 止めた理由。文は作者に見せられる形 */
export class NoteLibraryStoreError extends Error {}

interface Loaded<T extends JsonObject> {
  value: T;
  bytes: Uint8Array;
}

async function load<T extends JsonObject>(
  target: string,
  label: string,
  read: (raw: unknown) => T
): Promise<Loaded<T> | undefined> {
  let bytes: Uint8Array | undefined;
  try {
    bytes = await readBytesIfExists(target);
  } catch (error) {
    throw new NoteLibraryStoreError(`${label} を読み込めませんでした（${messageOf(error)}）。少し待ってから、もう一度お試しください。`);
  }
  if (!bytes) return undefined;
  try {
    return { value: read(JSON.parse(new TextDecoder().decode(bytes))), bytes };
  } catch (error) {
    throw new NoteLibraryStoreError(
      `${label} の内容を読み込めませんでした（${messageOf(error)}）。直してからもう一度お試しください（自動では書き換えません）。`
    );
  }
}

/** 今の中身から新しい中身を作って書く。読んでから書くまでに外で変わっていたら、1度だけ読み直してやり直す */
async function update<T extends JsonObject>(
  target: string,
  label: string,
  read: (raw: unknown) => T,
  change: (current: T | undefined) => JsonObject
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const loaded = await load(target, label, read);
    const text = formatJsonForFile(
      change(loaded?.value),
      loaded ? detectJsonFileFormat(loaded.bytes) : NEW_JSON_FILE_FORMAT
    );
    const next = new TextEncoder().encode(text);
    if (loaded && hashBytes(loaded.bytes) === hashBytes(next)) return false;
    if (hasUnsavedChanges(target)) {
      throw new NoteLibraryStoreError(`${label} に、保存していない変更があります。保存するか閉じてから、もう一度お試しください。`);
    }
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    try {
      const written = await replaceKeepingRecovery(target, next, loaded ? hashBytes(loaded.bytes) : null);
      if (written.kind === "placed") return true;
    } catch (error) {
      throw error instanceof KeepingReplaceError ? new NoteLibraryStoreError(error.messageFor(label)) : error;
    }
    if (attempt > 0) {
      throw new NoteLibraryStoreError(
        `${label} は保存していません。ほかの操作（同期など）が同時に書き換えています。少し待ってから、もう一度お試しください。`
      );
    }
  }
}

/* ── 記事の一覧の控え ─────────────────────────────── */

async function articlesTarget(work: WorkEntry): Promise<string> {
  return path.join(workPaths(work, await readWorkConfig(work)).settings, NOTE_ARTICLES_FILE);
}

/** 控え。**無いと分かったときだけ undefined**、読めなければ投げる */
export async function loadNoteArticles(work: WorkEntry): Promise<JsonObject | undefined> {
  return (await load(await articlesTarget(work), articlesLabel(work), readNoteArticles))?.value;
}

/** 控えを書き換える。変わらなければ書かずに false */
export async function updateNoteArticles(
  work: WorkEntry,
  change: (current: JsonObject | undefined) => JsonObject
): Promise<boolean> {
  return update(await articlesTarget(work), articlesLabel(work), readNoteArticles, change);
}

function articlesLabel(work: WorkEntry): string {
  return `「${work.title}」の${NOTE_ARTICLES_FILE}`;
}

/* ── マガジンの並び ──────────────────────────────── */

/**
 * 届いたマガジンを、番号（`id`）で照らして1つずつ書く。書き換えたファイルの数を返す。
 *
 * **読めないファイルが1つでもあれば、新しいファイルを作らずに止める**——それが同じマガジンかもしれず、
 * 作ると同じマガジンが2つになる
 */
export async function updateNoteMagazines(
  work: WorkEntry,
  arrivals: readonly NoteMagazineArrival[]
): Promise<number> {
  const folder = path.join(work.folderPath, NOTE_MAGAZINE_DIR);
  const names = await jsonNames(folder);
  const fileOf = new Map<string, string>();
  let unreadable: unknown;
  for (const name of names) {
    try {
      const loaded = await load(path.join(folder, name), magazineLabel(name), readNoteMagazine);
      if (loaded && !fileOf.has(loaded.value.id)) fileOf.set(loaded.value.id, name);
    } catch (error) {
      unreadable ??= error;
    }
  }
  if (unreadable !== undefined && arrivals.some((arrival) => !fileOf.has(arrival.id))) throw unreadable;

  let changed = 0;
  for (const arrival of arrivals) {
    let name = fileOf.get(arrival.id);
    if (name === undefined) {
      name = noteMagazineFileName({ folder, id: arrival.id, title: arrival.title, existing: names });
      names.push(name);
    }
    const written = await update(path.join(folder, name), magazineLabel(name), readNoteMagazine, (current) => {
      if (current && current.id !== arrival.id) {
        throw new NoteLibraryStoreError(`${magazineLabel(name)} が、別のマガジンのものに変わっています。もう一度お試しください。`);
      }
      return mergeNoteMagazine(current, arrival);
    });
    if (written) changed += 1;
  }
  return changed;
}

function magazineLabel(name: string): string {
  return `${NOTE_MAGAZINE_DIR}/${name}`;
}

async function jsonNames(folder: string): Promise<string[]> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(folder));
  } catch (error) {
    if (isNotFound(error)) return [];
    throw new NoteLibraryStoreError(`「${NOTE_MAGAZINE_DIR}」フォルダーの中を読み込めませんでした（${messageOf(error)}）。`);
  }
  return entries
    .filter(([name, type]) => type === vscode.FileType.File && /\.json$/iu.test(name))
    .map(([name]) => name)
    .filter((name) => !name.startsWith(".") && !isConflictSideFile(name))
    .sort((a, b) => a.localeCompare(b));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

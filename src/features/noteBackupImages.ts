import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { hashBytes } from "../core/hash";
import { workLog } from "../core/logger";
import { NOTE_IMAGE_LIMITS, noteBodyImageExtension, type NoteImageWritable } from "../core/noteImage";
import { noteAssetRefusal, noteImageAddresses, withNoteImageSources } from "../core/noteImageLinks";
import { resolveNoteImagePath } from "../core/noteSurface";
import * as path from "../core/paths";
import { isWebRuntime } from "../core/runtime";
import { withCancellableProgress } from "../views/progress";
import { hasNoteCover, placeNoteCover, usableNoteCover } from "./noteCoverHost";
import { placeNoteImages } from "./noteImageHost";
import { fetchOk, FetchRefusedError, nodeResolveHost, readCapped, type ResolveHost } from "./publicFetch";

/**
 * 取り込んだ note の記事の画像と扉絵を読み、作品フォルダーに置く（作者の決定 2026-12-28「扉絵も本文の画像も
 * 保存」。設計書6.121）。原稿への書き込みは持たない（呼ぶ側の `importNoteBackup.ts`）。
 *
 * - 読みに行くのは note の画像の置き場だけ（`noteAssetRefusal`。転送先も同じ相手だけ）。Cookie も鍵も付けない
 * - 届いたものは信用しない：大きさ・枚数・時間に上限を置き、種類は中身の頭の印で見る
 * - **1枚の失敗で取り込みを止めない。** 読めなかった画像は、本文に note のアドレスのまま残る
 * - 在る画像・在る扉絵は上書きしない
 */

/** ログの書き先。**並べて読むので、書き先の決まった口で残す**（共有の書き先は、待つ間に替わりうる） */
type Log = (text: string) => void;

const logOf = (work: WorkEntry): Log => {
  const log = workLog(work.folderPath);
  return (text) => log.line(text);
};

/** 並べて読む数 */
const AT_ONCE = 4;
/** 1枚を待つ時間と、全部で待つ時間 */
const EACH_MS = 20_000;
const ALL_MS = 60_000;
/** 1回に読む本文の画像の枚数（封筒の上限と同じ） */
const MAX_IMAGES = NOTE_IMAGE_LIMITS.bodyCount;
/** 扉絵の生の大きさの上限。ヘルパーの数え方での上限は、読んだあとに `usableNoteCover` が見る */
const COVER_BYTES = NOTE_IMAGE_LIMITS.coverBytes;
/** 本文の画像に WebP は置けない（`noteBodyImageExtension`）ので、選べる相手にはほかの形を頼む */
const ACCEPT = "image/png,image/jpeg,image/gif,image/*;q=0.5";

/** 読めなかった・置けなかった。`again` は、やり直せば変わりうるもの */
interface Missed {
  readonly again: boolean;
}

type ReadImage = { readonly bytes: Uint8Array } | Missed;

export interface ArrivedImages {
  readonly body: ReadonlyMap<string, ReadImage>;
  readonly cover?: ReadImage;
}

const NOTHING_READ: ArrivedImages = { body: new Map() };

/** 控えの組のうち、指す画像が手元に在るもの（無くなったものは、もう一度読む） */
export async function presentSources(
  work: WorkEntry,
  articlePath: string,
  sources: ReadonlyMap<string, string>
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [url, src] of sources) {
    const target = resolveNoteImagePath(articlePath, src, work.folderPath);
    if (target && (await isFile(target))) out.set(url, src);
  }
  return out;
}

async function isFile(target: string): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(path.toUri(target))).type & vscode.FileType.File) !== 0;
  } catch {
    return false;
  }
}

/** 扉絵の枠が空なら、そのアドレス。在るとき・確かめられないときは無い（読みに行かない） */
export async function wantedCover(
  work: WorkEntry,
  articlePath: string,
  cover: string | undefined
): Promise<string | undefined> {
  if (cover === undefined) return undefined;
  try {
    return (await hasNoteCover(work, articlePath)) ? undefined : cover;
  } catch (error) {
    logOf(work)(`note の扉絵の保存先を確認できないため、読み込みませんでした：${messageOf(error)}`);
    return undefined;
  }
}

/** 画像と扉絵をメモリへ読む。何も書かない。読むものが無ければ、すぐに戻る */
export async function readArrivedImages(input: {
  work: WorkEntry;
  addresses: readonly string[];
  cover?: string;
  resolveHost?: ResolveHost;
}): Promise<ArrivedImages> {
  const { addresses, cover } = input;
  if (addresses.length === 0 && cover === undefined) return NOTHING_READ;
  const resolveHost = input.resolveHost ?? nodeResolveHost;
  const log = logOf(input.work);
  return withCancellableProgress("note の画像を読んでいます", async (_progress, token) => {
    const all = new AbortController();
    const timer = setTimeout(() => all.abort(), ALL_MS);
    const stopping = token.onCancellationRequested(() => all.abort());
    const body = new Map<string, ReadImage>();
    let read: ReadImage | undefined;
    let total = 0;
    const jobs: Array<() => Promise<void>> = [];
    // 扉絵を先に。画像が多くて時間が切れても、扉絵は入るように
    if (cover !== undefined) {
      jobs.push(async () => {
        read = await readOne(log, "扉絵", cover, COVER_BYTES, all.signal, resolveHost, (bytes) =>
          usableNoteCover(bytes) ? undefined : "PNG・JPEG・WebP でないか、大きすぎる"
        );
      });
    }
    addresses.forEach((address, index) => {
      const name = `画像${index + 1}枚目`;
      jobs.push(async () => {
        if (index >= MAX_IMAGES) {
          body.set(address, missed(log, name, `1回に読むのは${MAX_IMAGES}枚まで`, true));
          return;
        }
        body.set(
          address,
          await readOne(log, name, address, NOTE_IMAGE_LIMITS.bodyBytes, all.signal, resolveHost, (bytes) => {
            if (!noteBodyImageExtension(bytes)) return "PNG・JPEG・GIF でない";
            if (total + bytes.length > NOTE_IMAGE_LIMITS.bodyTotal) return "合計の上限を超える";
            total += bytes.length;
            return undefined;
          })
        );
      });
    });
    try {
      let next = 0;
      const lane = async (): Promise<void> => {
        while (next < jobs.length) await jobs[next++]();
      };
      await Promise.all(Array.from({ length: AT_ONCE }, lane));
    } finally {
      clearTimeout(timer);
      stopping.dispose();
    }
    return { body, ...(read ? { cover: read } : {}) };
  });
}

/** 1枚を読む。投げない（だめなら、わけをログへ残して `Missed`） */
async function readOne(
  log: Log,
  name: string,
  address: string,
  max: number,
  all: AbortSignal,
  resolveHost: ResolveHost,
  check: (bytes: Uint8Array) => string | undefined
): Promise<ReadImage> {
  const refusal = noteAssetRefusal(address);
  if (refusal) return missed(log, name, refusal, false);
  if (all.aborted) return missed(log, name, "中止したか、時間切れになった", true);
  const one = new AbortController();
  let giveUp: (reason: Error) => void = () => undefined;
  // 中止の合図を聞かない `fetch` でも、待ち続けない
  const stopped = new Promise<never>((_resolve, reject) => {
    giveUp = reject;
  });
  const stop = (): void => {
    one.abort();
    giveUp(new Error("中止したか、時間切れになった"));
  };
  const timer = setTimeout(stop, EACH_MS);
  all.addEventListener("abort", stop);
  try {
    const reading = (async () => {
      const response = await fetchOk(address, one.signal, resolveHost, {
        refuse: noteAssetRefusal,
        headers: { accept: ACCEPT },
      });
      return readCapped(response, max);
    })();
    const bytes = await Promise.race([reading, stopped]);
    if (bytes.length > max) return missed(log, name, `大きすぎる（${max}バイトを超える）`, false);
    const problem = check(bytes);
    return problem ? missed(log, name, problem, false) : { bytes };
  } catch (error) {
    // ブラウザ版では note の側が読ませないことがある。やり直しても変わらないので、勧めない
    return missed(log, name, messageOf(error), !(error instanceof FetchRefusedError) && !isWebRuntime());
  } finally {
    clearTimeout(timer);
    all.removeEventListener("abort", stop);
  }
}

function missed(log: Log, name: string, reason: string, again: boolean): Missed {
  log(`note の${name}は、手元に保存できませんでした：${reason}`);
  return { again };
}

/** 本文の画像を置いた結果 */
export interface PlacedImages {
  /** 置けた画像のアドレスを、手元の道に替えた本文 */
  readonly text: string;
  /** この回に置いた画像の組（控えに足す） */
  readonly pairs: ReadonlyMap<string, string>;
  readonly missed: readonly Missed[];
  /** 原稿に書けなかったとき、この回に置いた画像だけを消す */
  undo(): Promise<void>;
}

/** 読んだ画像を記事の隣の「画像」フォルダーへ置き、本文のアドレスを道に替える。原稿はまだ書かない */
export async function placeArrivedImages(input: {
  work: WorkEntry;
  articlePath: string;
  text: string;
  /** もう手元に在る画像の組 */
  known: ReadonlyMap<string, string>;
  read: ArrivedImages;
  /** 画像の番号を使い回さないために見る、いまの原稿の本文 */
  current?: string;
  /** 原稿の文字コードで書ける字か。どの字も書けるなら省く */
  writable?: NoteImageWritable | undefined;
  /** 替えてよいアドレスか（省けば全部）。外れたものは、そのまま残して数にも入れない */
  only?: (address: string) => boolean;
}): Promise<PlacedImages> {
  const { articlePath, known } = input;
  const log = logOf(input.work);
  const failed: Missed[] = [];
  const wanted: Array<{ url: string; bytes: Uint8Array; extension: string }> = [];
  for (const url of noteImageAddresses(withNoteImageSources(input.text, known))) {
    if (input.only && !input.only(url)) continue;
    const read = input.read.body.get(url) ?? { again: true };
    const extension = "bytes" in read ? noteBodyImageExtension(read.bytes) : undefined;
    if ("bytes" in read && extension) wanted.push({ url, bytes: read.bytes, extension });
    else failed.push("again" in read ? read : { again: false });
  }
  const placed =
    wanted.length === 0
      ? { written: [] }
      : await placeNoteImages({
          episodePath: articlePath,
          items: wanted,
          usedIn: `${input.current ?? ""}\n${input.text}`,
          ...(input.writable ? { writable: input.writable } : {}),
        });
  if (placed.error !== undefined) {
    log(`note の画像を「画像」フォルダーへ置けませんでした：${messageOf(placed.error)}`);
    failed.push(...wanted.slice(placed.written.length).map(() => ({ again: true })));
  }
  const pairs = new Map(placed.written.map(({ src }, at) => [wanted[at].url, src]));
  return {
    text: withNoteImageSources(input.text, new Map([...known, ...pairs])),
    pairs,
    missed: failed,
    undo: async () => {
      for (const [at, { target }] of placed.written.entries()) await removeOwn(log, target, wanted[at].bytes);
    },
  };
}

/** いま置いた画像を消す。中身が変わっていれば、ほかの誰かのものなので残す */
async function removeOwn(log: Log, target: string, bytes: Uint8Array): Promise<void> {
  try {
    const uri = path.toUri(target);
    if (hashBytes(await vscode.workspace.fs.readFile(uri)) !== hashBytes(bytes)) return;
    await vscode.workspace.fs.delete(uri, { useTrash: false });
  } catch (error) {
    log(`記事を書けなかったので消そうとした画像を、消せませんでした（${target}）：${messageOf(error)}`);
  }
}

/** 読んだ扉絵を置く。在れば触らない。`missed` は置けなかったとき */
export async function placeArrivedCover(
  work: WorkEntry,
  articlePath: string,
  read: ReadImage | undefined
): Promise<{ saved: boolean; missed?: Missed }> {
  if (!read) return { saved: false };
  if (!("bytes" in read)) return { saved: false, missed: read };
  try {
    return { saved: await placeNoteCover(work, articlePath, read.bytes) };
  } catch (error) {
    logOf(work)(`note の扉絵を保存できませんでした：${messageOf(error)}`);
    return { saved: false, missed: { again: true } };
  }
}

/** 「画像2枚と扉絵」。どちらも無ければ空 */
function nameOf(images: number, cover: boolean): string {
  return [...(images > 0 ? [`画像${images}枚`] : []), ...(cover ? ["扉絵"] : [])].join("と");
}

/** 手元に保存できなかったものの1文。無ければ空 */
export function missedImagesNote(images: readonly Missed[], cover?: Missed): string {
  const name = nameOf(images.length, cover !== undefined);
  if (name === "") return "";
  const again = [...images, ...(cover ? [cover] : [])].some((one) => one.again);
  return (
    `${name}を手元に保存できませんでした${images.length > 0 ? "（本文の画像は note のアドレスのままです）" : ""}。` +
    (!again
      ? ""
      : images.length > 0
        ? // 原稿を書き換えるので、押し直しただけでは替えない
          "もう一度アイコンを押し、知らせの［画像の保存］を押すと保存し直せます。"
        : "もう一度アイコンを押すと保存し直せます。")
  );
}

/** 保存したものの1文。無ければ空 */
export function savedImagesNote(images: number, cover: boolean): string {
  const name = nameOf(images, cover);
  return name === "" ? "" : `${name}を作品フォルダーに保存しました。`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

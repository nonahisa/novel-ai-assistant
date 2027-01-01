import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import { atomicWriteFile, AtomicWriteFileError } from "../core/atomicWrite";
import { roundTripsInShiftJis } from "../core/sjisFallback";
import { decodeBytes } from "../core/textDecode";
import {
  nextNoteImageNumber,
  NOTE_IMAGE_LIMITS,
  noteBodyImageExtension,
  noteImageAlt,
  noteImageDir,
  noteImageFileName,
  noteImageNamesIn,
  noteImageSrc,
  sniffNoteSourceImage,
  type NoteImageWritable,
} from "../core/noteImage";
import { confirmNoteCoverOverwrite, saveNoteCover, type NoteCoverSaveResult } from "./noteCoverHost";

/**
 * 原稿（note）へ作者の画像を入れる口の、拡張機能の側（設計書6.69「画像を入れる口」）。
 *
 * - `noteImagePick`：選ぶ窓を出し、選んだ画像の中身を画面へ渡す
 * - `noteImageUris`：VS Code のエクスプローラーから落とされた（場所だけが届く）画像を読んで画面へ渡す
 * - `noteImageCover`：画面が 1280×670 の PNG に直した扉絵を保存する（道は扉絵の窓の［保存］と同じ）
 * - `noteImageSave`：文中の画像を `<記事のフォルダー>/画像/` へ保存し、本文に書く道を返す（行を足すのは画面）
 * - `noteImagePlaced`：画面が行を足した（か、足せなかったと知らせた）。これには返事をしない
 *
 * **画面から届いた物は信用しない**（種類・大きさ・枚数をここでも確かめる）。どの用件にも必ず返事をする
 * （返さないと、画面は頼んだまま待ち続ける）。読み書きは `vscode.workspace.fs` だけ（設計書5.8）。
 */
export type NoteImageIncoming =
  | { type: "noteImagePick"; seq?: unknown; purpose?: unknown }
  | { type: "noteImageUris"; seq?: unknown; purpose?: unknown; uris?: unknown }
  | { type: "noteImageCover"; seq?: unknown; dataUrl?: unknown }
  | { type: "noteImageSave"; seq?: unknown; images?: unknown }
  | { type: "noteImagePlaced"; seq?: unknown };

const TYPES = new Set(["noteImagePick", "noteImageUris", "noteImageCover", "noteImageSave", "noteImagePlaced"]);

export function isNoteImageMessage(message: unknown): message is NoteImageIncoming {
  return typeof message === "object" && message !== null && TYPES.has(String((message as { type?: unknown }).type));
}

/**
 * 保存は済んだが、画面が「本文に足した」とまだ言っていない画像。
 * **画面が閉じたら、ここから置き場所を知らせる**（画面はもう何も出せず、画像だけが黙って残る）
 */
export class NoteImagesLeft {
  private readonly waiting = new Map<unknown, string[]>();
  private closed = false;

  constructor(private readonly tell: (relatives: string[]) => void) {}

  /** 画面がもう閉じているか（返事を送っても、作者には見えない） */
  get gone(): boolean {
    return this.closed;
  }

  saved(seq: unknown, relatives: string[]): void {
    if (this.closed) this.tell(relatives);
    else this.waiting.set(seq, relatives);
  }

  placed(seq: unknown): void {
    this.waiting.delete(seq);
  }

  /** 画面が読み込み直された（頼みを覚えていた画面はもう無い） */
  restarted(): void {
    const relatives = [...this.waiting.values()].flat();
    this.waiting.clear();
    if (relatives.length > 0) this.tell(relatives);
  }

  close(): void {
    this.closed = true;
    this.restarted();
  }
}

/** 本文に入らずに残った画像の置き場所を、VS Code の知らせで出す */
export function tellNoteImagesLeft(relatives: string[]): void {
  void vscode.window.showWarningMessage(
    `画像は ${relatives.join("・")} に保存しましたが、原稿の画面が閉じたため、本文には入れていません`
  );
}

const VSCODE_SHIFT_JIS = "shiftjis";

/**
 * 原稿の文字コードで書ける字か（UTF-8 など、どの字も書けるなら undefined）。
 * 文書の文字コードの欄は VS Code 1.90 には無いので、無ければディスクのバイト列と設定で決める（`shiftJisSave.ts` と同じ）
 */
export async function noteImageWritableIn(document: vscode.TextDocument): Promise<NoteImageWritable | undefined> {
  const declared = (document as { encoding?: unknown }).encoding;
  let encoding = typeof declared === "string" ? declared : undefined;
  if (encoding === undefined) {
    const bytes = await Promise.resolve(vscode.workspace.fs.readFile(document.uri)).catch(() => new Uint8Array());
    encoding = bytes.some((byte) => byte >= 0x80)
      ? decodeBytes(bytes).encoding === "shift_jis"
        ? VSCODE_SHIFT_JIS
        : "utf8"
      : vscode.workspace.getConfiguration("files", document.uri).get<string>("encoding", "utf8");
  }
  if (encoding.startsWith("utf")) return undefined;
  // ほかの文字コードは、書ける字の表を持たないので、英数字だけをそのまま書く
  return encoding === VSCODE_SHIFT_JIS ? roundTripsInShiftJis : (ch) => ch.charCodeAt(0) < 0x80;
}

export interface NoteImageContext {
  documentUri: vscode.Uri;
  work: WorkEntry | undefined;
  editorMode: boolean;
  /** この画面で、打った字が読み取り専用で断られているか（設定で読み取り専用にした原稿は、当てるまで分からない） */
  readOnly: boolean;
  /** いまの本文（画像の行にある番号を使い回さないため） */
  text: () => string;
  /** 原稿の文字コードで書ける字か。どの字も書けるなら undefined */
  writable: () => Promise<NoteImageWritable | undefined>;
  left: NoteImagesLeft;
  toWebview: (uri: vscode.Uri) => { toString(): string };
  /** 画面へ送る。**閉じた画面へ送ると投げる**ので、守りはここで持つ */
  post: (reply: Record<string, unknown>) => void;
  log: (text: string) => void;
  /** 扉絵を保存したあと（枠を新しい絵へ） */
  onCoverSaved: () => void;
  /** 文中の画像を置いたあと（「まだ無い」の覚えを捨てる） */
  onImageSaved: (src: string) => void;
}

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)}MB`;

export async function answerNoteImage(message: NoteImageIncoming, given: NoteImageContext): Promise<void> {
  if (message.type === "noteImagePlaced") return given.left.placed(message.seq);
  const ctx: NoteImageContext = {
    ...given,
    post: (reply) => {
      try {
        given.post(reply);
      } catch (error) {
        given.log(`原稿（note）の画像：画面が閉じているので、返事を送れませんでした：${textOf(error)}`);
      }
    },
  };
  const seq = message.seq;
  const failed = (text: string) => ctx.post({ type: "noteImageFailed", seq, message: text });
  if (ctx.editorMode) return failed("編集者モードでは画像を入れられません");
  if (!ctx.work) {
    return failed(
      "作品フォルダーの外の原稿のため、画像を入れられません（作品一覧に登録した作品の原稿で開いてください）"
    );
  }
  try {
    // **保存の前に見る。** 行を足せない原稿だと、画像のファイルだけが残る（扉絵は本文を書き換えないので入れてよい）
    const forBody = message.type === "noteImageSave" || (message.type !== "noteImageCover" && message.purpose !== "cover");
    if (forBody && (ctx.readOnly || (await isReadOnlyFile(ctx.documentUri)))) {
      return failed("この原稿は読み取り専用のため、画像を入れられません");
    }
    switch (message.type) {
      case "noteImagePick":
        return await pick(message, ctx, ctx.work);
      case "noteImageUris":
        return await readDropped(message, ctx);
      case "noteImageCover":
        return await saveCover(message, ctx, ctx.work);
      case "noteImageSave":
        return await saveBody(message, ctx, ctx.work);
    }
  } catch (error) {
    ctx.log(`原稿（note）の画像：途中で失敗しました（${message.type}）：${textOf(error)}`);
    failed("画像を入れられませんでした。もう一度試してください");
  }
}

/** ファイルか置き場そのものが読み取り専用か。確かめられなければ、読み取り専用とは言わない */
async function isReadOnlyFile(uri: vscode.Uri): Promise<boolean> {
  try {
    if (vscode.workspace.fs.isWritableFileSystem(uri.scheme) === false) return true;
    const stat = await vscode.workspace.fs.stat(uri);
    return ((stat.permissions ?? 0) & vscode.FilePermission.Readonly) !== 0;
  } catch {
    return false;
  }
}

async function pick(
  message: { seq?: unknown; purpose?: unknown },
  ctx: NoteImageContext,
  work: WorkEntry
): Promise<void> {
  const cover = message.purpose === "cover";
  const picked = await vscode.window.showOpenDialog({
    title: cover ? "扉絵にする画像の選択" : "本文に入れる画像の選択",
    openLabel: "選択",
    canSelectMany: !cover,
    canSelectFolders: false,
    filters: { 画像: ["png", "jpg", "jpeg", "gif", "webp"] },
    defaultUri: paths.toUri(work.folderPath),
  });
  // 選ぶ窓を出している間に、名前を変えた・閉じたなどで画面が無くなると、選んでも何も起きない
  if (ctx.left.gone && picked && picked.length > 0) {
    void vscode.window.showWarningMessage(
      "原稿の画面が閉じたため、選んだ画像は入れていません。原稿を開き直してから、もう一度選んでください"
    );
    return;
  }
  await readAndPost(picked ?? [], cover, message.seq, ctx);
}

async function readDropped(
  message: { seq?: unknown; purpose?: unknown; uris?: unknown },
  ctx: NoteImageContext
): Promise<void> {
  const uris: vscode.Uri[] = [];
  for (const raw of Array.isArray(message.uris) ? message.uris : []) {
    if (typeof raw !== "string") continue;
    let uri: vscode.Uri;
    try {
      uri = vscode.Uri.parse(raw, true);
    } catch {
      continue;
    }
    /*
      読むのは、手元のファイルか、原稿と同じ置き場（ブラウザ版の作品）だけ。http の絵を取りに行かない・
      落とされた字ひとつで、よその機械（file://機械の名前/…）へつなぎに行かない
    */
    const sameHome = uri.scheme === ctx.documentUri.scheme && uri.authority === ctx.documentUri.authority;
    if (sameHome || (uri.scheme === "file" && uri.authority === "")) uris.push(uri);
  }
  if (uris.length === 0) {
    ctx.post({
      type: "noteImageFailed",
      seq: message.seq,
      message: "落とされた画像を読み込めませんでした。画像のファイルを保存してから、もう一度入れてください",
    });
    return;
  }
  await readAndPost(uris, message.purpose === "cover", message.seq, ctx);
}

/** 画像の中身を読んで画面へ渡す。**読む前に大きさを見る**（大きなファイルを読み込んで捨てない） */
async function readAndPost(
  uris: readonly vscode.Uri[],
  cover: boolean,
  seq: unknown,
  ctx: NoteImageContext
): Promise<void> {
  const limit = cover ? NOTE_IMAGE_LIMITS.coverSourceBytes : NOTE_IMAGE_LIMITS.bodySourceBytes;
  const images: Array<{ name: string; bytes: Uint8Array }> = [];
  const problems: string[] = [];
  const wanted = uris.slice(0, cover ? 1 : NOTE_IMAGE_LIMITS.bodyCount);
  if (wanted.length < uris.length) {
    problems.push(cover ? "扉絵にするのは最初の1枚だけです" : `1回に入れられるのは${wanted.length}枚までです`);
  }
  for (const uri of wanted) {
    const name = paths.basename(paths.fromUri(uri));
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type & vscode.FileType.Directory) {
        problems.push(`「${name}」はフォルダーなので入れていません`);
        continue;
      }
      if (stat.size > limit) {
        problems.push(`「${name}」は${megabytes(limit)}を超えているので入れていません`);
        continue;
      }
      const bytes = await vscode.workspace.fs.readFile(uri);
      // 画像でない中身は画面へ渡さない（場所を名指しするのは画面なので、何でも読める口にしない）
      if (!sniffNoteSourceImage(bytes)) {
        problems.push(`「${name}」は PNG・JPEG・GIF・WebP の画像として読み込めないため入れていません`);
        continue;
      }
      // **写して渡す。** VS Code は画面へ送る値を種類の名前で見分け、Node の Buffer（手元のファイルを読んだ結果）は化ける
      images.push({ name, bytes: new Uint8Array(bytes) });
    } catch (error) {
      ctx.log(`原稿（note）の画像：「${name}」を読めませんでした：${textOf(error)}`);
      problems.push(`「${name}」を読み込めませんでした`);
    }
  }
  // 選ぶ窓を閉じただけなら、何も言わずに終わる（images も message も空）
  ctx.post({ type: "noteImageRead", seq, images, message: problems.join("。") });
}

/**
 * 扉絵を保存している間に画面が閉じていたら、置いた場所を知らせる（知らせたら true。画面への返事は要らない）。
 * 上書きの確かめの窓を出している間に名前を変えると、扉絵は前の名前で置かれ、いまの記事には付かない
 */
export function tellCoverLeft(saved: NoteCoverSaveResult, left: Pick<NoteImagesLeft, "gone">): boolean {
  if (saved.kind !== "saved" || !left.gone) return false;
  void vscode.window.showWarningMessage(
    `扉絵は ${saved.relative} に保存しましたが、その間に原稿の画面が閉じました。記事の名前を変えたときは、扉絵を入れ直してください`
  );
  return true;
}

async function saveCover(
  message: { seq?: unknown; dataUrl?: unknown },
  ctx: NoteImageContext,
  work: WorkEntry
): Promise<void> {
  const saved = await saveNoteCover({
    work,
    episodePath: paths.fromUri(ctx.documentUri),
    dataUrl: message.dataUrl,
    confirmOverwrite: confirmNoteCoverOverwrite,
    retry: "もう一度、画像を入れ直してください。",
    log: ctx.log,
  });
  if (tellCoverLeft(saved, ctx.left)) return;
  if (saved.kind === "saved") ctx.onCoverSaved();
  ctx.post({
    type: "noteImageCoverSaved",
    seq: message.seq,
    kind: saved.kind,
    ...(saved.kind === "saved" ? { relative: saved.relative } : {}),
    ...(saved.kind === "failed" ? { message: saved.message } : {}),
  });
}

/** 画面から届いた画像のバイト列（型付き配列のまま届く。環境により ArrayBuffer のこともある） */
function bytesOf(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  return value instanceof ArrayBuffer ? new Uint8Array(value) : undefined;
}

/** 画面で読める場所。閉じた画面からは取れない（行はもう足せないので、空でよい） */
function viewUri(target: string, ctx: NoteImageContext): string {
  try {
    return ctx.toWebview(paths.toUri(target)).toString();
  } catch {
    return "";
  }
}

/** 名前がぶつかったときに次の番号を試す回数（同じ記事を2つの窓で開いているときなど） */
const NAME_TRIES = 20;

/**
 * 文中の画像を `<記事のフォルダー>/画像/` へ順に置く（在る画像は上書きしない）。途中で書けなくなったら、
 * そこまでに置いた分と、そのわけを返す。note の記事の取り込み（`noteBackupImages.ts`）も同じ道を通る
 */
export async function placeNoteImages(input: {
  episodePath: string;
  items: ReadonlyArray<{ bytes: Uint8Array; extension: string }>;
  /** 画像の行のある本文（その番号を使い回さないため） */
  usedIn: string;
  writable?: NoteImageWritable;
}): Promise<{ written: Array<{ target: string; src: string }>; error?: unknown }> {
  const { episodePath } = input;
  const dir = noteImageDir(episodePath);
  const written: Array<{ target: string; src: string }> = [];
  try {
    await vscode.workspace.fs.createDirectory(paths.toUri(dir));
    const existing = (await vscode.workspace.fs.readDirectory(paths.toUri(dir))).map(([name]) => name);
    let number = nextNoteImageNumber(episodePath, [...existing, ...noteImageNamesIn(input.usedIn)]);
    for (const item of input.items) {
      let fileName = "";
      for (let tries = 0; ; tries++) {
        fileName = noteImageFileName(episodePath, number++, item.extension);
        try {
          // 新規作成だけの道。同じ名前があれば上書きせずに断られるので、次の番号にする
          await atomicWriteFile(paths.join(dir, fileName), item.bytes, { mode: "create" });
          break;
        } catch (error) {
          const taken = error instanceof AtomicWriteFileError && error.kind === "path_conflict";
          if (!taken || tries >= NAME_TRIES) throw error;
        }
      }
      written.push({ target: paths.join(dir, fileName), src: noteImageSrc(fileName, input.writable) });
    }
    return { written };
  } catch (error) {
    return { written, error: error ?? new Error("保存できませんでした") };
  }
}

async function saveBody(
  message: { seq?: unknown; images?: unknown },
  ctx: NoteImageContext,
  work: WorkEntry
): Promise<void> {
  const failed = (text: string) => ctx.post({ type: "noteImageFailed", seq: message.seq, message: text });
  const episodePath = paths.fromUri(ctx.documentUri);
  const dir = noteImageDir(episodePath);
  if (!paths.isPathInside(work.folderPath, dir)) {
    return failed("作品フォルダーの外の原稿のため、画像を入れられません");
  }

  // **1枚でもだめなら1枚も書かない**（画面が先に確かめて外しているので、ここに来るのは画面の側の誤り）
  const items: Array<{ alt: string; bytes: Uint8Array; extension: string }> = [];
  let total = 0;
  const raw = Array.isArray(message.images) ? message.images : [];
  const writable = await ctx.writable();
  for (const image of raw) {
    const { name, bytes: value } = (image ?? {}) as { name?: unknown; bytes?: unknown };
    const bytes = bytesOf(value);
    const extension = bytes && noteBodyImageExtension(bytes);
    if (!bytes || !extension) return failed("PNG・JPEG・GIF・WebP の画像として読み込めないため、入れていません");
    if (bytes.length > NOTE_IMAGE_LIMITS.bodyBytes) {
      return failed(`${megabytes(NOTE_IMAGE_LIMITS.bodyBytes)}を超える画像があるため、入れていません`);
    }
    total += bytes.length;
    items.push({ alt: noteImageAlt(name, writable), bytes, extension });
  }
  if (items.length === 0) return failed("入れられる画像がありません");
  if (items.length > NOTE_IMAGE_LIMITS.bodyCount || total > NOTE_IMAGE_LIMITS.bodyTotal) {
    return failed(
      `1回に入れられるのは${NOTE_IMAGE_LIMITS.bodyCount}枚・合計${megabytes(NOTE_IMAGE_LIMITS.bodyTotal)}までです`
    );
  }

  const placed = await placeNoteImages({ episodePath, items, usedIn: ctx.text(), writable });
  const written = placed.written.map((image, at) => ({
    ...image,
    alt: items[at].alt,
    relative: paths.relative(work.folderPath, image.target).split("\\").join("/"),
  }));
  let problem = "";
  if (placed.error !== undefined) {
    ctx.log(`原稿（note）の画像：${dir} へ保存できませんでした：${textOf(placed.error)}`);
    problem = `${items.length - written.length}枚の画像を保存できませんでした。少し待ってから、もう一度入れてください`;
  }
  if (written.length === 0) return failed(problem);
  // 送る前に控える。画面が閉じていたら、ここで置き場所を知らせる
  ctx.left.saved(message.seq, written.map((image) => image.relative));
  const images = written.map(({ target, ...image }) => {
    ctx.onImageSaved(image.src);
    return { ...image, uri: viewUri(target, ctx) };
  });
  ctx.post({ type: "noteImageSaved", seq: message.seq, images, message: problem });
}

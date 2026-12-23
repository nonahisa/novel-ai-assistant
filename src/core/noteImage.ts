// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteCover.ts と同じ理由）
import * as path from "./pathText";
import { NOTE_COVER_MAX_BYTES } from "./noteCover";
import { POSTING_ENVELOPE_IMAGE_LIMITS } from "./postingEnvelope";

/**
 * 原稿（note）へ作者の画像を入れる口の決まり（作者の頼み 2026-12-20。設計書6.69「画像を入れる口」）。
 *
 * 扉絵の枠と文中の、どちらの口も同じ決まりを使う。**画像は外から来た物として扱う**：
 * 種類は中身の頭の印で決め、拡張子とブラウザの申告は信じない。SVG は受けない（中に台本を持てる）。
 *
 * VS Code API には依存しない（純粋関数）。
 */

/** 受け取る画像の種類 */
export type NoteSourceImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/**
 * 頭の印の表（null はどの値でもよい所）。**画面の台本（views/noteImageScript.ts）も、これを JSON で埋めて使う**
 * ——拡張機能へ渡す前に画面で断るため。封筒の側の見分け（`sniffNoteImageMime`・`sniffNoteCoverMime`）と
 * 同じ答えになることを `test/unit/core/noteImage.test.ts` が見張る
 */
export const NOTE_IMAGE_SIGNATURES: ReadonlyArray<{
  mime: NoteSourceImageMime;
  head: ReadonlyArray<number | null>;
}> = [
  { mime: "image/png", head: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: "image/jpeg", head: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", head: [0x47, 0x49, 0x46, 0x38, null, 0x61] },
  { mime: "image/webp", head: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50] },
];

export const NOTE_IMAGE_LIMITS = {
  /** 文中の画像1枚。note とヘルパーの上限に合わせる（超えると、入れても note へ渡せない） */
  bodyBytes: POSTING_ENVELOPE_IMAGE_LIMITS.bytesEach,
  /** 1回に入れる枚数と合計（同じくヘルパーの上限） */
  bodyCount: POSTING_ENVELOPE_IMAGE_LIMITS.count,
  bodyTotal: POSTING_ENVELOPE_IMAGE_LIMITS.bytesTotal,
  /** 扉絵にする元の画像。1280×670 へ縮めてから保存するので、保存の上限（10MB）より大きくてよい */
  coverSourceBytes: 25 * 1024 * 1024,
  /** 扉絵にする元の画像の画素数。展開した絵が大きすぎると画面ごと止まる */
  coverSourcePixels: 100_000_000,
  /** 保存する扉絵 */
  coverBytes: NOTE_COVER_MAX_BYTES,
} as const;

/** 中身の頭の印で種類を決める。受け取らない物は undefined */
export function sniffNoteSourceImage(bytes: Uint8Array): NoteSourceImageMime | undefined {
  return NOTE_IMAGE_SIGNATURES.find(
    ({ head }) => bytes.length >= head.length && head.every((value, i) => value === null || bytes[i] === value)
  )?.mime;
}

/**
 * 文中の画像として置く種類と拡張子。**WebP は置かない**——ヘルパーが本文の画像として受けないので、
 * 置いても note へ渡らない（画面が PNG に直してから送ってくる）
 */
const BODY_EXTENSIONS: Partial<Record<NoteSourceImageMime, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
};

export function noteBodyImageExtension(bytes: Uint8Array): string | undefined {
  const mime = sniffNoteSourceImage(bytes);
  return mime && BODY_EXTENSIONS[mime];
}

/** 文中の画像の置き場（記事のファイルと同じフォルダーの下） */
export const NOTE_IMAGE_DIR = "画像";

/** 文中の画像のフォルダー（`<記事のあるフォルダー>/画像`） */
export function noteImageDir(episodePath: string): string {
  return path.join(path.dirname(episodePath), NOTE_IMAGE_DIR);
}

function stemOf(filePath: string): string {
  const base = path.basename(filePath);
  return path.basename(base, path.extname(base));
}

/**
 * 次に使う番号（`<記事の名前>-<番号>`）。**いちばん大きい番号の次**にする：抜けた番号を使い回すと、
 * 消した画像を指したままの行に別の画像が出る。拡張子が違っても同じ番号は使わない
 */
export function nextNoteImageNumber(episodePath: string, existing: readonly string[]): number {
  const prefix = `${stemOf(episodePath)}-`.normalize("NFC").toLowerCase();
  let max = 0;
  for (const name of existing) {
    const stem = stemOf(name).normalize("NFC").toLowerCase();
    if (!stem.startsWith(prefix)) continue;
    const digits = stem.slice(prefix.length);
    if (/^\d{1,9}$/.test(digits)) max = Math.max(max, Number(digits));
  }
  return max + 1;
}

export function noteImageFileName(episodePath: string, number: number, extension: string): string {
  return `${stemOf(episodePath)}-${number}${extension}`;
}

/** 記法を閉じる字・道の読み方を変える字。`resolveNoteImagePath` が %XX を解いて戻す */
const SRC_UNSAFE = /[\s%()<>"'\\#?{}|｜《》[\]]/g;

/** 本文に書く道（記事のファイルからの相対。区切りはいつも `/`） */
export function noteImageSrc(fileName: string): string {
  const encoded = fileName.replace(SRC_UNSAFE, (ch) =>
    // encodeURIComponent は括弧と引用符を残すので、自分で直す
    ch.charCodeAt(0) < 0x80
      ? "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")
      : encodeURIComponent(ch)
  );
  return `${NOTE_IMAGE_DIR}/${encoded}`;
}

/** 説明の上限（字）。長いファイル名をそのまま本文に並べない */
const ALT_MAX = 40;
/** 貼り付けた画像にブラウザが付ける名前。説明にならない */
const NAMELESS = /^(?:image|download|blob|unnamed|untitled)?$/i;

/** `![説明]` の説明。元のファイルの名前から。貼り付けた画像のように名前が無ければ「画像」 */
export function noteImageAlt(name: unknown): string {
  if (typeof name !== "string") return "画像";
  let text = "";
  for (const ch of stemOf(name.split("\\").join("/"))) {
    const code = ch.codePointAt(0) ?? 0;
    text += code < 0x20 || code === 0x7f || "[](){}|｜《》*~`".includes(ch) ? " " : ch;
  }
  const alt = Array.from(text.replace(/\s+/g, " ").trim()).slice(0, ALT_MAX).join("").trim();
  return NAMELESS.test(alt) ? "画像" : alt;
}

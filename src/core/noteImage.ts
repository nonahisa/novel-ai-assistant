// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteCover.ts と同じ理由）
import * as path from "./pathText";
import { DRIVE_SIMPLE_UPLOAD_LIMIT } from "./driveApi";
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
  /** 文中に入れる元の画像1枚（ヘルパーの上限と同じ） */
  bodySourceBytes: POSTING_ENVELOPE_IMAGE_LIMITS.bytesEach,
  /**
   * 文中に置く画像1枚。これより大きい絵は、画面が縮めてから置く。1つでも超えるファイルがあると、
   * その作品はドライブへ1つも送れなくなるため（`findTooLargeForDrive`）
   */
  bodyBytes: Math.min(DRIVE_SIMPLE_UPLOAD_LIMIT, POSTING_ENVELOPE_IMAGE_LIMITS.bytesEach),
  /** 1回に入れる枚数と合計（同じくヘルパーの上限） */
  bodyCount: POSTING_ENVELOPE_IMAGE_LIMITS.count,
  bodyTotal: POSTING_ENVELOPE_IMAGE_LIMITS.bytesTotal,
  /** 扉絵にする元の画像。1280×670 へ縮めてから保存するので、保存の上限（10MB）より大きくてよい */
  coverSourceBytes: 25 * 1024 * 1024,
  /** 元の画像の画素数（扉絵も文中も）。展開した絵が大きすぎると画面ごと止まるので、広げる前に頭の情報で見る */
  sourcePixels: 100_000_000,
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

/**
 * 画面の台本へ埋める決まり。**正は文字列のほう**（本番のビルドは縮めるので、関数を文字列にすると名前が変わる。
 * `noteLines.ts` と同じ置き方）。バッククォートも、ドル記号と波かっこの並びも置かない
 */
export const NOTE_IMAGE_RULES_SOURCE = String.raw`
  /** at のある行の始まり */
  function notePicRow(text, at) {
    return at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0;
  }

  /**
   * 頼んだ所（本文 before の中の位置 at）が、書き換わった本文 after のどこか。決められなければ -1。
   *
   * - 頼んだ所のある行が、前と後の本文に1つずつそのままあれば、その行の同じ所
   * - ほかは、変わり始めと終わりを両側から見て、増減だけずらす。頼んだ所に続けて打った字は、
   *   改行の手前まで頼んだ所の手前とみなす（打っている文を画像で割らない）
   * - 2か所がまとめて変わって届いたら、頼んだ行の残っている字で同じ行と確かめ、その行の中だけで比べる
   * - 頼んだ所をまたいで変わった・頼んだ行ごと消えた・同じ行が並んでいてどれが増減したか分からないときは -1
   */
  function notePicMove(before, after, at) {
    if (before === after) return at;
    const lineStart = notePicRow(before, at);
    const nextBreak = before.indexOf("\n", at);
    const lineEnd = nextBreak < 0 ? before.length : nextBreak;
    const line = before.slice(lineStart, lineEnd);
    if (line.trim() !== "") {
      const only = function (text) {
        const all = "\n" + text + "\n";
        const first = all.indexOf("\n" + line + "\n");
        return first >= 0 && all.indexOf("\n" + line + "\n", first + 1) < 0 ? first : -1;
      };
      if (only(before) >= 0) {
        const found = only(after);
        if (found >= 0) return found + (at - lineStart);
      }
    }
    const shorter = Math.min(before.length, after.length);
    let from = 0;
    while (from < shorter && before[from] === after[from]) from++;
    let tail = 0;
    while (tail < shorter - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    const to = before.length - tail;
    const added = after.slice(from, after.length - tail);
    const removed = before.slice(from, to);

    if (added !== "" && removed !== "") {
      if (at < from) return at;
      if (at > to) return at + added.length - removed.length;
      if (removed.indexOf("\n") >= 0 && line.trim() !== "") {
        // 2か所の変わりが重なって届いた。頼んだ行の頭か尻がそろっていれば、その行の中だけで比べる
        const end = after.length - (before.length - lineEnd);
        // 頼んだ行をまるごと含んで変わった・隣の行とつながった
        if ((from < lineStart && to > lineEnd) || added.indexOf("\n") < 0) return -1;
        const start = from < lineStart ? notePicRow(after, end) : lineStart;
        const now = after.slice(start).split("\n", 1)[0];
        if (from < lineStart && start + now.length !== end) return -1;
        let head = 0;
        while (head < line.length && head < now.length && line[head] === now[head]) head++;
        let foot = 0;
        while (foot < Math.min(line.length, now.length) - head &&
            line[line.length - 1 - foot] === now[now.length - 1 - foot]) foot++;
        // 半分も残っていなければ、同じ行とは言えない
        if ((head + foot) * 2 <= line.length) return -1;
        const within = notePicMove(line, now, at - lineStart);
        return within < 0 ? -1 : start + within;
      }
      if (at === from) return at;
      return at === to ? at + added.length - removed.length : -1;
    }

    // 足しただけ・消しただけのときは、同じ字の並びの上で「変わった所」を左へずらしても同じ結果になる
    const part = added !== "" ? added : removed;
    const size = part.length;
    let slide = 0;
    while (from - slide > 0 && before[from - slide - 1] === part[size - 1 - (slide % size)]) slide++;
    const spots = [];
    const whole = [];
    for (let i = from; i >= from - slide; i--) {
      spots.push(i);
      // 行ごとの増減と読める所があれば、そちらで読む
      const last = added !== "" ? part[size - 1 - ((from - i) % size)] : before[i + size - 1];
      if ((i === 0 || before[i - 1] === "\n") && last === "\n") whole.push(i);
    }
    if (added !== "") {
      if (part.trim() !== "" && whole.length > 0) {
        const answers = whole.map(function (i) { return at < i ? at : at + size; });
        return answers.every(function (one) { return one === answers[0]; }) ? answers[0] : -1;
      }
      if (at > from) return at + size;
      if (at < from - slide) return at;
      // 頼んだ所で足された。改行の手前まで
      const turn = (from - at) % size;
      const typed = part.slice(size - turn) + part.slice(0, size - turn);
      const stop = typed.indexOf("\n");
      return at + (stop < 0 ? size : stop);
    }
    const answers = (whole.length > 0 ? whole : spots).map(function (i) {
      const gone = part.indexOf("\n") >= 0 && line.trim() !== "" && i <= lineStart && i + size >= lineEnd;
      if (gone) return -1;
      if (at <= i) return at;
      return at >= i + size ? at - size : -1;
    });
    if (whole.length === 0 && part.indexOf("\n") < 0) {
      // 同じ字の並びの中の1字を消しただけ。どれを消したと読んでも、割れる字は無い
      const kept = answers.filter(function (one) { return one >= 0; });
      return kept.length > 0 ? kept[0] : -1;
    }
    return answers.every(function (one) { return one === answers[0]; }) ? answers[0] : -1;
  }

  /**
   * 頭の情報から読んだ、絵の縦横と、動く絵か。読めなければ null。
   * **広げる前に見る**：小さなファイルでも、広げると何 GB にもなる絵を作れる
   */
  function notePicHead(b) {
    const u16 = function (i) { return b[i] * 256 + b[i + 1]; };
    const l16 = function (i) { return b[i] + b[i + 1] * 256; };
    const l24 = function (i) { return b[i] + b[i + 1] * 256 + b[i + 2] * 65536; };
    const word = function (i) { return String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]); };
    const out = function (width, height, moving) {
      return width > 0 && height > 0 ? { width: width, height: height, moving: moving } : null;
    };
    if (b[0] === 0x89 && b.length >= 24) {
      if (word(12) !== "IHDR") return null;
      let moving = false;
      // 動く PNG は、絵の中身（IDAT）より前に acTL を持つ
      for (let i = 8; i + 8 <= b.length; ) {
        const type = word(i + 4);
        if (type === "IDAT") break;
        if (type === "acTL") moving = true;
        i += 12 + u16(i) * 65536 + u16(i + 2);
      }
      return out(u16(16) * 65536 + u16(18), u16(20) * 65536 + u16(22), moving);
    }
    if (b[0] === 0x47 && b.length >= 13) {
      const skip = function (i) {
        while (i < b.length && b[i] !== 0) i += b[i] + 1;
        return i + 1;
      };
      let i = 13 + (b[10] & 0x80 ? 3 * Math.pow(2, (b[10] & 7) + 1) : 0);
      let frames = 0;
      while (i < b.length && frames < 2) {
        if (b[i] === 0x21) i = skip(i + 2);
        else if (b[i] === 0x2c) {
          frames++;
          i = skip(i + 11 + (b[i + 9] & 0x80 ? 3 * Math.pow(2, (b[i + 9] & 7) + 1) : 0));
        } else break;
      }
      return out(l16(6), l16(8), frames > 1);
    }
    if (b[0] === 0x52 && b.length >= 30) {
      const type = word(12);
      if (type === "VP8X") return out(l24(24) + 1, l24(27) + 1, (b[20] & 2) !== 0);
      if (type === "VP8 ") return out(l16(26) & 0x3fff, l16(28) & 0x3fff, false);
      if (type === "VP8L") {
        return out((b[21] | ((b[22] & 0x3f) << 8)) + 1, ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 15) << 10)) + 1, false);
      }
      return null;
    }
    if (b[0] === 0xff) {
      for (let i = 2; i + 9 < b.length; ) {
        if (b[i] !== 0xff) return null;
        const mark = b[i + 1];
        if (mark === 0xff) { i++; continue; }
        // 縦横を持つ印（C4・C8・CC は別の物）
        if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) {
          return out(u16(i + 7), u16(i + 5), false);
        }
        if (mark === 0xda || mark === 0xd9) return null;
        i += mark === 0x01 || (mark >= 0xd0 && mark <= 0xd7) ? 2 : 2 + u16(i + 2);
      }
    }
    return null;
  }
`;

export interface NoteImageRules {
  notePicMove(before: string, after: string, at: number): number;
  notePicHead(bytes: Uint8Array): { width: number; height: number; moving: boolean } | null;
}

/** 台本へ埋めるのと同じ文字列から作った関数（試験で使う） */
export function noteImageRules(): NoteImageRules {
  return new Function(NOTE_IMAGE_RULES_SOURCE + "\nreturn { notePicMove, notePicHead };")() as NoteImageRules;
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
 * 本文の画像（`![説明](道)`）が指しているファイルの名前。フォルダーから消した画像の番号も、行が残っていれば
 * 使ったものとして数えるため（使い回すと、前の行に別の画像が出る）
 */
export function noteImageNamesIn(text: string): string[] {
  return [...text.matchAll(/!\[[^\]\n]*\]\(([^)\n]*)\)/g)].map(([, src]) => {
    const name = src.split("/").pop() ?? "";
    try {
      return decodeURIComponent(name);
    } catch {
      return name;
    }
  });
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

/** その字を原稿の文字コードで書けるか（Shift_JIS の原稿など）。省けば、どの字も書ける */
export type NoteImageWritable = (ch: string) => boolean;

/**
 * 本文に書く道（記事のファイルからの相対。区切りはいつも `/`）。原稿の文字コードで書けない字も %XX にする
 * （そのまま書くと、保存で別の字になって道が切れる）
 */
export function noteImageSrc(fileName: string, writable: NoteImageWritable = () => true): string {
  const encoded = Array.from(fileName, (ch) => {
    if (!ch.replace(SRC_UNSAFE, "")) {
      // encodeURIComponent は括弧と引用符を残すので、自分で直す
      return ch.charCodeAt(0) < 0x80
        ? "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")
        : encodeURIComponent(ch);
    }
    return writable(ch) ? ch : encodeURIComponent(ch);
  });
  return `${NOTE_IMAGE_DIR}/${encoded.join("")}`;
}

/** 説明の上限（字）。長いファイル名をそのまま本文に並べない */
const ALT_MAX = 40;
/** 貼り付けた画像にブラウザが付ける名前。説明にならない */
const NAMELESS = /^(?:image|download|blob|unnamed|untitled)?$/i;

/** `![説明]` の説明。元のファイルの名前から。貼り付けた画像のように名前が無ければ「画像」 */
export function noteImageAlt(name: unknown, writable: NoteImageWritable = () => true): string {
  if (typeof name !== "string") return "画像";
  let text = "";
  for (const ch of stemOf(name.split("\\").join("/"))) {
    const code = ch.codePointAt(0) ?? 0;
    text += code < 0x20 || code === 0x7f || "[](){}|｜《》*~`".includes(ch) || !writable(ch) ? " " : ch;
  }
  const alt = Array.from(text.replace(/\s+/g, " ").trim()).slice(0, ALT_MAX).join("").trim();
  return NAMELESS.test(alt) ? "画像" : alt;
}

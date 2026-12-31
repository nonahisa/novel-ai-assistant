import { POSTING_SITES, type PostingSiteId } from "../models/posting";
import { randomHex } from "./runtime";
import {
  NOTE_COVER_MAX_BYTES,
  NOTE_COVER_MIMES,
  sniffNoteCoverMime,
  type NoteCoverMime,
} from "./noteCover";
import { parsePublishAt, supportsPublishAt } from "./postingPublishAt";

/**
 * 貼り込み係（Chrome拡張）へ渡すJSON封筒（設計書6.79.3）。
 *
 * ## 何のためのものか
 *
 * 投稿画面の欄を埋めるのはブラウザ側の拡張で、こちらは**変換済みの本文を
 * クリップボードへ置くだけ**である。母艦（この拡張機能）が投稿サイトへ
 * HTTPを発することは無く、送信ボタンを押すのは作者である（6.79.2）。
 *
 * ## なぜ純粋関数にしてあるか
 *
 * この形は**別プロジェクト（ブラウザ拡張）との約束事**なので、片方だけが
 * 変わると向こう側が黙って動かなくなる。組み立てと読み取りを対で置き、
 * 往復のテストで形を固定する。
 *
 * **組み立ては `JSON.stringify` だけを使う。** 文字列を継ぎ足して手で組むと、
 * 本文の引用符・改行・バックスラッシュで壊れる——本文はまさにそれらを
 * 含むものである。
 *
 * VS Code API には依存しない。
 */

/**
 * 封筒の形式版数。**読む側はこの数値と一致するときだけ受け取る。**
 *
 * 欄の意味を変えるときに上げる。上げずに意味だけ変えると、古いブラウザ拡張が
 * 違う欄へ貼り込むことになる。
 */
export const POSTING_ENVELOPE_VERSION = 1;

/**
 * 公開日時か割り込みの番号を付けた封筒の形式版数（ヘルパー 1.5.0。設計書6.79.10）。
 *
 * **読み飛ばされると困る欄が付くときだけ上げる。** 1のまま付けると、1.4.0 までのヘルパーが
 * 日時を黙って読み飛ばし、作者が投稿するとすぐ公開される。2なら封筒ごと断られる。
 */
export const POSTING_ENVELOPE_VERSION_SCHEDULED = 2;

/** 前書き・後書きの上限（字。コードポイントで数える。なろうの公式ヘルプの値で、ヘルパーと同じ） */
export const POSTING_NOTE_MAX_CHARS = 20_000;

/** 前書き・後書きの字数（ヘルパーと同じ数え方） */
export function postingNoteLength(text: string): number {
  return Array.from(text).length;
}

/** 封筒の目印になる欄の名前（ただのJSONを封筒と読み違えないため） */
const MARKER = "novelai-post";

export interface PostingEnvelope {
  /** 形式版数。知っている2つだけを受ける（2は公開日時か割り込みの番号が付いたもの） */
  [MARKER]: typeof POSTING_ENVELOPE_VERSION | typeof POSTING_ENVELOPE_VERSION_SCHEDULED;
  site: PostingSiteId;
  /**
   * 台帳の作品ID（6.68.5の `siteProfiles.workId`）。**入っていれば**、
   * 貼り込み係が投稿画面のURLと突き合わせて取り違えを止める（6.79.6 の貼り込み先の照合）。
   *
   * 入れていない作品も多いので任意。**空文字は入れない**——向こう側が
   * 「IDが空の作品」として照合してしまう。
   */
  workId?: string;
  /** 題名の欄へ入れる文字列（話の見出し） */
  title: string;
  /**
   * その話が属する章の題（作者の頼み 2026-11-01「章も入るようにしてください」）。
   * アルファポリスの投稿画面の章を選ぶ欄を、ヘルパーがこの字で選ぶ。
   *
   * **作品の章立て（`設定/章立て.json`）にある字をそのまま入れる。** ヘルパーが
   * 空白・全角半角をならして選択肢と照らすので、こちらで整えると二重になる。
   *
   * 章の無い作品・章の前に置かれた話では**欄ごと省く**（空文字も null も入れない。
   * `workId` と同じ流儀）。省いてよい欄を足しただけで、古いヘルパーは知らない欄を
   * 無視するので、形式版数は上げない（ヘルパーの設計書4章との取り決め）。
   */
  chapter?: string;
  /** 変換済みの本文（サイトごとのルビ・傍点の記法は既存の6.68.4が正） */
  body: string;
  /**
   * 貼り込みの札（設計書6.68.8。ヘルパー 0.20.0 との取り決め 2026-11-03）。
   *
   * ヘルパーは中身を読まずに持ち、投稿のあとに送り返す封筒（`novelai-posted`）へそのまま入れる。
   * こちらはそれで「どの話の貼り込みだったか」を決める。**乱数にしてあるのは、ファイルの道
   * （作品フォルダーの名前・話のファイル名）を作者のクリップボードと Chrome の保管庫に通さないため。**
   *
   * 省いてよい欄を足しただけなので、形式版数は上げない（`chapter` と同じ）。
   */
  postRef?: string;
  /**
   * 書式つきの本文（note 宛て。ヘルパー 1.2.0 との取り決め 2026-12-06。ヘルパーの設計書4.5）。
   *
   * 見出し・太字・引用などをタグにした HTML（組み立ては `core/noteEnvelope.ts`）。ヘルパーは
   * 素通しにせず、決めたタグだけで組み直してから note の本文欄へ貼り付けの出来事で渡す。
   * **`body`（字だけ）は今までどおり必ず付ける**——ヘルパーは字数の上限をそちらで確かめる。
   *
   * 省いてよい欄を足しただけなので、形式版数は上げない（`chapter` と同じ）。
   */
  html?: string;
  /**
   * `html` の `<img data-ref="札">` が指す画像の中身（base64）。札と1対1で、
   * 余る画像・札の無い位置・同じ画像の2度使いはヘルパーが封筒ごと断るので、組み立てで止める。
   */
  images?: PostingEnvelopeImage[];
  /**
   * note の扉絵（見出し画像。ヘルパー 1.3.0 との取り決め 2026-12-12。設計書6.122）。
   *
   * **note の封筒にだけ付ける**（ほかのサイトの封筒に付けると組み立てで止める）。
   * 1枚 10MB・`images` との合計 25MB まで、mime と中身の頭の印が合うものだけ。
   * ヘルパーは崩れた扉絵だけを捨て、封筒ごとは断らない。
   *
   * 省いてよい欄を足しただけなので、形式版数は上げない（`chapter` と同じ）。
   */
  cover?: PostingEnvelopeCover;
  /** 公開日時（`YYYY-MM-DDTHH:MM+09:00`。note には付けない）。付けると形式版数が2になる */
  publishAt?: string;
  /** 前書き・後書き（**なろう宛てだけ**）。サイト向けに変換済みの字 */
  preface?: string;
  postscript?: string;
  /** 割り込みの番号（**なろう宛てだけ**。その番号の話として入る）。付けると形式版数が2になる */
  insertAt?: number;
}

/** 扉絵（ヘルパーの設計書4.5の `cover`）。data は頭に `data:` を付けない base64 */
export interface PostingEnvelopeCover {
  mime: NoteCoverMime;
  data: string;
}

/** 封筒に載せる画像1枚（ヘルパーの設計書4.5の `images`） */
export interface PostingEnvelopeImage {
  /** `html` の `<img data-ref>` と同じ札。こちらは "1"〜"20" の数字の文字列で付ける */
  ref: string;
  mime: PostingEnvelopeImageMime;
  /** 画像のバイト列の base64（改行なし） */
  data: string;
}

/** 載せてよい画像の形（ヘルパーが受けるもの。WebP などは載せず字の目印のまま残す） */
export const POSTING_ENVELOPE_IMAGE_MIMES = ["image/jpeg", "image/png", "image/gif"] as const;
export type PostingEnvelopeImageMime = (typeof POSTING_ENVELOPE_IMAGE_MIMES)[number];

/**
 * 画像と書式つきの本文の上限（ヘルパー 1.2.0 の `common/envelope.js` に合わせる）。
 *
 * - 1枚 10MB：note の本文の画像の上限（ヘルパーが公式ヘルプで確かめた。2026-12-06）
 * - 20枚・合計 25MB：統合の返事（2026-12-06）。base64 にするとクリップボードに大きすぎる字が乗るため
 *
 * **大きさはヘルパーと同じ式で数える**（`noteImageBytesOf`）。ヘルパーは base64 の字数から
 * `floor(字数×3/4)` で見積もるので、詰め物（`=`）のぶん実際より最大2バイト多く数える。
 * 実際のバイト数で比べると、ちょうど上限の画像を「載せた」のにヘルパーが封筒ごと断る。
 */
export const POSTING_ENVELOPE_IMAGE_LIMITS = {
  count: 20,
  bytesEach: 10 * 1024 * 1024,
  bytesTotal: 25 * 1024 * 1024,
  htmlLength: 2_000_000,
} as const;

/** base64 の字数から、ヘルパーと同じ式で画像の大きさを見積もる */
export function noteImageBytesOf(base64Length: number): number {
  return Math.floor((base64Length * 3) / 4);
}

/** 画像の札の形（ヘルパーの `richText.js` の `REF_PATTERN` と同じ。英数字と `-` `_` で1〜32字） */
const IMAGE_REF_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
/** base64 の形（ヘルパーと同じ。改行・空白を含めない） */
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * html の中の `<img data-ref="…">` の札を、出てきた順に拾う。
 * **ヘルパーの読み口（`common/envelope.js` の `imageRefsIn`）と同じ読み方**——違う読み方をすると、
 * こちらは1対1と思っていてもヘルパーが「札が合わない」で封筒ごと断る
 */
function imageRefsIn(html: string): string[] {
  const refs: string[] = [];
  const re = /<\s*img\b[^>]*?\bdata-ref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    refs.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return refs;
}

/**
 * html と images の組が、ヘルパーの読み口に断られない形かを見る。
 * 崩れていればその理由（開発者向けの短い印）、よければ undefined
 */
function htmlImagesProblem(html: unknown, images: unknown): string | undefined {
  if (html !== undefined && typeof html !== "string") return "html-not-string";
  if (typeof html === "string" && html.length > POSTING_ENVELOPE_IMAGE_LIMITS.htmlLength) {
    return "html-too-long";
  }
  if (images !== undefined && !Array.isArray(images)) return "images-not-array";
  const list: unknown[] = Array.isArray(images) ? images : [];
  if (list.length > POSTING_ENVELOPE_IMAGE_LIMITS.count) return "too-many";
  const seen = new Set<string>();
  let total = 0;
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return "image-not-object";
    const { ref, mime, data } = item as Record<string, unknown>;
    if (typeof ref !== "string" || !IMAGE_REF_PATTERN.test(ref) || seen.has(ref)) return "bad-ref";
    if (!(POSTING_ENVELOPE_IMAGE_MIMES as readonly unknown[]).includes(mime)) return "bad-mime";
    if (typeof data !== "string" || !BASE64_PATTERN.test(data)) return "bad-data";
    const bytes = noteImageBytesOf(data.length);
    if (bytes > POSTING_ENVELOPE_IMAGE_LIMITS.bytesEach) return "too-large";
    total += bytes;
    if (total > POSTING_ENVELOPE_IMAGE_LIMITS.bytesTotal) return "total-too-large";
    seen.add(ref);
  }
  const placed = typeof html === "string" ? imageRefsIn(html) : [];
  if (placed.length !== new Set(placed).size) return "ref-twice";
  if (placed.length !== seen.size || placed.some((ref) => !seen.has(ref))) return "ref-mismatch";
  return undefined;
}

/** images の大きさの合計（ヘルパーと同じ式。扉絵との合計 25MB を数えるため） */
function imagesBytesOf(images: unknown): number {
  if (!Array.isArray(images)) return 0;
  return images.reduce<number>((sum, item) => {
    const data = (item as { data?: unknown } | null)?.data;
    return sum + (typeof data === "string" ? noteImageBytesOf(data.length) : 0);
  }, 0);
}

/**
 * 扉絵が、ヘルパーの読み口（`common/envelope.js` の `checkCover`）に捨てられない形かを見る。
 * 崩れていればその理由（ヘルパーと同じ印）、よければ undefined
 */
export function postingCoverProblem(cover: unknown, imagesBytes: number): string | undefined {
  if (cover === null || typeof cover !== "object" || Array.isArray(cover)) return "bad-shape";
  const { mime, data } = cover as Record<string, unknown>;
  if (!(NOTE_COVER_MIMES as readonly unknown[]).includes(mime)) return "bad-mime";
  if (typeof data !== "string" || data === "" || !BASE64_PATTERN.test(data)) return "bad-data";
  const bytes = noteImageBytesOf(data.length);
  if (bytes > NOTE_COVER_MAX_BYTES) return "too-large";
  if (imagesBytes + bytes > POSTING_ENVELOPE_IMAGE_LIMITS.bytesTotal) return "total-too-large";
  // 頭の16字（12バイト）だけを解いて、中身の印が mime と合うかを見る
  const head = data.slice(0, 16);
  let decoded: string;
  try {
    decoded = atob(head.slice(0, head.length - (head.length % 4)));
  } catch {
    return "mismatch";
  }
  const headBytes = Uint8Array.from(decoded, (ch) => ch.charCodeAt(0));
  if (sniffNoteCoverMime(headBytes) !== mime) return "mismatch";
  return undefined;
}

/** 札の形（ヘルパーとの取り決め。英数字と `-` `_` で1〜64字） */
const POST_REF_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * 新しい札を作る（12バイトの乱数を16進で。24字）。
 *
 * `globalThis.crypto` から取る（`core/runtime.ts` の `randomHex`）ので、ブラウザ版でも動く。
 * 重なる見込みは無視できる大きさにしてあり、台帳の中で引けさえすればよい。
 */
export function newPostRef(): string {
  return randomHex(12);
}

/** 割り込みの番号の形（ヘルパーと同じ。1以上の整数） */
export function isInsertAt(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

/**
 * 統合小説執筆環境ヘルパー（ブラウザ拡張）の入手先（0.76.7。作者の依頼、
 * 2026-09-23「ヘルパーにつなぐ案内を仕込んでください。今はGithubで」）。
 *
 * **ここ1か所だけが持つ。** 写しを置くと片方だけ古くなる。
 * 2026-11-02 に Chrome ウェブストアへ載ったので、ストアのページへ差し替えた。
 */
export const HELPER_DOWNLOAD_URL = "https://chromewebstore.google.com/detail/mbchfkieflpplhgaaefbdgjcbhkocbmc";

/**
 * 貼り込み係へ渡せるサイト（設計書6.79.1・6.79.8）。
 *
 * **note は 1.18.0 から渡す。** 規約の原文は作者が人の目で確かめた（2026-12-07「進めてよい」）。
 * ヘルパー 1.2.0 が note の記事の編集画面へ貼り込む（ヘルパーの設計書6章の12）。
 * **1.1.4 までのヘルパーは note の封筒を「知らないサイト」として断る**（理由を言って何もしない）。
 * ここが唯一の判断の置き場で、画面はこれを引く（写しを作ると片方だけ増える）。
 *
 * **なろうは 1.37.0 から渡す**（ヘルパー 1.5.0。作者の決定 2026-12-27、台帳 D0125）。貼り込みだけで、
 * 読者の反応は受けない（`readerStatsEnvelope.ts` の `supportsReaderStatsHelper`）。
 *
 * **サイトを足すのは、ヘルパー側の `supported`／`matches` と同時に。** 封筒だけ渡せると、
 * 投稿画面でボタンを押しても何も起きず、なぜ起きないのかが作者に分からない。
 */
const PASTE_HELPER_SITES: readonly PostingSiteId[] = [
  "narou",
  "kakuyomu",
  "alphapolis",
  "note",
  // 1.38.0 から（作者の決定 D0195）。受けるのは 1.5.0 より後のヘルパーで、それまでの版は「知らないサイト」と断る
  "neopage",
];

/** 貼り込み係へ渡せるサイトを、`POSTING_SITES` の並びで返す */
export function pasteHelperSites(): readonly PostingSiteId[] {
  return POSTING_SITES.filter((info) =>
    PASTE_HELPER_SITES.includes(info.id)
  ).map((info) => info.id);
}

export function supportsPasteHelper(site: PostingSiteId): boolean {
  return PASTE_HELPER_SITES.includes(site);
}

/**
 * 話の**編集画面**でも貼り込めるサイト（出し直し用。ヘルパー 0.20.0 から）。
 *
 * **新しい話の表をそのまま使わない。** ヘルパーの note の表は編集画面の形を持たず、
 * 本文に字のある記事には入れない（自動保存で元の原稿が戻らなくなるため）。
 */
const PASTE_HELPER_EDIT_SITES: readonly PostingSiteId[] = ["kakuyomu", "alphapolis"];

export function supportsPasteHelperRevision(site: PostingSiteId): boolean {
  return PASTE_HELPER_EDIT_SITES.includes(site);
}

/**
 * 封筒を組み立てる。返すのは**クリップボードへ入れる文字列**である。
 *
 * @param input.workId 空・空白だけなら欄ごと書かない
 * @param input.chapter 話が属する章の題。空・空白だけなら欄ごと書かない
 * @param input.postRef 貼り込みの札。空なら欄ごと書かない。**形が違えば例外**
 *   （こちらの不具合なので、崩れた札を渡してヘルパーに封筒ごと断らせない）
 * @param input.html 書式つきの本文（note 宛て）。空なら欄ごと書かない
 * @param input.images `html` の `<img data-ref>` が指す画像。空なら欄ごと書かない。
 *   **札が1対1でない・形や大きさが上限を外れるときは例外**（ヘルパーが封筒ごと断る形を作らない）
 */
export function buildPostingEnvelope(input: {
  site: PostingSiteId;
  workId?: string | null;
  title: string;
  chapter?: string | null;
  body: string;
  postRef?: string | null;
  html?: string | null;
  images?: readonly PostingEnvelopeImage[] | null;
  /**
   * note の扉絵。**note 以外のサイトで渡すと例外**（ほかのサイトの封筒に扉絵を付けない約束）。
   * 形・大きさ・頭の印がヘルパーに捨てられる形でも例外（呼ぶ側が先に確かめて、載せないと知らせる）
   */
  cover?: PostingEnvelopeCover | null;
  /** 公開日時。**形が崩れている・note 宛てなら例外**（過ぎているかは呼ぶ側が先に確かめる） */
  publishAt?: string | null;
  /** 前書き・後書き。空白だけなら欄ごと書かない。**なろう以外・2万字超は例外** */
  preface?: string | null;
  postscript?: string | null;
  /** 割り込みの番号。**なろう以外・1以上の整数でなければ例外** */
  insertAt?: number | null;
}): string {
  const workId = (input.workId ?? "").trim();
  const chapter = (input.chapter ?? "").trim();
  const postRef = (input.postRef ?? "").trim();
  if (postRef && !POST_REF_PATTERN.test(postRef)) {
    throw new Error(`どの話を貼り込んだかの情報の形が正しくありません: ${postRef}`);
  }
  // 空白だけの html はヘルパーが「無い」と読むので、こちらも欄ごと書かない（画像の札も無いことになる）
  const html = input.html && input.html.trim() ? input.html : undefined;
  const images = input.images && input.images.length > 0 ? [...input.images] : undefined;
  const problem = htmlImagesProblem(html, images);
  if (problem) {
    throw new Error(`書式つきの本文と画像の組が、ヘルパーの受ける形になっていません: ${problem}`);
  }
  const cover = input.cover ?? undefined;
  if (cover) {
    if (input.site !== "note") {
      throw new Error(`扉絵は note の封筒にだけ付けます（${input.site} の封筒に渡されました）`);
    }
    const coverProblem = postingCoverProblem(cover, imagesBytesOf(images));
    if (coverProblem) {
      throw new Error(`扉絵が、ヘルパーの受ける形になっていません: ${coverProblem}`);
    }
  }
  const publishAt = input.publishAt ?? undefined;
  if (publishAt !== undefined) {
    if (!supportsPublishAt(input.site)) throw new Error(`${input.site} の封筒には公開日時を付けられません`);
    if (!parsePublishAt(publishAt)) throw new Error(`公開日時の形が正しくありません: ${publishAt}`);
  }
  const insertAt = input.insertAt ?? undefined;
  if (insertAt !== undefined && !isInsertAt(insertAt)) {
    throw new Error(`割り込みの番号の形が正しくありません: ${insertAt}`);
  }
  const preface = input.preface?.trim() ? input.preface : undefined;
  const postscript = input.postscript?.trim() ? input.postscript : undefined;
  if (input.site !== "narou" && (preface ?? postscript ?? insertAt) !== undefined) {
    throw new Error(`前書き・後書き・割り込みの番号は、なろうの封筒にだけ付けます（${input.site} の封筒に渡されました）`);
  }
  for (const [name, text] of [["前書き", preface], ["後書き", postscript]] as const) {
    if (text !== undefined && postingNoteLength(text) > POSTING_NOTE_MAX_CHARS) {
      throw new Error(`${name}が長すぎます（${postingNoteLength(text)}字）`);
    }
  }
  /*
    **欄の並びは足す前と同じに保ち、新しい欄は末尾へ足す。** html・images を持たない
    カクヨム・アルファポリスの封筒は、1バイトも変わらない（試験で固定してある）
  */
  return JSON.stringify({
    [MARKER]:
      publishAt !== undefined || insertAt !== undefined
        ? POSTING_ENVELOPE_VERSION_SCHEDULED
        : POSTING_ENVELOPE_VERSION,
    site: input.site,
    ...(workId ? { workId } : {}),
    title: input.title,
    ...(chapter ? { chapter } : {}),
    body: input.body,
    ...(postRef ? { postRef } : {}),
    ...(html ? { html } : {}),
    ...(images ? { images: images.map(({ ref, mime, data }) => ({ ref, mime, data })) } : {}),
    // 扉絵は末尾へ、あるときだけ（扉絵の無い封筒は足す前と1バイトも変わらない）
    ...(cover ? { cover: { mime: cover.mime, data: cover.data } } : {}),
    ...(publishAt !== undefined ? { publishAt } : {}),
    ...(preface !== undefined ? { preface } : {}),
    ...(postscript !== undefined ? { postscript } : {}),
    ...(insertAt !== undefined ? { insertAt } : {}),
  });
}

/**
 * 封筒を読む。**封筒でなければ `null`**（例外は投げない）。
 *
 * クリップボードには何が入っているか分からない——本文の断片も、別の
 * アプリがコピーしたものもありうる。**読めなければ何もしない**のが
 * 貼り込み係の約束（6.79.3）なので、読み取り側も「読めなかった」を
 * 静かに返す形にしてある。
 *
 * 母艦側では、いまのところテストと将来の取り込み経路が使う
 * （読者の反応の封筒 `novelai-stats` は6.79.7の別の形）。
 */
export function parsePostingEnvelope(raw: string): PostingEnvelope | null {
  // クリップボード経由なので、前後に改行や空白が付くことがある
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const value = parsed as Record<string, unknown>;
  // **知らない版数は読まない。** 「たぶん大丈夫」で通すと、欄の意味が
  // 変わったときに違う欄へ貼り込むことになる
  const version = value[MARKER];
  if (version !== POSTING_ENVELOPE_VERSION && version !== POSTING_ENVELOPE_VERSION_SCHEDULED) return null;

  const site = value.site;
  if (typeof site !== "string") return null;
  const known = POSTING_SITES.find((info) => info.id === site);
  if (!known) return null;

  const { title, body, workId, chapter, postRef, html, images, cover } = value;
  if (typeof title !== "string" || typeof body !== "string") return null;
  if (workId !== undefined && typeof workId !== "string") return null;
  if (chapter !== undefined && typeof chapter !== "string") return null;
  // 札は形まで確かめる（ヘルパーと同じ厳しさ。崩れた札は封筒ごと読まない）
  if (postRef !== undefined && (typeof postRef !== "string" || !POST_REF_PATTERN.test(postRef))) {
    return null;
  }

  // html・images もヘルパーと同じ厳しさで読む（null は「無い」。崩れた組は封筒ごと読まない）
  const htmlValue = html === null || (typeof html === "string" && !html.trim()) ? undefined : html;
  const imagesValue =
    images === null || (Array.isArray(images) && images.length === 0) ? undefined : images;
  if (htmlImagesProblem(htmlValue, imagesValue)) return null;
  /*
    扉絵はヘルパーと同じ読み方：note の封筒で、崩れていなければ受け取る。
    **崩れていても封筒ごとは捨てない**（扉絵は飾りで、本文の貼り込みを止めるほどのものではない）
  */
  const coverValue =
    known.id === "note" &&
    cover !== undefined &&
    cover !== null &&
    !postingCoverProblem(cover, imagesBytesOf(imagesValue))
      ? (cover as PostingEnvelopeCover)
      : undefined;

  /*
    公開日時・前書きと後書き・番号も、ヘルパーと同じ厳しさで読む（null は「無い」）。
    **版1に日時か番号が付いていたら封筒ごと読まない**——送る側が版を上げ忘れている
  */
  const scheduled = version === POSTING_ENVELOPE_VERSION_SCHEDULED;
  const publishAt = value.publishAt ?? undefined;
  if (publishAt !== undefined && (!scheduled || !parsePublishAt(publishAt))) return null;
  let narouFields: Pick<PostingEnvelope, "preface" | "postscript" | "insertAt"> = {};
  // なろう以外の宛てでは、形も見ずに読み飛ばす（ヘルパーと同じ）
  if (known.id === "narou") {
    const preface = value.preface ?? undefined;
    const postscript = value.postscript ?? undefined;
    const insertAt = value.insertAt ?? undefined;
    if (!isNoteField(preface) || !isNoteField(postscript)) return null;
    if (insertAt !== undefined && (!scheduled || !isInsertAt(insertAt))) return null;
    narouFields = {
      ...(preface?.trim() ? { preface } : {}),
      ...(postscript?.trim() ? { postscript } : {}),
      ...(insertAt !== undefined ? { insertAt } : {}),
    };
  }

  const trimmedWorkId = (workId ?? "").trim();
  const trimmedChapter = (chapter ?? "").trim();
  return {
    [MARKER]: version,
    site: known.id,
    ...(trimmedWorkId ? { workId: trimmedWorkId } : {}),
    title,
    ...(trimmedChapter ? { chapter: trimmedChapter } : {}),
    body,
    ...(typeof postRef === "string" ? { postRef } : {}),
    ...(typeof htmlValue === "string" ? { html: htmlValue } : {}),
    ...(Array.isArray(imagesValue)
      ? {
          images: (imagesValue as PostingEnvelopeImage[]).map(({ ref, mime, data }) => ({
            ref,
            mime,
            data,
          })),
        }
      : {}),
    ...(coverValue ? { cover: { mime: coverValue.mime, data: coverValue.data } } : {}),
    ...(typeof publishAt === "string" ? { publishAt } : {}),
    ...narouFields,
  };
}

/** 前書き・後書きとして読める値か（無いのも可） */
function isNoteField(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && postingNoteLength(value) <= POSTING_NOTE_MAX_CHARS);
}

import { unzipSync } from "fflate";
import { noteBackupBody, type NoteBackupBody } from "./noteBackupHtml";
import {
  NOTE_ACCOUNT,
  NOTE_ARTICLE_ID,
  type NoteBackupArticle,
  type NoteBackupImage,
} from "./noteBackupEnvelope";

/**
 * note 本家のエクスポート（全記事が入った ZIP）を読む（作者の決定 D0180・D0188。設計書6.121）。
 *
 * 中身は `note-<アカウント名>-<番号>.xml`（WordPress の書き出しと同じ WXR）と、本文の画像の `assets/`。
 * 2026-12-30 に作者の本物（102本・画像156枚）で形を確かめた。
 *
 * **ZIP は信用しない。** 展開するのは名前の合う XML と、本文が指す `assets/` の直下の画像だけ。大きさの上限は
 * 展開する前に、ZIP に書いてある大きさで見る（fflate は、申告より膨らむ分を捨てる）。
 *
 * 記事はヘルパーの封筒と同じ形（`NoteBackupArticle`）にする。変換も照らしも同じ道を通すため。画像のアドレスは
 * 決して外へつながらない仮の物（`.invalid`）にし、置くときに手元の道へ替わる。
 *
 * VS Code に依存しない（純粋関数）。
 */

/** エクスポートの ZIP の名前（64桁の16進と番号。同じ名前で2度落とすと「(1)」が付く） */
const EXPORT_FILE_NAME = /^[0-9a-f]{64}(?:_\d{1,3})?(?: ?\(\d{1,3}\))?\.zip$/iu;
const EXPORT_XML = /^note-[A-Za-z0-9_]{1,40}-\d{1,4}\.xml$/u;
const ASSET_NAME = /^[A-Za-z0-9_-]{1,120}\.(?:png|jpe?g|gif)$/iu;
const ASSET_HOST = "https://note-export.invalid/";

const MAX_XML = 64 * 1024 * 1024;
const MAX_IMAGE = 32 * 1024 * 1024;
const MAX_ARTICLES = 5000;
const MAX_IMAGES_PER_ARTICLE = 200;
/** 読む ZIP そのものの上限。丸ごとメモリーに載せるため */
export const NOTE_EXPORT_MAX_BYTES = 1024 * 1024 * 1024;

/** 作者に見せる理由で断る合図 */
export class NoteExportError extends Error {}

export interface NoteExportArticle {
  readonly envelope: NoteBackupArticle;
  readonly draft: boolean;
}

export interface NoteExport {
  readonly account?: string;
  /** ZIP に書いてある順（古いほうから）。同じ番号は後ろの1つ */
  readonly articles: readonly NoteExportArticle[];
  /** 番号などが読めず、記事として扱えなかった数 */
  readonly unreadable: number;
}

export function isNoteExportFileName(name: string): boolean {
  return EXPORT_FILE_NAME.test(name);
}

/** @param readAt 読んだ時刻（ISO） */
export function readNoteExport(bytes: Uint8Array, readAt: string): NoteExport {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (!EXPORT_XML.test(file.name)) return false;
        if (file.originalSize > MAX_XML) throw new NoteExportError("ZIP の中の記事の一覧が大きすぎるため、読みませんでした。");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof NoteExportError) throw error;
    throw new NoteExportError("ZIP を開けませんでした。ダウンロードが途中で切れている可能性があります。note からもう一度ダウンロードしてください。");
  }
  const names = Object.keys(files).sort();
  if (names.length === 0) {
    throw new NoteExportError("この ZIP は、note のエクスポートではないようです（記事の一覧の XML がありません）。");
  }
  const byId = new Map<string, NoteExportArticle>();
  let account: string | undefined;
  let unreadable = 0;
  for (const name of names) {
    const xml = new TextDecoder().decode(files[name]);
    for (const item of itemsOf(xml)) {
      const read = articleOf(item, readAt);
      if (!read) {
        unreadable += 1;
        continue;
      }
      if (account !== undefined && read.envelope.account !== undefined && read.envelope.account !== account) {
        throw new NoteExportError("ZIP の中に2つ以上のアカウントの記事があるため、取り込みませんでした。");
      }
      account ??= read.envelope.account;
      byId.set(read.envelope.id, read);
      if (byId.size > MAX_ARTICLES) throw new NoteExportError("ZIP の中の記事が多すぎるため、読みませんでした。");
    }
  }
  return { ...(account ? { account } : {}), articles: [...byId.values()], unreadable };
}

/** 記事の画像を読む。無い・大きすぎる物は入れない（呼ぶ側が、足りないと分かる） */
export function readNoteExportImages(bytes: Uint8Array, addresses: readonly string[]): Map<string, Uint8Array> {
  const wanted = new Map(
    addresses.filter((address) => address.startsWith(ASSET_HOST)).map((address) => [`assets/${address.slice(ASSET_HOST.length)}`, address])
  );
  if (wanted.size === 0) return new Map();
  const files = unzipSync(bytes, { filter: (file) => wanted.has(file.name) && file.originalSize <= MAX_IMAGE });
  return new Map(Object.entries(files).map(([name, image]) => [wanted.get(name)!, image]));
}

/** エクスポートの記事の本文を、原稿の記法へ直す */
export function noteExportBody({ html, images }: Pick<NoteBackupArticle, "html" | "images">): NoteBackupBody {
  return noteBackupBody(html, images, { plainHttp: true });
}

/** エクスポートの仮のアドレスか（原稿に残してはいけない） */
export function hasNoteExportAddress(text: string): boolean {
  return text.includes(ASSET_HOST);
}

/* ── XML（書き出しの決まった形だけを、字の位置で読む） ───────── */

/** CDATA の中の `</item>` で切らないように、CDATA を飛ばして `<item>` を切り出す */
function* itemsOf(xml: string): Generator<string> {
  let at = 0;
  for (;;) {
    const start = xml.indexOf("<item>", at);
    if (start < 0) return;
    let from = start + 6;
    for (;;) {
      const end = xml.indexOf("</item>", from);
      if (end < 0) return;
      const cdata = xml.indexOf("<![CDATA[", from);
      if (cdata < 0 || cdata > end) {
        yield xml.slice(start + 6, end);
        at = end + 7;
        break;
      }
      const close = xml.indexOf("]]>", cdata);
      if (close < 0) return;
      from = close + 3;
    }
  }
}

/** 欄の値。CDATA は中の字のまま（`]]>` を2つに割った書き方はつなぐ）、それ以外は実体参照を戻す */
function fieldOf(item: string, name: string): string | undefined {
  let at = 0;
  const open = new RegExp(`<${name}(?:\\s[^>]*)?>`, "u");
  while (at < item.length) {
    const cdata = item.indexOf("<![CDATA[", at);
    const piece = item.slice(at, cdata < 0 ? item.length : cdata);
    const found = open.exec(piece);
    if (found) return valueAt(item, at + found.index + found[0].length, name);
    if (cdata < 0) return undefined;
    const close = item.indexOf("]]>", cdata);
    if (close < 0) return undefined;
    at = close + 3;
  }
  return undefined;
}

function valueAt(item: string, from: number, name: string): string | undefined {
  let at = from;
  let value = "";
  while (at < item.length) {
    const cdata = item.indexOf("<![CDATA[", at);
    const end = item.indexOf(`</${name}>`, at);
    if (end < 0) return undefined;
    if (cdata < 0 || cdata > end) return value + unescapeXml(item.slice(at, end));
    const close = item.indexOf("]]>", cdata);
    if (close < 0) return undefined;
    value += unescapeXml(item.slice(at, cdata)) + item.slice(cdata + 9, close);
    at = close + 3;
  }
  return undefined;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}

function articleOf(item: string, readAt: string): NoteExportArticle | undefined {
  const link = /^https:\/\/note\.com\/([^/?#]+)\/n\/([^/?#]+)/u.exec((fieldOf(item, "link") ?? "").trim());
  const id = (fieldOf(item, "guid") ?? "").trim() || link?.[2];
  const html = fieldOf(item, "content:encoded");
  const status = fieldOf(item, "wp:status")?.trim();
  if (!id || !NOTE_ARTICLE_ID.test(id) || html === undefined || !status) return undefined;
  const account = link?.[1];
  const draft = status !== "publish";
  const date = draft ? undefined : publishedAt(fieldOf(item, "wp:post_date"), fieldOf(item, "wp:post_date_gmt"));
  const body = withImageRefs(html);
  return {
    draft,
    envelope: {
      kind: "article",
      readAt,
      ...(account && NOTE_ACCOUNT.test(account) ? { account } : {}),
      id,
      title: (fieldOf(item, "title") ?? "").replace(/\s+/gu, " ").trim(),
      html: body.html,
      images: body.images,
      ...(date ? { date } : {}),
    },
  };
}

/** 公開日時を時差つきにする。時差は、書いてある2つの日時（note の時刻と世界時）の差から出す */
function publishedAt(local: string | undefined, gmt: string | undefined): string | undefined {
  const form = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/u;
  const here = form.exec(local?.trim() ?? "");
  if (!here) return undefined;
  const at = Date.parse(`${here[1]}T${here[2]}Z`);
  const world = form.exec(gmt?.trim() ?? "");
  const minutes = world ? Math.round((at - Date.parse(`${world[1]}T${world[2]}Z`)) / 60_000) : 540;
  if (!Number.isFinite(at) || !Number.isFinite(minutes) || Math.abs(minutes) > 14 * 60) return undefined;
  const pad = (value: number): string => String(value).padStart(2, "0");
  const offset = Math.abs(minutes);
  return `${here[1]}T${here[2]}${minutes < 0 ? "-" : "+"}${pad(Math.floor(offset / 60))}:${pad(offset % 60)}`;
}

/** `<img src="/assets/…">` を、封筒の画像の札（`data-ref`）へ。`/assets/` の外を指す物は札を付けない（足りない画像と数える） */
function withImageRefs(html: string): { html: string; images: NoteBackupImage[] } {
  const images: NoteBackupImage[] = [];
  const replaced = html.replace(/<img\b[^>]*>/giu, (tag) => {
    const name = /\ssrc\s*=\s*"\/assets\/([^"/?#]+)"/iu.exec(tag)?.[1];
    if (!name || !ASSET_NAME.test(name) || images.length >= MAX_IMAGES_PER_ARTICLE) return "<img>";
    const ref = `x${images.length + 1}`;
    images.push({ ref, url: ASSET_HOST + name });
    return `<img data-ref="${ref}">`;
  });
  return { html: replaced, images };
}

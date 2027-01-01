import { noteHtmlToMarkdown } from "./noteHtmlToMarkdown";
import type { NoteBackupImage } from "./noteBackupEnvelope";

/**
 * note のバックアップの本文（html）を、原稿の記法へ直す（設計書6.121「前からある記事の取り込み」）。
 *
 * **約束の一覧のタグだけに組み直してから使う。** ヘルパーも同じ一覧で組み直して渡すが、封筒は誰でも作れるので、
 * 受けた側でもう一度やる（投稿ヘルパーの設計書「4.9の3」）。属性は `a` の `href`（https だけ）と、`ol` の
 * `start`（整数だけ。落とすと、途中の番号から始まる番号つきが1からに変わる）しか残さない。
 *
 * **先に画像の札（`data-ref`）を `images` のアドレスへ戻す。** 札のまま `noteHtmlToMarkdown` に通すと、
 * アドレスの無い画像として落ちる。ここでは画像を取りに行かない（保存は `features/noteBackupImages.ts`）。
 *
 * **落としたものは必ず数えて返す**（呼ぶ側が作者に言う）。黙って落とすと、読み比べるまで気づけない。
 *
 * DOM を使わず、字を頭から1回だけ読む（モバイル版・MCP でも使えるように、VS Code にも依存しない）。
 */

/** ヘルパーが渡すと決めたタグ（投稿ヘルパーの `common/richText.js` の一覧と、画像）と、note のエクスポートの太字の `b` */
const KEEP: ReadonlySet<string> = new Set([
  "h2", "h3", "p", "br", "strong", "b", "s", "blockquote", "hr", "ul", "ol", "li", "pre", "code", "figure", "figcaption", "a",
]);

/** 中身ごと捨てるタグ（中の字は記事の本文ではない） */
const DROP_WITH_CONTENT: ReadonlySet<string> = new Set([
  "script", "style", "iframe", "object", "template", "noscript", "svg", "math", "head", "title", "textarea", "select",
]);

export interface NoteBackupHtmlOptions {
  /** `http://` のリンクも残す。封筒の約束は https だけだが、エクスポートには作者が昔書いた http のリンクが在る */
  readonly plainHttp?: boolean;
}

export interface NoteBackupHtml {
  html: string;
  /** 札に合うアドレスが届いていない画像の数 */
  missingImages: number;
  /** アドレスは届いたが、本文のどこにも場所が無い画像の数 */
  unplacedImages: number;
  /** 一覧に無いので外したタグの名前（中の字は、中身ごと捨てるもののほかは残る） */
  removedTags: string[];
  /** タグの途中で字が切れている（組み立てが壊れた封筒） */
  broken: boolean;
}

export function rebuildNoteBackupHtml(
  html: string,
  images: readonly NoteBackupImage[],
  options: NoteBackupHtmlOptions = {}
): NoteBackupHtml {
  const address = options.plainHttp ? /^https?:\/\/[^\s"<>]+$/iu : /^https:\/\/[^\s"<>]+$/iu;
  const urls = new Map(images.map((image) => [image.ref, image.url]));
  const placed = new Set<string>();
  const removed = new Set<string>();
  const out: string[] = [];
  let missingImages = 0;
  let broken = false;
  let at = 0;
  /** 閉じる相手の無い引用符があると分かった（以後は引用符を見ない。何度も末尾まで探し直さない） */
  let looseQuotes = false;
  /** タグの終わり。属性の値の中の「>」では終わらない */
  const tagEnd = (from: number): number => {
    let quote = "";
    for (let i = from; !looseQuotes && i < html.length; i++) {
      const char = html[i];
      if (quote !== "") {
        if (char === quote) quote = "";
      } else if (char === ">") return i;
      else if ((char === '"' || char === "'") && html[i - 1] === "=") quote = char;
    }
    looseQuotes = true;
    return html.indexOf(">", from);
  };

  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) {
      out.push(html.slice(at));
      break;
    }
    if (lt > at) out.push(html.slice(at, lt));
    const head = /^<(\/?)([a-z][a-z0-9:_-]{0,40})/iu.exec(html.slice(lt, lt + 44));
    if (!head) {
      // コメントと宣言は飛ばす。それ以外の「<」は字として残す
      const comment = html.startsWith("<!--", lt);
      if (comment || html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
        const end = html.indexOf(comment ? "-->" : ">", lt);
        if (end < 0) {
          broken = true;
          break;
        }
        at = end + (comment ? 3 : 1);
        continue;
      }
      out.push("&lt;");
      at = lt + 1;
      continue;
    }
    const end = tagEnd(lt);
    if (end < 0) {
      broken = true;
      break;
    }
    at = end + 1;
    const closing = head[1] === "/";
    const name = head[2].toLowerCase();
    const attributes = html.slice(lt + head[0].length, end);

    if (name === "img") {
      if (closing) continue;
      const ref = attributeOf(attributes, "data-ref");
      const url = ref === undefined ? undefined : urls.get(ref);
      if (ref === undefined || url === undefined) {
        missingImages += 1;
        continue;
      }
      placed.add(ref);
      // アドレスの「&」は逃がす（`?a=1&copy=2` が記号に化ける）。引用符・山括弧は封筒の検査で断ってある
      out.push(`<img src="${url.replace(/&/gu, "&amp;")}">`);
      continue;
    }
    if (DROP_WITH_CONTENT.has(name)) {
      removed.add(name);
      if (closing) continue;
      const close = new RegExp(`</${name}(?=[\\s/>])[^>]*>`, "giu");
      close.lastIndex = at;
      const found = close.exec(html);
      at = found ? found.index + found[0].length : html.length;
      continue;
    }
    if (!KEEP.has(name)) {
      removed.add(name);
      continue;
    }
    if (name === "a" && !closing) {
      const href = attributeOf(attributes, "href") ?? "";
      // 飛び先を空にすると、変換が「リンクは字だけにしました」と数える（知らせの言い方を1か所で持つ）
      out.push(`<a href="${address.test(href) ? href : ""}">`);
      continue;
    }
    if (name === "ol" && !closing) {
      const start = attributeOf(attributes, "start") ?? "";
      out.push(/^\d{1,9}$/u.test(start) ? `<ol start="${start}">` : "<ol>");
      continue;
    }
    out.push(`<${closing ? "/" : ""}${name}>`);
  }

  return {
    html: out.join(""),
    missingImages,
    unplacedImages: images.filter((image) => !placed.has(image.ref)).length,
    removedTags: [...removed],
    broken,
  };
}

/** 属性の値（実体参照は戻さない。戻さずに https で始まるものだけを使うので、`&#106;avascript:` は通らない） */
function attributeOf(attributes: string, name: string): string | undefined {
  const found = new RegExp(`(?:^|[\\s"'/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "iu").exec(attributes);
  return found ? (found[1] ?? found[2] ?? found[3]) : undefined;
}

export interface NoteBackupBody {
  /** 原稿の記法にした本文（LF。末尾の改行なし）。空なら取り込まない */
  text: string;
  /** 入れられなかったもの・形を変えたものの知らせ（1件ずつ。無ければ空） */
  problems: string[];
  /** 本文の中でアドレスのまま置いた画像の数 */
  images: number;
  broken: boolean;
}

/** 封筒の本文を、原稿の記法と「落としたものの知らせ」にする */
export function noteBackupBody(
  html: string,
  images: readonly NoteBackupImage[],
  options: NoteBackupHtmlOptions = {}
): NoteBackupBody {
  const rebuilt = rebuildNoteBackupHtml(html, images, options);
  const read = noteHtmlToMarkdown(rebuilt.html);
  const problems: string[] = [];
  if (rebuilt.missingImages > 0) {
    problems.push(`画像が${rebuilt.missingImages}枚足りません（アドレスを受信していません）。`);
  }
  if (rebuilt.unplacedImages > 0) {
    problems.push(`画像${rebuilt.unplacedImages}枚は、本文の位置を特定できないため入れていません。`);
  }
  // 画像の落ちは上で数えた。変換の側の「画像」は、同じ1枚をもう一度言うことになるので外す
  const lost = read.lost.filter((one) => one.kind !== "image").map((one) => one.name);
  if (lost.length > 0) problems.push(`${lost.join("・")}は文字だけにしました。`);
  const dropped = rebuilt.removedTags.filter((name) => DROP_WITH_CONTENT.has(name));
  const plain = rebuilt.removedTags.filter((name) => !DROP_WITH_CONTENT.has(name));
  if (plain.length > 0) problems.push(`対応していない書式（${plain.join("・")}）は文字だけにしました。`);
  if (dropped.length > 0) problems.push(`本文でないもの（${dropped.join("・")}）は入れていません。`);
  return { text: read.text, problems, images: images.length - rebuilt.unplacedImages, broken: rebuilt.broken };
}

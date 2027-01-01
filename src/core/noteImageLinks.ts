import { IMAGE_LINE_PATTERN } from "./imageLine";
import { NOTE_IMAGE_DIR } from "./noteImage";
import { NOTE_LINE_PATTERNS } from "./noteLines";

/**
 * 取り込んだ note の記事の画像の、note のアドレスと手元の道（`画像/<記事の名前>-1.png`）の置き換え
 * （作者の決定 2026-12-28。設計書6.121）。
 *
 * 組の両側は**本文に書いてある字のまま**持つ。封筒のアドレスは、記法へ直すときに括弧などが %XX へ変わる。
 * 触るのは画像だけの行で、コードの囲みの中と文の途中の画像は、書いてある字のまま残す。
 *
 * VS Code に依存しない（純粋関数）。
 */

/**
 * 記事の画像と扉絵を読みに行ってよい、ただ1つの相手（note の画像の置き場）。
 * 根拠は投稿ヘルパーの実機の記録と、ヘルパーが上がった画像を見分ける字（`content/fill.js`）。推測で広げない
 */
export const NOTE_ASSET_HOST = "assets.st-note.com";

/** 読みに行かないなら理由（ログに残す文）。**転送先にも同じに当てる** */
export function noteAssetRefusal(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "アドレスとして読み取れない";
  }
  if (parsed.protocol !== "https:") return "https でない";
  if (parsed.hostname !== NOTE_ASSET_HOST || parsed.port !== "" || parsed.username !== "" || parsed.password !== "") {
    return "note の画像のアドレスではない";
  }
  return undefined;
}

const IMAGE_LINE = new RegExp(IMAGE_LINE_PATTERN, "u");
const FENCE = new RegExp(NOTE_LINE_PATTERNS.fence, "u");
const WEB_ADDRESS = /^https?:\/\/\S+$/iu;

/** 画像だけの行を1つずつ渡し、返した道に替える。行の数・改行コード・ほかの字は変えない */
function mapImageLines(text: string, change: (src: string) => string): string {
  if (!text.includes("](")) return text;
  let fence = "";
  return text
    .split(/(\r\n|\r|\n)/u)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      const mark = FENCE.exec(part)?.[1];
      if (fence !== "") {
        // 同じ記号で、開いたときと同じ長さ以上なら閉じ（`parseNoteBlocks` と同じ）
        if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
        return part;
      }
      if (mark) {
        fence = mark;
        return part;
      }
      const src = IMAGE_LINE.exec(part)?.[2];
      if (src === undefined) return part;
      const next = change(src);
      if (next === src) return part;
      const at = part.lastIndexOf(`](${src})`) + 2;
      return part.slice(0, at) + next + part.slice(at + src.length);
    })
    .join("");
}

/** 本文の画像のうち、道でなくアドレスのままのもの（出てきた順。同じものは1つ） */
export function noteImageAddresses(text: string): string[] {
  const found = new Set<string>();
  mapImageLines(text, (src) => {
    if (WEB_ADDRESS.test(src)) found.add(src);
    return src;
  });
  return [...found];
}

/** 組にあるアドレスの画像を、手元の道に替える */
export function withNoteImageSources(text: string, sources: ReadonlyMap<string, string>): string {
  return sources.size === 0 ? text : mapImageLines(text, (src) => sources.get(src) ?? src);
}

/** 控えに書いてある組のうち、使ってよい形のもの（控えは同期で届くので、本文へ入れる字を確かめる） */
export function readNoteImageSources(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of Array.isArray(raw) ? (raw as unknown[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    const { url, src } = item as { url?: unknown; src?: unknown };
    if (typeof url !== "string" || !WEB_ADDRESS.test(url)) continue;
    if (typeof src !== "string" || !src.startsWith(`${NOTE_IMAGE_DIR}/`) || !/^[^\s()<>"\\:]+$/u.test(src)) continue;
    if (src.split("/").includes("..")) continue;
    out.set(url, src);
  }
  return out;
}

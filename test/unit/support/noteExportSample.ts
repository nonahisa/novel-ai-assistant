import { strToU8, zipSync } from "fflate";

/**
 * note のエクスポートの ZIP の見本（**架空の記事**）。欄の並び・属性・`<b>` の太字・`/assets/` の画像の書き方は、
 * 2026-12-30 に確かめた本物の形に合わせた。
 */
export interface SampleArticle {
  id: string;
  title: string;
  html: string;
  draft?: boolean;
  /** 日本の時刻。省けば 2026-11-28 07:16:35 */
  date?: string;
  account?: string;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const samplePng = (name: string): Uint8Array => new Uint8Array([...PNG, ...strToU8(name)]);

const cdata = (text: string): string => `<![CDATA[${text.replace(/\]\]>/gu, "]]]]><![CDATA[>")}]]>`;

export function noteExportXml(articles: readonly SampleArticle[]): string {
  const items = articles.map((one, index) => {
    const local = one.date ?? "2026-11-28 07:16:35";
    const gmt = new Date(Date.parse(`${local.replace(" ", "T")}+09:00`)).toISOString().slice(0, 19).replace("T", " ");
    return (
      `<item><title>${cdata(one.title)}</title><link>https://note.com/${one.account ?? "sample_writer"}/n/${one.id}</link>` +
      `<dc:creator>${cdata("見本")}</dc:creator><guid isPermaLink="false">${one.id}</guid><description></description>` +
      `<content:encoded>${cdata(one.html)}</content:encoded><excerpt:encoded></excerpt:encoded><wp:post_id>${index + 1}</wp:post_id>` +
      `<wp:post_date>${cdata(local)}</wp:post_date><wp:post_date_gmt>${cdata(gmt)}</wp:post_date_gmt>` +
      `<wp:status>${cdata(one.draft ? "draft" : "publish")}</wp:status><wp:post_type>${cdata("post")}</wp:post_type></item>`
    );
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>見本</title>` +
    `<link>https://note.com/sample_writer</link>${items.join("")}</channel></rss>`
  );
}

export function noteExportZip(
  articles: readonly SampleArticle[],
  images: readonly string[] = [],
  xmlName = "note-sample_writer-1.xml"
): Uint8Array {
  return zipSync({
    [xmlName]: strToU8(noteExportXml(articles)),
    ...Object.fromEntries(images.map((name) => [`assets/${name}`, samplePng(name)])),
  });
}

export const NOTE_EXPORT_NAME = `${"0123456789abcdef".repeat(4)}_1.zip`;

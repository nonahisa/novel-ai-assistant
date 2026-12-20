import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { buildNoteHtml, bytesToBase64 } from "../../../src/core/noteEnvelope";
import { buildPostingEnvelope } from "../../../src/core/postingEnvelope";
import { toNoteMarkdown } from "../../../src/core/noteMarkdown";

/**
 * こちらが組んだ note 用の封筒を、**投稿ヘルパーの本物の読み口に読ませる**（1.18.0）。
 *
 * 封筒の形は2つの製品の間の取り決めなので、確かめ方を写さず、ヘルパーの
 * `common/envelope.js`（封筒の読み口）と `common/richText.js`（html の組み直し）に通す
 * （ヘルパーの設計書4.13 と同じ考え方の、向きを逆にしたもの）。
 *
 * - 読み口：`parseEnvelope` が `ok: true` で受け取り、html・images がそのまま残る
 * - 組み直し：`sanitizeToSegments` に通して、html の切れ端と画像の位置をつなぎ直すと元と1字も違わない
 *   （＝こちらのタグと属性は、ヘルパーが残すものだけ）。落とした画像が0
 * - 段落のまとめ方：段落だけの本文では、ヘルパーが字だけの本文から作る HTML（`plainToHtml`）と
 *   こちらの html が1字も違わない（続く行は <br>、空行で段落。作者の決定 2026-12-20）
 *
 * **ヘルパーのリポジトリは読むだけ**。見つからない環境（CI など）ではこの組だけ飛ばす。場所は環境変数
 * `NOVELAI_POST_HELPER_DIR`、無ければ親フォルダーをたどって `novel-post-helper` を探す
 * （`core/helperAggregateParity.test.ts` と同じ探し方）。
 */

function findHelperDir(): string | undefined {
  const marker = path.join("common", "richText.js");
  const fromEnv = process.env.NOVELAI_POST_HELPER_DIR;
  if (fromEnv && existsSync(path.join(fromEnv, marker))) return fromEnv;
  let folder = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 12; depth++) {
    const candidate = path.join(folder, "novel-post-helper");
    if (existsSync(path.join(candidate, marker))) return candidate;
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return undefined;
}

interface HelperEnvelopeApi {
  parseEnvelope(text: unknown):
    | { ok: true; envelope: Record<string, unknown> }
    | { ok: false; reason: string; detail?: string };
}
type Segment = { kind: "html"; html: string } | { kind: "image"; ref: string };
interface HelperRichTextApi {
  plainToHtml(body: string): string;
  sanitizeToSegments(html: string): { segments: Segment[]; droppedImages: number };
}

const helperDir = findHelperDir();
const requireHelper = createRequire(import.meta.url);
const helper = helperDir
  ? {
      envelope: requireHelper(path.join(helperDir, "common", "envelope.js")) as HelperEnvelopeApi,
      richText: requireHelper(path.join(helperDir, "common", "richText.js")) as HelperRichTextApi,
    }
  : undefined;

/** 書式をひととおり含む本文（見出し・太字・リンク・引用・箇条書き・コード・区切り線・ルビ・画像・目次・メモ） */
const ARTICLE = [
  "# 記事の題",
  "",
  "[目次]",
  "## 春の{雪|ゆき}",
  "地の文に**太字**と[リンク](https://example.com/a?b=1&c=2)。<b>は字のまま。",
  "同じ段落の2行目",
  "",
  "",
  "空の段落のあと",
  "// 作者のメモ",
  "![猫の写真](絵/cat.png)",
  "> 引用の1行目",
  ">",
  "> 引用の2行目",
  "- 一",
  "  項目の中の改行",
  "- 二",
  "1. いち",
  "---",
  "```",
  "const a = \"<p>\";",
  "```",
  "https://example.com/embed",
  "![犬](絵/dog.webp)",
  "### 小見出し",
  "おしまい。",
].join("\n");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

function noteEnvelope(): { json: string; html: string } {
  // 猫は載せ、犬（WebP）は字の目印で残した形
  const { html } = buildNoteHtml(ARTICLE, { refs: ["1", undefined] });
  const json = buildPostingEnvelope({
    site: "note",
    title: "記事の題",
    body: toNoteMarkdown(ARTICLE).body,
    postRef: "a1b2c3d4e5f6a1b2c3d4e5f6",
    html,
    images: [{ ref: "1", mime: "image/png", data: bytesToBase64(PNG) }],
  });
  return { json, html };
}

describe.skipIf(!helper)("投稿ヘルパーの本物の読み口に読ませる", () => {
  test("note の封筒（html・images つき）を受け取る", () => {
    const { json, html } = noteEnvelope();
    const read = helper!.envelope.parseEnvelope(json);
    expect(read).toMatchObject({ ok: true });
    if (!read.ok) return;
    expect(read.envelope.site).toBe("note");
    expect(read.envelope.html).toBe(html);
    expect(read.envelope.images).toEqual([
      { ref: "1", mime: "image/png", data: bytesToBase64(PNG) },
    ]);
    // 作品IDは載せない（note の表には作品IDの取り出し方が無い）
    expect(read.envelope.workId).toBeUndefined();
  });

  test("html はヘルパーが残すタグと属性だけでできている（組み直しても1字も変わらない）", () => {
    const { html } = noteEnvelope();
    const { segments, droppedImages } = helper!.richText.sanitizeToSegments(html);
    expect(droppedImages).toBe(0);
    const rebuilt = segments
      .map((segment) =>
        segment.kind === "html" ? segment.html : `<img data-ref="${segment.ref}">`
      )
      .join("");
    expect(rebuilt).toBe(html);
    expect(segments.filter((segment) => segment.kind === "image")).toEqual([
      { kind: "image", ref: "1" },
    ]);
  });

  test("段落だけの本文では、ヘルパーが字だけから作る HTML と1字も違わない", () => {
    for (const text of [
      "いち\nに\n\nさん\nよん",
      "前\n\n\n\n後\n次",
      "\n\n頭の空\n　\n全角の空白だけの行のあと\n\n",
      "　字下げした段落\n「台詞 & <字>」\n\n\n　次の段落",
    ]) {
      expect(buildNoteHtml(text).html, text).toBe(helper!.richText.plainToHtml(toNoteMarkdown(text).body));
    }
  });

  test("カクヨム・アルファポリスの封筒も今までどおり受け取る", () => {
    for (const site of ["kakuyomu", "alphapolis"] as const) {
      const read = helper!.envelope.parseEnvelope(
        buildPostingEnvelope({ site, workId: "123456789", title: "邂逅", body: "本文" })
      );
      expect(read).toMatchObject({ ok: true });
    }
  });
});

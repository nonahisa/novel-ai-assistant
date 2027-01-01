import { describe, expect, test } from "vitest";
import { parseNoteBackupClipboard, type NoteBackupEnvelope } from "../../../src/core/noteBackupEnvelope";
import { noteBackupSample, noteBackupVariant, type NoteBackupSampleName } from "../support/noteBackupSamples";

/**
 * note のバックアップの封筒の検査（設計書6.121「前からある記事の取り込み」。約束は投稿ヘルパーの設計書「4.9の3」）。
 *
 * 見本は投稿ヘルパーのリポジトリから写したもの（`support/noteBackupSamples.ts` に写し元を書いた）。
 *
 * **1つでも約束に外れたら、封筒ごと断って理由を言う。** 一部だけ取り込むと、作者には「取り込んだ」としか
 * 見えず、抜けに気づけない。
 */

function parsed(text: string): NoteBackupEnvelope {
  const result = parseNoteBackupClipboard(text);
  if (!result.ok) throw new Error(`読めませんでした：${JSON.stringify(result)}`);
  return result.envelope;
}

function reasonOf(text: string): string {
  const result = parseNoteBackupClipboard(text);
  if (result.ok) throw new Error("断るはずの封筒が通りました");
  if (result.kind !== "invalid") throw new Error("封筒でないと読まれました");
  return result.reason;
}

describe("見本5つ", () => {
  test("article：題・本文・画像・扉絵・公開日時", () => {
    const envelope = parsed(noteBackupSample("article"));
    expect(envelope).toMatchObject({
      kind: "article",
      account: "sample_writer",
      id: "n1a2b3c4d5e6f",
      title: "第1話 春の雨",
      cover: "https://assets.st-note.com/production/uploads/images/9/cover_sample.png",
      date: "2026-11-28T16:16:35.000+09:00",
      readAt: "2026-12-23T14:30:00.000Z",
    });
    if (envelope.kind !== "article") throw new Error("article ではありません");
    expect(envelope.images).toEqual([
      { ref: "1", url: "https://assets.st-note.com/production/uploads/images/1/sample_a.png?width=800" },
    ]);
    expect(envelope.html).toContain("<h2>雨の朝</h2>");
  });

  test("article-minimal：読めなかった欄は、空や 0 にせず無いまま", () => {
    const envelope = parsed(noteBackupSample("article-minimal"));
    expect(envelope).toEqual({
      kind: "article",
      readAt: "2026-12-23T14:30:00.000Z",
      id: "n1a2b3c4d5e6f",
      title: "",
      html: "<p>本文だけ</p>",
      images: [],
    });
  });

  test("list：記事の番号と題。日時は画面の字のまま", () => {
    const envelope = parsed(noteBackupSample("list"));
    expect(envelope).toMatchObject({
      kind: "list",
      articles: [
        { id: "n1a2b3c4d5e6f", title: "第1話 春の雨", date: "2026年11月28日 16:16" },
        { id: "n2b3c4d5e6f7a", title: "第2話 晴れ間" },
      ],
    });
    if (envelope.kind !== "list") throw new Error("list ではありません");
    expect("date" in envelope.articles[1]).toBe(false);
  });

  test("magazines：マガジンの番号・題・件数", () => {
    expect(parsed(noteBackupSample("magazines"))).toMatchObject({
      kind: "magazines",
      magazines: [
        { id: "m0a1b2c3d4e5f", title: "短編集", count: 3 },
        { id: "m1b2c3d4e5f6a", title: "日記" },
      ],
    });
  });

  test("magazine：並びと、本人の記事か。本人でない記事のアカウント名は持たない（番号と題だけ）", () => {
    const envelope = parsed(noteBackupSample("magazine-partial"));
    expect(envelope).toMatchObject({ kind: "magazine", id: "m0a1b2c3d4e5f", title: "短編集", total: 3 });
    if (envelope.kind !== "magazine") throw new Error("magazine ではありません");
    expect(envelope.articles).toEqual([
      { id: "n1a2b3c4d5e6f", title: "第1話 春の雨", own: true },
      { id: "n9f8e7d6c5b4a", title: "よその記事", own: false },
    ]);
  });
});

describe("封筒でないもの（クリップボードは作者の私物）", () => {
  test.each([
    ["ふつうの文", "昨日の夕飯は鍋だった。"],
    ["空", "   "],
    ["ほかの封筒", JSON.stringify({ "novelai-posted": 1, site: "kakuyomu" })],
    ["ほかの JSON", JSON.stringify({ name: "メモ" })],
    ["配列", JSON.stringify(["novelai-note-backup"])],
    ["目印の字を含むだけの文", "novelai-note-backup の使い方を調べる"],
  ])("%s は「無かった」とだけ言う（中身を理由に混ぜない）", (_name, text) => {
    expect(parseNoteBackupClipboard(text)).toEqual({ ok: false, kind: "notFound" });
  });

  test("目印はあるが途中で切れているものは、壊れていると言う", () => {
    expect(reasonOf(noteBackupSample("article").slice(0, 300))).toContain("破損して");
  });
});

describe("壊れた封筒は、1つでも約束に外れたら封筒ごと断る", () => {
  const cases: Array<[string, NoteBackupSampleName, Record<string, unknown>, string]> = [
    ["版が違う", "article", { "novelai-note-backup": 2 }, "バージョン"],
    ["版が字", "article", { "novelai-note-backup": "1" }, "バージョン"],
    ["知らない種類", "article", { kind: "draft" }, "種類"],
    ["読んだ時刻が無い", "article", { readAt: undefined }, "時刻"],
    ["読んだ時刻が読めない", "article", { readAt: "きのう" }, "時刻"],
    ["アカウント名の形が違う", "article", { account: "../etc" }, "アカウント名"],
    ["記事の番号が無い", "article", { id: undefined }, "記事の番号"],
    ["記事の番号の形が違う", "article", { id: "n1a2/../x" }, "記事の番号"],
    ["マガジンの番号を記事に", "article", { id: "m0a1b2c3d4e5f" }, "記事の番号"],
    ["題が無い", "article", { title: undefined }, "題"],
    ["題が長すぎる", "article", { title: "あ".repeat(1001) }, "題"],
    ["本文が無い", "article", { html: undefined }, "本文"],
    ["本文が空", "article", { html: "  " }, "本文"],
    ["本文が200万字を超える", "article", { html: `<p>${"あ".repeat(2_000_000)}</p>` }, "200万字"],
    ["画像が配列でない", "article", { images: { ref: "1" } }, "画像"],
    [
      "画像が20件を超える",
      "article",
      { images: Array.from({ length: 21 }, (_v, i) => ({ ref: String(i + 1), url: "https://example.com/a.png" })) },
      "20",
    ],
    ["画像のアドレスが http", "article", { images: [{ ref: "1", url: "http://example.com/a.png" }] }, "画像"],
    ["画像のアドレスが javascript:", "article", { images: [{ ref: "1", url: "javascript:alert(1)" }] }, "画像"],
    [
      "画像のアドレスに引用符",
      "article",
      { images: [{ ref: "1", url: "https://example.com/a.png\"onerror=\"x" }] },
      "画像",
    ],
    [
      "画像の札が重なる",
      "article",
      { images: [{ ref: "1", url: "https://example.com/a.png" }, { ref: "1", url: "https://example.com/b.png" }] },
      "画像",
    ],
    ["扉絵のアドレスが https でない", "article", { cover: "data:image/png;base64,AAAA" }, "扉絵"],
    ["公開日時の形が違う", "article", { date: "2026年11月28日" }, "公開日時"],
    ["公開日時が日時として読めない", "article", { date: "2026-99-99T99:99:99+09:00" }, "公開日時"],
    ["並びが配列でない", "list", { articles: {} }, "並び"],
    ["並びが空", "list", { articles: [] }, "1件も"],
    ["並びの1件だけ番号が違う", "list", { articles: [{ id: "n1a2b3c4d5e6f", title: "a" }, { id: "x", title: "b" }] }, "記事の番号"],
    ["並びの1件だけ題が無い", "list", { articles: [{ id: "n1a2b3c4d5e6f" }] }, "題"],
    ["並びの日時が字でない", "list", { articles: [{ id: "n1a2b3c4d5e6f", title: "a", date: 1 }] }, "日時"],
    ["並びが2000件を超える", "list", { articles: Array.from({ length: 2001 }, () => ({ id: "n1a2b3c4d5e6f", title: "a" })) }, "2000"],
    ["マガジンの並びが無い", "magazines", { magazines: undefined }, "並び"],
    ["マガジンの番号が違う", "magazines", { magazines: [{ id: "n1a2b3c4d5e6f", title: "a" }] }, "マガジンの番号"],
    ["マガジンの件数が数でない", "magazines", { magazines: [{ id: "m0a1b2c3d4e5f", title: "a", count: "3" }] }, "件数"],
    ["マガジンの件数が 0", "magazines", { magazines: [{ id: "m0a1b2c3d4e5f", title: "a", count: 0 }] }, "件数"],
    ["全体の件数が小数", "magazine-partial", { total: 2.5 }, "件数"],
    ["マガジンの番号が無い", "magazine-partial", { id: undefined }, "マガジンの番号"],
    ["本人の記事かが真偽でない", "magazine-partial", { articles: [{ id: "n1a2b3c4d5e6f", title: "a", own: "no" }] }, "本人"],
  ];
  test.each(cases)("%s", (_name, sample, change, word) => {
    expect(reasonOf(noteBackupVariant(sample, change))).toContain(word);
  });

  test("断る理由に、封筒の中身を混ぜない", () => {
    const reason = reasonOf(noteBackupVariant("article", { account: "ひみつの字" }));
    expect(reason).not.toContain("ひみつの字");
  });
});

describe("受けたあとの形", () => {
  test("知らない欄は無視する", () => {
    expect(parsed(noteBackupVariant("article-minimal", { page: 3, extra: { a: 1 } }))).toEqual(
      parsed(noteBackupSample("article-minimal"))
    );
  });

  test("題の改行・制御文字は空白1つにする（1行の題として置く）", () => {
    const title = `春の${String.fromCharCode(10)}雨${String.fromCharCode(0)}`;
    expect(parsed(noteBackupVariant("article-minimal", { title }))).toMatchObject({ title: "春の 雨" });
  });

  test("own が無い記事は、false にせず無いまま（分からない）", () => {
    const envelope = parsed(noteBackupVariant("magazine-partial", { articles: [{ id: "n1a2b3c4d5e6f", title: "a" }] }));
    if (envelope.kind !== "magazine") throw new Error("magazine ではありません");
    expect("own" in envelope.articles[0]).toBe(false);
  });

  test("並びの中で同じ番号が重なっていたら、はじめの1つにまとめる", () => {
    const envelope = parsed(
      noteBackupVariant("list", { articles: [{ id: "n1a2b3c4d5e6f", title: "" }, { id: "n1a2b3c4d5e6f", title: "題" }] })
    );
    if (envelope.kind !== "list") throw new Error("list ではありません");
    expect(envelope.articles).toEqual([{ id: "n1a2b3c4d5e6f", title: "題" }]);
  });

  test("200万字ちょうどの本文は通る（クリップボードの上限で先に落とさない）", () => {
    const html = `<p>${"\"".repeat(2_000_000 - 7)}</p>`;
    expect(html.length).toBe(2_000_000);
    expect(parsed(noteBackupVariant("article-minimal", { html }))).toMatchObject({ kind: "article" });
  });
});

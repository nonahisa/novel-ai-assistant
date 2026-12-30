import { strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { noteBackupBody } from "../../../src/core/noteBackupHtml";
import { hasNoteExportAddress, isNoteExportFileName, noteExportBody, readNoteExport, readNoteExportImages } from "../../../src/core/noteExport";
import { NOTE_EXPORT_NAME, noteExportZip, samplePng } from "../support/noteExportSample";

/** note 本家のエクスポートの ZIP を読む（設計書6.121） */

const AT = "2026-12-30T00:00:00.000Z";
const one = (html: string, change = {}) =>
  readNoteExport(noteExportZip([{ id: "n1a2b3c4d5e6f", title: "春の雨", html, ...change }]), AT);

describe("ZIP の名前", () => {
  test("note が付ける名前だけを、エクスポートとみなす", () => {
    expect(isNoteExportFileName(NOTE_EXPORT_NAME)).toBe(true);
    expect(isNoteExportFileName(NOTE_EXPORT_NAME.replace(".zip", " (1).zip"))).toBe(true);
    for (const name of ["作品のバックアップ.zip", "0123abcd_1.zip", NOTE_EXPORT_NAME.replace(".zip", ".xml")]) {
      expect(isNoteExportFileName(name), name).toBe(false);
    }
  });
});

describe("記事", () => {
  test("番号・題・公開日時・アカウント名が入り、下書きは印が付いて日時を持たない", () => {
    const read = readNoteExport(
      noteExportZip([
        { id: "n1a2b3c4d5e6f", title: "春の雨", html: "<p>雨。</p>" },
        { id: "n2b3c4d5e6f7a", title: "", html: "<p>途中。</p>", draft: true },
      ]),
      AT
    );
    expect(read.account).toBe("sample_writer");
    expect(read.articles.map((article) => [article.envelope.id, article.envelope.title, article.envelope.date, article.draft])).toEqual([
      ["n1a2b3c4d5e6f", "春の雨", "2026-11-28T07:16:35+09:00", false],
      ["n2b3c4d5e6f7a", "", undefined, true],
    ]);
  });

  test("太字の <b> は太字のまま、埋め込みはアドレスの行になる", () => {
    const { envelope } = one(
      '<p name="a" id="a">前の<b>段落</b></p><p name="b"><a href="https://note.com/sample_writer/n/n9">https://note.com/sample_writer/n/n9</a></p>'
    ).articles[0];
    expect(noteBackupBody(envelope.html, envelope.images).text.trim()).toBe(
      "前の**段落**\n\nhttps://note.com/sample_writer/n/n9"
    );
  });

  test("本文の字に </item> や ]]> や <title> があっても、そこで切れない", () => {
    const html = "<pre><code>&lt;/item&gt; ]]> </code></pre><!-- </item><title>偽</title> --><p>終わり。</p>";
    const read = readNoteExport(
      noteExportZip([
        { id: "n1a2b3c4d5e6f", title: "</item> と ]]> の話", html },
        { id: "n2b3c4d5e6f7a", title: "次", html: "<p>次。</p>" },
      ]),
      AT
    );
    expect(read.articles.map((article) => article.envelope.title)).toEqual(["</item> と ]]> の話", "次"]);
    expect(read.articles[0].envelope.html).toBe(html);
  });

  test("http のリンクも残す（封筒の約束は https だけ）", () => {
    const { envelope } = one('<p>昔の<a href="http://example.com/">サイト</a></p>').articles[0];
    expect(noteExportBody(envelope).text.trim()).toBe("昔の[サイト](http://example.com/)");
    expect(noteBackupBody(envelope.html, envelope.images).text.trim()).toBe("昔のサイト");
  });

  test("番号の形が違う記事は、入れずに数える", () => {
    const read = readNoteExport(noteExportZip([{ id: "../x", title: "a", html: "<p>a</p>" }]), AT);
    expect([read.articles.length, read.unreadable]).toEqual([0, 1]);
  });

  test("2つのアカウントが混ざった ZIP は断る", () => {
    expect(() =>
      readNoteExport(
        noteExportZip([
          { id: "n1a2b3c4d5e6f", title: "a", html: "<p>a</p>" },
          { id: "n2b3c4d5e6f7a", title: "b", html: "<p>b</p>", account: "someone_else" },
        ]),
        AT
      )
    ).toThrow("2つ以上のアカウント");
  });
});

describe("画像", () => {
  test("本文が指す assets の画像だけを読む", () => {
    const zip = noteExportZip(
      [{ id: "n1a2b3c4d5e6f", title: "a", html: '<figure name="f"><img src="/assets/n1a2b3c4d5e6f_a.png" alt="" width="620" height="1"></figure>' }],
      ["n1a2b3c4d5e6f_a.png", "ほかの画像.png"]
    );
    const { envelope } = readNoteExport(zip, AT).articles[0];
    expect(envelope.images).toHaveLength(1);
    const images = readNoteExportImages(zip, [envelope.images[0].url]);
    expect([...images.values()]).toEqual([samplePng("n1a2b3c4d5e6f_a.png")]);
    expect(hasNoteExportAddress(noteBackupBody(envelope.html, envelope.images).text)).toBe(true);
  });

  test("assets の外を指す画像は、読む相手にしない", () => {
    for (const src of ["/assets/../secret.png", "/assets/a/b.png", "https://example.com/a.png", "/assets/a.svg"]) {
      const { envelope } = one(`<p>字</p><img src="${src}">`).articles[0];
      expect(envelope.images, src).toEqual([]);
      expect(noteBackupBody(envelope.html, envelope.images).problems.length, src).toBeGreaterThan(0);
    }
  });
});

describe("ZIP を信用しない", () => {
  test("ZIP でない・エクスポートでないものは、理由を言って断る", () => {
    expect(() => readNoteExport(strToU8("ZIP ではない"), AT)).toThrow("開けませんでした");
    expect(() => readNoteExport(zipSync({ "読んで.txt": strToU8("a") }), AT)).toThrow("note のエクスポートではない");
    expect(() => readNoteExport(noteExportZip([], [], "../note-sample-1.xml"), AT)).toThrow("note のエクスポートではない");
  });
});

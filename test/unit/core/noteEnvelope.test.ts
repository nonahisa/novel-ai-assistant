import { describe, expect, test } from "vitest";
import {
  buildNoteHtml,
  bytesToBase64,
  inlineImageSkips,
  NOTE_ENVELOPE_NOTICES,
  noteEnvelopeNotice,
  noteImageCandidates,
  selectNoteImages,
  sniffNoteImageMime,
  type NoteImageFileAccess,
} from "../../../src/core/noteEnvelope";
import { toNoteMarkdown } from "../../../src/core/noteMarkdown";

/**
 * ヘルパーへ渡す note 用の封筒の中身（設計書6.79.3・6.84。1.18.0）。
 *
 * - html は字のコピー（`toNoteMarkdown`）と同じ読み方で組む（題名・目次の目印・メモの行・ルビ）
 * - タグはヘルパーの `richText.js` が残すものだけ（本物に通す確かめは `cross/noteEnvelopeHelper.test.ts`）
 * - 画像はヘルパーの上限（20枚・1枚10MB・合計25MB。大きさはヘルパーと同じ式）に合わせて選び、
 *   載せなかったものは理由つきで返す
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

/** 作り物のファイル置き場。`sizes` は stat の答えを中身と別に決めたいときだけ */
function fakeAccess(
  files: Record<string, Uint8Array>,
  options: { sizes?: Record<string, number>; inside?: (src: string) => boolean } = {}
): NoteImageFileAccess & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    resolve: (src) => ((options.inside ?? (() => true))(src) ? `/work/${src}` : undefined),
    size: async (location) => {
      const key = location.replace("/work/", "");
      if (options.sizes && key in options.sizes) return options.sizes[key];
      return files[key]?.length;
    },
    read: async (location) => {
      const key = location.replace("/work/", "");
      reads.push(key);
      return files[key];
    },
  };
}

describe("書式つきの本文（html）", () => {
  test("見出し・太字・引用・箇条書き・コード・区切り線・リンクをヘルパーの残すタグにする", () => {
    const text = [
      "## 大見出し",
      "#### 小見出し",
      "地の文に**太字**と[リンク](https://example.com/a?b=1&c=2)。",
      "> 引用1",
      ">",
      "> 引用2",
      "- 一",
      "- 二",
      "1. いち",
      "---",
      "```js",
      "// コードの中の <b> と {a|b}",
      "```",
    ].join("\n");
    const { html, notices } = buildNoteHtml(text);
    expect(html).toBe(
      "<h2>大見出し</h2>" +
        "<h3>小見出し</h3>" +
        '<p>地の文に<strong>太字</strong>と<a href="https://example.com/a?b=1&amp;c=2">リンク</a>。</p>' +
        "<blockquote><p>引用1</p><p>引用2</p></blockquote>" +
        "<ul><li>一</li><li>二</li></ul>" +
        "<ol><li>いち</li></ol>" +
        "<hr>" +
        "<pre><code>// コードの中の &lt;b&gt; と {a|b}</code></pre>"
    );
    expect(notices).toEqual([]);
  });

  test("ルビは括弧書き、傍点は印だけ外す（字のコピーと同じ）", () => {
    const { html } = buildNoteHtml("{雪|ゆき}が《《降る》》。");
    expect(html).toBe(`<p>${toNoteMarkdown("{雪|ゆき}が《《降る》》。").body}</p>`);
    expect(html).toContain("雪（ゆき）");
  });

  test("先頭の題名の見出し・目次の目印・メモの行は落とす（字のコピーと同じ）", () => {
    const text = ["# 記事の題", "", "[目次]", "// 作者のメモ", "本文の1行目", "", ""].join("\n");
    const { html } = buildNoteHtml(text);
    expect(html).toBe("<p>本文の1行目</p>");
    // 字のコピーも同じ所を落とす
    expect(toNoteMarkdown(text).body).toBe("本文の1行目");
  });

  /**
   * 本物の note の編集欄でコピーした中身（作者の決定 2026-12-20。設計書6.69「改行の形」）：
   * <p>いち<br>に</p><p>さん<br>よん<br></p><ul><li><p>ご<br>ろく</p></li><li><p></p></li></ul>
   * 段落の尻の br と、li の中の p は組まない（見え方は同じ）
   */
  test("続く行は1つの段落の中の <br>、空行1つで段落が分かれ、項目の続きは <li> の中の <br>", () => {
    expect(buildNoteHtml("いち\nに\n\nさん\nよん\n\n- ご\n  ろく\n- ").html).toBe(
      "<p>いち<br>に</p><p>さん<br>よん</p><ul><li>ご<br>ろく</li><li></li></ul>"
    );
  });

  test("空行が2つ以上続いたら、2つ目から1つにつき空の段落を1つ。前後の空は落とす", () => {
    expect(buildNoteHtml("前\n\n後").html).toBe("<p>前</p><p>後</p>");
    expect(buildNoteHtml("前\n\n\n後").html).toBe("<p>前</p><p></p><p>後</p>");
    expect(buildNoteHtml("\n\n\n前\n\n　\n\n後\n\n\n").html).toBe("<p>前</p><p></p><p></p><p>後</p>");
  });

  test("見出し・区切り線・箇条書き・引用・コード・画像・目次・URL・表の行は段落を切る", () => {
    const { html } = buildNoteHtml(
      "前\n## 見\n中\n---\n中\n- 項\n中\n> 引\n中\n![猫](a.png)\n中\n[目次]\n中\nhttps://example.com/x\n後\n| 表 |\n| 行 |\n尾"
    );
    expect(html).toBe(
      "<p>前</p><h2>見</h2><p>中</p><hr><p>中</p><ul><li>項</li></ul><p>中</p><blockquote><p>引</p></blockquote>" +
        "<p>中</p><p>【画像：猫（a.png）】</p><p>中</p><p>中</p><p>https://example.com/x</p><p>後</p>" +
        "<p>| 表 |</p><p>| 行 |</p><p>尾</p>"
    );
  });

  test("引用の中も同じまとめ方。メモの行は段落を切らない", () => {
    expect(buildNoteHtml("> 一\n> 二\n>\n> 三").html).toBe(
      "<blockquote><p>一<br>二</p><p>三</p></blockquote>"
    );
    expect(buildNoteHtml("> ").html).toBe("<blockquote><p></p></blockquote>");
    expect(buildNoteHtml("一\n// メモ\n二").html).toBe("<p>一<br>二</p>");
  });

  test("項目の続き：尻の中身の無い続きは落とし、途中の空は残す。入れ子の知らせは出さない", () => {
    const { html, notices } = buildNoteHtml("1. 番\n  **太**\n  \n  三\n  \n  \n2. 次");
    expect(html).toBe("<ol><li>番<br><strong>太</strong><br><br>三</li><li>次</li></ol>");
    expect(notices).toEqual([]);
  });

  test("URL だけの行は字だけの段落", () => {
    const { html } = buildNoteHtml(["前", "", "https://example.com/x", "後"].join("\n"));
    expect(html).toBe("<p>前</p><p>https://example.com/x</p><p>後</p>");
  });

  test("字の中の < > & \" は逃がす（作者の字をタグとして読ませない）", () => {
    const { html } = buildNoteHtml('a<img data-ref="1">b & "c"');
    expect(html).toBe("<p>a&lt;img data-ref=&quot;1&quot;&gt;b &amp; &quot;c&quot;</p>");
  });

  test("取り消し線は印を外して知らせる。https でないリンクは字だけにして知らせる", () => {
    const { html, notices } = buildNoteHtml(
      "~~消した~~ と [http](http://example.com) と [js](javascript:alert)"
    );
    expect(html).toBe("<p>消した と http と js</p>");
    expect(notices).toEqual([NOTE_ENVELOPE_NOTICES.strike, NOTE_ENVELOPE_NOTICES.link]);
  });

  test("画像だけの行は札があれば段落の外の <img data-ref>、無ければ字の目印", () => {
    const text = ["前", "![猫](絵/cat.png)", "![犬](絵/dog.webp)", "後"].join("\n");
    const { html } = buildNoteHtml(text, { refs: ["1", undefined] });
    expect(html).toBe('<p>前</p><img data-ref="1"><p>【画像：犬（dog.webp）】</p><p>後</p>');
  });

  test("文の途中の画像は字の目印のまま残し、載せなかったものとして返す", () => {
    const { html, inlineImages } = buildNoteHtml("文の途中に![図](a.png)がある");
    expect(html).toBe("<p>文の途中に【画像：図（a.png）】がある</p>");
    expect(inlineImages).toEqual([{ alt: "図", src: "a.png" }]);
    // 画像だけの行の候補には入らない
    expect(noteImageCandidates("文の途中に![図](a.png)がある")).toEqual([]);
  });
});

describe("載せる画像の選び分け", () => {
  test("先頭のバイトで形を決める（拡張子では決めない）", () => {
    expect(sniffNoteImageMime(PNG)).toBe("image/png");
    expect(sniffNoteImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffNoteImageMime(GIF)).toBe("image/gif");
    expect(sniffNoteImageMime(WEBP)).toBeUndefined();
  });

  test("在る画像に札を1から付け、作品の外・無い・形の違うものは理由つきで載せない", async () => {
    const candidates = [
      { alt: "猫", src: "cat.png" },
      { alt: "外", src: "outside.png" },
      { alt: "無い", src: "none.png" },
      { alt: "形", src: "fake.png" },
      { alt: "犬", src: "dog.jpg" },
    ];
    const access = fakeAccess(
      { "cat.png": PNG, "fake.png": WEBP, "dog.jpg": JPEG },
      { inside: (src) => src !== "outside.png" }
    );
    const result = await selectNoteImages(candidates, access);
    expect(result.refs).toEqual(["1", undefined, undefined, undefined, "2"]);
    expect(result.images).toEqual([
      { ref: "1", mime: "image/png", data: bytesToBase64(PNG) },
      { ref: "2", mime: "image/jpeg", data: bytesToBase64(JPEG) },
    ]);
    expect(result.skipped.map((skip) => [skip.alt, skip.reason])).toEqual([
      ["外", "outside"],
      ["無い", "missing"],
      ["形", "format"],
    ]);
  });

  test("21枚目からは載せない", async () => {
    const files: Record<string, Uint8Array> = {};
    const candidates = Array.from({ length: 22 }, (_, i) => {
      files[`${i}.png`] = PNG;
      return { alt: "", src: `${i}.png` };
    });
    const result = await selectNoteImages(candidates, fakeAccess(files));
    expect(result.images).toHaveLength(20);
    expect(result.images[19].ref).toBe("20");
    expect(result.skipped.map((skip) => skip.reason)).toEqual(["tooMany", "tooMany"]);
  });

  /**
   * **ちょうど 10MB の画像は載せない。** ヘルパーは base64 の字数×3/4 で数えるので、
   * 詰め物のぶん 10,485,762 バイトと見積もって封筒ごと断る。こちらも同じ式で見る
   */
  test("1枚の上限はヘルパーと同じ式で見て、超えるファイルは読まない", async () => {
    const limit = 10 * 1024 * 1024;
    const access = fakeAccess(
      { "exact.png": PNG, "under.png": PNG },
      { sizes: { "exact.png": limit, "under.png": limit - 1 } }
    );
    const result = await selectNoteImages(
      [
        { alt: "", src: "exact.png" },
        { alt: "", src: "under.png" },
      ],
      access
    );
    expect(result.skipped).toEqual([{ alt: "", src: "exact.png", reason: "tooLarge" }]);
    expect(access.reads).toEqual(["under.png"]);
  });

  test("合計25MBを超える1枚は飛ばし、あとの小さい画像は載せる", async () => {
    const nine = 9 * 1024 * 1024;
    /** 先頭が PNG の、決めた大きさの中身（合計は読んだ中身の base64 で数える） */
    const sized = (size: number) => {
      const bytes = new Uint8Array(size);
      bytes.set(PNG);
      return bytes;
    };
    const access = fakeAccess({
      "a.png": sized(nine),
      "b.png": sized(nine),
      "c.png": sized(nine),
      "d.png": sized(100),
    });
    const result = await selectNoteImages(
      ["a", "b", "c", "d"].map((name) => ({ alt: name, src: `${name}.png` })),
      access
    );
    expect(result.refs).toEqual(["1", "2", undefined, "3"]);
    expect(result.skipped).toEqual([{ alt: "c", src: "c.png", reason: "totalTooLarge" }]);
  });
});

describe("載せなかった画像の知らせ", () => {
  test("載せなかったことを先に、どれを・なぜを1つずつ言う", () => {
    const notice = noteEnvelopeNotice({
      skipped: [
        { alt: "犬", src: "絵/dog.webp", reason: "format" },
        { alt: "", src: "big.png", reason: "tooLarge" },
        ...inlineImageSkips([{ alt: "図", src: "a.png" }]),
      ],
      notices: [NOTE_ENVELOPE_NOTICES.strike],
    });
    expect(notice).toBe(
      "画像3枚はヘルパーへ渡す形に含めませんでした。本文の【画像：…】の行の位置へ、note の画面でアップロードしてください" +
        "（犬（dog.webp）：JPEG・PNG・GIF ではありません／big.png：1枚10MBを超えています／" +
        "図（a.png）：文の途中にあります（画像だけの行にすると含められます））。 " +
        `${NOTE_ENVELOPE_NOTICES.strike}。`
    );
  });

  test("何も無ければ知らせない", () => {
    expect(noteEnvelopeNotice({ skipped: [], notices: [] })).toBeUndefined();
  });
});

describe("字のコピーとの違いを黙らせない", () => {
  test("`__太字__` も太字にする（字のコピーでは note が太字と読む）", () => {
    expect(buildNoteHtml("__太い__と**太い**").html).toBe(
      "<p><strong>太い</strong>と<strong>太い</strong></p>"
    );
  });

  test("字下げした箇条書きは入れ子にして渡し、note で段を確かめるよう知らせる", () => {
    const { html, notices } = buildNoteHtml(["- 親", "  - 子"].join("\n"));
    expect(html).toBe("<ul><li>親<ul><li>子</li></ul></li></ul>");
    expect(notices).toEqual([NOTE_ENVELOPE_NOTICES.nestedList]);
    // 字下げの無い箇条書きでは知らせない
    expect(buildNoteHtml("- 一\n- 二").notices).toEqual([]);
  });

  test("番号つきの途中に画像があっても、画像のあとの番号を続きから始め、note で確かめるよう知らせる（Issue #6）", () => {
    const text = ["1. 一", "2. 二", "", "![猫](a.png)", "", "3. 三", "4) 四"].join("\n");
    const { html, notices } = buildNoteHtml(text, { refs: ["1"] });
    expect(html).toBe('<ol><li>一</li><li>二</li></ol><img data-ref="1"><ol start="3"><li>三</li><li>四</li></ol>');
    expect(notices).toEqual([NOTE_ENVELOPE_NOTICES.numberStart]);
    // 1から始まる一覧・点の一覧では付けず、知らせもしない
    expect(buildNoteHtml("1. 一\n5. 二\n\n- 点").html).toBe("<ol><li>一</li><li>二</li></ol><ul><li>点</li></ul>");
    expect(buildNoteHtml("1. 一\n5. 二").notices).toEqual([]);
    // 頭の 0 は数として読む。html の数に収まらない長さの数字には付けない
    expect(buildNoteHtml("007. 一").html).toBe('<ol start="7"><li>一</li></ol>');
    expect(buildNoteHtml("12345678901. 一").html).toBe("<ol><li>一</li></ol>");
  });
});

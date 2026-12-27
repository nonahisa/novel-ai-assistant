import { describe, expect, it } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import {
  noteTocEntriesOf,
  parseNoteBlocks,
  toNoteMarkdown,
} from "../../../src/core/noteMarkdown";
import { renderNotePreview } from "../../../src/core/notePreview";
import {
  applyNoteFormat,
  NOTE_FORMAT_ACTIONS,
  noteCardShape,
  resolveNoteImagePath,
} from "../../../src/core/noteSurface";
import {
  NoteCardInfoSource,
  parseCardInfo,
  type NoteCardInfoDeps,
} from "../../../src/core/noteCardInfo";
import { noteCopyMessage } from "../../../src/core/postingConvert";
import { noteLineRules } from "../../../src/core/noteLines";

/**
 * 入口「原稿（note）」の決まり（作者の決定 2026-12-06。設計書6.69）。
 *
 * - 目次：`[目次]` か `[TOC]` だけの行の位置に、見出しから組んだ目次を出す。
 *   投稿用のコピーでは目印の行を落とし、知らせで位置を言う
 * - 埋め込みカード：URL の形だけで X・YouTube・note の記事・そのほかを見分ける
 * - 画像：作品フォルダーの中の画像だけを表示する（外・http は枠のまま）
 * - 上の列のボタン：押すと Markdown の記法を入れる（字を書き換えるのはこれだけ）
 * - 題名や絵の問い合わせ：設定が切のとき・ブラウザ版では1回も問い合わせない
 */

describe("目次の目印の行", () => {
  it("[目次] と [TOC] だけの行を目印として読む（大文字小文字・前後の空白は問わない）", () => {
    for (const line of ["[目次]", "[TOC]", "[toc]", "  [目次]  "]) {
      const blocks = parseNoteBlocks(`本文\n${line}\n## 見出し`);
      expect(blocks.map((block) => block.kind), line).toEqual(["text", "toc", "heading"]);
    }
  });

  it("文の中の [目次] やコードの中の目印は、目印にしない", () => {
    expect(parseNoteBlocks("ここに[目次]を置く").map((b) => b.kind)).toEqual(["text"]);
    expect(parseNoteBlocks("```\n[TOC]\n```").map((b) => b.kind)).toEqual(["code"]);
  });

  it("目次は見出しから組み、段は note の2段に丸める。先頭の # 題名は入れない", () => {
    const text = [
      "# 雨の日の取材メモ",
      "",
      "[目次]",
      "",
      "## 駅前の商店街",
      "本文",
      "### 古い喫茶店",
      "#### もっと深い",
      "## **太字の**見出し",
    ].join("\n");
    expect(noteTocEntriesOf(text)).toEqual([
      { level: 2, text: "駅前の商店街" },
      { level: 3, text: "古い喫茶店" },
      { level: 3, text: "もっと深い" },
      { level: 2, text: "太字の見出し" },
    ]);
  });

  it("本文の途中の # 見出しは題名ではないので、目次に入れる", () => {
    expect(noteTocEntriesOf("本文\n# 途中の見出し")).toEqual([
      { level: 2, text: "途中の見出し" },
    ]);
  });

  it("メモの行の見出しは目次に入れない", () => {
    expect(noteTocEntriesOf("// ## 付箋の見出し\n## 本当の見出し")).toEqual([
      { level: 2, text: "本当の見出し" },
    ]);
  });

  it("投稿用のコピーでは目印の行を落とし、次の行を位置として返す", () => {
    const result = toNoteMarkdown("# 題\n\n[目次]\n\n## 駅前の商店街\n本文");
    expect(result.body).not.toContain("[目次]");
    expect(result.body).toContain("## 駅前の商店街");
    expect(result.toc).toEqual({ before: "## 駅前の商店街" });
  });

  it("目印の行が無ければ、目次の位置は返さない", () => {
    expect(toNoteMarkdown("## 見出し\n本文").toc).toBeUndefined();
  });

  it("目印の行が末尾なら、位置は本文の末尾", () => {
    expect(toNoteMarkdown("本文\n[TOC]").toc).toEqual({});
  });

  it("コピーの知らせに目次の位置を出す", () => {
    const result = toNoteMarkdown("[目次]\n\n## 駅前の商店街\n本文");
    const message = noteCopyMessage(result, 10);
    expect(message).toContain("目次");
    expect(message).toContain("## 駅前の商店街");
    expect(message).toContain("［＋］→［目次］");
  });
});

describe("埋め込みカードの形の見分け（URL の形だけで決める）", () => {
  it("X（x.com・twitter.com）の投稿", () => {
    for (const url of [
      "https://x.com/example/status/1234567890",
      "https://twitter.com/example/status/1",
      "https://mobile.twitter.com/example/status/1",
      "https://www.x.com/example/status/1",
    ]) {
      expect(noteCardShape(url), url).toMatchObject({ kind: "x", handle: "example" });
    }
  });

  it("YouTube（watch・youtu.be・shorts）", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://m.youtube.com/shorts/abc",
    ]) {
      expect(noteCardShape(url).kind, url).toBe("youtube");
    }
  });

  it("note の記事", () => {
    expect(noteCardShape("https://note.com/example/n/n0123456789ab").kind).toBe("note");
  });

  it("そのほかはサイトの名前（ホスト名）を出す。似た名前のホストを取り違えない", () => {
    expect(noteCardShape("https://example.com/a")).toMatchObject({
      kind: "other",
      site: "example.com",
    });
    expect(noteCardShape("https://notx.com/a/status/1").kind).toBe("other");
    expect(noteCardShape("https://fakeyoutube.com/watch?v=1").kind).toBe("other");
    expect(noteCardShape("https://note.com.evil.example/n/n1").kind).toBe("other");
  });
});

describe("画像の道（作品フォルダーの中だけ）", () => {
  // 区切りは OS に任せる（Windows でも CI の Linux でも同じ答えになるように）
  const root = path.join(os.tmpdir(), "novelai-note-surface");
  const work = path.join(root, "作品", "記事");
  const doc = path.join(work, "本文", "2026-12-06.md");

  it("原稿の場所から相対で解く", () => {
    expect(resolveNoteImagePath(doc, "images/arcade.jpg", work)).toBe(
      path.join(work, "本文", "images", "arcade.jpg")
    );
    expect(resolveNoteImagePath(doc, "../画像/猫 001.png", work)).toBe(
      path.join(work, "画像", "猫 001.png")
    );
  });

  it("%符号を解き、題（\"…\"）を外す", () => {
    expect(resolveNoteImagePath(doc, "images/%E7%8C%AB.png", work)).toBe(
      path.join(work, "本文", "images", "猫.png")
    );
    expect(resolveNoteImagePath(doc, 'images/a.png "見出し"', work)).toBe(
      path.join(work, "本文", "images", "a.png")
    );
  });

  it("作品フォルダーの外・http・data は表示しない", () => {
    expect(resolveNoteImagePath(doc, "../../外/a.png", work)).toBeUndefined();
    expect(resolveNoteImagePath(doc, path.join(root, "別の場所", "a.png"), work)).toBeUndefined();
    expect(resolveNoteImagePath(doc, "https://example.com/a.png", work)).toBeUndefined();
    expect(resolveNoteImagePath(doc, "data:image/png;base64,AAAA", work)).toBeUndefined();
    expect(resolveNoteImagePath(doc, "file:///C:/作品/記事/a.png", work)).toBeUndefined();
  });

  it("作品が分からないとき・画像でないファイルは表示しない", () => {
    expect(resolveNoteImagePath(doc, "images/a.png", undefined)).toBeUndefined();
    expect(resolveNoteImagePath(doc, "images/a.md", work)).toBeUndefined();
    expect(resolveNoteImagePath(doc, "", work)).toBeUndefined();
  });

  it("作品フォルダーの中の絶対の道は表示する", () => {
    const inside = path.join(work, "画像", "a.webp");
    expect(resolveNoteImagePath(doc, inside, work)).toBe(inside);
  });
});

describe("原稿（note）のプレビュー", () => {
  const surface = {
    imageUri: (src: string) => (src === "images/arcade.jpg" ? "https://file+.vscode-resource/arcade.jpg" : undefined),
    cardInfo: () => undefined,
  };

  it("目次の目印の行に、見出しから組んだ目次と案内を出す", () => {
    const html = renderNotePreview("[目次]\n\n## 駅前の商店街\n### 古い喫茶店", undefined, surface);
    expect(html).toContain("note-toc");
    expect(html).toContain("駅前の商店街");
    expect(html).toContain("古い喫茶店");
    expect(html).toContain("note へ貼るときは、この位置で note の［＋］→［目次］を押してください");
    expect(html).not.toContain("[目次]");
  });

  it("目印の行が無ければ目次は出さない", () => {
    expect(renderNotePreview("## 駅前の商店街", undefined, surface)).not.toContain("note-toc");
  });

  it("作品フォルダーの中の画像は、そのまま表示して案内を添える", () => {
    const html = renderNotePreview("![アーケードの写真](images/arcade.jpg)", undefined, surface);
    expect(html).toContain('<img class="note-img" src="https://file+.vscode-resource/arcade.jpg"');
    expect(html).toContain("アーケードの写真");
    expect(html).toContain("画像は貼り付けでは入りません。note ではこの位置へアップロードします");
  });

  it("表示できない画像は、今までどおりの枠", () => {
    const html = renderNotePreview("![外](https://example.com/a.png)", undefined, surface);
    expect(html).toContain("note-image");
    expect(html).not.toContain("<img");
  });

  it("URL だけの行は形を分けたカードにし、打って Enter の案内を添える", () => {
    const html = renderNotePreview(
      [
        "https://x.com/example/status/1",
        "",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "",
        "https://note.com/example/n/n0123456789ab",
        "",
        "https://example.com/a",
      ].join("\n"),
      undefined,
      surface
    );
    for (const kind of ["note-card-x", "note-card-youtube", "note-card-note", "note-card-other"]) {
      expect(html, kind).toContain(kind);
    }
    expect(html).toContain("@example");
    expect(html).toContain("note で URL を打って Enter を押すとカードになります");
  });

  it("取った題名は字として出す（HTML として読まない）", () => {
    const html = renderNotePreview("https://example.com/a", undefined, {
      imageUri: () => undefined,
      cardInfo: () => ({ title: "<b>題</b>", image: "data:image/png;base64,AAAA" }),
    });
    expect(html).toContain("&lt;b&gt;題&lt;/b&gt;");
    expect(html).toContain('src="data:image/png;base64,AAAA"');
  });

  it("note の入口でないとき（SNS記事の［貼り付け後］）は、カードも目次の箱も作らない", () => {
    const html = renderNotePreview("[目次]\n\n## 見出し\n\nhttps://x.com/a/status/1");
    expect(html).not.toContain("note-toc");
    expect(html).not.toContain("note-card");
    // 埋め込みの文は、note で確かめた事実に合わせる（貼り込みではカードにならない）
    expect(html).toContain("note で URL を打って Enter を押すとカードになります");
    expect(html).not.toContain("埋め込みカードになります");
  });
});

describe("上の列のボタン（Markdown の記法を入れる）", () => {
  it("大見出し・小見出しは行の頭へ。同じ段を押すと外し、別の段なら付け替える", () => {
    expect(applyNoteFormat("駅前", 1, 1, "heading2")).toEqual({ text: "## 駅前", start: 4, end: 4 });
    expect(applyNoteFormat("## 駅前", 4, 4, "heading2")).toEqual({ text: "駅前", start: 1, end: 1 });
    expect(applyNoteFormat("## 駅前", 4, 4, "heading3")).toEqual({ text: "### 駅前", start: 5, end: 5 });
    // ほかの行には触らない
    expect(applyNoteFormat("一\n二\n三", 2, 2, "heading2").text).toBe("一\n## 二\n三");
  });

  it("見出しを外す（キーだけ）：どの段でも外し、見出しでない行は1字も変えない", () => {
    expect(applyNoteFormat("## 駅前", 4, 4, "headingOff")).toEqual({ text: "駅前", start: 1, end: 1 });
    expect(applyNoteFormat("#### 駅前", 9, 9, "headingOff").text).toBe("駅前");
    expect(applyNoteFormat("## 一\n- 二\n三", 0, 10, "headingOff").text).toBe("一\n- 二\n三");
    expect(applyNoteFormat("駅前", 1, 1, "headingOff")).toEqual({ text: "駅前", start: 1, end: 1 });
    // 上の列のボタンは増やさない
    expect(NOTE_FORMAT_ACTIONS).not.toContain("headingOff");
  });

  it("太字は選んだ所を ** で囲む。囲んである所を押すと外す。選んでいなければ間にカーソル", () => {
    expect(applyNoteFormat("閉まった店", 0, 4, "bold")).toEqual({
      text: "**閉まった**店",
      start: 2,
      end: 6,
    });
    expect(applyNoteFormat("**閉まった**店", 2, 6, "bold")).toEqual({
      text: "閉まった店",
      start: 0,
      end: 4,
    });
    expect(applyNoteFormat("店", 1, 1, "bold")).toEqual({ text: "店****", start: 3, end: 3 });
  });

  it("引用・箇条書き・番号つきは、選んだ行ぜんぶの頭へ付け、全部に付いていれば外す", () => {
    expect(applyNoteFormat("一\n二", 0, 3, "quote").text).toBe("> 一\n> 二");
    expect(applyNoteFormat("> 一\n> 二", 0, 7, "quote").text).toBe("一\n二");
    expect(applyNoteFormat("一\n二", 0, 3, "bullet").text).toBe("- 一\n- 二");
    expect(applyNoteFormat("一\n二\n三", 0, 5, "numbered").text).toBe("1. 一\n2. 二\n3. 三");
    expect(applyNoteFormat("1. 一\n2. 二", 0, 9, "numbered").text).toBe("一\n二");
  });

  it("区切り線と目次は、空の行ならその行に、字のある行なら下へ空行を挟んで入れる", () => {
    expect(applyNoteFormat("", 0, 0, "rule")).toEqual({ text: "---", start: 3, end: 3 });
    expect(applyNoteFormat("本文\n後", 1, 1, "rule").text).toBe("本文\n\n---\n\n後");
    expect(applyNoteFormat("本文", 0, 0, "toc").text).toBe("本文\n\n[目次]\n");
  });

  it("リンクは選んだ字を文字にし、飛び先の所を選ぶ", () => {
    const linked = applyNoteFormat("前の記事を見る", 0, 4, "link");
    expect(linked.text).toBe("[前の記事](https://)を見る");
    expect(linked.text.slice(linked.start, linked.end)).toBe("https://");
  });

  it("取り消し線とコード", () => {
    expect(applyNoteFormat("古い", 0, 2, "strike").text).toBe("~~古い~~");
    expect(applyNoteFormat("a\nb", 0, 3, "code").text).toBe("```\na\nb\n```");
  });

  it("書き換えるのは押した行・選んだ所だけ（ほかの字は1字も変えない）", () => {
    const text = "{灯|あかり}の話\n本文。\n// メモ";
    const after = applyNoteFormat(text, text.indexOf("本文"), text.indexOf("本文"), "heading2").text;
    expect(after).toBe("{灯|あかり}の話\n## 本文。\n// メモ");
  });
});

describe("カードの題名と絵の問い合わせ", () => {
  function deps(overrides: Partial<NoteCardInfoDeps> = {}): NoteCardInfoDeps & {
    pages: string[];
    images: string[];
    logs: string[];
  } {
    const pages: string[] = [];
    const images: string[] = [];
    const logs: string[] = [];
    return {
      pages,
      images,
      logs,
      enabled: () => true,
      web: () => false,
      fetchPage: async (url) => {
        pages.push(url);
        return '<meta property="og:title" content="記事の題"><meta property="og:image" content="/thumb.png">';
      },
      fetchImage: async (url) => {
        images.push(url);
        return { type: "image/png", bytes: new Uint8Array([1, 2, 3]) };
      },
      log: (text) => logs.push(text),
      ...overrides,
    };
  }

  it("設定が切のときは、1回も問い合わせない", async () => {
    const d = deps({ enabled: () => false });
    const source = new NoteCardInfoSource(d);
    let changed = 0;
    source.want(["https://example.com/a"], () => changed++);
    await source.settled();
    expect(d.pages).toEqual([]);
    expect(d.images).toEqual([]);
    expect(changed).toBe(0);
    expect(source.known("https://example.com/a")).toBeUndefined();
  });

  it("ブラウザ版では、設定が入っていても問い合わせない", async () => {
    const d = deps({ web: () => true });
    const source = new NoteCardInfoSource(d);
    source.want(["https://example.com/a"], () => undefined);
    await source.settled();
    expect(d.pages).toEqual([]);
  });

  it("入っていれば、題名と絵（data: にして）を取り、知らせる。同じ URL は2度問い合わせない", async () => {
    const d = deps();
    const source = new NoteCardInfoSource(d);
    let changed = 0;
    source.want(["https://example.com/a"], () => changed++);
    source.want(["https://example.com/a"], () => changed++);
    await source.settled();
    expect(d.pages).toEqual(["https://example.com/a"]);
    expect(d.images).toEqual(["https://example.com/thumb.png"]);
    expect(source.known("https://example.com/a")).toEqual({
      title: "記事の題",
      image: "data:image/png;base64,AQID",
    });
    expect(changed).toBe(1);
    source.want(["https://example.com/a"], () => changed++);
    await source.settled();
    expect(d.pages.length).toBe(1);
  });

  /** 頼まれたページを、こちらが合図するまで返さない偽物（同時に走る数を見る） */
  function slowDeps(overrides: Partial<NoteCardInfoDeps> = {}) {
    const open = new Map<string, () => void>();
    const d = deps({
      fetchPage: (url) => {
        d.pages.push(url);
        return new Promise((resolve) => open.set(url, () => resolve("<title>題</title>")));
      },
      ...overrides,
    });
    const answer = async (url: string) => {
      open.get(url)?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { d, answer };
  }
  const five = ["a", "b", "c", "d", "e"].map((name) => `https://${name}.example/`);

  it("同時に走らせるのは3本まで。1本終わるごとに次を始め、どれも1回だけ", async () => {
    const { d, answer } = slowDeps();
    const source = new NoteCardInfoSource(d);
    source.want(five, () => undefined);
    source.want(five, () => undefined);
    expect(d.pages).toEqual(five.slice(0, 3));
    await answer(five[1]);
    expect(d.pages).toEqual(five.slice(0, 4));
    await answer(five[0]);
    expect(d.pages).toEqual(five);
    for (const url of five) await answer(url);
    await source.settled();
    source.want(five, () => undefined);
    expect(d.pages).toEqual(five);
  });

  it("順番を待つ間に、消した URL は問い合わせない", async () => {
    const { d, answer } = slowDeps();
    const source = new NoteCardInfoSource(d);
    source.want(five, () => undefined);
    source.want([...five.slice(0, 3), five[4]], () => undefined);
    for (const url of five.slice(0, 3)) await answer(url);
    expect(d.pages).toEqual([...five.slice(0, 3), five[4]]);
  });

  it("順番を待つ間に画面が裏へ回ったら始めない。見えてからもう一度頼まれたら始める", async () => {
    let visible = true;
    const { d, answer } = slowDeps({ visible: () => visible });
    const source = new NoteCardInfoSource(d);
    source.want(five, () => undefined);
    visible = false;
    for (const url of five.slice(0, 3)) await answer(url);
    expect(d.pages).toEqual(five.slice(0, 3));
    visible = true;
    source.want(five, () => undefined);
    expect(d.pages).toEqual(five);
  });

  it("順番を待つ間に設定を切ったら、残りは問い合わせない", async () => {
    let enabled = true;
    const { d, answer } = slowDeps({ enabled: () => enabled });
    const source = new NoteCardInfoSource(d);
    source.want(five, () => undefined);
    enabled = false;
    for (const url of five.slice(0, 3)) await answer(url);
    await source.settled();
    expect(d.pages).toEqual(five.slice(0, 3));
  });

  it("失敗は黙って URL の形のまま。ログに残し、作者には知らせない", async () => {
    const d = deps({
      fetchPage: async () => {
        throw new Error("HTTP 403 Forbidden");
      },
    });
    const source = new NoteCardInfoSource(d);
    let changed = 0;
    source.want(["https://example.com/a"], () => changed++);
    await source.settled();
    expect(source.known("https://example.com/a")).toBeUndefined();
    expect(changed).toBe(0);
    expect(d.logs.join("\n")).toContain("HTTP 403 Forbidden");
    expect(d.logs.join("\n")).toContain("https://example.com/a");
  });

  it("http(s) でない URL・画像でない絵は問い合わせない／使わない", async () => {
    const d = deps({
      fetchImage: async () => ({ type: "text/html", bytes: new Uint8Array([1]) }),
    });
    const source = new NoteCardInfoSource(d);
    source.want(["ftp://example.com/a"], () => undefined);
    source.want(["https://example.com/b"], () => undefined);
    await source.settled();
    expect(d.pages).toEqual(["https://example.com/b"]);
    expect(source.known("https://example.com/b")).toEqual({ title: "記事の題" });
  });

  it("http と家の中の番地・名前のカードは問い合わせず、URL の形のまま。理由はログへ", async () => {
    const d = deps();
    const source = new NoteCardInfoSource(d);
    let changed = 0;
    const urls = [
      "http://example.com/a",
      "https://localhost:3000/",
      "https://192.168.0.1/admin",
      "https://2130706433/",
      "https://[::1]/",
      "https://nas.local/",
    ];
    source.want(urls, () => changed++);
    await source.settled();
    expect(d.pages).toEqual([]);
    expect(changed).toBe(0);
    for (const url of urls) expect(source.known(url)).toBeUndefined();
    expect(d.logs.join("\n")).toContain("https://192.168.0.1/admin");
  });

  it("ページが指す絵が http・家の中なら、絵は取りに行かず題名だけ出す", async () => {
    for (const image of [
      "http://cdn.example.com/x.png",
      "https://127.0.0.1/x.png",
      "https://[fd00::1]/x.png",
      "https://router.local/x.png",
    ]) {
      const d = deps({
        fetchPage: async (url) => {
          d.pages.push(url);
          return `<meta property="og:title" content="記事の題"><meta property="og:image" content="${image}">`;
        },
      });
      const source = new NoteCardInfoSource(d);
      source.want(["https://example.com/a"], () => undefined);
      await source.settled();
      expect(d.pages, image).toEqual(["https://example.com/a"]);
      expect(d.images, image).toEqual([]);
      expect(source.known("https://example.com/a"), image).toEqual({ title: "記事の題" });
      expect(d.logs.join("\n"), image).toContain(image);
    }
  });

  it("ページの題名と絵を読む（og と title）", () => {
    expect(
      parseCardInfo(
        '<head><meta content="https://cdn.example/x.jpg" property="og:image"><title>題 &amp; 副題</title></head>',
        "https://example.com/a"
      )
    ).toEqual({ title: "題 & 副題", imageUrl: "https://cdn.example/x.jpg" });
    expect(parseCardInfo("<p>無い</p>", "https://example.com/a")).toEqual({});
    // javascript: などは絵として使わない
    expect(
      parseCardInfo('<meta property="og:image" content="javascript:alert(1)">', "https://example.com/a")
    ).toEqual({});
  });
});

/**
 * 選ばずに押した太字・取り消し線（作者の頼み 2026-12-20。設計書6.69「書式のキー」）：
 * Ctrl+B → 打つ → もう一度 Ctrl+B で、太字から抜ける。カーソルは | で書く
 */
describe("選ばずに太字・取り消し線を押す（押すたびに入る・抜ける）", () => {
  const rules = noteLineRules();

  /** 書く面と同じ決まりで、その行の隠れている対を渡す */
  function press(marked: string, action: "bold" | "strike") {
    const at = marked.indexOf("|");
    const text = marked.slice(0, at) + marked.slice(at + 1);
    const done = applyNoteFormat(text, at, at, action, rules.notePairsAt(text, at));
    expect(done.start).toBe(done.end);
    return { marked: done.text.slice(0, done.start) + "|" + done.text.slice(done.start), leftFrom: done.leftFrom };
  }

  it("中身の尻で押すと、本文は変えずに閉じの記号の後ろへ抜ける（抜ける前の位置を添える）", () => {
    expect(press("**太字|**", "bold")).toEqual({ marked: "**太字**|", leftFrom: 4 });
    expect(press("前~~線|~~後", "strike")).toEqual({ marked: "前~~線~~|後", leftFrom: 4 });
    expect(press("一\n- **太字|**\n二", "bold").marked).toBe("一\n- **太字**|\n二");
  });

  it("入れ子：押した書式の対から抜ける（あいだの閉じの記号はまたぐ）", () => {
    expect(press("**~~字|~~**", "bold")).toEqual({ marked: "**~~字~~**|", leftFrom: 5 });
    expect(press("**~~字|~~**", "strike")).toEqual({ marked: "**~~字~~|**", leftFrom: 5 });
    expect(press("**~~字~~|**", "bold")).toEqual({ marked: "**~~字~~**|", leftFrom: 7 });
  });

  it("中身の無い対の中で押すと、記号を両方外す（押し直しで取り消し）", () => {
    expect(press("前****後".replace("****", "**|**"), "bold")).toEqual({ marked: "前|後", leftFrom: undefined });
    expect(press("~~|~~", "strike").marked).toBe("|");
    // 対の途中で押した直後の押し直しも、元へ戻る
    expect(press("**太**|**字**", "bold").marked).toBe("**太|字**");
  });

  it("対の途中は、間に打つ字だけ書式が外れるように割る", () => {
    expect(press("**太|字**", "bold")).toEqual({ marked: "**太**|**字**", leftFrom: undefined });
  });

  it("閉じの記号のすぐ後ろで押すと、太字の中の尻へ戻る（新しい対を作ると、記号が字として見える）", () => {
    expect(press("**太字**|", "bold")).toEqual({ marked: "**太字|**", leftFrom: undefined });
    expect(press("~~線~~|後", "strike").marked).toBe("~~線|~~後");
    // 新しい対を作った形は、どちらの対も読めない（戻る側にした理由）
    const line = "**太字****次**";
    expect(rules.noteLineLayout(line, rules.noteLineInfos([line])[0]).ranges).toEqual([]);
  });

  it("対と読めない形・ほかの書式の対の中・コードの中では、今までどおり間にカーソルの対を入れる", () => {
    expect(press("店|", "bold").marked).toBe("店**|**");
    expect(press("***|***", "bold").marked).toBe("*****|*****");
    expect(press("~~線|~~", "bold").marked).toBe("~~線**|**~~");
    expect(press("```\n**太字|**\n```", "bold").marked).toBe("```\n**太字**|****\n```");
  });

  it("対を渡さなければ今までどおり。選んでいるときは対を見ない", () => {
    expect(applyNoteFormat("**太字**", 4, 4, "bold").text).toBe("**太字******");
    expect(applyNoteFormat("**太字**", 2, 4, "bold", rules.notePairsAt("**太字**", 2))).toEqual({
      text: "太字",
      start: 0,
      end: 2,
    });
  });
});

/**
 * 印を外すと、項目の続きの行（字下げした行）の空白2つが字として見えた（2026-12-20 に見つけて残し、
 * 2026-12-26 に直した）。続きの空白は、項目の行があるあいだだけ隠れる
 */
describe("箇条書き・番号つきの印を外すとき、項目の続きの行", () => {
  const off = (text: string, at: number, to = at, action: "bullet" | "numbered" = "bullet") =>
    applyNoteFormat(text, at, to, action);

  it("続きの行の頭の空白も外す（カーソルは項目の行だけにあってよい）", () => {
    expect(off("- 項目\n  続き\n  もう1行\n次", 3)).toEqual({ text: "項目\n続き\nもう1行\n次", start: 1, end: 1 });
    expect(off("1. 項目\n   続き\n次", 4, 4, "numbered").text).toBe("項目\n続き\n次");
    // 続きの行まで選んで押しても外れる（続きの行に印を足さない）
    const text = "- 一\n  続き\n- 二\n  続き";
    expect(off(text, 0, text.length)).toEqual({ text: "一\n続き\n二\n続き", start: 0, end: 9 });
  });

  it("続きでない字下げは変えない（次の項目・字下げした項目・空白の無い空行の先・囲みの中・メモ）", () => {
    expect(off("- 一\n- 二\n  続き", 2).text).toBe("一\n- 二\n  続き");
    expect(off("- 一\n  - 子\n  続き", 2).text).toBe("一\n  - 子\n  続き");
    expect(off("- 一\n\n  字下げ", 2).text).toBe("一\n\n  字下げ");
    expect(off("```\n- 一\n  コード\n```", 6).text).toBe("```\n一\n  コード\n```");
    expect(off("- 一\n  // メモ\n  続き", 2).text).toBe("一\n  // メモ\n  続き");
    // 空白1つ・全角の字下げは、もとから字として見えている
    expect(off("- 一\n 字\n　字", 2).text).toBe("一\n 字\n　字");
  });

  it("空白を外すと見出しになってしまう続きは、空白を残す（字が書式に化けない）", () => {
    expect(off("- 一\n  ## 字\n  続き", 2).text).toBe("一\n  ## 字\n続き");
  });

  it("箇条書きに番号つき・番号つきに箇条書きを押すと、印を付け替える", () => {
    expect(off("- あ\n  続き\n- い", 0, 12, "numbered").text).toBe("1. あ\n  続き\n2. い");
    expect(off("1. あ\n2. い", 0, 11).text).toBe("- あ\n- い");
    expect(off("- 1. あ\n字", 0, 9).text).toBe("- 1. あ\n- 字");
  });

  it("1行目が空行で、カーソルが本文の先頭にあるとき、2行目と空行の数を変えない", () => {
    expect(off("\n- 二\n三", 0).text).toBe("- \n- 二\n三");
    expect(off("\n二", 0, 0, "numbered").text).toBe("1. \n二");
  });

  it("印を付けるときは、続きの行に印を足さない（同じ項目のまま）", () => {
    const text = "- 一\n  続き\n二";
    expect(off(text, 0, text.length).text).toBe("- 一\n  続き\n- 二");
  });

  it("字下げした項目（子）も読む：外す・種類を替える・番号は段ごとに1から", () => {
    const text = "- 親\n  - 子\n  - 弟\n- 次";
    expect(off(text, 7).text).toBe("- 親\n子\n  - 弟\n- 次");
    expect(off(text, 7, 7, "numbered").text).toBe("- 親\n  1. 子\n  - 弟\n- 次");
    expect(off(text, 0, text.length, "numbered").text).toBe("1. 親\n  1. 子\n  2. 弟\n2. 次");
  });

  it("外したあとの本文に、隠れていた空白が残らない（行の種類を見分ける本物で読む）", () => {
    const text = "- 一\n  続き\n  \n  終わり\n次";
    const next = off(text, 2).text;
    expect(noteLineRules().noteLineInfos(next.split("\n")).map((info) => info.kind)).toEqual(Array(5).fill("text"));
    expect(next).toBe("一\n続き\n\n終わり\n次");
  });
});

/** 抜けたあとに入った字を、閉じの記号の後ろへ移す本文（core/noteLines.ts の noteLeftFix） */
describe("抜けたあとに入った字の移し方", () => {
  const rules = noteLineRules();

  it("控えたときの本文に、記号の手前へ字が足されただけなら、記号の後ろへ移す", () => {
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太い字**")).toEqual({ text: "**太い**字", start: 7, end: 7 });
    expect(rules.noteLeftFix("前**太い**後", 5, 7, "前**太いです**後")?.text).toBe("前**太い**です後");
    // 入れ子：内側の記号の手前・記号と記号のあいだのどちらに入っても
    expect(rules.noteLeftFix("**~~字~~**", 5, 9, "**~~字い~~**")?.text).toBe("**~~字~~**い");
    expect(rules.noteLeftFix("**~~字~~**", 5, 9, "**~~字~~い**")?.text).toBe("**~~字~~**い");
    expect(rules.noteLeftFix("**~~字~~**", 5, 7, "**~~字い~~**")?.text).toBe("**~~字~~い**");
    // 中身の尻と同じ字を打っても取り違えない
    expect(rules.noteLeftFix("**字**", 3, 5, "**字字**")).toEqual({ text: "**字**字", start: 6, end: 6 });
  });

  it("もう後ろに入っている・ほかの所も変わった・消えた・行が割れたときは、何もしない", () => {
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太い**字")).toBeNull();
    expect(rules.noteLeftFix("**太い**後", 4, 6, "**太い字**")).toBeNull();
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太字い**")).toBeNull();
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太**")).toBeNull();
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太い**")).toBeNull();
    expect(rules.noteLeftFix("**太い**", 4, 6, "**太い\n字**")).toBeNull();
  });
});

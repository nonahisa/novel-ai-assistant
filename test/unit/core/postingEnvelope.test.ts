import { describe, expect, test } from "vitest";
import {
  buildPostingEnvelope,
  newPostRef,
  parsePostingEnvelope,
  pasteHelperSites,
  POSTING_ENVELOPE_VERSION,
  POSTING_ENVELOPE_VERSION_SCHEDULED,
  supportsPasteHelper,
  supportsPasteHelperRevision,
} from "../../../src/core/postingEnvelope";
import { supportsReaderStatsHelper } from "../../../src/core/readerStatsEnvelope";

/**
 * 貼り込み係へ渡すJSON封筒（設計書6.79.3）。
 *
 * **この封筒はブラウザ拡張との約束事**なので、形を変えると向こう側が
 * 黙って動かなくなる。組み立てと読み取りを対で置き、往復で確かめる。
 *
 * **拡張機能はここでもHTTPを発しない。** 作るのはクリップボードへ入れる
 * 文字列だけである（6.79.2の1）。
 */

const body = ["「引くな」と彼は言った。", "", "そして——歩き出した。"].join("\n");

describe("封筒を組み立てる", () => {
  test("形式版数・サイト・題名・本文が入る", () => {
    const json = buildPostingEnvelope({
      site: "kakuyomu",
      workId: "1177354054892",
      title: "第13話 邂逅",
      body,
    });

    expect(JSON.parse(json)).toEqual({
      "novelai-post": POSTING_ENVELOPE_VERSION,
      site: "kakuyomu",
      workId: "1177354054892",
      title: "第13話 邂逅",
      body,
    });
  });

  /**
   * **空の欄は作らない**（台帳の作品情報と同じ流儀）。作品IDを入れていない
   * 作品で `"workId":""` を渡すと、向こう側は「IDが空の作品」と読む。
   */
  test("作品IDが無ければ、欄ごと書かない", () => {
    const json = buildPostingEnvelope({ site: "narou", title: "序章", body });
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect("workId" in parsed).toBe(false);
  });

  test("空白だけの作品IDも、欄ごと書かない", () => {
    const json = buildPostingEnvelope({
      site: "narou",
      workId: "   ",
      title: "序章",
      body,
    });
    expect("workId" in (JSON.parse(json) as Record<string, unknown>)).toBe(
      false
    );
  });

  /**
   * **手組みしない**（JSON.stringifyだけを使う）。引用符・改行・波括弧を
   * 含む本文で壊れないことが、この約束を守っている証拠になる。
   */
  test("引用符・改行・波括弧を含む本文でも壊れない", () => {
    const tricky =
      '彼は「{漢字|かんじ}」と書いた。\r\n次の行\\バックスラッシュ"二重引用符"';
    const envelope = parsePostingEnvelope(
      buildPostingEnvelope({ site: "alphapolis", title: "第1話", body: tricky })
    );
    expect(envelope?.body).toBe(tricky);
  });
});

/**
 * 章の題（作者の頼み 2026-11-01「章も入るようにしてください」）。
 * アルファポリスの投稿画面には章を選ぶ欄があり、ヘルパーが `chapter` の字で選ぶ。
 * **章が無いときは欄ごと省く**——空文字を入れると「題が空の章」を探しにいく。
 */
describe("封筒の章の題", () => {
  test("章の題が、作品の章立ての字のまま入る", () => {
    const json = buildPostingEnvelope({
      site: "alphapolis",
      title: "邂逅",
      chapter: "第一章『死の谷』",
      body,
    });
    expect((JSON.parse(json) as Record<string, unknown>).chapter).toBe(
      "第一章『死の谷』"
    );
  });

  test("章が無ければ、欄ごと書かない", () => {
    for (const chapter of [undefined, null, "", "　 "]) {
      const json = buildPostingEnvelope({
        site: "alphapolis",
        title: "邂逅",
        chapter,
        body,
      });
      expect("chapter" in (JSON.parse(json) as Record<string, unknown>)).toBe(
        false
      );
    }
  });

  test("組み立てた章の題を、そのまま読み戻せる", () => {
    const envelope = parsePostingEnvelope(
      buildPostingEnvelope({
        site: "alphapolis",
        title: "邂逅",
        chapter: "第一章　出立",
        body,
      })
    );
    expect(envelope?.chapter).toBe("第一章　出立");
  });

  test("章の題が文字でなければ拒む", () => {
    const json = JSON.stringify({
      "novelai-post": POSTING_ENVELOPE_VERSION,
      site: "alphapolis",
      title: "邂逅",
      chapter: 1,
      body,
    });
    expect(parsePostingEnvelope(json)).toBeNull();
  });
});

describe("封筒を読む", () => {
  test("組み立てたものを、そのまま読み戻せる", () => {
    const json = buildPostingEnvelope({
      site: "narou",
      workId: "n1234ab",
      title: "第13話 邂逅",
      body,
    });

    expect(parsePostingEnvelope(json)).toEqual({
      "novelai-post": POSTING_ENVELOPE_VERSION,
      site: "narou",
      workId: "n1234ab",
      title: "第13話 邂逅",
      body,
    });
  });

  test("前後に空白が付いていても読める（クリップボード経由のため）", () => {
    const json = buildPostingEnvelope({ site: "narou", title: "序章", body });
    expect(parsePostingEnvelope(`\n  ${json}  \n`)?.site).toBe("narou");
  });

  /**
   * **知らない版数は読まない**（6.79.3）。読めない封筒を「たぶん大丈夫」と
   * 通すと、欄の意味が変わったときに違う欄へ貼り込むことになる。
   */
  test("形式版数が違えば拒む", () => {
    const json = JSON.stringify({
      "novelai-post": POSTING_ENVELOPE_VERSION_SCHEDULED + 1,
      site: "narou",
      title: "序章",
      body,
    });
    expect(parsePostingEnvelope(json)).toBeNull();
  });

  test("形式版数が無ければ拒む（ただのJSONを封筒と読まない）", () => {
    expect(
      parsePostingEnvelope(JSON.stringify({ site: "narou", title: "序章", body }))
    ).toBeNull();
  });

  test("壊れたJSON・封筒でないものは拒む", () => {
    expect(parsePostingEnvelope("")).toBeNull();
    expect(parsePostingEnvelope("これは本文です")).toBeNull();
    expect(parsePostingEnvelope('{"novelai-post":1,')).toBeNull();
    // 配列や数値も「封筒ではない」
    expect(parsePostingEnvelope("[1,2,3]")).toBeNull();
    expect(parsePostingEnvelope("null")).toBeNull();
  });

  test("知らないサイト・欠けた欄は拒む", () => {
    const base = {
      "novelai-post": POSTING_ENVELOPE_VERSION,
      site: "narou",
      title: "序章",
      body,
    };
    expect(
      parsePostingEnvelope(JSON.stringify({ ...base, site: "pixiv" }))
    ).toBeNull();
    expect(
      parsePostingEnvelope(JSON.stringify({ ...base, body: undefined }))
    ).toBeNull();
    expect(
      parsePostingEnvelope(JSON.stringify({ ...base, title: 13 }))
    ).toBeNull();
  });
});

/**
 * 対象サイト（設計書6.79.8の「対応サイトの順」）。
 *
 * **note は 1.18.0 から**（作者が規約の原文を確かめた 2026-12-07。ヘルパー 1.2.0）、
 * **なろうは 1.37.0 から**（作者の決定 2026-12-27。ヘルパー 1.5.0）渡す。
 * ここが唯一の判断の置き場で、画面はこれを引く。
 */
describe("貼り込み係に渡せるサイト", () => {
  test("なろう・カクヨム・アルファポリス・note・ネオページ", () => {
    expect(supportsPasteHelper("kakuyomu")).toBe(true);
    expect(supportsPasteHelper("alphapolis")).toBe(true);
    expect(supportsPasteHelper("note")).toBe(true);
    expect(supportsPasteHelper("narou")).toBe(true);
    expect([...pasteHelperSites()]).toEqual(["narou", "kakuyomu", "alphapolis", "note", "neopage"]);
  });

  test("出し直しの貼り込みは、カクヨムとアルファポリスのまま", () => {
    expect(pasteHelperSites().filter(supportsPasteHelperRevision)).toEqual(["kakuyomu", "alphapolis"]);
  });

  test("読者の反応は、note・なろう・ネオページでは受けない（Narou.fun から読んだ数は受ける）", () => {
    expect(pasteHelperSites().filter((site) => supportsReaderStatsHelper(site))).toEqual(["kakuyomu", "alphapolis"]);
    expect(supportsReaderStatsHelper("narou", "narou.fun")).toBe(true);
  });
});

/**
 * 貼り込みの札（設計書6.68.8。ヘルパー 0.20.0 との取り決め 2026-11-03）。
 * ヘルパーは読まずに持ち、投稿のあとの封筒でそのまま返す。省いてよい欄なので版は1のまま。
 */
describe("貼り込みの札", () => {
  const base = { site: "kakuyomu" as const, title: "第13話 邂逅", body };

  test("渡せば欄が入り、往復で同じ値が読める", () => {
    const json = buildPostingEnvelope({ ...base, postRef: "k7Qm2xP9" });
    expect(JSON.parse(json).postRef).toBe("k7Qm2xP9");
    expect(JSON.parse(json)["novelai-post"]).toBe(1);
    expect(parsePostingEnvelope(json)?.postRef).toBe("k7Qm2xP9");
  });

  test("渡さない・空なら欄を作らない", () => {
    expect("postRef" in JSON.parse(buildPostingEnvelope(base))).toBe(false);
    expect("postRef" in JSON.parse(buildPostingEnvelope({ ...base, postRef: " " }))).toBe(false);
  });

  test("形が違う札は組み立てで止め、読み取りでは封筒ごと読まない", () => {
    expect(() => buildPostingEnvelope({ ...base, postRef: "本文/013.txt" })).toThrow();
    const raw = JSON.parse(buildPostingEnvelope(base)) as Record<string, unknown>;
    expect(parsePostingEnvelope(JSON.stringify({ ...raw, postRef: "a/b" }))).toBeNull();
    expect(parsePostingEnvelope(JSON.stringify({ ...raw, postRef: 5 }))).toBeNull();
  });

  test("作る札は取り決めの形（英数字24字）で、毎回違う", () => {
    const first = newPostRef();
    expect(first).toMatch(/^[0-9a-f]{24}$/);
    expect(newPostRef()).not.toBe(first);
  });
});

/**
 * note 宛ての書式つきの本文と画像（1.18.0。ヘルパー 1.2.0 との取り決め 2026-12-06。
 * ヘルパーの設計書4.5）。省いてよい欄なので形式版数は1のまま。
 */
describe("書式つきの本文と画像（note）", () => {
  const base = { site: "note" as const, title: "春の記事", body: "本文" };
  /** 1x1 の PNG の先頭だけ（形の検査は base64 の字の並びだけを見る） */
  const png = { ref: "1", mime: "image/png" as const, data: "iVBORw0KGgo=" };

  test("渡せば末尾に入り、往復で同じ値が読める", () => {
    const html = '<p>前</p><img data-ref="1"><p>後</p>';
    const json = buildPostingEnvelope({ ...base, html, images: [png] });
    const raw = JSON.parse(json) as Record<string, unknown>;
    expect(raw["novelai-post"]).toBe(1);
    // 新しい欄は末尾へ（古い欄の並びを変えない）
    expect(Object.keys(raw)).toEqual(["novelai-post", "site", "title", "body", "html", "images"]);
    const read = parsePostingEnvelope(json);
    expect(read?.html).toBe(html);
    expect(read?.images).toEqual([png]);
  });

  test("空・空白だけなら欄を作らない", () => {
    const raw = JSON.parse(buildPostingEnvelope({ ...base, html: "  ", images: [] }));
    expect("html" in raw).toBe(false);
    expect("images" in raw).toBe(false);
  });

  /**
   * **カクヨム・アルファポリスの封筒は1バイトも変わらない**（足す前の形を文字列で固定する）。
   * ヘルパーの古い版も新しい版も、今までどおりに読む
   */
  test("カクヨム・アルファポリスの封筒は、足す前と1バイトも変わらない", () => {
    expect(
      buildPostingEnvelope({
        site: "kakuyomu",
        workId: "16816927859",
        title: "邂逅",
        body: "「引くな」\n\nそして",
        postRef: "abc123",
      })
    ).toBe(
      '{"novelai-post":1,"site":"kakuyomu","workId":"16816927859","title":"邂逅","body":"「引くな」\\n\\nそして","postRef":"abc123"}'
    );
    expect(
      buildPostingEnvelope({
        site: "alphapolis",
        workId: "123456789",
        title: "邂逅",
        chapter: "第一章",
        body: "本文",
      })
    ).toBe(
      '{"novelai-post":1,"site":"alphapolis","workId":"123456789","title":"邂逅","chapter":"第一章","body":"本文"}'
    );
  });

  test("札が1対1でない組は、組み立てで止める（ヘルパーに封筒ごと断らせない）", () => {
    // 札の無い画像の位置
    expect(() => buildPostingEnvelope({ ...base, html: '<img data-ref="1">' })).toThrow();
    // 使われない画像
    expect(() => buildPostingEnvelope({ ...base, html: "<p>字</p>", images: [png] })).toThrow();
    // 同じ画像を2度
    expect(() =>
      buildPostingEnvelope({ ...base, html: '<img data-ref="1"><img data-ref="1">', images: [png] })
    ).toThrow();
    // 受けない形
    expect(() =>
      buildPostingEnvelope({
        ...base,
        html: '<img data-ref="1">',
        images: [{ ...png, mime: "image/webp" as unknown as "image/png" }],
      })
    ).toThrow();
  });

  test("大きさはヘルパーと同じ式（base64 の字数×3/4）で上限を見る", () => {
    const limit = 10 * 1024 * 1024;
    // 字数×3/4 が上限の内側に収まるいちばん長い字数
    const fits = { ref: "1", mime: "image/png" as const, data: "A".repeat(Math.floor((limit * 4) / 3)) };
    expect(Math.floor((fits.data.length * 3) / 4)).toBeLessThanOrEqual(limit);
    expect(() =>
      buildPostingEnvelope({ ...base, html: '<img data-ref="1">', images: [fits] })
    ).not.toThrow();
    const over = { ...fits, data: fits.data + "AAAA" };
    expect(() =>
      buildPostingEnvelope({ ...base, html: '<img data-ref="1">', images: [over] })
    ).toThrow();
  });

  test("崩れた組の封筒は読まない（ヘルパーと同じ厳しさ）", () => {
    const html = '<img data-ref="1">';
    const ok = { "novelai-post": 1, ...base, html, images: [png] };
    expect(parsePostingEnvelope(JSON.stringify(ok))).not.toBeNull();
    expect(parsePostingEnvelope(JSON.stringify({ ...ok, images: [] }))).toBeNull();
    expect(parsePostingEnvelope(JSON.stringify({ ...ok, html: 5 }))).toBeNull();
    expect(
      parsePostingEnvelope(JSON.stringify({ ...ok, images: [{ ...png, data: "改行\n入り" }] }))
    ).toBeNull();
    expect(
      parsePostingEnvelope(JSON.stringify({ ...ok, images: new Array(21).fill(png) }))
    ).toBeNull();
  });
});

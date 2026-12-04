/**
 * 原稿エディターの DOM に触らない決まり（`core/editorRules.ts`。設計書6.25.14）。
 *
 * 画面（WebView）の台本から移したもの。**今の動きを写す**——移す前の画面と同じ答えを返すことを
 * 見張る。関数は画面へ埋めるのと同じ文字列から作られるので、ここで試すのは出荷するものそのもの。
 */
import { describe, expect, it } from "vitest";
import {
  EDITOR_COMPOSE_RULES_SOURCE,
  EDITOR_EMPHASIS_RULES_SOURCE,
  EDITOR_RESCUE_RULES_SOURCE,
  EDITOR_RULES_SOURCE,
  RESCUE_MAX_AGE_MS,
  RULE_NAMES,
  composeArrowGoesForward,
  composeNormalizeNewlines,
  composeNormalizeText,
  composeNotationPlain,
  composeParts,
  composePartsToNotation,
  composePlainCountMismatch,
  composeRules,
  composeSolidLength,
  diffLength,
  editorRules,
  emphasisRangeFor,
  notationOverlapAllowed,
  rescueOffers,
  rescueUsableAt,
} from "../../../src/core/editorRules";
import { NOTATION_RULES } from "../../../src/core/manuscriptRender";
import { findEmphasisSpans } from "../../../src/core/ruby";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

const NBSP = String.fromCharCode(0xa0);

describe("返す名前の並び（RULE_NAMES）", () => {
  // モバイル版はこの並びで、文字列を書き出したモジュールの返す名前を揃える
  it("どの名前も文字列の中に関数として定義され、editorRules() が関数として返す", () => {
    const rules = editorRules() as unknown as Record<string, unknown>;
    for (const name of RULE_NAMES) {
      expect(EDITOR_RULES_SOURCE, name).toContain(`function ${name}(`);
      expect(typeof rules[name], name).toBe("function");
    }
    expect(new Set(RULE_NAMES).size).toBe(RULE_NAMES.length);
  });
});

describe("埋める文字列", () => {
  const parts = {
    EDITOR_COMPOSE_RULES_SOURCE,
    EDITOR_EMPHASIS_RULES_SOURCE,
    EDITOR_RESCUE_RULES_SOURCE,
    EDITOR_RULES_SOURCE,
  };
  for (const [name, source] of Object.entries(parts)) {
    it(`${name} にバッククォートもドル記号と波かっこの並びも無い（埋める先のテンプレートリテラルを壊さない）`, () => {
      expect(source).not.toContain(String.fromCharCode(96));
      expect(source).not.toContain("$" + "{");
    });
    it(`${name} に生の NBSP が無い（エスケープのまま持つ。見た目で区別できない字を台本へ入れない）`, () => {
      expect(source).not.toContain(NBSP);
    });
  }

  it("原稿エディターの画面には、3つの群がそのまま埋まっている（写しを持たない）", () => {
    const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
    expect(html).toContain(EDITOR_COMPOSE_RULES_SOURCE);
    expect(html).toContain(EDITOR_EMPHASIS_RULES_SOURCE);
    expect(html).toContain(EDITOR_RESCUE_RULES_SOURCE);
    expect(html).toContain(`const RESCUE_MAX_AGE_MS = ${RESCUE_MAX_AGE_MS};`);
  });

  it("組んで書く面の群は compose の印の中、取り戻しの群は unsent の印の中にある（印で切り出すテストが本物を動かす）", () => {
    const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
    const between = (name: string): string =>
      html.slice(html.indexOf(`/* ${name}:start */`), html.indexOf(`/* ${name}:end */`));
    expect(between("compose")).toContain(EDITOR_COMPOSE_RULES_SOURCE);
    expect(between("unsent")).toContain(EDITOR_RESCUE_RULES_SOURCE);
  });

  it("丸ごとの文字列は、それだけで動く（記法の定数と控えの期限の定義が入っている）", () => {
    const api = new Function(
      EDITOR_RULES_SOURCE + "\nreturn { composeParts, rescueUsableAt, RESCUE_MAX_AGE_MS };"
    )() as {
      composeParts(line: string, mode?: string): Array<{ kind: string }>;
      RESCUE_MAX_AGE_MS: number;
    };
    expect(api.composeParts("{漢字|かんじ}")[0].kind).toBe("ruby");
    expect(api.RESCUE_MAX_AGE_MS).toBe(RESCUE_MAX_AGE_MS);
  });

  it("関数の一式は1回だけ作る", () => {
    expect(editorRules()).toBe(editorRules());
  });
});

describe("記法の規則（composeRules）", () => {
  it("curly と site はそれぞれの規則、知らないモードと省略は curly（本文を壊さない側へ倒す）", () => {
    expect(composeRules("curly")).toEqual(NOTATION_RULES.curly);
    expect(composeRules("site")).toEqual(NOTATION_RULES.site);
    expect(composeRules("unknown")).toEqual(NOTATION_RULES.curly);
    expect(composeRules(undefined)).toEqual(NOTATION_RULES.curly);
  });
});

describe("記法と塊の行き来（composeParts／composePartsToNotation）", () => {
  it("curly：ルビ・傍点・平文に割れ、src を並べると元へ戻る", () => {
    const line = "あ{漢字|かんじ}い{{強調}}う";
    const parts = composeParts(line);
    expect(parts).toEqual([
      { kind: "text", src: "あ", base: "あ", reading: "" },
      { kind: "ruby", src: "{漢字|かんじ}", base: "漢字", reading: "かんじ" },
      { kind: "text", src: "い", base: "い", reading: "" },
      { kind: "emphasis", src: "{{強調}}", base: "強調", reading: "" },
      { kind: "text", src: "う", base: "う", reading: "" },
    ]);
    expect(composePartsToNotation(parts)).toBe(line);
  });

  it("site：縦線ありと縦線なしのルビ、《《傍点》》", () => {
    expect(composeParts("｜漢字《かんじ》", "site")[0]).toEqual({
      kind: "ruby",
      src: "｜漢字《かんじ》",
      base: "漢字",
      reading: "かんじ",
    });
    expect(composeParts("漢字《かんじ》", "site")[0]).toEqual({
      kind: "ruby",
      src: "漢字《かんじ》",
      base: "漢字",
      reading: "かんじ",
    });
    expect(composeParts("《《強調》》", "site")[0]).toEqual({
      kind: "emphasis",
      src: "《《強調》》",
      base: "強調",
      reading: "",
    });
  });

  it("読みが空のルビは記法のまま平文で残し、前後の平文とつながる", () => {
    expect(composeParts("あ{漢字|}い")).toEqual([
      { kind: "text", src: "あ{漢字|}い", base: "あ", reading: "" },
    ]);
    expect(composeParts("｜漢字《》", "site")).toEqual([
      { kind: "text", src: "｜漢字《》", base: "｜漢字《》", reading: "" },
    ]);
  });

  it("モードごとに、相手の記法は平文のまま", () => {
    expect(composeParts("{{とき}}", "site")).toEqual([
      { kind: "text", src: "{{とき}}", base: "{{とき}}", reading: "" },
    ]);
    expect(composeParts("《《とき》》", "curly")).toEqual([
      { kind: "text", src: "《《とき》》", base: "《《とき》》", reading: "" },
    ]);
  });

  const samples: Array<[string, "curly" | "site"]> = [
    ["", "curly"],
    ["平文だけ", "curly"],
    ["{漢字|かんじ}{{強調}}{書きかけ|", "curly"],
    ["{{入れ子{漢字|かんじ}}}", "curly"],
    ["｜漢字《かんじ》と漢字《かんじ》と《《強調》》", "site"],
    ["｜《》《《》》", "site"],
  ];
  for (const [line, mode] of samples) {
    it(`${mode}：「${line}」は割って戻すと1字も変わらない`, () => {
      expect(composePartsToNotation(composeParts(line, mode))).toBe(line);
    });
  }
});

describe("揺れの戻し（composeNormalizeNewlines／composeNormalizeText）", () => {
  it("CRLF と CR を LF に揃える", () => {
    expect(composeNormalizeNewlines("あ\r\nい\rう\nえ")).toBe("あ\nい\nう\nえ");
  });
  it("NBSP を普通の空白に戻し、ほかの空白（全角空白・タブ）は触らない", () => {
    expect(composeNormalizeText(`あ${NBSP}い\r\nう`)).toBe("あ い\nう");
    expect(composeNormalizeText("あ　い\tう")).toBe("あ　い\tう");
  });
});

describe("本文と画面の字数の突き合わせ（composePlainCountMismatch）", () => {
  it("記法を素の字へ戻す：ルビは親文字＋読み仮名、傍点は親文字、行ごとに改行", () => {
    expect(composeNotationPlain("{漢字|かんじ}と{{強調}}\r\n二行目")).toBe(
      "漢字かんじと強調\n二行目\n"
    );
    expect(composeNotationPlain("｜漢字《かんじ》", "site")).toBe("漢字かんじ\n");
  });
  it("空白・改行・NBSP は数えない", () => {
    expect(composeSolidLength(`あ い\n${NBSP}う　`)).toBe(3);
  });
  it("字数が合えば null（空白の揺れは食い違いにしない）", () => {
    expect(composePlainCountMismatch("漢字かんじ\n", "{漢字|かんじ}")).toBeNull();
    expect(composePlainCountMismatch(`漢字${NBSP}かんじ`, "{漢字|かんじ}")).toBeNull();
  });
  it("字数が違えば、両方の字数と画面の字を返す", () => {
    expect(composePlainCountMismatch("漢字", "{漢字|かんじ}")).toEqual({
      shown: "漢字",
      shownCount: 2,
      builtCount: 5,
    });
  });
  it("記法はモードで読む（site の本文を curly で読むと字数が変わる）", () => {
    expect(composePlainCountMismatch("漢字かんじ", "｜漢字《かんじ》", "site")).toBeNull();
    expect(composePlainCountMismatch("漢字かんじ", "｜漢字《かんじ》", "curly")).not.toBeNull();
  });
});

describe("縦書きで矢印がどちらへ進むか（composeArrowGoesForward）", () => {
  const table: Array<[string, boolean, boolean]> = [
    ["ArrowDown", false, true],
    ["ArrowDown", true, true],
    ["ArrowUp", false, false],
    ["ArrowUp", true, false],
    ["ArrowRight", false, true],
    ["ArrowRight", true, false],
    ["ArrowLeft", false, false],
    ["ArrowLeft", true, true],
    ["Home", false, false],
    ["Home", true, false],
  ];
  for (const [key, vertical, forward] of table) {
    it(`${vertical ? "縦" : "横"}書きの ${key} は ${forward ? "先へ" : "先へ進まない"}`, () => {
      expect(composeArrowGoesForward(key, vertical)).toBe(forward);
    });
  }
});

describe("傍点を付ける範囲（emphasisRangeFor）", () => {
  /** 拡張機能（findEmphasisSpans）と同じ答え。食い違うと付け外しが入れ子になる */
  const cases: Array<{ mode: "curly" | "site"; text: string; start: number; end: number }> = [
    { mode: "curly", text: "あの{{とき}}は", start: 2, end: 8 },
    { mode: "curly", text: "あの{{とき}}は", start: 4, end: 5 },
    { mode: "curly", text: "あの{{とき}}は", start: 0, end: 2 },
    { mode: "curly", text: "あの{{とき}}は", start: 2, end: 2 },
    { mode: "curly", text: "あの{{とき}}は", start: 8, end: 8 },
    { mode: "curly", text: "あの{{とき}}は", start: 9, end: 9 },
    { mode: "curly", text: "{{あ}}と{{い}}", start: 0, end: 11 },
    { mode: "curly", text: "{漢字|かんじ}", start: 0, end: 9 },
    { mode: "site", text: "あの《《とき》》は", start: 4, end: 5 },
    { mode: "site", text: "{{とき}}", start: 0, end: 6 },
  ];
  for (const sample of cases) {
    it(`${sample.mode}：「${sample.text}」の ${sample.start}〜${sample.end}`, () => {
      const spans = findEmphasisSpans(sample.text, sample.start, sample.end, sample.mode);
      const expected =
        spans.length === 0 ? null : { start: spans[0].start, end: spans[spans.length - 1].end };
      expect(emphasisRangeFor(sample.text, sample.start, sample.end, sample.mode)).toEqual(
        expected
      );
    });
  }

  it("境い目：選んだ範囲が傍点の端にちょうど接するだけなら掛からない、空の選択は端でも掛かる", () => {
    expect(emphasisRangeFor("あの{{とき}}は", 0, 2, "curly")).toBeNull();
    expect(emphasisRangeFor("あの{{とき}}は", 8, 9, "curly")).toBeNull();
    expect(emphasisRangeFor("あの{{とき}}は", 2, 2, "curly")).toEqual({ start: 2, end: 8 });
    expect(emphasisRangeFor("あの{{とき}}は", 8, 8, "curly")).toEqual({ start: 2, end: 8 });
  });

  it("2つにまたがれば、外側の端をまとめて返す", () => {
    expect(emphasisRangeFor("{{あ}}と{{い}}", 0, 11, "curly")).toEqual({ start: 0, end: 11 });
  });
});

describe("ルビ・傍点を重ねてよいか（notationOverlapAllowed）", () => {
  it("何にも重ならなければ、どちらも頼める", () => {
    expect(notationOverlapAllowed("ruby", 0, false)).toBe(true);
    expect(notationOverlapAllowed("emphasis", 0, false)).toBe(true);
  });
  it("ルビ1つだけに重なるルビは頼める（読みを直す）", () => {
    expect(notationOverlapAllowed("ruby", 1, true)).toBe(true);
  });
  it("傍点の上・2つ以上にまたがる・傍点を重ねる、は断る", () => {
    expect(notationOverlapAllowed("ruby", 1, false)).toBe(false);
    expect(notationOverlapAllowed("ruby", 2, false)).toBe(false);
    expect(notationOverlapAllowed("emphasis", 1, true)).toBe(false);
    expect(notationOverlapAllowed("emphasis", 1, false)).toBe(false);
  });
});

describe("書きかけの控えから取り戻すか", () => {
  const now = 1_000_000_000_000;
  const rescue = (text: string, extra: Record<string, unknown> = {}) => ({
    docKey: "doc-1",
    text,
    at: now - 1000,
    ...extra,
  });

  it("期限の境い目：ちょうど7日前は使う、それより1ミリ秒古いと使わない", () => {
    expect(RESCUE_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(rescueUsableAt(rescue("あ", { at: now - RESCUE_MAX_AGE_MS }), "doc-1", now)).toBe(true);
    expect(rescueUsableAt(rescue("あ", { at: now - RESCUE_MAX_AGE_MS - 1 }), "doc-1", now)).toBe(
      false
    );
  });

  it("別の文書の控え・形の崩れたものは使わない", () => {
    expect(rescueUsableAt(rescue("あ"), "doc-2", now)).toBe(false);
    expect(rescueUsableAt(rescue("あ"), null, now)).toBe(false);
    expect(rescueUsableAt(null, "doc-1", now)).toBe(false);
    expect(rescueUsableAt("あ", "doc-1", now)).toBe(false);
    expect(rescueUsableAt({ docKey: "doc-1", text: 1, at: now }, "doc-1", now)).toBe(false);
    expect(rescueUsableAt({ docKey: "doc-1", text: "あ", at: "x" }, "doc-1", now)).toBe(false);
  });

  it("見せる控え：順のまま、文書と同じ本文・重複・使えないものを除く", () => {
    const offers = rescueOffers(
      [
        rescue("帯の控え"),
        null,
        rescue("いまの本文"),
        rescue("未送信の控え"),
        rescue("帯の控え", { at: now - 5 }),
        rescue("別の文書", { docKey: "doc-2" }),
        rescue("古い", { at: now - RESCUE_MAX_AGE_MS - 1 }),
        rescue("持って来た控え"),
      ],
      "doc-1",
      "いまの本文",
      now
    );
    expect(offers.map((offer) => offer.text)).toEqual([
      "帯の控え",
      "未送信の控え",
      "持って来た控え",
    ]);
    // 同じ本文は最初のものを残す
    expect(offers[0].at).toBe(now - 1000);
  });

  it("違うところの長さ：頭と尻の一致を除いた長いほう", () => {
    expect(diffLength("abc", "abc")).toBe(0);
    expect(diffLength("abXc", "abc")).toBe(1);
    expect(diffLength("aXYZb", "aQb")).toBe(3);
    expect(diffLength("", "あいう")).toBe(3);
    // 頭と尻の一致が重ならない（「ああ」と「あああ」は1字の違い）
    expect(diffLength("ああ", "あああ")).toBe(1);
  });
});

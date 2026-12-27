import { describe, expect, test } from "vitest";
import {
  buildPostingEnvelope,
  parsePostingEnvelope,
  POSTING_NOTE_MAX_CHARS,
} from "../../../src/core/postingEnvelope";

/**
 * 公開日時・前書きと後書き・割り込みの番号（設計書6.79.10）。
 *
 * **いちばん見張るのは2つ**：日時か番号を付けた封筒だけ版が2になること（1のままだと、古いヘルパーが
 * 日時を読み飛ばしてすぐ公開される）と、付けない封筒が1バイトも変わらないこと。
 */
const AT = "2026-12-29T18:00+09:00";
const kakuyomu = { site: "kakuyomu" as const, title: "邂逅", body: "本文" };
const narou = { site: "narou" as const, title: "邂逅", body: "本文" };

describe("組み立て", () => {
  test("付けない封筒は、足す前と1バイトも変わらない（4サイトとも）", () => {
    for (const site of ["kakuyomu", "alphapolis", "note", "narou"] as const) {
      const before = `{"novelai-post":1,"site":"${site}","workId":"1","title":"題","body":"本文","postRef":"abc"}`;
      const base = { site, workId: "1", title: "題", body: "本文", postRef: "abc" };
      expect(buildPostingEnvelope(base)).toBe(before);
      expect(
        buildPostingEnvelope({ ...base, publishAt: null, insertAt: null, preface: null, postscript: undefined })
      ).toBe(before);
    }
  });

  test("日時を付けると版が2になり、末尾に入る", () => {
    expect(buildPostingEnvelope({ ...kakuyomu, publishAt: AT })).toBe(
      `{"novelai-post":2,"site":"kakuyomu","title":"邂逅","body":"本文","publishAt":"${AT}"}`
    );
  });

  test("番号を付けても版は2。前書き・後書きだけなら1", () => {
    expect(buildPostingEnvelope({ ...narou, preface: "前", postscript: "後", insertAt: 3 })).toBe(
      '{"novelai-post":2,"site":"narou","title":"邂逅","body":"本文","preface":"前","postscript":"後","insertAt":3}'
    );
    expect(buildPostingEnvelope({ ...narou, preface: "前", postscript: "後" })).toBe(
      '{"novelai-post":1,"site":"narou","title":"邂逅","body":"本文","preface":"前","postscript":"後"}'
    );
  });

  test("空白だけの前書き・後書きは、欄ごと書かない", () => {
    expect(buildPostingEnvelope({ ...narou, preface: " \n　", postscript: "" })).toBe(buildPostingEnvelope(narou));
  });

  test("前書き・後書きの上限はコードポイントで数える（2万字ちょうどは通る）", () => {
    const full = "𠮷".repeat(POSTING_NOTE_MAX_CHARS);
    expect(() => buildPostingEnvelope({ ...narou, preface: full })).not.toThrow();
    expect(() => buildPostingEnvelope({ ...narou, preface: `${full}あ` })).toThrow(/前書き/);
    expect(() => buildPostingEnvelope({ ...narou, postscript: `${full}あ` })).toThrow(/後書き/);
  });

  test.each(["", "2026-12-29 18:00", "2026-12-29T18:00", "2026-02-30T18:00+09:00", `${AT}\n`, "2026-12-29T24:00+09:00"])(
    "崩れた日時（%j）は例外",
    (publishAt) => {
      expect(() => buildPostingEnvelope({ ...kakuyomu, publishAt })).toThrow();
    }
  );

  test.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("崩れた番号（%s）は例外", (insertAt) => {
    expect(() => buildPostingEnvelope({ ...narou, insertAt })).toThrow();
  });

  test("宛て先の違う欄は例外（note の日時、なろう以外の3つの欄）", () => {
    expect(() => buildPostingEnvelope({ ...kakuyomu, site: "note", publishAt: AT })).toThrow();
    for (const site of ["kakuyomu", "alphapolis", "note"] as const) {
      expect(() => buildPostingEnvelope({ ...kakuyomu, site, preface: "前" })).toThrow();
      expect(() => buildPostingEnvelope({ ...kakuyomu, site, postscript: "後" })).toThrow();
      expect(() => buildPostingEnvelope({ ...kakuyomu, site, insertAt: 1 })).toThrow();
    }
  });
});

describe("読み取り", () => {
  test("往復で同じ値が読める", () => {
    const read = parsePostingEnvelope(
      buildPostingEnvelope({ ...narou, publishAt: AT, preface: "前\n", postscript: "後", insertAt: 3 })
    );
    expect(read).toEqual({
      "novelai-post": 2,
      ...narou,
      publishAt: AT,
      preface: "前\n",
      postscript: "後",
      insertAt: 3,
    });
  });

  test("版1に日時か番号が付いていたら読まない（送る側の上げ忘れ）", () => {
    const raw = { "novelai-post": 1, ...narou };
    expect(parsePostingEnvelope(JSON.stringify({ ...raw, publishAt: AT }))).toBeNull();
    expect(parsePostingEnvelope(JSON.stringify({ ...raw, insertAt: 2 }))).toBeNull();
    expect(parsePostingEnvelope(JSON.stringify({ ...raw, "novelai-post": 3 }))).toBeNull();
  });
});

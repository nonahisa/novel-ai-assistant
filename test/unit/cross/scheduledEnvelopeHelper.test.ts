import { describe, expect, test } from "vitest";
import { buildPostingEnvelope, parsePostingEnvelope } from "../../../src/core/postingEnvelope";
import { requirePostHelper, type HelperEnvelopeApi } from "../support/postHelper";

/**
 * 公開日時・前書きと後書き・割り込みの番号の付いた封筒を、**投稿ヘルパーの本物の読み口に読ませる**
 * （設計書6.79.10）。形の正はヘルパーなので、確かめ方を写さずに `common/envelope.js` に通す。
 * ヘルパーのリポジトリが無い環境（CI など）では、この組だけ飛ばす。
 */
const helper = requirePostHelper<HelperEnvelopeApi>("envelope.js");
const AT = "2026-12-29T18:00+09:00";
const base = { title: "題", body: "本文" };

/** 送る欄（ヘルパーは版を結果に入れないので、比べるときは外す） */
function withoutVersion(envelope: object): Record<string, unknown> {
  const { "novelai-post": _version, ...rest } = envelope as Record<string, unknown>;
  return rest;
}

describe.skipIf(!helper)("組み立てた封筒を、ヘルパーが同じ中身で受け取る", () => {
  const built: Array<[string, Parameters<typeof buildPostingEnvelope>[0]]> = [
    ["カクヨムの日時", { site: "kakuyomu", workId: "16816927859", ...base, publishAt: AT }],
    ["アルファポリスの日時と章", { site: "alphapolis", workId: "123456789", chapter: "第一章", ...base, publishAt: AT }],
    ["なろうの全部", { site: "narou", workId: "2468101", ...base, publishAt: AT, preface: "前\n書き", postscript: "後書き", insertAt: 3 }],
    ["なろうの前書きだけ", { site: "narou", ...base, preface: "前</script>" }],
    ["なろうの番号だけ", { site: "narou", ...base, insertAt: 1 }],
    ["何も付けない", { site: "narou", ...base }],
  ];
  test.each(built)("%s", (_label, input) => {
    const json = buildPostingEnvelope(input);
    const read = helper!.parseEnvelope(json);
    expect(read).toMatchObject({ ok: true });
    if (!read.ok) return;
    expect(read.envelope).toEqual(withoutVersion(JSON.parse(json) as object));
  });
});

describe.skipIf(!helper)("読める・読めないの判断が、ヘルパーと同じ", () => {
  const long = "あ".repeat(20001);
  const rows: Array<[string, Record<string, unknown>]> = [
    ["版2で日時も番号も無い", { "novelai-post": 2, site: "kakuyomu" }],
    ["版1に日時", { "novelai-post": 1, site: "kakuyomu", publishAt: AT }],
    ["版1に番号（なろう）", { "novelai-post": 1, site: "narou", insertAt: 2 }],
    ["版1に番号（カクヨム。形も見ずに読み飛ばす）", { "novelai-post": 1, site: "kakuyomu", insertAt: "二" }],
    ["カクヨムの崩れた前書き", { "novelai-post": 1, site: "kakuyomu", preface: 5 }],
    ["note に日時", { "novelai-post": 2, site: "note", publishAt: AT }],
    ["版1で日時が null", { "novelai-post": 1, site: "narou", publishAt: null, insertAt: null, preface: null }],
    ["日時の終わりに改行", { "novelai-post": 2, site: "narou", publishAt: `${AT}\n` }],
    ["2月30日", { "novelai-post": 2, site: "narou", publishAt: "2026-02-30T18:00+09:00" }],
    ["うるう日", { "novelai-post": 2, site: "narou", publishAt: "2028-02-29T18:00+09:00" }],
    ["うるう年でない2月29日", { "novelai-post": 2, site: "narou", publishAt: "2027-02-29T18:00+09:00" }],
    ["24時", { "novelai-post": 2, site: "narou", publishAt: "2026-12-29T24:00+09:00" }],
    ["時差が違う", { "novelai-post": 2, site: "narou", publishAt: "2026-12-29T18:00+00:00" }],
    ["数の日時", { "novelai-post": 2, site: "narou", publishAt: 5 }],
    ["番号0", { "novelai-post": 2, site: "narou", insertAt: 0 }],
    ["番号が小数", { "novelai-post": 2, site: "narou", insertAt: 1.5 }],
    ["番号が字", { "novelai-post": 2, site: "narou", insertAt: "3" }],
    ["前書きが2万字を超える", { "novelai-post": 1, site: "narou", preface: long }],
    ["後書きが数", { "novelai-post": 1, site: "narou", postscript: 5 }],
    ["前書きが空白だけ", { "novelai-post": 1, site: "narou", preface: " \n" }],
    ["知らない版", { "novelai-post": 3, site: "narou" }],
  ];
  test.each(rows)("%s", (_label, extra) => {
    const json = JSON.stringify({ ...base, ...extra });
    const theirs = helper!.parseEnvelope(json);
    const ours = parsePostingEnvelope(json);
    expect(ours !== null).toBe(theirs.ok);
    if (ours && theirs.ok) expect(withoutVersion(ours)).toEqual(theirs.envelope);
  });
});

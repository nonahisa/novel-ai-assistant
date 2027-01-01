import { describe, expect, test } from "vitest";
import { convertForPosting } from "../../../src/core/postingConvert";
import { postingCopyTargetFor, postingCopyTargets } from "../../../src/core/postingCopyTargets";
import {
  authorOnlyPageNotice,
  deriveSiteProfile,
  newEpisodeUrlFromWorkId,
  newEpisodeUrlInputProblem,
  postingPageUrl,
  revisionPageUrl,
} from "../../../src/core/postingSiteUrls";
import { workListUrl } from "../../../src/core/snsShare";

/** 投稿先のネオページ（D0215）。URL の形は、作者が保存した画面の写し（2026-12-30）で分かる範囲だけ */
const ID = "12345678901234567";
const NEW = `https://www.neopage.com/author/editor-book?bid=${ID}&cid=`;
const OLD = `https://www.neopage.com/author/editor-book?bid=${ID}&cid=76543210987654321`;

describe("ネオページのURL", () => {
  test("話を書く画面のURLから、作品の番号を読む（17桁を数にしない）", () => {
    expect(deriveSiteProfile("neopage", NEW)).toEqual({ workId: ID });
    expect(newEpisodeUrlFromWorkId("neopage", ID)).toBe(NEW);
  });

  test.each(["https://www.neopage.com/author/author-new-book", "https://www.neopage.com/author/editor-book?bid=&cid=", "https://www.neopage.com/author/editor-book?bid=abc&cid=", "https://example.com/author/editor-book?bid=1&cid="])(
    "番号の読めないURLからは導かない（%s）",
    (url) => expect(deriveSiteProfile("neopage", url)).toEqual({})
  );

  test("前に書いた話の画面は、新しい話の画面として受けない・開かない", () => {
    expect(newEpisodeUrlInputProblem("neopage", NEW)).toBeNull();
    expect(newEpisodeUrlInputProblem("neopage", OLD)).toContain("公開済みの話が置き換わります");
    expect(postingPageUrl("neopage", OLD, undefined)).toBe(NEW);
    expect(postingPageUrl("neopage", NEW, undefined)).toBe(NEW);
  });

  test("作者用のページだと言う。読者向けのURLは作らない", () => {
    expect(authorOnlyPageNotice(NEW)).toContain("ネオページの作者だけが開ける");
    expect(authorOnlyPageNotice("https://www.neopage.com/")).toBeUndefined();
    expect(workListUrl("neopage", { workId: ID })).toBeUndefined();
    expect(revisionPageUrl({ site: "neopage", profile: { workId: ID }, siteEpisodeId: "1" })).toBeUndefined();
  });
});

describe("ネオページへ貼る形", () => {
  test("ルビと傍点はカクヨムと同じ。漢字のあとの、かなだけの丸括弧はルビにしない", () => {
    const convert = (text: string) => convertForPosting(text, postingCopyTargetFor("neopage")).text;
    expect(convert("｜漢字《かんじ》と《《強調》》")).toBe("｜漢字《かんじ》と《《強調》》");
    expect(convert("彼女（はなこ）は笑った")).toBe("彼女|（はなこ）は笑った");
  });

  test("ほかのサイトの丸括弧には触らない", () => {
    expect(convertForPosting("彼女（はなこ）は笑った", postingCopyTargetFor("kakuyomu")).text).toBe("彼女（はなこ）は笑った");
  });

  test("コピーの行き先に出る", () => {
    expect(postingCopyTargets([]).map((one) => one.label)).toContain("ネオページ");
  });
});

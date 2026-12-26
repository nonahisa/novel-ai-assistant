import { describe, expect, test } from "vitest";
import { splitIntoChunks } from "../../../src/core/chunker";
import { splitEpisodeBodyParts } from "../../../src/core/episodeBodyParts";
import { chunksOfSources, episodeBodySources } from "../../../src/core/episodeChunks";
import { excerptSourcesOfEpisode } from "../../../src/core/excerptSourceOf";
import { hashText } from "../../../src/core/hash";
import { IMAGE_LINE_PATTERN } from "../../../src/core/imageLine";
import { NOTE_LINE_PATTERNS } from "../../../src/core/noteLines";
import { deviationBodyOf } from "../../../src/core/plotForDeviation";
import { blankMemoLines, stripMemoLines } from "../../../src/core/sceneMemo";

/**
 * 画像だけの行（`![説明](道)`）を、AI へ渡す本文から外す（2026-12-26）。メモの行と同じく
 * **行数を変えずに空行にする**——行が減ると、AI の返す行番号がずれて別の行を書き換える。
 */
const IMAGE = "![灯台の絵](images/lighthouse.png)";
const BODY = `一行目\n${IMAGE}\n三行目\n// 作者のメモ\n五行目`;
const SENT = "一行目\n\n三行目\n\n五行目";

describe("本文を AI へ渡す口", () => {
  test("検知・抽出（チャンク）", () => {
    expect(splitIntoChunks("001.md", BODY, 1, 1, { maxChars: 1000 })[0].text).toBe(SENT);
    const sources = episodeBodySources("001.md", BODY, { chapterStart: 1, chapterEnd: 1 });
    expect(chunksOfSources(sources, { maxChars: 1000, memoMarkers: undefined }).map((chunk) => chunk.text)).toEqual([SENT]);
  });

  test("各話あらすじ・紹介文・告知・プロット逆算・書き出しの点検（話ごとの本文）", () => {
    expect(splitEpisodeBodyParts(BODY, { chapter: 1, title: null }).map((part) => part.body)).toEqual([SENT]);
  });

  test("掘り下げ・再読込・矛盾検知の過去の場面（抜粋の元）", () => {
    const [source] = excerptSourcesOfEpisode({ fileName: "001.md", chapterStart: 1, chapterEnd: 1 } as never, BODY);
    expect(source.text).toBe(SENT);
  });

  test("プロット逸脱", () => {
    expect(deviationBodyOf(BODY)).toBe(SENT);
  });
});

describe("ファイルに残すハッシュ（各話あらすじの sourceHash）", () => {
  // 前のバージョンが書いた値は、画像を残しメモだけを抜いた本文のもの。変わると、2台のあいだで作り直しが続く
  test("1話のファイルは、画像を残した本文から取る", () => {
    const [part] = splitEpisodeBodyParts(BODY, { chapter: 1, title: null });
    expect(part.hash).toBe(hashText(`一行目\n${IMAGE}\n三行目\n\n五行目`));
  });

  test("画像の無い話は、渡す本文のハッシュと同じ", () => {
    const [part] = splitEpisodeBodyParts("一行目\n// メモ\n三行目", { chapter: 1, title: null });
    expect(part.hash).toBe(hashText(part.body));
  });
});

describe("外すのは画像だけの行だけ", () => {
  test("画像の無い本文は1字も変わらない（チャンクキャッシュの鍵も変わらない）", () => {
    const text = [
      "　「えっ！」[注](あとがき)を見る。",
      "文の中の![絵](a.png)は残す",
      "![絵](a.png)のあとに文がある",
      "![閉じていない](a.png",
      "[リンク](https://example.com)",
      "！[全角](a.png)",
      "｜漢字《かんじ》",
      "",
      "　",
    ].join("\r\n");
    expect(blankMemoLines(text)).toBe(text);
    const [chunk] = splitIntoChunks("001.txt", text, 1, 1, { maxChars: 1000 });
    expect(chunk.text).toBe(text.replace(/\r\n/g, "\n"));
  });

  test("行数と改行の形を保つ。前後に空白があっても画像の行と読む", () => {
    expect(blankMemoLines(`あ\r\n  ${IMAGE}  \r\nい\n${IMAGE}`)).toBe("あ\r\n\r\nい\n");
  });

  test("投稿・組版・字数の側（メモを行ごと落とす口）は、画像の行を残す", () => {
    expect(stripMemoLines(BODY)).toBe(`一行目\n${IMAGE}\n三行目\n五行目`);
  });

  test("note の面の見分けと同じ決まりを使う", () => {
    expect(NOTE_LINE_PATTERNS.imageLine).toBe(IMAGE_LINE_PATTERN);
  });
});

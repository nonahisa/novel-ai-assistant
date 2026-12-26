import { describe, expect, test } from "vitest";
import {
  isNoteFolderName,
  newEpisodeNameFor,
  noteAssociationPattern,
  offersNoteFace,
  planNoteAssociation,
} from "../../../src/core/noteWork";
import {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
  manuscriptViewTypeFor,
  revealViewTypeFor,
  viewTypeForFile,
} from "../../../src/core/manuscriptViewTypes";
import { firstEpisodeFileName, newEpisodeExtension } from "../../../src/core/episodeTemplate";
import { insertedEpisodeFileName, nextEpisodeFileNameLike } from "../../../src/core/episodeRenumber";

/**
 * 「この作品は note の記事」の印から決まること（作者の頼み 2026-12-26。設計書6.69）。
 * 起きたこと：作品「note記事」で新規投稿を押すと `.txt` ができ、原稿（note）を選べなかった。
 */

const NOTE = MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE;

describe("新しい話の名前", () => {
  test("印のある作品は .md。無い・いいえは今までどおり", () => {
    expect(newEpisodeExtension("sns", ".txt", true)).toBe(".md");
    expect(newEpisodeExtension("sns", ".txt", false)).toBe(".txt");
    expect(newEpisodeExtension("sns", ".txt")).toBe(".txt");
    expect(firstEpisodeFileName(undefined, { digits: 3, extension: ".txt" }, true)).toBe("001.md");
  });

  test("いちばん新しい話・隣の話が .txt でも、印のある作品では .md にする（番号の書き方は写したまま）", () => {
    const fallback = { digits: 3, extension: ".md" };
    // 前の話の書き方を写す決まりは、拡張子も写す。設定を替えるだけでは .txt のまま
    const next = nextEpisodeFileNameLike({ latestFileName: "episode_0018_題.txt", number: 19, fallback });
    expect(next).toBe("episode_0019.txt");
    expect(newEpisodeNameFor(next, true)).toBe("episode_0019.md");
    const inserted = insertedEpisodeFileName({ neighborFileName: "003_題.TXT", number: 3, subtitle: "朝", fallback });
    expect(newEpisodeNameFor(inserted, true)).toBe("003_朝.md");
    for (const mark of [false, undefined]) expect(newEpisodeNameFor(next, mark)).toBe(next);
  });
});

describe("開く画面", () => {
  test("印のある作品の .md は原稿（note）。ほかは今までどおり", () => {
    expect(manuscriptViewTypeFor("novel", true)).toBe(NOTE);
    expect(manuscriptViewTypeFor("novel")).toBe(MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE);
    expect(manuscriptViewTypeFor("script")).toBe(MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE);
    expect(revealViewTypeFor("novel", true, MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE, true)).toBe(NOTE);
    expect(revealViewTypeFor("novel", true, NOTE)).toBe(MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE);
    expect(viewTypeForFile(MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE, "2026-12-27.md", true)).toBe(NOTE);
    expect(viewTypeForFile(NOTE, "2026-12-27.txt")).toBe(MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE);
  });
});

describe("［表示］に「note の画面で書く」を出す作品", () => {
  const base = { filePath: "/書庫/作品/本文/001.txt", folderPath: "/書庫/作品", noteWork: undefined, format: undefined, kind: undefined };
  test("SNS記事・エッセイ・note_ のフォルダー・日付の名前・印のある作品に出す", () => {
    expect(offersNoteFace({ ...base, format: "sns" })).toBe(true);
    expect(offersNoteFace({ ...base, kind: "essay" })).toBe(true);
    expect(offersNoteFace({ ...base, folderPath: "/書庫/note_hisa" })).toBe(true);
    expect(offersNoteFace({ ...base, filePath: "/書庫/作品/本文/2026-12-26.txt" })).toBe(true);
    expect(offersNoteFace({ ...base, kind: "script", noteWork: true })).toBe(true);
  });
  test("小説・台本には出さない", () => {
    expect(offersNoteFace(base)).toBe(false);
    expect(offersNoteFace({ ...base, format: "long", filePath: "/書庫/作品/本文/2026-12-26.md" })).toBe(false);
    expect(offersNoteFace({ ...base, kind: "script", format: "sns" })).toBe(false);
  });
  test("新規投稿で訊くのは、フォルダー名が note で始まる作品だけ", () => {
    expect(isNoteFolderName("/書庫/note_hisa")).toBe(true);
    // 作者の作品の名前（2026-12-26 に、この作品で note の画面を選べなかった）
    expect(isNoteFolderName("/書庫/note記事")).toBe(true);
    expect(isNoteFolderName("/書庫/note")).toBe(true);
    // 英語の続きの字があるのは別の語
    expect(isNoteFolderName("/書庫/Notebook")).toBe(false);
    expect(isNoteFolderName("/書庫/notes")).toBe(false);
    expect(isNoteFolderName("/書庫/日々のnote")).toBe(false);
  });
});

describe("VS Code の割り当ての鍵", () => {
  const place = {
    scheme: "file",
    workspaceFolder: "/書庫",
    sharedWindow: false,
    workFolder: "/書庫/note記事",
    manuscriptFolder: "/書庫/note記事/本文",
  };
  const patternOf = (change: Partial<typeof place>) => noteAssociationPattern({ ...place, ...change });

  test("開いているフォルダーからの相対で書く（機械ごとの絶対の場所を入れない）", () => {
    expect(patternOf({})).toEqual({ pattern: "file:/**/note記事/本文/**/*.md" });
    expect(patternOf({ workspaceFolder: "/書庫/note記事" })).toEqual({ pattern: "file:/**/本文/**/*.md" });
    // 別の機械では親の場所が違う。鍵は同じ
    expect(
      patternOf({ workspaceFolder: "/Users/a/書庫", workFolder: "/Users/a/書庫/note記事", manuscriptFolder: "/Users/a/書庫/note記事/本文" })
    ).toEqual(patternOf({}));
  });
  test("ほかのフォルダーも開いている窓では、ほかの作品の本文に当たらないようにする", () => {
    expect(patternOf({ workspaceFolder: "/書庫/note記事", sharedWindow: true })).toEqual({ pattern: "file:/**/note記事/本文/**/*.md" });
  });
  test("グロブの字を含む名前は、その字として書く", () => {
    expect(patternOf({ workFolder: "/書庫/記事[新]", manuscriptFolder: "/書庫/記事[新]/本文" })).toEqual({
      pattern: "file:/**/記事[[]新[]]/本文/**/*.md",
    });
  });
  test("本文が作品フォルダーの直下・本文だけを開いているときは、わけを返す", () => {
    expect(patternOf({ manuscriptFolder: "/書庫/note記事" })).toHaveProperty("reason");
    expect(patternOf({ workspaceFolder: "/書庫/note記事/本文" })).toHaveProperty("reason");
  });
});

describe("割り当ての1行を足す・消す", () => {
  const key = "file:/**/note記事/本文/**/*.md";
  const mine = { "*.csv": "a.b", "*.md": "vscode.markdown.preview.editor" };
  test("ほかの行を残して1行だけ足し、外すとその1行だけ消える", () => {
    const added = planNoteAssociation(mine, key, true);
    expect(added).toEqual({ kind: "write", value: { ...mine, [key]: NOTE } });
    expect(planNoteAssociation({ ...mine, [key]: NOTE }, key, false)).toEqual({ kind: "write", value: mine });
    expect(planNoteAssociation({ [key]: NOTE }, key, false)).toEqual({ kind: "write", value: undefined });
  });
  test("もう望みの形なら書かない（2台で書き合わない）", () => {
    expect(planNoteAssociation({ [key]: NOTE }, key, true)).toEqual({ kind: "none" });
    expect(planNoteAssociation(mine, key, false)).toEqual({ kind: "none" });
    expect(planNoteAssociation(undefined, key, false)).toEqual({ kind: "none" });
  });
  test("作者が選んだ別の画面・読めない形には触らない", () => {
    expect(planNoteAssociation({ [key]: "default" }, key, true)).toMatchObject({ kind: "none", reason: expect.any(String) });
    expect(planNoteAssociation({ [key]: "default" }, key, false)).toEqual({ kind: "none" });
    expect(planNoteAssociation([{ viewType: "x" }], key, true)).toMatchObject({ kind: "none", reason: expect.any(String) });
  });
});

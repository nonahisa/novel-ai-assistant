import { describe, expect, test } from "vitest";
import * as path from "node:path";
import {
  mergeNoteMagazine,
  mergeOrdered,
  missingNoteArticles,
  noteArticleFileName,
  noteArticleImages,
  noteArticleText,
  noteDateKey,
  noteLocalTitle,
  noteMagazineFileName,
  readNoteArticles,
  readNoteMagazine,
  sameNoteText,
  withNoteAccount,
  withNoteArticle,
  withNoteArticleImages,
  withNoteList,
} from "../../../src/core/noteLibrary";
import { isNoteStyleTarget } from "../../../src/core/noteStyle";
import { planNoteTitleRename } from "../../../src/core/noteTitleFileName";
import { absPath } from "../support/osPath";

/**
 * note のアカウントの作品の置き方（設計書6.121）：記事のファイル名と中の形・記事の一覧の控え・マガジンの並び。
 *
 * - 並びに無い記事を外さない
 * - 読めなかった題（空の字）・分からない `own` で、分かっている値を消さない
 * - 知らない欄・知らない項目（あとで入る小説の話）を落とさない
 * - 記事のファイル名は、保存のときの「記事の題をファイル名へ」と同じ形（ずれると保存で名前の変更を訊かれる）
 */

const FOLDER = absPath("library", "note_sample_writer", "記事");
const ID = "n1a2b3c4d5e6f";
const name = (title: string, extra: { dateKey?: string; existing?: string[]; body?: string } = {}) =>
  noteArticleFileName({
    folder: FOLDER,
    id: ID,
    text: noteArticleText(title, extra.body ?? "本文"),
    existing: extra.existing ?? [],
    ...("dateKey" in extra ? { dateKey: extra.dateKey } : { dateKey: "2026-11-28" }),
  });

describe("記事のファイル", () => {
  test("題は頭の # の行、本文との間は空行1つ", () => {
    expect(noteArticleText("春の雨", "一行目\n二行目")).toBe("# 春の雨\n\n一行目\n二行目\n");
  });

  test("題が読めなければ、題の行ごと置かない", () => {
    expect(noteArticleText("", "本文だけ")).toBe("本文だけ\n");
  });

  test("手元の題を読む。大見出し（##）は題ではない", () => {
    expect(noteLocalTitle("\ufeff\r\n# 春の雨\r\n\r\n本文")).toBe("春の雨");
    expect(noteLocalTitle("## 見出し\n\n本文")).toBe("");
    expect(noteLocalTitle("本文\n# あと")).toBe("");
  });

  test("改行コードと末尾の空の行だけの違いは、同じ中身", () => {
    expect(sameNoteText("あ\r\nい\r\n", "あ\nい")).toBe(true);
    expect(sameNoteText("あ\nい", "あ\n\nい")).toBe(false);
  });
});

describe("記事のファイル名", () => {
  test("公開日と題。原稿（note）として扱われる名前になる", () => {
    const fileName = name("春の雨");
    expect(fileName).toBe("2026-11-28_春の雨.md");
    expect(isNoteStyleTarget(fileName)).toBe(true);
  });

  test.each(["春の雨", "第1話 春の雨", "a/b:c?", "3日坊主", "2026", "！？", "CON", "あ".repeat(300)])(
    "取り込んだ記事をそのまま保存しても、名前の変更を訊かれない：%s",
    (title) => {
      const fileName = name(title);
      const plan = planNoteTitleRename({
        filePath: path.join(FOLDER, fileName),
        text: noteArticleText(title, "本文"),
      });
      expect(plan.kind).not.toBe("rename");
    }
  );

  test("同じ日の2本目には、新規投稿と同じく番号が付く", () => {
    expect(name("晴れ間", { existing: ["2026-11-28_春の雨.md", "2026-11-27.md"] })).toBe("2026-11-28_2_晴れ間.md");
  });

  test("公開日時が読めなければ題、題もファイル名にできなければ記事の番号", () => {
    expect(name("春の雨", { dateKey: undefined })).toBe("春の雨.md");
    expect(name("", { dateKey: undefined })).toBe(`${ID}.md`);
    expect(name("", {})).toBe("2026-11-28.md");
  });

  test("公開日時が無く、同じ題の別の記事があれば番号を足す（大小の違いだけの名前も同じとみなす）", () => {
    expect(name("Rain", { dateKey: undefined, existing: ["rain.md"] })).toBe("Rain_2.md");
  });

  test("横に置いた写し（.conflict-）は、その日の本数に数えない", () => {
    expect(name("雪", { existing: ["2026-11-28_春の雨.conflict-2026-12-24-0915.md"] })).toBe("2026-11-28_雪.md");
  });

  test("公開日は、時差が書いてあればその日付のまま（画面に出る日付と同じ）", () => {
    expect(noteDateKey("2026-11-28T00:16:35.000+09:00")).toBe("2026-11-28");
    const zulu = "2026-11-28T16:16:35.000Z";
    const local = new Date(zulu);
    expect(noteDateKey(zulu).slice(-2)).toBe(String(local.getDate()).padStart(2, "0"));
  });
});

describe("並びの合わせ方", () => {
  const merge = (before: string[], now: string[]) =>
    mergeOrdered(before, now, (item) => (item.startsWith("?") ? undefined : item), (_before, item) => item).join("");

  test.each([
    [["A", "B"], ["A", "B"], "AB"],
    [["A", "B"], ["C", "A", "B"], "CAB"],
    // 途中まで届いた：届かなかった分は、前の隣のあとに残る
    [["A", "B", "C", "D"], ["A", "B"], "ABCD"],
    [["A", "B", "C", "D"], ["C", "A"], "CDAB"],
    [["X", "A"], ["A", "B"], "XAB"],
    [[], ["A"], "A"],
    // 知らない項目（あとで入る小説の話）も、同じ所に残る
    [["A", "?", "B"], ["B", "A"], "BA?"],
  ])("%j に %j が届くと %s", (before, now, expected) => {
    expect(merge(before, now)).toBe(expected);
  });
});

describe("記事の一覧の控え", () => {
  const article = {
    kind: "article" as const,
    readAt: "2026-12-23T14:30:00.000Z",
    account: "sample_writer",
    id: ID,
    title: "春の雨",
    html: "<p>a</p>",
    images: [],
    cover: "https://assets.st-note.com/c.png",
    date: "2026-11-28T16:16:35.000+09:00",
  };

  test("記事1本：アカウント名・公開日時・扉絵のアドレスを残す", () => {
    const value = withNoteArticle(undefined, article);
    expect(value).toEqual({
      schemaVersion: "1",
      account: "sample_writer",
      articles: [
        { id: ID, title: "春の雨", publishedAt: article.date, cover: article.cover, readAt: article.readAt },
      ],
    });
    expect(readNoteArticles(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  test("同じ封筒を2度受けても、1つも変わらない", () => {
    const once = withNoteArticle(undefined, article);
    expect(JSON.stringify(withNoteArticle(once, article))).toBe(JSON.stringify(once));
  });

  test("題が空の封筒・扉絵の無い封筒では、前の題と扉絵を消さない", () => {
    const once = withNoteArticle(undefined, article);
    const { cover: _cover, date: _date, ...bare } = article;
    const twice = withNoteArticle(once, { ...bare, title: "", readAt: "2026-12-24T00:00:00.000Z" });
    expect(twice.articles).toEqual([
      { id: ID, title: "春の雨", publishedAt: article.date, cover: article.cover, readAt: "2026-12-24T00:00:00.000Z" },
    ]);
  });

  test("保存した画像の組を足す。前の組・知らない欄は残り、次の封筒でも消えない", () => {
    const [a, b] = ["https://assets.st-note.com/a.png", "https://assets.st-note.com/b.png"];
    const once = withNoteArticleImages(withNoteArticle(undefined, article), ID, new Map([[a, "画像/1.png"]]));
    expect((once.articles as Array<Record<string, unknown>>)[0].images).toEqual([{ url: a, src: "画像/1.png" }]);
    const held = { ...once, articles: [{ ...(once.articles as object[])[0], images: [{ url: a, src: "画像/1.png", mark: 1 }, "知らない形"] }] };
    const twice = withNoteArticleImages(withNoteArticle(held, article), ID, new Map([[a, "画像/3.png"], [b, "画像/2.png"]]));
    expect((twice.articles as Array<Record<string, unknown>>)[0].images).toEqual([
      { url: a, src: "画像/3.png", mark: 1 },
      "知らない形",
      { url: b, src: "画像/2.png" },
    ]);
    expect([...noteArticleImages(twice, ID)]).toEqual([[a, "画像/3.png"], [b, "画像/2.png"]]);
    expect(noteArticleImages(twice, "n0000000").size).toBe(0);
    expect(noteArticleImages(undefined, ID).size).toBe(0);
    // 足す組が無ければ、1つも変えない
    expect(withNoteArticleImages(once, ID, new Map())).toBe(once);
  });

  test("知らない形の images は、書き換えない。控えも読めないとは言わない", () => {
    const held = { schemaVersion: "1", articles: [{ id: ID, title: "春の雨", images: { later: true } }] };
    expect(withNoteArticleImages(readNoteArticles(held), ID, new Map([["https://a.example/x.png", "画像/1.png"]]))).toEqual(held);
  });

  test("一覧：並びに無い記事を外さない。知らない欄も残す", () => {
    const before = {
      schemaVersion: "1",
      memo: "作者が書いた欄",
      articles: [{ id: "n0000000", title: "一覧に出ていない", mark: 1 }, { id: ID, title: "前の題" }],
    };
    const value = withNoteList(before, {
      kind: "list",
      readAt: article.readAt,
      account: "sample_writer",
      articles: [{ id: ID, title: "春の雨", date: "2026年11月28日 16:16" }],
    });
    expect(value).toEqual({
      schemaVersion: "1",
      account: "sample_writer",
      memo: "作者が書いた欄",
      articles: [
        { id: "n0000000", title: "一覧に出ていない", mark: 1 },
        { id: ID, title: "春の雨", listDate: "2026年11月28日 16:16", readAt: article.readAt },
      ],
    });
  });

  test("もう別のアカウントの控えなら、アカウント名を替えない", () => {
    const mine = withNoteAccount(undefined, "sample_writer");
    expect(withNoteAccount(mine, "other_writer")).toEqual(mine);
    expect(withNoteAccount(mine, undefined)).toEqual(mine);
  });

  test.each([
    ["配列", []],
    ["版が違う", { schemaVersion: "2", articles: [] }],
    ["並びが無い", { schemaVersion: "1" }],
    ["番号の形が違う", { schemaVersion: "1", articles: [{ id: "x", title: "" }] }],
    ["アカウント名の形が違う", { schemaVersion: "1", account: "../x", articles: [] }],
  ])("読めない形は直さずに止める：%s", (_name, raw) => {
    expect(() => readNoteArticles(raw)).toThrow();
  });
});

describe("マガジンの並び", () => {
  const MAGAZINE = "m0a1b2c3d4e5f";
  const arrival = {
    id: MAGAZINE,
    title: "短編集",
    total: 3,
    readAt: "2026-12-23T14:30:00.000Z",
    items: [
      { id: ID, title: "春の雨", own: true },
      { id: "n9f8e7d6c5b4a", title: "よその記事", own: false },
    ],
  };

  test("番号・題・件数・並び。読み直せて、2度目は変わらない", () => {
    const value = mergeNoteMagazine(undefined, arrival);
    expect(value).toEqual({
      schemaVersion: "1",
      id: MAGAZINE,
      title: "短編集",
      total: 3,
      readAt: arrival.readAt,
      items: [
        { kind: "note", id: ID, title: "春の雨", own: true },
        { kind: "note", id: "n9f8e7d6c5b4a", title: "よその記事", own: false },
      ],
    });
    expect(readNoteMagazine(JSON.parse(JSON.stringify(value)))).toEqual(value);
    expect(JSON.stringify(mergeNoteMagazine(value, arrival))).toBe(JSON.stringify(value));
  });

  test("マガジンの一覧の画面からは、題と件数だけ。並びは消さない", () => {
    const value = mergeNoteMagazine(mergeNoteMagazine(undefined, arrival), {
      id: MAGAZINE,
      title: "短編集（改）",
      total: 4,
      readAt: "2026-12-24T00:00:00.000Z",
    });
    expect(value).toMatchObject({ title: "短編集（改）", total: 4 });
    expect(value.items).toHaveLength(2);
    expect(mergeNoteMagazine(undefined, { id: MAGAZINE, title: "日記", readAt: arrival.readAt })).toEqual({
      schemaVersion: "1",
      id: MAGAZINE,
      title: "日記",
      readAt: arrival.readAt,
      items: [],
    });
  });

  test("題が空・own が無いのは「分からない」。前の値を残す", () => {
    const value = mergeNoteMagazine(mergeNoteMagazine(undefined, arrival), {
      id: MAGAZINE,
      title: "",
      readAt: "2026-12-24T00:00:00.000Z",
      items: [{ id: ID, title: "" }],
    });
    expect(value).toMatchObject({ title: "短編集", total: 3 });
    expect((value.items as unknown[])[0]).toEqual({ kind: "note", id: ID, title: "春の雨", own: true });
  });

  test("前より古い封筒の渡し直しでは、題も順も戻さず、足りない記事だけ足す", () => {
    const now = mergeNoteMagazine(undefined, arrival);
    const value = mergeNoteMagazine(now, {
      id: MAGAZINE,
      title: "古い題",
      total: 1,
      readAt: "2026-12-01T00:00:00.000Z",
      items: [
        { id: "n9f8e7d6c5b4a", title: "古い" },
        { id: ID, title: "古い" },
        { id: "n7777777", title: "外れていた記事" },
      ],
    });
    expect(value).toMatchObject({ title: "短編集", total: 3, readAt: arrival.readAt });
    expect((value.items as Array<{ id: string; title: string }>).map((item) => [item.id, item.title])).toEqual([
      [ID, "春の雨"],
      ["n7777777", "外れていた記事"],
      ["n9f8e7d6c5b4a", "よその記事"],
    ]);
  });

  test("このバージョンの知らない項目（小説の話）を、並びから落とさない", () => {
    const before = {
      ...mergeNoteMagazine(undefined, arrival),
      items: [
        { kind: "note", id: ID, title: "春の雨", own: true },
        { kind: "episode", work: "氷の街", path: "本文/第1話.txt" },
      ],
    };
    expect(readNoteMagazine(before)).toEqual(before);
    expect(mergeNoteMagazine(before, arrival).items).toEqual([
      { kind: "note", id: ID, title: "春の雨", own: true },
      { kind: "episode", work: "氷の街", path: "本文/第1話.txt" },
      { kind: "note", id: "n9f8e7d6c5b4a", title: "よその記事", own: false },
    ]);
  });

  test("ファイル名は題から。使えない題は番号、重なれば番号を足す", () => {
    const folder = absPath("library", "note_sample_writer", "マガジン");
    const of = (title: string, existing: string[] = []) => noteMagazineFileName({ folder, id: MAGAZINE, title, existing });
    expect(of("短編集")).toBe("短編集.json");
    expect(of("a/b:c")).toBe("a／b：c.json");
    expect(of("短編集", ["短編集.json"])).toBe("短編集_2.json");
    for (const title of ["", "...", "CON", ".隠れる", "あ".repeat(400)]) expect(of(title)).toBe(`${MAGAZINE}.json`);
  });
});

test("まだ手元に無い記事の数：よその記事は数えず、本人か分からない記事は数える", () => {
  const items = [{ id: "a", own: true }, { id: "b", own: false }, { id: "c" }, { id: "d", own: true }];
  expect(missingNoteArticles(items, new Set(["a"]))).toBe(2);
});

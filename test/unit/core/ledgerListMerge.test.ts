import { describe, expect, test } from "vitest";
import { isNoteMagazineText } from "../../../src/core/ledgerListMerge";
import { stableText } from "../../../src/core/jsonCompare";
import { decideSettingsConflict, isSettingsJsonPath } from "../../../src/core/settingsConflictRule";

/**
 * 投稿の記録・note の記事の一覧・マガジンの並びを、2台が別々に書き足したときの合わせ方（設計書5.5.18）。
 *
 * 前は「どちらを残しますか」と訊き、選ばなかった側で取り込んだ記事の番号・公開日時・並びが消えた。
 * 投稿の記録で推測を通すと、もう公開した話を新しい話として出させてしまうので、**言い切れないものは
 * 決めない**ことも同じ重さで見る。
 */
type Json = Record<string, unknown>;
const BOOK = "書庫/note_sample/";
const POSTING = `${BOOK}設定/投稿状態.json`;
const ARTICLES = `${BOOK}設定/note記事一覧.json`;
const MAGAZINE = `${BOOK}マガジン/短編集.json`;
const fileText = (value: Json): string => `${JSON.stringify(value, null, 2)}\n`;

function settle(path: string, base: Json | undefined, ours: Json, theirs: Json, extra: { baseUnreadable?: boolean } = {}) {
  const decided = decideSettingsConflict({
    path,
    ...(base ? { base: fileText(base) } : {}),
    ...extra,
    ours: fileText(ours),
    theirs: fileText(theirs),
  });
  const value =
    decided.side === "merged" ? (JSON.parse(decided.text) as Json) : decided.side === "ours" ? ours : decided.side === "theirs" ? theirs : undefined;
  return { side: decided.side, reason: decided.reason, value };
}
/** どちらの機械で合わせても、同じ中身になる（履歴と投稿の並びは問わない） */
function bothWays(path: string, base: Json | undefined, one: Json, two: Json): Json {
  const a = settle(path, base, one, two);
  const b = settle(path, base, two, one);
  expect(a.side, a.reason).not.toBe("conflict");
  const sorted = (value: Json | undefined): unknown =>
    Object.fromEntries(
      Object.entries(value ?? {}).map(([key, item]) => [
        key,
        Array.isArray(item) && path === POSTING ? item.map(stableText).sort() : item,
      ])
    );
  expect(sorted(b.value)).toEqual(sorted(a.value));
  // 合わせた結果を、もう一度どちらと合わせても書き直さない（記録が2台の間を行き来しない）
  expect(settle(path, one, a.value!, one).value).toEqual(a.value);
  return a.value!;
}
/** 訊く。どちら向きでも同じ */
function asks(path: string, base: Json | undefined, one: Json, two: Json): string {
  const a = settle(path, base, one, two);
  expect(a.side).toBe("conflict");
  expect(settle(path, base, two, one).side).toBe("conflict");
  expect(a.reason).not.toBe("");
  return a.reason;
}

const AT = (day: number): string => `2026-12-${String(day).padStart(2, "0")}T09:00:00.000Z`;
const post = (name: string, id: string, extra: Json = {}): Json => ({
  episodePath: `記事/${name}.md`,
  site: "note",
  postedAt: AT(1),
  siteEpisodeId: id,
  ...extra,
});
const ledger = (posts: Json[], extra: Json = {}): Json => ({
  schemaVersion: "1",
  sites: [{ site: "note", newEpisodeUrl: "https://note.com/notes/new" }],
  siteProfiles: [],
  posts,
  rankings: [],
  readerStats: [],
  ...extra,
});
const ids = (value: Json, list: string): unknown[] =>
  (value[list] as Json[]).map((item) => item.siteEpisodeId ?? item.id);

describe("投稿の記録", () => {
  const base = ledger([post("春の雨", "n111")]);

  test("2台で別々の記事を取り込んだら、両方の番号と日時が残る", () => {
    const merged = bothWays(
      POSTING,
      base,
      ledger([post("春の雨", "n111"), post("夏の庭", "n222", { postedAt: AT(2) })]),
      ledger([post("春の雨", "n111"), post("秋の窓", "n333", { postedAt: AT(3) })])
    );
    expect(ids(merged, "posts").sort()).toEqual(["n111", "n222", "n333"]);
    expect(merged.posts).toContainEqual(post("秋の窓", "n333", { postedAt: AT(3) }));
  });

  test("分かれる前の版が無くても（2台が別々に作った）、足し合わせる", () => {
    expect(ids(bothWays(POSTING, undefined, ledger([post("夏の庭", "n222")]), ledger([post("秋の窓", "n333")])), "posts").sort())
      .toEqual(["n222", "n333"]);
  });

  test("片側で外した記録は、黙って戻さない", () => {
    const merged = bothWays(POSTING, base, ledger([]), ledger([post("春の雨", "n111"), post("夏の庭", "n222")]));
    expect(ids(merged, "posts")).toEqual(["n222"]);
  });

  test("同じ話に、片側で番号・片側で本文の印が入ったら、両方の欄が残る", () => {
    const bare = { episodePath: "夏の庭.txt", site: "narou", postedAt: AT(1) };
    const merged = bothWays(
      POSTING,
      ledger([bare]),
      ledger([{ ...bare, siteEpisodeId: "3" }]),
      ledger([{ ...bare, bodyHash: `v3:${"a".repeat(64)}` }])
    );
    expect(merged.posts).toEqual([{ ...bare, siteEpisodeId: "3", bodyHash: `v3:${"a".repeat(64)}` }]);
  });

  test("サイトの違う同じ話は、別の件として見る", () => {
    const one = { episodePath: "夏の庭.txt", site: "narou", postedAt: AT(1) };
    const merged = bothWays(POSTING, ledger([]), ledger([one]), ledger([{ ...one, site: "kakuyomu" }]));
    expect(merged.posts).toHaveLength(2);
  });

  test("合本の話は話数で呼ぶので、両側が記録を足していれば訊く", () => {
    const one = { episodePath: "全話.txt", site: "narou", postedAt: AT(1) };
    asks(POSTING, ledger([]), ledger([{ ...one, chapter: 1 }]), ledger([{ ...one, chapter: 2 }]));
    asks(POSTING, ledger([]), ledger([{ ...one, order: 1 }]), ledger([{ ...one, order: 2 }]));
  });

  test.each<[string, Json | undefined, Json, Json]>([
    ["同じ話の番号が両側で違う", ledger([]), ledger([post("春の雨", "n111")]), ledger([post("春の雨", "n999")])],
    ["同じ話の投稿した日時が両側で違う", undefined, ledger([post("春の雨", "n111")]), ledger([post("春の雨", "n111", { postedAt: AT(5) })])],
    ["片側で外し、片側で書き換えた", base, ledger([]), ledger([post("春の雨", "n111", { postRef: "abc" })])],
    ["作者の書いたメモが両側で違う", ledger([]), ledger([], { siteProfiles: [{ site: "note", note: "甲" }] }), ledger([], { siteProfiles: [{ site: "note", note: "乙" }] })],
    ["知らない欄が両側で違う", ledger([]), ledger([], { future: 1 }), ledger([], { future: 2 })],
    ["同じ話の記録が2件ある", base, ledger([post("春の雨", "n111"), post("春の雨", "n222")]), ledger([post("秋の窓", "n333")])],
    ["両側とも新しい形で書かれている", base, { ...ledger([post("夏の庭", "n222")]), schemaVersion: "2" }, { ...ledger([post("秋の窓", "n333")]), schemaVersion: "2" }],
    ["片側だけ新しい形で書かれている", base, ledger([post("夏の庭", "n222")]), { ...ledger([post("秋の窓", "n333")]), schemaVersion: "2" }],
  ])("%sときは、決めずに訊く", (_, before, one, two) => {
    asks(POSTING, before, one, two);
  });

  test("使い始める前の分の印どうしなら、日時の違いは訊かない（導入した時刻でしかない）", () => {
    const old = (day: number) => ({ episodePath: "春.txt", site: "narou", postedAt: AT(day), importedBaseline: true });
    expect(bothWays(POSTING, undefined, ledger([old(4)]), ledger([old(2)])).posts).toEqual([old(2)]);
    // 片側が実際の投稿なら、混ぜない
    expect(
      bothWays(POSTING, undefined, ledger([{ ...old(4), siteEpisodeId: "1" }]), ledger([{ episodePath: "春.txt", site: "narou", postedAt: AT(2) }])).posts
    ).toEqual([{ episodePath: "春.txt", site: "narou", postedAt: AT(2), siteEpisodeId: "1" }]);
    // 番号が違えば、どちらが正しいか言えない
    asks(POSTING, undefined, ledger([{ ...old(4), siteEpisodeId: "1" }]), ledger([{ ...old(2), siteEpisodeId: "2" }]));
  });

  describe("話の差し込み・入れ替えで、同じファイル名が別の話を指すとき", () => {
    const narou = (name: string, day: number, extra: Json = {}): Json => ({ episodePath: `${name}.txt`, site: "narou", postedAt: AT(day), ...extra });
    const start = ledger([narou("001", 1), narou("002", 2), narou("003", 3)]);

    test.each<[string, Json, Json]>([
      ["第2話の前へ差し込み、もう片方が第3話の番号を受け取った", ledger([narou("001", 1), narou("003", 2), narou("004", 3)]), ledger([narou("001", 1), narou("002", 2), narou("003", 3, { siteEpisodeId: "3" })])],
      ["第2話の前へ差し込み、もう片方が第5話を投稿した", ledger([narou("001", 1), narou("003", 2), narou("004", 3)]), ledger([...(start.posts as Json[]), narou("005", 5)])],
      ["第2話と第3話を入れ替え、もう片方が出し直しを記録した", ledger([narou("001", 1), narou("002", 3), narou("003", 2)]), ledger(start.posts as Json[], { revisions: [{ episodePath: "003.txt", site: "narou", revisedAt: AT(6) }] })],
      ["下書きの第4話の前へ差し込んで第3話の番号を受け取り、もう片方が第4話を投稿した", ledger([narou("001", 1), narou("002", 2), narou("003", 3, { siteEpisodeId: "3" })]), ledger([...(start.posts as Json[]), narou("004", 4)])],
      ["両方がそれぞれ次の話を投稿した", ledger([...(start.posts as Json[]), narou("004", 4)]), ledger([...(start.posts as Json[]), narou("005", 5)])],
    ])("%sら、番号や日時を別の話に付けずに訊く", (_, one, two) => {
      asks(POSTING, start, one, two);
    });

    test("日時がどれも同じ「使い始める前の分」でも、差し込みに気づく", () => {
      const old = (name: string, extra: Json = {}) => narou(name, 1, { importedBaseline: true, ...extra });
      asks(POSTING, ledger([old("001"), old("002"), old("003")]), ledger([old("001"), old("003"), old("004")]), ledger([old("001"), old("002"), old("003", { siteEpisodeId: "3" })]));
    });

    test("もう片方が記録を変えていなければ、付け替えたほうをそのまま採る", () => {
      const shifted = ledger([narou("001", 1), narou("003", 2), narou("004", 3)]);
      const merged = bothWays(POSTING, start, shifted, { ...start, rankings: [{ site: "narou", recordedAt: AT(7), board: "日間", rank: 3 }] });
      expect(merged.posts).toEqual(shifted.posts);
      expect(merged.rankings).toHaveLength(1);
    });

    test("両方がまったく同じ記録を足していれば、訊かない", () => {
      const both = ledger([...(start.posts as Json[]), narou("004", 4)]);
      expect(bothWays(POSTING, start, both, { ...both, rankings: [{ site: "narou", recordedAt: AT(7), board: "日間", rank: 3 }] }).posts).toEqual(both.posts);
    });

    test("消して同じ名前で作り直した記事に、もう片側の出し直しの記録を付けない", () => {
      asks(
        POSTING,
        ledger([post("春の雨", "n111")]),
        ledger([post("春の雨", "n222", { postedAt: AT(5) })]),
        ledger([post("春の雨", "n111")], { revisions: [{ episodePath: "記事/春の雨.md", site: "note", revisedAt: AT(6) }] })
      );
    });

    test("日付や題で呼ぶ note の記事の名前の変更は、ずれないので合わせる", () => {
      const merged = bothWays(
        POSTING,
        ledger([post("2026-12-01_春の雨", "n111")]),
        ledger([post("2026-12-01_春の長雨", "n111")]),
        ledger([post("2026-12-01_春の雨", "n111"), post("2026-12-02_夏の庭", "n222")])
      );
      expect((merged.posts as Json[]).map((item) => item.episodePath).sort()).toEqual(["記事/2026-12-01_春の長雨.md", "記事/2026-12-02_夏の庭.md"]);
    });
  });

  const SITES = Object.entries({ narou: "syosetu.com", kakuyomu: "kakuyomu.jp", note: "note.com" }).map(
    ([site, domain]) => ({ site, newEpisodeUrl: `https://${domain}/new` })
  );
  const answered = (sites: string[], day = 1, registered = SITES) => ({
    sites: registered,
    ...(sites.length > 0 ? { nothingPostedYet: { answeredAt: AT(day), sites } } : {}),
  });

  test("外した投稿先の「まだ1話も出していない」は、もう片側が答え直していても戻さない（外している間に公開しうる）", () => {
    const without = SITES.filter((entry) => entry.site !== "narou");
    const merged = bothWays(
      POSTING,
      ledger([], answered(["kakuyomu", "narou"])),
      ledger([], answered(["kakuyomu"], 1, without)),
      ledger([], answered(["kakuyomu", "narou"], 5))
    );
    expect(merged.nothingPostedYet).toEqual({ answeredAt: AT(5), sites: ["kakuyomu"] });
    // 片側が答え、もう片側が投稿先から外した
    expect(
      bothWays(POSTING, ledger([], answered([])), ledger([], answered(["narou"])), ledger([], answered([], 1, without)))
    ).not.toHaveProperty("nothingPostedYet");
  });

  test("片側が投稿して覚えが消え、もう片側が別のサイトを答えたら、答えた分だけが残る", () => {
    const merged = bothWays(
      POSTING,
      ledger([], answered(["narou"])),
      ledger([{ episodePath: "001.txt", site: "narou", postedAt: AT(2) }], answered([])),
      ledger([], answered(["kakuyomu", "narou"], 3))
    );
    expect(merged.nothingPostedYet).toEqual({ answeredAt: AT(3), sites: ["kakuyomu"] });
  });

  test("片側の「まだ1話も出していない」より、もう片側の投稿の記録が勝つ", () => {
    const merged = bothWays(POSTING, ledger([], answered([])), ledger([], answered(["kakuyomu", "note"])), ledger([post("春の雨", "n111")], answered([])));
    expect(merged.nothingPostedYet).toEqual({ answeredAt: AT(1), sites: ["kakuyomu"] });
    expect(bothWays(POSTING, ledger([]), ledger([], answered(["note"])), ledger([post("春の雨", "n111")]))).not.toHaveProperty("nothingPostedYet");
  });

  test("足すだけの履歴は両方残し、同じ画面を両方で読んだ分は1件にする", () => {
    const rank = (day: number, rank: number) => ({ site: "narou", recordedAt: AT(day), board: "日間", rank });
    const merged = bothWays(
      POSTING,
      ledger([], { rankings: [rank(1, 9)] }),
      ledger([], { rankings: [rank(1, 9), rank(2, 5), rank(3, 3)] }),
      ledger([], { rankings: [rank(1, 9), rank(2, 5), rank(4, 2)] })
    );
    expect((merged.rankings as Json[]).map((item) => item.rank).sort()).toEqual([2, 3, 5, 9]);
  });

  test("サイトから届いた事柄は、欄ごとに新しいほう", () => {
    const facts = (extra: Json) => ledger([], { siteFacts: [{ site: "kakuyomu", ...extra }] });
    const merged = bothWays(
      POSTING,
      facts({ tags: ["海"], tagsAt: AT(1), completion: "ongoing", completionAt: AT(1) }),
      facts({ tags: ["海", "灯台"], tagsAt: AT(2), completion: "ongoing", completionAt: AT(1) }),
      facts({ tags: ["山"], tagsAt: AT(3), completion: "completed", completionAt: AT(2) })
    );
    expect(merged.siteFacts).toEqual([
      { site: "kakuyomu", tags: ["山"], tagsAt: AT(3), completion: "completed", completionAt: AT(2) },
    ]);
  });

  test("値と、それを読んだ時刻は、同じ側から採る（古い値に新しい時刻を付けない）", () => {
    const facts = (tag: string, day: number) => ledger([], { siteFacts: [{ site: "kakuyomu", tags: [tag], tagsAt: AT(day) }] });
    expect(bothWays(POSTING, facts("海", 1), facts("山", 2), facts("海", 3)).siteFacts).toEqual([
      { site: "kakuyomu", tags: ["海"], tagsAt: AT(3) },
    ]);
  });

  test("分かれる前の版が在るのに読めなければ、和を取らずに訊く", () => {
    expect(settle(POSTING, undefined, ledger([post("夏の庭", "n222")]), ledger([]), { baseUnreadable: true }).side).toBe("conflict");
  });
});

/** note の番号の形（頭の1字と英数字12桁） */
const N = ["", "1", "2", "3", "4", "5"].map((digit) => `n${digit.repeat(12)}`);
const M = ["", "1", "2"].map((digit) => `m${digit.repeat(12)}`);

describe("note の記事の一覧", () => {
  const article = (id: string, day: number, extra: Json = {}): Json => ({ id, title: `題${id}`, readAt: AT(day), ...extra });
  const list = (articles: Json[], extra: Json = {}): Json => ({ schemaVersion: "1", account: "sample", articles, ...extra });

  test("別々に取り込んだ記事は、公開日時・扉絵ごと両方残る。並びは新しく読んだ側を主にする", () => {
    const base = list([article(N[1], 1)]);
    const merged = bothWays(
      ARTICLES,
      base,
      list([article(N[2], 2, { publishedAt: AT(2), cover: "https://a" }), article(N[1], 1)]),
      list([article(N[3], 3, { publishedAt: AT(3) }), article(N[1], 1)])
    );
    expect(ids(merged, "articles").sort()).toEqual([N[1], N[2], N[3]]);
    expect(ids(merged, "articles").at(-1)).toBe(N[1]);
    expect(merged.articles).toContainEqual(article(N[2], 2, { publishedAt: AT(2), cover: "https://a" }));
  });

  test("同じ記事は欄ごとに新しいほう。読めなかった題（空の字）で消さない", () => {
    const merged = bothWays(
      ARTICLES,
      list([article(N[1], 1)]),
      list([article(N[1], 2, { title: "新しい題", cover: "https://a" })]),
      list([article(N[1], 3, { title: "", publishedAt: AT(1) })])
    );
    expect(merged.articles).toEqual([
      { id: N[1], title: "新しい題", readAt: AT(3), cover: "https://a", publishedAt: AT(1) },
    ]);
  });

  test("エクスポートから入れた下書きの場所は、両方の分が残り、同じ番号は新しく読んだ側", () => {
    const draft = (id: string, day: number, name: string): Json => ({ id, path: `記事/下書き/${name}.md`, readAt: AT(day) });
    const merged = bothWays(
      ARTICLES,
      list([]),
      list([], { drafts: [draft(N[1], 1, "a"), draft(N[2], 1, "b")] }),
      list([], { drafts: [draft(N[1], 2, "c"), draft(N[3], 2, "d")] })
    );
    expect(ids(merged, "drafts").sort()).toEqual([N[1], N[2], N[3]]);
    expect(merged.drafts).toContainEqual(draft(N[1], 2, "c"));
  });

  test("保存した画像の組は、両方の分が残る。同じアドレスの道は新しく読んだ側", () => {
    const pair = (url: string, src: string): Json => ({ url: `https://${url}`, src: `画像/${src}` });
    const merged = bothWays(
      ARTICLES,
      list([article(N[1], 1, { images: [pair("a", "1.png")] })]),
      list([article(N[1], 2, { images: [pair("a", "1.png"), pair("b", "2.png"), pair("c", "古い.png")] })]),
      list([article(N[1], 3, { images: [pair("a", "1.png"), pair("c", "3.png")] })])
    );
    expect((merged.articles as Json[])[0].images).toEqual([pair("a", "1.png"), pair("b", "2.png"), pair("c", "3.png")]);
  });

  test("2台が同じ記事の画像を別々に保存しても、訊かない（読んだ時刻が同じでも、どちらで合わせても同じ）", () => {
    const merged = bothWays(
      ARTICLES,
      list([article(N[1], 1)]),
      list([article(N[1], 1, { images: [{ url: "https://a", src: "画像/1.png" }] })]),
      list([article(N[1], 1, { images: [{ url: "https://a", src: "画像/2.png" }, { url: "https://b", src: "画像/3.png" }] })])
    );
    expect((merged.articles as Json[])[0].images).toEqual([
      { url: "https://a", src: "画像/1.png" },
      { url: "https://b", src: "画像/3.png" },
    ]);
  });

  test("アカウントが違えば混ぜない", () => {
    asks(ARTICLES, undefined, list([article(N[1], 1)]), list([article(N[2], 1)], { account: "other" }));
  });
});

describe("マガジンの並び", () => {
  const item = (id: string, extra: Json = {}): Json => ({ kind: "note", id, title: `題${id}`, ...extra });
  const magazine = (day: number, items: Json[], extra: Json = {}): Json => ({
    schemaVersion: "1",
    id: M[1],
    title: "短編集",
    readAt: AT(day),
    items,
    ...extra,
  });

  test("`設定/` の外に在っても、機械の決まりで見る", () => {
    expect(isSettingsJsonPath(MAGAZINE)).toBe(true);
    expect(isSettingsJsonPath("書庫/作品/マガジン/メモ.txt")).toBe(false);
    expect(isSettingsJsonPath("書庫/.aiwriter/マガジン/短編集.json")).toBe(false);
  });

  test("途中まで読んだ並びどうしを、隣の順を保って足し合わせる", () => {
    const merged = bothWays(
      MAGAZINE,
      magazine(1, [item(N[1]), item(N[2])]),
      magazine(2, [item(N[1]), item(N[5]), item(N[2])], { total: 5 }),
      magazine(3, [item(N[1]), item(N[2]), item(N[3])], { total: 6 })
    );
    expect(ids(merged, "items")).toEqual([N[1], N[5], N[2], N[3]]);
    expect(merged).toMatchObject({ total: 6, readAt: AT(3) });
  });

  test("並びだけが違えば、新しく読んだ側の順にする", () => {
    const merged = bothWays(MAGAZINE, undefined, magazine(3, [item(N[2]), item(N[1])]), magazine(2, [item(N[1]), item(N[2])]));
    expect(ids(merged, "items")).toEqual([N[2], N[1]]);
  });

  test("このバージョンの知らない項目（小説の話など）も落とさない", () => {
    const novel = { kind: "episode", path: "../長編/001.txt" };
    const merged = bothWays(MAGAZINE, magazine(1, [item(N[1])]), magazine(1, [item(N[1]), novel]), magazine(2, [item(N[1]), item(N[2])]));
    expect(merged.items).toContainEqual(novel);
    expect(merged.items).toHaveLength(3);
  });

  test("作者が別の用で置いた JSON は、並びとして扱わない", () => {
    expect(isNoteMagazineText(fileText(magazine(1, [item(N[1])])))).toBe(true);
    expect(isNoteMagazineText(fileText({ title: "同人誌の割り付け", updatedAt: AT(1) }))).toBe(false);
    expect(isNoteMagazineText("[1]")).toBe(false);
  });

  test("同じ題の別のマガジンは混ぜない", () => {
    asks(MAGAZINE, undefined, magazine(1, [item(N[1])]), magazine(1, [item(N[2])], { id: M[2] }));
  });
});

/**
 * 1台ぶんの操作を総当たりで組み合わせる。決めたなら：向きを替えても同じ・両側で足した記録が全部在る・
 * 出していないと言える所が、どちらの側よりも増えない（二重公開へ倒れない）。
 */
describe("投稿の記録：操作の組み合わせの総当たり", () => {
  const SITES = [
    { site: "narou", newEpisodeUrl: "https://syosetu.com/new" },
    { site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/new" },
  ];
  const NAMES = ["", "春", "夏", "秋", "冬", "朝", "夜"];
  const ep = (n: number, extra: Json = {}): Json => ({ episodePath: `${NAMES[n]}.txt`, site: "narou", postedAt: AT(n), ...extra });
  const start = ledger([ep(1), ep(2), ep(3, { importedBaseline: true })], {
    sites: SITES,
    nothingPostedYet: { answeredAt: AT(1), sites: ["kakuyomu"] },
  });
  const posts = (value: Json, change: (list: Json[]) => Json[]): Json => ({ ...value, posts: change(value.posts as Json[]) });
  type Op = (value: Json, who: number) => Json;
  const OPS: Record<string, Op> = {
    何もしない: (value) => value,
    次の話を投稿: (value, who) => posts(value, (list) => [...list, ep(4, { postedAt: AT(10 + who) })]),
    先の話を投稿: (value, who) => posts(value, (list) => [...list, ep(5 + who)]),
    カクヨムへ投稿: (value, who) => {
      const { nothingPostedYet: _done, ...rest } = posts(value, (list) => [...list, ep(1, { site: "kakuyomu", postedAt: AT(12 + who) })]);
      return rest;
    },
    番号を受け取る: (value) => posts(value, (list) => list.map((one) => (one.episodePath === "秋.txt" ? { ...one, siteEpisodeId: "33" } : one))),
    名前を変える: (value, who) =>
      posts(value, (list) => list.map((one) => (one.episodePath === "夏.txt" ? { ...one, episodePath: `夏の${who}.txt` } : one))),
    記録を外す: (value) => posts(value, (list) => list.filter((one) => one.episodePath !== "夏.txt")),
    投稿先を外す: (value) => {
      const { nothingPostedYet: _gone, ...rest } = value;
      return { ...rest, sites: [SITES[0]] };
    },
    答え直す: (value, who) => ({ ...value, nothingPostedYet: { answeredAt: AT(15 + who), sites: ["kakuyomu"] } }),
  };
  const names = Object.keys(OPS);
  const said = (value: Json): string[] => ((value.nothingPostedYet as Json | undefined)?.sites as string[] | undefined) ?? [];
  const keys = (value: Json): string[] => (value.posts as Json[]).map((one) => `${String(one.site)} ${String(one.episodePath)}`);

  test("2つずつの操作を、両側で全部組み合わせる", { timeout: 180_000 }, () => {
    let settled = 0;
    for (const a1 of names) for (const a2 of names) for (const b1 of names) for (const b2 of names) {
      const one = OPS[a2](OPS[a1](start, 0), 0);
      const two = OPS[b2](OPS[b1](start, 1), 1);
      // 同じ話を1台で2度投稿した形は、製品では起きない
      if (new Set(keys(one)).size < keys(one).length || new Set(keys(two)).size < keys(two).length) continue;
      const label = `${a1}→${a2}／${b1}→${b2}`;
      const left = settle(POSTING, start, one, two);
      const right = settle(POSTING, start, two, one);
      expect(left.side === "conflict", label).toBe(right.side === "conflict");
      if (left.side === "conflict") continue;
      settled++;
      const shape = (value: Json): unknown => ({ ...value, posts: (value.posts as unknown[]).map(stableText).sort() });
      expect(shape(left.value!), label).toEqual(shape(right.value!));
      const merged = new Set(keys(left.value!));
      const before = new Set(keys(start));
      for (const key of [...keys(one), ...keys(two)]) if (!before.has(key)) expect(merged.has(key), `${label}：${key}`).toBe(true);
      const registered = (left.value!.sites as Json[]).map((entry) => entry.site);
      for (const site of said(left.value!)) {
        expect(said(one).includes(site) && said(two).includes(site), label).toBe(true);
        expect(registered.includes(site) && !keys(left.value!).some((key) => key.startsWith(`${site} `)), label).toBe(true);
      }
    }
    // 訊くばかりになっていない
    expect(settled).toBeGreaterThan(1000);
  });
});

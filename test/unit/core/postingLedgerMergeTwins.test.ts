/**
 * 公開済みの話が、訊かずに「まだ」に見える・番号が別の話に付く形（モバイル版の総当たりで見つかった。2026-12-26。設計書5.5.18）。
 *
 * 5話のうち、第2〜4話（乙・丙・丁）がひな形だけの同じ中身。こちらは第3話の丙を公開した。
 * あちらは、第2話の前へ1話差し込み、別の話を1つ消した。前後で話の数も同じ名前の中身もそろうが、いまの第3話は乙で、丙は第4話。
 */
import { describe, expect, test } from "vitest";
import { mergePostingLedgers } from "../../../src/core/postingLedgerMerge";
import { postingDoubt } from "../../../src/core/postingDoubt";
import { isPosted, parsePostingLedger } from "../../../src/models/posting";

const TEMPLATE = "# 題\n\n登場人物を書く所です。\n\n出来事を書く所です。ここに書き始めてください。\n終わりの一文を書く所です。\n";
const own = (name: string) => [1, 2, 3, 4, 5].map((n) => `${name}の${n}行目の文。`).join("\n");
const body = (name: string) => (["乙", "丙", "丁"].includes(name) ? TEMPLATE : own(name));
const file = (n: number) => `本文/第${n}話.txt`;
const tree = (names: string[]) => new Map(names.map((name, at) => [file(at + 1), body(name)]));
const ledger = (posts: object[]) => JSON.stringify({ schemaVersion: "1", sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1177354054/episodes/new" }], posts });
const post = (n: number, id: string) => ({ episodePath: file(n), site: "kakuyomu", postedAt: "2026-12-20T00:00:00.000Z", siteEpisodeId: id });

const BEFORE = ["甲", "乙", "丙", "丁", "戊"];
const CASES = [
  { name: "済みの印なし。あちらは第2話の前へ差し込み → 5番め（丁）を消す", done: false },
  { name: "済みの印なし。あちらは第4話（丁）を消す → 第2話の前へ差し込み", done: false },
  { name: "甲は公開済み。あちらは第2話の前へ差し込み → 5番め（丁）を消す", done: true },
  { name: "甲は公開済み。あちらは第4話（丁）を消す → 第2話の前へ差し込み", done: true },
];
async function merged(done: boolean) {
  const after = ["甲", "差し込み", "乙", "丙", "戊"];
  const before = done ? [post(1, "111")] : [];
  const [from, to] = [tree(BEFORE), tree(after)];
  const text = await mergePostingLedgers(
    { path: "設定/投稿状態.json", base: ledger(before), ours: ledger([...before, post(3, "333")]), theirs: ledger(before) },
    { base: from, ours: from, theirs: to, merged: to, read: async (oid) => oid }
  );
  return parsePostingLedger(JSON.parse(text!));
}
const places = BEFORE.map((_, at) => ({ path: file(at + 1), chapter: at + 1, collected: false }));

describe.each(CASES)("$name", ({ done }) => {
  test("公開した丙（いまは第4話）は、済みに見えるか、次に出すときに訊く", async () => {
    const book = await merged(done);
    const target = { episodePath: file(4) };
    expect(isPosted(book, target, "kakuyomu") || postingDoubt(book, target, "kakuyomu", places) !== "none").toBe(true);
  });
  test("丙の番号 333 は、いまの第3話（乙）に付かない", async () => {
    expect((await merged(done)).posts.find((one) => one.episodePath === file(3))?.siteEpisodeId).not.toBe("333");
  });
});

describe("ふつうの回は変わらない", () => {
  test("中身の違う話の印は、別の所の下書きを書いただけの回では、そのまま残る", async () => {
    const [from, to] = [tree(BEFORE), new Map([...tree(BEFORE), [file(2), own("書いた乙")]])];
    const text = await mergePostingLedgers(
      { path: "設定/投稿状態.json", base: ledger([]), ours: ledger([post(1, "111")]), theirs: ledger([]) },
      { base: from, ours: from, theirs: to, merged: to, read: async (oid) => oid }
    );
    expect(JSON.parse(text!).posts).toEqual([post(1, "111")]);
  });
});

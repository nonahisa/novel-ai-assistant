import { describe, expect, test } from "vitest";
import { postingDoubt } from "../../../src/core/postingDoubt";
import { mergePostingLedgers, needsStoryMerge, type PostingTrees } from "../../../src/core/postingLedgerMerge";
import { isPosted, parsePostingLedger } from "../../../src/models/posting";

/**
 * 話数で呼ぶ作品の投稿の記録を、2台の話の並びが違っても合わせる（設計書5.5.18）。**総当たり**で、
 * 印と番号が本当に出した話に付いたままかを見る。答え合わせは、話そのものの名札（ファイル名ではない）でする
 */
const PATH = "設定/投稿状態.json";
const SITE = "kakuyomu";
const file = (n: number): string => `本文/第${n}話.txt`;
const NAMES = ["甲", "乙", "丙", "丁"];
type Post = { episodePath: string; site: string; postedAt: string; answeredAlone?: boolean; siteEpisodeId?: string; bodyHash?: string };
const ledger = (posts: Post[]): string =>
  JSON.stringify({ schemaVersion: "1", sites: [{ site: SITE, newEpisodeUrl: "https://kakuyomu.jp/my/works/1177354054/episodes/new" }], posts });

/** 話そのものに付く番号と指紋。別の話に付いて残っていないかを見る */
const about = (name: string) => {
  const id = [...name].map((one) => (one.codePointAt(0) ?? 0).toString(16).padStart(4, "0")).join("");
  return { siteEpisodeId: id, bodyHash: `v3:${id.padEnd(64, "0").slice(0, 64)}` };
};

/** 話の名札と、直した印（どちらの PC で何回直したか） */
type Story = { name: string; edit: string };
interface Side { stories: Story[]; posts: Post[]; published: Set<string> }
type Kind = "post" | "insert" | "swap" | "remove" | "edit";
type Op = { kind: Kind; at: number };

function run(side: Side, op: Op, who: string, day: number): Side | undefined {
  const story = side.stories[op.at];
  if (!story) return undefined;
  const next: Side = { stories: side.stories.map((one) => ({ ...one })), posts: side.posts.map((one) => ({ ...one })), published: new Set(side.published) };
  const numberOf = (one: Post): number => Number(/\d+/.exec(one.episodePath)?.[0]);
  const shift = (to: (n: number) => number): void => next.posts.forEach((one) => (one.episodePath = file(to(numberOf(one)))));
  switch (op.kind) {
    case "post":
      if (next.posts.some((one) => one.episodePath === file(op.at + 1))) return undefined;
      next.posts.push({ episodePath: file(op.at + 1), site: SITE, postedAt: `2026-12-${day}T00:00:00.000Z`, ...about(story.name) });
      next.published.add(story.name);
      break;
    case "insert":
      next.stories.splice(op.at, 0, { name: `${who}${day}新`, edit: "" });
      shift((n) => (n > op.at ? n + 1 : n));
      break;
    case "swap": {
      const after = next.stories[op.at + 1];
      if (!after) return undefined;
      [next.stories[op.at], next.stories[op.at + 1]] = [after, next.stories[op.at] as Story];
      shift((n) => (n === op.at + 1 ? n + 1 : n === op.at + 2 ? n - 1 : n));
      break;
    }
    case "remove":
      next.stories.splice(op.at, 1);
      next.posts = next.posts.filter((one) => numberOf(one) !== op.at + 1);
      shift((n) => (n > op.at + 1 ? n - 1 : n));
      break;
    case "edit":
      (next.stories[op.at] as Story).edit += who;
  }
  return next;
}

/** 話の中身。直すと1行だけ替わる。`alike`：ひな形だけの話・`near`：ひな形に2行だけ足した話 */
type Look = "" | "alike" | "near";
const TEMPLATE = "# 題\n\n登場人物を書く所です。\n\n出来事を書く所です。ここに書き始めてください。\n終わりの一文を書く所です。\n";
const bodyOf = ({ name, edit }: Story, look: Look): string =>
  look !== "" && ["乙", "丙"].includes(name)
    ? `${TEMPLATE}${look === "near" ? `${name}だけの一行。\n${name}だけのもう一行。\n` : ""}${edit === "" ? "" : `書き足し${name}${edit}`}`
    : [1, 2, 3, 4, 5].map((n) => `${name}の${n}行目に書いてある文。${n === 3 ? `直し${edit}` : ""}`).join("\n");
const treeOf = (stories: readonly Story[], look: Look): Map<string, string> =>
  new Map(stories.map((story, at) => [file(at + 1), bodyOf(story, look)]));

/**
 * git の合わせ方：片側だけが変えた話はその側、両方が違えば作者が選ぶ（`choice`）。
 * 名前の抜けは詰めない（片側だけが話を消すと、番号が飛ぶことがある）
 */
function mergeTree(base: ReadonlyMap<string, string>, ours: ReadonlyMap<string, string>, theirs: ReadonlyMap<string, string>, choice: "ours" | "theirs"): Map<string, string> {
  const out = new Map<string, string>();
  for (const path of [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].sort()) {
    const [b, o, t] = [base.get(path), ours.get(path), theirs.get(path)];
    const picked = o === t || t === b ? o : o === b ? t : choice === "ours" ? o : t;
    if (picked !== undefined) out.set(path, picked);
  }
  return out;
}

interface Found { checked: number; merged: number; undecided: number; silent: string[]; attached: string[]; numbers: string[]; wrongMark: string[] }

/** `ourOps`・`theirOps`：それぞれの PC で続けてする操作 */
async function sweep(input: { gaps: string[][]; ours: [Kind[], number]; theirs: [Kind[], number]; look?: Look }): Promise<Found> {
  const look = input.look ?? "";
  const found: Found = { checked: 0, merged: 0, undecided: 0, silent: [], attached: [], numbers: [], wrongMark: [] };
  const sides = (from: Side, [kinds, depth]: [Kind[], number], who: string, day: number): Array<[string, Side]> => {
    let layer: Array<[string, Side]> = [["", from]];
    const out = [...layer];
    for (let step = 0; step < depth; step++) {
      layer = layer.flatMap(([label, side]) =>
        kinds.flatMap((kind) =>
          side.stories.flatMap((_, at) => {
            const next = run(side, { kind, at }, who, day + step);
            return next ? [[`${label}→${kind}${at + 1}`, next] as [string, Side]] : [];
          })
        )
      );
      out.push(...layer);
    }
    return out;
  };
  for (const gap of input.gaps) {
    const base: Side = {
      stories: NAMES.map((name) => ({ name, edit: "" })),
      posts: gap.map((name) => ({ episodePath: file(NAMES.indexOf(name) + 1), site: SITE, postedAt: `2026-11-0${NAMES.indexOf(name) + 1}T00:00:00.000Z`, ...about(name) })),
      published: new Set(gap),
    };
    const before = treeOf(base.stories, look);
    const theirSides = sides(base, input.theirs, "あ", 20);
    for (const [ourName, ours] of sides(base, input.ours, "こ", 10)) {
      const mine = treeOf(ours.stories, look);
      for (const [theirName, theirs] of theirSides) {
        const other = treeOf(theirs.stories, look);
        const texts = { path: PATH, base: ledger(base.posts), ours: ledger(ours.posts), theirs: ledger(theirs.posts) };
        found.checked++;
        if (!needsStoryMerge(texts, { base: before, ours: mine, theirs: other })) continue;
        // 同じ中身の下書きは名札を見分けられないので、その中身を持つ話の名札を全部持つ
        const namesOf = new Map<string, Set<string>>();
        for (const story of [...ours.stories, ...theirs.stories, ...base.stories]) {
          const body = bodyOf(story, look);
          namesOf.set(body, (namesOf.get(body) ?? new Set()).add(story.name));
        }
        const results = (["ours", "theirs"] as const).map((choice) => ({ choice, tree: mergeTree(before, mine, other, choice) }));
        const same = stableTree(results[0].tree) === stableTree(results[1].tree);
        for (const { choice, tree } of same ? results.slice(0, 1) : results) {
          found.merged++;
          const trees: PostingTrees = { base: before, ours: mine, theirs: other, merged: tree, read: async (oid) => oid };
          const text = await mergePostingLedgers(texts, trees);
          if (text === undefined) { found.undecided++; continue; }
          const book = parsePostingLedger(JSON.parse(text));
          const label = `済み${gap.join("")}｜こちら${ourName}｜もう1台${theirName}｜${same ? "食い違い無し" : choice}`;
          const places = [...tree.keys()].map((path) => ({ path, chapter: Number(/\d+/.exec(path)?.[0]), collected: false })).sort((a, b) => a.chapter - b.chapter);
          // 投稿したあとで話ごと消した物は、どちらの記録にも残っていない（合わせようが無い）
          const recorded = new Set([...ours.posts, ...theirs.posts].map((one) => one.siteEpisodeId));
          const published = new Set([...ours.published, ...theirs.published].filter((name) => recorded.has(about(name).siteEpisodeId)));
          const markedNames = new Set(book.posts.map((one) => one.siteEpisodeId));
          const edited = `${ourName}${theirName}`.includes("edit");
          for (const { path } of places) {
            const names = [...(namesOf.get(tree.get(path) ?? "") ?? [])];
            const name = names[0] ?? "？";
            const mark = book.posts.find((one) => one.episodePath === path);
            if (mark?.siteEpisodeId !== undefined && !names.some((one) => about(one).siteEpisodeId === mark.siteEpisodeId && about(one).bodyHash === mark.bodyHash)) found.attached.push(`${label}｜${name}`);
            // 同じ話のファイルが2つ残った回（直した物と元の物）は、片方に印があればよい
            const elsewhere = markedNames.has(about(name).siteEpisodeId);
            if (names.length > 0 && names.every((one) => published.has(one)) && !elsewhere && !mark && !isPosted(book, path, SITE) && postingDoubt(book, { episodePath: path }, SITE, places) === "none") found.silent.push(`${label}｜${name}`);
            // 同じ話が2つの名前で残った回（2台が別々にずらした）は、どちらの物か決めないので比べない
            const once = [...tree.values()].filter((one) => one === tree.get(path)).length === 1;
            if (look !== "" || edited || !same || !once) continue;
            // 話が動いただけで、食い違いも無い回は、印が本当に出した話とちょうど同じ・番号も残る
            const cancelled = !ours.published.has(name) || !theirs.published.has(name);
            if (published.has(name) && mark?.siteEpisodeId === undefined && cancelled) found.numbers.push(`${label}｜${name}`);
            if (!published.has(name) && mark) found.wrongMark.push(`${label}｜${name}`);
          }
        }
      }
    }
  }
  return found;
}
const stableTree = (tree: ReadonlyMap<string, string>): string => JSON.stringify([...tree].sort());
const summary = (found: Found) => ({
  undecided: found.undecided,
  silent: [found.silent.length, found.silent.slice(0, 4)],
  attached: [found.attached.length, found.attached.slice(0, 4)],
  numbers: [found.numbers.length, found.numbers.slice(0, 4)],
  wrongMark: [found.wrongMark.length, found.wrongMark.slice(0, 4)],
});
const CLEAN = { undecided: 0, silent: [0, []], attached: [0, []], numbers: [0, []], wrongMark: [0, []] };
const GAPS = [[], ["甲"], ["甲", "乙"], ["甲", "丙"], ["甲", "乙", "丙"]];
const EVERY: Kind[] = ["post", "insert", "swap", "remove", "edit"];

describe("総当たり：公開済みの話を訊かずに新しい話として出さない・番号を別の話に付けない", () => {
  test("2台がどちらも、投稿・差し込み・入れ替え・削除・直しを1回ずつ", async () => {
    const found = await sweep({ gaps: GAPS, ours: [EVERY, 1], theirs: [EVERY, 1] });
    expect(found.merged).toBeGreaterThan(500);
    expect(summary(found)).toEqual(CLEAN);
  }, 180_000);
  test("もう1台が2回動かし、こちらが投稿した", async () => {
    const found = await sweep({ gaps: GAPS, ours: [["post"], 2], theirs: [EVERY, 2] });
    expect(found.merged).toBeGreaterThan(5_000);
    expect(summary(found)).toEqual(CLEAN);
  }, 180_000);
  test("こちらが2回動かし、もう1台が投稿した", async () => {
    const found = await sweep({ gaps: GAPS, ours: [EVERY, 2], theirs: [["post"], 2] });
    expect(found.merged).toBeGreaterThan(5_000);
    expect(summary(found)).toEqual(CLEAN);
  }, 180_000);
  test("2台とも2回ずつ動かした", async () => {
    const found = await sweep({ gaps: [["甲", "乙"], ["甲", "丙"]], ours: [EVERY, 2], theirs: [EVERY, 2] });
    expect(summary(found)).toEqual(CLEAN);
  }, 300_000);
  test("同じ中身の下書き・ひな形がほとんどの話が並んでいる", async () => {
    for (const look of ["alike", "near"] as const) {
      const found = await sweep({ gaps: GAPS, ours: [EVERY, 1], theirs: [EVERY, 2], look });
      expect([look, summary(found)]).toEqual([look, CLEAN]);
    }
  }, 300_000);
});

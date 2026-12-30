import { describe, expect, test } from "vitest";
import { postingDoubt } from "../../../src/core/postingDoubt";
import { mergePostingLedgers, needsStoryMerge, type PostingTrees } from "../../../src/core/postingLedgerMerge";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";
import { isPosted, parsePostingLedger } from "../../../src/models/posting";

/**
 * 話数で呼ぶ作品の投稿の記録を、2台の話の並びが違っても合わせる（設計書5.5.18）。**総当たり**で、
 * 印と番号が本当に出した話に付いたままかを見る。答え合わせは、話そのものの名札（ファイル名ではない）でする
 */
const PATH = "設定/投稿状態.json";
const SITE = "kakuyomu";
const file = (n: number): string => `本文/第${n}話.txt`;
const NAMES = ["甲", "乙", "丙", "丁"];
type Post = { importedBaseline?: boolean; episodePath: string; site: string; postedAt: string; answeredAlone?: boolean; siteEpisodeId?: string; bodyHash?: string };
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

/**
 * 話の中身。直すと1行だけ替わる。`alike`：ひな形だけの話・`near`：ひな形に2行だけ足した話・
 * `most`：直すと5行のうち4行が別の文になる・`every`：直すと全部の行が少しずつ変わる・`single`：1段落だけの話
 */
type Look = "" | "alike" | "near" | "most" | "every" | "single";
const HEAVY: readonly Look[] = ["most", "every", "single"];
const heavyBody = ({ name, edit }: Story, look: Look): string => {
  const line = (n: number): string => `${name}の${n}番目の出来事を、${name}${n}の口から聞いた${edit !== "" && look !== "most" ? edit : ""}。`;
  if (look === "most" && edit !== "") return [line(1), ...[2, 3, 4, 5].map((n) => `${name}${edit}の${n}番目をまるごと書き直して、${name}${edit}${n}の話にした。`)].join("\n");
  return [1, 2, 3, 4, 5].map(line).join(look === "single" ? "" : "\n");
};
const TEMPLATE = "# 題\n\n登場人物を書く所です。\n\n出来事を書く所です。ここに書き始めてください。\n終わりの一文を書く所です。\n";
const bodyOf = ({ name, edit }: Story, look: Look): string =>
  HEAVY.includes(look) ? heavyBody({ name, edit }, look) : look !== "" && ["乙", "丙"].includes(name)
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

interface Found { checked: number; merged: number; undecided: number; silent: string[]; attached: string[]; numbers: string[]; wrongMark: string[]; worse: string[] }

/** `ourOps`・`theirOps`：それぞれの PC で続けてする操作 */
async function sweep(input: { gaps: string[][]; ours: [Kind[], number]; theirs: [Kind[], number]; look?: Look; bulk?: boolean }): Promise<Found> {
  const look = input.look ?? "";
  const found: Found = { checked: 0, merged: 0, undecided: 0, silent: [], attached: [], numbers: [], wrongMark: [], worse: [] };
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
      // `bulk`：使い始めに「ここまで出した」と答えて、まとめて付けた印（日時が同じで、番号が無い）
      posts: gap.map((name) => ({
        episodePath: file(NAMES.indexOf(name) + 1),
        site: SITE,
        postedAt: `2026-11-0${input.bulk ? 1 : NAMES.indexOf(name) + 1}T00:00:00.000Z`,
        ...(input.bulk ? { importedBaseline: true } : about(name)),
      })),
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
        // 素通りした回は、今までの決まり（片側だけが変えたらその側）の結果で答え合わせをする
        const needed = needsStoryMerge(texts, { base: before, ours: mine, theirs: other });
        const plain = (): string | undefined => {
          if (texts.theirs === texts.base) return texts.ours;
          if (texts.ours === texts.base) return texts.theirs;
          const decided = decideSettingsConflict(texts);
          return decided.side === "conflict" ? undefined : decided.side === "merged" ? decided.text : texts[decided.side];
        };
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
          const text = needed ? await mergePostingLedgers(texts, trees) : plain();
          if (text === undefined) { found.undecided++; continue; }
          const book = parsePostingLedger(JSON.parse(text));
          const label = `済み${gap.join("")}｜こちら${ourName}｜もう1台${theirName}｜${same ? "食い違い無し" : choice}`;
          const places = [...tree.keys()].map((path) => ({ path, chapter: Number(/\d+/.exec(path)?.[0]), collected: false })).sort((a, b) => a.chapter - b.chapter);
          // 投稿と直しだけなら、並びは動いていない。今までの決まりが決められる回は、結果もそれと同じ（印も番号も減らず、弱くならない）
          const asBefore = plain();
          // （ひな形ばかりの話は、入れ替えて直した物と見分けられないので比べない）
          if (look !== "alike" && look !== "near" && !/insert|swap|remove/.test(ourName + theirName) && asBefore !== undefined) {
            const marksIn = (posts: readonly object[]): string => JSON.stringify(posts.map((one) => JSON.stringify(Object.entries(one).sort())).sort());
            if (marksIn(book.posts) !== marksIn(parsePostingLedger(JSON.parse(asBefore)).posts)) found.worse.push(label);
          }
          // 投稿したあとで話ごと消した物は、どちらの記録にも残っていない（合わせようが無い）
          const recorded = new Set([ours, theirs].flatMap((side) => side.posts.map((one) => side.stories[Number(/\d+/.exec(one.episodePath)?.[0]) - 1]?.name)));
          const published = new Set([...ours.published, ...theirs.published].filter((name) => recorded.has(name)));
          const markedNames = new Set(book.posts.flatMap((one) => [...(namesOf.get(tree.get(one.episodePath) ?? "") ?? [])]));
          const edited = `${ourName}${theirName}`.includes("edit");
          for (const { path } of places) {
            const names = [...(namesOf.get(tree.get(path) ?? "") ?? [])];
            const name = names[0] ?? "？";
            const mark = book.posts.find((one) => one.episodePath === path);
            if (mark?.siteEpisodeId !== undefined && !names.some((one) => about(one).siteEpisodeId === mark.siteEpisodeId && about(one).bodyHash === mark.bodyHash)) found.attached.push(`${label}｜${name}`);
            // 同じ話のファイルが2つ残った回（直した物と元の物）は、片方に印があればよい
            const elsewhere = markedNames.has(name);
            if (names.length > 0 && names.every((one) => published.has(one)) && !elsewhere && !mark && !isPosted(book, path, SITE) && postingDoubt(book, { episodePath: path }, SITE, places) === "none") found.silent.push(`${label}｜${name}`);
            // 同じ話が2つの名前で残った回（2台が別々にずらした）は、どちらの物か決めないので比べない
            const once = [...tree.values()].filter((one) => one === tree.get(path)).length === 1;
            if (look !== "" || edited || !same || !once) continue;
            // 話が動いただけで、食い違いも無い回は、印が本当に出した話とちょうど同じ・番号も残る
            const cancelled = !ours.published.has(name) || !theirs.published.has(name);
            if (!input.bulk && published.has(name) && mark?.siteEpisodeId === undefined && cancelled) found.numbers.push(`${label}｜${name}`);
            if (!published.has(name) && mark && !(input.bulk && mark.answeredAlone)) found.wrongMark.push(`${label}｜${name}`);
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
  worse: [found.worse.length, found.worse.slice(0, 4)],
});
const CLEAN = { undecided: 0, silent: [0, []], attached: [0, []], numbers: [0, []], wrongMark: [0, []], worse: [0, []] };
const GAPS = [[], ["甲"], ["甲", "乙"], ["甲", "丙"], ["甲", "乙", "丙"]];
const EVERY: Kind[] = ["post", "insert", "swap", "remove", "edit"];

/** 話の並びを直に書いて、1つの形だけを見る。中身は1行に1つの文 */
const text = (name: string, edit = ""): string => [1, 2, 3, 4, 5].map((n) => `${name}の${n}行目に書いてある文。${n === 3 ? edit : ""}`).join("\n");
const post = (path: string, day: number, extra: Partial<Post> = {}): Post => ({ episodePath: path, site: SITE, postedAt: `2026-12-0${day}T00:00:00.000Z`, ...extra });
async function merge(input: {
  base?: [Record<string, string>, Post[]];
  ours: [Record<string, string>, Post[]];
  theirs: [Record<string, string>, Post[]];
  merged: Record<string, string>;
  read?: (oid: string) => Promise<string>;
}): Promise<Post[]> {
  const tree = (files: Record<string, string>) => new Map(Object.entries(files));
  const texts = { path: PATH, ...(input.base ? { base: ledger(input.base[1]) } : {}), ours: ledger(input.ours[1]), theirs: ledger(input.theirs[1]) };
  const trees = { base: tree(input.base?.[0] ?? {}), ours: tree(input.ours[0]), theirs: tree(input.theirs[0]) };
  expect(needsStoryMerge(texts, trees)).toBe(true);
  const merged = await mergePostingLedgers(texts, { ...trees, merged: tree(input.merged), read: input.read ?? (async (oid) => oid) });
  return (JSON.parse(merged ?? "{}") as { posts: Post[] }).posts;
}

describe("1つずつの形", () => {
  const four = { [file(1)]: text("甲"), [file(2)]: text("乙"), [file(3)]: text("丙"), [file(4)]: text("丁") };
  test("末尾の話の前へ差し込み、その末尾の話も直した：番号を、差し込んだ話に付けない", async () => {
    const there = { ...four, [file(4)]: text("新"), [file(5)]: text("丁", "直した。") };
    const posts = await merge({ base: [four, []], ours: [four, [post(file(4), 4, about("丁"))]], theirs: [there, []], merged: there });
    expect(posts.every((one) => one.siteEpisodeId === undefined && one.answeredAlone)).toBe(true);
  });
  test("もう片方がその話を大きく書き直しただけなら、番号は残る", async () => {
    const there = { ...four, [file(3)]: `丙の1行目に書いてある文。\n丙の2行目に書いてある文。\nまるで違う文にした。\nここも違う文にした。\nさらに違う文。` };
    const posts = await merge({ base: [four, []], ours: [four, [post(file(3), 3, about("丙"))]], theirs: [there, []], merged: there });
    expect(posts).toEqual([post(file(3), 3, about("丙"))]);
  });
  const heavy = `丁の1行目に書いてある文。\n丁の2行目に書いてある文。\n丁の4行目に書いてある文。\nここは違う文にした。`;
  const six = { ...four, [file(5)]: text("戊"), [file(6)]: text("己") };
  test.each<[string, Record<string, string>, Record<string, string>]>([
    ["直す前の写しを「旧稿」の名前で残して、元の話を直した", four, { ...four, [file(4)]: heavy, "本文/丁の旧稿.txt": text("丁") }],
    ["直す前の写しを「コピー」の名前で残して、元の話を直した", four, { ...four, [file(4)]: heavy, "本文/第4話 - コピー.txt": text("丁") }],
    ["直していない話の写しを足した", four, { ...four, "本文/第4話 - コピー.txt": text("丁") }],
    ["その話を直し、後ろの話の名前を変えた", six, { ...four, [file(4)]: heavy, "本文/第5話_題.txt": text("戊"), [file(6)]: text("己") }],
    ["その話を直し、後ろの話を消した", six, { ...four, [file(4)]: heavy, [file(6)]: text("己") }],
    ["その話を直し、後ろの2話を入れ替えた", six, { ...four, [file(4)]: heavy, [file(5)]: text("己"), [file(6)]: text("戊") }],
    ["その話を直し、後ろへ差し込んだ", six, { ...four, [file(4)]: heavy, [file(5)]: text("新"), [file(6)]: text("戊"), [file(7)]: text("己") }],
  ])("もう1台が、%s：番号も印の強さも、出した話に残る", async (_, base, there) => {
    const before = [post(file(1), 1, about("甲")), post(file(3), 3, about("丙"))];
    const mark = post(file(4), 4, about("丁"));
    expect(await merge({ base: [base, before], ours: [base, [...before, mark]], theirs: [there, before], merged: there })).toEqual([...before, mark]);
  });
  test.each(["本文/丁の旧稿.txt", "本文/第4話_旧.txt", "本文/第4話 - コピー.txt"])("直す前の写し（%s）を残して、元の話を全部書き直した：印を写しへ移さず、次に訊く", async (copy) => {
    const there = { ...four, [file(4)]: text("まるで違う話"), [copy]: text("丁") };
    const posts = await merge({ base: [four, []], ours: [four, [post(file(4), 4, about("丁"))]], theirs: [there, []], merged: there });
    expect(posts).toEqual([post(file(4), 4, { answeredAlone: true })]);
  });
  test("1文だけの話を1字直しただけなら、印は残る", async () => {
    const short = { ...four, [file(4)]: "猫がいた。" };
    const there = { ...four, [file(4)]: "猫が居た。" };
    const posts = await merge({ base: [short, []], ours: [short, [post(file(4), 4, about("丁"))]], theirs: [there, []], merged: there });
    expect(posts).toHaveLength(1);
  });
  test("話の中身を読めなければ、分からないまま合わせずに止める", async () => {
    const there = { [file(1)]: text("甲"), [file(2)]: text("新"), [file(3)]: text("乙"), [file(4)]: text("丙"), [file(5)]: text("丁") };
    await expect(
      merge({ base: [four, []], ours: [four, [post(file(4), 4, about("丁"))]], theirs: [there, []], merged: there, read: async () => Promise.reject(new Error("時間切れ")) })
    ).rejects.toThrow("時間切れ");
  });
  test("話数の無い名前から話数の名前へ変えた話も追う", async () => {
    const base = { "本文/幕間.txt": text("幕間"), [file(1)]: text("甲") };
    const there = { [file(1)]: text("甲"), [file(2)]: text("幕間") };
    const posts = await merge({ base: [base, []], ours: [base, [post("本文/幕間.txt", 3, about("幕"))]], theirs: [there, []], merged: there });
    expect(posts).toEqual([post(file(2), 3, about("幕"))]);
  });
  test("合本：2台とも別の話を書き足しても、番号も指紋も残る。間へ差し込まれた話の番号は、別の話に残さない", async () => {
    const book = (...parts: Array<[string, string]>): string =>
      parts.map(([name, edit], at) => `------------------------- エピソード${at + 1}開始 -------------------------\n【エピソードタイトル】\n第${at + 1}話\n\n【本文】\n${text(name, edit)}\n`).join("\n");
    const all = "全話.txt";
    const part = (chapter: number, name: string, day: number): Post => ({ ...post(all, day, about(name)), chapter }) as Post;
    const before = [part(1, "甲", 1), part(2, "乙", 2)];
    const input = (theirs: string, merged: string) => ({
      base: [{ [all]: book(["甲", ""], ["乙", ""], ["丙", ""]) }, before] as [Record<string, string>, Post[]],
      ours: [{ [all]: book(["甲", "直した。"], ["乙", ""], ["丙", ""]) }, [...before, part(3, "丙", 3)]] as [Record<string, string>, Post[]],
      theirs: [{ [all]: theirs }, before] as [Record<string, string>, Post[]],
      merged: { [all]: merged },
    });
    const kept = await merge(input(book(["甲", ""], ["乙", "直した。"], ["丙", ""]), book(["甲", "直した。"], ["乙", "直した。"], ["丙", ""])));
    expect(kept).toEqual([part(1, "甲", 1), part(2, "乙", 2), part(3, "丙", 3)]);
    const shifted = await merge(input(book(["甲", ""], ["乙", ""], ["新", ""], ["丙", ""]), book(["甲", "直した。"], ["乙", ""], ["新", ""], ["丙", ""])));
    expect(shifted.find((one) => (one as { chapter?: number }).chapter === 3)?.siteEpisodeId).toBeUndefined();
    // 出した話を、もう1台が大きく直しただけ
    const heavy = book(["甲", ""], ["乙", ""], ["丙", ""]).replace(/丙の[2-5]行目に書いてある文。/gu, "まるで違う文に書き直した。");
    expect(await merge(input(heavy, heavy.replace("甲の3行目に書いてある文。", "甲の3行目に書いてある文。直した。")))).toEqual([part(1, "甲", 1), part(2, "乙", 2), part(3, "丙", 3)]);
  });
});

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
  // ノートPCの全件で300秒を越えた（2026-12-30）
  test("2台とも2回ずつ動かした", async () => {
    const found = await sweep({ gaps: [["甲", "乙"], ["甲", "丙"]], ours: [EVERY, 2], theirs: [EVERY, 2] });
    expect(summary(found)).toEqual(CLEAN);
  }, 600_000);
  test("もう1台が3回動かし、こちらが投稿した（両方を直して入れ替えた形が入る）", async () => {
    const found = await sweep({ gaps: [["甲", "乙"], ["甲", "丙"]], ours: [["post", "edit"], 1], theirs: [["insert", "swap", "edit", "remove"], 3] });
    expect(found.merged).toBeGreaterThan(5_000);
    expect(summary(found)).toEqual(CLEAN);
  }, 300_000);
  test("まとめて付けた印（日時が同じ・番号なし）", async () => {
    const found = await sweep({ gaps: GAPS, ours: [EVERY, 1], theirs: [EVERY, 2], bulk: true });
    expect(summary(found)).toEqual(CLEAN);
  }, 300_000);
  test("同じ中身の下書き・ひな形がほとんどの話が並んでいる", async () => {
    for (const look of ["alike", "near"] as const) {
      const found = await sweep({ gaps: GAPS, ours: [EVERY, 1], theirs: [EVERY, 2], look });
      expect([look, summary(found)]).toEqual([look, CLEAN]);
    }
  }, 300_000);
  test.each(HEAVY)("話を大きく直した（%s）：投稿と直しだけなら番号は減らない・並びが動けば別の話に付かない", async (look) => {
    const calm = await sweep({ gaps: GAPS, ours: [["post", "edit"], 2], theirs: [["post", "edit"], 2], look });
    expect(calm.merged).toBeGreaterThan(5_000);
    expect(summary(calm)).toEqual(CLEAN);
    const moved = await sweep({ gaps: [["甲", "乙"], ["甲", "丙"]], ours: [["post"], 2], theirs: [EVERY, 3], look });
    expect(summary(moved)).toEqual(CLEAN);
  }, 600_000);
});

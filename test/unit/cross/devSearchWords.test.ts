import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { docWindows, formatResult, listFiles } from "../../../scripts/devSearch/lib.mjs";
import { queryGrams, rankByWords } from "../../../scripts/devSearch/words.mjs";
import { OWN, PRODUCTS, parseArgs, selectRepos } from "../../../scripts/devSearch/repos.mjs";
import { removeTempFolder } from "../support/tempFolder";

describe("言葉の一致：問いの切り方", () => {
  it("漢字とカタカナは2〜3字の組、英数字は語のまま。句読点と字の種類の境はまたがない", () => {
    const g = [...queryGrams("誤字脱字を Ollama、テスト").keys()];
    expect(g).toEqual(expect.arrayContaining(["誤字", "字脱", "脱字", "誤字脱", "字脱字", "ollama", "テス", "テスト"]));
    expect(g).not.toContain("ol");
    expect(g.some((x) => x.includes("字を"))).toBe(false);
  });

  it("全角の英字と大文字をそろえ、1字の漢字は送り仮名と合わせる", () => {
    expect([...queryGrams("ＰＤＦ を消す").keys()]).toEqual(["pdf", "消す"]);
  });

  it("長い語の組が、組の数だけ何倍にも数えられない", () => {
    const total = (q: string) => [...queryGrams(q).values()].reduce((a: number, b) => a + (b as number), 0);
    expect(total("パソコン")).toBeLessThan(total("名前") * 5);
  });
});

describe("言葉の一致：並べ方", () => {
  const doc = [
    "# 書",
    "## 目次",
    "- 組織の抽出",
    "## 組織の抽出",
    "名前が空の組織は捨てる。",
    "## 人物の抽出",
    "名前と読みを取り出す。",
    "## 配布",
    "VSIX を作る。",
  ].join("\n");
  const windows = docWindows("docs/x.md", doc);

  it("言い回しが違っても字の組で当たり、当たらない節と目次の節は出さない", () => {
    const top = rankByWords(windows, "組織名の取り出しかた");
    expect(top[0].hp).toBe("書 > 組織の抽出");
    expect(top.map((t: { hp: string }) => t.hp)).not.toContain("書 > 目次");
    expect(top.map((t: { hp: string }) => t.hp)).not.toContain("書 > 配布");
  });

  it("めずらしい言葉のほうが、どこにでも出る言葉より効く", () => {
    expect(rankByWords(windows, "名前 VSIX")[0].hp).toBe("書 > 配布");
  });

  it("1つも当たらなければ空", () => {
    expect(rankByWords(windows, "zzz")).toEqual([]);
    expect(rankByWords(windows, "、。")).toEqual([]);
  });

  it("製品をまたいだときは、同じ道と見出しでも製品ごとに1行で、名前が付く", () => {
    const both = ["a", "b"].flatMap((repo) => windows.map((w: object) => ({ ...w, repo })));
    const top = rankByWords(both, "VSIX");
    expect(top.map((t: { repo: string }) => t.repo).sort()).toEqual(["a", "b"]);
    expect(formatResult(top[0])).toMatch(/^［[ab]］docs\/x\.md:8-9｜書 > 配布｜/);
  });
});

describe("探す範囲の選び方", () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "devsearch-"));
    const put = (p: string, text = "## 見出し\n更新の仕組み\n") => {
      mkdirSync(join(home, p, ".."), { recursive: true });
      writeFileSync(join(home, p), text);
    };
    for (const p of [
      `${OWN}/docs/a.md`,
      `${OWN}/docs/記録の目次.md`,
      `${OWN}/docs/下書き/b.md`,
      `${OWN}/src/c.ts`,
      "novel-post-helper/docs/深い/d.md",
      "novel-post-helper/docs/深い/下書き/e.md",
      "novel-post-helper/docs/node_modules/f.md",
      "novel-post-helper/.claude/skills/s/SKILL.md",
      "novel-post-helper/.claude/worktrees/w/docs/g.md",
      "novel-post-helper/CLAUDE.md",
      "novel-post-helper/src/h.ts",
    ]) put(p);
  });
  afterAll(() => removeTempFolder(home));

  it("下書き・node_modules・ワークツリー・記録の目次を除き、ほかの製品ではコードを探さない", () => {
    expect(listFiles(join(home, OWN))).toEqual(["docs/a.md", "src/c.ts"]);
    expect(listFiles(join(home, "novel-post-helper"), { src: false })).toEqual([
      ".claude/skills/s/SKILL.md",
      "CLAUDE.md",
      "docs/深い/d.md",
    ]);
  });

  it("指定なしは自分だけ、--repo は名前でも絶対の道でも1つ、--all は在る製品だけ", () => {
    const own = join(home, OWN);
    const names = (o: { repos: { name: string }[] }) => o.repos.map((r) => r.name);
    expect(names(selectRepos({}, own))).toEqual([OWN]);
    expect(selectRepos({ repo: "novel-post-helper" }, own).repos[0]).toMatchObject({ name: "novel-post-helper", src: false });
    expect(names(selectRepos({ repo: join(home, "novel-post-helper") }, own))).toEqual(["novel-post-helper"]);
    const all = selectRepos({ all: true }, own);
    expect(names(all)).toEqual([OWN, "novel-post-helper"]);
    expect(all.missing).toHaveLength(PRODUCTS.length - 2);
    expect(selectRepos({ repo: "無い" }, own, home).repos).toEqual([]);
  });

  it("引数：--repo の値は問いに混ざらず、知らない指定と組み合わせの誤りは断る", () => {
    expect(parseArgs(["--repo", "x", "問い", "続き"])).toMatchObject({ repo: "x", query: "問い 続き", error: null });
    expect(parseArgs(["--all", "--rebuild"])).toMatchObject({ all: true, rebuild: true, query: "" });
    expect(parseArgs(["--rebuild の使い方"])).toMatchObject({ rebuild: false, query: "--rebuild の使い方" });
    expect(parseArgs(["--repo"]).error).toBeTruthy();
    expect(parseArgs(["--foo", "x"]).error).toContain("--foo");
    expect(parseArgs(["--all", "--repo", "x", "q"]).error).toBeTruthy();
  });

  it("ロックが使用中なら待たずに言葉の一致で答え、ロックにも製品のフォルダーにも触らない", () => {
    // TEMP と LOCALAPPDATA を一時の場所へ向ける。本物のロックと索引に触らないため
    const temp = join(home, "temp");
    const local = join(home, "local");
    const lock = join(temp, "novelai-ollama.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner.txt"), "別の測り\n");
    const index = join(local, "novelai-dev-rag", "novel-post-helper");
    mkdirSync(index, { recursive: true });
    writeFileSync(join(index, "index.json"), JSON.stringify({ model: "bge-m3:latest", dim: 1, windows: [] }));
    writeFileSync(join(index, "vectors.f32"), "");
    const repo = join(home, "novel-post-helper");
    const before = readdirSync(repo).sort();
    const t0 = Date.now();
    const out = execFileSync(process.execPath, [resolve("scripts/devSearch/search.mjs"), "--repo", repo, "更新の仕組み"], {
      encoding: "utf8",
      env: { ...process.env, TEMP: temp, LOCALAPPDATA: local },
    });
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(out.split("\n")[0]).toBe("言葉の一致で探しました（意味の検索は〈ロック使用中：別の測り〉で使えません）");
    expect(out).toContain("docs/深い/d.md:1-");
    expect(existsSync(join(lock, "owner.txt"))).toBe(true);
    expect(readdirSync(repo).sort()).toEqual(before);
  }, 30_000);

  it("ロックが空いていれば意味で探し、変わった窓だけ埋め直す。Ollama に届かなければ言葉の一致へ替え、どちらもロックを返す", () => {
    const temp = join(home, "temp2");
    const local = join(home, "local2");
    mkdirSync(temp);
    const repo = join(home, "novel-post-helper");
    // 本物の Ollama は呼ばない。文の字から決まるベクトルを返す偽の fetch を先に読み込ませる
    const fake = join(home, "fake.mjs");
    writeFileSync(fake, [
      "globalThis.fetch = async (_url, o) => {",
      "  if (process.env.DEVSEARCH_TEST_DOWN) throw new Error('down');",
      "  const vec = (t) => { const v = new Array(32).fill(0.01); for (const c of t) v[c.codePointAt(0) % 32]++; return v; };",
      "  return { ok: true, json: async () => ({ embeddings: JSON.parse(o.body).input.map(vec) }) };",
      "};",
    ].join("\n"));
    const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
      const out = execFileSync(process.execPath, ["--import", pathToFileURL(fake).href, resolve("scripts/devSearch/search.mjs"), "--repo", repo, ...args], {
        encoding: "utf8",
        env: { ...process.env, TEMP: temp, LOCALAPPDATA: local, ...extra },
      });
      expect(readdirSync(temp)).toEqual([]);
      return out;
    };
    expect(run(["--rebuild"])).toContain("索引を作りました：窓 3・");
    expect(run(["更新の仕組み"])).not.toContain("言葉の一致");
    writeFileSync(join(repo, "CLAUDE.md"), "## 替えた見出し\n替えた文\n");
    expect(run(["替えた文"]).split("\n")[0]).toBe("窓 3・埋め直し 1");
    const down = run(["替えた文"], { DEVSEARCH_TEST_DOWN: "1" });
    expect(down).toMatch(/^言葉の一致で探しました（意味の検索は〈Ollama に届きません/);
    expect(down).toContain("CLAUDE.md:1-2｜替えた見出し");
  }, 60_000);
});

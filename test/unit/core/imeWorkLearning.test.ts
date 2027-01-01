import { describe, expect, test } from "vitest";
import { checkLearningRepo, learningWorkUid, readWorkLearning, supportsWorkLearning } from "../../../src/core/imeWorkLearning";
import { isLearningPath, learningPathOf } from "../../../src/core/imeWorkLearningPaths";
import { isIgnoredSyncPath } from "../../../src/core/driveSyncPlan";
import { shouldSkip } from "../../../src/core/libraryMerge";

/**
 * 学習した文字変換の同期の守り（設計書5.5.23。T0057）。作品・番号・合言葉は全部作り物。
 * モバイル版の `test/learningShare.test.ts` と同じ場面を見る
 */
const DEV = "0123456789abcdef";
const copy = (body: string[], head = `#novel-ime-sync 2 dev=${DEV} from=0 to=1 lines=${body.length}`) =>
  new TextEncoder().encode([head, ...body, `#end dev=${DEV} to=1`, ""].join("\n"));

describe("学習の記録の置き場", () => {
  test("書庫の中の作品でも見分ける。辞書の書き出しや似た名前は別のもの", () => {
    for (const yes of [".aiwriter/ime/a.jsonl", "作品B/.aiwriter/ime/a.jsonl", "作品B\\.aiwriter\\ime\\a.jsonl"]) expect(isLearningPath(yes)).toBe(true);
    for (const no of [".aiwriter/exports/ime/novel-ime.tsv", ".aiwriter/ime.json", "ime/a.jsonl", "本文/第1話.txt"]) expect(isLearningPath(no)).toBe(false);
  });
  test("道は、端末の番号の形が正しいときだけ作る", () => {
    expect(learningPathOf("作品B/", DEV)).toBe(`作品B/.aiwriter/ime/${DEV}.jsonl`);
    for (const bad of ["", "../../本文/第1話", "0123", "zzzzzzzzzz"]) expect(learningPathOf("", bad)).toBeUndefined();
  });
  test("Google ドライブと、書庫へまとめる写しには入れない", () => {
    expect(isIgnoredSyncPath(`.aiwriter/ime/${DEV}.jsonl`, [])).toBe(true);
    expect(isIgnoredSyncPath(".aiwriter/config.json", [])).toBe(false);
    expect(shouldSkip(`.aiwriter/ime/${DEV}.jsonl`)).toBe(true);
    expect(shouldSkip(".aiwriter/config.json")).toBe(false);
  });
});

describe("エンジンが対応しているか", () => {
  const OLD = "使い方：novel-ime-core daemon | sync-out [--again] [--max <バイト>] | sync-in <ファイル> | sync-info";
  const NEW =
    "使い方：novel-ime-core daemon | sync-out [--again] [--max <バイト>] | sync-out --all [--day] [--file <先>] | " +
    "sync-out --work <作品の番号> [--file <先>] | sync-in [--work <作品の番号>] <ファイル> | sync-info";
  test("使い方の文に、作品ごとの書き出しと受け取りの両方が載っているときだけ", () => {
    expect(supportsWorkLearning(NEW)).toBe(true);
    expect(supportsWorkLearning(OLD)).toBe(false);
    expect(supportsWorkLearning("")).toBe(false);
    expect(supportsWorkLearning("sync-out --work <作品の番号> | sync-in <ファイル>")).toBe(false);
  });
});

describe("エンジンの写し", () => {
  test("書き終わった形だけを受ける。件数は中の行で数える", () => {
    expect(readWorkLearning(copy(['{"n":1}', '{"n":2}']))).toMatchObject({ device: DEV, lines: 2 });
    expect(readWorkLearning(copy([]))).toMatchObject({ lines: 0 });
  });
  test("前の形（頭の行が 1）・途中で切れた・端末の番号が違う写しは受けない", () => {
    expect(readWorkLearning(copy([], `#novel-ime-sync 1 dev=${DEV}`))).toEqual(expect.any(String));
    expect(readWorkLearning(copy([], "#novel-ime-sync 2 dev=../../x"))).toEqual(expect.any(String));
    expect(readWorkLearning(new TextEncoder().encode(`#novel-ime-sync 2 dev=${DEV}\n{"n":1}\n`))).toEqual(expect.any(String));
    expect(readWorkLearning(new TextEncoder().encode(`#novel-ime-sync 2 dev=${DEV}\n#end dev=fedcba98 to=1\n`))).toEqual(expect.any(String));
    expect(readWorkLearning(new Uint8Array([0x82, 0xa0, 0xff]))).toEqual(expect.any(String));
  });
});

describe("作品の番号", () => {
  test("config.json に在る番号だけ。無い・形が違う・試しの作品・壊れた設定では動かない", () => {
    expect(learningWorkUid('{"workUid":"c-1234567890"}')).toBe("c-1234567890");
    for (const text of ["{}", '{"workUid":"test-1234567890"}', '{"workUid":"a/b"}', "{壊れた", ""]) expect(learningWorkUid(text)).toBeUndefined();
  });
});

describe("送る前の確かめ", () => {
  const OK = { name: "novels", private: true, has_pages: false, fork: false, owner: { login: "me", type: "User" }, permissions: { admin: true } };
  const ask = async (repo: unknown, people: unknown = [{ login: "me" }], invited: unknown = [], status = 200, name = "novels") => {
    const urls: string[] = [];
    const caches: unknown[] = [];
    const answer = await checkLearningRepo("作り物", { owner: "me", repo: name }, (async (url: string, init?: RequestInit) => {
      urls.push(url);
      caches.push(init?.cache);
      const body = url.includes("/collaborators") ? people : url.includes("/invitations") ? invited : repo;
      return new Response(JSON.stringify(body), { status: url.endsWith(`/${name}`) ? 200 : status });
    }) as typeof fetch);
    return { answer, urls, caches };
  };

  test("非公開・持ち主が自分・ほかの人も招待も無いときだけ通す。古い答えを使わない", async () => {
    const { answer, urls, caches } = await ask(OK);
    expect(answer).toBe("private");
    expect(urls).toHaveLength(3);
    expect(new Set(caches)).toEqual(new Set(["no-store"]));
  });
  test.each([
    ["公開", { ...OK, private: false }, "public"],
    ["GitHub Pages", { ...OK, has_pages: true }, "public"],
    ["フォーク", { ...OK, fork: true }, "shared"],
    ["組織", { ...OK, owner: { login: "team", type: "Organization" } }, "shared"],
    ["持ち主が自分でない", { ...OK, permissions: { admin: false } }, "shared"],
    ["編集用の写し", { ...OK, name: "novel-20270101-editing" }, "editor_copy"],
    ["編集用の写し（2つ目）", { ...OK, name: "novel-20270101-editing-2" }, "editor_copy"],
    ["欄の足りない答え", { name: "novels" }, "unknown"],
    ["空の答え", null, "unknown"],
  ])("%s は通さない", async (_name, repo, expected) => {
    expect((await ask(repo)).answer).toBe(expected);
  });
  test("ほかの人・返事待ちの招待があれば通さない", async () => {
    expect((await ask(OK, [{ login: "me" }, { login: "friend" }])).answer).toBe("shared");
    expect((await ask(OK, undefined, [{ id: 1 }])).answer).toBe("shared");
  });
  test("一覧を訊けない・形が違う・通信できないときは「確かめられない」", async () => {
    expect((await ask(OK, [], [], 403)).answer).toBe("unknown");
    expect((await ask(OK, [])).answer).toBe("unknown");
    expect((await ask(OK, { message: "x" })).answer).toBe("unknown");
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await checkLearningRepo("作り物", { owner: "me", repo: "novels" }, down)).toBe("unknown");
  });
});

import { describe, expect, test } from "vitest";
import {
  listGithubRepositories,
  localRepositoryKeys,
  repositoryCloneUrl,
  repositoryKey,
  type RepoListFetch,
} from "../../../src/core/githubRepoList";

/** GitHub の一覧の作り物（設計書5.5.11.2） */
function repo(owner: string, name: string, extra: Record<string, unknown> = {}) {
  return { owner: { login: owner }, name, private: false, ...extra };
}

function pages(...bodies: unknown[]): {
  fetch: RepoListFetch;
  urls: string[];
  headers: Record<string, string>[];
} {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  let index = 0;
  return {
    urls,
    headers,
    fetch: async (url, init) => {
      urls.push(url);
      headers.push(init.headers);
      const body = bodies[index++] ?? [];
      return { status: 200, json: async () => body };
    },
  };
}

describe("listGithubRepositories", () => {
  test("自分のものと共同のものを最近送った順に引き、鍵は Authorization の頭にだけ置く", async () => {
    const source = pages([repo("nonahisa", "hoshi", { private: true }), repo("friend", "kumo")]);
    const result = await listGithubRepositories("tkn", source.fetch);
    expect(result).toEqual({
      ok: true,
      repos: [
        { owner: "nonahisa", name: "hoshi", private: true },
        { owner: "friend", name: "kumo", private: false },
      ],
    });
    expect(source.urls[0]).toContain("/user/repos?");
    expect(source.urls[0]).toContain("affiliation=owner,collaborator");
    expect(source.urls[0]).toContain("sort=pushed");
    expect(source.urls[0]).not.toContain("tkn");
    expect(source.headers[0].Authorization).toBe("Bearer tkn");
  });

  test("100件ちょうどなら次の頁を引き、3頁で止める", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo("o", `r${i}`));
    const source = pages(full, full, full, full);
    const result = await listGithubRepositories("t", source.fetch);
    expect(source.urls).toHaveLength(3);
    expect(result.ok && result.repos).toHaveLength(300);
  });

  test("`.` で始まる名前と、URL に組めない名前は並べない", async () => {
    const source = pages([
      repo("o", ".github"),
      repo("o", "a b"),
      repo("o/x", "c"),
      { name: "noOwner" },
      repo("o", "ok.name_1-2"),
    ]);
    const result = await listGithubRepositories("t", source.fetch);
    expect(result.ok && result.repos.map((r) => r.name)).toEqual(["ok.name_1-2"]);
  });

  test("200 以外・形の違う返事・通信の失敗は ok: false（理由は当てない）", async () => {
    const status: RepoListFetch = async () => ({ status: 401, json: async () => ({}) });
    expect(await listGithubRepositories("t", status)).toEqual({
      ok: false,
      detail: "GitHub の返事 401",
    });
    const shape: RepoListFetch = async () => ({ status: 200, json: async () => ({ message: "x" }) });
    expect((await listGithubRepositories("t", shape)).ok).toBe(false);
    const offline: RepoListFetch = async () => {
      throw new Error("fetch failed");
    };
    expect(await listGithubRepositories("t", offline)).toEqual({ ok: false, detail: "fetch failed" });
  });
});

describe("手元の作品と比べる鍵", () => {
  test("HTTPS・SSH・資格情報入りの origin も、一覧の行と同じ鍵になる", () => {
    const keys = localRepositoryKeys([
      "https://github.com/Nonahisa/Hoshi.git",
      "git@github.com:friend/kumo.git",
      "https://user:secret@github.com/nonahisa/shoko",
      undefined,
      "C:/not/a/url",
    ]);
    expect(keys.has(repositoryKey({ owner: "nonahisa", name: "hoshi", private: false }))).toBe(true);
    expect(keys.has(repositoryKey({ owner: "friend", name: "kumo", private: false }))).toBe(true);
    expect(keys.has(repositoryKey({ owner: "nonahisa", name: "shoko", private: false }))).toBe(true);
    expect(keys.size).toBe(3);
  });

  test("取り寄せの URL は資格情報を含まない https の形", () => {
    expect(repositoryCloneUrl({ owner: "nonahisa", name: "hoshi", private: true })).toBe(
      "https://github.com/nonahisa/hoshi.git"
    );
  });
});

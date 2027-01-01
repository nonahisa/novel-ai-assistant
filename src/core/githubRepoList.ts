/**
 * 作者の GitHub のリポジトリの一覧を引く（設計書5.5.11.2）。
 *
 * 「GitHubから作品を追加」で、URL を貼らずに一覧から選べるようにするための材料。
 * モバイル版の［＋］→［GitHub から取り寄せる］と同じ問い合わせにそろえる
 * （`/user/repos`・自分のものと共同のもの・最近送った順・100件ずつ3頁まで）。
 *
 * vscode にも git にも依存しない（ブラウザ版の束にも入るため。実装ルール7）。
 * 鍵は呼ぶ側が渡す。ここで鍵を新しく作らない。
 */

import { comparisonKey } from "./syncedWorkList";

export const GITHUB_REPO_LIST_API = "https://api.github.com";
// GitHub の API は User-Agent の無い問い合わせを断る（`core/gitSetup.ts` の値と同じ）
const USER_AGENT = "novel-ai-assistant-vscode-extension";

/** 引く頁の上限（100件ずつ）。モバイル版と同じ */
const MAX_PAGES = 3;
const PER_PAGE = 100;

export interface GithubRepoSummary {
  owner: string;
  name: string;
  private: boolean;
}

export type GithubRepoListResult =
  | { ok: true; repos: GithubRepoSummary[] }
  | { ok: false; detail: string };

export type RepoListFetch = (
  url: string,
  init: { headers: Record<string, string> }
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** 呼ぶたびに `globalThis.fetch` を引く（試験で差し替えた値を見るため） */
const defaultFetch: RepoListFetch = (url, init) => globalThis.fetch(url, init);

/**
 * 作者が書き込めるリポジトリ（自分のもの・共同のもの）を、最近送った順に返す。
 *
 * 失敗の理由は当てにいかない（実装ルール5）。返事の番号だけを `detail` に入れ、
 * 呼ぶ側はログに残して URL を貼る形へ戻る。
 */
export async function listGithubRepositories(
  token: string,
  fetchImpl: RepoListFetch = defaultFetch,
  apiBase = GITHUB_REPO_LIST_API
): Promise<GithubRepoListResult> {
  const repos: GithubRepoSummary[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    let response: { status: number; json(): Promise<unknown> };
    try {
      response = await fetchImpl(
        `${apiBase}/user/repos?per_page=${PER_PAGE}&sort=pushed&affiliation=owner,collaborator&page=${page}`,
        {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "User-Agent": USER_AGENT,
          },
        }
      );
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    if (response.status !== 200) {
      return { ok: false, detail: `GitHub の応答 ${response.status}` };
    }
    const data: unknown = await response.json();
    if (!Array.isArray(data)) {
      return { ok: false, detail: "GitHub の応答を一覧として読み込めませんでした" };
    }
    for (const item of data) {
      const repo = readRepo(item);
      if (repo) repos.push(repo);
    }
    if (data.length < PER_PAGE) break;
  }
  return { ok: true, repos };
}

function readRepo(item: unknown): GithubRepoSummary | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const record = item as Record<string, unknown>;
  const ownerRecord = record.owner;
  const owner =
    typeof ownerRecord === "object" && ownerRecord !== null
      ? (ownerRecord as Record<string, unknown>).login
      : undefined;
  const name = record.name;
  if (typeof owner !== "string" || typeof name !== "string") return undefined;
  // 名前に使える字だけ（URL へ組み立てるため。GitHub の名前の決まりと同じ範囲）
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(name)) return undefined;
  // `.` で始まる名前は作品一覧が隠すので並べない（モバイル版と同じ）
  if (name.startsWith(".")) return undefined;
  return { owner, name, private: record.private === true };
}

/** 取り寄せに渡す URL。資格情報は入れない（5.5.11） */
export function repositoryCloneUrl(repo: GithubRepoSummary): string {
  return `https://github.com/${repo.owner}/${repo.name}.git`;
}

/** 手元の作品の origin と比べる鍵（`syncedWorkList.ts` の `comparisonKey` と同じ形） */
export function repositoryKey(repo: GithubRepoSummary): string {
  return `github.com/${repo.owner}/${repo.name}`.toLowerCase();
}

/**
 * 手元の作品の origin の URL から、比べる鍵の集まりを作る。
 * 1つのリポジトリに作品が並ぶ書庫も、鍵は1つになる。
 */
export function localRepositoryKeys(remoteUrls: readonly (string | undefined)[]): Set<string> {
  const keys = new Set<string>();
  for (const url of remoteUrls) {
    const key = url ? comparisonKey(url) : undefined;
    if (key) keys.add(key);
  }
  return keys;
}

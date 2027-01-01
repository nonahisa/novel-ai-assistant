import type { GithubRepoRef } from "./githubRepoRef";
import { readGithubJson } from "./githubCollaboration";
import { workUidStateOf, TEST_WORK_PREFIX } from "./imeCurrentWork";
import { isImeMachineId } from "./imeLearningSync";

/**
 * 学習した文字変換の同期の守りと、エンジンの写しの確かめ（設計書5.5.23。受付 T0057・D0112〜D0115・D0329〜D0333）。
 *
 * モバイル版の `src/platform/learningShare.ts` と同じ決まり。**中身は作り替えない**——合わせるのは
 * Rittoku IME のエンジンで、ここは「運んでよいか」と「書き終わった形か」だけを見る。
 * `vscode`・`node:` は読まない。
 */

/** 作品のリポジトリが、学習した文字変換を記録してよい形か */
export type LearningRepo =
  /** 自分だけが見られる非公開のリポジトリ */
  | "private"
  /** 公開されている（GitHub Pages を出しているときも。非公開のリポジトリからでも中身が外から見えうる） */
  | "public"
  /** フォーク・持ち主が自分でない・組織のもの・ほかの人がいる・返事待ちの招待がある */
  | "shared"
  /** 編集部へ渡した写し */
  | "editor_copy"
  /** 確かめられなかった（通信・権限・読めない答え） */
  | "unknown";

/** 作品がいま同期できるか。`no_uid` は、作品の番号が `config.json` に無い */
export type LearningState = LearningRepo | "no_uid";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** **送る直前に毎回訊く。** 覚えておかない（前に訊いたあとで、公開した・ほかの人を招待したかもしれない） */
export async function checkLearningRepo(
  token: string,
  ref: GithubRepoRef,
  fetchImpl: typeof fetch = fetch
): Promise<LearningRepo> {
  const root = await readGithubJson(token, ref, "", fetchImpl);
  if (!root.ok) return "unknown";
  const repo = record(root.body);
  if (repo.private === false || repo.has_pages === true) return "public";
  // フォークは、元の側の人からも見えうる
  if (repo.fork === true) return "shared";
  const owner = record(repo.owner);
  if (
    repo.private !== true ||
    repo.has_pages !== false ||
    repo.fork !== false ||
    typeof repo.name !== "string" ||
    typeof owner.login !== "string"
  ) {
    return "unknown";
  }
  // 渡した写しの名前（`editingRepositoryBaseName`。同じ名前があれば末尾に -2〜）。名前を替えたものも見る
  if ([repo.name, ref.repo].some((name) => /-editing(-\d+)?$/i.test(name))) return "editor_copy";
  // 個人のリポジトリで管理できるのは持ち主だけ
  if (owner.type !== "User" || record(repo.permissions).admin !== true) return "shared";
  const people = await readGithubJson(token, ref, "/collaborators?affiliation=all&per_page=100", fetchImpl);
  const invited = await readGithubJson(token, ref, "/invitations?per_page=100", fetchImpl);
  if (!people.ok || !invited.ok || !Array.isArray(people.body) || !Array.isArray(invited.body)) return "unknown";
  if (invited.body.length > 0 || people.body.some((person) => record(person).login !== owner.login)) return "shared";
  return people.body.length === 1 ? "private" : "unknown";
}

/**
 * 学習を分ける作品の番号。**`config.json` に在るものだけ**（ここで作ると、もう1台と食い違って黙って届かないことがある）。
 * `test-` で始まる試しの作品は、エンジンが運ばない
 */
export function learningWorkUid(configText: string): string | undefined {
  try {
    const state = workUidStateOf(JSON.parse(configText.replace(/^\uFEFF/, "")));
    return state.kind === "present" && !state.workUid.startsWith(TEST_WORK_PREFIX) ? state.workUid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * エンジンが、作品ごとの書き出しと受け取り（`sync-out --work`・`sync-in --work`）に対応しているか。
 *
 * **`sync-out --work` を試しに撃ってはいけない。** 0.13.0 までのエンジンは知らない指定を読み飛ばし、ふつうの
 * `sync-out` として働いて「ここまで渡した」印を進めてしまう。代わりに、どのバージョンでも何も動かさずに
 * 使い方の文を出すだけの、知らない命令を渡し、その文にこの2つが載っているかで見分ける
 */
export function supportsWorkLearning(usage: string): boolean {
  return /sync-out --work /.test(usage) && /sync-in \[?--work /.test(usage);
}

/** 作品ごとの写しの頭の行。`checkImeExport`（ドライブ版の 1）とは別に見る */
const HEAD = "#novel-ime-sync 2 ";

/** 写しが書き終わった形か。違えば理由 */
export function readWorkLearning(bytes: Uint8Array): { device: string; lines: number; text: string } | string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "写しが UTF-8 として読めません";
  }
  const rows = text.split(/\r?\n/).filter((line) => line !== "");
  const head = rows[0] ?? "";
  const end = rows[rows.length - 1] ?? "";
  if (!head.startsWith(HEAD)) return "写しの頭の行が違います";
  const valueOf = (line: string, name: string) =>
    line.split(" ").find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
  const device = valueOf(head, "dev");
  if (!isImeMachineId(device)) return "写しの端末の番号の形が違います";
  if (rows.length < 2 || !end.startsWith("#end ") || valueOf(end, "dev") !== device) return "写しの終わりの行がありません";
  // 件数は頭の行でなく、中の行で数える（頭の行が合わなくても、在る学習を「無い」と読まない）
  return { device, lines: rows.slice(1, -1).filter((line) => !line.startsWith("#")).length, text };
}

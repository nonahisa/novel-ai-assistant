import { isPrivateAddress, publicHttpsRefusal } from "../core/publicUrl";

/**
 * 外のサイト（https・家の外だけ）を読む部品。原稿（note）のカード（`noteCardFetch.ts`）と、取り込んだ note の
 * 記事の画像（`noteBackupImages.ts`）が使う。
 *
 * ## 転送は1回ずつ確かめて自分で追う（作者の答え 2026-12-08）
 *
 * `redirect: "follow"` に任せると、途中の行き先を確かめられない（外のページが
 * 家の中の番地へ転送すれば、そのまま問い合わせてしまう）。`"manual"` で1回ずつ受け、
 * 行き先を `core/publicUrl.ts` の決まり（https の、家の外のサイトだけ）で確かめてから
 * 次へ進む。上限は5回。
 *
 * ## 名前を引いた先の番地も、できる所まで見る
 *
 * 外の名前が家の中の番地を指す形は、名前だけでは分からない。手元の版では問い合わせの
 * 前に `node:dns` で引き、1つでも家の中の番地なら断る（`node:` は呼ばれたときだけ
 * 動的に読む。実装ルール7）。引けなかったときは名前と番地の判定だけで進める。
 * 引いてから `fetch` がもう一度引くまでの間に答えが変わる形（DNS rebinding）は防げない。
 */

/** 大きさの上限まで読む。上限を超えたら、そこで読むのをやめる */
export async function readCapped(response: Response, max: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, max + 1);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel().catch(() => undefined);
  const out = new Uint8Array(Math.min(total, max + 1));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return out;
}

/** 転送を追う回数の上限 */
const MAX_REDIRECTS = 5;
/** 追う転送の status（304 などは転送ではない） */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** 名前を引いて番地の一覧を返す口（試験では差し替える。本物の DNS を引かせない） */
export type ResolveHost = (hostname: string) => Promise<string[]>;

/** 本物の口。**呼ばれたときだけ** `node:dns` を読む（ブラウザ版の束に静的に入れない） */
export const nodeResolveHost: ResolveHost = async (hostname) => {
  const dns = await import("node:dns");
  const found = await dns.promises.lookup(hostname, { all: true });
  return found.map((entry) => entry.address);
};

/** 行き先を確かめる。断るなら理由 */
async function refusalOf(url: string, resolveHost: ResolveHost): Promise<string | undefined> {
  const refusal = publicHttpsRefusal(url);
  if (refusal) return refusal;
  const hostname = new URL(url).hostname;
  // 番地で書かれたものは判定済み。名前だけを引く
  if (hostname.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return undefined;
  let addresses: string[];
  try {
    addresses = await resolveHost(hostname);
  } catch {
    // 引けない（プロキシの中など）ときは、名前と番地の判定だけで進める。
    // ここで断ると、引けない環境では機能ごと使えなくなる
    return undefined;
  }
  const inside = addresses.find((address) => isPrivateAddress(address));
  return inside ? `名前を引いた先が家の中の番地（${inside}）` : undefined;
}

/** 決まりで読みに行かない行き先（やり直しても変わらない） */
export class FetchRefusedError extends Error {}

/**
 * 行き先を1回ずつ確かめながら読む。だめなら投げる。
 *
 * `refuse` は、相手を決めた所だけに絞る口（断るなら理由を返す）。**転送先にも同じに当てる**
 */
export async function fetchOk(
  url: string,
  signal: AbortSignal,
  resolveHost: ResolveHost,
  options: { refuse?: (url: string) => string | undefined; headers?: Record<string, string> } = {}
): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop++) {
    const refusal = options.refuse?.(current) ?? (await refusalOf(current, resolveHost));
    if (refusal) {
      throw new FetchRefusedError(current === url ? `問い合わせない：${refusal}` : `転送先（${current}）へは問い合わせない：${refusal}`);
    }
    const response = await fetch(current, {
      signal,
      redirect: "manual",
      // ブラウザ版でも、その相手の Cookie を付けない
      credentials: "omit",
      ...(options.headers ? { headers: options.headers } : {}),
    });
    // "manual" を守らずに追ってしまう実行環境では、途中の行き先を確かめていないので使わない
    if (response.redirected || response.type === "opaqueredirect" || response.status === 0) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("転送の行き先を確かめられないので使わない");
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`HTTP ${response.status}（転送先が書かれていない）`);
      if (hop >= MAX_REDIRECTS) throw new Error(`転送が多すぎる（${MAX_REDIRECTS}回を超えた）`);
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return response;
  }
}

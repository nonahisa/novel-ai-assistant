import { endpointHostKey, isLoopbackEndpoint } from "./loopbackHost";
import { parseOllamaTags } from "./ollamaChat";
import { parseOpenAiModelEntries } from "./lmstudioChat";
import { isStrataKeyRejection } from "./strataChat";

/**
 * 別のパソコンの手元のAI（Ollama・LM Studio・Strata）を、Tailscale の住所で登録する決まり
 * （作者の依頼「拡張機能版も同じ動作が可能にしてください」。2026-11-30 作者の答え「代わりに使う」）。
 *
 * - **代わりに使う。** 登録すると、その種類の宛先の設定（`novelai.ollama.endpoint`・
 *   `novelai.lmstudio.endpoint`）を書き換え、この PC の代わりに登録したパソコンへ送る。
 *   機能の割当は種類（ollama・lmstudio）なので、**種類ごとに1台**にすれば送り先が1つに決まる
 * - **Tailscale の https の住所（`https://<機械>.<tailnet>.ts.net`、港の番号は可）だけ。**
 *   モバイル版（novel-ai-android の `platform/localAi.ts` の `parseLocalAddress`）と同じ決まりにした。
 *   http・番地・ほかのホストを登録の道で通すと、本文が暗号化されずに回線へ出たり、
 *   打ち間違えたホストへ送られたりする。Tailscale の中は暗号化されていて、相手は自分の機械に限られる
 * - **検査するのは登録のときだけ。** 作者が設定へ手で書いた宛先（家の中の `http://192.168.…`）は
 *   これまでどおり使える（初回の送信で `features/localAiHostApproval.ts` が訊く）
 * - **接続の確認はモデルの一覧を訊くだけ**（本文は送らない）。Ollama は `/api/tags`、LM Studio・Strata は `/v1/models`
 *
 * VS Code API にも Node にも依存しない（通信は呼ぶ側から渡す）。
 */

export type LocalAiKind = "ollama" | "lmstudio" | "strata";

/** OpenAI 互換の口（`/v1`）を持つ種類か。Ollama だけが自前の口 */
function isOpenAiCompatible(kind: LocalAiKind): boolean {
  return kind !== "ollama";
}

export const LOCAL_AI_KIND_LABELS: Readonly<Record<LocalAiKind, string>> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  strata: "Strata",
};

/** 宛先の設定の名前（`novelai.` を除いた形。`getConfiguration("novelai")` で読む） */
export const LOCAL_AI_ENDPOINT_SETTING: Readonly<Record<LocalAiKind, string>> = {
  ollama: "ollama.endpoint",
  lmstudio: "lmstudio.endpoint",
  strata: "strata.endpoint",
};

/** 設定の既定（package.json と揃える。解除するとここへ戻る） */
export const LOCAL_AI_DEFAULT_ENDPOINT: Readonly<Record<LocalAiKind, string>> = {
  ollama: "http://localhost:11434",
  lmstudio: "http://localhost:1234/v1",
  strata: "http://127.0.0.1:8080/v1",
};

export const LOCAL_AI_ONLY_TAILSCALE = "Tailscale のアドレス（https://〜.ts.net）だけ登録できます";

/** Tailscale の住所の名前（`<機械>.<tailnet>.ts.net`。字は英数字とハイフン） */
const TS_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\.ts\.net$/;

export type ParsedTailscaleAddress =
  | { ok: true; url: string; host: string }
  | { ok: false; reason: string };

/** 打った住所を、登録できる形（`https://<名前>.ts.net[:港]`。末の / なし・小文字）に。できなければ訳 */
export function parseTailscaleAddress(input: string): ParsedTailscaleAddress {
  const refuse = { ok: false as const, reason: LOCAL_AI_ONLY_TAILSCALE };
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return refuse;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return refuse;
  if (url.pathname !== "/" && url.pathname !== "") return refuse;
  const hostname = url.hostname.toLowerCase();
  if (!TS_HOST.test(hostname) || hostname.split(".").length < 4) return refuse;
  const host = url.port ? `${hostname}:${url.port}` : hostname;
  return { ok: true, url: `https://${host}`, host };
}

/** 登録した住所から、宛先の設定に書く値。LM Studio・Strata は OpenAI 互換の口（`/v1`）を付ける */
export function endpointForRegistered(kind: LocalAiKind, url: string): string {
  return isOpenAiCompatible(kind) ? `${url}/v1` : url;
}

/**
 * 宛先の設定が、登録した Tailscale の住所か。そうなら住所（`https://…ts.net`）、違えば undefined。
 *
 * **別の台帳を持たない。** 登録の印を設定とは別に置くと、作者が設定を手で直したときに
 * 「登録してある」と「実際に送る先」が食い違う。送り先を決めているのは設定なので、設定だけを見る
 */
export function registeredAddressOf(kind: LocalAiKind, endpoint: string | undefined): string | undefined {
  if (!endpoint) return undefined;
  let raw = endpoint.trim().replace(/\/+$/, "");
  if (isOpenAiCompatible(kind)) raw = raw.replace(/\/v1$/i, "");
  const parsed = parseTailscaleAddress(raw);
  return parsed.ok ? parsed.url : undefined;
}

/** 見出し「Ollama（mypc.tail1234.ts.net）」 */
export function remoteLocalAiLabel(kind: LocalAiKind, url: string): string {
  return `${LOCAL_AI_KIND_LABELS[kind]}（${url.replace(/^https:\/\//, "")}）`;
}

/**
 * 登録すると入れ替わる前の宛先の知らせ。入れ替わらなければ undefined。
 *
 * - 前にも登録してあった（別の住所）→「登録してある 〇〇 と入れ替わります」（モバイル版と同じ文）
 * - 作者が手で書いた宛先（この PC でない）→「いまの宛先 〇〇 と入れ替わります」。
 *   登録は設定を書き換えるので、手で書いた宛先も消える。黙って消さない
 * - この PC（既定や localhost）・同じ住所 → 入れ替わりとは言わない（送り先は「この PC の代わり」になるだけ）
 */
export function replacementNotice(
  kind: LocalAiKind,
  currentEndpoint: string | undefined,
  nextUrl: string
): string | undefined {
  const current = (currentEndpoint ?? "").trim();
  if (current.length === 0) return undefined;
  const registered = registeredAddressOf(kind, current);
  if (registered) {
    return registered === nextUrl
      ? undefined
      : `登録してある ${remoteLocalAiLabel(kind, registered)} と入れ替わります`;
  }
  if (isLoopbackEndpoint(current)) return undefined;
  return `いまの宛先 ${endpointHostKey(current) ?? current} と入れ替わります`;
}

export type RemoteLocalAiCheck =
  | { kind: "ok"; modelCount: number }
  | { kind: "unreachable" }
  /** Strata が鍵で断った（401・403）。つながってはいる（2026-12-18） */
  | { kind: "keyRejected" };

/** `localFetch` と同じ形（URL・要求・待つミリ秒） */
export type RemoteCheckFetch = (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;

/** 接続の確認で待つ長さ（モバイル版と同じ10秒。Tailscale を通っても一覧はすぐ返る） */
export const REMOTE_CHECK_TIMEOUT_MS = 10_000;

/** 接続の確認で訊く口。**本文を送る口（`/api/chat`・`/chat/completions`）は使わない** */
export function remoteCheckUrl(kind: LocalAiKind, url: string): string {
  return kind === "ollama" ? `${url}/api/tags` : `${url}/v1/models`;
}

/**
 * つながるか（モデルの一覧を GET で訊くだけ。本文は送らない）。
 * 読み方は製品の道と同じ（`parseOllamaTags`・`parseOpenAiModelEntries`）——写しを作ると、
 * 確認ではモデルがあるのに機能を走らせると無い、という食い違いが起きる
 */
export async function checkRemoteLocalAi(
  kind: LocalAiKind,
  url: string,
  fetcher: RemoteCheckFetch,
  /**
   * 付ける見出し。Strata の鍵（`strataAuthHeaders`）を呼ぶ側が渡す（ここは秘密の
   * 保管庫を読まない）。渡されなければ見出しを付けない（2026-12-18）
   */
  headers?: Record<string, string>
): Promise<RemoteLocalAiCheck> {
  try {
    const response = await fetcher(
      remoteCheckUrl(kind, url),
      headers ? { method: "GET", headers } : { method: "GET" },
      REMOTE_CHECK_TIMEOUT_MS
    );
    /*
      **Strata の 401・403 は鍵の問題**（アプリで APIキーを作ると、違う鍵を断る）。
      状態番号だけで分ける（文は読まない）。「Tailscale を確かめて」と言うと的が外れる。
      Ollama・LM Studio は鍵を持たないので、これまでどおり「つながらない」
    */
    if (kind === "strata" && isStrataKeyRejection(response.status)) {
      return { kind: "keyRejected" };
    }
    if (!response.ok) return { kind: "unreachable" };
    const json: unknown = await response.json();
    const modelCount =
      kind === "ollama" ? parseOllamaTags(json).length : parseOpenAiModelEntries(json).length;
    return { kind: "ok", modelCount };
  } catch {
    return { kind: "unreachable" };
  }
}

export function remoteCheckText(check: RemoteLocalAiCheck): string {
  if (check.kind === "ok") return `接続しました（モデル ${check.modelCount}個）`;
  if (check.kind === "keyRejected") {
    // 鍵の窓は呼ぶ側がその場で出す（`features/remoteLocalAi.ts`）。ここは取りやめたときの文
    return "接続しましたが、APIキーが拒否されました。Strata のアプリの APIキーを入力してください";
  }
  return "接続できませんでした。パソコンと Tailscale が起動しているか、アドレスを確認してください";
}

export const NO_REMOTE_REGISTERED = "登録しているパソコンはありません";

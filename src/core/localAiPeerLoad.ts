import { parseOllamaPs, type OllamaLoadedModel } from "./gpuLoad";
import {
  isLmStudioEmbeddingModel,
  parseLmStudioNativeModels,
  type LmStudioNativeModel,
} from "./lmstudioChat";
import { endpointHostKey } from "./loopbackHost";

/**
 * **もう一方の手元AIがモデルを載せているか**を、送る前に読み分ける（設計書6.76.2 の11番）。
 *
 * 作者の指示（2026-12-18 朝）「ollamaとstrataが同時に使われないよう札の管理を拡大させてください」。
 * 作者の PC は VRAM 8GB で、Strata はモデルを載せている間ずっと GPU を持つ
 * （qwen4-35b-a3b-compact で約6.6GB）。その間に Ollama の gemma4:26b を頼むと
 * 「CUDA error: out of memory」で読み込めなかった（12-18 未明に3回、朝に2回）。
 *
 * 札（6.76.1）は送信どうしを1本にするが、**送り終えたあともモデルは載ったまま**なので、
 * 札では防げない。そこで送る前に、相手の口へ「いま何を載せているか」を聞く。
 *
 * ここは純粋な部品（通信は呼ぶ側が渡す）。窓を出すのは `features/localAiGate.ts`。
 */

/** 見張る手元AI */
export type PeerAiId = "ollama" | "lmstudio" | "strata";

const PEER_NAMES: Readonly<Record<PeerAiId, string>> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  strata: "Strata",
};

/** 宛先ごとの、見る相手。**Ollama と LM Studio のあいだは見ない**（指示の範囲外） */
const PEERS_OF: Readonly<Record<string, readonly PeerAiId[]>> = {
  ollama: ["strata"],
  lmstudio: ["strata"],
  strata: ["ollama", "lmstudio"],
};

/** 送る先の名前（窓の「このまま 〇〇 へ送ると」）。手元AI以外はここへ来ない */
function targetName(providerId: string): string {
  return PEER_NAMES[providerId as PeerAiId] ?? providerId;
}

/** 相手1つを読んだ結果 */
export type PeerReading =
  | { readonly kind: "loaded"; readonly models: readonly string[] }
  /** `note` は「載せていない」とみなした理由（ログの1行に添える。ふつうは無い） */
  | { readonly kind: "idle"; readonly note?: string }
  /** 答えない・断られた・形が違う。**載せていないとみなす**（窓を出さない側へ倒す） */
  | { readonly kind: "unreadable"; readonly reason: string };

export interface PeerLoad {
  readonly peer: PeerAiId;
  readonly reading: PeerReading;
}

export interface LoadedPeer {
  readonly peer: PeerAiId;
  readonly models: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fromNames(names: readonly string[]): PeerReading {
  return names.length > 0 ? { kind: "loaded", models: names } : { kind: "idle" };
}

/**
 * Strata の `/v1/models` を読む。
 *
 * アプリ版の Strata は、載せているモデルを
 * `{"data":[{"id":"…","owned_by":"strata","status":{"value":"loaded"}}]}` の形で返す
 * （2026-12-18、作者の PC で確かめた形）。
 *
 * **Strata の形の行だけを数える。** Strata の既定の 8080 は llama.cpp の server などほかの
 * サーバーもよく使う港で、`owned_by` が strata でない行を数えると、Strata を入れていない
 * 作者に「Strata が載せています」と出てしまう（`ai/otherLocalAi.ts` と同じ考え方）。
 * `status` が無い行も、載せているか分からないので数えない。
 */
export function readStrataLoaded(json: unknown): PeerReading {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    return { kind: "unreadable", reason: "モデルの一覧の形ではありません" };
  }
  let strataRows = 0;
  const loaded: string[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry)) continue;
    if (typeof entry.owned_by !== "string" || entry.owned_by.toLowerCase() !== "strata") continue;
    strataRows += 1;
    const status = entry.status;
    if (!isRecord(status) || status.value !== "loaded") continue;
    loaded.push(typeof entry.id === "string" && entry.id !== "" ? entry.id : "名前の分からないモデル");
  }
  // 行はあるのに Strata のものが1つも無い＝Strata ではないサーバーが答えた
  if (json.data.length > 0 && strataRows === 0) {
    return { kind: "unreadable", reason: "Strata ではないサーバーが答えました" };
  }
  return fromNames(loaded);
}

/** Strata のエンジンのプロセスの名前。モデルを載せているあいだだけ居る */
const STRATA_ENGINE_IMAGE = "strata.exe";

/**
 * エンジンが居るかを訊く `tasklist` の引数（起こすのは `core/localAiLeaseNode.ts`）。
 * 名前で絞るのは速さのため（作者の PC で全件は約0.5秒、絞ると約0.06秒）
 */
export const STRATA_ENGINE_LIST_ARGS = [
  "/FI",
  `IMAGENAME eq ${STRATA_ENGINE_IMAGE}`,
  "/FO",
  "CSV",
  "/NH",
] as const;

/**
 * `tasklist` の答えから、Strata のエンジンが動いているかを読む。分からなければ undefined。
 *
 * - **見るのは CSV の行の1つ目の欄だけで、名前は完全一致。** アプリの画面
 *   （`strata-desktop.exe`）はモデルを下ろしたあとも残るので数えない
 * - 当てはまるものが無いときは「情報: …」の1行が返る。文は Windows の言語で変わり、
 *   日本語は文字コードも違うので、**文には当てない**——行が無ければ「居ない」
 * - 何も返らなかったときは、居ないのか読めなかったのか分からないので決めない
 */
export function strataEngineRunning(stdout: string): boolean | undefined {
  if (stdout.trim() === "") return undefined;
  return stdout.split(/\r?\n/).some((line) => {
    const image = /^"([^"]*)","\d+"/.exec(line.trim())?.[1];
    return image?.toLowerCase() === STRATA_ENGINE_IMAGE;
  });
}

/**
 * Strata の一覧の答えと、エンジンの有無を合わせる。
 *
 * **アプリ版の Strata は、使わずにいるとモデルを自動で下ろす（`idle_unload_s`）が、
 * 下ろしたあとも `/v1/models` は `loaded` と答え続ける**（2026-12-19、作者の PC の 0.2.33）。
 * 一覧だけを信じると、空いているのに送るたびに窓が出て、［待つ］も終わらない。
 * 下ろすとエンジンのプロセスごと居なくなるので、それで見分ける。GPU のメモリの量では
 * 見ない（Ollama 自身が載せている分と区別できない）。
 *
 * エンジンの有無が分からないとき（undefined）は、一覧の答えのまま（窓を出す側）にする。
 */
export function settleStrataReading(
  reading: PeerReading,
  engineRunning: boolean | undefined
): PeerReading {
  if (reading.kind !== "loaded" || engineRunning !== false) return reading;
  return {
    kind: "idle",
    note:
      `一覧は載せていると答えましたが、エンジンの ${STRATA_ENGINE_IMAGE} が動いていないので、` +
      "自動で下ろしたあととみなします",
  };
}

/** `readOllamaPsWith`（`core/gpuLoad.ts`）の答えを読み分けに直す。読めなければ undefined が来る */
export function ollamaReading(
  models: readonly OllamaLoadedModel[] | undefined
): PeerReading {
  if (models === undefined) return { kind: "unreadable", reason: "答えませんでした" };
  return fromNames(models.map((model) => model.name || "名前の分からないモデル"));
}

/**
 * Ollama の `/api/ps` を読む。**読み込みの最中は一覧に出ない**（6.76.2 の実測）ので、
 * 読み込み中の相手はここでは見えない——そのときは GPU の負荷の線（6.76.2）に任せる。
 */
export function readOllamaLoaded(json: unknown): PeerReading {
  return ollamaReading(parseOllamaPs(json));
}

/** `/api/v0/models` の表を読み分けに直す。口が無い・形が違えば undefined が来る */
export function lmStudioReading(
  byId: ReadonlyMap<string, LmStudioNativeModel> | undefined
): PeerReading {
  if (byId === undefined) return { kind: "unreadable", reason: "答えませんでした" };
  const names: string[] = [];
  for (const [id, entry] of byId) {
    if (entry.state !== "loaded") continue;
    // 埋め込みのモデルは小さく（数百MB）、GPU を取り合う相手に数えると空振りになる
    if (isLmStudioEmbeddingModel(id, entry)) continue;
    names.push(id);
  }
  return fromNames(names);
}

/**
 * LM Studio の自前の口 `/api/v0/models` を読む（`state` が `loaded` のもの）。
 * **この口は LM Studio にしか無い**ので、LM Studio の欄が llama-server を指していれば
 * 404 で「読めない」になり、見ないのと同じになる。
 */
export function readLmStudioLoaded(json: unknown): PeerReading {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    return { kind: "unreadable", reason: "モデルの一覧の形ではありません" };
  }
  return lmStudioReading(parseLmStudioNativeModels(json));
}

/** 同じサーバーかを比べる鍵。localhost と 127.0.0.1 と ::1 は同じ PC の同じ口として揃える */
function serverKey(endpoint: string): string | undefined {
  return endpointHostKey(endpoint)?.replace(/^(localhost|\[::1\])(?=:|$)/, "127.0.0.1");
}

/**
 * 宛先へ送る前に見る相手。手元AI以外は空。
 *
 * **宛先と同じサーバーを指す相手は見ない。** LM Studio の欄を Strata や llama-server の
 * 口へ向ける使い方があり（6.123）、見ると送る相手そのものを「もう一方」と取り違える。
 */
export function peersToWatch(
  providerId: string,
  endpoints: Readonly<Record<PeerAiId, string>>
): PeerAiId[] {
  const peers = PEERS_OF[providerId];
  if (!peers) return [];
  const selfKey = serverKey(endpoints[providerId as PeerAiId]);
  return peers.filter((peer) => {
    const key = serverKey(endpoints[peer]);
    return selfKey === undefined || key === undefined || key !== selfKey;
  });
}

/** 載せている相手だけ */
export function loadedPeers(loads: readonly PeerLoad[]): LoadedPeer[] {
  const loaded: LoadedPeer[] = [];
  for (const load of loads) {
    if (load.reading.kind === "loaded") {
      loaded.push({ peer: load.peer, models: load.reading.models });
    }
  }
  return loaded;
}

/** ログへ残す1行（相手ごとに「／」で並べる） */
export function peerLoadSummary(loads: readonly PeerLoad[]): string {
  return loads
    .map(({ peer, reading }) => {
      const name = PEER_NAMES[peer];
      if (reading.kind === "loaded") return `${name} が ${reading.models.join("・")} を載せています`;
      if (reading.kind === "idle") {
        return `${name} は載せていません${reading.note ? `（${reading.note}）` : ""}`;
      }
      return `${name} は読めませんでした（${reading.reason}）。載せていないとみなします`;
    })
    .join("／");
}

/**
 * 空け方の一言。**こちらからは下ろさない**（作者のアプリの持ち物。窓で案内するだけ）。
 *
 * Strata は、自動で下ろす時間（`idle_unload_s`）の設定しだいで自分から下ろすが、その長さは
 * こちらから分からないので、すぐ空けられる手を案内する。Ollama は `keep_alive` の既定
 * （5分。この拡張機能は指定していない）で自分から下ろす。
 */
const RELEASE_HINTS: Readonly<Record<PeerAiId, string>> = {
  strata: "Strata のアプリの［モデル］で［読み込み解除］を押すとメモリが空きます。",
  ollama: "Ollama は使わずにいると、数分で自動的にモデルを解放します。",
  lmstudio: "LM Studio のアプリでモデルを取り出す（Eject）とメモリが空きます。",
};

/** 窓の題と本文 */
export function peerLoadWarning(
  providerId: string,
  loaded: readonly LoadedPeer[]
): { message: string; detail: string } {
  const holding = loaded
    .map(({ peer, models }) => `${PEER_NAMES[peer]} がモデル（${models.join("・")}）を読み込んでいます。`)
    .join("");
  const hints = loaded.map(({ peer }) => RELEASE_HINTS[peer]).join("");
  return {
    message: "手元のAIへ送信する前に確認してください。",
    detail:
      holding +
      `このまま ${targetName(providerId)} へ送信すると、GPU のメモリが足りずにモデルを読み込めないことがあります。` +
      hints,
  };
}

/** 待っているあいだの進捗の文 */
export function peerWaitMessage(loaded: readonly LoadedPeer[]): string {
  const names = loaded.map(({ peer }) => PEER_NAMES[peer]).join("・");
  return `${names} がモデルを解放するのを待っています…`;
}

/** 読んだ結果。**投げない**（失敗は理由に直す。呼ぶ側は窓を出さずに今までどおり送る） */
export type JsonReadResult =
  | { readonly ok: true; readonly json: unknown }
  | { readonly ok: false; readonly reason: string };

/**
 * JSON を短い待ちで読む（既定2秒）。
 *
 * **通信は外から渡す**（`readOllamaPsWith` と同じ。宛先を組み立てて `localFetch` で投げるのは
 * 呼ぶ側）。断られたら状態番号だけを理由にする——Strata の鍵の 401 などで、本文から
 * 原因を当てにいかない（規則5）。
 */
export async function readJsonWith(
  request: (signal: AbortSignal) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  }>,
  timeoutMs = 2000
): Promise<JsonReadResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await request(controller.signal);
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    return { ok: true, json: await response.json() };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, reason: `${Math.round(timeoutMs / 1000)}秒で答えませんでした` };
    }
    return {
      ok: false,
      reason:
        error instanceof SyntaxError
          ? "JSON ではない答えでした"
          : "答えませんでした",
    };
  } finally {
    clearTimeout(timer);
  }
}

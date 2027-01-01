import { ollamaEndpoint } from "../features/aiConnectivity";
import { lmstudioEndpoint } from "./lmstudioProvider";
import { strataAuthHeaders, strataEndpoint } from "./strataProvider";
import { endpointHostKey } from "../core/loopbackHost";
import type { ProviderId } from "./types";
import { isLocalProviderId } from "../core/localProviders";

/**
 * **もう一方の手元AIが動いていないか**を確かめる（設計書6.62.2）。
 *
 * 作者のログ（2026-09-01）で、LM Studio が `gemma-4-12b-qat` を文脈131,072で
 * 保持している最中に、Ollama が18GBの `gemma4:26b` を載せにいって
 * llama-server ごと落ちた（CUDAエラー＋スタック破壊）。原因は作者の言葉で
 * 「OllamaとLM Studioを同時起動していたようです」。
 *
 * **この拡張機能は、両方を同時に使う作り**である（機能別割当。6.28.9）。
 * 誤字脱字は LM Studio、抽出は Ollama、という割り当てができるので、
 * **2つの推論エンジンが同じメモリを取り合う状況は、こちらが作っている。**
 *
 * それなのに、読み込みに失敗したときの案内は「より小さいモデルを選ぶか、
 * 文脈を短く」だけだった。**いちばん効く一手（もう一方を終了する）を
 * 言っていなかった。**
 *
 * ## 失敗したときだけ確かめる
 *
 * 常に見張らない。**1回のHTTPで済むが、それでも「動いている間ずっと
 * 相手を突く」理由は無い。** 読み込みに失敗した瞬間だけ、相手が応答するかを
 * 見て、案内へ一言足す。
 */

/**
 * 手元で動く（＝メモリを取り合う）プロバイダか。
 *
 * **一覧は `core/localProviders.ts` の1つだけ**（待ち時間の上限も同じ一覧で
 * 分ける。2026-09-23）。ここで持ち直すと、片方にだけ新しいAIが足される。
 */
export function isLocalProvider(id: ProviderId): boolean {
  return isLocalProviderId(id);
}

/** 手元のAIの名前と接続先。案内に名前を出さないと、作者はどれを終了すればよいか分からない */
interface LocalAiPeer {
  readonly id: ProviderId;
  readonly name: string;
  readonly endpoint: string;
}

function localAiPeers(): LocalAiPeer[] {
  return [
    { id: "ollama", name: "Ollama", endpoint: ollamaEndpoint() },
    { id: "lmstudio", name: "LM Studio", endpoint: lmstudioEndpoint() },
    // Strata は GPU と CPU に分けて大きな MoE を載せるので、VRAM も RAM も大きく使う（2026-12-17）
    { id: "strata", name: "Strata", endpoint: strataEndpoint() },
  ];
}

/**
 * 失敗した側から見た「ほかの手元AI」。手元AI以外なら空。
 *
 * **3つになったので並びで返す**（2026-12-17、Strata を足した）。
 *
 * **失敗した側と同じ接続先のものは相手に数えない。** Strata の既定（127.0.0.1:8080）は
 * llama.cpp の server の既定と同じで、LM Studio の欄を llama-server へ向けている作者がいる
 * （設計書6.24）。数えると、失敗した当のサーバーを「もう一方」として終了を勧めてしまう。
 */
export function otherLocalAis(
  failed: ProviderId
): Array<{ id: ProviderId; name: string; endpoint: string }> {
  if (!isLocalProvider(failed)) return [];
  const peers = localAiPeers();
  const self = peers.find((peer) => peer.id === failed);
  const seen = new Set<string>();
  const selfKey = self ? serverKey(self.endpoint) : undefined;
  if (selfKey !== undefined) seen.add(selfKey);
  const others: Array<{ id: ProviderId; name: string; endpoint: string }> = [];
  for (const peer of peers) {
    if (peer.id === failed) continue;
    // **相手どうしも、同じサーバーは1つにまとめる**（LM Studio の欄と Strata が同じ 8080 を
    // 指すと、同じものが2つの名前で並ぶ）。先に並べたほうの名前で出す
    const key = serverKey(peer.endpoint);
    if (key !== undefined) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    others.push({ id: peer.id, name: peer.name, endpoint: peer.endpoint });
  }
  return others;
}

/** 同じサーバーかを比べる鍵。localhost と 127.0.0.1 と ::1 は同じ PC の同じ口として揃える */
function serverKey(endpoint: string): string | undefined {
  return endpointHostKey(endpoint)?.replace(/^(localhost|\[::1\])(?=:|$)/, "127.0.0.1");
}

/**
 * 案内へ足す一文。ほかの手元AIが動いていなければ空文字。
 *
 * **動いていないときは何も言わない。** 心当たりの無い助言を並べると、
 * 本当に効く助言まで読み飛ばされる。
 */
/**
 * 相手が答えるかを確かめる関数。`headers` は Strata を確かめるときだけ付く鍵の見出し
 * （`strataAuthHeaders`）。**ほかの相手へ Strata の鍵を送らない**
 */
type PeerProbe = (endpoint: string, headers?: Record<string, string>) => Promise<boolean>;

export async function noteOtherLocalAiRunning(
  failed: ProviderId,
  probe: PeerProbe = defaultProbe
): Promise<string> {
  const running = await runningOtherLocalAis(failed, probe);
  if (running.length === 0) return "";
  const names = running.join("・");
  // 通知にそのまま出るので、Markdownの記号は使わない（`plainTextUi.test.ts`）
  return (
    `${names}も動いています。` +
    "手元のAIどうしが同じメモリを取り合うため、" +
    `使わないほうの${names}を終了すると読み込めることがあります。`
  );
}

/**
 * ほかの手元AIのうち、いま答えるものの名前。手元AI以外・どれも動いていなければ空。
 *
 * 確かめられないもの（突いて例外になったもの）は数えない。**ここで失敗しても、
 * 元の失敗の報告は続ける。** Strata の遅い・失敗の案内（`ai/strataProvider.ts`）も使う
 */
export async function runningOtherLocalAis(
  failed: ProviderId,
  probe: PeerProbe = defaultProbe
): Promise<string[]> {
  const running: string[] = [];
  for (const other of otherLocalAis(failed)) {
    try {
      /*
        **Strata には鍵の見出しを付ける**（2026-12-18）。アプリで APIキーを作った Strata は、
        見出しが無いと一覧を 401 で断り、動いているのに「動いていない」と数えてしまう
      */
      const headers = other.id === "strata" ? await strataAuthHeaders() : undefined;
      if (await probe(other.endpoint, headers)) running.push(other.name);
    } catch {
      // 確かめられないものは黙る
    }
  }
  return running;
}

async function defaultProbe(endpoint: string, headers?: Record<string, string>): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    /*
      **OpenAI 互換の口（`…/v1`）は、モデルの一覧が OpenAI の形で返ったときだけ「動いている」。**
      Strata の既定の 8080 はほかのサーバーもよく使う港で、根元が答えるだけで数えると、
      Strata を入れていない作者に「Strataも動いています」と出る（2026-12-17）
    */
    if (/\/v1$/i.test(endpoint)) {
      const response = await fetch(`${endpoint}/models`, {
        signal: controller.signal,
        ...(headers ? { headers } : {}),
      });
      if (!response.ok) return false;
      const json: unknown = await response.json();
      return (
        typeof json === "object" &&
        json !== null &&
        Array.isArray((json as { data?: unknown }).data)
      );
    }
    // Ollama は自前の口。生きているかだけを見る。どの道を叩いても、応答が返れば動いている
    const response = await fetch(new URL("/", endpoint).toString(), {
      signal: controller.signal,
    });
    return response.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

import * as vscode from "vscode";
import { endpointHostKey, isLoopbackEndpoint } from "../core/loopbackHost";
import {
  LOCAL_AI_DEFAULT_ENDPOINT,
  LOCAL_AI_ENDPOINT_SETTING,
  type LocalAiKind,
} from "../core/remoteLocalAi";

/**
 * 見積もりのモデルの行に添える宛先（「（宛先: mypc.tail1234.ts.net）」。設計書6.78の18）。
 * 手元のAIがこの PC の外を指すときだけで、この PC・クラウドのAIは空（いつもの画面に字を足さない。
 * `core/endpointNotice.ts` の `customEndpointNotice` と同じ形）。
 *
 * ［パソコンの登録］で覚えたホストには最初の送信でも訊かないので、実行の前に送り先が見えるのはここになる。
 *
 * **`aiConnectivity.ts` に置かない。** 誤字脱字・抽出の試験の多くがあちらを丸ごと差し替えており、
 * 足すと差し替えに無い名前として落ちる（差し替えを全部直すより、置き場を分けたほうが小さい）
 */
export function localAiDestinationNotice(providerId: string): string {
  if (providerId !== "ollama" && providerId !== "lmstudio" && providerId !== "strata") return "";
  const kind: LocalAiKind = providerId;
  const endpoint = vscode.workspace
    .getConfiguration("novelai")
    .get<string>(LOCAL_AI_ENDPOINT_SETTING[kind], LOCAL_AI_DEFAULT_ENDPOINT[kind]);
  const trimmed = (endpoint ?? "").trim();
  if (trimmed.length === 0 || isLoopbackEndpoint(trimmed)) return "";
  return `（宛先: ${endpointHostKey(trimmed) ?? trimmed}）`;
}

/**
 * モデルの行の無い確認の窓（矛盾検知・伏線・推敲など）に置く1行「宛先: mypc.tail1234.ts.net」。
 * 出さないときは空（呼ぶ側の `.filter(Boolean)` で落ちる）
 */
export function localAiDestinationLine(providerId: string): string {
  const notice = localAiDestinationNotice(providerId);
  return notice ? notice.replace(/^（/, "").replace(/）$/, "") : "";
}

/** 文で組んだ確認の本文（単話プロット）の後ろへ、宛先の1行を足す。出さないときはそのまま */
export function withLocalAiDestinationLine(providerId: string, detail: string): string {
  const line = localAiDestinationLine(providerId);
  return line ? `${detail}\n${line}` : detail;
}

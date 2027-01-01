import * as vscode from "vscode";
import { fetchJson } from "./httpClient";
import { AIError } from "./types";
import type { StrataLogTexts } from "./strataLogReader";
import { isLoopbackEndpoint } from "../core/loopbackHost";
import { canRunProcesses } from "../core/runtime";
import { strataAuthorization } from "../core/strataChat";
import {
  STRATA_PROBE_TIMEOUT_MS,
  isStrataProbeAnswer,
  sameStrataPort,
  strataEndpointCandidates,
  strataEndpointOrigin,
  strataPortMovedMessage,
} from "../core/strataPortDiscovery";

/**
 * Strata の口の港が変わったとき、起動の記録から今の港を探して宛先を直す（設計書6.123の「繋ぎ先」）。
 *
 * 作者の頼み（2026-12-18）「港が変わる件も直してください」→ 答え「統合が自動で探す」。
 * アプリ版の Strata は、設定の「アプリのポート」が空欄だと起動のたびに港を選び直す。
 *
 * ## 決まり
 *
 * - **探すのは、Strata へ頼んでつながらなかった（`not_running`）とき、かつ宛先がこの PC の中のときだけ。**
 *   ほかのパソコンを指す宛先（［パソコンの登録］など）は探さない・書き換えない
 * - 記録から読んだ港は、**口が Strata の形で答えるのを確かめてから**使う（`isStrataProbeAnswer`）。
 *   確かめには**鍵を付けない**（`Bearer none`）。記録が古くて別のアプリの港を指していても、
 *   作者の鍵をそこへ送らないため。鍵を作ってある Strata は 401 を返すので、それで Strata と分かる
 * - 書き換えるのは作者の設定（`ConfigurationTarget.Global`）だけ。作業場の設定は書かない。
 *   **Strata の側の設定（`shell-prefs.json` など）は触らない**し、Strata を起こしも止めもしない
 * - 書き換えたら知らせを1回だけ出し、ログに1行残す。知らせは待たない（待つと試し直しが止まる）
 * - **同じ宛先で続けて探さない。** 並んだ依頼（チャンクごとの依頼など）は、進行中の探しを1つ共有し、
 *   終わったあとも少しのあいだ（`REUSE_MS`）は同じ答えを返す
 *
 * ## 試験では探さない
 *
 * 記録を読む口は、拡張機能が起きたときに `extension.ts` で繋ぐ（`bindStrataLogSource`）。
 * 繋がっていなければ探さない——試験が作者の本物の記録を読んで設定を書き換えないため
 * （`AIRegistry` は試験でも作るので、そこでは繋がない）。
 */

export type StrataLogSource = () => Promise<StrataLogTexts>;

let logSource: StrataLogSource | undefined;

export function bindStrataLogSource(source: StrataLogSource | undefined): void {
  logSource = source;
  lastSearch = undefined;
}

/**
 * 作者の PC の記録を読む口。**Node の道なので動的に読む**（ブラウザ版では読まない。実装ルール7）
 */
export const desktopStrataLogSource: StrataLogSource = async () => {
  if (!canRunProcesses()) {
    return { ok: false, reason: "ブラウザ版では Strata の記録を読み込めません。" };
  }
  const { readStrataDesktopLogs } = await import("./strataLogReader.js");
  return readStrataDesktopLogs();
};

export type StrataRecovery =
  /** 今の口を見つけ、宛先を書き換えた。呼ぶ側は1回だけ試し直す */
  | { kind: "moved"; endpoint: string }
  /** 探したが見つからなかった。知らせに「起動の記録からも…」を添える */
  | { kind: "not_found" }
  /** 探さなかった（この PC の外を指す・記録を読む口が無い） */
  | { kind: "skipped" };

export interface StrataRecoveryRequest {
  /** つながらなかった宛先 */
  failedEndpoint: string;
  /** 書き換えたあとの宛先を読み直す（`strataEndpoint`。読み合いを避けるため受け取る） */
  readEndpoint: () => string;
  /** 1行のログ（作品のログか、拡張機能のログ） */
  log: (message: string) => void;
}

/**
 * 同じ宛先での探しの答えを使い回す長さ。
 *
 * 1回の実行で何十回も頼む機能（抽出のチャンクなど）は、つながらないと続けざまに失敗する。
 * そのたびに探さないための長さで、作者が Strata を起こしてから［もう一度］を押すまで
 * （アプリが立ち上がるのに十数秒はかかる）より短くしてある——長いと、起こしたのに
 * 前の「見つからない」が返る
 */
const REUSE_MS = 15_000;

let lastSearch: { endpoint: string; at: number; result: Promise<StrataRecovery> } | undefined;

/** 試験のために、前の探しの答えを忘れる */
export function forgetStrataPortSearch(): void {
  lastSearch = undefined;
}

export function recoverStrataEndpoint(request: StrataRecoveryRequest): Promise<StrataRecovery> {
  const source = logSource;
  if (!source || !isLoopbackEndpoint(request.failedEndpoint)) {
    return Promise.resolve({ kind: "skipped" });
  }
  const now = Date.now();
  if (
    lastSearch !== undefined &&
    lastSearch.endpoint === request.failedEndpoint &&
    now - lastSearch.at < REUSE_MS
  ) {
    return lastSearch.result;
  }
  const result = search(source, request).catch((error: unknown): StrataRecovery => {
    request.log(`Strata：今の口を探す途中で失敗しました（${error instanceof Error ? error.message : String(error)}）。`);
    return { kind: "not_found" };
  });
  lastSearch = { endpoint: request.failedEndpoint, at: now, result };
  return result;
}

async function search(
  source: StrataLogSource,
  request: StrataRecoveryRequest
): Promise<StrataRecovery> {
  const logs = await source();
  if (!logs.ok) {
    request.log(`Strata：起動の記録から今の口を探せませんでした。${logs.reason}`);
    return { kind: "not_found" };
  }
  // つながらなかった港は確かめるまでもない（いま失敗したばかり）
  const candidates = strataEndpointCandidates(logs.texts).filter(
    (candidate) => !sameStrataPort(candidate, request.failedEndpoint)
  );
  if (candidates.length === 0) {
    request.log("Strata：起動の記録に、今の宛先と違う口の行はありませんでした。");
    return { kind: "not_found" };
  }

  for (const candidate of candidates) {
    if (!(await answersAsStrata(candidate))) continue;
    try {
      await vscode.workspace
        .getConfiguration("novelai")
        .update("strata.endpoint", candidate, vscode.ConfigurationTarget.Global);
    } catch (error) {
      request.log(
        `Strata：今の口（${strataEndpointOrigin(candidate)}）は見つかりましたが、宛先の設定を書き換えられませんでした（${
          error instanceof Error ? error.message : String(error)
        }）。`
      );
      return { kind: "not_found" };
    }
    // 書いた値が効いているかを確かめる（ほかの所の設定が勝つと、試し直しが同じ港へ行く）
    if (request.readEndpoint() !== candidate) {
      request.log(
        `Strata：宛先を ${strataEndpointOrigin(candidate)} へ書き換えましたが、別の設定が優先されています。`
      );
      return { kind: "not_found" };
    }
    request.log(
      `Strata：口の港が変わっていたため、宛先を ${strataEndpointOrigin(request.failedEndpoint)} から ` +
        `${strataEndpointOrigin(candidate)} に書き換えました（起動の記録から読み、一覧の答えで確かめた）。`
    );
    void vscode.window.showInformationMessage(strataPortMovedMessage(request.failedEndpoint, candidate));
    return { kind: "moved", endpoint: candidate };
  }

  request.log(
    `Strata：起動の記録の口（${candidates.map(strataEndpointOrigin).join("・")}）は、Strata の形で答えませんでした。`
  );
  return { kind: "not_found" };
}

/** 候補の口の一覧が Strata の形で答えるか。**鍵は付けない**（上の決まり） */
async function answersAsStrata(endpoint: string): Promise<boolean> {
  try {
    const json = await fetchJson<unknown>({
      url: `${endpoint}/models`,
      timeoutMs: STRATA_PROBE_TIMEOUT_MS,
      label: "Strata",
      headers: strataAuthorization(undefined),
      local: true,
    });
    return isStrataProbeAnswer(200, json);
  } catch (error) {
    return error instanceof AIError && error.status !== undefined && isStrataProbeAnswer(error.status, undefined);
  }
}

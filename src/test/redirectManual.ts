import * as assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";

/**
 * **拡張機能ホストの `globalThis.fetch` が `redirect: "manual"` を守るかを、実物で確かめる**
 * （note のカードの取得。`noteCardFetch.ts` の `fetchOk`、PR #121）。
 *
 * 製品は転送を1回ずつ自分で受け、行き先が家の中の番地でないと確かめてから追う。
 * 単体テストは偽物の fetch で見ているので、**実物が `manual` を守るか**は未確認だった。
 * 新しい VS Code は `globalThis.fetch` を `@vscode/proxy-agent` の差し替えに替えている
 * （`fetchPatch.ts` の頭を参照）。守らずに転送を追う環境では、応答を捨てても
 * 転送先への問い合わせはもう起きてしまう。だから見るのは応答ではなく
 * **「転送先のサーバーに要求が届かないこと」**。
 *
 * ## 構成
 *
 * - サーバー A：302 で `Location: http://127.0.0.1:<Bのポート>/inside` を返す
 * - サーバー B：受けた要求を数える（`manual` 用と `follow` 用で数を取り分ける）
 * - 主の検査：`redirect: "manual"` で A を撃ち、B に届いた数が 0
 * - 比べ：`redirect: "follow"` で A を撃ち、B に1件届く（これが無いと、
 *   サーバーの作りが悪いだけでも「0件」で通ってしまう）
 *
 * ## 結果の読み方
 *
 * - (a) status 302 で location が読め、B が0件 → 製品が自分で転送を追える（作りどおり）
 * - (b) opaqueredirect か status 0（または例外）で B が0件 → 安全だが、
 *   製品は「行き先を確かめられない」へ倒れ、転送のあるページのカードは URL の形になる
 * - (c) B が1件以上 → 落とす（#121 の守りが効かない）
 */

/** 保険の時間切れ。ローカルの往復なので普通は数ミリ秒で終わる */
const SAFETY_MS = 10_000;
/** 要求が B へ着くのを待つ長さ。着いてから数えるのではなく、着かないことを見るので少し待つ */
const SETTLE_MS = 500;

export type RedirectClass = "followable" | "opaque" | "leaked";

export interface ManualOutcome {
  /** 例外で終わったか */
  threw: boolean;
  detail: string;
  status?: number;
  type?: string;
  redirected?: boolean;
  /** `location` ヘッダーが読めたか */
  hasLocation?: boolean;
}

export interface RedirectManualReport {
  vscodeVersion: string;
  nodeVersion: string;
  /** `http.electronFetch` の定義の有無と値（書き換えはしない） */
  electronFetch: { defined: boolean; value: unknown };
  manual: ManualOutcome;
  /** `manual` で撃ったあとに B へ届いた要求の数 */
  bHitsAfterManual: number;
  /** `follow` で撃ったあとに B へ増えた要求の数（比べ） */
  bHitsFromFollow: number;
  followStatus?: number;
}

export function classifyRedirect(report: RedirectManualReport): RedirectClass {
  if (report.bHitsAfterManual > 0) return "leaked";
  const m = report.manual;
  if (m.threw || m.type === "opaqueredirect" || m.status === 0 || m.redirected) return "opaque";
  if (m.status === 302 && m.hasLocation) return "followable";
  // 想定外の形（302 でも opaque でもない）は安全側の「確かめられない」として扱う
  return "opaque";
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  );
}

function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 実物の `globalThis.fetch` に `manual` と `follow` を撃ち、B に届いた数を返す（判定は `assertRedirectManual`） */
export async function probeRedirectManual(): Promise<RedirectManualReport> {
  let bHits = 0;
  const serverB = http.createServer((_req, res) => {
    bHits++;
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("inside");
  });
  const portB = await listen(serverB);
  const serverA = http.createServer((_req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${portB}/inside` });
    res.end();
  });
  let portA: number;
  try {
    portA = await listen(serverA);
  } catch (error) {
    await close(serverB);
    throw error;
  }
  const urlA = `http://127.0.0.1:${portA}/start`;
  try {
    // 主の検査：製品（fetchOk）と同じ撃ち方
    let manual: ManualOutcome;
    try {
      const response = await globalThis.fetch(urlA, {
        signal: AbortSignal.timeout(SAFETY_MS),
        redirect: "manual",
      });
      manual = {
        threw: false,
        detail: "",
        status: response.status,
        type: response.type,
        redirected: response.redirected,
        hasLocation: response.headers.get("location") !== null,
      };
      // 本文は使わない。接続を残さないため読み捨てる
      await response.arrayBuffer().catch(() => undefined);
    } catch (error) {
      manual = {
        threw: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    // 要求が遅れて B へ着く形も拾うため、少し待ってから数える
    await sleep(SETTLE_MS);
    const bHitsAfterManual = bHits;

    // 比べ：follow なら B に届く（届かなければ、この試験のサーバーの作りが悪い）
    let followStatus: number | undefined;
    try {
      const response = await globalThis.fetch(urlA, {
        signal: AbortSignal.timeout(SAFETY_MS),
        redirect: "follow",
      });
      followStatus = response.status;
      await response.arrayBuffer().catch(() => undefined);
    } catch {
      followStatus = undefined;
    }
    await sleep(SETTLE_MS);

    const electronFetch = vscode.workspace.getConfiguration("http").inspect("electronFetch");
    const defined =
      electronFetch !== undefined &&
      (electronFetch.globalValue !== undefined ||
        electronFetch.workspaceValue !== undefined ||
        electronFetch.workspaceFolderValue !== undefined ||
        electronFetch.defaultValue !== undefined);
    return {
      vscodeVersion: vscode.version,
      nodeVersion: process.versions.node,
      electronFetch: {
        defined,
        value: electronFetch
          ? (electronFetch.workspaceFolderValue ??
            electronFetch.workspaceValue ??
            electronFetch.globalValue ??
            electronFetch.defaultValue)
          : undefined,
      },
      manual,
      bHitsAfterManual,
      bHitsFromFollow: bHits - bHitsAfterManual,
      followStatus,
    };
  } finally {
    await close(serverA);
    await close(serverB);
  }
}

export function describeRedirectManual(report: RedirectManualReport): string {
  const kind = classifyRedirect(report);
  const label: Record<RedirectClass, string> = {
    followable: "(a) 製品が自分で転送を追える（作りどおり）",
    opaque:
      "(b) 【注意】転送の行き先を読めない。安全だが、製品は「行き先を確かめられない」へ倒れ、転送のあるページのカードは必ず URL の形になる",
    leaked: "(c) 【失敗】転送先へ要求が届いた。#121 の守りが効かない",
  };
  const m = report.manual;
  return [
    `VS Code ${report.vscodeVersion} / Node ${report.nodeVersion}`,
    `  http.electronFetch: ${
      report.electronFetch.defined ? JSON.stringify(report.electronFetch.value) : "（定義なし）"
    }`,
    `  manual : ${
      m.threw
        ? `例外 ${m.detail}`
        : `status=${m.status} type=${m.type} redirected=${m.redirected} location=${
            m.hasLocation ? "あり" : "なし"
          }`
    } / B への到達 ${report.bHitsAfterManual}件`,
    `  follow : status=${report.followStatus ?? "（失敗）"} / B への到達 ${report.bHitsFromFollow}件（比べ）`,
    `  結果   : ${label[kind]}`,
  ].join("\n");
}

export function assertRedirectManual(report: RedirectManualReport): void {
  const summary = describeRedirectManual(report);
  // 比べが先。follow で B へ届かないなら、サーバーの作りが悪く、manual の0件に意味が無い
  assert.ok(
    report.bHitsFromFollow >= 1,
    `比べ（follow）で転送先へ1件届かなかった——この試験のサーバーが転送を再現していない。manual の0件は何も証明しない\n${summary}`
  );
  assert.equal(
    report.bHitsAfterManual,
    0,
    `拡張機能ホストの fetch が manual を守らず転送を追った。#121 の守りが効かない\n${summary}`
  );
}

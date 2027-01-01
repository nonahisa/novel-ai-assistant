import { isLoopbackEndpoint } from "./loopbackHost";

/**
 * Strata の口の港を、Strata の起動の記録から読み直す決まり（vscode にも Node にも頼らない部品。
 * 設計書6.123の「繋ぎ先」）。
 *
 * 作者の頼み（2026-12-18）「港が変わる件も直してください」→ 答え「統合が自動で探す」。
 *
 * ## なぜ記録を読むのか
 *
 * アプリ版の Strata は、設定の「アプリのポート」が空欄だと、起動のたびに空いている港を選ぶ
 * （作者の PC では 47831 などになった）。統合は設定 `novelai.strata.endpoint` の港へ送るので、
 * Strata を起こし直すたびに「動いていません」になる。今の港は公式には書き出されず、
 * 手がかりはアプリの起動の記録（`%LOCALAPPDATA%\Strata\logs\desktop-YYYYMMDD-HHMMSS.log`）の
 * `[host] strata host  ·  http://127.0.0.1:47831` の1行だけである。
 *
 * ## 壊れやすさ
 *
 * 記録の形は Strata の都合で変わりうる。変わったら読めない（候補が出ない）だけにして、
 * 今までどおり「動いていません」の知らせへ落とす。**読めたものも、口が Strata の形で
 * 答えるのを確かめてから使う**（`isStrataProbeAnswer`）——記録が古い・別の港を指していても、
 * 宛先を書き換えない。
 *
 * 記録の場所を探す・読む（Node の道）は `ai/strataLogReader.ts`、確かめて書き換えるのは
 * `ai/strataPortRecovery.ts`。
 */

/** 記録の頭から読む量。本物では港の行は起動直後（7行目）に1回だけ出る */
export const STRATA_LOG_HEAD_BYTES = 64 * 1024;

/** 記録の末尾から読む量（頭の量を超える長い記録だけ）。形が変わって後ろに出るようになっても拾う */
export const STRATA_LOG_TAIL_BYTES = 64 * 1024;

/** 読む記録の数（書き換えの新しい順） */
export const STRATA_LOG_FILE_LIMIT = 3;

/** 候補の口を確かめるときの待ち時間 */
export const STRATA_PROBE_TIMEOUT_MS = 2000;

/** 探しても見つからなかったときに、つながらない知らせへ添える文 */
export const STRATA_PORT_NOT_FOUND_NOTE = "起動の記録からも今の口を見つけられませんでした。";

/**
 * 港の行の形。`strata host` のあと、区切りの記号（本物は `·`）を挟んで、同じ行に
 * この PC を指す `http://<ホスト>:<港>` が続く。
 *
 * - **区切りの前後の空白の数は決め打ちしない**（本物は2つずつ。揃えのための空白なので変わりうる）
 * - 区切りの記号は1〜3字の記号なら何でも受ける（`·` が別の文字コードで読まれて2字に化けても拾うため）
 * - 港の後ろは、道（`/`）・空白・行の終わりのどれか。字が続く行（`:42001x`）は壊れた行として捨てる
 * - ほかの見出し（`hardware`・`inference` など）の行は拾わない
 */
const HOST_LINE =
  /strata host[ \t]*[^\w\s]{1,3}[ \t]*http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(?=\/|\s|$)/i;

const MIN_PORT = 1024;
const MAX_PORT = 65535;

/**
 * 記録の文字列から、**最後に出た**正しい港の行の港を読む。無ければ undefined。
 *
 * 港の範囲の外（1024 未満・65535 超え）と形の違う行は無視する（その前の正しい行が使われる）。
 */
export function readStrataHostPort(logText: string): number | undefined {
  let found: number | undefined;
  for (const line of logText.split(/\r?\n/)) {
    const match = HOST_LINE.exec(line);
    if (!match) continue;
    const port = Number(match[2]);
    if (Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT) found = port;
  }
  return found;
}

/**
 * 港から候補の宛先を作る。ホストは記録が localhost・[::1] でも 127.0.0.1 にそろえる
 * （作者の頼みの形。どれもこの PC の中で、名前を引かずに済む）
 */
export function strataEndpointForPort(port: number): string {
  return `http://127.0.0.1:${port}/v1`;
}

/**
 * 新しい順に並べた記録の中身から、候補の宛先を作る。同じ港は1つにまとめ、港の行が無い記録は飛ばす
 */
export function strataEndpointCandidates(textsNewestFirst: readonly string[]): string[] {
  const out: string[] = [];
  for (const text of textsNewestFirst) {
    const port = readStrataHostPort(text);
    if (port === undefined) continue;
    const endpoint = strataEndpointForPort(port);
    if (!out.includes(endpoint)) out.push(endpoint);
  }
  return out;
}

/**
 * 読む記録のファイルを選ぶ。`desktop-*.log` だけを、**書き換えの新しい順**に上限まで。
 *
 * **名前の日時では並べない。** 本物では、動いているアプリの記録は起動した時の名前のまま
 * 書き足され続け、あとから二重に起こしたときの小さい記録（港の行を持たない）のほうが
 * 名前は新しい（作者の PC、2026-12-18）。書き換えの時刻が同じなら名前の新しいほうを先にする
 */
export function pickStrataLogFiles(
  entries: readonly { name: string; mtimeMs: number }[],
  limit: number = STRATA_LOG_FILE_LIMIT
): string[] {
  return entries
    .filter((entry) => /^desktop-.*\.log$/i.test(entry.name))
    .slice()
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
    .slice(0, limit)
    .map((entry) => entry.name);
}

/**
 * 候補の口の `/v1/models` の答えが Strata のものか。
 *
 * - 一覧に `owned_by: "strata"` の行がある（本物の Strata の形）
 * - 401・403（鍵を作ってある Strata。確かめには鍵を付けないので断られる）
 *
 * **状態番号と形だけで決める**（文は読まない。実装ルール5）。ほかのサーバーの
 * OpenAI 互換の一覧は `owned_by` が違うので、Strata とみなさない
 */
export function isStrataProbeAnswer(status: number, json: unknown): boolean {
  if (status === 401 || status === 403) return true;
  if (status < 200 || status >= 300) return false;
  if (typeof json !== "object" || json === null) return false;
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return false;
  return data.some(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { owned_by?: unknown }).owned_by === "string" &&
      (entry as { owned_by: string }).owned_by.toLowerCase() === "strata"
  );
}

/**
 * 2つの宛先が、この PC の中の同じ港か（localhost・127.0.0.1・::1 は同じ PC として揃える）。
 * どちらかが PC の外・読めない住所なら false
 */
export function sameStrataPort(a: string, b: string): boolean {
  const pa = loopbackPort(a);
  const pb = loopbackPort(b);
  return pa !== undefined && pa === pb;
}

function loopbackPort(endpoint: string): number | undefined {
  if (!isLoopbackEndpoint(endpoint)) return undefined;
  try {
    const url = new URL(endpoint.trim());
    if (url.port) return Number(url.port);
    return url.protocol === "https:" ? 443 : 80;
  } catch {
    return undefined;
  }
}

/** 知らせに出す宛先（道を落とした `http://127.0.0.1:47831`）。読めなければそのまま */
export function strataEndpointOrigin(endpoint: string): string {
  try {
    return new URL(endpoint.trim()).origin;
  } catch {
    return endpoint;
  }
}

/** 宛先を書き換えたときの知らせ（1回だけ出す） */
export function strataPortMovedMessage(before: string, after: string): string {
  return (
    `Strata のポート番号が変わっていたため、接続先を ${strataEndpointOrigin(before)} から ` +
    `${strataEndpointOrigin(after)} に変更しました。`
  );
}

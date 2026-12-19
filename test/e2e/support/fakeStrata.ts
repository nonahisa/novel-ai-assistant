/**
 * 偽の Strata（手元の推論エンジン。設計書6.123）。画面の自動テストが使う（設計書6.113）。
 *
 * **本物の Strata には触れない。** 2つの作り物を別々に起こす：
 *
 * 1. **口**（`startFakeStrata`）：127.0.0.1 の空いている港の小さな HTTP サーバー。アプリ版 0.2.33 の
 *    形で答える（`/v1/models` は、**モデルを下ろしたあとも** `status.value` が `loaded` のまま。
 *    `/props` は HTML）。鍵を決めておくと、合わない頼みに 401 を返す
 * 2. **エンジンのプロセス**（`startFakeStrataEngine`）：製品は Windows で「loaded と答え、かつ
 *    `strata.exe` が居る」ときだけ載せているとみなす（6.76.2 の11番）。そこで、この試験を走らせている
 *    node を `strata.exe` の名前で一時フォルダーへ写し、眠るだけで起こす。**製品に試験用の口は足さない**
 *
 * エンジンを残すと、作者が使う製品まで「Strata が載せています」と読むので、止める道を3つ重ねる：
 * `stop()`（自分が起こした PID だけ）・走りの最後の片づけ（`cleanup.ts` の台帳。引数に一時フォルダー名を
 * 含むプロセスだけ）・自分で終わる（親が居なくなったとき、または10分）。名前では止めない。
 */
import { execFile, spawn } from "node:child_process";
import { copyFile, mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { recordLaunch, stopLaunch } from "./cleanup";
import { e2eTmpRoot } from "./vscodeApp";
import { waitUntil } from "./wait";

/** 偽のモデル名（作者のモデルと取り違えない名前にする） */
export const FAKE_STRATA_MODEL = "e2e-fake-strata";

export interface FakeStrataChat {
  /** 届いた `Authorization` の見出し（無ければ空） */
  authorization: string;
  /** `response_format` が付いた頼みか（検知など。生成の試しには付かない） */
  structured: boolean;
  /** 最後の user の発言 */
  user: string;
}

/** 答えの字か、失敗の状態番号と本文 */
export type FakeStrataAnswer = string | { status: number; body: string };

export interface FakeStrata {
  /** 設定 `novelai.strata.endpoint` へ入れる宛先（`http://127.0.0.1:<port>/v1`） */
  endpoint: string;
  /** 受けた `/v1/models` の `Authorization`（古い順）。一覧・接続の確かめ・関所がここへ来る */
  modelRequests: string[];
  /** 鍵の合った `/v1/chat/completions`（古い順） */
  chats: FakeStrataChat[];
  close(): Promise<void>;
}

/**
 * 偽の Strata の口を立てる。`respond` が生成の答えを返す。
 * 検知など `structured` の頼みには JSON の文字列を返すこと
 */
export async function startFakeStrata(
  respond: (chat: FakeStrataChat) => FakeStrataAnswer,
  options: {
    /**
     * アプリで作った APIキー。渡すと、合わない頼みに 401 を返す。
     * 断る本文に**届いた見出しをそのまま入れる**——製品がそれをログへ残しても、鍵が伏せ字になるかを見るため
     */
    apiKey?: string;
  } = {}
): Promise<FakeStrata> {
  const modelRequests: string[] = [];
  const chats: FakeStrataChat[] = [];
  const server: Server = createServer((request, response) => {
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const url = request.url ?? "/";
      const authorization = request.headers.authorization ?? "";
      const sendJson = (status: number, value: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      const isModels = url.startsWith("/v1/models");
      if (isModels) modelRequests.push(authorization);
      if (options.apiKey !== undefined && authorization !== `Bearer ${options.apiKey}`) {
        sendJson(401, { error: { message: `invalid api key: ${authorization}` } });
        return;
      }
      if (isModels) {
        sendJson(200, {
          object: "list",
          data: [{ id: FAKE_STRATA_MODEL, object: "model", owned_by: "strata", status: { value: "loaded" } }],
        });
        return;
      }
      if (url.startsWith("/v1/chat/completions")) {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
          messages?: Array<{ role: string; content: unknown }>;
          response_format?: unknown;
        };
        const lastUser = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
        const chat: FakeStrataChat = {
          authorization,
          structured: body.response_format !== undefined,
          user: typeof lastUser?.content === "string" ? lastUser.content : "",
        };
        chats.push(chat);
        const answer = respond(chat);
        if (typeof answer !== "string") {
          response.writeHead(answer.status, { "content-type": "application/json" });
          response.end(answer.body);
          return;
        }
        sendJson(200, {
          id: "e2e",
          object: "chat.completion",
          model: FAKE_STRATA_MODEL,
          choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        });
        return;
      }
      // `/props` など。アプリ版は画面の HTML を返す
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>e2e</title>");
    })().catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    endpoint: `http://127.0.0.1:${port}/v1`,
    modelRequests,
    chats,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * いま誰も待っていない港を `count` 個（一度開いて閉じた港）。決め打ちの番号だと、作者のほかのアプリに
 * 当たりうる。全部を開いてから閉じるので、同じ番号は出ない
 */
export async function unusedPorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  for (const server of servers) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const ports = servers.map((server) => (server.address() as AddressInfo).port);
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  return ports;
}

/** いま居る `strata.exe` の PID（Windows だけ。ほかは空）。偽を起こす前に数えれば、本物のぶんだけが出る */
export async function strataEnginePids(): Promise<number[]> {
  if (process.platform !== "win32") return [];
  const { stdout } = await promisify(execFile)("tasklist", ["/FI", "IMAGENAME eq strata.exe", "/FO", "CSV", "/NH"], {
    windowsHide: true,
    encoding: "latin1",
  });
  return [...stdout.matchAll(/^"strata\.exe","(\d+)"/gim)].map((match) => Number(match[1]));
}

export interface FakeStrataEngine {
  /** 起こしたプロセス（Windows 以外では undefined） */
  pid: number | undefined;
  /** 自分が起こした分だけを止めて、写しも消す。何度呼んでもよい */
  stop(): Promise<void>;
}

/** 眠るだけ。標準入力が閉じたら（＝起こした側が居なくなったら）終わり、長くても10分で終わる */
const SLEEP_SCRIPT = "process.stdin.on('end',()=>process.exit()).resume();setTimeout(()=>process.exit(),600000)";

/** 偽のエンジンを起こす。Windows 以外では製品がプロセスを見ないので、何も起こさない */
export async function startFakeStrataEngine(): Promise<FakeStrataEngine> {
  if (process.platform !== "win32") return { pid: undefined, stop: async () => undefined };
  const root = await mkdtemp(path.join(e2eTmpRoot(), "novelai-e2e-strata-"));
  // 起こす前に台帳へ載せる（途中で落ちても、走りの最後の片づけが拾う）
  await recordLaunch({ root });
  const executable = path.join(root, "strata.exe");
  let pid: number | undefined;
  let stopped: Promise<void> | undefined;
  let kill: () => Promise<void> = async () => undefined;
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      await kill();
      await stopLaunch({ root });
    })());
  try {
    await copyFile(process.execPath, executable);
    // vitest が子へ渡す node の指定を継がせない（眠るだけの命令に要らない部品を読みに行く）
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const child = spawn(executable, ["-e", SLEEP_SCRIPT], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true, env });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    let failed: Error | undefined;
    child.once("error", (error) => (failed = error));
    kill = async () => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      child.kill();
      await exited;
    };
    pid = child.pid;
    await waitUntil(
      async () => {
        if (failed) throw failed;
        return pid !== undefined && (await strataEnginePids()).includes(pid);
      },
      "偽の strata.exe がプロセスの一覧に出る",
      15_000
    );
  } catch (error) {
    await stop();
    throw error;
  }
  return { pid, stop };
}

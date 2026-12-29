/**
 * 作り物の Google（ログインの口と Drive の口）を、127.0.0.1 の http サーバーとして立てる
 * （画面の自動テストが Google ドライブの同期を押して確かめるため。設計書5.10.9・6.113）。
 *
 * **本物の Google へは一度も出ない。** 製品は環境変数 `NOVELAI_E2E_GOOGLE_BASE`
 * （`src/core/googleTestEndpoint.ts`）でこのサーバーへ向く。道の頭にもとのホスト名が付いて届く
 * （`/www.googleapis.com/drive/v3/files?…`）ので、もとの URL へ組み直して、単体の作り物
 * （`unit/support/fakeDrive.ts`・`fakeGoogleAuth.ts`）へそのまま渡す——口の書式の照らし
 * （q の形・multipart・PKCE）は単体と同じものを使う。
 *
 * - 承認の頁（`/accounts.google.com/o/oauth2/v2/auth`）は、作者が［続行］を押したまねで
 *   戻り先（製品の待ち受け）への 302 を返す。製品は試験の宛先のときだけブラウザを開かずに
 *   これを叩く（`features/googleDriveAuth.ts` の `consentWithoutBrowser`）
 * - アクセストークンは発行したものを全部覚え、Drive の作り物の正しいトークンへ付け替えて渡す
 *   （2台が別々にログインしても同じドライブを使えるように）
 * - Google のホストで始まらない要求は `strays` に残して 404（外へ出ようとした道の見張り）
 * - `setOffline(true)` で、届いた要求の接続をすぐ壊す（ネットが切れたまね。番号は変えない）
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { GOOGLE_TOKEN_ENDPOINT } from "../../../src/core/googleOAuth";
import { GOOGLE_TEST_BASE_ENV, originalGoogleUrl } from "../../../src/core/googleTestEndpoint";
import { createFakeDrive, type FakeDrive } from "../../unit/support/fakeDrive";
import { createFakeGoogle } from "../../unit/support/fakeGoogleAuth";

/** 作り物が受けるクライアント ID（製品の「クライアント ID を入れる」へ打つ値。形は本物と同じ） */
export const FAKE_GOOGLE_CLIENT_ID = "100000000000-e2efake.apps.googleusercontent.com";

/** Drive の作り物の中で正しいとするトークン（発行したトークンはここへ付け替える） */
const DRIVE_TOKEN = "e2e-drive-token";

export interface FakeGoogleRequest {
  method: string;
  /** もとの Google の URL（組み直したもの）。Google でなければ受けた道そのまま */
  url: string;
  /** `auth`・`token`・Drive の操作（`list`・`createFolder`・`upload`・`update`・`read`）・`stray`・`offline` */
  op: string;
  status: number;
}

export interface FakeGoogleServer {
  /** `http://127.0.0.1:<番号>`（製品の環境変数へ渡す値） */
  base: string;
  drive: FakeDrive;
  google: ReturnType<typeof createFakeGoogle>;
  /** 受けた要求（順に） */
  requests: FakeGoogleRequest[];
  /** Google のホストで始まらない要求（外へ出ようとした道。0 のはず） */
  strays: string[];
  /** ネットが切れたまね（届いた接続をすぐ壊す） */
  setOffline(offline: boolean): void;
  /** 起こす VS Code へ渡す環境変数 */
  env(): Record<string, string>;
  /** 数を控えてから増えた分だけ数える（ファイルの中の前の件を数えないため） */
  countSince(mark: number, op?: string): number;
  close(): Promise<void>;
}

export async function startFakeGoogleServer(): Promise<FakeGoogleServer> {
  const drive = createFakeDrive({ token: DRIVE_TOKEN });
  const issued = new Set<string>();
  const google = createFakeGoogle({ clientId: FAKE_GOOGLE_CLIENT_ID, onAccessToken: (token) => issued.add(token) });
  const requests: FakeGoogleRequest[] = [];
  const strays: string[] = [];
  const sockets = new Set<Socket>();
  let offline = false;

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const rawPath = req.url ?? "/";
    if (offline) {
      requests.push({ method, url: rawPath, op: "offline", status: 0 });
      req.socket.destroy();
      return;
    }
    const body = await readBody(req);
    const original = originalGoogleUrl(rawPath);
    const record = (op: string, status: number) => requests.push({ method, url: original ?? rawPath, op, status });
    if (!original) {
      strays.push(`${method} ${rawPath}`);
      record("stray", 404);
      res.writeHead(404).end();
      return;
    }
    const url = new URL(original);

    if (url.host === "accounts.google.com" && url.pathname === "/o/oauth2/v2/auth") {
      // 単体の作り物の承認の画面へ渡し、届いた戻りの道を製品の待ち受けへの 302 にする
      const listener = await google.listen();
      const opened = await google.openBrowser(original).catch(() => false);
      const delivered = opened
        ? await Promise.race([listener.next(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3_000))])
        : undefined;
      await listener.close();
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      if (!delivered) {
        record("auth", 200);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("作り物の承認の画面（戻りを返しません）");
        return;
      }
      record("auth", 302);
      res.writeHead(302, { Location: `${redirectUri}${delivered.path}` }).end();
      return;
    }

    if (`${url.origin}${url.pathname}` === GOOGLE_TOKEN_ENDPOINT) {
      if (method !== "POST") {
        record("token", 400);
        res.writeHead(400).end();
        return;
      }
      try {
        const answer = await google.fetch(GOOGLE_TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": String(req.headers["content-type"] ?? "") },
          body: new TextDecoder().decode(body),
        });
        record("token", answer.status);
        res.writeHead(answer.status, { "Content-Type": "application/json" }).end(await answer.text());
      } catch {
        // 単体の作り物の「ネットの失敗」のまね。接続を壊す
        record("token", 0);
        req.socket.destroy();
      }
      return;
    }

    if (url.host === "www.googleapis.com") {
      const headers: Record<string, string> = {};
      const auth = String(req.headers.authorization ?? "");
      const bearer = auth.replace(/^Bearer /, "");
      // 発行したトークンなら、Drive の作り物の正しいトークンへ付け替える。知らないものはそのまま（401）
      headers.Authorization = issued.has(bearer) ? `Bearer ${DRIVE_TOKEN}` : auth;
      const contentType = req.headers["content-type"];
      if (contentType) headers["Content-Type"] = String(contentType);
      // 分けて送る口の決まり（大きさ・位置）は、作り物が見る
      for (const name of ["Content-Range", "X-Upload-Content-Type", "X-Upload-Content-Length"]) {
        const value = req.headers[name.toLowerCase()];
        if (value) headers[name] = String(value);
      }
      // フォルダーを作る本文は JSON の文字列、送る・更新はバイト（単体の作り物が読む形に合わせる）
      const sendBody =
        body.length === 0 ? undefined : contentType && /application\/json/.test(String(contentType)) ? new TextDecoder().decode(body) : body;
      const before = drive.requests.length;
      try {
        const answer = await drive.fetch(original, { method, headers, body: sendBody });
        const op = drive.requests[before]?.op ?? "unknown";
        record(op, answer.status);
        const passed: Record<string, string> = {};
        for (const name of ["Location", "Range"]) {
          const value = answer.headers.get(name);
          if (value) passed[name] = value;
        }
        res.writeHead(answer.status, { "Content-Type": "application/json", ...passed }).end(new Uint8Array(await answer.arrayBuffer()));
      } catch {
        record(drive.requests[before]?.op ?? "unknown", 0);
        req.socket.destroy();
      }
      return;
    }

    strays.push(`${method} ${original}`);
    record("stray", 404);
    res.writeHead(404).end();
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base,
    drive,
    google,
    requests,
    strays,
    setOffline(next) {
      offline = next;
      // 生きている接続（keep-alive）も切る。残すと、切れたあとも前の接続で届いてしまう
      if (next) for (const socket of sockets) socket.destroy();
    },
    env: () => ({ [GOOGLE_TEST_BASE_ENV]: base }),
    countSince(mark, op) {
      return requests.slice(mark).filter((request) => op === undefined || request.op === op).length;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * **流す前に、ビルドに試験の口が入っていることを確かめる。** 口の無い古い dist で流すと、
 * ログインで作者の本物のブラウザに Google の画面が開き、送る先も本物になる
 */
export async function assertBuildHasGoogleTestBase(repositoryRoot: string): Promise<void> {
  const bundle = await readFile(path.join(repositoryRoot, "dist", "extension.js"), "utf8").catch(() => "");
  if (!bundle.includes(GOOGLE_TEST_BASE_ENV)) {
    throw new Error(`dist/extension.js に ${GOOGLE_TEST_BASE_ENV} がありません。先に npm run build をしてください（本物の Google へ出ないように止めました）`);
  }
}

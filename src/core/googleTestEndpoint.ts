/**
 * Google の宛先を、手元の作り物のサーバーへ向け替える試験の口（設計書5.10.9）。
 *
 * 画面の自動テスト（`test/e2e/`）が、本物の Google へ一度も出ずにログイン・送る・受け取るを
 * 押して確かめるためのもの。**利用者の動きは変わらない**——環境変数
 * `NOVELAI_E2E_GOOGLE_BASE` が無ければ、何もしない。
 *
 * - 受けるのは `http://127.0.0.1[:番号]` と `http://localhost[:番号]` だけ。ほかの値は使わない
 *   （向け替えた先へアクセストークンと refresh token が届くので、ほかの機械へ送らないため）
 * - 向け替える形：`https://<Google のホスト>/<道>` → `<土台>/<Google のホスト>/<道>`。
 *   作り物のサーバーは道の頭のホスト名で、どの口への要求かを読む
 * - 口が有効なあいだに Google の3つのホスト以外へ行こうとしたら、投げて止める（試験の中で
 *   外へ出ようとした道を見つけるため。黙って本物へ送らない）
 *
 * `vscode`・`node:` は読まない（ブラウザ版の束にも入る。環境変数を読めない束では、
 * 呼び手が値を渡さないので口が無いのと同じになる）。
 */

/** 環境変数の名前（`NOVELAI_` の流儀。`VSCODE_` で始めると試験の起こし方が消す） */
export const GOOGLE_TEST_BASE_ENV = "NOVELAI_E2E_GOOGLE_BASE";

/** 向け替える Google のオリジン（`googleOAuth.ts`・`driveApi.ts` の定数の頭） */
export const GOOGLE_ORIGINS: readonly string[] = [
  "https://accounts.google.com",
  "https://oauth2.googleapis.com",
  "https://www.googleapis.com",
];

export type GoogleTestBase =
  | { kind: "none" }
  | { kind: "base"; origin: string }
  /** 値はあったが使わない（localhost でない・形が違う）。理由はログ用 */
  | { kind: "rejected"; reason: string };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

/** 環境変数の値を読む。空・未設定は `none` */
export function readGoogleTestBase(value: string | undefined): GoogleTestBase {
  const raw = value?.trim();
  if (!raw) return { kind: "none" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: "rejected", reason: "URL の形ではありません" };
  }
  // 頭の一致で見ると `http://localhost.example.com` や `http://127.0.0.1@example.com` を通してしまう
  if (url.protocol !== "http:") return { kind: "rejected", reason: "http:// ではありません" };
  if (!LOOPBACK_HOSTS.has(url.hostname)) return { kind: "rejected", reason: "127.0.0.1 か localhost ではありません" };
  if (url.username !== "" || url.password !== "") return { kind: "rejected", reason: "利用者名が入っています" };
  if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "" || url.hash !== "") {
    return { kind: "rejected", reason: "道や問い合わせが付いています（土台だけにしてください）" };
  }
  return { kind: "base", origin: url.origin };
}

/**
 * Google の URL を土台へ向け替える。Google の3つのホスト以外は投げる
 * （口が有効なあいだに外へ出ようとした道を、黙って通さない）
 */
export function redirectGoogleUrl(rawUrl: string, baseOrigin: string): string {
  const url = new URL(rawUrl);
  if (!GOOGLE_ORIGINS.includes(url.origin)) {
    throw new Error(`試験の宛先が有効なあいだは、Google の外へは送りません（${url.origin}）`);
  }
  return `${baseOrigin}/${url.host}${url.pathname}${url.search}`;
}

/**
 * 作り物のサーバーが受けた道から、もとの Google の URL を組み直す（作り物の側で使う）。
 * Google のホストで始まらなければ undefined
 */
export function originalGoogleUrl(requestPath: string): string | undefined {
  const match = requestPath.match(/^\/([^/?#]+)(\/[^#]*)?$/);
  if (!match) return undefined;
  const origin = `https://${match[1]}`;
  if (!GOOGLE_ORIGINS.includes(origin)) return undefined;
  return `${origin}${match[2] ?? "/"}`;
}

/**
 * 承認の頁が返した戻り先（Location）が、この機械の待ち受け（`http://127.0.0.1:<番号>/…`）か。
 * 試験の口ではブラウザを開かずに戻り先をこちらから叩くので、ほかへは叩きに行かない
 */
export function isLoopbackRedirect(location: string | null | undefined): boolean {
  if (!location) return false;
  try {
    const url = new URL(location);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== "" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

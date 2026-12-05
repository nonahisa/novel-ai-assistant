import { describe, expect, test } from "vitest";
import { GOOGLE_AUTH_ENDPOINT, GOOGLE_TOKEN_ENDPOINT } from "../../../src/core/googleOAuth";
import {
  isLoopbackRedirect,
  originalGoogleUrl,
  readGoogleTestBase,
  redirectGoogleUrl,
} from "../../../src/core/googleTestEndpoint";

/**
 * Google の宛先を手元の作り物へ向け替える試験の口（設計書5.10.9）。
 * 鍵をほかの機械へ送らないよう、受けるのは loopback の土台だけ
 */
describe("readGoogleTestBase", () => {
  test("未設定・空は口が無い", () => {
    expect(readGoogleTestBase(undefined)).toEqual({ kind: "none" });
    expect(readGoogleTestBase("  ")).toEqual({ kind: "none" });
  });

  test("http://127.0.0.1 と http://localhost は番号つきで受ける（末尾の / は落とす）", () => {
    expect(readGoogleTestBase("http://127.0.0.1:43210")).toEqual({ kind: "base", origin: "http://127.0.0.1:43210" });
    expect(readGoogleTestBase("http://localhost:8080/")).toEqual({ kind: "base", origin: "http://localhost:8080" });
    expect(readGoogleTestBase("http://127.0.0.1")).toEqual({ kind: "base", origin: "http://127.0.0.1" });
  });

  test.each([
    ["https://127.0.0.1:43210", "https は受けない（作り物は http）"],
    ["http://localhost.evil.example:80", "頭が localhost でもほかのホスト"],
    ["http://127.0.0.1@evil.example", "利用者名に見せかけたほかのホスト"],
    ["http://user:pw@127.0.0.1:80", "利用者名つき"],
    ["http://127.0.0.2:80", "127.0.0.1 以外の loopback も受けない"],
    ["http://192.168.1.10:80", "家の中の別の機械"],
    ["https://www.googleapis.com", "本物の Google"],
    ["http://127.0.0.1:80/drive", "道つき"],
    ["http://127.0.0.1:80/?x=1", "問い合わせつき"],
    ["127.0.0.1:80", "URL の形でない"],
  ])("%s は使わない（%s）", (value) => {
    expect(readGoogleTestBase(value).kind).toBe("rejected");
  });
});

describe("redirectGoogleUrl・originalGoogleUrl", () => {
  const base = "http://127.0.0.1:43210";

  test("3つの口を土台の下へ向け替え、作り物の側で元へ戻せる", () => {
    const urls = [
      `${GOOGLE_AUTH_ENDPOINT}?client_id=a&state=b`,
      GOOGLE_TOKEN_ENDPOINT,
      "https://www.googleapis.com/drive/v3/files?q=%27root%27+in+parents",
      "https://www.googleapis.com/upload/drive/v3/files/id-1?uploadType=media",
    ];
    for (const url of urls) {
      const redirected = redirectGoogleUrl(url, base);
      expect(redirected.startsWith(`${base}/`)).toBe(true);
      expect(originalGoogleUrl(redirected.slice(base.length))).toBe(url);
    }
  });

  test("口が有効なあいだに Google の外へ行こうとしたら投げる", () => {
    expect(() => redirectGoogleUrl("https://example.com/drive/v3/files", base)).toThrow(/Google の外/);
    expect(() => redirectGoogleUrl("https://generativelanguage.googleapis.com/v1beta", base)).toThrow(/Google の外/);
    expect(() => redirectGoogleUrl("http://www.googleapis.com/drive/v3/files", base)).toThrow(/Google の外/);
  });

  test("作り物の側は Google のホストで始まらない道を読まない", () => {
    expect(originalGoogleUrl("/example.com/x")).toBeUndefined();
    expect(originalGoogleUrl("/")).toBeUndefined();
  });
});

describe("isLoopbackRedirect", () => {
  test("この機械の待ち受けだけを叩く", () => {
    expect(isLoopbackRedirect("http://127.0.0.1:50123/?code=c&state=s")).toBe(true);
    expect(isLoopbackRedirect("http://127.0.0.1/?code=c")).toBe(false);
    expect(isLoopbackRedirect("http://localhost:50123/?code=c")).toBe(false);
    expect(isLoopbackRedirect("https://evil.example/?code=c")).toBe(false);
    expect(isLoopbackRedirect(null)).toBe(false);
  });
});

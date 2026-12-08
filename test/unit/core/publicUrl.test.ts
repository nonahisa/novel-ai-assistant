import { describe, expect, it } from "vitest";
import { isPrivateAddress, publicHttpsRefusal } from "../../../src/core/publicUrl";

/**
 * 原稿（note）のカードの問い合わせ先の決まり（作者の答え 2026-12-08。設計書6.69）。
 *
 * https の、家の外のサイトだけに問い合わせる。家の中の番地・名前と http は断る。
 * 数字の書き方の変種（10進・16進・8進・省略）は WHATWG の URL が正規化した
 * hostname で判定するので、ここで全部断れることを見る。
 */

describe("問い合わせてよい URL の判定", () => {
  const refused = [
    // http とそのほかの scheme
    "http://example.com/a",
    "ftp://example.com/a",
    "file:///C:/a.txt",
    "javascript:alert(1)",
    "data:text/html,a",
    "読めない URL",
    // 名前
    "https://localhost/",
    "https://LOCALHOST:8080/",
    "https://localhost./",
    "https://app.localhost/",
    "https://printer.local/",
    "https://nas.LOCAL./x",
    // IPv4 の家の中の番地
    "https://127.0.0.1/",
    "https://127.5.6.7/",
    "https://0.0.0.0/",
    "https://10.0.0.1/",
    "https://10.255.255.255/",
    "https://172.16.0.1/",
    "https://172.31.255.255/",
    "https://192.168.1.1/",
    "https://169.254.169.254/latest/meta-data/",
    // 数字の書き方の変種（どれも 127.0.0.1 などに正規化される）
    "https://2130706433/",
    "https://0x7f.0.0.1/",
    "https://0x7f000001/",
    "https://0177.0.0.1/",
    "https://127.1/",
    "https://127.0.0.1./",
    "https://%31%32%37.0.0.1/",
    "https://１２７.０.０.１/",
    "https://0xa9fea9fe/",
    // 利用者名を付けて外のサイトに見せかけた形
    "https://example.com@127.0.0.1/",
    // IPv6
    "https://[::1]/",
    "https://[0:0:0:0:0:0:0:1]/",
    "https://[::]/",
    "https://[fe80::1]/",
    "https://[febf::1]/",
    "https://[fc00::1]/",
    "https://[fd12:3456::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:7f00:1]/",
    "https://[::ffff:192.168.0.1]/",
    "https://[::ffff:a9fe:a9fe]/",
  ];

  for (const url of refused) {
    it(`断る：${url}`, () => {
      expect(publicHttpsRefusal(url)).toBeTypeOf("string");
    });
  }

  const allowed = [
    "https://example.com/a",
    "https://note.com/user/n/n123",
    "https://www.youtube.com/watch?v=abc",
    "https://x.com/user/status/1",
    "https://cdn.example.jp:8443/thumb.png",
    "https://93.184.216.34/",
    // 境目のすぐ外
    "https://172.15.255.255/",
    "https://172.32.0.1/",
    "https://11.0.0.1/",
    "https://192.169.0.1/",
    "https://169.255.0.1/",
    "https://128.0.0.1/",
    "https://[2001:db8::1]/",
    "https://[fec0::1]/",
    "https://[::ffff:93.184.216.34]/",
    // 名前に localhost・local が含まれるだけのもの
    "https://localhost.example.com/",
    "https://local.example.com/",
    "https://mylocal/",
  ];

  for (const url of allowed) {
    it(`通す：${url}`, () => {
      expect(publicHttpsRefusal(url)).toBeUndefined();
    });
  }
});

describe("名前を引いた先の番地の判定", () => {
  it("家の中の番地を見分ける（IPv4・IPv6・IPv4 を写した IPv6）", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.0.10",
      "169.254.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fe80::abcd%12",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::FFFF:10.0.0.1",
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it("外の番地は通す", () => {
    for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::6810:84e5", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });
});

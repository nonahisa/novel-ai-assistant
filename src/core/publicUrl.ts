/**
 * 問い合わせてよい URL の決まり：**https の、家の外のサイトだけ**
 * （作者の答え 2026-12-08。設計書6.69「題名と絵の問い合わせ」）。
 *
 * 原稿（note）のカードは、外のページの書き方（転送・`og:image`）しだいで
 * 行き先が決まる。行き先を絞らないと、作者の家の中の機械（ルーター・NAS・
 * 手元で動いているサーバー）へ問い合わせが飛びうる。そこで次を断る。
 *
 * - https 以外（http も含む）
 * - 名前：`localhost`・`*.localhost`・`.local` で終わる名前
 * - IPv4：0.0.0.0/8・10/8・127/8・169.254/16・172.16/12・192.168/16
 * - IPv6：`::`・`::1`・fe80::/10・fc00::/7・IPv4 を写した形（`::ffff:a.b.c.d`）は写した IPv4 で判定
 *
 * URL の解析は WHATWG の `URL` に任せる。`2130706433`・`0x7f.0.0.1`・`0177.0.0.1`・
 * `127.1`・全角の数字・`%31…` などの書き方は、`URL` が `hostname` を
 * `127.0.0.1` へ正規化してから渡すので、ここでは正規化された形だけを見ればよい。
 *
 * 名前を引いた先の番地（DNS）は、ここでは見ない（引く口は呼ぶ側。`isPrivateAddress`
 * を使う）。vscode にも `node:` にも触れない（ブラウザ版でも読める。実装ルール7）。
 */

/** 断るなら理由（ログに残す文）。通すなら undefined */
export function publicHttpsRefusal(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "URL として読み込めない";
  }
  if (parsed.protocol !== "https:") {
    return `https でない（${parsed.protocol.replace(/:$/, "")}）`;
  }
  return hostRefusal(parsed.hostname);
}

/** `URL.hostname`（IPv6 は角括弧つき）を見る */
function hostRefusal(hostname: string): string | undefined {
  // 末尾の点（`localhost.`）は同じ名前を指すので落としてから見る
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "") return "行き先の名前が無い";
  if (host === "localhost" || host.endsWith(".localhost")) return "家の中の名前（localhost）";
  if (host.endsWith(".local")) return "家の中の名前（.local）";
  if (host.startsWith("[") && host.endsWith("]")) {
    return isPrivateAddress(host.slice(1, -1)) ? "家の中の番地（IPv6）" : undefined;
  }
  // `URL` は数字だけの名前を IPv4 の4つ組に直してある。4つ組でなければ名前として通す
  if (parseIpv4(host)) {
    return isPrivateAddress(host) ? "家の中の番地（IPv4）" : undefined;
  }
  return undefined;
}

/**
 * 番地（IPv4 の4つ組か IPv6。角括弧なし）が家の中を指すか。
 * 名前を引いた先の番地を確かめるのにも使う。読めない形は false（名前の判定に任せる）。
 */
export function isPrivateAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return isPrivateIpv4(v4);
  const v6 = parseIpv6(address);
  if (v6) return isPrivateIpv6(v6);
  return false;
}

/** 10進の4つ組（`URL` が正規化した形・DNS の答えの形）だけを読む */
function parseIpv4(text: string): number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const value = Number(part);
    if (value > 255) return undefined;
    bytes.push(value);
  }
  return bytes;
}

function isPrivateIpv4([a, b]: number[]): boolean {
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10/8
    a === 127 || // 127/8
    (a === 169 && b === 254) || // 169.254/16（リンクローカル。クラウドの設定の口もここ）
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12
    (a === 192 && b === 168) // 192.168/16
  );
}

/** IPv6 を16バイトに読む。`%` の後ろ（ゾーン）は落とす。末尾の IPv4 の形も読む */
function parseIpv6(text: string): number[] | undefined {
  let rest = text.replace(/%.*$/, "").toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(rest)) return undefined;
  if (rest.includes(".")) {
    // 末尾の `a.b.c.d` を16進の2組に書き直してから、ふつうの形として読む
    const lastColon = rest.lastIndexOf(":");
    const v4 = lastColon < 0 ? undefined : parseIpv4(rest.slice(lastColon + 1));
    if (!v4) return undefined;
    const hex = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);
    rest = `${rest.slice(0, lastColon + 1)}${hex(v4[0], v4[1])}:${hex(v4[2], v4[3])}`;
  }
  const halves = rest.split("::");
  if (halves.length > 2) return undefined;
  const readGroups = (part: string): string[] => (part === "" ? [] : part.split(":"));
  const head = readGroups(halves[0]);
  const back = halves.length === 2 ? readGroups(halves[1]) : [];
  const groups: number[] = [];
  const toNumbers = (list: string[]): number[] | undefined => {
    const out: number[] = [];
    for (const group of list) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const headNumbers = toNumbers(head);
  const backNumbers = toNumbers(back);
  if (!headNumbers || !backNumbers) return undefined;
  if (halves.length === 2) {
    const fill = 8 - headNumbers.length - backNumbers.length;
    if (fill < 1) return undefined;
    groups.push(...headNumbers, ...new Array<number>(fill).fill(0), ...backNumbers);
  } else {
    groups.push(...headNumbers);
  }
  if (groups.length !== 8) return undefined;
  const bytes: number[] = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  return bytes;
}

function isPrivateIpv6(bytes: number[]): boolean {
  const firstTenZero = bytes.slice(0, 10).every((b) => b === 0);
  // IPv4 を写した形（::ffff:a.b.c.d）は、写した IPv4 で判定する
  if (firstTenZero && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPrivateIpv4(bytes.slice(12));
  }
  const allZeroBut = (last: number) =>
    bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === last;
  if (allZeroBut(0) || allZeroBut(1)) return true; // `::`・`::1`
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7
  return false;
}

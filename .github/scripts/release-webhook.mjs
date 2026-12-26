// 小説と創作ツールの部屋の案内BOT（novel-ai-community-bot 1.4.63）から作った写し。直さずに、ボットのリポジトリで作り直して写す

// src/tools/releaseWebhookMain.ts
import { readFileSync } from "node:fs";

// src/features/testRequests.ts
var TEST_ITEMS_HEADING = "\u8A66\u3057\u3066\u307B\u3057\u3044\u3053\u3068";
var TEST_ITEMS_MAX = 5;
var TEST_ITEM_TEXT_MAX = 500;
var HEADING_RE = new RegExp(`^#{2,3}\\s*${TEST_ITEMS_HEADING}\\s*$`);
function aboveRule(body) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex((l) => /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l));
  return cut >= 0 ? lines.slice(0, cut) : lines;
}
function sectionRange(lines) {
  const start = lines.findIndex((l) => HEADING_RE.test(l.trim()));
  if (start < 0) return null;
  let end = lines.length;
  for (let k = start + 1; k < lines.length; k++) {
    if (/^#{1,6}\s/.test(lines[k] ?? "")) {
      end = k;
      break;
    }
  }
  return { start, end };
}
function extractTestItems(body) {
  const lines = aboveRule(body);
  const range = sectionRange(lines);
  if (!range) return [];
  const items = [];
  for (const raw of lines.slice(range.start + 1, range.end)) {
    const bullet = /^\s{0,1}[-*・]\s+(.*)$/.exec(raw);
    if (bullet) {
      items.push((bullet[1] ?? "").trim());
    } else if (/^\s{2,}\S/.test(raw) && items.length) {
      items[items.length - 1] = `${items[items.length - 1]} ${raw.trim()}`;
    }
  }
  return items.filter(Boolean).slice(0, TEST_ITEMS_MAX).map((t) => [...t].length > TEST_ITEM_TEXT_MAX ? `${[...t].slice(0, TEST_ITEM_TEXT_MAX - 1).join("")}\u2026` : t);
}
function dropTestSection(body) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const range = sectionRange(aboveRule(body));
  if (!range) return body;
  lines.splice(range.start, range.end - range.start);
  return lines.join("\n");
}

// src/features/releaseNotes.ts
var POST_MAX = 1900;
function extractCredits(body) {
  const names = [];
  for (const m of body.matchAll(/[（(]#(?:機能の種|不具合の報告)より[。．]?([^）)]*)[）)]/g)) {
    const inner = m[1] ?? "";
    for (const part of inner.split(/[、，,]/)) {
      const who = /^\s*(?:提案|議論|報告)\s*[:：]\s*(.*)$/.exec(part);
      if (!who) continue;
      for (const raw of (who[1] ?? "").split("\u30FB")) {
        const name = raw.trim().replace(/さん$/, "").trim();
        if (name && !names.includes(name)) names.push(name);
      }
    }
  }
  return names;
}
function cleanReleaseBody(body, tag) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex((l) => /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l));
  const kept = (cut >= 0 ? lines.slice(0, cut) : lines).filter((l) => !/Generated with \[?Claude Code/i.test(l) && !/^\s*(?:[-*]\s*)?SHA-256\s*[：:]/.test(l));
  const version = tag.replace(/^v/, "");
  const noVersionHeading = kept.filter((l) => !new RegExp(`^#{1,6}\\s*v?${version.replace(/\./g, "\\.")}\\s*$`).test(l.trim()));
  return noVersionHeading.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
function jstDay(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t + 9 * 36e5).toISOString().slice(0, 10);
}
function splitByLines(text) {
  const out = [];
  let cur = "";
  for (const line of text.split("\n")) {
    const piece = line.length > POST_MAX ? line.slice(0, POST_MAX - 1) + "\u2026" : line;
    const next = cur ? `${cur}
${piece}` : piece;
    if (next.length > POST_MAX && cur) {
      out.push(cur);
      cur = piece;
    } else {
      cur = next;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}
var TEST_UNTIL = { "nonahisa/rittoku-ime": "1.0.0" };
function versionBefore(version, until) {
  const nums = (v) => v.replace(/^v/, "").split("-")[0].split(".").map((x) => Number(x) || 0);
  const a = nums(version);
  const b = nums(until);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}
function testingUntil(repo, tag) {
  const until = TEST_UNTIL[repo];
  return until && versionBefore(tag, until) ? until : null;
}
function testStageLine(r) {
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\//.exec(r.url)?.[1];
  const until = repo ? testingUntil(repo, r.tag) : null;
  return until ? `-# \u30C6\u30B9\u30C8\u4E2D\u3067\u3059\uFF08${until} \u307E\u3067\uFF09` : null;
}
var TESTS_BELOW_NOTE = "\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u3067\u8A66\u3057\u3066\u307B\u3057\u3044\u3053\u3068\u3092\u3001\u3053\u306E\u3059\u3050\u4E0B\u306B\u4E26\u3079\u307E\u3059\u3002\u8A66\u3057\u305F\u3089\u3001\u30DC\u30BF\u30F3\u3067\u6559\u3048\u3066\u304F\u3060\u3055\u3044\u3002";
var TESTS_LATER_NOTE = "\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u3067\u8A66\u3057\u3066\u307B\u3057\u3044\u3053\u3068\u306F\u3001\u3053\u306E\u3042\u3068\u6848\u5185BOT \u304C\u3001\u3053\u306E\u4E0B\u306B\u30DC\u30BF\u30F3\u4ED8\u304D\u3067\u4E26\u3079\u307E\u3059\u3002\u8A66\u3057\u305F\u3089\u3001\u30DC\u30BF\u30F3\u3067\u6559\u3048\u3066\u304F\u3060\u3055\u3044\u3002";
function formatReleasePost(product, r, opts = {}) {
  const version = r.tag.replace(/^v/, "");
  const day = jstDay(r.publishedAt);
  const hasTests = !!opts.testsBelow && extractTestItems(r.body).length > 0;
  const body = cleanReleaseBody(hasTests ? dropTestSection(r.body) : r.body, r.tag);
  const credits = extractCredits(r.body);
  const lead = opts.lead?.length ? [...opts.lead, ""] : [];
  const stage = testStageLine(r);
  const beta = stage ? [stage] : r.prerelease ? ["-# \u8A66\u7528\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\uFF08\u30D9\u30FC\u30BF\uFF09\u3067\u3059"] : [];
  const parts = [`## ${product} ${version}`, ...day ? [`-# ${day} \u516C\u958B`] : [], ...beta, "", ...lead, body || "\uFF08\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u306E\u30CE\u30FC\u30C8\u306B\u306F\u3001\u5909\u308F\u3063\u305F\u3053\u3068\u304C\u66F8\u304B\u308C\u3066\u3044\u307E\u305B\u3093\uFF09"];
  if (credits.length) parts.push("", `\u5354\u529B\u3057\u3066\u304F\u3060\u3055\u3063\u305F\u65B9\uFF1A${credits.map((n) => `${n}\u3055\u3093`).join("\u30FB")}\uFF08\u3042\u308A\u304C\u3068\u3046\u3054\u3056\u3044\u307E\u3059\uFF09`);
  if (hasTests) parts.push("", opts.testsNote ?? TESTS_BELOW_NOTE);
  parts.push("", `-# \u304F\u308F\u3057\u304F\u306F <${r.url}>`);
  return splitByLines(parts.join("\n"));
}
function demoteHeadings(body) {
  return body.split("\n").map((line) => {
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    return m ? `**${m[1]}**` : line;
  }).join("\n");
}
function formatBundledReleasePost(product, releases, opts = {}) {
  const [only] = releases;
  if (releases.length <= 1) return only ? formatReleasePost(product, only, opts) : [];
  const versions = releases.map((r) => r.tag.replace(/^v/, ""));
  const days = [...new Set(releases.map((r) => jstDay(r.publishedAt)).filter(Boolean))];
  const lead = opts.lead?.length ? [...opts.lead, ""] : [];
  const stage = [...releases].reverse().map(testStageLine).find((x) => x !== null);
  const beta = stage ? [stage] : releases.some((r) => r.prerelease) ? ["-# \u8A66\u7528\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\uFF08\u30D9\u30FC\u30BF\uFF09\u3092\u542B\u307F\u307E\u3059"] : [];
  const parts = [`## ${product} ${versions.join("\u30FB")}`, ...days.length ? [`-# ${days.join("\u30FB")} \u516C\u958B`] : [], ...beta, "", ...lead];
  let anyTests = false;
  const credits = [];
  for (const r of [...releases].reverse()) {
    const hasTests = !!opts.testsBelow && extractTestItems(r.body).length > 0;
    anyTests ||= hasTests;
    const body = demoteHeadings(cleanReleaseBody(hasTests ? dropTestSection(r.body) : r.body, r.tag));
    parts.push(`### ${r.tag.replace(/^v/, "")}`, body || "\uFF08\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u306E\u30CE\u30FC\u30C8\u306B\u306F\u3001\u5909\u308F\u3063\u305F\u3053\u3068\u304C\u66F8\u304B\u308C\u3066\u3044\u307E\u305B\u3093\uFF09", `-# \u304F\u308F\u3057\u304F\u306F <${r.url}>`, "");
    for (const n of extractCredits(r.body)) if (!credits.includes(n)) credits.push(n);
  }
  if (credits.length) parts.push(`\u5354\u529B\u3057\u3066\u304F\u3060\u3055\u3063\u305F\u65B9\uFF1A${credits.map((n) => `${n}\u3055\u3093`).join("\u30FB")}\uFF08\u3042\u308A\u304C\u3068\u3046\u3054\u3056\u3044\u307E\u3059\uFF09`);
  if (anyTests) parts.push("", opts.testsNote ?? TESTS_BELOW_NOTE);
  return splitByLines(parts.join("\n").replace(/\n+$/, ""));
}
var WEBHOOK_GRACE_MS = 15 * 6e4;

// src/features/updateManifest.ts
import { createHash } from "node:crypto";
var MANIFEST_FILE_NAME = "update.json";
var MANIFEST_MAX_BYTES = 64 * 1024;
var PRODUCTS = {
  "nonahisa/novel-ai-assistant": { id: "novel-ai-assistant", marketplace: { publisher: "nonahisa", name: "novel-ai-assistant" } },
  "nonahisa/novel-ai-helper": { id: "novel-post-helper" }
};
var VERSION = /^\d+(?:\.\d+){1,3}$/;
var MANIFEST_VERSION = /^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
function parseUpdateManifest(raw) {
  if (!raw || typeof raw !== "object") return null;
  const o = raw;
  const str = (v) => typeof v === "string" && v.trim() !== "";
  if (!str(o.product) || !str(o.version) || !MANIFEST_VERSION.test(o.version) || !str(o.date)) return null;
  if (!Array.isArray(o.summary) || !o.summary.every(str)) return null;
  if (!Array.isArray(o.assets)) return null;
  const assets = [];
  for (const a of o.assets) {
    if (!a || typeof a !== "object") return null;
    const x = a;
    if (!str(x.platform) || !str(x.name) || !str(x.url) || !str(x.sha256) || typeof x.bytes !== "number") return null;
    assets.push({ platform: x.platform, name: x.name, url: x.url, sha256: x.sha256.toLowerCase(), bytes: x.bytes });
  }
  const min = o.minimumFrom;
  if (min !== null && min !== void 0 && !(str(min) && MANIFEST_VERSION.test(min))) return null;
  return {
    product: o.product,
    version: o.version,
    date: o.date,
    summary: o.summary.map((s) => s.trim()),
    assets,
    minimumFrom: str(min) ? min : null
  };
}
function readNotesSha256(body) {
  const matches = [...body.matchAll(/SHA-256\s*[：:]\s*([0-9a-fA-F]{64})(?![0-9a-fA-F])/g)];
  return matches.length > 0 ? matches[matches.length - 1][1].toLowerCase() : void 0;
}
function checkManifest(m, release, repo, manifestSha256) {
  const version = release.tag.replace(/^v/, "");
  if (m.version !== version) return `\u66F4\u65B0\u306E\u60C5\u5831\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u304C ${m.version}\uFF08Release \u306E\u30BF\u30B0\u306F ${release.tag}\uFF09`;
  const expected = PRODUCTS[repo]?.id;
  if (expected && m.product !== expected) return `\u66F4\u65B0\u306E\u60C5\u5831\u306E\u88FD\u54C1\u304C ${m.product}\uFF08${expected} \u306E\u306F\u305A\uFF09`;
  const notesSha = readNotesSha256(release.body);
  if (!notesSha) return "Release \u30CE\u30FC\u30C8\u306B SHA-256 \u306E\u884C\u304C\u3042\u308A\u307E\u305B\u3093";
  if (!m.assets.some((a) => a.sha256 === notesSha) && manifestSha256?.toLowerCase() !== notesSha) return "\u66F4\u65B0\u306E\u60C5\u5831\u306E SHA-256 \u304C Release \u30CE\u30FC\u30C8\u306E\u5024\u3068\u5408\u3044\u307E\u305B\u3093";
  return null;
}
function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
function size(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} \u30D0\u30A4\u30C8`;
}
var MANIFEST_SUMMARY_MAX_LINES = 5;
function formatManifestLead(m, repo, tag, opts = {}) {
  const out = [];
  if (m.summary.length && m.summary.length <= MANIFEST_SUMMARY_MAX_LINES) out.push("**\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u3067\u5909\u308F\u3063\u305F\u3053\u3068**", ...m.summary.map((s) => `- ${s}`), "");
  const base = `https://github.com/${repo}/releases/download/${tag}/`;
  const files = m.assets.filter((a) => a.url.startsWith(base));
  const link = (a) => `${a.name}\uFF08${size(a.bytes)}\uFF09\uFF1A<${a.url}>`;
  const install = [];
  for (const a of files) {
    if (a.platform === "vscode") {
      const mv = opts.marketplaceVersion;
      if (typeof mv === "string" && compareVersions(mv, m.version) >= 0) {
        install.push("Marketplace \u304B\u3089\u5165\u308C\u305F\u65B9\u306F\u3001VS Code \u304C\u81EA\u5206\u3067\u66F4\u65B0\u3057\u307E\u3059\u3002");
      } else if (typeof mv === "string") {
        install.push(`\u6295\u7A3F\u306E\u6642\u70B9\u3067\u306F\u3001Marketplace \u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u306F ${mv} \u3067\u3059\u3002\u3053\u306E\u30D0\u30FC\u30B8\u30E7\u30F3\u3092\u5148\u306B\u4F7F\u3046\u3068\u304D\u306F\u3001VSIX \u3092\u624B\u3067\u5165\u308C\u3066\u304F\u3060\u3055\u3044\uFF1A${link(a)}`);
      } else {
        install.push(`VSIX \u3092\u624B\u3067\u5165\u308C\u308B\u3068\u304D\u306F\uFF1A${link(a)}`);
      }
    } else if (a.platform === "chrome-extension") {
      install.push(`zip \u3092\u624B\u3067\u5165\u308C\u308B\u3068\u304D\u306F\uFF1A${link(a)}`);
    } else {
      install.push(`\u5165\u308C\u308B\u30D5\u30A1\u30A4\u30EB\uFF1A${link(a)}`);
    }
  }
  if (install.length) out.push("**\u5165\u308C\u65B9**", ...install.map((s) => `- ${s}`));
  if (m.minimumFrom) out.push(`- ${m.minimumFrom} \u3088\u308A\u53E4\u3044\u30D0\u30FC\u30B8\u30E7\u30F3\u304B\u3089\u306F\u3001\u5148\u306B ${m.minimumFrom} \u3078\u4E0A\u3052\u3066\u304B\u3089\u5165\u308C\u3066\u304F\u3060\u3055\u3044\u3002`);
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
async function fetchUpdateManifestFile(fetchFn, assets) {
  const a = (assets ?? []).find((x) => x.name === MANIFEST_FILE_NAME);
  if (!a) return null;
  if (a.size > MANIFEST_MAX_BYTES) throw new Error(`\u672D\u304C\u5927\u304D\u3059\u304E\u307E\u3059\uFF08${a.size}\u30D0\u30A4\u30C8\uFF09`);
  const res = await fetchFn(a.url, { headers: { Accept: "application/octet-stream", "User-Agent": "novel-ai-community-bot" } });
  if (!res.ok) throw new Error(`\u672D\u3092\u8AAD\u3081\u307E\u305B\u3093\u3067\u3057\u305F\uFF08${res.status}\uFF09`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const m = parseUpdateManifest(JSON.parse(new TextDecoder().decode(bytes)));
  if (!m) throw new Error("\u672D\u306E\u5F62\u304C\u6C7A\u307E\u308A\u3068\u9055\u3044\u307E\u3059");
  return { manifest: m, sha256 };
}
async function fetchMarketplaceVersion(fetchFn, repo) {
  const mp = PRODUCTS[repo]?.marketplace;
  if (!mp) return void 0;
  try {
    const res = await fetchFn("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
      method: "POST",
      headers: {
        Accept: "application/json;api-version=7.1-preview.1",
        "Content-Type": "application/json",
        "User-Agent": "novel-ai-community-bot"
      },
      body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: `${mp.publisher}.${mp.name}` }] }], flags: 1 })
    });
    if (!res.ok) return null;
    const body = JSON.parse(await res.text());
    const v = body.results?.[0]?.extensions?.[0]?.versions?.[0]?.version;
    return typeof v === "string" && VERSION.test(v) ? v : null;
  } catch {
    return null;
  }
}

// src/tools/releaseWebhook.ts
var BUNDLE_WAIT_MS = 5 * 6e4;
var BUNDLE_MAX = 10;
var WEBHOOK_SEND_WINDOW_MS = 12 * 6e4;
function toReleaseInfo(x) {
  return {
    tag: String(x.tag_name ?? ""),
    name: String(x.name ?? x.tag_name ?? ""),
    body: String(x.body ?? ""),
    url: String(x.html_url ?? ""),
    publishedAt: String(x.published_at ?? ""),
    ...x.prerelease === true ? { prerelease: true } : {},
    assets: Array.isArray(x.assets) ? x.assets.filter((a) => typeof a.name === "string" && typeof a.browser_download_url === "string").map((a) => ({ name: String(a.name), url: String(a.browser_download_url), size: Number(a.size ?? 0) })) : []
  };
}
function selectBundle(list, tag) {
  const sorted = [...list].filter((r) => !Number.isNaN(Date.parse(r.publishedAt))).sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  const i = sorted.findIndex((r) => r.tag === tag);
  const mine = sorted[i];
  if (!mine) return { bundle: [], skip: `Release ${tag} \u304C\u4E00\u89A7\u306B\u3042\u308A\u307E\u305B\u3093` };
  const at = Date.parse(mine.publishedAt);
  const next = sorted[i + 1];
  if (next && Date.parse(next.publishedAt) - at < BUNDLE_WAIT_MS) {
    return { bundle: [], skip: `5\u5206\u306E\u3046\u3061\u306B ${next.tag} \u304C\u51FA\u305F\u306E\u3067\u3001${tag} \u306F\u305D\u306E\u7248\u306E\u544A\u77E5\u306B\u307E\u3068\u3081\u307E\u3059` };
  }
  const bundle = [mine];
  for (let k = i - 1; k >= 0 && bundle.length < BUNDLE_MAX; k--) {
    const later = sorted[k + 1];
    const prev = sorted[k];
    if (Date.parse(later.publishedAt) - Date.parse(prev.publishedAt) >= BUNDLE_WAIT_MS) break;
    bundle.unshift(prev);
  }
  return { bundle };
}
async function buildWebhookPosts(rawList, tag, opts, fetchFn, now = Date.now()) {
  const notes = [];
  const mineRaw = rawList.find((x) => x.tag_name === tag);
  if (!mineRaw) return { posts: [], skip: `Release ${tag} \u304C\u4E00\u89A7\u306B\u3042\u308A\u307E\u305B\u3093`, notes, tags: [] };
  if (mineRaw.draft === true) return { posts: [], skip: "\u4E0B\u66F8\u304D\u306E Release \u306A\u306E\u3067\u51FA\u3057\u307E\u305B\u3093", notes, tags: [] };
  if (mineRaw.prerelease === true && !opts.prerelease) return { posts: [], skip: `\u30D7\u30EC\u30EA\u30EA\u30FC\u30B9\uFF08${tag}\uFF09\u306F\u51FA\u3055\u306A\u3044\u88FD\u54C1\u3067\u3059`, notes, tags: [] };
  const list = rawList.filter((x) => x.draft !== true && (opts.prerelease || x.prerelease !== true)).map(toReleaseInfo).filter((r2) => r2.tag && r2.url);
  const { bundle, skip } = selectBundle(list, tag);
  if (skip) return { posts: [], skip, notes, tags: [] };
  const r = bundle[bundle.length - 1];
  const t = Date.parse(r.publishedAt);
  if (now - t > WEBHOOK_SEND_WINDOW_MS) {
    return { posts: [], skip: `\u516C\u958B\u304B\u3089${WEBHOOK_SEND_WINDOW_MS / 6e4}\u5206\u3092\u904E\u304E\u305F\u306E\u3067\u9001\u308A\u307E\u305B\u3093\uFF08${r.tag}\u3002\u6848\u5185BOT \u304C\u898B\u56DE\u308A\u3067\u51FA\u3057\u307E\u3059\uFF09`, notes, tags: [] };
  }
  let lead = [];
  if (opts.manifestLead) {
    try {
      const file = await fetchUpdateManifestFile(fetchFn, r.assets);
      if (file) {
        const bad = checkManifest(file.manifest, r, opts.repo, file.sha256);
        if (bad) notes.push(`\u66F4\u65B0\u306E\u672D\u304C\u5408\u308F\u306A\u3044\u306E\u3067\u3001\u672D\u3092\u4F7F\u308F\u305A\u30CE\u30FC\u30C8\u3060\u3051\u3092\u51FA\u3057\u307E\u3059\uFF1A${bad}`);
        else lead = formatManifestLead(file.manifest, opts.repo, r.tag, { marketplaceVersion: await fetchMarketplaceVersion(fetchFn, opts.repo) });
      }
    } catch (e) {
      notes.push(`\u66F4\u65B0\u306E\u672D\u3092\u8AAD\u3081\u306A\u304B\u3063\u305F\u306E\u3067\u3001\u30CE\u30FC\u30C8\u3060\u3051\u3092\u51FA\u3057\u307E\u3059\uFF1A${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const testsBelow = bundle.some((b) => extractTestItems(b.body).length > 0);
  return {
    posts: formatBundledReleasePost(opts.product, bundle, { testsBelow, lead, testsNote: TESTS_LATER_NOTE }),
    notes,
    tags: bundle.map((b) => b.tag)
  };
}
async function sendToWebhook(fetchFn, webhookUrl, posts, wait) {
  const url = `${webhookUrl.replace(/\?.*$/, "")}?wait=true`;
  let sent = 0;
  for (const content of posts) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "novel-ai-release-webhook" },
        // メンションを鳴らさない・リンクのカードを付けない（ボットの告知と同じ。SUPPRESS_EMBEDS = 4）
        body: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: 4 })
      });
      if (res.status === 429 && attempt < 3) {
        const body = await res.json().catch(() => ({}));
        await wait(Math.ceil((body.retry_after ?? 1) * 1e3) + 250);
        continue;
      }
      if (!res.ok) throw new Error(`\u30A6\u30A7\u30D6\u30D5\u30C3\u30AF\u3078\u9001\u308C\u307E\u305B\u3093\u3067\u3057\u305F\uFF08${res.status}\u3002${sent}\u901A\u76EE\u307E\u3067\u9001\u308A\u307E\u3057\u305F\uFF09`);
      break;
    }
    sent++;
  }
  return sent;
}

// src/tools/releaseWebhookMain.ts
var VERSION2 = true ? "bot 1.4.63" : "dev";
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const env = process.env;
  const hook = env.DISCORD_RELEASE_WEBHOOK?.trim();
  const repo = env.GITHUB_REPOSITORY?.trim() ?? "";
  const product = env.RELEASE_PRODUCT?.trim() ?? "";
  console.log(`release-webhook ${VERSION2}\uFF08${repo}\uFF09`);
  if (!hook) return console.log("::warning::DISCORD_RELEASE_WEBHOOK \u304C\u7121\u3044\u306E\u3067\u3001\u544A\u77E5\u3092\u9001\u308A\u307E\u305B\u3093\uFF08\u6848\u5185BOT \u304C15\u5206\u5F8C\u304B\u3089\u306E\u898B\u56DE\u308A\u3067\u51FA\u3057\u307E\u3059\uFF09");
  if (!product || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return console.log("::warning::RELEASE_PRODUCT \u304B GITHUB_REPOSITORY \u304C\u3042\u308A\u307E\u305B\u3093");
  let tag = env.RELEASE_TAG?.trim() ?? "";
  let publishedAt = "";
  if (env.GITHUB_EVENT_PATH) {
    const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    if (ev.release) {
      tag = String(ev.release.tag_name ?? tag);
      publishedAt = String(ev.release.published_at ?? "");
    }
  }
  if (!tag) return console.log("::warning::Release \u304C\u5206\u304B\u308A\u307E\u305B\u3093\uFF08release \u306E\u30A4\u30D9\u30F3\u30C8\u3067\u3082\u3001RELEASE_TAG \u306E\u6307\u5B9A\u3067\u3082\u3042\u308A\u307E\u305B\u3093\uFF09");
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "novel-ai-release-webhook",
    ...env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}
  };
  const readList = async () => {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers });
    if (!res.ok) {
      console.log(`::warning::Release \u306E\u4E00\u89A7\u3092\u8AAD\u3081\u307E\u305B\u3093\u3067\u3057\u305F\uFF08${res.status}\uFF09`);
      return null;
    }
    return await res.json();
  };
  if (!publishedAt) {
    const list2 = await readList();
    publishedAt = String(list2?.find((x) => x.tag_name === tag)?.published_at ?? "");
  }
  const until = Date.parse(publishedAt) + BUNDLE_WAIT_MS + 3e4;
  const waitMs = Number.isNaN(until) ? BUNDLE_WAIT_MS : Math.min(Math.max(until - Date.now(), 0), BUNDLE_WAIT_MS + 6e4);
  console.log(`${tag}\uFF1A\u540C\u3058\u88FD\u54C1\u306E\u7D9A\u304D\u306E\u7248\u3092 ${Math.round(waitMs / 1e3)}\u79D2\u5F85\u3061\u307E\u3059`);
  await sleep(waitMs);
  const list = await readList();
  if (!list) return;
  const { posts, skip, notes, tags } = await buildWebhookPosts(
    list,
    tag,
    { product, repo, prerelease: /^(true|1|on|yes)$/i.test(env.RELEASE_PRERELEASE ?? ""), manifestLead: !/^(off|false|0|no)$/i.test(env.RELEASE_MANIFEST_LEAD ?? "") },
    fetch
  );
  for (const n of notes) console.log(`::warning::${n}`);
  if (skip) return console.log(skip);
  const sent = await sendToWebhook(fetch, hook, posts, sleep);
  console.log(`#\u30EA\u30EA\u30FC\u30B9\u544A\u77E5 \u3078 ${product} ${tags.join("\u30FB")} \u3092 ${sent}\u901A\u3067\u9001\u308A\u307E\u3057\u305F`);
}
main().catch((e) => {
  const msg = e instanceof Error ? e.message.replace(/https:\/\/\S+/g, "\uFF08URL\uFF09") : "\u4E0D\u660E\u306A\u30A8\u30E9\u30FC";
  console.log(`::warning::\u544A\u77E5\u3092\u9001\u308C\u307E\u305B\u3093\u3067\u3057\u305F\uFF08\u6848\u5185BOT \u304C15\u5206\u5F8C\u304B\u3089\u306E\u898B\u56DE\u308A\u3067\u51FA\u3057\u307E\u3059\uFF09\uFF1A${msg}`);
});

import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { auditFailure, blockingAdvisories } from "../../../scripts/auditDevGate.mjs";

/** 2026-11-18 の CI で落ちた形（根は picomatch、ほかは連れ） */
function report(extra: Record<string, unknown> = {}) {
  return {
    vulnerabilities: {
      picomatch: {
        via: [{ url: "https://github.com/advisories/GHSA-fc5q-39xc-vjpf", severity: "high", title: "ReDoS" }],
      },
      vitest: { via: ["picomatch", "@vitest/coverage-v8"] },
      tinyglobby: { via: ["fdir", "picomatch"] },
      minimatch: {
        via: [{ url: "https://github.com/advisories/GHSA-g3hv-75wg-m249", severity: "moderate", title: "DoS" }],
      },
      ...extra,
    },
  };
}

const allowed = [{ id: "GHSA-fc5q-39xc-vjpf", packageName: "picomatch", reason: "試し", until: "2026-12-18" }];

describe("開発用の道具の npm audit の門", () => {
  it("許した知らせ1件と、その連れだけなら通る（中程度は数えない）", () => {
    expect(blockingAdvisories(report(), new Date("2026-11-18T00:00:00Z"), allowed)).toEqual([]);
  });

  it("別の「高い」が1件混ざれば落ちる", () => {
    const withOther = report({
      lodash: { via: [{ url: "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz", severity: "critical", title: "x" }] },
    });
    expect(blockingAdvisories(withOther, new Date("2026-11-18T00:00:00Z"), allowed)).toEqual([
      "lodash: GHSA-xxxx-yyyy-zzzz（critical）",
    ]);
  });

  it("期限を過ぎた許しは効かない", () => {
    expect(blockingAdvisories(report(), new Date("2026-12-19T00:00:00Z"), allowed)).toEqual([
      "picomatch: GHSA-fc5q-39xc-vjpf（high）",
    ]);
  });

  it("同じ id でも別の部品なら許さない", () => {
    const elsewhere = { vulnerabilities: { other: report().vulnerabilities.picomatch } };
    expect(blockingAdvisories(elsewhere, new Date("2026-11-18T00:00:00Z"), allowed)).toHaveLength(1);
  });
});

/*
  `npm audit` そのものが失敗すると（回線が無い・取り寄せ先の不調）、知らせの一覧の代わりに
  `error` の入った JSON が返る。前は「知らせ0件」と読んで門を通していた（2026-12-19）。
  形は、つながらない取り寄せ先を渡した npm の本物の答えから写した
*/
describe("npm audit が調べられなかったとき", () => {
  const failed = {
    message: "request to http://127.0.0.1:9/-/npm/v1/security/advisories/bulk failed, reason: connect ECONNREFUSED 127.0.0.1:9",
    error: { summary: "", detail: "" },
  };

  it("失敗の答えは、調べられなかった理由を返す", () => {
    expect(auditFailure(failed)).toContain("ECONNREFUSED");
  });

  it("一覧が無い答えも、調べられなかったと見る", () => {
    expect(auditFailure({})).toBeDefined();
    expect(auditFailure(null)).toBeDefined();
  });

  it("一覧が空の答え（知らせが1件も無い）は、調べられたと見る", () => {
    expect(auditFailure({ auditReportVersion: 2, vulnerabilities: {} })).toBeUndefined();
    expect(auditFailure(report())).toBeUndefined();
  });

  it("台本をそのまま動かしても、調べられなければ 0 以外で終わる", () => {
    const run = spawnSync(process.execPath, [path.resolve("scripts/auditDevGate.mjs")], {
      encoding: "utf8",
      env: { ...process.env, npm_config_registry: "http://127.0.0.1:9", npm_config_fetch_retries: "0" },
    });
    expect(run.status, run.stdout + run.stderr).not.toBe(0);
    expect(run.stderr).toContain("調べられませんでした");
  }, 60_000);
});

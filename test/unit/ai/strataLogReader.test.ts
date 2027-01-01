import { mkdtemp, utimes, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readStrataLogsIn } from "../../../src/ai/strataLogReader";
import { strataEndpointCandidates } from "../../../src/core/strataPortDiscovery";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * Strata のアプリの起動の記録を読む（Node の道）。一時フォルダーに作り物の記録を置いて試す。
 * **作者の本物の記録（%LOCALAPPDATA%\Strata\logs）は読まない。**
 *
 * 作り物の形は、作者の PC の本物（2026-12-18）に合わせた：動いているアプリの記録は
 * 648KB・12,628行で、港の行は7行目に1回だけ。あとから二重に起こした記録は86バイトで、
 * 名前は新しいが港の行を持たない。
 */

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(nodePath.join(os.tmpdir(), "pd_strata-logs-"));
});

afterEach(async () => {
  await removeTempFolderAsync(folder);
});

const HEAD = [
  "[shell] Strata desktop 0.2.33 starting (pid 30988)",
  "[shell] System: windows 10.0.26300",
  "[host] control #1 begin repair-access --output",
  "[host] control #1 end repair-access --output: exit 0 after 1.1 s",
].join("\n");

/** 港の行のあとに、長い記録の続き（約 bytes バイト）を足す */
function longLog(port: number, bytes: number): string {
  const filler = "[host] control #9 begin models list\n";
  return `${HEAD}\n[host] strata host  ·  http://127.0.0.1:${port}\n${filler.repeat(Math.ceil(bytes / filler.length))}`;
}

const STUB = "[shell] Strata desktop 0.2.33 starting (pid 32992)\n[shell] System: windows 10.0.26300\n";

async function put(name: string, text: string, mtimeSeconds: number): Promise<void> {
  const file = nodePath.join(folder, name);
  await writeFile(file, text, "utf8");
  await utimes(file, mtimeSeconds, mtimeSeconds);
}

describe("起動の記録を読む", () => {
  test("長い記録でも、頭にある港の行を読む（本物は 648KB の記録の7行目）", async () => {
    await put("desktop-20261217-143255.log", longLog(47831, 700 * 1024), 2_000_000);
    const read = await readStrataLogsIn(folder);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(strataEndpointCandidates(read.texts)).toEqual(["http://127.0.0.1:47831/v1"]);
    // 頭と末尾の 64KB ずつしか読まない
    expect(read.texts[0].length).toBeLessThanOrEqual(2 * 64 * 1024 + 1);
  });

  test("書き換えの新しい順に読み、名前が新しいだけの小さい記録（港の行が無い）に邪魔されない", async () => {
    await put("desktop-20261217-143255.log", longLog(47831, 1000), 3_000_000);
    await put("desktop-20261217-221804.log", STUB, 2_000_000);
    await put("desktop-20261217-221832.log", STUB, 2_000_001);
    await put("desktop-20261216-090000.log", longLog(40000, 1000), 1_000_000);
    const read = await readStrataLogsIn(folder);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // 3つまで（いちばん古い 40000 の記録は読まない）
    expect(read.texts).toHaveLength(3);
    expect(strataEndpointCandidates(read.texts)).toEqual(["http://127.0.0.1:47831/v1"]);
  });

  test("desktop-*.log のほかのファイルは読まない", async () => {
    await put("host.log", longLog(41000, 100), 5_000_000);
    const read = await readStrataLogsIn(folder);
    expect(read).toEqual({ ok: false, reason: "起動の記録（desktop-*.log）がありません。" });
  });

  test("フォルダーが無ければ「見つからない」（理由を1行）", async () => {
    const read = await readStrataLogsIn(nodePath.join(folder, "無い"));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toContain("記録のフォルダーを読み込めません");
  });

  test("頭の切れ目にかかった行は捨てる（途中で切れた港を別の港として読まない）", async () => {
    // 頭の 64KB のちょうど終わりに、港の途中で切れる行が来るように詰める
    const line = "[host] strata host  ·  http://127.0.0.1:47831";
    // 頭に入るのは「...:4783」まで（· は UTF-8 で2バイトなので、バイトで数える）
    const cutBytes = Buffer.byteLength(line, "utf8") - 1;
    const padLength = 64 * 1024 - cutBytes;
    const pad = `${"x".repeat(padLength - 1)}\n`;
    const text = `${pad}${line}\n${"[host] control\n".repeat(20000)}`;
    await put("desktop-20261217-143255.log", text, 1_000_000);
    const read = await readStrataLogsIn(folder);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(strataEndpointCandidates(read.texts)).toEqual([]);
  });
});

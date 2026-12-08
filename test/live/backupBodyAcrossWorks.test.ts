import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { scanWork } from "../../src/core/scanner";
import { readTextFile } from "../../src/core/textFile";
import { decodeBytes } from "../../src/core/textDecode";
import { bodySimilarity } from "../../src/core/bodyCompare";
import {
  BODY_MATCH_THRESHOLD,
  bodyHeadIsFull,
  isTooShortForBodyMatch,
  localBodyHead,
} from "../../src/core/backupBodyMatch";
import type { WorkEntry } from "../../src/models/types";

/**
 * 本文の一致率（設計書6.100）を、**作者の実際の作品**で測る。PR #120 の閾値 0.2 の根拠。
 *
 *   $env:NOVELAI_WORKS = "<古い版の作品を集めたフォルダー>"      （根A）
 *   $env:NOVELAI_WORKS_B = "<今の版の作品を集めたフォルダー>"    （根B）
 *   $env:NOVELAI_BODY_MATCH_OUT = "<結果を書くフォルダー>"
 *   npx vitest run --config vitest.live.config.mts test/live/backupBodyAcrossWorks.test.ts
 *
 * **作品フォルダーには何も書かない**（読むだけ）。走査（`scanWork`）は読み口が Node の
 * `fs` で、書き込みの道を持たない。結果は OUT のフォルダーにだけ書く。
 *
 * **本文を出力へ書かない。** 出すのは作品の印（A01・B03）・字数・一致率・時間だけ。
 * 印と題の対応は OUT の1つ上のフォルダーの `n120_titles.json` にだけ置く
 * （この repo は公開なので、題もリポジトリへ入れない）。
 *
 * **製品と同じ道で測る。** 頭の本文を取り出す部分は `backupDrop.ts` の `localHeadOf`
 * （export されていない）と同じ手順を写している（走査 → 走査のバイトを `decodeBytes` →
 * `localBodyHead` → `bodyHeadIsFull` で止める）。比べるのは `bodySimilarity`、
 * 範囲と揃え方は `backupBodyMatch.ts` の定数と `bodyCompare.ts` のまま。
 * 「バックアップ側の本文」は、手元の作品の頭の本文で代える（バックアップの本文も
 * 同じ `bodyHeadForMatch` で切るので、同じ形の文字列になる）。
 */
const ROOT_A = process.env.NOVELAI_WORKS?.trim();
const ROOT_B = process.env.NOVELAI_WORKS_B?.trim();
const OUT = process.env.NOVELAI_BODY_MATCH_OUT?.trim();
const READY = Boolean(ROOT_A && ROOT_B && OUT);

interface Measured {
  readonly label: string;
  readonly root: "A" | "B";
  readonly name: string;
  /** 入れ子のフォルダーを別の作品として足したもの */
  readonly nestedIn?: string;
  readonly head: string | null;
  readonly headChars: number;
  readonly episodes: number;
  readonly scanMs: number;
  readonly totalMs: number;
  /** 測れなかった理由（測れたなら undefined） */
  readonly unmeasurable?: string;
}

/** 作品フォルダーの候補：根の直下のフォルダー（.で始まるもの・バックアップ置き場は除く） */
function workDirs(root: string): string[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(".") && name !== "backups")
    .sort();
}

function toEntry(id: string, title: string, folder: string): WorkEntry {
  return {
    id,
    title,
    folderPath: folder.replace(/\\/g, "/"),
    registeredAt: "2026-12-08T00:00:00.000Z",
  };
}

/** `backupDrop.ts` の `localHeadOf` と同じ手順 */
async function localHeadOf(
  work: WorkEntry
): Promise<{ head: string | null; episodes: number; scanMs: number; error?: string }> {
  const scanStarted = performance.now();
  let scan: Awaited<ReturnType<typeof scanWork>>;
  try {
    scan = await scanWork(work, { keepBytes: true });
  } catch (error) {
    return {
      head: null,
      episodes: 0,
      scanMs: performance.now() - scanStarted,
      error: "走査できなかった",
    };
  }
  const scanMs = performance.now() - scanStarted;
  const files: { text: string | null }[] = [];
  let head = "";
  for (const episode of scan.episodes) {
    let text: string | null = null;
    try {
      const bytes = scan.bytes?.get(episode.filePath);
      text = bytes ? decodeBytes(bytes).text : (await readTextFile(episode.filePath)).text;
    } catch {
      // 読めなかった話は text null のまま（製品も同じ）
    }
    files.push({ text });
    head = localBodyHead(files);
    if (bodyHeadIsFull(head, files.length)) break;
  }
  return { head, episodes: scan.episodes.length, scanMs };
}

async function measure(
  label: string,
  root: "A" | "B",
  name: string,
  folder: string,
  nestedIn?: string
): Promise<Measured> {
  const started = performance.now();
  const result = await localHeadOf(toEntry(label, name, folder));
  const totalMs = performance.now() - started;
  const head = result.head;
  const headChars = head === null ? 0 : head.replace(/\s+/gu, "").length;
  let unmeasurable: string | undefined;
  if (result.error) unmeasurable = result.error;
  else if (result.episodes === 0) unmeasurable = "本文のファイルが見つからない";
  else if (head === null || isTooShortForBodyMatch(head)) unmeasurable = "200字に満たない";
  return {
    label,
    root,
    name,
    ...(nestedIn ? { nestedIn } : {}),
    head,
    headChars,
    episodes: result.episodes,
    scanMs: result.scanMs,
    totalMs,
    ...(unmeasurable ? { unmeasurable } : {}),
  };
}

function ratio(a: Measured, b: Measured): number | null {
  if (a.unmeasurable || b.unmeasurable || a.head === null || b.head === null) return null;
  return bodySimilarity(a.head, b.head);
}

function round(value: number | null, digits = 4): number | null {
  return value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

describe.skipIf(!READY)("本文の一致率を作者の作品で測る（PR #120）", () => {
  test(
    "一致率と待ち時間を測って書き出す",
    async () => {
      const outDir = OUT as string;
      fs.mkdirSync(outDir, { recursive: true });

      const works: Measured[] = [];
      const entries: { label: string; root: "A" | "B"; name: string; folder: string }[] = [];
      let counterA = 0;
      let counterB = 0;
      const nested: { label: string; root: "A"; name: string; folder: string; parent: string }[] = [];
      for (const [rootKey, rootPath] of [
        ["A", ROOT_A as string],
        ["B", ROOT_B as string],
      ] as const) {
        for (const name of workDirs(rootPath)) {
          const label = rootKey + String(rootKey === "A" ? ++counterA : ++counterB).padStart(2, "0");
          const folder = nodePath.join(rootPath, name);
          entries.push({ label, root: rootKey, name, folder });
        }
      }
      // 入れ子のフォルダー（作品のフォルダーの中の、さらにフォルダー）のうち
      // 名前に「ハイエルフ」を含むものを、別の作品として足す（参考の組のため）
      for (const entry of entries) {
        let inner: string[] = [];
        try {
          inner = workDirs(entry.folder);
        } catch {
          inner = [];
        }
        for (const innerName of inner) {
          if (!innerName.includes("ハイエルフ")) continue;
          nested.push({
            label: `${entry.label}n`,
            root: "A",
            name: innerName,
            folder: nodePath.join(entry.folder, innerName),
            parent: entry.label,
          });
        }
      }

      for (const entry of entries) {
        works.push(await measure(entry.label, entry.root, entry.name, entry.folder));
      }
      for (const entry of nested) {
        works.push(
          await measure(entry.label, entry.root, entry.name, entry.folder, entry.parent)
        );
      }

      // 題との対応は、リポジトリの外（OUT の1つ上）にだけ書く
      fs.writeFileSync(
        nodePath.join(nodePath.dirname(outDir), "n120_titles.json"),
        JSON.stringify(
          Object.fromEntries(works.map((w) => [w.label, w.name])),
          null,
          2
        ),
        "utf8"
      );

      const byLabel = new Map(works.map((w) => [w.label, w]));
      const measurable = works.filter((w) => !w.unmeasurable);

      // ── 1. 同じ作品の別の版（フォルダー名が同じ）
      const sameName: { a: string; b: string; ratio: number | null }[] = [];
      for (const a of works.filter((w) => w.root === "A" && !w.nestedIn)) {
        for (const b of works.filter((w) => w.root === "B")) {
          if (a.name === b.name) {
            sameName.push({ a: a.label, b: b.label, ratio: round(ratio(a, b)) });
          }
        }
      }
      const sameValues = sameName.flatMap((p) => (p.ratio === null ? [] : [p.ratio]));

      // ── 2. 別の作品どうし（同じ根の中。同じ作品の入れ子の親子は除く）
      // 入れ子の作品（`nestedIn`）は親と同じ中身を含むので、ここでは数えない
      const otherPairs = (root: "A" | "B") => {
        const list = measurable.filter((w) => w.root === root && !w.nestedIn);
        const pairs: { a: string; b: string; ratio: number }[] = [];
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const r = ratio(list[i], list[j]);
            if (r !== null) pairs.push({ a: list[i].label, b: list[j].label, ratio: round(r) as number });
          }
        }
        return pairs.sort((x, y) => y.ratio - x.ratio);
      };
      // 根A と 根B をまたぐ、名前の違う組（参考）
      const crossPairs: { a: string; b: string; ratio: number }[] = [];
      for (const a of measurable.filter((w) => w.root === "A" && !w.nestedIn)) {
        for (const b of measurable.filter((w) => w.root === "B")) {
          if (a.name === b.name) continue;
          const r = ratio(a, b);
          if (r !== null) crossPairs.push({ a: a.label, b: b.label, ratio: round(r) as number });
        }
      }
      crossPairs.sort((x, y) => y.ratio - x.ratio);
      const pairsA = otherPairs("A");
      const pairsB = otherPairs("B");

      // ── 3. 参考：同じ題材の別稿
      const isHighElf = (w: Measured) => w.name.includes("ハイエルフ");
      const isTextbook = (w: Measured) =>
        w.name.includes("教科書チート") ||
        w.name.includes("転生した受験生の異世界成り上がり");
      const reference: { group: string; a: string; b: string; ratio: number | null }[] = [];
      for (const [group, pick] of [
        ["ハイエルフ", isHighElf],
        ["教科書チート", isTextbook],
      ] as const) {
        const list = works.filter(pick);
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            if (list[i].name === list[j].name) continue; // 同じ名前は1の組
            reference.push({
              group,
              a: list[i].label,
              b: list[j].label,
              ratio: round(ratio(list[i], list[j])),
            });
          }
        }
      }

      // ── 4. 測れなかった作品
      const unmeasured = works
        .filter((w) => w.unmeasurable)
        .map((w) => ({ label: w.label, reason: w.unmeasurable as string, headChars: w.headChars, episodes: w.episodes }));

      // ── 5. 待ち時間：根B の全作品を走査して、1つのバックアップの本文と比べる
      //    バックアップの本文は、根A のうち測れた最初の作品の頭で代える
      const backup = measurable.find((w) => w.root === "A" && !w.nestedIn) as Measured;
      const targets = entries.filter((e) => e.root === "B");
      const runs: { totalMs: number; maxScanMs: number; maxScanLabel: string; compared: number }[] = [];
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        let maxScanMs = 0;
        let maxScanLabel = "";
        let compared = 0;
        for (const target of targets) {
          const result = await localHeadOf(toEntry(target.label, target.name, target.folder));
          if (result.scanMs > maxScanMs) {
            maxScanMs = result.scanMs;
            maxScanLabel = target.label;
          }
          if (result.head === null) continue;
          if (bodySimilarity(backup.head as string, result.head) !== null) compared++;
        }
        runs.push({
          totalMs: Math.round(performance.now() - started),
          maxScanMs: Math.round(maxScanMs),
          maxScanLabel,
          compared,
        });
      }

      // ── 6. 閾値 0.2 の見立て
      const threshold = BODY_MATCH_THRESHOLD;
      const sameBelow = sameName.filter((p) => p.ratio !== null && p.ratio < threshold);
      const otherAbove = [...pairsA, ...pairsB].filter((p) => p.ratio >= threshold);
      const borderline = [
        ...sameName.map((p) => ({ kind: "同じ作品", a: p.a, b: p.b, ratio: p.ratio })),
        ...pairsA.map((p) => ({ kind: "別の作品(A)", ...p })),
        ...pairsB.map((p) => ({ kind: "別の作品(B)", ...p })),
        ...crossPairs.map((p) => ({ kind: "別の作品(A×B)", ...p })),
        ...reference.map((p) => ({ kind: `参考(${p.group})`, a: p.a, b: p.b, ratio: p.ratio })),
      ].filter((p) => p.ratio !== null && p.ratio >= 0.1 && p.ratio <= 0.4);

      const result = {
        threshold,
        works: works.map((w) => ({
          label: w.label,
          root: w.root,
          nestedIn: w.nestedIn ?? null,
          episodes: w.episodes,
          headChars: w.headChars,
          scanMs: Math.round(w.scanMs),
          totalMs: Math.round(w.totalMs),
          unmeasurable: w.unmeasurable ?? null,
        })),
        sameWork: {
          pairs: sameName,
          min: sameValues.length ? Math.min(...sameValues) : null,
          median: round(median(sameValues)),
          belowThreshold: sameBelow,
        },
        otherWorks: {
          maxA: pairsA[0] ?? null,
          maxB: pairsB[0] ?? null,
          top5A: pairsA.slice(0, 5),
          top5B: pairsB.slice(0, 5),
          aboveThreshold: otherAbove,
          crossRootTop5: crossPairs.slice(0, 5),
          crossRootAbove: crossPairs.filter((p) => p.ratio >= threshold),
          pairCountA: pairsA.length,
          pairCountB: pairsB.length,
        },
        reference,
        unmeasured,
        latency: {
          note: "根Bの全作品を走査して、根Aの1作品の頭の本文と比べる（製品の1回の当てと同じ仕事）。OS のファイルキャッシュは温まっている",
          targets: targets.length,
          runs,
          medianTotalMs: median(runs.map((r) => r.totalMs)),
          maxScanMsOverRuns: Math.max(...runs.map((r) => r.maxScanMs)),
        },
        borderline,
      };

      fs.writeFileSync(
        nodePath.join(outDir, "backupBodyMatch.json"),
        JSON.stringify(result, null, 2),
        "utf8"
      );

      const fmt = (v: number | null) => (v === null ? "測れず" : v.toFixed(3));
      const md: string[] = [];
      md.push(`# 本文の一致率（閾値 ${threshold}）`, "");
      md.push("## 1. 同じ作品の別の版（A と B で名前が同じ）", "", "| A | B | 一致率 |", "|---|---|---|");
      for (const p of sameName) md.push(`| ${p.a} | ${p.b} | ${fmt(p.ratio)} |`);
      md.push("", `最小 ${fmt(result.sameWork.min)} / 中央値 ${fmt(result.sameWork.median)}`, "");
      md.push("## 2. 別の作品どうし（上位5）", "", "| 根 | 組 | 一致率 |", "|---|---|---|");
      for (const p of pairsB.slice(0, 5)) md.push(`| B | ${p.a}-${p.b} | ${fmt(p.ratio)} |`);
      for (const p of pairsA.slice(0, 5)) md.push(`| A | ${p.a}-${p.b} | ${fmt(p.ratio)} |`);
      md.push("", `閾値以上の組：${otherAbove.map((p) => `${p.a}-${p.b} ${fmt(p.ratio)}`).join("、") || "なし"}`, "");
      md.push("## 3. 参考（同じ題材の別稿）", "", "| 群 | 組 | 一致率 |", "|---|---|---|");
      for (const p of reference) md.push(`| ${p.group} | ${p.a}-${p.b} | ${fmt(p.ratio)} |`);
      md.push("", "## 4. 測れなかった作品", "", "| 印 | 理由 | 字数 |", "|---|---|---|");
      for (const u of unmeasured) md.push(`| ${u.label} | ${u.reason} | ${u.headChars} |`);
      md.push("", "## 5. 待ち時間", "", "| 回 | 全体(ms) | 走査の最大(ms) | 最大の作品 | 比べた作品数 |", "|---|---|---|---|---|");
      runs.forEach((r, i) =>
        md.push(`| ${i + 1} | ${r.totalMs} | ${r.maxScanMs} | ${r.maxScanLabel} | ${r.compared} |`)
      );
      md.push("", `中央値 ${result.latency.medianTotalMs} ms`, "");
      md.push("## 6. 境目（0.1〜0.4）", "", "| 種類 | 組 | 一致率 |", "|---|---|---|");
      for (const p of borderline) md.push(`| ${p.kind} | ${p.a}-${p.b} | ${fmt(p.ratio)} |`);
      fs.writeFileSync(nodePath.join(outDir, "backupBodyMatch.md"), md.join("\n") + "\n", "utf8");

      // 測れた作品が1つも無いまま「通った」ことにしない
      expect(measurable.length).toBeGreaterThan(1);
      expect(byLabel.size).toBe(works.length);
    },
    30 * 60_000
  );
});

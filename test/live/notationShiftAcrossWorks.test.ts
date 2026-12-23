import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { decodeBytes } from "../../src/core/textDecode";
import { parseEpisodeFileName } from "../../src/core/episodeParser";
import { compareEpisodes } from "../../src/core/episodeOrder";
import { buildNotationSources } from "../../src/core/notationSources";
import { detectNotationVariants } from "../../src/core/notationVariants";
import {
  createNotationShiftFinder,
  describeNotationShifts,
} from "../../src/core/notationShift";

/**
 * 「何話あたりから書き方が変わったか」（設計書6.8.9）を、作者の作品で数える。
 * **読むだけ。** 作品のフォルダーへは何も書かない（報告のファイルだけ）。AIは使わない。
 *
 *   $env:NOVELAI_WORKS = "C:/path/to/作品を集めたフォルダー"
 *   $env:NOVELAI_REPORT = "C:/path/to/report.txt"
 *   npx vitest run --config vitest.live.config.mts test/live/notationShiftAcrossWorks.test.ts
 *
 * 報告に書くのは件数と、語・話の番号だけ（本文は書かない）。
 */
const ROOT = process.env.NOVELAI_WORKS?.trim();
const REPORT = process.env.NOVELAI_REPORT?.trim();

describe.skipIf(!ROOT)("実データで、書き方の替わった所を数える", () => {
  test("作品ごとの件数", { timeout: 600_000 }, () => {
    const report: string[] = [];
    for (const entry of fs.readdirSync(ROOT!, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "backups" || entry.name.startsWith(".")) continue;
      const dir = path.join(ROOT!, entry.name);
      const files = fs
        .readdirSync(dir)
        .filter((name) => /\.(txt|md)$/.test(name))
        .map((fileName) => {
          const filePath = path.join(dir, fileName);
          return {
            episode: { ...parseEpisodeFileName(fileName), filePath, fileName },
            text: decodeBytes(fs.readFileSync(filePath)).text,
          };
        })
        .sort((left, right) => compareEpisodes(left.episode, right.episode));
      const sources = buildNotationSources(files);
      const chars = sources.reduce((sum, source) => sum + source.body.length, 0);

      const startedAt = performance.now();
      const groups = detectNotationVariants(sources, { properNouns: [] });
      const detectedAt = performance.now();
      const shiftsOf = createNotationShiftFinder();
      const lines = groups
        .map((group) => ({ label: group.label, line: describeNotationShifts(group, shiftsOf(group)) }))
        .filter(({ line }) => line !== "");
      const doneAt = performance.now();

      // **見つける側も実データで数える。** 語の出方は本物のまま、書き方だけを
      // メモリの上で「前は2番目・後ろは1番目」に振り直す（20回に1回は逆にする）
      const lastOrder = Math.max(0, ...sources.map((source) => source.episode?.order ?? 0));
      let planted = 0;
      let found = 0;
      let far = 0;
      for (const group of groups) {
        if (group.kind === "digit_width") continue;
        for (const share of [0.33, 0.5, 0.67]) {
          const at = Math.round(lastOrder * share);
          const all = group.forms.flatMap((form) => form.occurrences);
          const isNew = all.map((one, index) => (one.episode ? one.episode.order >= at : true) !== (index % 20 === 7));
          const [to, from] = group.forms;
          const shifts = shiftsOf({
            ...group,
            forms: [
              { ...to, occurrences: all.filter((_, index) => isNew[index]) },
              { ...from, occurrences: all.filter((_, index) => !isNew[index]) },
            ],
          });
          planted++;
          const shift = shifts.narration ?? shifts.dialogue;
          if (!shift) continue;
          if (shift.to === to.surface && Math.abs(shift.episode.order - at) <= 5) found++;
          else far++;
        }
      }

      report.push(
        `${entry.name}：${sources.length}話 ${chars}字／揺れ ${groups.length}組／替わった ${lines.length}組` +
          `／組を探す ${(detectedAt - startedAt).toFixed(0)}ms・境を探す ${(doneAt - detectedAt).toFixed(0)}ms` +
          `／仕込み ${planted}のうち見つけた ${found}・場所違い ${far}`,
        ...lines.map(({ label, line }) => `    ${label}  ${line}`)
      );
    }
    if (REPORT) fs.writeFileSync(REPORT, report.join("\n"), "utf-8");
    expect(report.length).toBeGreaterThan(0);
  });
});

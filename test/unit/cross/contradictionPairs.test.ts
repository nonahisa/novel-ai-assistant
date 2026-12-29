import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DIFF_MARK,
  PAIR_SIDES,
  chaptersOfSide,
  loadContradictionPairs,
  targetsOfSide,
  writePairWork,
} from "../../../scripts/contradictionPairs.mjs";
import { PAIR_TYPES } from "../../../scripts/measureScoring.mjs";
import { contradictionPrompt } from "../../../src/mcp/tools/contradiction";
import { factContradictionPrompt } from "../../../src/mcp/tools/factContradiction";
import { parseCharacter } from "../../../src/models/character";
import { parseLocation } from "../../../src/models/location";
import { parseWorldItem } from "../../../src/models/world";
import { parseSynopsisSet } from "../../../src/models/synopsis";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 矛盾検知の「対」の台（`test/fixtures/seeded/contradiction-pairs/`）の整合。
 *
 * **台が壊れていると、測った数がまるごと嘘になる。** とくに P-12 は、材料が
 * 1つも当たらない話を黙って飛ばすので、名前の書き間違い1つで
 * 「検出0・誤検知0」という測れたような数が出る。AIは呼ばない。
 */
const pairs = loadContradictionPairs();
let root = "";

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-pairs-test-"));
});
afterAll(() => {
  removeTempFolder(root);
});

describe("矛盾検知の対の台", () => {
  it("8つの型に10件ずつあり、どの型にも罠が3件以上ある", () => {
    for (const type of PAIR_TYPES) {
      const own = pairs.filter((pair) => pair.type === type);
      expect(own, type).toHaveLength(10);
      expect(own.filter((pair) => pair.trap).length, type).toBeGreaterThanOrEqual(3);
    }
    expect(new Set(pairs.map((pair) => pair.id)).size).toBe(pairs.length);
  });

  it.each(pairs)("$id：対の違いは差し替えた所だけで、答えの引用が本文に1か所ずつある", (pair) => {
    const marks = pair.chapters.flatMap((chapter) =>
      chapter.lines.filter((line) => line.includes(DIFF_MARK))
    );
    // 印は1つだけで、行まるごと（字の途中に置くと差し替わらない）
    expect(marks).toEqual([DIFF_MARK]);
    expect(pair.seeded.lines).not.toEqual(pair.clean.lines);
    // 罠の札と、仕込み無しの側の種類がそろっている
    expect(pair.clean.kind).toBe(pair.trap ? "罠" : "素直");

    for (const side of PAIR_SIDES) {
      const text = chaptersOfSide(pair, side)
        .flatMap((chapter) => chapter.lines)
        .join("\n");
      expect(text).not.toContain(DIFF_MARK);
      const [own, against] = targetsOfSide(pair, side);
      // 5字より短い引用は、採点で「重なり」に数えられない
      expect(own.where.length).toBeGreaterThanOrEqual(5);
      // 2つが同じ行だと、相手の所への指摘を仕込みの検出に数えてしまう
      expect([own.file, own.lines.start]).not.toEqual([against.file, against.lines.start]);
      expect(pair[side].lines.some((line) => line.includes(pair.against))).toBe(false);
      // 登録した人物は、本文か設定のどこかで名前のまま使われている
      expect(pair.people.some((person) => text.includes(person.name))).toBe(true);
    }
    if (!pair.trap) {
      // 素直な対では、食い違う文が仕込み無しの側に残っていない
      const clean = chaptersOfSide(pair, "clean").flatMap((chapter) => chapter.lines);
      expect(clean.some((line) => line.includes(pair.seeded.where))).toBe(false);
    }
  });

  it.each(pairs)("$id：両側とも製品が読めて、どちらの道でも全話が送られる", (pair) => {
    for (const side of PAIR_SIDES) {
      const folder = path.join(root, pair.id, side);
      writePairWork(pair, side, folder);
      const read = (sub: string) => {
        const dir = path.join(folder, "設定", sub);
        if (!fs.existsSync(dir)) return [];
        return fs
          .readdirSync(dir)
          .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
      };
      expect(read("characters").map(parseCharacter)).toHaveLength(pair.people.length);
      expect(read("locations").map(parseLocation)).toHaveLength(pair.places?.length ?? 0);
      expect(read("world").map(parseWorldItem)).toHaveLength(pair.world?.length ?? 0);
      expect(
        parseSynopsisSet(
          JSON.parse(
            fs.readFileSync(path.join(folder, "設定", "chapter_synopses.json"), "utf8")
          )
        ).episodes
      ).toHaveLength(pair.chapters.length);

      const facts = factContradictionPrompt({ folder, numCtx: 16384 });
      expect(facts.unreadableFiles).toEqual([]);
      expect(facts.chunks).toHaveLength(pair.chapters.length);
      expect(facts.knownCharacters).toBe(pair.people.length);

      for (const [index, chapter] of chaptersOfSide(pair, side).entries()) {
        const asked = contradictionPrompt({
          folder,
          filePath: chapter.file,
          numCtx: 16384,
        });
        // 材料が当たらない話は送られず、測ったことにならない
        expect(asked.skipped).toEqual([]);
        expect(asked.chunks).toHaveLength(1);
        // 前の話のあらすじも届いている（ここが切れても警告は出ない）
        for (const before of pair.chapters.slice(0, index)) {
          expect(asked.chunks[0].userPrompt).toContain(before.synopsis);
        }
        for (const item of pair.world ?? []) {
          expect(asked.chunks[0].userPrompt).toContain(item.description);
        }
      }
    }
  });
});

import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  LOCK_DIRECTORY,
  LOCK_FILE,
  acquireLockEvents,
  parseLockEvents,
  releaseLockEvents,
  resolveLocks,
} from "../../../src/models/fileLock";
import { jsonlText } from "../../../src/core/jsonlAppend";

/**
 * 鍵の台帳へ足す「取る・外す」の行（1.14.6 に `fileLockStore.ts` から移した純粋な部分）。
 * `vscode` を読まずに import できる（モバイル版が取り込める）ことの確かめも兼ねる。
 */
describe("鍵の台帳の行", () => {
  test("置き場の名前は今までと同じ", () => {
    expect(`${LOCK_DIRECTORY}/${LOCK_FILE}`).toBe("locks/locks.jsonl");
  });

  test("「取る」の行。項目の順は kind・file・holder・holderKind・time・note", () => {
    const events = acquireLockEvents(
      ["第1章/episode_0001.md", "第1章/episode_0002.md"],
      "編集 太郎",
      "editor",
      "校閲中",
      new Date("2026-12-08T01:00:00.000Z")
    );
    expect(jsonlText(events)).toBe(
      '{"kind":"acquire","file":"第1章/episode_0001.md","holder":"編集 太郎","holderKind":"editor","time":"2026-12-08T01:00:00.000Z","note":"校閲中"}\n' +
        '{"kind":"acquire","file":"第1章/episode_0002.md","holder":"編集 太郎","holderKind":"editor","time":"2026-12-08T01:00:00.000Z","note":"校閲中"}\n'
    );
  });

  test("「外す」の時刻は今。鍵の無いファイルも今", () => {
    const now = Date.parse("2026-12-08T02:00:00.000Z");
    const held = resolveLocks(
      acquireLockEvents(["a.md"], "編集", "editor", "", new Date("2026-12-08T01:00:00.000Z"))
    );
    expect(jsonlText(releaseLockEvents(["a.md", "b.md"], "作者", "author", "", held, now))).toBe(
      '{"kind":"release","file":"a.md","holder":"作者","holderKind":"author","time":"2026-12-08T02:00:00.000Z","note":""}\n' +
        '{"kind":"release","file":"b.md","holder":"作者","holderKind":"author","time":"2026-12-08T02:00:00.000Z","note":""}\n'
    );
  });

  test("端末の時計が遅れていても、外す行は鍵より 1ms 新しい（解除したのに鍵が残らない）", () => {
    const lockedAt = new Date("2026-12-08T05:00:00.000Z");
    const events = acquireLockEvents(["第1章\\A.md"], "編集", "editor", "", lockedAt);
    const held = resolveLocks(events);
    const late = Date.parse("2026-12-08T04:00:00.000Z");
    // 区切りと大小が違っても同じ鍵を見る（normalizeFile）
    const release = releaseLockEvents(["第1章/a.md"], "作者", "author", "", held, late);
    expect(release[0].time).toBe("2026-12-08T05:00:00.001Z");
    expect(resolveLocks(parseLockEvents(jsonlText([...events, ...release]))).size).toBe(0);
  });

  test("models/fileLock.ts は何も import しない（モバイル版・MCP がそのまま読める）", () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../../../src/models/fileLock.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/^\s*import\s/m);
  });
});

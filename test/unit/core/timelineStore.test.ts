import * as path from "path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test } from "vitest";
import { Uri, workspace } from "../support/vscodeStub";
import { TimelineStore } from "../../../src/core/timelineStore";
import {
  addTimepoint,
  assignEpisode,
  moveTimepoint,
  toTimelineEpisodePath,
  validateTimeline,
} from "../../../src/core/timelineEdit";
import { emptyTimeline } from "../../../src/models/timeline";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/**
 * 時期を作って話へ結んだものが `設定/timeline.json` に残り、**開き直しても
 * 同じに読める**か（設計書6.39。実機確認リスト F-44 の代わり）。
 *
 * 「時期・系統を編集」は、選んだ結果を `timelineEdit.ts` で組み立て、
 * `TimelineStore.save` で書く（`features/chronicleEdit.ts`）。ここでは
 * 画面の問いを飛ばして、**同じ組み立てと同じ保存の口**を通す。
 * 開き直しは、新しい `TimelineStore` で読み直すことで写す（保存した側の
 * 控えを持たない）。2回目の保存は既存ファイルがある道（退避 → 新規作成）を通る。
 */

const work: WorkEntry = {
  id: "work_test",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-09-04T00:00:00.000Z",
};

const timelinePath = Uri.file(
  path.join(work.folderPath, "設定", "timeline.json")
).fsPath;

const disk = new Map<string, Uint8Array>();

beforeEach(() => {
  disk.clear();
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "empty" });
});

const episode3 = path.join(work.folderPath, "本文", "003.txt");

describe("時期を作り、話へ結んで保存する", () => {
  test("まだ無ければ、系統なしとして読める（ファイルは作らない）", async () => {
    expect(await new TimelineStore(work).load()).toEqual(emptyTimeline());
    expect(disk.has(timelinePath)).toBe(false);
  });

  /** 2台のバージョンが違うあいだ、古いほうの保存で新しい欄を落とさない（設計書5.5.18） */
  test("知らない欄と、新しい形の番号を残して書く（足す・付け替える・並べ替える・確かめを通す）", async () => {
    const raw = {
      schemaVersion: "0.2",
      calendar: { name: "王暦" },
      lines: [{ id: "ln_001", label: "本編", kind: "main", canonical: true, branchFrom: null, note: "", color: "青" }],
      timepoints: [
        { id: "tp_001", lineId: "ln_001", label: "冬", absolute: null, note: "", season: 4 },
        { id: "tp_002", lineId: "ln_001", label: "春", absolute: null, note: "", season: 1 },
      ],
      episodes: [{ filePath: "本文/003.txt", timepointId: "tp_001", note: "メモ", hour: "夜明け" }],
    };
    disk.set(timelinePath, new TextEncoder().encode(JSON.stringify(raw)));
    const store = new TimelineStore(work);
    const moved = moveTimepoint(await store.load(), "tp_002", "up");
    const assigned = assignEpisode(moved, "本文/003.txt", "tp_002");
    const made = addTimepoint(assigned, { label: "夏" });
    await store.save(validateTimeline(made.timeline));
    expect(JSON.parse(new TextDecoder().decode(disk.get(timelinePath)))).toEqual({
      ...raw,
      timepoints: [
        raw.timepoints[1],
        raw.timepoints[0],
        { id: "tp_003", lineId: "ln_001", label: "夏", absolute: null, note: "" },
      ],
      episodes: [{ ...raw.episodes[0], timepointId: "tp_002" }],
    });
  });

  test("保存すると timeline.json ができ、開き直しても時期と結びつきが残る", async () => {
    const store = new TimelineStore(work);
    const made = addTimepoint(await store.load(), {
      label: "十年前",
      absolute: "王暦302年",
    });
    const assigned = assignEpisode(
      made.timeline,
      toTimelineEpisodePath(work.folderPath, episode3),
      made.timepoint.id
    );
    await store.save(assigned);

    expect(disk.has(timelinePath)).toBe(true);

    const reopened = await new TimelineStore(work).load();
    expect(reopened.timepoints.map((point) => point.label)).toEqual(["十年前"]);
    expect(reopened.timepoints[0].absolute).toBe("王暦302年");
    // 本編は、最初の時期を足したときに黙って1本だけ作られる
    expect(reopened.lines.map((line) => line.kind)).toEqual(["main"]);
    expect(reopened.episodes).toEqual([
      { filePath: "本文/003.txt", timepointId: made.timepoint.id, note: "" },
    ]);
  });

  test("2回目の保存（既にファイルがある）でも、足したものが読み直せる", async () => {
    const first = new TimelineStore(work);
    const one = addTimepoint(await first.load(), { label: "十年前" });
    await first.save(one.timeline);

    // 開き直してから、2つ目の時期を足して結び直す
    const second = new TimelineStore(work);
    const two = addTimepoint(await second.load(), { label: "本編開始" });
    await second.save(
      assignEpisode(
        two.timeline,
        toTimelineEpisodePath(work.folderPath, episode3),
        two.timepoint.id
      )
    );

    const reopened = await new TimelineStore(work).load();
    expect(reopened.timepoints.map((point) => point.label)).toEqual([
      "十年前",
      "本編開始",
    ]);
    expect(reopened.episodes[0]?.timepointId).toBe(two.timepoint.id);
    // 前の版は消さずに回復先へ退避している（上書きの道を使わない）
    const backups = [...disk.keys()].filter((key) => key.endsWith(".bak"));
    expect(backups).toHaveLength(1);
  });

  test("「時期・系統を編集」は、この保存の口だけで書く", () => {
    // 画面の問いから組み立てた結果を、上の試験と同じ口へ渡していること
    const source = readFileSync("src/features/chronicleEdit.ts", "utf8");
    expect(source).toContain("new TimelineStore(work)");
    expect(source).toContain("await context.store.save(validated);");
    expect(source).not.toMatch(/atomicWriteFile|workspace\.fs\.writeFile/);
  });
});

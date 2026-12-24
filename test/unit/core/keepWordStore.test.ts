import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { AllowedFactContradictionStore } from "../../../src/core/allowedFactContradictionStore";
import { IjiDokunChoiceStore } from "../../../src/core/ijiDokunChoiceStore";
import { KeepWordStore } from "../../../src/core/keepWordStore";
import { NotationChoiceStore } from "../../../src/core/notationChoiceStore";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

/**
 * 1件足す・外すだけで、ファイルのほかの所を落とさないこと（2026-12-24）。
 *
 * 1件の出し入れは全部の件を書き直すので、読むときに拾わなかったものは次の保存で消える。
 * 新しい版の製品やモバイル版が足した欄は、2台の同期で合わせても（`core/keyedListMerge.ts`）、
 * そのあと1語足しただけで落ちていた。
 */

const work: WorkEntry = {
  id: "w-lists",
  title: "坂の局",
  folderPath: absPath("novels", "lists"),
  registeredAt: "2026-12-24T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();
const at = (name: string): string => Uri.file(path.join(work.folderPath, "設定", name)).fsPath;
const put = (name: string, value: unknown): void =>
  void disk.set(at(name), new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
const get = (name: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(disk.get(at(name)))) as Record<string, unknown>;

beforeEach(() => {
  disk.clear();
  workspace.fs = memoryFs(disk) as typeof workspace.fs;
});

describe("指摘対象外の語（設定/keep_words.json）", () => {
  const KEEP = "keep_words.json";
  const hayo = { word: "はよ", note: "姉の口癖", addedAt: "2026-12-01", 色: "赤" };

  test("1語足しても、知らない欄・語の無い項目・同じ語の2件目が残る", async () => {
    const second = { word: "はよ", note: "2件目" };
    put(KEEP, { schemaVersion: 1, 並べ方: "五十音", words: [hayo, { memo: "手書き" }, second] });
    await new KeepWordStore(work).add("ほな");
    expect(get(KEEP)).toEqual({
      schemaVersion: 1,
      並べ方: "五十音",
      words: [
        hayo,
        { word: "ほな", note: "", addedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
        { memo: "手書き" },
        second,
      ],
    });
  });

  test("1語外しても、ほかの語の知らない欄が残る。同じ語の2件目は一緒に外れる（残すと効き直す）", async () => {
    put(KEEP, { schemaVersion: 1, words: [hayo, { word: "ほな", 色: "青" }, "はよ", { memo: "手書き" }] });
    expect(await new KeepWordStore(work).remove("はよ")).toBe(true);
    expect(get(KEEP).words).toEqual([
      { word: "ほな", note: "", addedAt: "", 色: "青" },
      { memo: "手書き" },
    ]);
    expect((await new KeepWordStore(work).load()).words.map((one) => one.word)).toEqual(["ほな"]);
  });

  test("無い語は外せない。ファイルも書き直さない", async () => {
    put(KEEP, { schemaVersion: 1, words: [hayo] });
    const before = disk.get(at(KEEP));
    expect(await new KeepWordStore(work).remove("せや")).toBe(false);
    expect(disk.get(at(KEEP))).toBe(before);
  });
});

describe("ほかの一覧も、1件足しただけで知らない欄を落とさない", () => {
  const CASES: Array<[string, string, Record<string, unknown>, () => Promise<unknown>]> = [
    ["keep_words.json", "words", { word: "はよ", note: "", addedAt: "" }, () => new KeepWordStore(work).add("ほな")],
    [
      "notation_choices.json",
      "choices",
      { surface: "出来る", reading: "できる", decidedAt: "2026-12-01" },
      () => new NotationChoiceStore(work).record([{ surface: "事", reading: "こと", decidedAt: "2026-12-02" }]),
    ],
    [
      "iji_dokun_choices.json",
      "choices",
      { group: "kiku", kanji: "聞", reading: "きく", decidedAt: "2026-12-01" },
      () =>
        new IjiDokunChoiceStore(work).record({ group: "au", kanji: "逢", reading: "あう", decidedAt: "2026-12-02" }),
    ],
    [
      "allowed_fact_contradictions.json",
      "entries",
      mark("甲"),
      () => new AllowedFactContradictionStore(work).record(mark("乙")),
    ],
  ];

  test.each(CASES)("%s", async (name, field, one, addAnother) => {
    put(name, { schemaVersion: 1, 並べ方: "五十音", [field]: [{ ...one, 色: "赤" }] });
    await addAnother();
    const written = get(name);
    expect(written.並べ方).toBe("五十音");
    expect((written[field] as unknown[])[0]).toEqual({ ...one, 色: "赤" });
    expect(written[field]).toHaveLength(2);
  });

  test.each(CASES)("%s：新しい形の番号を、この版の番号へ書き下ろさない", async (name, field, one, addAnother) => {
    // 書き下ろすと、2台の合わせ（この版の知らない形は決めずに訊く）が、古い形だと読んで合わせてしまう
    put(name, { schemaVersion: 2, [field]: [one] });
    await addAnother();
    expect(get(name).schemaVersion).toBe(2);
  });

  test("表記を決め直しても、その読みの知らない欄は残る", async () => {
    put("notation_choices.json", {
      schemaVersion: 1,
      choices: [{ surface: "出来る", reading: "できる", decidedAt: "2026-12-01", 色: "赤" }],
    });
    await new NotationChoiceStore(work).record([{ surface: "できる", reading: "できる", decidedAt: "2026-12-02" }]);
    expect(get("notation_choices.json").choices).toEqual([
      { surface: "できる", reading: "できる", decidedAt: "2026-12-02", 色: "赤" },
    ]);
  });
});

function mark(key: string) {
  return {
    key,
    scope: "value" as const,
    type: "設定",
    subject: "春人",
    predicate: key,
    before: "黒",
    after: "茶",
    beforeChapter: 1,
    afterChapter: 3,
    decidedAt: "2026-12-01T00:00:00.000Z",
  };
}

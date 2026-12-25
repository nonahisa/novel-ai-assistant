import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fileReader, setFileReaderForTests } from "../../../src/core/fileRead";
import { settleLogWrites } from "../../../src/core/logger";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";

/**
 * 話のフォルダーが読めない間に、あらすじを作っても、その中の話のあらすじは消えない（2026-12-26 の点検）。
 *
 * 走査の一覧には、読めないフォルダーの話が入っていない。一覧をもとにあらすじの記録を組み直すと、
 * 見えない話の分が落ちる。いまは1話ずつ足す・差し替えるだけなので残る。組み直す形に変えたら、ここで落ちる
 */
let harness: ExtractHarness;
let confirms: ConfirmPicker;
vi.mock("../../../src/ai/registry", () => ({ ensureConfigured: async () => harness.resolved() }));
const { generateSynopses } = await import("../../../src/features/generateSynopses");

const HIDDEN = "第二章";
const LEDGER = "設定/chapter_synopses.json";
type Row = { chapter: number; synopsis: string };
const rows = async (): Promise<Row[]> => (await harness.readJson<{ episodes: Row[] }>(LEDGER))?.episodes ?? [];

beforeEach(async () => {
  harness = await createExtractHarness();
  confirms = answerConfirms("実行");
  for (const [folder, chapter] of [["第一章", 1], ["第一章", 2], [HIDDEN, 3], [HIDDEN, 4]] as const) {
    await harness.put(`本文/${folder}/${String(chapter).padStart(3, "0")}_橋.txt`, `灯は${chapter}本目の橋を渡った。\n`);
  }
});

afterEach(async () => {
  setFileReaderForTests(undefined);
  confirms.restore();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

/** 「第二章」のフォルダーだけが読めない読み口。走査の本物の読み口と同じく、知らせて残りを返す */
async function hideFolder(): Promise<void> {
  const real = await fileReader();
  setFileReaderForTests({
    ...real,
    readTextTree: async (dirPath, accept, maxDepth, onUnreadable) => {
      onUnreadable?.(`${dirPath}/${HIDDEN}`, new Error("EACCES"));
      const files = await real.readTextTree(dirPath, accept, maxDepth, onUnreadable);
      return files.filter((file) => !file.path.includes(HIDDEN));
    },
  });
}

test("読めないフォルダーの話のあらすじは、ほかの話を作り直しても残る", async () => {
  harness.answer = () => ({ synopsis: "前のあらすじ。", subtitles: [], confidence: "high", emotion: null });
  await generateSynopses(harness.work, harness.registry());
  expect((await rows()).map((row) => row.chapter)).toEqual([1, 2, 3, 4]);

  await hideFolder();
  await harness.put("本文/第一章/001_橋.txt", "灯は橋を戻った。\n");
  harness.answer = () => ({ synopsis: "新しいあらすじ。", subtitles: [], confidence: "high", emotion: null });
  await generateSynopses(harness.work, harness.registry());

  expect((await rows()).map((row) => [row.chapter, row.synopsis])).toEqual([
    [1, "新しいあらすじ。"],
    [2, "前のあらすじ。"],
    [3, "前のあらすじ。"],
    [4, "前のあらすじ。"],
  ]);
});

import { describe, expect, test } from "vitest";
import type { SaveResult } from "../../../src/core/manuscriptSave";
import { ManuscriptEditorProvider } from "../../../src/features/manuscriptEditor";
import { Uri } from "../support/vscodeStub";

/**
 * 保存の便の終わりに、同期を始めるか（［保存・同期］。設計書6.124.4）。
 *
 * 画面の［保存］の本体（`saveFromButton`）をそのまま走らせる。**保存できなければ同期しない**・
 * **画面へ結果を返してから始める**・**終わりを待たない**の3つを見る。
 */
type Save = (
  document: unknown,
  panel: unknown,
  seq: number,
  tracker: unknown,
  pageSeq: unknown,
  editNotTaken: () => boolean,
  savedCount: () => number,
  takeSync: (saved: boolean) => boolean
) => Promise<void>;

async function run(options: { saves: boolean; asked: boolean }) {
  const order: string[] = [];
  const results: SaveResult[] = [];
  const asked: boolean[] = [];
  const provider = new ManuscriptEditorProvider(
    {
      workOf: () => undefined,
      syncTarget: {
        has: () => true,
        onDidChange: () => ({ dispose: () => undefined }),
        // 終わらない同期（確認の窓が開いたまま）でも、保存の便は終わる
        sync: () => void order.push("同期"),
      },
    } as never,
    "setting",
    "novelai.manuscriptEditor"
  );
  let dirty = true;
  const document = {
    uri: Uri.file("C:/書庫/作品/本文/001.txt"),
    get isDirty() {
      return dirty;
    },
    save: async () => {
      if (options.saves) dirty = false;
      return options.saves;
    },
    getText: () => "本文",
  };
  const panel = {
    webview: {
      postMessage: async (message: { type: string }) => {
        order.push(message.type);
        if (message.type === "saveResult") results.push(message as SaveResult);
        return true;
      },
    },
  };
  const save = (provider as unknown as { saveFromButton: Save }).saveFromButton.bind(provider);
  await save(
    document,
    panel,
    4,
    { waitFor: async () => "applied" },
    { fromPage: (seq: number) => seq },
    () => false,
    () => 0,
    (saved) => {
      asked.push(saved);
      return options.asked && saved;
    }
  );
  return { order, result: results[0], asked };
}

describe("保存のあとの同期", () => {
  test("［保存・同期］で保存できたら、結果を返してから同期を始める", async () => {
    const { order, result } = await run({ saves: true, asked: true });
    expect(order).toEqual(["saveAccepted", "saveResult", "同期"]);
    expect(result).toMatchObject({ ok: true, syncing: true });
  });

  test("保存できなければ同期しない", async () => {
    const { order, result, asked } = await run({ saves: false, asked: true });
    expect(result.ok).toBe(false);
    expect(result.syncing).toBeUndefined();
    expect(asked).toEqual([false]);
    expect(order).not.toContain("同期");
  }, 15_000);

  test("Ctrl+S（印の無い便）では、保存できても同期しない", async () => {
    const { order, result } = await run({ saves: true, asked: false });
    expect(result.ok).toBe(true);
    expect(result.syncing).toBeUndefined();
    expect(order).not.toContain("同期");
  });
});

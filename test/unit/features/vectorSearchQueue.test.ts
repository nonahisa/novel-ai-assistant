import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import type { OllamaEmbeddingProvider } from "../../../src/ai/ollamaEmbedding";

/**
 * 索引づくりの順番待ち（作者の裁定 2026-10-05。設計書6.87.23）。
 *
 * 作者が「検索索引作成／更新」を押している最中に、外部AI（MCP の run.request）
 * からの索引づくりが走ると、`vectors.bin` と `index.json` の組が食い違い、
 * 意味検索が黙って語句一致へ落ちる。**断らずに、先の索引づくりが終わるまで待つ。**
 *
 * 画面から来ても外部AIから来ても同じ芯（`buildVectorIndexCore`）を通るので、
 * 芯の入口で並ばせれば両方が同じ列に乗る。ここでは芯の最初の仕事
 * （材料を集める `buildRetrievalCorpus`）を作り物にして、**2つ目が1つ目の完了まで
 * 材料集めにすら入らないこと**を順番で確かめる。本物の Ollama は叩かない。
 */

type Corpus = Awaited<
  ReturnType<typeof import("../../../src/core/retrievalCorpus").buildRetrievalCorpus>
>;

/** 作品ごとに「材料集めが呼ばれた」を記録し、終わる時機を手で決める */
const corpusCalls: string[] = [];
const gates = new Map<string, () => void>();

vi.mock("../../../src/core/retrievalCorpus", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/core/retrievalCorpus")>();
  return {
    ...original,
    buildRetrievalCorpus: vi.fn(async (work: WorkEntry): Promise<Corpus> => {
      corpusCalls.push(work.title);
      await new Promise<void>((resolve) => gates.set(work.title, resolve));
      // 材料が空なら、芯は索引のファイルに触れずに返る（作り物のファイル操作が要らない）
      return { items: [] } as unknown as Corpus;
    }),
  };
});

/*
  画面から押す1作品の索引づくり（`buildVectorIndex`）は、最初に Ollama の埋め込みが
  使えるかを確かめる。その確かめだけを「使える」と答える作り物にする（本物の Ollama は
  叩かない）。ほかの件は作り物の口を直に渡すので、この差し替えの影響を受けない
*/
vi.mock("../../../src/ai/ollamaEmbedding", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/ai/ollamaEmbedding")>();
  return {
    ...original,
    OllamaEmbeddingProvider: class {
      async check() {
        return { ok: true };
      }
    },
  };
});

const { abortSignalOf, buildVectorIndex, buildVectorIndexCore, buildVectorIndexForWorks } =
  await import("../../../src/features/vectorSearch");
const { CancellationTokenSource, window } = await import("vscode");
const { cancelRunningTask } = await import("../../../src/views/progress");

function workOf(title: string): WorkEntry {
  return {
    id: title,
    title,
    folderPath: `C:/作品/${title}`,
    registeredAt: new Date(0).toISOString(),
  };
}

/** 材料が空なので、作り物の口は呼ばれない */
const provider = {} as unknown as OllamaEmbeddingProvider;

/** 次のマイクロタスクまで待つ（「まだ進んでいない」ことを見るのに要る） */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** 材料集めが呼ばれるまで待って、終わらせる */
async function finish(title: string): Promise<void> {
  for (let i = 0; i < 50 && !gates.has(title); i++) await settle();
  const open = gates.get(title);
  if (!open) throw new Error(`「${title}」の材料集めが始まっていません`);
  gates.delete(title);
  open();
}

afterEach(() => {
  corpusCalls.length = 0;
  gates.clear();
});

describe("画面の中止ボタンを順番待ちへ届ける", () => {
  // 3か所（1作品・全作品・外部AIからの依頼）の「待っている間も中止できる」は、
  // すべてこの写し替えに乗っている
  test("あとから中止しても、始める前から中止されていても、印が立つ", () => {
    const later = new CancellationTokenSource();
    const signal = abortSignalOf(later.token);
    expect(signal.aborted).toBe(false);
    later.cancel();
    expect(signal.aborted).toBe(true);

    const already = new CancellationTokenSource();
    already.cancel();
    expect(abortSignalOf(already.token).aborted).toBe(true);
  });
});

describe("索引づくりは同時に1つ（順番待ち）", () => {
  test("2つ同時に始めると、2つ目は1つ目が終わってから始まり、待っている間は知らせを出す", async () => {
    const waits: string[] = [];
    const first = buildVectorIndexCore(workOf("星の町"), provider, {
      isCancelled: () => false,
      report: () => undefined,
    });
    await settle();
    const second = buildVectorIndexCore(workOf("海の駅"), provider, {
      isCancelled: () => false,
      report: () => undefined,
      onWaiting: (message) => waits.push(message),
    });
    await settle();

    // 1つ目が走っている間、2つ目は材料集めにも入らない
    expect(corpusCalls).toEqual(["星の町"]);
    expect(waits).toEqual(["順番待ち：ほかの索引づくりが終わるまで待っています"]);

    await finish("星の町");
    await first;
    await finish("海の駅");
    await second;
    expect(corpusCalls).toEqual(["星の町", "海の駅"]);
  });

  test("空いていれば待たず、順番待ちの知らせも出さない", async () => {
    const waits: string[] = [];
    const run = buildVectorIndexCore(workOf("星の町"), provider, {
      isCancelled: () => false,
      report: () => undefined,
      onWaiting: (message) => waits.push(message),
    });
    await finish("星の町");
    await run;
    expect(waits).toEqual([]);
  });

  test("待っている間に中止すると、何も作らずに「中止」で返り、先の索引づくりは続く", async () => {
    const first = buildVectorIndexCore(workOf("星の町"), provider, {
      isCancelled: () => false,
      report: () => undefined,
    });
    await settle();
    const controller = new AbortController();
    const second = buildVectorIndexCore(workOf("海の駅"), provider, {
      isCancelled: () => controller.signal.aborted,
      report: () => undefined,
      signal: controller.signal,
    });
    await settle();
    controller.abort();
    const outcome = await second;
    // 失敗（failed）ではなく中止として返す——全作品の行で「失敗」と数えないため
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.result.cancelled).toBe(true);
    expect(outcome.ok && outcome.result.built).toBe(0);
    expect(corpusCalls).toEqual(["星の町"]);

    await finish("星の町");
    await first;

    // 列は壊れていない。次の索引づくりはすぐ始まる
    const third = buildVectorIndexCore(workOf("森の家"), provider, {
      isCancelled: () => false,
      report: () => undefined,
    });
    await finish("森の家");
    await third;
    expect(corpusCalls).toEqual(["星の町", "森の家"]);
  });

  test("外部AIからの全作品の索引づくりも、画面から押した1作品の完了を待つ", async () => {
    const messages: string[] = [];
    const screen = buildVectorIndexCore(workOf("星の町"), provider, {
      isCancelled: () => false,
      report: () => undefined,
    });
    await settle();
    const outside = buildVectorIndexForWorks([workOf("海の駅"), workOf("森の家")], provider, {
      isCancelled: () => false,
      report: (message) => messages.push(message),
    });
    await settle();
    expect(corpusCalls).toEqual(["星の町"]);
    expect(messages.some((message) => message.includes("順番待ち"))).toBe(true);

    await finish("星の町");
    await screen;
    await finish("海の駅");
    await finish("森の家");
    const rows = await outside;
    expect(corpusCalls).toEqual(["星の町", "海の駅", "森の家"]);
    expect(rows.map((row) => row.status)).toEqual(["failed", "failed"]);
  });

  /**
   * 画面の「検索索引作成／更新」（1作品）を、外部AIの索引づくりの最中に押した形
   * （実機確認リスト 0.99.20「後から来たほうが右下に『順番待ち：…』と出て、…待っている間に
   * 中止を押すと『中止』で返り、…1作品なら『何も作っていません』と出る」。
   * 2026-10-11 作者の指示「機械でできる実機確認」）。
   *
   * 進捗と中止ボタンは本物（`withCancellableProgress` と、［中止］が呼ぶ `cancelRunningTask`）。
   */
  test("画面の1作品の索引づくりは、待っている間は右下に順番待ちと出て、［中止］で何も作らずに終わる", async () => {
    const progressed: string[] = [];
    const informed: string[] = [];
    const originalProgress = window.withProgress;
    const originalInfo = window.showInformationMessage;
    window.withProgress = (async (
      _options: unknown,
      task: (progress: { report(value: { message?: string }): void }, token: unknown) => unknown
    ) =>
      task(
        {
          report: (value) => {
            if (value.message) progressed.push(value.message);
          },
        },
        { isCancellationRequested: false }
      )) as typeof window.withProgress;
    window.showInformationMessage = (async (message: string) => {
      informed.push(message);
      return undefined;
    }) as typeof window.showInformationMessage;
    try {
      // 先に外部AIからの索引づくりが走っている
      const outside = buildVectorIndexCore(workOf("星の町"), provider, {
        isCancelled: () => false,
        report: () => undefined,
      });
      await settle();

      const screen = buildVectorIndex(workOf("海の駅"));
      for (let i = 0; i < 20 && progressed.length === 0; i++) await settle();
      expect(progressed).toContain("順番待ち：ほかの索引づくりが終わるまで待っています");
      expect(corpusCalls).toEqual(["星の町"]);

      // 待っている最中に、右下の［中止］を押す
      await cancelRunningTask();
      expect(await screen).toBeUndefined();
      expect(informed).toEqual([
        "索引づくりを中止しました（順番待ちのあいだに中止したため、何も作成していません）。",
      ]);
      // 待っていた作品は材料集めにも入っていない。先の索引づくりは続く
      expect(corpusCalls).toEqual(["星の町"]);
      await finish("星の町");
      await outside;
    } finally {
      window.withProgress = originalProgress;
      window.showInformationMessage = originalInfo;
    }
  });

  test("全作品の索引づくりを待っている間に中止すると、残りは「中止」の行になる（失敗と数えない）", async () => {
    const screen = buildVectorIndexCore(workOf("星の町"), provider, {
      isCancelled: () => false,
      report: () => undefined,
    });
    await settle();
    const controller = new AbortController();
    const outside = buildVectorIndexForWorks([workOf("海の駅"), workOf("森の家")], provider, {
      isCancelled: () => controller.signal.aborted,
      report: () => undefined,
      signal: controller.signal,
    });
    await settle();
    controller.abort();
    const rows = await outside;
    expect(rows.map((row) => row.status)).toEqual(["cancelled", "cancelled"]);
    expect(corpusCalls).toEqual(["星の町"]);

    await finish("星の町");
    await screen;
  });
});

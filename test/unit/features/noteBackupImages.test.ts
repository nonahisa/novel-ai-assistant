import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readArrivedImages } from "../../../src/features/noteBackupImages";
import { fsPathOf } from "../support/osPath";

/**
 * note の画像を読む時間と量の上限（設計書6.121）。置くところと原稿への当て方は `importNoteBackup.test.ts`。
 * 本物の note へは行かない
 */
const original = globalThis.fetch;
const work = { id: "w", title: "作品", folderPath: fsPathOf("note_sample"), registeredAt: "" };
const resolveHost = async () => ["93.184.216.34"];
const url = (n: number) => `https://assets.st-note.com/${n}.png`;
const png = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = original;
});

test("返事の来ない1枚は20秒であきらめ、ほかは読める。中止の合図を聞かない fetch でも待ち続けない", async () => {
  globalThis.fetch = (async (asked: string) =>
    asked === url(1) ? new Promise<Response>(() => undefined) : new Response(png(20))) as unknown as typeof fetch;
  const reading = readArrivedImages({ work, addresses: [url(1), url(2)], resolveHost });
  await vi.advanceTimersByTimeAsync(20_000);
  const { body } = await reading;
  expect(body.get(url(1))).toEqual({ again: true });
  expect(body.get(url(2))).toEqual({ bytes: png(20) });
});

test("全部が遅くても、1分で終わる", async () => {
  globalThis.fetch = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
  let done = false;
  const reading = readArrivedImages({
    work,
    addresses: Array.from({ length: 20 }, (_, n) => url(n)),
    cover: url(99),
    resolveHost,
  }).then((read) => {
    done = true;
    return read;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(done).toBe(true);
  const { body, cover } = await reading;
  expect(body.size).toBe(20);
  expect(cover).toEqual({ again: true });
});

test("合計の上限を超えた分は読まない。大きな画像は、上限まで読んだところでやめる", async () => {
  vi.useRealTimers();
  let sent = 0;
  globalThis.fetch = (async (asked: string) => {
    if (asked !== url(9)) return new Response(png(4_900_000));
    // 終わりの無い画像
    return new Response(
      new ReadableStream({
        pull(controller) {
          sent += 1_000_000;
          controller.enqueue(png(1_000_000));
        },
      })
    );
  }) as unknown as typeof fetch;
  const { body } = await readArrivedImages({ work, addresses: [1, 2, 3, 4, 5, 6, 7, 9].map(url), resolveHost });
  expect([...body.values()].filter((one) => "bytes" in one)).toHaveLength(5);
  expect(body.get(url(9))).toEqual({ again: false });
  expect(sent).toBeLessThan(10_000_000);
});

test("読むものが無ければ、進捗も出さずに戻る", async () => {
  globalThis.fetch = (() => {
    throw new Error("読みに行きました");
  }) as unknown as typeof fetch;
  expect((await readArrivedImages({ work, addresses: [], resolveHost })).body.size).toBe(0);
});

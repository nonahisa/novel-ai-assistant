import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";

/** 「投稿済みの見直し」の画面（設計書6.68.11）。芯の決まりは core の postedReview.test.ts */
const scanWork = vi.fn();
vi.mock("../../../src/core/scanner", () => ({ scanWork: (...args: unknown[]) => scanWork(...args) }));
vi.mock("../../../src/core/workFormatStore", () => ({ readWorkFormat: async () => undefined }));

import { postingNotationTextHash } from "../../../src/core/postingBodyHash";
import { reviewPosted } from "../../../src/features/postedReview";
import { beginPostingKitSession, endPostingKitSession } from "../../../src/features/postingKitSession";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

const folderPath = absPath("novels", "review");
const work: WorkEntry = { id: "work_review", title: "灯台の下", folderPath, registeredAt: "2026-09-05T00:00:00.000Z" };
const at = (...names: string[]): string => Uri.file(path.join(folderPath, ...names)).fsPath;
const ledgerPath = at("設定", "投稿状態.json");
const undoPath = at(".novelai-recovery", "投稿済みの見直し.json");
const disk = new Map<string, Uint8Array>();
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const textAt = (file: string): string => new TextDecoder().decode(disk.get(file));
type Post = { episodePath: string; siteEpisodeId?: string };
const marks = (): string[] =>
  (JSON.parse(textAt(ledgerPath)) as { posts: Post[] }).posts.map((post) => `${/\d+/u.exec(post.episodePath)?.[0]}:${post.siteEpisodeId ?? "-"}`).sort();

const body = (n: number): string => `${n}話めの本文です。`;
const post = (n: number, of = n) => ({
  episodePath: `本文/第${n}話.txt`,
  site: "kakuyomu",
  postedAt: `2026-12-1${of}T03:00:00.000Z`,
  bodyHash: postingNotationTextHash(null, body(of)),
  siteEpisodeId: `90${of}`,
});
function put(bodies: string[], posts: unknown[]): void {
  disk.clear();
  bodies.forEach((text, index) => disk.set(at("本文", `第${index + 1}話.txt`), bytes(text)));
  disk.set(ledgerPath, bytes(JSON.stringify({ schemaVersion: "1", sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" }], posts })));
  const episodes = bodies.map((_, index) => ({
    fileName: `第${index + 1}話.txt`, filePath: path.join(folderPath, "本文", `第${index + 1}話.txt`), chapterStart: index + 1, chapterEnd: index + 1, subtitle: null, kind: "本編", collectedCount: null,
  }));
  scanWork.mockResolvedValue({ episodes, manuscriptDir: "本文" });
}

type Item = { label: string; description?: string; picked?: boolean; way?: string; pick?: string };
/** 一覧でつけておく話の名前。無ければ開いたままの印 */
let check: ((item: Item) => boolean) | undefined;
let way: "move" | "each" = "each";
let confirm: string | undefined;
let shown: Array<{ text: string; detail?: string; buttons: string[] }>;
let lists: Item[][];
/** 確かめの窓が開いている間に起きること */
let meanwhile: () => void;
let pressUndo = false;

beforeEach(() => {
  [check, way, confirm, shown, lists, meanwhile, pressUndo] = [undefined, "each", "変更する", [], [], () => {}, false];
  workspace.fs = memoryFs(disk);
  const notice = (text: string, ...rest: unknown[]) => {
    const detail = rest.find((one): one is { detail?: string } => typeof one === "object" && one !== null)?.detail;
    const buttons = rest.filter((one): one is string => typeof one === "string");
    shown.push({ text, detail, buttons });
    return buttons;
  };
  Object.assign(window, {
    showInformationMessage: async (text: string, ...rest: unknown[]) => (notice(text, ...rest).includes("元に戻す") && pressUndo ? "元に戻す" : undefined),
    showErrorMessage: async (text: string, ...rest: unknown[]) => void notice(text, ...rest),
    showWarningMessage: async (text: string, ...rest: unknown[]) => {
      if (!notice(text, ...rest).includes("変更する")) return undefined;
      meanwhile();
      return confirm;
    },
    showQuickPick: async (items: Item[], options: { canPickMany?: boolean }) => {
      lists.push(items);
      if (options.canPickMany) return items.filter((item) => (check ? check(item) : item.picked));
      return items.find((item) => item.way === way) ?? items.find((item) => item.pick === (pressUndo ? "undo" : "kakuyomu"));
    },
  });
});
const last = () => shown.at(-1);

describe("投稿済みの見直し", () => {
  test("1話の印を外す。確かめの窓に、起きることと番号が外れることを書き、もう一度開くと元に戻せる", async () => {
    put([body(1), body(2), body(3)], [post(1), post(2)]);
    const before = JSON.parse(textAt(ledgerPath)).posts;
    check = (item) => item.label === "第1話";
    expect(await reviewPosted(work)).toBe(true);
    expect(marks()).toEqual(["1:901"]);
    const asked = shown.find((one) => one.buttons.includes("変更する"));
    expect(asked?.detail).toContain("外す（1話）：第2話");
    expect(asked?.detail).toContain("同じ話を2本公開するおそれ");
    expect(asked?.detail).toContain("番号（1件）");
    expect(disk.has(undoPath)).toBe(true);

    pressUndo = true;
    expect(await reviewPosted(work)).toBe(true);
    expect(JSON.parse(textAt(ledgerPath)).posts).toEqual(before);
    expect(disk.has(undoPath)).toBe(false);
  });

  test("別の話に付いた印は、移す案を先に出し、選ぶと番号ごと移る", async () => {
    put(["差し込んだ話です。", body(1), body(2)], [post(1), post(2)]);
    way = "move";
    expect(await reviewPosted(work)).toBe(true);
    expect(lists[0][0].label).toContain("本文が同じ話へ移す（2話）");
    expect(shown.find((one) => one.buttons.includes("変更する"))?.detail).toContain("第1話→第2話、第2話→第3話");
    expect(marks()).toEqual(["2:901", "3:902"]);
  });

  test("一覧には、投稿した日・番号・別の話と同じことを添える", async () => {
    put([body(3), body(2), "直した話です。"], [post(2), post(3)]);
    await reviewPosted(work);
    const rows = lists.at(-1)!;
    expect(rows.map((row) => row.picked)).toEqual([false, true, true]);
    expect(rows[1].description).toBe("2026-12-12 に投稿・番号 902");
    expect(rows[2].description).toBe("2026-12-13 に投稿・番号 903・投稿した本文は第1話と同じ");
  });

  test("何も変えない・確かめの窓でやめると、記録も控えも書かない", async () => {
    put([body(1), body(2)], [post(1)]);
    const before = textAt(ledgerPath);
    expect(await reviewPosted(work)).toBe(false);
    [check, confirm] = [() => true, undefined];
    expect(await reviewPosted(work)).toBe(false);
    expect([textAt(ledgerPath), disk.has(undoPath)]).toEqual([before, false]);
  });

  test("確かめの窓を開いている間に記録が変わったら、上書きせず、前の控えも残す", async () => {
    put([body(1), body(2)], [post(1), post(2)]);
    check = (item) => item.label === "第1話";
    await reviewPosted(work);
    const kept = textAt(undoPath);
    const changed = textAt(ledgerPath).replace("901", "777");
    meanwhile = () => disk.set(ledgerPath, bytes(changed));
    check = () => false;
    expect(await reviewPosted(work)).toBe(false);
    expect([textAt(ledgerPath), textAt(undoPath)]).toEqual([changed, kept]);
    expect(last()?.text).toContain("投稿の記録は変えていません");
  });

  test("投稿の案内が開いている間は変えない（確かめの窓の間に開いたときも）", async () => {
    put([body(1), body(2)], [post(1)]);
    const before = textAt(ledgerPath);
    check = () => true;
    meanwhile = () => beginPostingKitSession(work.id);
    try {
      expect(await reviewPosted(work)).toBe(false);
      expect(await reviewPosted(work)).toBe(false);
    } finally {
      endPostingKitSession(work.id);
    }
    expect(textAt(ledgerPath)).toBe(before);
    expect(last()?.text).toContain("投稿の案内が開いている");
  });

  test("見直しのあとに話を差し込んだら、元に戻さない（控えた名前は別の話を指す）", async () => {
    put([body(1), body(2)], [post(1), post(2)]);
    check = (item) => item.label === "第1話";
    await reviewPosted(work);
    const [ledger, undo] = [textAt(ledgerPath), disk.get(undoPath)!];
    put(["差し込んだ話です。", body(1), body(2)], []);
    disk.set(ledgerPath, bytes(ledger));
    disk.set(undoPath, undo);
    pressUndo = true;
    expect(await reviewPosted(work)).toBe(false);
    expect(textAt(ledgerPath)).toBe(ledger);
    expect(last()?.text).toContain("話の並びが変わっています");
  });

  test("壊れた控えがあっても、見直しはできる", async () => {
    put([body(1)], [post(1)]);
    disk.set(undoPath, bytes("{こわれた"));
    check = () => false;
    expect(await reviewPosted(work)).toBe(true);
    expect(marks()).toEqual([]);
  });
});

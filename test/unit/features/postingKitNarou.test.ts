import * as path from "path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { postNewEpisode } from "../../../src/features/postingKit";
import { HELPER_SITES_KEY, usePostingHelperMemory } from "../../../src/features/postingHelperPreference";
import { usePostingPublishMemory } from "../../../src/features/postingPublishMemory";
import { scanWork } from "../../../src/core/scanner";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * なろうへヘルパーで渡す（設計書6.79.10）：割り込みの番号・前書きと後書き・数字の小説番号。
 * 話の一覧は本物の走査を通す（番号は一覧の並びから数えるため）。
 */
const work: WorkEntry = {
  id: "work_narou",
  title: "氷の街",
  folderPath: absPath("novels", "narouHelper"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};
const inWork = (...parts: string[]) => Uri.file(path.join(work.folderPath, ...parts)).fsPath;
const disk = new Map<string, Uint8Array>();
const stored = new Map<string, unknown>();
const informed: string[] = [];
const warned: string[] = [];
const put = (value: string): Uint8Array => new TextEncoder().encode(value);

interface PickItem {
  label: string;
  description?: string;
  detail?: string;
  answer?: string;
}
let shown: Array<{ items: PickItem[]; placeHolder: string; clipboard: string; opened: number }> = [];
let asked: Array<{ title: string; prompt: string; value: string; clipboard: string; opened: number }> = [];
/** 前書き・後書きの画面で打つ字（開かれたら打って閉じる） */
let typed: { preface: string; postscript: string };

function answers(picks: string[], inputs: Array<string | undefined>): void {
  shown = [];
  asked = [];
  Object.assign(window, {
    showQuickPick: async (items: PickItem[], options?: { placeHolder?: string }) => {
      const notYet = answerNotPostedYet(items);
      if (notYet) return notYet;
      shown.push({ items, placeHolder: options?.placeHolder ?? "", clipboard: env.clipboard.text, opened: env.opened.length });
      const wanted = picks.shift();
      return items.find((item) => item.answer === wanted);
    },
    showInputBox: async (options: { title: string; prompt: string; value: string }) => {
      asked.push({ ...options, clipboard: env.clipboard.text, opened: env.opened.length });
      if (inputs.length === 0) throw new Error(`入力欄が余分に出ました: ${options.title}`);
      const next = inputs.shift();
      return next === "enter" ? options.value : next;
    },
  });
}

/** 1〜4話と登場人物紹介。`posted` の話をなろうへ出してある */
function writeWork(posted: string[], extra: object = {}): void {
  for (const name of ["001_あ.txt", "002_い.txt", "003_う.txt", "004_え.txt", "登場人物紹介.txt"]) {
    disk.set(inWork("本文", name), put(`${name}の本文です。`));
  }
  disk.set(
    inWork("設定", "投稿状態.json"),
    put(
      JSON.stringify({
        schemaVersion: "1",
        sites: [{ site: "narou", newEpisodeUrl: "https://syosetu.com/usernoveldatamanage/top/ncode/2468101/noveltype/1/" }],
        siteProfiles: [{ site: "narou", workId: "n1234ab" }],
        posts: posted.map((name) => ({ episodePath: `本文/${name}`, site: "narou", postedAt: "2026-10-01T00:00:00.000Z" })),
        rankings: [],
        ...extra,
      })
    )
  );
}

async function run(name: string): Promise<void> {
  const episode = (await scanWork(work)).episodes.find((entry) => entry.fileName === name);
  if (!episode) throw new Error(`見本に無い話: ${name}`);
  await postNewEpisode(work, {} as unknown as AIRegistry, episode);
}
const envelope = (text = env.clipboard.text) => JSON.parse(text) as Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T03:00:00Z") });
  disk.clear();
  stored.clear();
  informed.length = 0;
  warned.length = 0;
  typed = { preface: "", postscript: "" };
  env.clipboard.text = "前の中身";
  env.opened.length = 0;
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, {
    fileStat: { mtime: Date.UTC(2026, 10, 1), size: 1 },
    folderStat: { mtime: 0, size: 0 },
    readDirectory: "nested",
  });
  Object.assign(window, {
    showInformationMessage: async (message: string) => void informed.push(message),
    showWarningMessage: async (message: string) => void warned.push(message),
    showErrorMessage: async () => undefined,
    createWebviewPanel: () => {
      let closed: () => void = () => undefined;
      return {
        webview: {
          html: "",
          cspSource: "c",
          postMessage: async () => true,
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            // 受け口は2つ張られる（焦点の知らせと本体）。打つ便はどちらへ届いてもよい
            setTimeout(() => {
              listener({ type: "notes", ...typed });
              listener({ type: "close" });
            }, 0);
            return { dispose: () => undefined };
          },
        },
        active: true,
        reveal: () => undefined,
        onDidChangeViewState: () => ({ dispose: () => undefined }),
        onDidDispose: (listener: () => void) => {
          closed = listener;
          return { dispose: () => undefined };
        },
        dispose: () => closed(),
      };
    },
  });
  const memory = {
    get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => {
      if (value === undefined) stored.delete(key);
      else stored.set(key, value);
    },
  };
  usePostingHelperMemory(memory);
  usePostingPublishMemory(memory);
  stored.set(HELPER_SITES_KEY, ["narou"]);
});
afterEach(() => {
  vi.useRealTimers();
  usePostingHelperMemory();
  usePostingPublishMemory();
});

describe("画面を開く前のヘルパーの案内（T0105）", () => {
  test("取りやめると開かず、コピーし直すともう一度訊いて開く", async () => {
    writeWork([]);
    shown = [];
    const guides: number[] = [];
    Object.assign(window, {
      showQuickPick: async (items: (PickItem & { button?: string; upto?: number })[], options?: { placeHolder?: string }) => {
        const guide = items.find((item) => item.button === "開く");
        if (guide) {
          guides.push(env.opened.length);
          // コピーは済んでいる
          expect(envelope().site).toBe("narou");
          return guides.length === 1 ? undefined : guide;
        }
        const notYet = answerNotPostedYet(items);
        if (notYet) return notYet;
        shown.push({ items, placeHolder: options?.placeHolder ?? "", clipboard: env.clipboard.text, opened: env.opened.length });
        return shown.length === 1 ? items.find((item) => item.answer === "envelope") : undefined;
      },
    });
    await run("001_あ.txt");
    expect(guides).toEqual([0, 0]);
    expect(shown[0].opened).toBe(0);
    expect(shown[0].placeHolder).toContain("画面は開いていません");
    expect(shown[1].opened).toBe(1);
    expect(String(env.opened[0])).not.toContain("#");
  });
});

describe("割り込みの番号", () => {
  test("後ろに出した話があれば、コピーより前に案を見せ、Enter で番号入りになる", async () => {
    writeWork(["001_あ.txt", "003_う.txt"]);
    answers([], ["enter"]);
    await run("002_い.txt");
    expect(asked[0]).toMatchObject({ value: "2", clipboard: "前の中身", opened: 0 });
    expect(asked[0].title).toContain("割り込みの番号");
    expect(shown[0].opened).toBe(1);
    expect(envelope(shown[0].clipboard)).toMatchObject({ "novelai-post": 2, site: "narou", insertAt: 2 });
    expect(shown[0].placeHolder).toMatch(/^割り込みの番号は 2 です。ヘルパー 1.5.0 以上で入ります。/);
  });

  test("空にすると番号なし（最新話）で、版は1", async () => {
    writeWork(["001_あ.txt", "003_う.txt"]);
    answers([], [""]);
    await run("002_い.txt");
    expect(envelope(shown[0].clipboard)["novelai-post"]).toBe(1);
    expect("insertAt" in envelope(shown[0].clipboard)).toBe(false);
  });

  test("Esc なら、コピーもページを開くこともしない", async () => {
    writeWork(["001_あ.txt", "003_う.txt"]);
    answers([], [undefined]);
    await run("002_い.txt");
    expect(shown[0]).toMatchObject({ clipboard: "前の中身", opened: 0 });
  });

  test("後ろに出した話が無ければ訊かない（登場人物紹介を出してある作品でも）", async () => {
    writeWork(["001_あ.txt", "002_い.txt", "登場人物紹介.txt"]);
    answers([], []);
    await run("003_う.txt");
    expect("insertAt" in envelope(shown[0].clipboard)).toBe(false);
  });

  test("案内の項目から日時も足すと、間に予約では入れられないことを言う", async () => {
    writeWork(["001_あ.txt", "003_う.txt"]);
    answers(["publishAt", "insertAt"], ["enter", "2026-12-29 18:00", "3"]);
    await run("002_い.txt");
    expect(envelope(shown[1].clipboard)).toMatchObject({ insertAt: 2, publishAt: "2026-12-29T18:00+09:00" });
    expect(shown[1].placeHolder).toContain("掲載済みの話の間には、予約では入れられません");
    expect(asked[2].prompt).toContain("掲載済みの話の間には、予約では入れられません");
    expect(envelope(shown[2].clipboard).insertAt).toBe(3);
  });
});

describe("前書き・後書き", () => {
  test("下のほうの項目から打つと、本文と同じ変換を通して封筒に入り、コピーし直す", async () => {
    writeWork(["001_あ.txt"]);
    typed = { preface: "{氷|こおり}の話です", postscript: "</script>また来週" };
    answers(["narouNotes"], []);
    await run("002_い.txt");
    const labels = shown[0].items.map((item) => item.label);
    expect(labels.findIndex((label) => label.includes("前書き・後書き"))).toBeGreaterThan(
      labels.findIndex((label) => label.includes("飛ばす"))
    );
    expect(envelope(shown[1].clipboard)).toMatchObject({
      "novelai-post": 1,
      preface: "｜氷《こおり》の話です",
      postscript: "</script>また来週",
    });
    expect(shown[1].items.find((item) => item.answer === "narouNotes")?.description).toContain("前書き11字");
    // ページは開き直さない
    expect(env.opened).toHaveLength(1);
  });

  test("下書きは次に始めたときも入り、「投稿しました」で消える", async () => {
    writeWork(["001_あ.txt"]);
    typed = { preface: "前", postscript: "後" };
    answers(["narouNotes"], []);
    await run("002_い.txt");
    const drafts = () => [...stored.keys()].filter((key) => key.includes("NarouNotes"));
    expect(drafts()).toHaveLength(1);
    answers(["posted"], []);
    await run("002_い.txt");
    expect(envelope(shown[0].clipboard)).toMatchObject({ preface: "前", postscript: "後" });
    expect(drafts()).toHaveLength(0);
  });

  test("2万字を超えたら付けずに知らせ、本文は渡す", async () => {
    writeWork(["001_あ.txt"]);
    typed = { preface: "あ".repeat(20001), postscript: "後" };
    answers(["narouNotes"], []);
    await run("002_い.txt");
    expect("preface" in envelope(shown[1].clipboard)).toBe(false);
    expect(envelope(shown[1].clipboard).postscript).toBe("後");
    expect(shown[1].placeHolder).toMatch(/^前書きは長すぎるため付けていません（20,001字/);
    expect(warned.join("")).toContain("前書きは長すぎる");
  });
});

describe("作品の番号", () => {
  test("数字の小説番号だけを入れる。無ければ省く（Nコードは入れない）", async () => {
    writeWork(["001_あ.txt"]);
    answers([], []);
    await run("002_い.txt");
    expect("workId" in envelope(shown[0].clipboard)).toBe(false);

    writeWork(["001_あ.txt"], { siteFacts: [{ site: "narou", siteWorkNumber: "2468101", siteWorkNumberAt: "2026-11-03T00:00:00.000Z" }] });
    answers([], []);
    await run("002_い.txt");
    expect(envelope(shown[0].clipboard).workId).toBe("2468101");
  });
});

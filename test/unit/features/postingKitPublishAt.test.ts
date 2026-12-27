import * as path from "path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { postNewEpisode } from "../../../src/features/postingKit";
import { HELPER_SITES_KEY, usePostingHelperMemory } from "../../../src/features/postingHelperPreference";
import { PUBLISH_AT_KEY, usePostingPublishMemory } from "../../../src/features/postingPublishMemory";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * 公開日時を、最初のコピーより前に確かめて封筒へ入れる（設計書6.79.10）。
 *
 * **いちばん見張るのは、予定のある作品で日時の無い封筒を黙って渡さないこと**と、
 * Esc のときにコピーもページを開くこともしないこと。
 */
const work: WorkEntry = {
  id: "work_publish_at",
  title: "氷の街",
  folderPath: absPath("novels", "publishAt"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};
const inWork = (...parts: string[]) => Uri.file(path.join(work.folderPath, ...parts)).fsPath;
const URLS = {
  kakuyomu: "https://kakuyomu.jp/my/works/16816927859/episodes/new",
  alphapolis: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789",
  note: "https://note.com/notes/new",
};
type Site = keyof typeof URLS;

const disk = new Map<string, Uint8Array>();
const stored = new Map<string, unknown>();
const informed: string[] = [];
const warned: string[] = [];
let clipboardAtOpen: string[] = [];
const originalOpenExternal = env.openExternal;

const put = (value: string): Uint8Array => new TextEncoder().encode(value);

function episodeOf(chapter: number): EpisodeFile {
  const fileName = `${String(chapter).padStart(3, "0")}_話.txt`;
  const filePath = path.join(work.folderPath, "本文", fileName);
  disk.set(Uri.file(filePath).fsPath, put("本文です。"));
  return {
    filePath,
    fileName,
    ext: ".txt",
    chapterStart: chapter,
    chapterEnd: chapter,
    subtitle: "話",
    kind: "本編",
    isInitialName: false,
    counts: { gross: 0, net: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
    hasMetadata: false,
    metaTitle: null,
    declaredCharCount: null,
    metaUpdatedAt: null,
    hasConflictMarkers: false,
    collectedCount: null,
  };
}

function writeLedger(sites: Site[], posts: object[] = []): void {
  disk.set(
    inWork("設定", "投稿状態.json"),
    put(
      JSON.stringify({
        schemaVersion: "1",
        sites: sites.map((site) => ({ site, newEpisodeUrl: URLS[site] })),
        posts,
        rankings: [],
      })
    )
  );
}

/** 毎日 18:00 の連載。2026-12-28（月）が第1話 */
function writeSchedule(serial: object = {}): void {
  disk.set(
    inWork("設定", "スケジュール.json"),
    put(
      JSON.stringify({
        schemaVersion: "1",
        schedules: [
          {
            id: "s1",
            kind: "webSerial",
            name: "連載",
            followsGoals: false,
            milestone: "2026-12-28",
            targetChars: null,
            steps: [],
            serial: { weekdays: [0, 1, 2, 3, 4, 5, 6], time: "18:00", bufferEpisodes: 5, firstEpisode: 1, ...serial },
            note: "",
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
          },
        ],
      })
    )
  );
}

interface PickItem {
  label: string;
  description?: string;
  detail?: string;
  answer?: string;
}
interface Shown {
  items: PickItem[];
  placeHolder: string;
  clipboard: string;
  opened: number;
}
interface Asked {
  title: string;
  prompt: string;
  value: string;
  clipboard: string;
  opened: number;
  problem: (text: string) => string | undefined;
}

let shown: Shown[] = [];
let asked: Asked[] = [];

/** 案内の答え（項目の印）と、入力欄の答え（"enter" は初めの値のまま）を並べる */
function answers(picks: string[], inputs: Array<string | undefined>): void {
  shown = [];
  asked = [];
  Object.assign(window, {
    showQuickPick: async (items: PickItem[], options?: { placeHolder?: string }) => {
      const notYet = answerNotPostedYet(items);
      if (notYet) return notYet;
      shown.push({
        items,
        placeHolder: options?.placeHolder ?? "",
        clipboard: env.clipboard.text,
        opened: env.opened.length,
      });
      const wanted = picks.shift();
      return items.find((item) => item.answer === wanted);
    },
    showInputBox: async (options: {
      title: string;
      prompt: string;
      value: string;
      validateInput: (text: string) => string | undefined;
    }) => {
      asked.push({
        title: options.title,
        prompt: options.prompt,
        value: options.value,
        clipboard: env.clipboard.text,
        opened: env.opened.length,
        problem: options.validateInput,
      });
      if (inputs.length === 0) throw new Error(`入力欄が余分に出ました: ${options.title}`);
      const next = inputs.shift();
      return next === "enter" ? options.value : next;
    },
  });
}

const run = (chapter = 3) => postNewEpisode(work, {} as unknown as AIRegistry, episodeOf(chapter));
const envelope = (text = env.clipboard.text) => JSON.parse(text) as Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T03:00:00Z") }); // 日本時間 12:00
  disk.clear();
  stored.clear();
  informed.length = 0;
  warned.length = 0;
  clipboardAtOpen = [];
  env.clipboard.text = "前の中身";
  env.opened.length = 0;
  env.openExternal = async (uri: { toString(): string }) => {
    clipboardAtOpen.push(env.clipboard.text);
    return originalOpenExternal(uri);
  };
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk);
  Object.assign(window, {
    showInformationMessage: async (message: string) => void informed.push(message),
    showWarningMessage: async (message: string) => void warned.push(message),
    showErrorMessage: async () => undefined,
  });
  const memory = {
    get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => void stored.set(key, value),
  };
  usePostingHelperMemory(memory);
  usePostingPublishMemory(memory);
  stored.set(HELPER_SITES_KEY, ["kakuyomu", "alphapolis", "note"]);
});
afterEach(() => {
  vi.useRealTimers();
  env.openExternal = originalOpenExternal;
  usePostingHelperMemory();
  usePostingPublishMemory();
});

describe("予定のある作品", () => {
  test("コピーとページより前に訊き、Enter で日時入りの封筒になる", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["posted"], ["enter"]);
    await run();

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ value: "2026-12-30 18:00", clipboard: "前の中身", opened: 0 });
    expect(asked[0].title).toContain("公開日時");
    expect(envelope(clipboardAtOpen[0])).toMatchObject({ "novelai-post": 2, publishAt: "2026-12-30T18:00+09:00" });
    // すぐ公開されることを、案内の先頭と項目の両方で言う
    expect(shown[0].placeHolder).toMatch(/^公開日時（12月30日（水）18:00）は、次の画面で/);
    expect(shown[0].placeHolder).toContain("そのまま投稿するとすぐ公開されます");
    expect(shown[0].placeHolder).toContain("ヘルパー 1.5.0 以上");
    expect(shown[0].placeHolder).toContain("予約したら「投稿しました」");
    expect(shown[0].items.find((item) => item.answer === "publishAt")).toMatchObject({
      description: "12月30日（水）18:00",
      detail: expect.stringContaining("すぐ公開されます"),
    });
    // カクヨムに、なろうだけの項目は出ない
    expect(shown[0].items.some((item) => item.answer === "insertAt" || item.answer === "narouNotes")).toBe(false);
  });

  test("先の日時を渡して「投稿しました」なら、告知を誘わずに公開の日時を言う", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["posted"], ["enter"]);
    await run();
    expect(shown).toHaveLength(1);
    expect(informed.join("")).toContain("カクヨムは12月30日（水）18:00");
  });

  test("空にすると版1の封筒で、告知は今までどおり誘う", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["posted"], [""]);
    await run();
    expect(envelope(clipboardAtOpen[0])["novelai-post"]).toBe(1);
    expect("publishAt" in envelope(clipboardAtOpen[0])).toBe(false);
    expect(shown).toHaveLength(2);
    expect(shown[0].placeHolder).not.toContain("1.5.0");
  });

  test("Esc ならコピーもページを開くこともせず、案内へ戻る。そこから選べばコピーしてページを開く", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["envelope"], [undefined, "2026-12-29 21:00"]);
    await run();
    expect(shown[0]).toMatchObject({ clipboard: "前の中身", opened: 0 });
    expect(shown[0].placeHolder).toContain("まだコピーしていません");
    expect(shown[1].opened).toBe(1);
    expect(envelope(clipboardAtOpen[0]).publishAt).toBe("2026-12-29T21:00+09:00");
  });

  test("Esc のあと「本文だけコピー」でも、ページを開く", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["body"], [undefined]);
    await run();
    expect(clipboardAtOpen).toEqual(["本文です。"]);
  });

  test("入力の理由は、その場で出る（過ぎた・無い日付）", async () => {
    writeLedger(["alphapolis"]);
    writeSchedule();
    answers([], [undefined]);
    await run();
    expect(asked[0].problem("2026-12-28 11:00")).toContain("過ぎた");
    expect(asked[0].problem("2026-12-30 18:05")).toContain("10分刻み");
    expect(asked[0].problem("2026-02-30 18:00")).toContain("日付");
    expect(asked[0].problem("２０２６/12/30　18:00")).toBeUndefined();
    expect(asked[0].problem("")).toBeUndefined();
  });
});

describe("2つ目からのサイト", () => {
  test("同じ日時を引き継ぎ、もう訊かない。note には付けない", async () => {
    writeLedger(["kakuyomu", "alphapolis", "note"]);
    writeSchedule();
    answers(["skip", "skip", "skip"], ["enter"]);
    await run();
    expect(clipboardAtOpen.map((text) => envelope(text).publishAt)).toEqual([
      "2026-12-30T18:00+09:00",
      "2026-12-30T18:00+09:00",
      undefined,
    ]);
    const note = shown[2];
    expect(note.items.some((item) => item.answer === "publishAt")).toBe(false);
    expect(note.placeHolder).not.toContain("公開日時");
    expect(envelope(clipboardAtOpen[2])["novelai-post"]).toBe(1);
  });

  test("そのサイトの決まりに合わないときだけ、理由をつけて訊き直す", async () => {
    writeLedger(["kakuyomu", "alphapolis"]);
    writeSchedule({ time: "18:05" });
    answers(["skip", "skip"], ["enter", "2026-12-30 18:10"]);
    await run();
    expect(asked[1].value).toBe("2026-12-30 18:05");
    expect(asked[1].prompt).toContain("10分刻み");
    expect(envelope(clipboardAtOpen[1]).publishAt).toBe("2026-12-30T18:10+09:00");
  });
});

describe("予定の無い作品", () => {
  test("訊かず、封筒は今までと1バイトも変わらない形。案内の「公開日時」から決めるとコピーし直す", async () => {
    writeLedger(["kakuyomu"]);
    answers(["publishAt"], ["2026-12-29 21:30"]);
    await run();
    const { postRef, ...rest } = envelope(clipboardAtOpen[0]);
    expect(postRef).toMatch(/^[0-9a-f]{24}$/);
    expect(rest).toEqual({ "novelai-post": 1, site: "kakuyomu", title: "話", body: "本文です。" });
    expect(asked[0].value).toBe("");
    expect(envelope(shown[1].clipboard)).toMatchObject({ "novelai-post": 2, publishAt: "2026-12-29T21:30+09:00" });
    // ページは開き直さない
    expect(env.opened).toHaveLength(1);
  });

  test("決め直しを Esc でやめたら、封筒は前のまま", async () => {
    writeLedger(["kakuyomu"]);
    answers(["publishAt"], [undefined]);
    await run();
    expect(shown[1].clipboard).toBe(shown[0].clipboard);
  });

  test("ヘルパーを選んでいないサイトでは、項目を出さない", async () => {
    stored.set(HELPER_SITES_KEY, []);
    writeSchedule();
    writeLedger(["kakuyomu"]);
    answers([], []);
    await run();
    expect(clipboardAtOpen).toEqual(["本文です。"]);
    expect(shown[0].items.some((item) => item.answer === "publishAt")).toBe(false);
  });
});

describe("渡したあとに過ぎた日時", () => {
  test("もう一度コピーするときに訊き直し、やめたら古い封筒をクリップボードに残さない", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["envelope"], ["enter", undefined]);
    const pick = window.showQuickPick as (items: PickItem[], options?: object) => Promise<unknown>;
    let count = 0;
    Object.assign(window, {
      showQuickPick: async (items: PickItem[], options?: object) => {
        const picked = await pick(items, options);
        // 案内を開いたまま、公開日時を過ぎた
        if (shown.length === 1 && count++ === 0) vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
        return picked;
      },
    });
    await run();
    expect(asked[1].prompt).toContain("過ぎた");
    expect(shown[1].clipboard).toBe("");
    expect(shown[1].placeHolder).toContain("コピーを取りやめました");
  });

  test("ほかのものをコピーしていれば、そちらは消さない", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["envelope"], ["enter", undefined]);
    const pick = window.showQuickPick as (items: PickItem[], options?: object) => Promise<unknown>;
    Object.assign(window, {
      showQuickPick: async (items: PickItem[], options?: object) => {
        const picked = await pick(items, options);
        if (shown.length === 1) {
          vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
          env.clipboard.text = "作者がコピーした字";
        }
        return picked;
      },
    });
    await run();
    expect(env.clipboard.text).toBe("作者がコピーした字");
  });
});

describe("覚え", () => {
  test("続けて出すと、渡した日の次の更新日が初めの値になる", async () => {
    writeSchedule({ weekdays: [1, 4] });
    const values: string[] = [];
    // 予定日はどれも過ぎている（2026-10 に始まった連載）
    const file = JSON.parse(new TextDecoder().decode(disk.get(inWork("設定", "スケジュール.json"))));
    file.schedules[0].milestone = "2026-10-01";
    disk.set(inWork("設定", "スケジュール.json"), put(JSON.stringify(file)));
    for (const chapter of [5, 6, 7]) {
      writeLedger(["kakuyomu"]);
      answers(["posted"], ["enter"]);
      await run(chapter);
      values.push(asked[0].value);
    }
    expect(values).toEqual(["2026-12-28 18:00", "2026-12-31 18:00", "2027-01-04 18:00"]);
  });

  test("予定に時刻が無ければ前に入れた時刻。無ければ日付だけを出す", async () => {
    writeSchedule({ time: null });
    writeLedger(["kakuyomu"]);
    answers(["posted"], ["2026-12-30 21:30"]);
    await run(3);
    expect(asked[0].value).toBe("2026-12-30 ");
    expect(asked[0].problem("2026-12-30 ")).toContain("時刻");
    writeLedger(["kakuyomu"]);
    answers(["posted"], ["enter"]);
    await run(4);
    expect(asked[0].value).toBe("2026-12-31 21:30");
  });

  test.each([[5], ["壊れた"], [{ work_publish_at: { time: 5, handed: { kakuyomu: [1], narou: { a: "x" } } } }], [null]])(
    "保管庫の値が崩れていても（%j）投稿は進む",
    async (broken) => {
      stored.set(PUBLISH_AT_KEY, broken);
      writeLedger(["kakuyomu"]);
      writeSchedule();
      answers(["posted"], ["enter"]);
      await run();
      expect(envelope(clipboardAtOpen[0]).publishAt).toBe("2026-12-30T18:00+09:00");
    }
  );

  test("本文だけをコピーし直したら、先の日時を渡した話とは数えない（告知を誘う）", async () => {
    writeLedger(["kakuyomu"]);
    writeSchedule();
    answers(["body", "posted"], ["enter"]);
    await run();
    expect(shown).toHaveLength(3);
    expect(informed.join("")).not.toContain("公開の予定");
  });
});

test("予定のファイルが読めなければ、日時が付かないことを知らせて投稿は進む", async () => {
  writeLedger(["kakuyomu"]);
  disk.set(inWork("設定", "スケジュール.json"), put("{ 壊れた"));
  answers([], []);
  await run();
  expect(warned.join("")).toContain("公開日時は付きません");
  expect(envelope(clipboardAtOpen[0])["novelai-post"]).toBe(1);
});

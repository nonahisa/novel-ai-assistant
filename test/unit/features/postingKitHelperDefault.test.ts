import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { postNewEpisode } from "../../../src/features/postingKit";
import {
  HELPER_SITES_KEY,
  usePostingHelperMemory,
} from "../../../src/features/postingHelperPreference";
import { parsePostingEnvelope } from "../../../src/core/postingEnvelope";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * ヘルパー用にコピーすると覚えたサイトは、はじめからその形にする（設計書6.68.3）。
 *
 * **いちばん見張るのは、選んだことの無い人の動きが変わらないこと**（本文だけのコピー・同じ行の並び）。
 */

const work: WorkEntry = {
  id: "work_helper_default",
  title: "氷の街",
  folderPath: absPath("novels", "helperDefault"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};

const ledgerPath = Uri.file(path.join(work.folderPath, "設定", "投稿状態.json")).fsPath;
const episodePath = path.join(work.folderPath, "本文", "013_邂逅.txt");
const kakuyomuUrl = "https://kakuyomu.jp/my/works/16816927859/episodes/new";
const narouUrl = "https://syosetu.com/usernovelmanage/isnoveluploadmenu/ncode/n1234ab/";
const body = "そして——歩き出した。";

const episode: EpisodeFile = {
  filePath: episodePath,
  fileName: "013_邂逅.txt",
  ext: ".txt",
  chapterStart: 13,
  chapterEnd: 13,
  subtitle: "邂逅",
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

interface PickItem {
  label: string;
  detail?: string;
  [key: string]: unknown;
}

interface Shown {
  items: PickItem[];
  placeHolder: string;
  clipboard: string;
}

const disk = new Map<string, Uint8Array>();
/** 保管庫の作り物。鍵ごとに持つ */
const stored = new Map<string, unknown>();
/** 開いた瞬間のクリップボード（画面を開く前に入っているかを見る） */
let clipboardAtOpen: string[] = [];

const originalOpenExternal = env.openExternal;

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function writeLedger(): void {
  disk.set(
    ledgerPath,
    utf8(
      JSON.stringify({
        schemaVersion: "1",
        sites: [
          { site: "narou", newEpisodeUrl: narouUrl },
          { site: "kakuyomu", newEpisodeUrl: kakuyomuUrl },
        ],
        siteProfiles: [{ site: "kakuyomu", workId: "16816927859" }],
        // 前の話は出してある（記録が1件も無いと、先に「どの話まで」を訊く。`postingFirstRecord.test.ts`）
        posts: [{ episodePath: "本文/前の話.txt", site: "narou", postedAt: "2026-10-01T00:00:00.000Z", importedBaseline: true }],
        rankings: [],
      })
    )
  );
}

function stubQuickPick(answers: Array<(items: PickItem[]) => unknown>): Shown[] {
  const shown: Shown[] = [];
  let index = 0;
  Object.assign(window, {
    showQuickPick: async (items: PickItem[], options?: { placeHolder?: string }) => {
      const notYet = answerNotPostedYet(items);
      if (notYet) return notYet;
      shown.push({ items, placeHolder: options?.placeHolder ?? "", clipboard: env.clipboard.text });
      const answer = answers[index++];
      return answer ? answer(items) : undefined;
    },
  });
  return shown;
}

const pick = (answer: string) => (items: PickItem[]) => items.find((item) => item.answer === answer);

const run = () => postNewEpisode(work, {} as unknown as AIRegistry, episode);

describe("ヘルパー用のコピーを覚える", () => {
  beforeEach(() => {
    disk.clear();
    stored.clear();
    clipboardAtOpen = [];
    env.clipboard.text = "";
    env.opened.length = 0;
    env.openExternal = async (uri: { toString(): string }) => {
      clipboardAtOpen.push(env.clipboard.text);
      return originalOpenExternal(uri);
    };
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk);
    Object.assign(window, {
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    });
    usePostingHelperMemory({
      get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
      update: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    });
    writeLedger();
    disk.set(Uri.file(episodePath).fsPath, utf8(body));
  });

  test("選んだことの無い人は今までどおり：本文だけをコピーして画面を開き、何も覚えない", async () => {
    const shown = stubQuickPick([pick("skip"), pick("body"), () => undefined]);
    await run();

    expect(clipboardAtOpen).toEqual([body, body]);
    const kakuyomu = shown[1];
    expect(kakuyomu.items.map((item) => item.label)).toEqual([
      "$(check) 投稿しました",
      "$(clippy) サブタイトルをコピー",
      "$(clippy) 本文をもう一度コピー",
      "$(link-external) ヘルパーへ渡す形でコピー",
      "$(debug-step-over) このサイトは飛ばす",
      expect.stringContaining("中止する"),
    ]);
    expect(kakuyomu.placeHolder).toBe(`本文（${body.length}字）をコピーしました。貼り付けて公開したら「投稿しました」を選んでください`
    );
    expect(stored.size).toBe(0);
  });

  test("選ぶと覚え、次の回は画面を開く前に封筒が入る。ほかのサイトは本文のまま", async () => {
    stubQuickPick([pick("skip"), pick("envelope"), () => undefined]);
    await run();
    expect(stored.get(HELPER_SITES_KEY)).toEqual(["kakuyomu"]);

    env.clipboard.text = "";
    clipboardAtOpen = [];
    const shown = stubQuickPick([pick("skip"), pick("posted"), () => undefined]);
    await run();

    // なろうは本文、カクヨムは開く前に封筒
    expect(clipboardAtOpen[0]).toBe(body);
    const envelope = parsePostingEnvelope(clipboardAtOpen[1]);
    expect(envelope?.site).toBe("kakuyomu");
    expect(envelope?.title).toBe("邂逅");
    expect(shown[1].clipboard).toBe(clipboardAtOpen[1]);
    expect(shown[1].placeHolder).toContain("ヘルパーへ渡す形でコピーしました。");
    expect(shown[1].placeHolder).toContain("送信はご自身で");
    // 本文だけに戻す道が名前で見える
    expect(shown[1].items.map((item) => item.label)).toContain("$(clippy) 本文だけコピー");
    // 札は投稿の記録に残る（自動で入れた回も、手で選んだ回と同じ）
    const ledger = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath))) as {
      posts: Array<{ site: string; postRef?: string }>;
    };
    expect(ledger.posts.map((post) => post.site)).toEqual(["narou", "kakuyomu"]);
    expect(ledger.posts[1].postRef).toBe(envelope?.postRef);
  });

  test("「本文だけコピー」を選ぶと覚えが消え、次の回は本文のコピーに戻る", async () => {
    stored.set(HELPER_SITES_KEY, ["kakuyomu"]);
    const first = stubQuickPick([pick("skip"), pick("body"), () => undefined]);
    await run();
    expect(first[2].clipboard).toBe(body);
    expect(first[2].placeHolder).toContain("次からも本文だけをコピーします");
    expect(stored.get(HELPER_SITES_KEY)).toEqual([]);

    clipboardAtOpen = [];
    stubQuickPick([pick("skip"), () => undefined]);
    await run();
    expect(clipboardAtOpen[1]).toBe(body);
  });

  test("知らないサイトの覚えや、形の崩れた覚えは読まない", async () => {
    stored.set(HELPER_SITES_KEY, [3, "そんなサイトは無い", { site: "kakuyomu" }]);
    stubQuickPick([pick("skip"), () => undefined]);
    await run();
    expect(clipboardAtOpen).toEqual([body, body]);

    stored.set(HELPER_SITES_KEY, "kakuyomu");
    clipboardAtOpen = [];
    stubQuickPick([pick("skip"), () => undefined]);
    await run();
    expect(clipboardAtOpen).toEqual([body, body]);
  });
});

/**
 * 出し直しもヘルパーで貼る（設計書6.68.7）。ヘルパー 0.20.0 から、話の編集画面に貼り込める
 * （カクヨム・アルファポリス。note の編集画面では入れない）。
 */
describe("出し直しのヘルパー用コピー", () => {
  const relative = "本文/013_邂逅.txt";
  const EPISODE_ID = "16818093000000000001";

  function writePosted(sites: string[] = ["kakuyomu"]): void {
    disk.set(
      ledgerPath,
      utf8(
        JSON.stringify({
          schemaVersion: "1",
          // 投稿済みのサイトだけを登録する（未投稿が残ると「出し方」の問いが先に出る）
          sites: sites.map((site) => ({
            site,
            newEpisodeUrl: site === "note" ? "https://note.com/notes/new" : kakuyomuUrl,
          })),
          siteProfiles: [{ site: "kakuyomu", workId: "16816927859" }],
          posts: sites.map((site) => ({
            episodePath: relative,
            site,
            postedAt: "2026-10-01T00:00:00.000Z",
            ...(site === "kakuyomu" ? { siteEpisodeId: EPISODE_ID, siteEpisodeIdChecked: EPISODE_ID, postRef: "0123456789abcdef01234567" } : {}),
          })),
          rankings: [],
        })
      )
    );
  }

  const reviseAnswers = (site: string, ...rest: Array<(items: PickItem[]) => unknown>) => [
    (items: PickItem[]) => items.filter((item) => item.site === site),
    ...rest,
  ];

  beforeEach(() => {
    disk.clear();
    stored.clear();
    clipboardAtOpen = [];
    env.clipboard.text = "";
    env.opened.length = 0;
    env.openExternal = async (uri: { toString(): string }) => {
      clipboardAtOpen.push(env.clipboard.text);
      return originalOpenExternal(uri);
    };
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk);
    Object.assign(window, {
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    });
    usePostingHelperMemory({
      get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
      update: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    });
    writePosted();
    disk.set(Uri.file(episodePath).fsPath, utf8(body));
  });

  test("覚えたサイトは、編集画面を開く前に封筒が入る（題も本文も。札は投稿のときとは別）", async () => {
    stored.set(HELPER_SITES_KEY, ["kakuyomu"]);
    const shown = stubQuickPick(reviseAnswers("kakuyomu", pick("revised")));
    await run();

    // 開いた画面でヘルパーが吹き出しを出す印（T0105）
    expect(env.opened).toEqual([`https://kakuyomu.jp/my/works/16816927859/episodes/${EPISODE_ID}#novelai-helper`]);
    const envelope = parsePostingEnvelope(clipboardAtOpen[0]);
    expect(envelope?.title).toBe("邂逅");
    expect(envelope?.body).toBe(body);
    expect(envelope?.workId).toBe("16816927859");
    // 投稿のときの札を使い回すと、ヘルパーは「もう貼った」と読んで貼らない
    expect(envelope?.postRef).toBeDefined();
    expect(envelope?.postRef).not.toBe("0123456789abcdef01234567");
    expect(shown[1].placeHolder).toContain("置き換えの確認");
    expect(shown[1].placeHolder).toContain("編集画面");
    // 投稿の記録は変えない（札も足さない）
    const ledger = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath))) as {
      posts: Array<{ postRef?: string }>;
      revisions?: unknown[];
    };
    expect(ledger.posts[0].postRef).toBe("0123456789abcdef01234567");
    expect(ledger.revisions).toHaveLength(1);
  });

  test("出し直すたびに札は新しくなる（同じ字数の直しでも貼られる）", async () => {
    stored.set(HELPER_SITES_KEY, ["kakuyomu"]);
    const refs: Array<string | undefined> = [];
    for (let i = 0; i < 2; i++) {
      stubQuickPick(reviseAnswers("kakuyomu", () => undefined));
      await run();
      refs.push(parsePostingEnvelope(env.clipboard.text)?.postRef);
    }
    expect(refs[0]).toBeDefined();
    expect(refs[0]).not.toBe(refs[1]);
  });

  test("題が読めない話は、題を空で渡す（サイトの題を見出しで置き換えない）", async () => {
    stored.set(HELPER_SITES_KEY, ["kakuyomu"]);
    const untitled: EpisodeFile = { ...episode, subtitle: null, fileName: "013.txt", filePath: path.join(work.folderPath, "本文", "013.txt") };
    disk.set(Uri.file(untitled.filePath).fsPath, utf8(body));
    disk.set(
      ledgerPath,
      utf8(
        JSON.stringify({
          schemaVersion: "1",
          sites: [{ site: "kakuyomu", newEpisodeUrl: kakuyomuUrl }],
          posts: [{ episodePath: "本文/013.txt", site: "kakuyomu", postedAt: "2026-10-01T00:00:00.000Z" }],
          rankings: [],
        })
      )
    );
    stubQuickPick(reviseAnswers("kakuyomu", () => undefined));
    await postNewEpisode(work, {} as unknown as AIRegistry, untitled);
    const envelope = parsePostingEnvelope(env.clipboard.text);
    expect(envelope?.site).toBe("kakuyomu");
    expect(envelope?.title).toBe("");
  });

  test("手で選ぶと覚え、「本文だけコピー」で戻る", async () => {
    stubQuickPick(reviseAnswers("kakuyomu", pick("envelope"), () => undefined));
    await run();
    expect(stored.get(HELPER_SITES_KEY)).toEqual(["kakuyomu"]);

    stubQuickPick(reviseAnswers("kakuyomu", pick("body"), () => undefined));
    await run();
    expect(env.clipboard.text).toBe(body);
    expect(stored.get(HELPER_SITES_KEY)).toEqual([]);
  });

  test("note の出し直しには、覚えていても出さない（ヘルパーは note の書きかけの記事へは入れない）", async () => {
    writePosted(["note"]);
    stored.set(HELPER_SITES_KEY, ["note"]);
    const shown = stubQuickPick(reviseAnswers("note", pick("body"), () => undefined));
    await run();
    const rows = shown[1].items;
    expect(rows.some((item) => item.answer === "envelope")).toBe(false);
    expect(env.clipboard.text).toBe(body);
    // 新しい話の覚えは、出し直しの本文コピーで消さない
    expect(stored.get(HELPER_SITES_KEY)).toEqual(["note"]);
  });
});

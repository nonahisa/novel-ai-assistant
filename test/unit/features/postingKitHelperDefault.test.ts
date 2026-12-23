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
        posts: [],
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
    expect(kakuyomu.placeHolder).toBe(
      `本文（${body.length}字）をコピーしました。貼り付けて公開したら「投稿しました」を選んでください`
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
    expect(ledger.posts.map((post) => post.site)).toEqual(["kakuyomu"]);
    expect(ledger.posts[0].postRef).toBe(envelope?.postRef);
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

  test("ヘルパーへ渡せないサイトの覚えや、形の崩れた覚えは読まない", async () => {
    stored.set(HELPER_SITES_KEY, ["narou", 3, "そんなサイトは無い"]);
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

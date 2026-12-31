import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * 「新話投稿」の終わりに作る更新告知は、いま投稿した話について作る
 * （作者の指摘 2026-12-30「特定の話の更新なのに、再度どの話か入力させてます」。D0205）。
 *
 * AIへ渡った頼みの文で、どの話の告知を作ったかを見る。選ぶ窓が出ないことだけでは、
 * 別の話を黙って選んだ形を見逃す。
 */
const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../../src/ai/registry", async (original) => ({
  ...(await original<object>()),
  ensureConfigured: async () => ({
    model: "m",
    provider: {
      id: "ollama",
      displayName: "手元",
      isPaid: false,
      generate: async (params: { userPrompt: string }) => {
        sent.push(params.userPrompt);
        return { text: "読めない応答" };
      },
    },
  }),
}));
vi.mock("../../../src/features/aiConnectivity", async (original) => ({
  ...(await original<object>()),
  confirmProviderReachable: async () => true,
}));
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<object>()),
  confirmRun: async () => true,
}));
vi.mock("../../../src/features/chunkSettings", async (original) => ({
  ...(await original<object>()),
  resolveModelInfoOrWarn: async () => ({ contextWindow: 65536 }),
}));

import { postNewEpisode } from "../../../src/features/postingKit";
import { generateAnnouncement } from "../../../src/features/generateAnnouncement";

const work: WorkEntry = {
  id: "work_announce_target",
  title: "氷の街",
  folderPath: absPath("novels", "announceTarget"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();
const at = (...parts: string[]) => Uri.file(path.join(work.folderPath, ...parts)).fsPath;
const put = (text: string, ...parts: string[]) => void disk.set(at(...parts), new TextEncoder().encode(text));

/** 告知の話を選ぶ窓が出た回数 */
let askedEpisode = 0;
/** 合本の窓で選ぶ話（書き出し） */
let collectedPick = "";

interface Item {
  label: string;
  detail?: string;
  answer?: string;
  announce?: boolean;
  episode?: unknown;
}

beforeEach(() => {
  sent.length = 0;
  askedEpisode = 0;
  disk.clear();
  env.clipboard.text = "";
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested", folderStat: { type: 2, ctime: 0, mtime: 0, size: 0 } });
  Object.assign(window, {
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    showQuickPick: async (items: Item[], options?: { placeHolder?: string }) => {
      const notYet = answerNotPostedYet(items);
      if (notYet) return notYet;
      if (options?.placeHolder === "告知を作る話を選んでください") {
        askedEpisode += 1;
        return items[0];
      }
      if (options?.placeHolder === "どの話をコピーしますか") {
        return items.find((item) => item.detail?.startsWith(collectedPick));
      }
      return items.find((item) => item.announce) ?? items.find((item) => item.answer === "posted");
    },
  });
  put(
    JSON.stringify({
      schemaVersion: "1",
      sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/16816927859/episodes/new" }],
      posts: [],
      rankings: [],
    }),
    "設定",
    "投稿状態.json"
  );
  put(
    JSON.stringify({ schemaVersion: "1", workTitle: work.title, manuscriptDir: "本文", settingsDir: "設定", announce: { hashtags: [], workUrl: "" }, createdAt: work.registeredAt }),
    ".aiwriter",
    "config.json"
  );
});

const collected = (episodes: Array<[title: string, body: string]>) =>
  episodes
    .map(([title, body], index) =>
      [`------------------------- エピソード${index + 1}開始 -------------------------`, "【エピソードタイトル】", title, "", "【本文】", body, ""].join("\n")
    )
    .join("\n");

const run = () => postNewEpisode(work, {} as unknown as AIRegistry);

describe("新話投稿のあとの更新告知", () => {
  test("1話1ファイル：投稿したいちばん古い話の告知を、訊かずに作る", async () => {
    put("一話の本文です。", "本文", "001_出発.txt");
    put("二話の本文です。", "本文", "002_帰還.txt");
    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("一話の本文です。");
    expect(askedEpisode).toBe(0);
  });

  test("合本：選んで投稿した話の告知を、訊かずに作る", async () => {
    put(collected([["第1話 出発", "一話の本文です。"], ["第2話 道中", "二話の本文です。"], ["第3話 帰還", "三話の本文です。"]]), "本文", "全話.txt");
    collectedPick = "二話";
    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("二話の本文です。");
    expect(sent[0]).not.toContain("三話の本文です。");
    expect(askedEpisode).toBe(0);
  });

  test("合本で話数の読めない話も、番号で決まる", async () => {
    put(collected([["序章", "序の本文です。"], ["幕間", "幕間の本文です。"]]), "本文", "全話.txt");
    collectedPick = "幕間";
    await run();
    expect(sent[0]).toContain("幕間の本文です。");
    expect(askedEpisode).toBe(0);
  });

  test("見つからない話を渡されたときと、メニューから始めたときは、今までどおり選ばせる", async () => {
    put("一話の本文です。", "本文", "001_出発.txt");
    await generateAnnouncement(work, {} as unknown as AIRegistry, { filePath: at("本文", "009_無い.txt") });
    await generateAnnouncement(work, {} as unknown as AIRegistry);
    expect(askedEpisode).toBe(2);
    expect(sent).toHaveLength(2);
  });
});

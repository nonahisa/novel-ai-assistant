import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { newEpisodeUrlInputProblem, postingPageUrl } from "../../../src/core/postingSiteUrls";
import { configurePostingSites, postNewEpisode } from "../../../src/features/postingKit";
import { usePostingHelperMemory } from "../../../src/features/postingHelperPreference";
import { parsePostingLedger, type PostingSiteId } from "../../../src/models/posting";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * 新しい話・記事の投稿で、前に出した話の編集画面を開かない（作者の実機、2026-12-27）。
 *
 * note は「新しい記事」を開くとアドレスがその記事だけのものに変わる。それを頼みどおり貼ると、次の投稿で
 * **公開済みの前の記事の編集画面**が開き、そこへ新しい本文を貼ることになる
 */
const NOTE_NEW = "https://editor.note.com/new";
const NOTE_OLD_ARTICLE = "https://editor.note.com/notes/n0a1b2c3d4e5f/edit/";
const KAKUYOMU_NEW = "https://kakuyomu.jp/my/works/16816927859/episodes/new";
const KAKUYOMU_OLD = "https://kakuyomu.jp/my/works/16816927859/episodes/16816927860";
const ALPHA_NEW = "https://www.alphapolis.co.jp/mypage/novel/save_episode/637622366";
const NAROU_OLD = "https://syosetu.com/usernoveldatamanage/updateinput/ncode/123456/noveldataid/789/";

describe("開くページ", () => {
  test.each<[PostingSiteId, string, string | undefined]>([
    ["note", NOTE_OLD_ARTICLE, NOTE_NEW],
    ["note", "https://note.com/notes/new", NOTE_NEW],
    ["note", "https://note.com/hisa/n/n0a1b2c3d4e5f", NOTE_NEW],
    ["kakuyomu", KAKUYOMU_OLD, KAKUYOMU_NEW],
    ["kakuyomu", `${KAKUYOMU_OLD}/edit`, KAKUYOMU_NEW],
    ["alphapolis", `${ALPHA_NEW}/123456`, ALPHA_NEW],
    ["narou", NAROU_OLD, undefined],
    ["kakuyomu", KAKUYOMU_NEW, KAKUYOMU_NEW],
    ["alphapolis", ALPHA_NEW, ALPHA_NEW],
  ])("%s に %s が入っていたら、%s を開く", (site, stored, opened) => {
    expect(postingPageUrl(site, stored, undefined)).toBe(opened);
  });
});

describe("打ち込むときの検査", () => {
  test.each<[PostingSiteId, string]>([
    ["kakuyomu", KAKUYOMU_OLD],
    ["alphapolis", `${ALPHA_NEW}/123456`],
    ["narou", NAROU_OLD],
    ["note", NOTE_OLD_ARTICLE],
  ])("%s の、前に出した話の編集画面は断る", (site, url) => {
    expect(newEpisodeUrlInputProblem(site, url)).toContain("編集画面");
  });

  test("新しい話の画面は通し、ほかのサイトは今までどおり断る", () => {
    expect(newEpisodeUrlInputProblem("kakuyomu", KAKUYOMU_NEW)).toBeNull();
    expect(newEpisodeUrlInputProblem("alphapolis", ALPHA_NEW)).toBeNull();
    expect(newEpisodeUrlInputProblem("kakuyomu", ALPHA_NEW)).not.toBeNull();
  });

  test("もう入っている台帳は、読めなくしない", () => {
    const ledger = { schemaVersion: "1", sites: [{ site: "note", newEpisodeUrl: NOTE_OLD_ARTICLE }], posts: [], rankings: [] };
    expect(parsePostingLedger(ledger).sites).toHaveLength(1);
  });
});

const work: WorkEntry = {
  id: "work_new_page",
  title: "日記",
  folderPath: absPath("novels", "newpage"),
  registeredAt: "2026-12-01T00:00:00.000Z",
};
const ledgerPath = Uri.file(path.join(work.folderPath, "設定", "投稿状態.json")).fsPath;
const episodePath = path.join(work.folderPath, "本文", "002_新しい記事.md");
const episode: EpisodeFile = {
  filePath: episodePath,
  fileName: "002_新しい記事.md",
  ext: ".md",
  chapterStart: 2,
  chapterEnd: 2,
  subtitle: "新しい記事",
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

const disk = new Map<string, Uint8Array>();
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
let holders: string[] = [];
let inputs: string[] = [];

function writeLedger(sites: Array<{ site: string; newEpisodeUrl: string }>): void {
  disk.set(
    ledgerPath,
    utf8(
      JSON.stringify({
        schemaVersion: "1",
        sites,
        siteProfiles: [],
        posts: [{ episodePath: "本文/001_前の記事.md", site: "note", postedAt: "2026-12-01T00:00:00.000Z", importedBaseline: true }],
        rankings: [],
      })
    )
  );
}

beforeEach(() => {
  usePostingHelperMemory();
  disk.clear();
  holders = [];
  inputs = [];
  env.opened.length = 0;
  env.clipboard.text = "";
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk);
  disk.set(Uri.file(episodePath).fsPath, utf8("新しい本文。\n"));
  Object.assign(window, {
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    showInputBox: async (options: { title?: string }) => {
      inputs.push(options.title ?? "");
      return undefined;
    },
    showQuickPick: async (items: Array<Record<string, unknown>>, options?: { placeHolder?: string }) => {
      const notYet = answerNotPostedYet(items as never);
      if (notYet) return notYet;
      holders.push(options?.placeHolder ?? "");
      return undefined;
    },
  });
});

const opened = (): string => env.opened.map(String).join("\n");

describe("新話投稿", () => {
  test("note の台帳に前の記事の編集画面が入っていても、新しい記事の画面を開く", async () => {
    writeLedger([{ site: "note", newEpisodeUrl: NOTE_OLD_ARTICLE }]);
    await postNewEpisode(work, {} as unknown as AIRegistry, episode);
    expect(opened()).toContain(NOTE_NEW);
    expect(opened()).not.toContain("n0a1b2c3d4e5f");
  });

  test("新しい話の画面を組み立てられないときは、前の話を開かず、どうすればよいかを言う", async () => {
    writeLedger([{ site: "narou", newEpisodeUrl: NAROU_OLD }]);
    await postNewEpisode(work, {} as unknown as AIRegistry, episode);
    expect(env.opened).toHaveLength(0);
    expect(holders.join()).toContain("前に投稿した話の編集画面");
    expect(holders.join()).toContain("投稿サイト設定");
  });
});

test("投稿サイト設定で note を選んでも URL は訊かず、新しい記事の画面を覚える", async () => {
  writeLedger([{ site: "note", newEpisodeUrl: NOTE_OLD_ARTICLE }]);
  let round = 0;
  Object.assign(window, {
    showQuickPick: async (items: Array<Record<string, unknown>>) => (round++ === 0 ? items.filter((item) => item.site === "note") : undefined),
  });
  await configurePostingSites(work);
  expect(inputs.filter((title) => title.includes("新規エピソード投稿ページ"))).toEqual([]);
  const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath))) as { sites: unknown[] };
  expect(saved.sites).toEqual([{ site: "note", newEpisodeUrl: NOTE_NEW }]);
});

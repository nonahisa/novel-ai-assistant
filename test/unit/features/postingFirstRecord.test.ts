import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/**
 * 投稿先はあるのに投稿の記録が1件も無い作品（作者の実機 2026-12-24）。
 *
 * 公開済みの話を名指しして投稿を始めたら、訊かずに**新しい話のページ**が開いた。直した文を貼ると
 * 同じ話が2本公開される。「どの話まで投稿済みか」は投稿先が1つも無い初回にしか訊いておらず、
 * 「読者の反応」の作品IDの登録は投稿先だけを足すので、その問いを通らない（設計書6.68.3）。
 */

const work: WorkEntry = {
  id: "work_first_record",
  title: "灯台の下",
  folderPath: absPath("novels", "first"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};
const file = (chapter: number): EpisodeFile => ({
  filePath: path.join(work.folderPath, "本文", `00${chapter}.txt`),
  fileName: `00${chapter}.txt`,
  ext: ".txt",
  chapterStart: chapter,
  chapterEnd: chapter,
  subtitle: "",
  kind: "本編",
  isInitialName: false,
  counts: { gross: 0, net: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
  hasMetadata: false,
  metaTitle: null,
  declaredCharCount: null,
  metaUpdatedAt: null,
  hasConflictMarkers: false,
  collectedCount: null,
});
const episodes = [file(1), file(2), file(3)];

vi.mock("../../../src/core/scanner", async (original) => ({
  ...(await original<object>()),
  scanWork: async () => ({ episodes, manuscriptDir: "本文", unreadableFolders: [] }),
}));

const { postNewEpisode } = await import("../../../src/features/postingKit");
const { planReaderStatsPostingSite } = await import("../../../src/core/readerStatsHelperLink");
const { emptyPostingLedger, withSites } = await import("../../../src/models/posting");

const NEW_PAGE = "https://kakuyomu.jp/my/works/16816927859/episodes/new";
const MANAGE_PAGE = "https://kakuyomu.jp/my/works/16816927859";
const ledgerPath = Uri.file(path.join(work.folderPath, "設定", "投稿状態.json")).fsPath;
const disk = new Map<string, Uint8Array>();
const informed: string[] = [];
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

interface PickItem {
  label: string;
  detail?: string;
  [key: string]: unknown;
}
const picks: { items: PickItem[]; title: string; placeHolder: string }[] = [];
/** 投稿の案内で［投稿しました］を選ぶか（選ばなければ中止） */
let pressPosted = false;
/** 投稿の案内（1サイトずつ）の文 */
const guides = () => picks.filter((pick) => pick.items.some((item) => item.answer === "posted")).map((pick) => pick.placeHolder);
/** 「どの話まで」の一覧で選ぶ項目 */
let choose: (items: PickItem[]) => PickItem | undefined;

const postsOf = (): { episodePath: string; importedBaseline?: boolean }[] =>
  JSON.parse(new TextDecoder().decode(disk.get(ledgerPath))).posts;
const baselinePicks = () => picks.filter((pick) => pick.items.some((item) => "upto" in item));
const run = (episode?: EpisodeFile) =>
  postNewEpisode(work, {} as unknown as AIRegistry, episode);

beforeEach(() => {
  disk.clear();
  picks.length = 0;
  pressPosted = false;
  informed.length = 0;
  env.opened.length = 0;
  for (const episode of episodes) {
    disk.set(Uri.file(episode.filePath).fsPath, utf8(`${episode.fileName}の本文。\n`));
  }
  disk.set(
    ledgerPath,
    utf8(
      JSON.stringify({
        schemaVersion: "1",
        sites: [{ site: "kakuyomu", newEpisodeUrl: NEW_PAGE }],
        siteProfiles: [{ site: "kakuyomu", workId: "16816927859" }],
        posts: [],
        rankings: [],
      })
    )
  );
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk);
  choose = () => undefined;
  const notice = async (message: string) => {
    informed.push(message);
    return undefined;
  };
  Object.assign(window, {
    showInformationMessage: notice,
    showWarningMessage: notice,
    showErrorMessage: notice,
    showQuickPick: async (items: PickItem[], options?: { title?: string; placeHolder?: string; canPickMany?: boolean }) => {
      picks.push({ items, title: options?.title ?? "", placeHolder: options?.placeHolder ?? "" });
      if (pressPosted) {
        const posted = items.find((item) => item.answer === "posted");
        if (posted) return posted;
      }
      if (items.some((item) => "upto" in item)) return choose(items);
      // 出し直すサイトを選ぶ窓
      if (options?.canPickMany) return items.filter((item) => "site" in item);
      return undefined;
    },
  });
});

describe("投稿先はあるのに、投稿の記録が1件も無い作品", () => {
  test("話を名指しして始めても、訊く前に新しい話のページを開かない", async () => {
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
    expect(postsOf()).toEqual([]);
    expect(informed.join()).toContain("投稿を始めていません");
  });

  test("名指しした話まで投稿済みと答えたら、出し直しへ進み、作品の管理画面を開く", async () => {
    choose = (items) => items.find((item) => item.upto === 2);
    await run(episodes[1]);
    expect(postsOf().map((post) => post.episodePath)).toEqual(["本文/001.txt", "本文/002.txt"]);
    expect(postsOf().every((post) => post.importedBaseline)).toBe(true);
    expect(env.opened).toEqual([MANAGE_PAGE]);
  });

  test("手前の話までと答えたら、名指しした話は新しい話として進む", async () => {
    choose = (items) => items.find((item) => item.upto === 1);
    await run(episodes[1]);
    expect(env.opened).toEqual([NEW_PAGE]);
  });

  test("まだ1話も出していないと答えたら、新しい話として進む", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    expect(env.opened).toEqual([NEW_PAGE]);
    expect(postsOf()).toEqual([]);
  });

  test("「まだ1話も出していない」は覚え、次からは訊かない。代わりに、案内の先頭に一言添える", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    expect(guides().at(-1)).not.toContain("投稿の記録は、まだありません");
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([NEW_PAGE, NEW_PAGE]);
    expect(guides().at(-1)).toMatch(/^カクヨムへの投稿の記録は、まだありません/u);
  });

  test("投稿先から外したサイトの記録だけが残っていても、答えを覚える", async () => {
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    saved.posts = [{ episodePath: "本文/001.txt", site: "narou", postedAt: "2026-10-01T00:00:00.000Z" }];
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
  });

  test("覚えたあとで投稿先が増えたら、もう一度訊く", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    saved.sites.push({ site: "alphapolis", newEpisodeUrl: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789" });
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(2);
  });

  test("覚えは、投稿の記録が入ったら台帳から消える。読めない覚えは、無いものとして訊く", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    pressPosted = true;
    await run(episodes[1]);
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    expect(saved.posts).toHaveLength(1);
    expect(saved.nothingPostedYet).toBeUndefined();

    disk.set(ledgerPath, utf8(JSON.stringify({ ...saved, posts: [], nothingPostedYet: { sites: "kakuyomu" } })));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(2);
  });

  test("片方のサイトだけ記録が無ければ、訊かずに進み、そのサイトの案内にだけ一言添える", async () => {
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    saved.sites.push({ site: "alphapolis", newEpisodeUrl: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789" });
    saved.posts = [{ episodePath: "本文/001.txt", site: "kakuyomu", postedAt: "2026-10-01T00:00:00.000Z" }];
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    pressPosted = true;
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(0);
    expect(guides()).toHaveLength(2);
    expect(guides().filter((guide) => guide.startsWith("アルファポリスへの投稿の記録は、まだありません"))).toHaveLength(1);
    expect(guides().filter((guide) => guide.startsWith("カクヨムへの投稿の記録は、まだありません"))).toHaveLength(0);
  });

  test("選ぶと、いま出そうとしている話がどう扱われるかが、行に出る", async () => {
    await run(episodes[1]);
    const detail = (upto: number) => baselinePicks()[0].items.find((item) => item.upto === upto)?.detail;
    expect(detail(3)).toContain("修正版の出し直し");
    expect(detail(2)).toContain("修正版の出し直し");
    expect(detail(1)).toContain("新しい話");
  });

  test("作品から始めた回も、第1話を新しい話として出さずに、先に訊く", async () => {
    await run();
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("「読者の反応」の登録で足された投稿先でも、先に訊く", async () => {
    const plan = planReaderStatsPostingSite(emptyPostingLedger(), "kakuyomu", "16816927859", { kind: "add" } as never);
    if (plan.kind !== "add") throw new Error("投稿先が足されなかった");
    disk.set(ledgerPath, utf8(JSON.stringify(withSites(emptyPostingLedger(), [plan.entry]))));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("記録が1件でもあれば、今までどおり訊かない", async () => {
    choose = (items) => items.find((item) => item.upto === 1);
    await run(episodes[1]);
    picks.length = 0;
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(0);
  });
});

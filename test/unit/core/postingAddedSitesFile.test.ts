import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { mergePostingLedgers, samePostingLedger } from "../../../src/core/postingLedgerMerge";
import { PostingStore } from "../../../src/core/postingStore";
import { decideSettingsConflict } from "../../../src/core/settingsConflictRule";
import { parsePostingLedger, withPost, withSites } from "../../../src/models/posting";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

/** ネオページのある台帳を、保存する口と、2台の分を合わせる口に通す（設計書6.68.2・5.5.18。D0215） */
type Json = Record<string, unknown>;
const NEO = { site: "neopage", newEpisodeUrl: "https://www.neopage.com/author/editor-book?bid=12345678901234567&cid=" } as const;
const KAKUYOMU = { site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" } as const;
const PATH = "設定/投稿状態.json";
const post = (site: string, episodePath: string, day = 1): Json => ({ episodePath, site, postedAt: `2026-12-0${day}T00:00:00.000Z` });

describe("保存する口", () => {
  const disk = new Map<string, Uint8Array>();
  const work: WorkEntry = { id: "work_test", title: "氷の街", folderPath: absPath("novels", "work"), registeredAt: "2026-12-31T00:00:00.000Z" };
  const target = Uri.file(path.join(work.folderPath, "設定", "投稿状態.json")).fsPath;
  const written = (): Json => JSON.parse(new TextDecoder().decode(disk.get(target))) as Json;
  beforeEach(() => {
    disk.clear();
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk);
  });

  test("ネオページの分は addedSites に入り、読み直すと戻る。続けて保存しても増えない", async () => {
    const store = new PostingStore(work);
    let ledger = withSites(await store.load(), [KAKUYOMU, NEO]);
    ledger = withPost(ledger, "本文/第1話.txt", "neopage", "2026-12-01T00:00:00.000Z");
    await store.save(ledger);
    expect(written()).toMatchObject({ schemaVersion: "2", sites: [KAKUYOMU], posts: [], addedSites: { sites: [NEO] } });

    const again = new PostingStore(work);
    const first = JSON.stringify(written());
    const read = await again.load();
    expect(read.sites).toEqual([KAKUYOMU, NEO]);
    expect(read.posts).toHaveLength(1);
    await again.save(read);
    expect(JSON.stringify(written())).toBe(first);
  });

  test("ネオページを使わない作品の台帳は、今までの形のまま", async () => {
    const store = new PostingStore(work);
    await store.save(withSites(await store.load(), [KAKUYOMU]));
    expect(written()).toEqual({ schemaVersion: "1", sites: [KAKUYOMU], posts: [], rankings: [] });
  });

  test("もっと新しい版の投稿先は、保存しても消えない", async () => {
    const mirai = { posts: [post("mirai", "本文/第1話.txt")] };
    disk.set(target, new TextEncoder().encode(JSON.stringify({ schemaVersion: "3", sites: [KAKUYOMU], posts: [], rankings: [], addedSites: mirai })));
    const store = new PostingStore(work);
    await store.save(withSites(await store.load(), [KAKUYOMU, NEO]));
    expect(written()).toMatchObject({ schemaVersion: "3", addedSites: { ...mirai, sites: [NEO] } });
  });
});

describe("2台の分を合わせる口", () => {
  const plain: Json = { schemaVersion: "1", sites: [KAKUYOMU], posts: [], rankings: [] };
  const neo = (posts: Json[], more: Json = {}): Json => ({ schemaVersion: "2", sites: [KAKUYOMU], posts: [], rankings: [], addedSites: { sites: [NEO], posts, ...more } });
  const merge = (base: Json, ours: Json, theirs: Json) =>
    decideSettingsConflict({ path: PATH, base: JSON.stringify(base), ours: JSON.stringify(ours), theirs: JSON.stringify(theirs) });

  test("片方がネオページを足し、もう片方がカクヨムへ出した。訊かずに両方残る", () => {
    const kakuyomuPosted = { ...plain, posts: [post("kakuyomu", "記事/港.md")] };
    for (const [a, b] of [[neo([post("neopage", "記事/霧.md")]), kakuyomuPosted], [kakuyomuPosted, neo([post("neopage", "記事/霧.md")])]]) {
      const decided = merge(plain, a, b);
      expect(decided.side, decided.reason).toBe("merged");
      const value = JSON.parse((decided as { text: string }).text) as Json;
      expect(value).toMatchObject({ schemaVersion: "2", posts: kakuyomuPosted.posts, addedSites: { sites: [NEO], posts: [post("neopage", "記事/霧.md")] } });
    }
  });

  test("両方がネオページへ別の話を出した。訊かずに両方残る", () => {
    const decided = merge(neo([]), neo([post("neopage", "記事/霧.md")]), neo([post("neopage", "記事/港.md", 2)]));
    expect(decided.side, decided.reason).toBe("merged");
    expect(parsePostingLedger(JSON.parse((decided as { text: string }).text)).posts).toHaveLength(2);
  });

  test("話を差し込んで番号がずれても、ネオページの印は本当に出した話に付いて行く", async () => {
    const text = (name: string) => [1, 2, 3, 4, 5].map((n) => `${name}の${n}行目に書いてある文。`).join("\n");
    const [one, two, fresh] = [text("甲"), text("乙"), text("新")];
    const tree = (...oids: string[]) => new Map(oids.map((oid, at) => [`本文/第${at + 1}話.txt`, oid]));
    const base = neo([]);
    const texts = {
      path: PATH,
      base: JSON.stringify(base),
      ours: JSON.stringify(neo([post("neopage", "本文/第2話.txt")])),
      theirs: JSON.stringify({ ...base, rankings: [{ site: "kakuyomu", recordedAt: "2026-12-01", board: "週間", rank: 3 }] }),
    };
    const merged = await mergePostingLedgers(texts, {
      base: tree(one, two),
      ours: tree(one, two),
      theirs: tree(one, fresh, two),
      merged: tree(one, fresh, two),
      read: async (oid) => oid,
    });
    const file = JSON.parse(merged ?? "null") as Json;
    expect(file).toMatchObject({ schemaVersion: "2", posts: [], addedSites: { posts: [{ site: "neopage", episodePath: "本文/第3話.txt" }] } });
    expect(file.rankings).toHaveLength(1);
    expect(samePostingLedger(merged as string, JSON.stringify(file))).toBe(true);
  });
});

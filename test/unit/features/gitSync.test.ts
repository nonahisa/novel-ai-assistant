import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  CACHE_IGNORE_RULE,
  CACHE_UNIGNORE_RULE,
  IGNORED_PATHS,
  lastCacheDirective,
  missingIgnoreRules,
  ON_USE_IGNORED_PATHS,
} from "../../../src/core/workRegistry";
import {
  isGitAvailable,
  runGit,
  type GitCommandResult,
  type GitCommandRunner,
  type GitSyncStatus,
} from "../../../src/core/git";
import {
  canFetch,
  describeDirtyPull,
  describeStatus,
  describeSyncBadge,
  pullBeforeRecording,
  RECORD_THEN_PULL,
} from "../../../src/features/gitSync";
import { ACTION_TREE } from "../../../src/views/actionList";
import { AI_INSTRUCTION_TARGETS } from "../../../src/core/aiInstructions";
import { FAKE_UPSTREAM, noConflictAnswer } from "../support/conflictCheck";

const encode = (text: string) => new TextEncoder().encode(text);

describe("取りに行ける作品かの判定", () => {
  test("Gitを使っていない作品では取りに行かない", () => {
    // 起動のたびに「fatal: not a git repository」が失敗として記録され、
    // 進み具合を見るために開いたログに、直しようのない失敗が混ざっていた
    expect(canFetch({ kind: "not_a_repo" })).toBe(false);
    expect(canFetch({ kind: "git_missing" })).toBe(false);
  });

  test("リモートが無い作品でも取りに行かない", () => {
    // ローカルだけで履歴を取っている作品。fetchは必ず失敗する
    expect(
      canFetch({ kind: "no_remote", root: "/work", dirty: 0, dirtyHere: 0 })
    ).toBe(false);
  });

  test("上流が未設定でも、リモートがあるなら取りに行く", () => {
    // push -u がまだなだけで、別の環境の分は取得できる
    expect(
      canFetch({
        kind: "no_upstream",
        root: "/work",
        branch: "main",
        dirty: 0,
        dirtyHere: 0,
      })
    ).toBe(true);
  });

  test("追跡できている作品では取りに行く", () => {
    expect(
      canFetch({
        kind: "tracked",
        root: "/work",
        branch: "main",
        upstream: "origin/main",
        behind: 0,
        ahead: 0,
        behindHere: 0,
        aheadHere: 0,
        dirty: 0,
        dirtyHere: 0,
        unmerged: 0,
      })
    ).toBe(true);
  });
});

describe("同期対象から外す規則", () => {
  test("キャッシュを必ず除外する", () => {
    // 設計書5.5.7。以前は登録した作品で漏れており、
    // キャッシュがGitに入ったままだった
    expect(IGNORED_PATHS).toContain(".aiwriter/cache/");
  });

  test("設定資料と承認待ちは除外しない", () => {
    // 別の環境でも読みたい・承認したいので同期する
    expect(IGNORED_PATHS).not.toContain(".aiwriter/pending-characters/");
    expect(IGNORED_PATHS.join("\n")).not.toContain("設定/");
  });

  test("MCPの登録は除外する（束への絶対パスが入っているため）", () => {
    // 設計書5.5.7・6.87.15。同期すると、別の機械には存在しないパスを
    // 指す登録が届く（作者がこれで詰まった。2026-09-20）
    expect(IGNORED_PATHS).toContain(".mcp.json");
    expect(IGNORED_PATHS).toContain(".codex/config.toml");
    expect(IGNORED_PATHS).toContain(".gemini/settings.json");
  });

  test("指示書そのものは除外しない（文章なので機械に依存しない）", () => {
    // 切り分けの要。登録だけを外し、手引きは同期する。
    // **ただし1つだけ例外がある**（下のテスト）
    for (const target of AI_INSTRUCTION_TARGETS) {
      if (!target.registrationPath) continue;
      expect(IGNORED_PATHS, target.id).not.toContain(target.instructionPath);
    }
  });

  test("**登録ファイルを置けない置き先の指示書だけは除外する**", () => {
    /*
      `.aiwriter/novel-assist.md`（0.70.12）。あの相手には登録ファイルを
      書けないので、`buildToolLocationPreamble` が**本文として束の絶対パスを
      書き込む**——中身が機械に依存する。同期すると、別の機械には存在しない
      場所を指す手引きが届く（登録ファイルと同じ壊れ方）。
    */
    const machineBound = AI_INSTRUCTION_TARGETS.filter(
      (target) => !target.registrationPath
    );
    expect(machineBound.length).toBeGreaterThan(0);
    for (const target of machineBound) {
      expect(IGNORED_PATHS, target.id).toContain(target.instructionPath);
    }
  });

  test("置き先を足したら、除外にも自動で入る（写しを持っていない）", async () => {
    /*
      **写しで書いていないことを確かめる。** 単に3つを数えるだけの検査は、
      `IGNORED_PATHS` へ手で3行書いても通ってしまう。そこで置き先の表
      （`AI_INSTRUCTION_TARGETS`）を差し替えたうえで読み込み直し、
      **足した登録が勝手に現れる**ことを見る。
    */
    vi.resetModules();
    vi.doMock("../../../src/core/aiInstructions", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../../src/core/aiInstructions")>();
      return {
        ...actual,
        AI_INSTRUCTION_TARGETS: [
          ...actual.AI_INSTRUCTION_TARGETS,
          {
            id: "plain",
            label: "架空の相手（検査用）",
            detail: "検査用",
            instructionPath: "FAKE.md",
            registrationPath: ".fake/registration.json",
            registrationFormat: "json",
          },
        ],
      };
    });
    try {
      const reloaded = await import("../../../src/core/workRegistry");
      expect(reloaded.IGNORED_PATHS).toContain(".fake/registration.json");
      // 手引きのほうは、足しても除外に入らない
      expect(reloaded.IGNORED_PATHS).not.toContain("FAKE.md");
    } finally {
      vi.doUnmock("../../../src/core/aiInstructions");
      vi.resetModules();
    }
  });

  test("IMEで打った読みの控えは同期しない（作者の裁定、2026-10-24 夜）", () => {
    // 名前を確定するたびに書くので、同期すると2台で食い違いやすく、
    // 変更の記録が出続ける。
    // **行は起動の一括では足さず、使った作品にだけ足す**（作者の裁定、
    // 2026-10-26。語の控えと揃えた）。足すのは imeReadingStore.ts
    expect(ON_USE_IGNORED_PATHS).toContain(".aiwriter/imeReadings.json");
    expect(IGNORED_PATHS).not.toContain(".aiwriter/imeReadings.json");
    expect(missingIgnoreRules(encode("# 作者のメモ\n"))).not.toContain(
      ".aiwriter/imeReadings.json"
    );
  });

  test("IMEの読みの提案の控えは同期せず、見送りの印は同期する（作者の選択 Q2、2026-10-25）", () => {
    // 控えは確定のたびに書く（名前の控えと同じ理由）。見送りは作者の判断なので、
    // 別の機械で同じ提案が出直さないよう同期する。
    // **控えの行は起動の一括では足さず、使った作品にだけ足す**（作者の裁定、
    // 2026-10-25 夜。0.111.16 で全作品の .gitignore へ1行足され、作品一覧が
    // 全作品「記録待ち1」になった）。足すのは imeWordReadingStore.ts
    expect(ON_USE_IGNORED_PATHS).toContain(".aiwriter/imeWordReadings.json");
    expect(IGNORED_PATHS).not.toContain(".aiwriter/imeWordReadings.json");
    expect(missingIgnoreRules(encode("# 作者のメモ\n"))).not.toContain(
      ".aiwriter/imeWordReadings.json"
    );
    expect(ON_USE_IGNORED_PATHS).not.toContain(".aiwriter/imeReadingDismissals.json");
    expect(IGNORED_PATHS).not.toContain(".aiwriter/imeReadingDismissals.json");
    expect(
      IGNORED_PATHS.some((rule) => ".aiwriter/imeReadingDismissals.json".startsWith(rule))
    ).toBe(false);
  });

  test("Google ドライブの端末別の印は Git にも載せず、使った作品にだけ足す（0.132.0）", () => {
    // 一括へ入れると全作品の .gitignore が書き換わる（0.111.16 の失敗と同じ形）
    expect(ON_USE_IGNORED_PATHS).toContain(".aiwriter/drive-sync/");
    expect(IGNORED_PATHS).not.toContain(".aiwriter/drive-sync/");
    expect(missingIgnoreRules(encode("# 作者のメモ\n"))).not.toContain(".aiwriter/drive-sync/");
  });

  test("空の.gitignoreには全部足りない", () => {
    expect(missingIgnoreRules(encode(""))).toEqual([...IGNORED_PATHS]);
  });

  test("既にある規則は重ねて足さない", () => {
    const existing = encode(".novelai-recovery/\n.aiwriter/cache/\n");

    expect(missingIgnoreRules(existing)).toEqual([
      ".aiwriter/logs/",
      ".aiwriter/exports/",
      // 生成文書の置き場（設計書6.17.7、0.26.2）。既に登録済みの作品にも
      // 次の起動で追記される
      ".aiwriter/generated/",
      // 障害報告用の記録（設計書8.5）。作者が貼ると決める前のもの
      ".aiwriter/reports/",
      // 外部AIの利用許可の印（設計書6.87.10、0.64.3）。**同期すると、
      // リポジトリを共有した編集部の機械でも許可済みになる**
      ".aiwriter/external-access.json",
      // 外部AIからの「この項目を光らせて」（設計書6.104、0.75.6）。
      // **いまこの機械の画面で光らせてほしい、というその場限りの頼み**
      // なので同期しない（隣の external.jsonl は同期する）
      ".aiwriter/history/spotlight.jsonl",
      // 指示書の使い方（開いて使うか、開かずに使うか）の控え
      // （設計書6.87.14 の末尾、0.66.9）。**その機械での決めごと**なので
      // 同期しない
      ".aiwriter/ai-instruction-usage.json",
      // IMEで打った名前の読みの控え（imeReadings.json、作者の裁定 2026-10-26）と
      // 語の読みの提案の控え（imeWordReadings.json、2026-10-25 夜）はここに無い。
      // 起動の一括では足さず、使った作品にだけ足す
      // MCP の登録（設計書6.87.15 柱5、0.70.11）。束への絶対パスが
      // 入っているので、同期すると別の機械には**存在しないパスを指す
      // 登録**が届く
      ".mcp.json",
      ".codex/config.toml",
      ".gemini/settings.json",
      // 登録ファイルを置けない置き先の指示書（0.70.12）。**あれだけは
      // 本文に束の絶対パスが入る**ので、登録ファイルと同じ壊れ方をする
      ".aiwriter/novel-assist.md",
      "exports/",
    ]);
  });

  test("全部そろっていれば追記しない", () => {
    const existing = encode(IGNORED_PATHS.join("\n"));

    expect(missingIgnoreRules(existing)).toEqual([]);
  });

  test("CRLFでも前後の空白があっても認識する", () => {
    const existing = encode("  .aiwriter/cache/  \r\n.novelai-recovery/\r\n");

    expect(missingIgnoreRules(existing)).not.toContain(".aiwriter/cache/");
    expect(missingIgnoreRules(existing)).not.toContain(".novelai-recovery/");
  });

  test("作者が書いた行は判定に影響しない", () => {
    const existing = encode("# 作者のメモ\n*.bak\n下書き/\n");

    expect(missingIgnoreRules(existing)).toEqual([...IGNORED_PATHS]);
  });
});

describe("キャッシュを同期するオプション（設計書5.5.7）", () => {
  test("同期しない設定では、これまでどおり除外する", () => {
    expect(missingIgnoreRules(encode(""), { syncCache: false })).toContain(
      CACHE_IGNORE_RULE
    );
  });

  test("同期する設定では、新しい.gitignoreにキャッシュの除外を書かない", () => {
    const rules = missingIgnoreRules(encode(""), { syncCache: true });

    expect(rules).not.toContain(CACHE_IGNORE_RULE);
    expect(rules).not.toContain(CACHE_UNIGNORE_RULE);
    // 他の規則は今までどおり足す
    expect(rules).toContain(".novelai-recovery/");
  });

  test("既に除外済みなら、打ち消す行を足す", () => {
    // .gitignoreは追記しかできない（作者の記述をバイト単位で保つため）。
    // 後に書いた規則が勝つ性質を使って切り替える
    const existing = encode(`${IGNORED_PATHS.join("\n")}\n`);

    expect(missingIgnoreRules(existing, { syncCache: true })).toEqual([
      CACHE_UNIGNORE_RULE,
    ]);
  });

  test("同期をやめたら、もう一度除外する行を足す", () => {
    const existing = encode(
      `${CACHE_IGNORE_RULE}\n${CACHE_UNIGNORE_RULE}\n${IGNORED_PATHS.slice(1).join("\n")}\n`
    );

    expect(missingIgnoreRules(existing, { syncCache: false })).toEqual([
      CACHE_IGNORE_RULE,
    ]);
  });

  test("切り替え済みなら重ねて足さない", () => {
    const existing = encode(
      `${CACHE_IGNORE_RULE}\n${CACHE_UNIGNORE_RULE}\n${IGNORED_PATHS.slice(1).join("\n")}\n`
    );

    expect(missingIgnoreRules(existing, { syncCache: true })).toEqual([]);
  });

  test("判断に使うのは最後の1行だけ", () => {
    const flipped = encode(
      `${CACHE_IGNORE_RULE}\n${CACHE_UNIGNORE_RULE}\n${CACHE_IGNORE_RULE}\n`
    );

    expect(lastCacheDirective(flipped)).toBe(CACHE_IGNORE_RULE);
    expect(lastCacheDirective(encode("何も書いていない\n"))).toBeUndefined();
  });
});

// ─── 実際のgitで、切り替えが本当に効くか確かめる ───
//
// gitignoreの「後勝ち」と、除外したディレクトリの中を再び含める挙動は
// 思い込みで書くと外しやすい。gitに直接聞いて固定する。

// 実行ごとに別の場所にする。決まった名前だと、同時に走る2本が互いに消し合って
// EBUSY・File exists で落ちた（2026-10-17、core/git.test.ts と同じ原因）
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "novelai-gitignore-test-"));
const gitReady = await isGitAvailable();

beforeAll(async () => {
  if (!gitReady) return;
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(path.join(tempRoot, ".aiwriter", "cache"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(tempRoot, ".aiwriter", "cache", "chunks.json"),
    "[]",
    "utf8"
  );
  await runGit(["init", "-b", "main"], tempRoot, 30_000);
}, 60_000);

afterAll(async () => {
  if (!gitReady) return;
  await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** gitがそのパスを除外しているか、git自身に聞く */
async function isIgnoredByGit(relativePath: string): Promise<boolean> {
  const result = await runGit(
    ["check-ignore", "-q", "--", relativePath],
    tempRoot,
    30_000
  );
  // 終了コード0＝除外されている、1＝されていない
  return result.code === 0;
}

describe("実際のgitでの確認（キャッシュの同期切り替え）", () => {
  test.skipIf(!gitReady)(
    "除外・打ち消し・再除外が、書いた順のとおりに効く",
    async () => {
      const gitignore = path.join(tempRoot, ".gitignore");
      const target = ".aiwriter/cache/chunks.json";

      // 1. 既定（同期しない）
      await fs.writeFile(
        gitignore,
        `${missingIgnoreRules(new Uint8Array(), { syncCache: false }).join("\n")}\n`,
        "utf8"
      );
      expect(await isIgnoredByGit(target)).toBe(true);

      // 2. 同期する設定へ切り替え、打ち消す行を追記する
      const afterFirst = await fs.readFile(gitignore);
      const toSync = missingIgnoreRules(afterFirst, { syncCache: true });
      expect(toSync).toEqual([CACHE_UNIGNORE_RULE]);
      await fs.appendFile(gitignore, `${toSync.join("\n")}\n`, "utf8");

      // 除外ディレクトリの中を再び含められるか、というのが要点
      expect(await isIgnoredByGit(target)).toBe(false);

      // 3. 同期をやめる
      const afterSecond = await fs.readFile(gitignore);
      const toStop = missingIgnoreRules(afterSecond, { syncCache: false });
      expect(toStop).toEqual([CACHE_IGNORE_RULE]);
      await fs.appendFile(gitignore, `${toStop.join("\n")}\n`, "utf8");

      expect(await isIgnoredByGit(target)).toBe(true);
    },
    60_000
  );

  test.skipIf(!gitReady)(
    "打ち消しても、他の除外は効いたままにする",
    async () => {
      const gitignore = path.join(tempRoot, ".gitignore");
      await fs.writeFile(
        gitignore,
        `${IGNORED_PATHS.join("\n")}\n${CACHE_UNIGNORE_RULE}\n`,
        "utf8"
      );
      await fs.mkdir(path.join(tempRoot, ".aiwriter", "logs"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(tempRoot, ".aiwriter", "logs", "a.log"),
        "",
        "utf8"
      );

      expect(await isIgnoredByGit(".aiwriter/cache/chunks.json")).toBe(false);
      expect(await isIgnoredByGit(".aiwriter/logs/a.log")).toBe(true);
    },
    60_000
  );
});

/**
 * 分かれていることと、その件数の出し方（設計書5.5.18）。
 *
 * 作者の指摘（2026-09-10）：「競合解決があるかないかわからない。件数が出ない」。
 *
 * **分かれているのと、解決が要るのは別のことである。** 分かれていても、
 * 同じ箇所が重なっていなければ同期がそのまま合わせる。だから
 * 「何件ぶつかっているか」まで出ないと、身構えるべきか分からない。
 *
 * 0.45.0 より前は `describeDivergedPull` が「取り込みは中止しました。
 * 『分かれた分を合わせる』でお試しください」と案内するだけだった。
 * **いまは同期の中で合わせにいく**ので、その知らせは無くなっている。
 */
describe("分かれているときの状態の文", () => {
  /** 分かれている置き場の、追跡できている状態 */
  const diverged = (conflicts?: {
    settings: string[];
    manuscripts: string[];
    autoWritten: string[];
    appendOnly: string[];
    // 追跡できている枝だけを返すと明かす。`GitSyncStatus`（union）のままだと、
    // 下で `{ ...diverged(), ahead: 0 }` と一部だけ差し替えたときに、
    // ほかの枝（git_missing など）へ ahead が生えた形だと見なされてしまう
  }): Extract<GitSyncStatus, { kind: "tracked" }> => ({
    kind: "tracked",
    root: "C:/書庫",
    branch: "main",
    upstream: "origin/main",
    behind: 3,
    ahead: 2,
    behindHere: 3,
    aheadHere: 2,
    dirty: 0,
    dirtyHere: 0,
    unmerged: 0,
    conflicts,
  });

  test("取り込みと送信の件数が、分かれていると分かる形で出る", () => {
    const text = describeStatus(
      diverged({ settings: [], manuscripts: [], autoWritten: [], appendOnly: [] })
    );

    expect(text).toContain("分かれています");
    expect(text).toContain("取り込み 3件");
    expect(text).toContain("送信 2件");
  });

  test("同じ箇所の衝突が無ければ、自動で合わせられると書く", () => {
    // **ここが出ないと、作者は身構えたまま同期を避ける**
    const text = describeStatus(
      diverged({ settings: [], manuscripts: [], autoWritten: ["a/.aiwriter/stats/pc.json"], appendOnly: [] })
    );

    expect(text).toContain("同じ箇所の衝突はありません");
    expect(text).toContain("同期で自動で合わせられます");
  });

  test("衝突があれば、設定資料と本文に分けて件数を出す", () => {
    const text = describeStatus(
      diverged({
        settings: ["短編/設定/characters/char_001_太志.json"],
        manuscripts: ["短編/本文/第1話.txt", "短編/本文/第2話.txt"],
        autoWritten: [],
        appendOnly: [],
      })
    );

    expect(text).toContain("同じ箇所の衝突 3件");
    expect(text).toContain("設定資料 1");
    expect(text).toContain("本文 2");
  });

  test("数えられなかったことは、数えられなかったと書く", () => {
    // 古いgitでは `merge-tree --write-tree` が無い。**0件と嘘をつかない**
    expect(describeStatus(diverged(undefined))).toContain(
      "同じ箇所の衝突は調べられませんでした"
    );
  });

  test("分かれていなければ、これまでどおりの書き方をする", () => {
    const behindOnly: GitSyncStatus = { ...diverged(), ahead: 0, aheadHere: 0 };

    const text = describeStatus(behindOnly);
    expect(text).toContain("未取得 3件");
    expect(text).not.toContain("分かれています");
  });
});

/** 一覧の行に出す印（設計書5.5.18） */
describe("分かれている作品の印", () => {
  const base = {
    kind: "tracked" as const,
    root: "C:/書庫",
    branch: "main",
    upstream: "origin/main",
    behind: 1,
    ahead: 1,
    behindHere: 1,
    aheadHere: 1,
    dirty: 0,
    dirtyHere: 0,
    unmerged: 0,
  };

  test("衝突が無ければ「分岐」とだけ出す", () => {
    expect(
      describeSyncBadge({
        ...base,
        conflicts: { settings: [], manuscripts: [], autoWritten: [], appendOnly: [] },
      })
    ).toContain("分岐");
  });

  test("作者が選ぶものがあれば、その件数を出す", () => {
    // **押す前に、選ぶことになると分かるようにする**
    expect(
      describeSyncBadge({
        ...base,
        conflicts: {
          settings: ["短編/設定/characters/char_001_太志.json"],
          manuscripts: ["短編/本文/第1話.txt"],
          autoWritten: [],
          appendOnly: [],
        },
      })
    ).toContain("分岐・要選択2");
  });
});

/**
 * 「分かれた分を合わせる」が、どこから押せるか（実機確認リスト A-17）。
 *
 * 入口は3つある——詳細メニューの「作品管理 → GitHubで作品管理」、
 * 「同期」が分岐で止まったときの知らせ、「作品をすべて同期」の報告。
 * **どれか1つでも欠けると、分岐したときの行き止まりが戻ってくる。**
 * 階層をたどって実際に押せることは実機に残る。
 */
describe("「分岐合流」（旧「分かれた分を合わせる」）の入口", () => {
  /*
    **詳細メニューからは外し、「保存・同期」の中から開く**（作者の判断 2026-11-01。同期の
    入口を1つにまとめた）。分かれていれば「保存・同期」がその場で合わせにいき、止まったら
    報告のボタン（「どちらを残すか選ぶ」）で直に開く（`syncAllWorksRun.test.ts`）
  */
  test("詳細メニューの「GitHubで作品管理」には並ばず、入口は「保存・同期」（実機確認リスト A-17 の代わり）", () => {
    const group = ACTION_TREE.find((one) => one.label === "作品管理");
    const section = group?.entries.find(
      (entry) => entry.kind === "section" && entry.label.includes("GitHub")
    );
    if (!section || section.kind !== "section") {
      throw new Error("「GitHubで作品管理」の小分類がありません");
    }

    expect(
      section.items.find((one) => one.command === "novelai.resolveDivergence")
    ).toBeUndefined();
    const entry = section.items.find((one) => one.command === "novelai.saveAndSync");
    // 作品を選ばなくても押せる（分岐したかどうかを、こちらで調べる）
    expect(entry?.requiresWork).toBe(false);
    expect(entry?.detail).toContain("残す文を選ぶ画面");
  });
});

/**
 * 単独の「取り込む」が未記録の変更で止まったとき、その場で記録して
 * 続けられること（設計書5.5.18。作者の指摘「もう少し手軽にできないですか」
 * 2026-09-10）。
 *
 * **「すべて同期」は前から記録 → 取り込み → 送信の順で動いており、
 * 単独の「取り込む」だけが行き止まりだった。** 画面は出せないので、
 * 知らせの文だけを純粋関数として確かめる。
 */
describe("未記録の変更があるときの取り込み", () => {
  test("止めた理由と、押せるボタンの名前が文に入る", () => {
    const text = describeDirtyPull("ある作品", true);

    expect(text).toContain("「ある作品」");
    // なぜ止めたか。**理由が無いと、作者には故障に見える**
    expect(text).toContain("書きかけの原稿を巻き込まないため");
    // ボタンの名前は文と揃える（違うと、どれを押すのか分からない）
    expect(text).toContain(RECORD_THEN_PULL);
  });

  test("自動の送り直しが切ってあれば、記録は手元に残るだけで外へは出ないと伝える", () => {
    // **「記録」を「送信」と読み違えると、書きかけが公開されると思って押せない**
    expect(describeDirtyPull("ある作品", false)).toContain("GitHubへは送りません");
  });

  test("自動の送り直しが入っていれば、「送りません」と言わず、送ることを伝える", () => {
    // 2026-10-11、「GitHubへは送りません」と書いた窓のあとで送り直しが送っていた。
    // 記録した分は「送っていない記録」になり、取り込んだあとは送り直しが拾う
    const text = describeDirtyPull("ある作品", true);
    expect(text).not.toContain("送りません");
    expect(text).toContain("数分のうちに自動でGitHubへ送ります");
  });

  test("ボタンの名前は「記録してから取り込む」", () => {
    // 文言はこの定数だけが持つ（画面と文で写しを作らない）
    expect(RECORD_THEN_PULL).toBe("記録してから取り込む");
  });
});

/**
 * 記録の前に、早送りできるうちに取り込む（設計書5.5.18）。
 *
 * **分岐は、遅れている側が先にコミットした瞬間に生まれる。**
 * 2026-09-11、作者のノートPCは GitHub より21件遅れたまま「取り込む前の
 * 自動保存」を通し、その1件で「25件先・21件遅れ」になった。合流で衝突を
 * 1件ずつ選ばされ、抜けられなくなっている。
 *
 * **記録より先に早送りで取り込めば、分岐そのものが生まれない。**
 */
describe("記録の前の早送り", () => {
  /** 応答を並べておく偽git。**何を呼んだかも覚える**（試したかを見るため） */
  function fakeGit(responses: Record<string, Partial<GitCommandResult>>): {
    run: GitCommandRunner;
    calls: string[];
  } {
    const calls: string[] = [];
    const run: GitCommandRunner = async (args) => {
      const clean = noConflictAnswer(args);
      if (clean) return clean;
      calls.push(args.join(" "));
      const key = args.join(" ");
      const matched =
        responses[key] ??
        Object.entries(responses).find(([prefix]) =>
          key.startsWith(prefix)
        )?.[1];
      return {
        code: matched?.code ?? 0,
        stdout: matched?.stdout ?? "",
        stderr: matched?.stderr ?? "",
      };
    };
    return { run, calls };
  }

  /** 突き合わせた記録を名指しで早送りする命令 */
  const FAST_FORWARD = `-c merge.autoStash=false merge --ff-only --no-overwrite-ignore ${FAKE_UPSTREAM}`;

  /** 21件遅れていて、書きかけもある状態（今夜のノートPC） */
  const behindOnly: GitSyncStatus = {
    kind: "tracked",
    root: "/work",
    branch: "main",
    upstream: "origin/main",
    behind: 21,
    ahead: 0,
    behindHere: 21,
    aheadHere: 0,
    dirty: 3,
    dirtyHere: 3,
    unmerged: 0,
  };

  /** 失敗のあとに状態を読む先。**食い違いは残っていない** */
  const TRACKED_AFTER = {
    "rev-parse --is-inside-work-tree --show-toplevel": { stdout: "true\n/work\n" },
    remote: { stdout: "origin\n" },
    "symbolic-ref --quiet --short HEAD": { stdout: "main\n" },
    "rev-parse --abbrev-ref --symbolic-full-name @{upstream}": {
      stdout: "origin/main\n",
    },
    "rev-list --left-right --count": { stdout: "21\t0\n" },
    "status --porcelain": { stdout: " M 本文/019.txt\n" },
  };

  test("遅れているだけなら、記録の前に早送りで取り込む", async () => {
    const git = fakeGit({});

    const result = await pullBeforeRecording("/work", behindOnly, git.run);

    expect(result).toEqual({ kind: "pulled", behind: 21 });
    // 書きかけには触らずに取り込む。**未記録の変更で止めない**
    expect(git.calls.at(-1)).toBe(FAST_FORWARD);
    expect(git.calls.join("\n")).not.toContain("stash ");
  });

  test("早送りが通らなければ、従来の道（記録 → 取り込み）へ落ちる", async () => {
    const git = fakeGit({
      ...TRACKED_AFTER,
      "fetch --no-tags --quiet": {
        code: 1,
        stderr: "fatal: unable to access 'https://github.com/...'\n",
      },
    });

    const result = await pullBeforeRecording("/work", behindOnly, git.run);

    // **握りつぶさない。** 理由はログへ残せるよう返す
    expect(result.kind).toBe("fast_forward_failed");
    if (result.kind !== "fast_forward_failed") throw new Error("形が違う");
    expect(result.detail).toContain("unable to access");
  });

  test("取り込めなかったあとに食い違ったままのファイルがあれば、記録へ進ませない", async () => {
    // ここで従来の道へ落とすと、`git add -A` が競合マーカーごと記録する
    const git = fakeGit({
      ...TRACKED_AFTER,
      [FAST_FORWARD]: { code: 1, stderr: "error: Merging is not possible\n" },
      "status --porcelain -z": { stdout: "" },
      "status --porcelain": { stdout: "UU 本文/019.txt\n" },
    });

    const result = await pullBeforeRecording("/work", behindOnly, git.run);

    expect(result).toEqual({ kind: "conflicted" });
  });

  test("既に分かれていれば、早送りを試さない", async () => {
    const git = fakeGit({});

    const result = await pullBeforeRecording(
      "/work",
      { ...behindOnly, ahead: 25, aheadHere: 25 },
      git.run
    );

    expect(result).toEqual({ kind: "diverged", behind: 21, ahead: 25 });
    // 必ず失敗すると分かっている操作で、回線を使わない
    expect(git.calls).toEqual([]);
  });

  test("遅れていなければ、何もしない", async () => {
    const git = fakeGit({});

    const result = await pullBeforeRecording(
      "/work",
      { ...behindOnly, behind: 0, behindHere: 0 },
      git.run
    );

    expect(result).toEqual({ kind: "skipped" });
    expect(git.calls).toEqual([]);
  });
});

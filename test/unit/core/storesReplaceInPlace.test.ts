import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { workspace } from "../support/vscodeStub";
import { realDiskFs, heldByOtherApp, type RealDiskHooks } from "../support/realDiskFs";
import type { WorkEntry } from "../../../src/models/types";
import { emptyCharacter } from "../../../src/models/character";

/**
 * 設定資料と台帳の置き場9つが、**在るファイルを書き換える途中で、そのファイルをその場所から
 * 無くさない**こと（本物のディスク。設計書5.4、共通設計書2.8「在るファイルを書き換えるときの順」）。
 *
 * どれも「元を退避へ**動かしてから**、新しく作る」2手だった。作るほうが失敗する（ディスクの空き）・
 * 間で落ちると、その場所からファイルが無くなり、次に開いたとき人物やあらすじが空に見えた。
 * 照らしたあと・動かすまでの間に外で書かれた中身も、退避の中にしか残らなかった。
 */

const node = vi.hoisted(() => ({ beforeRename: undefined as undefined | ((to: string) => void) }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      node.beforeRename?.(String(to));
      return actual.rename(from, to);
    },
  };
});

const { replaceKeepingRecovery, setOneStepReplaceForTests } = await import("../../../src/core/atomicWrite");
const { hashBytes } = await import("../../../src/core/hash");
const { CharacterStore } = await import("../../../src/core/characterStore");
const { SynopsisStore } = await import("../../../src/core/synopsisStore");
const { TimelineStore } = await import("../../../src/core/timelineStore");
const { CustomFieldStore } = await import("../../../src/core/customFieldStore");
const { KeepWordStore } = await import("../../../src/core/keepWordStore");
const { ParenRubyKeptStore } = await import("../../../src/core/parenRubyKeptStore");
const { NotationChoiceStore } = await import("../../../src/core/notationChoiceStore");
const { IjiDokunChoiceStore } = await import("../../../src/core/ijiDokunChoiceStore");
const { AllowedFactContradictionStore } = await import("../../../src/core/allowedFactContradictionStore");
const { readWorkGoals, writeWorkGoals } = await import("../../../src/core/workGoalsStore");

interface Store {
  name: string;
  /** 作品フォルダーからの場所 */
  file: string;
  /** 書き換える前の中身（作者のもの。`前` の字が入る） */
  before: unknown;
  /** 書く途中に、外（同期・手での編集）で置かれる中身（`外` の字が入る） */
  outside: unknown;
  /** 読んで、1つ足して（変えて）、書く。書けた中身には `後` の字が入る */
  write: (work: WorkEntry) => Promise<unknown>;
  /** 足す件が今の中身に依らないので、読み直して足し直す置き場（外の件も残る） */
  retries: boolean;
}

const synopsis = (text: string) => ({ schemaVersion: "0.1", episodes: [{ chapter: 1, fileName: "001.txt", synopsis: text }] });
const timeline = (label: string) => ({
  schemaVersion: "0.1",
  lines: [{ id: "ln_001", label, kind: "main", canonical: true }],
  timepoints: [],
  episodes: [],
});
const custom = (label: string) => ({
  schemaVersion: "0.1",
  fields: [{ key: "custom_1", label, description: "", maxChars: 40, showInDoc: true }],
});
const contradiction = (key: string) => ({
  key,
  scope: "value",
  type: "設定",
  subject: "灯",
  predicate: "髪の色",
  before: "黒",
  after: "茶",
  beforeChapter: 1,
  afterChapter: 2,
  decidedAt: "2026-12-24T00:00:00.000Z",
});
const goals = (name: string) => ({
  schemaVersion: "0.1",
  perEpisodeChars: 3000,
  contest: { name, url: null, deadline: "2027-01-31", minChars: null, maxChars: null, dailyGoal: null },
});

const STORES: Store[] = [
  {
    name: "人物",
    file: "設定/characters/char_001_灯.json",
    before: { ...emptyCharacter("char_001", "灯"), summary: "前の紹介" },
    outside: { ...emptyCharacter("char_001", "灯"), summary: "外で直した紹介" },
    write: async (work) => {
      const store = new CharacterStore(work);
      const { characters } = await store.loadAll();
      await store.saveOrUpdate({ ...characters[0], summary: "後の紹介" });
    },
    retries: false,
  },
  {
    name: "各話あらすじ",
    file: "設定/chapter_synopses.json",
    before: synopsis("前のあらすじ"),
    outside: synopsis("外で直したあらすじ"),
    write: async (work) => {
      const store = new SynopsisStore(work);
      const set = await store.load();
      set.episodes[0].synopsis = "後のあらすじ";
      await store.save(set);
    },
    retries: false,
  },
  {
    name: "年表",
    file: "設定/timeline.json",
    before: timeline("前の本編"),
    outside: timeline("外で直した本編"),
    write: async (work) => {
      const store = new TimelineStore(work);
      const loaded = await store.load();
      loaded.lines[0].label = "後の本編";
      await store.save(loaded);
    },
    retries: false,
  },
  {
    name: "自分で足した項目",
    file: "設定/custom_fields.json",
    before: custom("前の口癖"),
    outside: custom("外の口癖"),
    write: async (work) => {
      const store = new CustomFieldStore(work);
      const set = await store.load();
      set.fields[0].label = "後の口癖";
      await store.save(set);
    },
    retries: false,
  },
  {
    name: "指摘対象外の語",
    file: "設定/keep_words.json",
    before: { schemaVersion: 1, words: [{ word: "前の語", note: "", addedAt: "2026-12-24", 色: "前から持つ知らない欄" }] },
    outside: { schemaVersion: 1, words: [{ word: "外の語", note: "", addedAt: "2026-12-24" }] },
    write: (work) => new KeepWordStore(work).add("後の語"),
    retries: true,
  },
  {
    name: "表記の決めごと",
    file: "設定/notation_choices.json",
    before: { schemaVersion: 1, choices: [{ reading: "まえ", surface: "前", decidedAt: "2026-12-24" }] },
    outside: { schemaVersion: 1, choices: [{ reading: "そと", surface: "外", decidedAt: "2026-12-24" }] },
    write: (work) => new NotationChoiceStore(work).record([{ reading: "あと", surface: "後", decidedAt: "2026-12-24" }]),
    retries: true,
  },
  {
    name: "異字同訓の通す字",
    file: "設定/iji_dokun_choices.json",
    before: { schemaVersion: 1, choices: [{ group: "mae", kanji: "前", reading: "まえ", decidedAt: "2026-12-24" }] },
    outside: { schemaVersion: 1, choices: [{ group: "soto", kanji: "外", reading: "そと", decidedAt: "2026-12-24" }] },
    write: (work) => new IjiDokunChoiceStore(work).record({ group: "ato", kanji: "後", reading: "あと", decidedAt: "2026-12-24" }),
    retries: true,
  },
  {
    name: "丸括弧ルビ一覧の「そのまま」",
    file: "設定/paren_ruby_kept.json",
    before: { schemaVersion: 1, kept: [{ word: "前（まえ）", line: "", decidedAt: "2026-12-24" }] },
    outside: { schemaVersion: 1, kept: [{ word: "外（そと）", line: "", decidedAt: "2026-12-24" }] },
    write: (work) => new ParenRubyKeptStore(work).record([{ on: true, word: "後（あと）", line: "" }]),
    retries: true,
  },
  {
    name: "意図的とした食い違い",
    file: "設定/allowed_fact_contradictions.json",
    before: { schemaVersion: 1, entries: [contradiction("前の鍵")] },
    outside: { schemaVersion: 1, entries: [contradiction("外の鍵")] },
    write: (work) => new AllowedFactContradictionStore(work).record(contradiction("後の鍵") as never),
    retries: true,
  },
  {
    name: "作品の目標",
    file: ".aiwriter/goals.json",
    before: goals("前の賞"),
    outside: goals("外の賞"),
    write: async (work) => {
      const current = await readWorkGoals(work);
      await writeWorkGoals(work, { ...current, contest: { ...current.contest!, name: "後の賞" } });
    },
    retries: false,
  },
];

let folder = "";
let hooks: RealDiskHooks;
let serial = 0;
const originalFs = workspace.fs;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "stores_"));
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  workspace.textDocuments.length = 0;
  setOneStepReplaceForTests(undefined);
});

afterEach(() => {
  node.beforeRename = undefined;
  workspace.fs = originalFs;
  setOneStepReplaceForTests(false);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** 置き場ごとの1件ぶんの台 */
function stage(store: Store) {
  const target = join(folder, ...store.file.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  const before = `${JSON.stringify(store.before, null, 2)}\n`;
  writeFileSync(target, before);
  serial += 1;
  const work: WorkEntry = {
    id: `w-${serial}`,
    title: "鉛の海",
    folderPath: folder,
    registeredAt: "2026-12-24T00:00:00.000Z",
  };
  const kept = join(dirname(target), ".novelai-recovery");
  return {
    target,
    before,
    work,
    now: () => (existsSync(target) ? readFileSync(target, "utf8") : undefined),
    recoveries: () =>
      existsSync(kept)
        ? readdirSync(kept)
            .filter((name) => name.endsWith(".bak"))
            .map((name) => readFileSync(join(kept, name), "utf8"))
        : [],
    /** 一時ファイルの置き忘れが無い */
    strays: () =>
      [dirname(target), kept]
        .filter((dir) => existsSync(dir))
        .flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith(".tmp"))),
    isTarget: (file: string) => file.toLowerCase() === target.toLowerCase(),
  };
}

const inRecovery = (file: string): boolean => file.includes(".novelai-recovery");
const failure = async (run: Promise<unknown>): Promise<Error & { recoveryPaths?: string[]; kind?: string }> => {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("失敗するはずが、通った");
};

/*
  人物は、名前を変えるとファイル名も変わる。新しいほうを作ってから元を回復先へ移すので、
  途中で止まっても、人物はどちらか1つの名前で必ず一覧に在る（2つにも、0にもならない）。
*/
describe("人物の名前を変える書き換え", () => {
  const PERSON = STORES[0];
  const rename = async (work: WorkEntry): Promise<void> => {
    const store = new CharacterStore(work);
    const { characters } = await store.loadAll();
    await store.saveOrUpdate({ ...characters[0], name: "月島灯" });
  };
  const listed = async (work: WorkEntry): Promise<string[]> => {
    hooks.rename = hooks.writeFile = hooks.readFile = hooks.delete = undefined;
    const { characters, errors } = await new CharacterStore(work).loadAll();
    expect(errors).toEqual([]);
    return characters.map((character) => character.name);
  };

  test("新しい名前のファイルになり、元は回復先に残る。その間も人物は必ずどちらかに在る", async () => {
    const s = stage(PERSON);
    let missing = 0;
    hooks.writeFile = hooks.readFile = (): void => {
      const files = readdirSync(dirname(s.target)).filter((name) => /^char_001_.*\.json$/.test(name));
      if (files.length === 0) missing += 1;
    };
    await rename(s.work);
    expect(missing).toBe(0);
    expect(await listed(s.work)).toEqual(["月島灯"]);
    expect(s.now()).toBeUndefined();
    expect(s.recoveries()).toEqual([s.before]);
  });

  test("新しい名前で書けないとき、元の名前のまま在る", async () => {
    const s = stage(PERSON);
    hooks.writeFile = () => {
      throw new Error("ENOSPC");
    };
    const error = await failure(rename(s.work));
    expect(error.message).toContain("元のまま");
    expect(s.now()).toBe(s.before);
    expect(await listed(s.work)).toEqual(["灯"]);
  });

  test("ファイルの名前を変えられないとき（掴まれている）、元のまま止める", async () => {
    const s = stage(PERSON);
    hooks.rename = (from) => {
      if (s.isTarget(from)) throw heldByOtherApp(from);
    };
    const error = await failure(rename(s.work));
    expect(error.message).toContain("名前を変えられませんでした");
    expect(s.now()).toBe(s.before);
    expect(await listed(s.work)).toEqual(["灯"]);
  });

  test("その間に外で書き換わったら、外の中身を残す", async () => {
    const s = stage(PERSON);
    const outside = `${JSON.stringify(PERSON.outside, null, 2)}\n`;
    let once = true;
    hooks.writeFile = (file) => {
      if (once && basename(file).startsWith("char_001_月島灯")) {
        once = false;
        writeFileSync(s.target, outside);
      }
    };
    const error = await failure(rename(s.work));
    expect(error.kind).toBe("modified_externally");
    expect(s.now()).toBe(outside);
    expect(await listed(s.work)).toEqual(["灯"]);
  });
});

/*
  共通の口そのもの（`replaceKeepingRecovery`）。同じ中身の控えを増やすと、そこにしか無い
  前の版を見つけにくくする。
*/
test("いちばん新しい控えと同じ中身なら、もう1つは写さない", async () => {
  const file = join(folder, "設定", "keep_words.json");
  mkdirSync(dirname(file), { recursive: true });
  const hash = (text: string) => hashBytes(new TextEncoder().encode(text));
  const put = (text: string, before: string) =>
    replaceKeepingRecovery(file, new TextEncoder().encode(text), hash(before));
  writeFileSync(file, "あ");
  expect(await put("い", "あ")).toEqual({ kind: "placed" });
  writeFileSync(file, "あ");
  expect(await put("う", "あ")).toEqual({ kind: "placed" });
  expect(await put("え", "う")).toEqual({ kind: "placed" });
  const kept = join(folder, "設定", ".novelai-recovery");
  expect(readdirSync(kept).sort().map((name) => readFileSync(join(kept, name), "utf8"))).toEqual(["あ", "う"]);
});

describe.each(STORES)("$name の書き換え", (store) => {
  test("書けたら新しい中身になり、前の中身は控えに残る。書いている間、その場所から無くならない", async () => {
    const s = stage(store);
    let missing = 0;
    const look = (): void => {
      if (!existsSync(s.target)) missing += 1;
    };
    hooks.writeFile = look;
    hooks.rename = look;
    hooks.createDirectory = look;
    hooks.readFile = look;
    node.beforeRename = look;

    await store.write(s.work);

    expect(s.now()).toContain("後");
    expect(s.recoveries()).toEqual([s.before]);
    expect(missing).toBe(0);
    expect(s.strays()).toEqual([]);
  });

  test("新しい中身を書けない（空きが足りない）とき、元のファイルはその場所に元のまま在る", async () => {
    const s = stage(store);
    hooks.writeFile = (file, bytes) => {
      if (inRecovery(file)) return;
      // 途中まで書いて尽きる形
      writeFileSync(file, bytes.slice(0, 5));
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    };

    const error = await failure(store.write(s.work));

    expect(s.now()).toBe(s.before);
    expect(s.strays()).toEqual([]);
    // 元のまま在るのに「手動で戻してください」と言わない
    expect(error.message).not.toContain("手動で戻してください");
    expect(error.message).toMatch(/保存できませんでした|元のまま/);
  });

  test("書く途中に外で書き換わったら、外の中身を消さない", async () => {
    const s = stage(store);
    const outside = `${JSON.stringify(store.outside, null, 2)}\n`;
    let once = true;
    hooks.createDirectory = (dir) => {
      if (once && basename(dir) === ".novelai-recovery") {
        once = false;
        writeFileSync(s.target, outside);
      }
    };

    if (store.retries) {
      await store.write(s.work);
      expect(s.now()).toContain("外");
      expect(s.now()).toContain("後");
    } else {
      const error = await failure(store.write(s.work));
      expect(error.kind).toBe("modified_externally");
      expect(s.now()).toBe(outside);
    }
    expect(once).toBe(false);
    expect(s.strays()).toEqual([]);
  });

  test("ほかのアプリが掴んでいて置き換えられなければ、消さずに止めて、元のままだと言う", async () => {
    const s = stage(store);
    const refuse = (file: string): void => {
      if (s.isTarget(file)) throw heldByOtherApp(file);
    };
    hooks.delete = refuse;
    hooks.rename = (from, to) => {
      refuse(from);
      refuse(to);
    };
    node.beforeRename = (to) => {
      if (s.isTarget(to)) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    };

    const error = await failure(store.write(s.work));

    expect(s.now()).toBe(s.before);
    expect(error.message).toContain("元のまま");
    expect(error.message).not.toContain("手動で戻してください");
    // 同じ中身の控えを、止まるたびに増やさない
    expect(s.recoveries()).toEqual([]);
    expect(s.strays()).toEqual([]);
  });

  test("1手の置き換えが使えない場所で、新しい中身だけが作れなかったときは、前の中身を元の場所へ戻す", async () => {
    const s = stage(store);
    setOneStepReplaceForTests(false);
    let deleted = false;
    let failed = false;
    hooks.delete = (file) => {
      if (s.isTarget(file)) deleted = true;
    };
    hooks.writeFile = (file) => {
      if (deleted && !failed && !inRecovery(file)) {
        failed = true;
        throw new Error("書けません");
      }
    };

    const error = await failure(store.write(s.work));

    expect(failed).toBe(true);
    expect(s.now()).toBe(s.before);
    expect(error.message).toContain("元のままです");
    expect(error.message).not.toContain("手動で戻してください");
    expect(s.strays()).toEqual([]);
  });

  test("1手の置き換えが使えない場所（ブラウザ版）で作れなかったときは、控えの場所を知らせる", async () => {
    const s = stage(store);
    setOneStepReplaceForTests(false);
    let deleted = false;
    hooks.delete = (file) => {
      if (s.isTarget(file)) deleted = true;
    };
    hooks.writeFile = (file) => {
      if (deleted && !inRecovery(file)) throw new Error("書けません");
    };
    hooks.rename = (from) => {
      if (s.isTarget(from)) deleted = true;
    };

    const error = await failure(store.write(s.work));

    expect(error.message).toContain("手動で戻してください");
    const kept = (error.recoveryPaths ?? []).filter((file) => file.endsWith(".bak"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(kept[0], "utf8")).toBe(s.before);
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";

// 作品のフォルダーは在るものとして扱う（差し替えた vscode のままでは有無の判断が「無い」に倒れる）。
// 無いときの決まりは `handoffStartupMissingWork.test.ts` が見る（2026-11-14）
vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));
import * as fs from "node:fs";
import * as nodePath from "node:path";
import {
  configureTestRepo,
  git,
  gitTemplate,
  pointOrigin,
} from "../support/gitTemplate";

/**
 * 開いたときの点検の「合わせて送る」道（設計書6.15.1）を、**本物のgit**で走らせる。
 *
 * ## 何を確かめるか（引継ぎ書 B15 の①）
 *
 * 点検は、両側で変わったファイルを**名前で**突き合わせて「重ならない」と
 * 判断したら、黙って合わせる。ところが git の差分は名前の変更を
 * 「新しい名前が1つ変わった」と数えるので、
 *
 * - こちら：`第1話.txt` を `第一話.txt` へ名前を変えて、3行目を直した
 * - 向こう：`第1話.txt` の3行目を直した
 *
 * は、名前の上では重ならない（`第一話.txt` と `第1話.txt`）。実際に合わせると
 * git は名前の変更を追いかけ、**同じ行がぶつかる。** このとき、確認なしで
 * 1件ずつ選ぶ画面が開いていた。VS Code を開いただけで選ぶ画面が出るのは、
 * 「重なったら止めて訊く」（6.15.1）に届いていない。
 *
 * 作り物の git では、この「名前の上の判断と実際の合流のずれ」が作れない
 * （ずれそのものが git の振る舞いだから）。
 */

/** 1件ずつ選ぶ画面が呼ばれたか。**開いたときの道では呼ばれてはいけない** */
const walkCalls: string[][] = [];

vi.mock("../../../src/features/resolveConflicts", () => ({
  walkConflicts: async (_scope: unknown, files: readonly string[]) => {
    walkCalls.push([...files]);
    // 作者が何も選ばずに閉じた、という返事にしておく
    return { resolved: [], bulkResolved: [], aborted: true };
  },
}));

/** 画面に出た知らせと、並んだボタン */
const notices: Array<{ message: string; buttons: string[] }> = [];
const commands: string[] = [];

vi.mock("vscode", () => {
  const readFile = async (uri: { fsPath: string }) =>
    new Uint8Array(fs.readFileSync(uri.fsPath));
  const writeFile = async (uri: { fsPath: string }, bytes: Uint8Array) => {
    fs.mkdirSync(nodePath.dirname(uri.fsPath), { recursive: true });
    fs.writeFileSync(uri.fsPath, bytes);
  };
  const show = (message: string, ...rest: unknown[]) => {
    notices.push({
      message,
      buttons: rest.filter((one): one is string => typeof one === "string"),
    });
    return Promise.resolve(undefined);
  };
  return {
    window: {
      showInformationMessage: show,
      showWarningMessage: show,
      showErrorMessage: show,
      createOutputChannel: () => ({
        appendLine() {},
        show() {},
        dispose() {},
      }),
    },
    workspace: {
      fs: { readFile, writeFile },
      // 保存していない原稿は無い（あると点検が手前で止まる）
      textDocuments: [],
      getConfiguration: () => ({ get: () => undefined }),
    },
    commands: {
      executeCommand: async (command: string) => {
        commands.push(command);
      },
    },
    Uri: {
      file: (value: string) => ({ fsPath: value, scheme: "file", path: value }),
      parse: (value: string) => ({ fsPath: value, scheme: "file", path: value }),
    },
  };
});

const { runStartupHandoff } = await import("../../../src/features/handoffSync");

let root: string;
let remote: string;
/** 「別のPC」の写し。GitHub役から取り出した状態で雛形に入れてある */
let otherClone: string;

function write(dir: string, file: string, body: string): void {
  const full = nodePath.join(dir, file);
  fs.mkdirSync(nodePath.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

function read(file: string): string {
  return fs.readFileSync(nodePath.join(root, file), "utf8");
}

const ORIGINAL = "いち\nに\nさん\nし\nご\n";

/**
 * GitHub役の置き場と、この端末・別のPCの写しの雛形。
 *
 * **ファイルで1回だけ作り、テストごとに写す**（`support/gitTemplate.ts`。
 * 2026-10-17）。中身は毎回同じなので、写してもテストが受け取る状態は変わらない。
 */
const template = gitTemplate("novelai-handoff-", (base) => {
  const seed = nodePath.join(base, "seed");
  fs.mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  // **端末のgitの設定で結果が変わらないようにする**（resolveDivergence.test.ts と同じ理由）
  configureTestRepo(seed);
  write(seed, "短編/本文/第1話.txt", ORIGINAL);
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "初回");

  const bare = nodePath.join(base, "remote.git");
  git(base, "clone", "-q", "--bare", seed, bare);
  configureTestRepo(bare);
  git(base, "-c", "core.autocrlf=false", "clone", "-q", bare, "work");
  configureTestRepo(nodePath.join(base, "work"));
  git(base, "-c", "core.autocrlf=false", "clone", "-q", bare, "other");
  configureTestRepo(nodePath.join(base, "other"));
});

/** 雛形を写して、GitHub役の置き場と、この端末の写しを決める */
function setUp(): void {
  const base = template.copy();
  remote = nodePath.join(base, "remote.git");
  root = nodePath.join(base, "work");
  otherClone = nodePath.join(base, "other");
  pointOrigin(root, remote);
  pointOrigin(otherClone, remote);
}

/** 別のPCで書いた分を、GitHub役へ入れる */
function pushFromOtherMachine(file: string, body: string): void {
  // 書く前にGitHub役の最新へ追いつく（この端末が先に送っていることがある。
  // 以前は呼ぶたびに取り出し直していたのと同じ状態から書く）
  git(otherClone, "pull", "-q", "--ff-only", "origin", "main");
  write(otherClone, file, body);
  git(otherClone, "add", "-A");
  git(otherClone, "commit", "-qm", "別のPCで書いた");
  git(otherClone, "push", "-q", "origin", "main");
}

/** この端末で、名前を変えて（必要なら中身も直して）記録する */
function renameHere(from: string, to: string, body?: string): void {
  git(root, "mv", from, to);
  if (body !== undefined) write(root, to, body);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "こちらで名前を変えた");
}

function remoteHead(): string {
  return git(remote, "rev-parse", "main").trim();
}

function deps() {
  const works = [{ id: "w1", title: "短編", folderPath: nodePath.join(root, "短編") }];
  const store: Record<string, unknown> = {};
  return {
    registry: { list: () => works } as never,
    monitor: {
      refreshAll: async () => {},
      statusFor: () => undefined,
    } as never,
    storage: {
      get: <T>(key: string) => store[key] as T | undefined,
      update: async (key: string, value: unknown) => {
        store[key] = value;
      },
    },
  };
}

beforeEach(() => {
  walkCalls.length = 0;
  notices.length = 0;
  commands.length = 0;
  setUp();
}, 30_000);

// 本物のgitを子プロセスで何度も起動するので、待ちだけ伸ばす（resolveDivergence.test.ts と同じ）
// git を何本も起こす重い試験。CI の Windows では1件40〜60秒かかり、30秒で時間切れになった（2026-12-18、#152）。
// 遅くなったのではなく機械の差なので、1.19.3 の outboxPageLogic と同じく上限を120秒にする
describe("開いたときの点検：名前の上では重ならないが、合わせるとぶつかる", { timeout: 120_000 }, () => {
  test("1件ずつ選ぶ画面を開かずに、合わせるのをやめて止める", async () => {
    pushFromOtherMachine("短編/本文/第1話.txt", "いち\nに\nむこう\nし\nご\n");
    renameHere(
      "短編/本文/第1話.txt",
      "短編/本文/第一話.txt",
      "いち\nに\nこちら\nし\nご\n"
    );
    const before = git(root, "rev-parse", "HEAD").trim();
    const sentBefore = remoteHead();

    await runStartupHandoff(deps());

    // **選ぶ画面は、作者がボタンを押したときだけ**
    expect(walkCalls).toEqual([]);
    // 合わせかけた状態を残さない（元に戻っている）
    expect(fs.existsSync(nodePath.join(root, ".git", "MERGE_HEAD"))).toBe(false);
    expect(git(root, "rev-parse", "HEAD").trim()).toBe(before);
    expect(git(root, "status", "--porcelain").trim()).toBe("");
    // 手元の記録は失われない
    expect(read("短編/本文/第一話.txt")).toBe("いち\nに\nこちら\nし\nご\n");
    // 送っていない
    expect(remoteHead()).toBe(sentBefore);
    // 「重なる」ときと同じ知らせと、進める口
    const last = notices[notices.length - 1];
    expect(last?.message).toContain("同じ原稿の同じところが、両方で書き換えられています");
    expect(last?.buttons).toContain("どちらを残すか選ぶ");
    // 押されていないので、合流の画面へは進んでいない
    expect(commands).not.toContain("novelai.resolveDivergence");
  });

  test("止めたときに、使わなかった退避の枝を増やさない", async () => {
    // **開くたびに同じ所で止まる**ので、そのたびに枝が1本ずつ増えていく
    pushFromOtherMachine("短編/本文/第1話.txt", "いち\nに\nむこう\nし\nご\n");
    renameHere(
      "短編/本文/第1話.txt",
      "短編/本文/第一話.txt",
      "いち\nに\nこちら\nし\nご\n"
    );

    await runStartupHandoff(deps());

    expect(git(root, "branch", "--list", "backup/*").trim()).toBe("");
  });
});

/**
 * **自動の経路では記録（コミット）しない**（設計書6.15.1、引継ぎ書 B15 の残る疑問、残課題 F6）。
 *
 * 執筆量の記録（`.aiwriter/stats/`）は保存のたびに書き換わるので、点検は
 * 「未記録の変更」に数えない（5.5.13）。それで「未記録なし」と判断して
 * 合わせに進むと、合わせる側（`foldDivergence`）は統計も数えて
 * 「合わせる前の自動保存」を記録し、送っていた。作者が何も押していないのに
 * 作者の名前で記録が1つ増えて GitHub へ出ていく。
 */
describe("開いたときの点検：統計だけが変わった置き場", { timeout: 120_000 }, () => {
  test("合わせる前の自動保存を記録せずに合わせて送り、統計の変更は未記録のまま残す", async () => {
    // 統計のファイルは既に記録されている（端末ごとに1つ）
    write(root, "短編/.aiwriter/stats/pc.json", '{"days":[]}\n');
    git(root, "add", "-A");
    git(root, "commit", "-qm", "統計");
    git(root, "push", "-q", "origin", "main");

    pushFromOtherMachine("短編/本文/第2話.txt", "別のPCで書いた話\n");
    // こちらでも書いて記録した（送ってはいない）
    write(root, "短編/本文/第1話.txt", "いち\nに\nこちら\nし\nご\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "こちらで書いた");
    // 保存のたびに書き換わる統計（未記録）
    write(root, "短編/.aiwriter/stats/pc.json", '{"days":[{"date":"2026-09-25","net":120}]}\n');

    await runStartupHandoff(deps());

    const subjects = git(root, "log", "--format=%s").split("\n");
    expect(subjects.some((subject) => subject.includes("合わせる前の自動保存"))).toBe(false);
    // 合わせて送り終えている
    expect(read("短編/本文/第2話.txt")).toBe("別のPCで書いた話\n");
    expect(read("短編/本文/第1話.txt")).toBe("いち\nに\nこちら\nし\nご\n");
    expect(remoteHead()).toBe(git(root, "rev-parse", "HEAD").trim());
    // 統計は書き換えたまま、記録されずに残っている（次に作者が記録するとき一緒に入る）
    expect(read("短編/.aiwriter/stats/pc.json")).toContain("2026-09-25");
    expect(git(root, "status", "--porcelain").trim()).toContain(".aiwriter/stats/pc.json");
    expect(walkCalls).toEqual([]);
  });

  test("合わせてみてぶつかり、元へ戻したときも、統計の書き換えは消えない", async () => {
    // 記録せずに合わせるようになったので、`merge --abort` が未記録の統計を
    // 巻き込んで消さないことを確かめておく
    write(root, "短編/.aiwriter/stats/pc.json", '{"days":[]}\n');
    git(root, "add", "-A");
    git(root, "commit", "-qm", "統計");
    git(root, "push", "-q", "origin", "main");

    pushFromOtherMachine("短編/本文/第1話.txt", "いち\nに\nむこう\nし\nご\n");
    renameHere(
      "短編/本文/第1話.txt",
      "短編/本文/第一話.txt",
      "いち\nに\nこちら\nし\nご\n"
    );
    write(root, "短編/.aiwriter/stats/pc.json", '{"days":[{"date":"2026-09-25","net":120}]}\n');
    const before = git(root, "rev-parse", "HEAD").trim();

    await runStartupHandoff(deps());

    expect(git(root, "rev-parse", "HEAD").trim()).toBe(before);
    expect(fs.existsSync(nodePath.join(root, ".git", "MERGE_HEAD"))).toBe(false);
    expect(read("短編/.aiwriter/stats/pc.json")).toContain("2026-09-25");
    expect(read("短編/本文/第一話.txt")).toBe("いち\nに\nこちら\nし\nご\n");
    expect(walkCalls).toEqual([]);
  });
});

/**
 * 「重なり」を、自動で片づかないものだけに絞る（作者の裁定、2026-10-01 案1）。
 *
 * これまでは両方で変わったファイルの**名前が1つでも重なると**止めて訊いていた。
 * 書き足すだけの記録や、規則で決まる設定資料でも、開いた瞬間に止まっていた。
 */
describe("開いたときの点検：自動で片づくものだけが重なる", { timeout: 120_000 }, () => {
  /** この端末で書いて記録し、GitHub役へも送る（両方の共通の祖先にする） */
  function baseHere(file: string, body: string): void {
    write(root, file, body);
    git(root, "add", "-A");
    git(root, "commit", "-qm", "共通の祖先");
    git(root, "push", "-q", "origin", "main");
  }

  /** この端末で書いて記録する（送らない） */
  function commitHere(file: string, body: string): void {
    write(root, file, body);
    git(root, "add", "-A");
    git(root, "commit", "-qm", "こちらで書いた");
  }

  const 履歴 = "短編/.aiwriter/history/edits.jsonl";

  test("書き足すだけの記録が両方で増えても、訊かずに両方の行を残して送る", async () => {
    baseHere(履歴, '{"id":"a"}\n');
    pushFromOtherMachine(履歴, '{"id":"a"}\n{"id":"むこう"}\n');
    commitHere(履歴, '{"id":"a"}\n{"id":"こちら"}\n');

    await runStartupHandoff(deps());

    expect(walkCalls).toEqual([]);
    const lines = read(履歴);
    expect(lines).toContain("むこう");
    expect(lines).toContain("こちら");
    expect(remoteHead()).toBe(git(root, "rev-parse", "HEAD").trim());
    expect(notices[notices.length - 1]?.message).toContain("合わせて送信 1か所");
  });

  const 人物ファイル = "短編/設定/characters/char_001_太志.json";
  function 人物(input: { summary?: string; authorNotes?: string; updatedAt: string }): string {
    return (
      JSON.stringify(
        {
          schemaVersion: "0.1",
          id: "char_001",
          name: "太志",
          summary: input.summary ?? "もとの紹介",
          authorNotes: input.authorNotes ?? "",
          autoGenerated: true,
          updatedAt: input.updatedAt,
        },
        null,
        2
      ) + "\n"
    );
  }

  test("同じ設定資料の別々の項目が変わっただけなら、訊かずに両方を合わせて送る", async () => {
    baseHere(人物ファイル, 人物({ updatedAt: "2026-09-01T00:00:00.000Z" }));
    pushFromOtherMachine(
      人物ファイル,
      人物({ summary: "むこうの紹介", updatedAt: "2026-09-05T00:00:00.000Z" })
    );
    commitHere(
      人物ファイル,
      人物({ authorNotes: "こちらのメモ", updatedAt: "2026-09-03T00:00:00.000Z" })
    );

    await runStartupHandoff(deps());

    expect(walkCalls).toEqual([]);
    const merged = JSON.parse(read(人物ファイル)) as Record<string, unknown>;
    expect(merged.summary).toBe("むこうの紹介");
    expect(merged.authorNotes).toBe("こちらのメモ");
    expect(remoteHead()).toBe(git(root, "rev-parse", "HEAD").trim());
    expect(git(root, "status", "--porcelain").trim()).toBe("");
  });

  test("同じ設定資料の作者メモを両方で変えたら、合わせずに止めて訊く", async () => {
    baseHere(人物ファイル, 人物({ updatedAt: "2026-09-01T00:00:00.000Z" }));
    pushFromOtherMachine(
      人物ファイル,
      人物({ authorNotes: "むこうのメモ", updatedAt: "2026-09-05T00:00:00.000Z" })
    );
    commitHere(
      人物ファイル,
      人物({ authorNotes: "こちらのメモ", updatedAt: "2026-09-03T00:00:00.000Z" })
    );
    const before = git(root, "rev-parse", "HEAD").trim();

    await runStartupHandoff(deps());

    expect(walkCalls).toEqual([]);
    expect(git(root, "rev-parse", "HEAD").trim()).toBe(before);
    expect(fs.existsSync(nodePath.join(root, ".git", "MERGE_HEAD"))).toBe(false);
    const last = notices[notices.length - 1];
    expect(last?.message).toContain("同じ原稿の同じところが、両方で書き換えられています");
    expect(last?.buttons).toContain("どちらを残すか選ぶ");
  });

  test("本文が両方で変わったら、これまでどおり止めて訊く", async () => {
    pushFromOtherMachine("短編/本文/第1話.txt", "いち\nに\nさん\nし\nむこう\n");
    commitHere("短編/本文/第1話.txt", "こちら\nに\nさん\nし\nご\n");
    const before = git(root, "rev-parse", "HEAD").trim();

    await runStartupHandoff(deps());

    expect(git(root, "rev-parse", "HEAD").trim()).toBe(before);
    expect(walkCalls).toEqual([]);
    expect(notices[notices.length - 1]?.buttons).toContain("どちらを残すか選ぶ");
  });
});

describe("開いたときの点検：名前を変えても、ぶつからなければ合わせて送る", { timeout: 120_000 }, () => {
  test("向こうの直しを、名前を変えた先へ入れて送る", async () => {
    pushFromOtherMachine("短編/本文/第1話.txt", "いち\nに\nむこう\nし\nご\n");
    // こちらは名前を変えただけ（中身はそのまま）
    renameHere("短編/本文/第1話.txt", "短編/本文/第一話.txt");

    await runStartupHandoff(deps());

    expect(walkCalls).toEqual([]);
    expect(read("短編/本文/第一話.txt")).toBe("いち\nに\nむこう\nし\nご\n");
    // 送り終えている（GitHub役の先頭が、手元の先頭と同じ）
    expect(remoteHead()).toBe(git(root, "rev-parse", "HEAD").trim());
    expect(notices[notices.length - 1]?.message).toContain("合わせて送信 1か所");
  });
});

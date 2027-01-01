import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import * as os from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileSystemError, FileType, window, workspace } from "../support/vscodeStub";
import { runGit } from "../../../src/core/git";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 編集用リポジトリの立ち直り（レビュー指摘 B1・B2・B9、2026-10-28）。
 *
 * **本物の git で走らせる。** 「断られたあとに分かれたまま止まる」「上流が無いと取り寄せで
 * 止まる」は、git の状態そのものの問題で、作り物の実行口では確かめにならない。
 */

const {
  prepareEditingFolder,
  reconcileDiverged,
  pushWasRejected,
  verifyKnownDestination,
  cloneWithCredential,
  importEditorProposalsQuietly,
  rememberRegisteredWorks,
  sendToEditor,
} = await import("../../../src/features/shareWithEditor");
const { publishLedger } = await import("../../../src/features/finishReview");

const PROPOSALS = nodePath.join(".aiwriter", "proposals", "proposals.jsonl");
const LOCKS = nodePath.join(".aiwriter", "locks", "locks.jsonl");

const git = async (cwd: string, ...args: string[]) => {
  const result = await runGit(args, cwd, 60_000);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} が失敗: ${result.stderr}`);
  }
  return result.stdout.trim();
};

// **本物の git を何度も起こすので、時間の上限を延ばす**（gitPathArgs.test.ts と同じ）。
// GitHub の CI（windows-latest）では git を起こすのが遅く、既定の5秒（準備は10秒）を
// 越えて4件が落ちた（2026-10-30、0.115.2 の CI）
const REAL_GIT_TIMEOUT_MS = 60_000;

describe("編集用リポジトリの立ち直り", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  let base = "";
  let remote = "";

  const put = async (dir: string, relative: string, text: string) => {
    const target = nodePath.join(dir, relative);
    await fsp.mkdir(nodePath.dirname(target), { recursive: true });
    await fsp.writeFile(target, text, "utf8");
  };
  const read = (dir: string, relative: string) =>
    fsp.readFile(nodePath.join(dir, relative), "utf8");
  const lines = async (dir: string, relative: string) =>
    (await read(dir, relative)).split("\n").filter((line) => line.trim().length > 0);

  /** remote から clone して、記録する人の名前を設定する */
  const cloneInto = async (name: string): Promise<string> => {
    const dir = nodePath.join(base, name);
    await git(base, "clone", remote, dir);
    await git(dir, "config", "user.email", "t@example.com");
    await git(dir, "config", "user.name", name);
    return dir;
  };
  const commitAll = async (dir: string, message: string) => {
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", message);
  };

  beforeEach(async () => {
    base = await fsp.mkdtemp(nodePath.join(os.tmpdir(), "novelai-recover-"));
    remote = nodePath.join(base, "remote.git");
    await git(base, "init", "--bare", "-b", "main", remote);
    // 最初の1件（空の remote では clone した枝に上流が付かないので、先に1件置く）
    const seed = nodePath.join(base, "seed");
    await git(base, "clone", remote, seed);
    await git(seed, "config", "user.email", "t@example.com");
    await git(seed, "config", "user.name", "seed");
    await git(seed, "checkout", "-b", "main");
    await put(seed, "本文/001.txt", "はじまり");
    await commitAll(seed, "最初");
    await git(seed, "push", "-u", "origin", "main");

    workspace.fs = {
      createDirectory: async (uri: { fsPath: string }) => {
        await fsp.mkdir(uri.fsPath, { recursive: true });
      },
      stat: async (uri: { fsPath: string }) => {
        const stat = await fsp.stat(uri.fsPath);
        return {
          type: stat.isDirectory() ? FileType.Directory : FileType.File,
          size: stat.size,
        };
      },
      readFile: async (uri: { fsPath: string }) =>
        new Uint8Array(
          await fsp.readFile(uri.fsPath).catch((error: NodeJS.ErrnoException) => {
            // 本物の VS Code と同じ形で「無い」を返す
            throw error.code === "ENOENT" ? new FileSystemError(uri.fsPath, "FileNotFound") : error;
          })
        ),
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        await fsp.mkdir(nodePath.dirname(uri.fsPath), { recursive: true });
        await fsp.writeFile(uri.fsPath, bytes);
      },
      rename: async (from: { fsPath: string }, to: { fsPath: string }) => {
        await fsp.rename(from.fsPath, to.fsPath);
      },
      readDirectory: async (uri: { fsPath: string }) => {
        const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true });
        return entries.map((entry) => [
          entry.name,
          entry.isDirectory() ? FileType.Directory : FileType.File,
        ]);
      },
      copy: async (from: { fsPath: string }, to: { fsPath: string }) => {
        await fsp.cp(from.fsPath, to.fsPath, { recursive: true });
      },
      delete: async (uri: { fsPath: string }, options?: { recursive?: boolean }) => {
        await fsp.rm(uri.fsPath, { recursive: options?.recursive ?? false, force: true });
      },
    } as unknown as typeof workspace.fs;
    Object.assign(window, {
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    });
  }, REAL_GIT_TIMEOUT_MS);

  afterEach(async () => {
    workspace.fs = {} as typeof workspace.fs;
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }, REAL_GIT_TIMEOUT_MS);

  test("B1：上流がまだ無い（初回の送信が止まった）フォルダーは、取り寄せで止まらない", async () => {
    // 送り先は登録してあるが、一度も push していない
    const stuck = nodePath.join(base, "stuck");
    await git(base, "init", "-b", "main", stuck);
    await git(stuck, "config", "user.email", "t@example.com");
    await git(stuck, "config", "user.name", "stuck");
    await put(stuck, "本文/001.txt", "あ");
    await commitAll(stuck, "記録");
    await git(stuck, "remote", "add", "origin", remote);

    const result = await prepareEditingFolder(stuck, runGit);

    // 失敗として返さない（push -u に任せる）
    expect(result).toBeUndefined();
  });

  test("B2：分かれていても、両方の台帳の行を残したまま相手の最新に合わせられる", async () => {
    const author = await cloneInto("author");
    const editor = await cloneInto("editor");

    // 編集部が先に提案と鍵を送った
    await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
    await put(editor, LOCKS, '{"kind":"acquire","file":"本文/001.txt","holderKind":"editor","time":"2026-10-28T10:00:00.000Z"}\n');
    await commitAll(editor, "編集部の提案");
    await git(editor, "push");

    // 作者の側にも、送っていない記録がある（別の提案の採否と、本文の書き換え）
    await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n');
    await put(author, "本文/001.txt", "作者が書き換えた");
    await commitAll(author, "作者の採否");

    expect(await pushWasRejected(author, runGit)).toBe(true);

    const prepared = await prepareEditingFolder(author, runGit);
    expect(prepared).toBeUndefined();

    // 台帳は両方の行がある。本文は相手の側（作者の側は写し直す）
    const proposals = await lines(author, PROPOSALS);
    expect(proposals).toContain('{"kind":"proposal","id":"e1"}');
    expect(proposals).toContain('{"kind":"decision","proposalId":"a1"}');
    expect((await lines(author, LOCKS)).length).toBe(1);
    expect(await read(author, "本文/001.txt")).toBe("はじまり");
    // 送っていなかった書き換えは控えに残り、次の記録には入らない
    const home = nodePath.join(author, ".novelai-recovery");
    const [place] = await fsp.readdir(home);
    expect(await read(nodePath.join(home, place), "本文/001.txt")).toBe("作者が書き換えた");

    // 記録してもう一度送れる
    await commitAll(author, "合わせ直し");
    await git(author, "push");
    const shared = await git(base, "--git-dir", remote, "show", "main:.aiwriter/proposals/proposals.jsonl");
    expect(shared).toContain('"id":"e1"');
    expect(shared).toContain('"proposalId":"a1"');
    expect(await git(base, "--git-dir", remote, "ls-tree", "-r", "--name-only", "main")).not.toContain("novelai-recovery");
  });

  test("B2：作者の .gitignore が除外を打ち消す書き方でも、控えは GitHub へ送られない", async () => {
    const author = await cloneInto("author");
    const editor = await cloneInto("editor");
    // 「全部外して、要る物だけ戻す」書き方。この機械だけの除外（info/exclude）より強い
    await put(author, ".gitignore", "*\n!*/\n!*.txt\n!*.jsonl\n!.gitignore\n");
    await commitAll(author, "外す物");
    await git(author, "push");
    await git(editor, "pull");
    await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
    await commitAll(editor, "編集部の提案");
    await git(editor, "push");
    await put(author, "本文/001.txt", "作者が書き換えた");
    await commitAll(author, "作者の記録");

    const result = await reconcileDiverged(author, runGit);

    if (!result.ok || !result.kept) throw new Error("控えが無い");
    expect(await read(result.kept.place, "本文/001.txt")).toBe("作者が書き換えた");
    await put(author, "本文/002.txt", "次の話");
    await commitAll(author, "次の記録");
    await git(author, "push");
    expect(await git(base, "--git-dir", remote, "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "main"))
      .toBe(".aiwriter/proposals/proposals.jsonl\n.gitignore\n本文/001.txt\n本文/002.txt");
  });

  test("B2：作品の側に同じ名前のフォルダーがあっても、控えへ写して進む", async () => {
    const author = await cloneInto("author");
    const editor = await cloneInto("editor");
    await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
    await commitAll(editor, "編集部の提案");
    await git(editor, "push");
    await put(author, "資料", "写しではファイル");
    await commitAll(author, "作者の記録");
    const source = nodePath.join(base, "source");
    await put(source, "資料/地図.txt", "作品ではフォルダー");

    const result = await reconcileDiverged(author, runGit, { source });

    if (!result.ok || !result.kept) throw new Error(result.ok ? "控えが無い" : result.detail);
    expect(await read(result.kept.place, "資料")).toBe("写しではファイル");
  });

  test("B2：reconcileDiverged を直に呼んでも、未記録の台帳の行まで残る", async () => {
    const author = await cloneInto("author");
    const editor = await cloneInto("editor");
    await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
    await commitAll(editor, "編集部");
    await git(editor, "push");
    // 作者の台帳は未記録のまま
    await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n');
    await put(author, "本文/002.txt", "要らない新規");
    await commitAll(author, "作者の記録");
    await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n{"kind":"decision","proposalId":"a2"}\n');

    const result = await reconcileDiverged(author, runGit);

    expect(result.ok).toBe(true);
    const proposals = await lines(author, PROPOSALS);
    expect(proposals).toEqual(
      expect.arrayContaining([
        '{"kind":"proposal","id":"e1"}',
        '{"kind":"decision","proposalId":"a1"}',
        '{"kind":"decision","proposalId":"a2"}',
      ])
    );
  });

  test("B2（編集部の側）：返す送信が断られたら、台帳を混ぜて記録し直して送る", async () => {
    const author = await cloneInto("author");
    const editor = await cloneInto("editor");
    const editorWork: WorkEntry = {
      id: "w",
      title: "氷の街",
      folderPath: editor,
      registeredAt: "2026-10-28T00:00:00.000Z",
    };

    // 作者が先に採否を送り返した（本文も変わっている）
    await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n');
    await put(author, "本文/001.txt", "作者の新しい版");
    await commitAll(author, "作者");
    await git(author, "push");

    // 編集部は自分の台帳を足している（まだ送っていない）
    await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
    await put(editor, LOCKS, '{"kind":"release","file":"本文/001.txt","holderKind":"editor","time":"2026-10-28T12:00:00.000Z"}\n');

    const failure = await publishLedger(editorWork, "校閲終了・返却", runGit);

    expect(failure).toBeUndefined();
    const shared = await git(base, "--git-dir", remote, "show", "main:.aiwriter/proposals/proposals.jsonl");
    expect(shared).toContain('"proposalId":"a1"');
    expect(shared).toContain('"id":"e1"');
    const sharedLocks = await git(base, "--git-dir", remote, "show", "main:.aiwriter/locks/locks.jsonl");
    expect(sharedLocks).toContain('"kind":"release"');
    // 本文は相手の側（作者の新しい版）のまま。編集部は本文を書かない
    expect(await git(base, "--git-dir", remote, "show", "main:本文/001.txt")).toBe(
      "作者の新しい版"
    );
  });

  /**
   * 編集用フォルダーを VS Code で開いて直に書いた物は、写し直し（本文と設定をまるごと置き換える）で消えていた
   * （2026-12-26）。合わせ直し（reset）の前だけ控えていて、分かれていないときは何も残さなかった
   */
  describe("編集用フォルダーに直に書いた物は、写し直す前に控える", () => {
    const EPISODE = "本文/001.txt";
    const NEW_EPISODE = "本文/書き足した話.txt";
    let folder = "";
    let source = "";
    let work: WorkEntry;

    beforeEach(async () => {
      folder = await cloneInto("editing");
      source = nodePath.join(base, "source");
      await put(source, EPISODE, "はじまり");
      await put(source, "設定/characters/char_001.json", "{}\n");
      await put(source, ".gitignore", "*.memo\n");
      work = { id: "w", title: "氷の街", folderPath: source, registeredAt: "2026-10-28T00:00:00.000Z" };
      expect(await send()).toMatchObject({ ok: true, outcome: "pushed" });
      expect(notices()).toEqual([]);
    }, REAL_GIT_TIMEOUT_MS);

    const url = "https://github.com/me/x-editing.git";
    /** 送り先の名前だけ GitHub に見せる（覚えている送り先と同じなら、非公開かを訊きに行かない）。送る先は手元の置き場 */
    const send = (run = runGit) =>
      sendToEditor(work, folder, {
        run: async (args, ...rest) =>
          args[0] === "remote" && args[1] === "get-url" ? { code: 0, stdout: `${url}\n`, stderr: "" } : run(args, ...rest),
        site: { remoteUrl: url },
        allowCreate: false,
      });
    const notices = (): string[] =>
      vi.mocked(window.showInformationMessage).mock.calls.map((call) => String(call[0])).filter((one) => one.includes("バックアップの保存先："));
    /** 控えの1回分ずつの、中のファイルと中身 */
    const kept = async (home = nodePath.join(folder, ".novelai-recovery")): Promise<Record<string, string>[]> => {
      const rounds = (await fsp.readdir(home).catch(() => [] as string[])).sort();
      return Promise.all(
        rounds.map(async (round) => {
          const files = await fsp.readdir(nodePath.join(home, round), { recursive: true, withFileTypes: true });
          const inside = files.filter((one) => one.isFile()).map((one) => nodePath.relative(nodePath.join(home, round), nodePath.join(one.parentPath, one.name)).replace(/\\/g, "/"));
          return Object.fromEntries(await Promise.all(inside.sort().map(async (one) => [one, await read(nodePath.join(home, round), one)])));
        })
      );
    };
    /** 記録だけが断られる git（送信まで届かず、写したままの話が残る） */
    const refusingCommit: typeof runGit = async (args, ...rest) =>
      args[0] === "commit" ? { code: 1, stdout: "", stderr: "error: 記録できない" } : runGit(args, ...rest);

    test("書き足した話・直した話・同期から外した物を控えに残し、終わりに場所を1回言う。控えは送らない", async () => {
      await put(folder, NEW_EPISODE, "編集用フォルダーにだけ在る話");
      await put(folder, EPISODE, "編集用フォルダーで直した");
      await put(folder, "本文/走り書き.memo", "同期から外した覚え書き");
      await put(folder, "本文/Thumbs.db", "OS が作り直す物");
      await put(source, EPISODE, "作品の側の新しい版");

      expect(await send()).toMatchObject({ ok: true, outcome: "pushed" });

      expect(await read(folder, EPISODE)).toBe("作品の側の新しい版");
      expect(await kept()).toEqual([
        { [EPISODE]: "編集用フォルダーで直した", [NEW_EPISODE]: "編集用フォルダーにだけ在る話", "本文/走り書き.memo": "同期から外した覚え書き" },
      ]);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toContain("3件");
      expect(notices()[0]).toContain(nodePath.join(folder, ".novelai-recovery"));
      expect(await git(folder, "ls-tree", "-r", "--name-only", "-z", "HEAD")).not.toContain("recovery");
    });

    test("ふつうに何度渡しても、控えも知らせも増えない（同期から外した物を作品で直したときも）", async () => {
      await put(source, "設定/下書き.memo", "一");
      for (const text of ["二", "三", "四"]) {
        expect(await send()).toMatchObject({ ok: true });
        await put(source, EPISODE, `作品で直した${text}`);
        await put(source, `本文/${text}.txt`, text);
        await put(source, "設定/下書き.memo", text);
      }
      await fsp.rm(nodePath.join(source, "本文/二.txt"));
      expect(await send()).toMatchObject({ ok: true });
      expect(await read(folder, "設定/下書き.memo")).toBe("四");
      expect(await kept()).toEqual([]);
      expect(notices()).toEqual([]);
      expect(await git(folder, "status", "--porcelain")).toBe("");
    });

    test("記録できずに写したままの話は、作品が進んでいても控えない。そこへ直に書いた分だけを控える", async () => {
      await put(source, EPISODE, "作品で直した一");
      await put(source, NEW_EPISODE, "新しい話の一");
      expect((await send(refusingCommit)).ok).toBe(false);
      await put(source, EPISODE, "作品で直した二");
      expect((await send(refusingCommit)).ok).toBe(false);
      expect(await kept()).toEqual([]);

      await put(folder, NEW_EPISODE, "新しい話の一に、直に書き足した");
      await put(source, EPISODE, "作品で直した三");
      expect((await send(refusingCommit)).ok).toBe(false);
      expect(await kept()).toEqual([{ [NEW_EPISODE]: "新しい話の一に、直に書き足した" }]);
      expect(await send()).toMatchObject({ ok: true, outcome: "pushed" });
      expect(await kept()).toHaveLength(1);
      expect(notices()).toHaveLength(1);
    });

    test("控えを作れなければ、写さずに止める", async () => {
      await put(folder, NEW_EPISODE, "編集用フォルダーにだけ在る話");
      await put(folder, ".novelai-recovery", "同じ名前のファイルがあって、控えの置き場を作れない");
      const before = await git(folder, "rev-parse", "HEAD");

      const result = await send();

      expect(result).toMatchObject({ ok: false, stopped: true });
      expect(result.detail).toContain("編集者へは渡していません");
      expect(await read(folder, NEW_EPISODE)).toBe("編集用フォルダーにだけ在る話");
      expect(await git(folder, "rev-parse", "HEAD")).toBe(before);
      expect(notices()).toEqual([]);
    });

    test("控えたあとの写しが止まって押し直しても、同じ物をもう1つ控えない", async () => {
      await put(folder, NEW_EPISODE, "編集用フォルダーにだけ在る話");
      const remove = workspace.fs.delete;
      workspace.fs.delete = (async () => {
        throw new Error("ほかのアプリが使っています");
      }) as never;
      expect((await send()).ok).toBe(false);
      expect((await send()).ok).toBe(false);
      workspace.fs.delete = remove;
      expect(await send()).toMatchObject({ ok: true });
      expect(await kept()).toEqual([{ [NEW_EPISODE]: "編集用フォルダーにだけ在る話" }]);
    });

    test("`.git` が欠けたフォルダーでも、直に書いた話を控えてから写す。用意できなければ写さない", async () => {
      await fsp.rm(nodePath.join(folder, ".git"), { recursive: true, force: true });
      await put(folder, NEW_EPISODE, "編集用フォルダーにだけ在る話");
      const noInit: typeof runGit = async (args, ...rest) =>
        args[0] === "init" ? { code: 1, stdout: "", stderr: "fatal: 用意できない" } : runGit(args, ...rest);
      expect(await send(noInit)).toMatchObject({ ok: false, stopped: true });
      expect(await read(folder, NEW_EPISODE)).toBe("編集用フォルダーにだけ在る話");
      expect(await kept()).toEqual([]);

      await send();
      expect(await kept()).toEqual([{ [NEW_EPISODE]: "編集用フォルダーにだけ在る話" }]);
      expect(notices()).toHaveLength(1);
      expect(await git(folder, "status", "--porcelain", "--untracked-files=all")).not.toContain("novelai-recovery");
    });

    test("初めて渡すときに git の用意だけができなくても、次に渡すとき、直に書いた話を控える", async () => {
      folder = nodePath.join(base, "first");
      const noInit: typeof runGit = async (args, ...rest) =>
        args[0] === "init" ? { code: 1, stdout: "", stderr: "fatal: 用意できない" } : runGit(args, ...rest);
      expect((await send(noInit)).ok).toBe(false);
      expect(await read(folder, EPISODE)).toBe("はじまり");
      await put(folder, NEW_EPISODE, "編集用フォルダーにだけ在る話");
      await send();
      expect(await kept()).toEqual([{ [NEW_EPISODE]: "編集用フォルダーにだけ在る話" }]);
    });

    test("フォルダーとファイルが入れ替わっていても、消える物を控える", async () => {
      await fsp.rm(nodePath.join(folder, "本文"), { recursive: true });
      await put(folder, "本文", "フォルダーと同じ名前のファイルに書いた");
      await fsp.rm(nodePath.join(folder, ".gitignore"));
      await put(folder, ".gitignore/覚え書き.txt", "ファイルと同じ名前のフォルダーに書いた");
      await send();
      expect(await kept()).toEqual([
        { 本文: "フォルダーと同じ名前のファイルに書いた", ".gitignore/覚え書き.txt": "ファイルと同じ名前のフォルダーに書いた" },
      ]);
    });

    test("途中のフォルダーがファイルに替わった道を「フォルダーではない」と返す機械（Mac）でも、消える物を控える", async () => {
      const { readFile, stat } = workspace.fs;
      const likeMac = <T>(real: (uri: never) => PromiseLike<T>) =>
        async (uri: { fsPath: string }): Promise<T> => {
          try {
            return await real(uri as never);
          } catch (error) {
            const parent = await fsp.stat(nodePath.dirname(uri.fsPath)).catch(() => undefined);
            throw parent?.isFile() ? new FileSystemError(uri.fsPath, "FileNotADirectory") : error;
          }
        };
      Object.assign(workspace.fs, { readFile: likeMac(readFile as never), stat: likeMac(stat as never) });
      await fsp.rm(nodePath.join(folder, "本文"), { recursive: true });
      await put(folder, "本文", "フォルダーと同じ名前のファイルに書いた");
      await send();
      expect(await kept()).toEqual([{ 本文: "フォルダーと同じ名前のファイルに書いた" }]);
    });

    test("送っている間に、同期から外した資料を作品で直しても、控えは増えない", async () => {
      const memo = "設定/下書き.memo";
      await put(source, memo, "0");
      for (const n of ["1", "2", "3"]) {
        await put(source, EPISODE, `作品で直した${n}`);
        const editing: typeof runGit = async (args, ...rest) => {
          if (args[0] === "push") await put(source, memo, n);
          return runGit(args, ...rest);
        };
        expect(await send(editing)).toMatchObject({ ok: true, outcome: "pushed" });
        expect(await read(source, memo)).toBe(n);
      }
      expect(await kept()).toEqual([]);
      expect(notices()).toEqual([]);
    });

    test("編集者が校閲中で写し直さない話と、消さない場所の物は控えない", async () => {
      const lock = '{"kind":"acquire","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-12-24T10:00:00.000Z","note":""}\n';
      await put(folder, LOCKS, lock);
      await put(folder, EPISODE, "校閲中の話に直に書いた");
      await put(folder, "読んでください.txt", "直下に置いた物");
      expect(await send()).toMatchObject({ ok: true });
      expect(await read(folder, EPISODE)).toBe("校閲中の話に直に書いた");
      expect(await read(folder, "読んでください.txt")).toBe("直下に置いた物");
      expect(await kept()).toEqual([]);
    });
  });

  describe("B9：覚えている送り先と違う origin は、非公開と確かめるまで送らない", () => {
    const withOrigin = async (url: string): Promise<string> => {
      const dir = nodePath.join(base, "picked");
      await git(base, "init", "-b", "main", dir);
      await git(dir, "remote", "add", "origin", url);
      return dir;
    };

    test("覚えている送り先と同じなら、問い合わせない", async () => {
      const dir = await withOrigin("https://github.com/me/x-editing.git");
      const fetchImpl = vi.fn();
      const result = await verifyKnownDestination(
        dir,
        { remoteUrl: "https://github.com/ME/x-editing" },
        runGit,
        { fetchImpl: fetchImpl as unknown as typeof fetch, token: async () => "t", hasSession: async () => true }
      );
      expect(result).toBeUndefined();
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    test("違う送り先が非公開なら通る。公開なら止める", async () => {
      const dir = await withOrigin("https://github.com/me/other.git");
      const deps = (isPrivate: boolean) => ({
        fetchImpl: (async () =>
          new Response(JSON.stringify({ private: isPrivate }), { status: 200 })) as unknown as typeof fetch,
        token: async () => "t",
        hasSession: async () => true,
      });
      expect(await verifyKnownDestination(dir, {}, runGit, deps(true))).toBeUndefined();
      const refused = await verifyKnownDestination(dir, {}, runGit, deps(false));
      expect(refused?.ok).toBe(false);
      expect(refused?.detail).toContain("公開のリポジトリです");
    });

    test("確かめられない（鍵が無い・応答が読めない）なら止める", async () => {
      const dir = await withOrigin("https://github.com/me/other.git");
      const noToken = await verifyKnownDestination(dir, {}, runGit, {
        hasSession: async () => false,
        ghToken: async () => undefined,
      });
      expect(noToken?.ok).toBe(false);

      const broken = await verifyKnownDestination(dir, {}, runGit, {
        token: async () => "t",
        hasSession: async () => true,
        fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
      });
      expect(broken?.ok).toBe(false);
    });

    test("GitHub のリポジトリとして読めない送り先も止める", async () => {
      const dir = await withOrigin("https://example.com/not-github.git");
      const refused = await verifyKnownDestination(dir, {}, runGit, {
        token: async () => "t",
        hasSession: async () => true,
      });
      expect(refused?.ok).toBe(false);
      expect(refused?.detail).toContain("GitHub のリポジトリとして確認できません");
    });
  });

  describe("レビュー2回目の指摘", () => {
    const workIn = (folder: string): WorkEntry => ({
      id: `w_${nodePath.basename(folder)}`,
      title: nodePath.basename(folder),
      folderPath: folder,
      registeredAt: "2026-10-29T00:00:00.000Z",
    });

    test("1：取り寄せの宛先が既にあれば断り、中身を消さない", async () => {
      const existing = nodePath.join(base, "作者のフォルダー");
      await put(existing, "大事な原稿.txt", "消してはいけない");

      const result = await cloneWithCredential(
        undefined,
        nodePath.join(base, "存在しない.git"),
        existing
      );

      expect(result.ok).toBe(false);
      expect(await read(existing, "大事な原稿.txt")).toBe("消してはいけない");
    });

    test("1：自分で作る宛先なら、失敗したあとに途中のフォルダーが残らない", async () => {
      const fresh = nodePath.join(base, "編集部", "x-editing");
      const result = await cloneWithCredential(undefined, nodePath.join(base, "存在しない.git"), fresh);
      expect(result.ok).toBe(false);
      await expect(fsp.stat(fresh)).rejects.toThrow();
    });

    test("3：台帳以外の変更が残っていれば、reset せずに止める（編集部の側）", async () => {
      const editor = await cloneInto("editor");
      const author = await cloneInto("author");
      await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n');
      await commitAll(author, "作者");
      await git(author, "push");
      // 編集部の作業フォルダーに、台帳でない未記録の変更がある
      await put(editor, "本文/メモ.txt", "消えてはいけない書きかけ");
      await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');
      await commitAll(editor, "ledger");

      const result = await reconcileDiverged(editor, runGit, { ledgerOnly: true });

      expect(result.ok).toBe(false);
      // 戻し方を言う（「GitHubと同期」は詳細メニューから外した。2026-11-01）
      if (!result.ok) expect(result.detail).toContain("変更を破棄");
      expect(await read(editor, "本文/メモ.txt")).toBe("消えてはいけない書きかけ");
    });

    test("3：台帳以外に触れた「送れていない記録」があっても止める", async () => {
      const editor = await cloneInto("editor");
      const author = await cloneInto("author");
      await put(author, PROPOSALS, '{"kind":"decision","proposalId":"a1"}\n');
      await commitAll(author, "作者");
      await git(author, "push");
      await put(editor, "本文/001.txt", "編集部の送れていない記録");
      await commitAll(editor, "本文に触れた記録");

      const result = await reconcileDiverged(editor, runGit, { ledgerOnly: true });

      expect(result.ok).toBe(false);
      expect(await read(editor, "本文/001.txt")).toBe("編集部の送れていない記録");
    });

    test("3：publishLedger は、頭で本文などの未記録の変更を見つけたら何も送らない", async () => {
      const editor = await cloneInto("editor");
      await put(editor, "本文/001.txt", "書きかけ");
      await put(editor, PROPOSALS, '{"kind":"proposal","id":"e1"}\n');

      const failure = await publishLedger(workIn(editor), "テスト", runGit);

      expect(failure).toContain("未記録の変更");
      const log = await git(editor, "log", "--oneline", "origin/main..HEAD");
      expect(log).toBe("");
    });

    test("8：置き場が書庫そのもの（作品を含む）なら、reset を走らせない", async () => {
      // 書庫そのものがリポジトリで、作品フォルダーを含む。分かれている
      const library = await cloneInto("書庫");
      const editor = await cloneInto("editor");
      await put(editor, "本文/002.txt", "別の機械の書き込み");
      await commitAll(editor, "別の機械");
      await git(editor, "push");
      await put(library, "作品A/本文/001.txt", "作者が書いた未送信の原稿");
      await commitAll(library, "作者の原稿");

      const result = await reconcileDiverged(library, runGit, {
        registeredWorks: [workIn(nodePath.join(library, "作品A"))],
      });

      expect(result.ok).toBe(false);
      // 原稿は消えていない。HEAD も動いていない
      expect(await read(library, "作品A/本文/001.txt")).toBe("作者が書いた未送信の原稿");
      expect(await git(library, "log", "--oneline", "origin/main..HEAD")).not.toBe("");
    });

    test("8：作品の中の置き場にも走らせない", async () => {
      const inside = await cloneInto("作品A");
      const result = await reconcileDiverged(inside, runGit, {
        registeredWorks: [workIn(inside)],
      });
      expect(result.ok).toBe(false);
    });

    test("7：分かれたままの編集用フォルダーでも、取り込みは相手の最新の鍵を読む", async () => {
      const editingX = await cloneInto("editing");
      const editor = await cloneInto("editor");
      const workRoot = nodePath.join(base, "作品");
      await put(workRoot, nodePath.join(".aiwriter", "cache", "editing.json"), JSON.stringify({ folderPath: editingX }));
      const acquire =
        '{"kind":"acquire","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-10-29T10:00:00.000Z","note":""}';
      const release =
        '{"kind":"release","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-10-29T12:00:00.000Z","note":""}';

      // 作者の写しが送れていない（ahead）間に、編集部が鍵を取って解いて先に送った（behind）
      await put(editingX, LOCKS, `${acquire}\n`);
      await put(editingX, "本文/003.txt", "作者の写し");
      await commitAll(editingX, "作者の写し");
      await put(editor, LOCKS, `${acquire}\n${release}\n`);
      await commitAll(editor, "編集部");
      await git(editor, "push");

      rememberRegisteredWorks([workIn(workRoot)]);
      const result = await importEditorProposalsQuietly(workIn(workRoot), runGit);

      expect(result.status).toBe("done");
      const ledger = await read(workRoot, LOCKS);
      expect(ledger).toContain('"kind":"release"');
      rememberRegisteredWorks([]);
    });

    test("受け渡しを途中で止めて、写しに記録していない変更が残っていても、編集者の新しい鍵と提案を受け取る", async () => {
      const editingX = await cloneInto("editing");
      const editor = await cloneInto("editor");
      const workRoot = nodePath.join(base, "作品");
      await put(workRoot, nodePath.join(".aiwriter", "cache", "editing.json"), JSON.stringify({ folderPath: editingX }));
      const acquire =
        '{"kind":"acquire","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-12-24T10:00:00.000Z","note":""}';
      await put(editor, LOCKS, `${acquire}\n`);
      await commitAll(editor, "編集部");
      await git(editor, "push");
      // まとめて消えた形の窓で［消していない］を選んだあと。写しは作り直した形のまま、記録していない
      await put(editingX, "本文/003.txt", "作り直した写し");

      const result = await importEditorProposalsQuietly(workIn(workRoot), runGit);

      expect(result.status).toBe("done");
      expect(await read(workRoot, LOCKS)).toContain('"kind":"acquire"');
      // 写しの書きかけには触らない
      expect(await read(editingX, "本文/003.txt")).toBe("作り直した写し");
    });

    test("7：合わせ直せないとき（置き場が書庫を含む）も、上流の鍵を混ぜて読む", async () => {
      const editingX = await cloneInto("editing");
      const editor = await cloneInto("editor");
      const workRoot = nodePath.join(editingX, "作品");
      await fsp.mkdir(workRoot, { recursive: true });
      // 編集用フォルダーが、登録済みの作品を含んでいる（reset を走らせてはいけない形）
      await put(workRoot, nodePath.join(".aiwriter", "cache", "editing.json"), JSON.stringify({ folderPath: editingX }));
      const acquire =
        '{"kind":"acquire","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-10-29T10:00:00.000Z","note":""}';
      const release =
        '{"kind":"release","file":"本文/001.txt","holder":"編集部","holderKind":"editor","time":"2026-10-29T12:00:00.000Z","note":""}';
      await put(editingX, LOCKS, `${acquire}\n`);
      await put(editingX, "作品/原稿.txt", "作者の未送信の原稿");
      await commitAll(editingX, "作者");
      await put(editor, LOCKS, `${acquire}\n${release}\n`);
      await commitAll(editor, "編集部");
      await git(editor, "push");

      rememberRegisteredWorks([workIn(workRoot)]);
      await importEditorProposalsQuietly(workIn(workRoot), runGit);
      rememberRegisteredWorks([]);

      // reset は走っていない（原稿は残る）
      expect(await read(editingX, "作品/原稿.txt")).toBe("作者の未送信の原稿");
      // それでも上流の解除は読めている
      expect(await read(workRoot, LOCKS)).toContain('"kind":"release"');
    });
  });
});


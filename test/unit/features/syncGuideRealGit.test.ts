import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { readDivergenceConflicts } from "../../../src/core/divergenceScan";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import { describeConflictCounts } from "../../../src/core/gitSyncStatusText";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { prepareEditingFolder, reconcileDiverged, sendToEditor } from "../../../src/features/shareWithEditor";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  CHARACTER,
  EPISODE,
  LEDGER,
  OTHER_EPISODE,
  PLACE_SHAPES,
  character,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";
import { window, workspace } from "../support/vscodeStub";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 同期が止まったとき・訊くときの案内（設計書5.5.18・5.5.22）。**案内のとおりに操作して、本当に進むところまで見る。**
 */
const screen = useRealFilesAndScreen();
/** git が出す英語の文の頭。画面に出してはいけない */
const GIT_WORDS = /fatal:|error:|warning:|hint:/;

describe.each(PLACE_SHAPES)("同期の案内（%s・本物の git）", { timeout: 180_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 180_000);

  const sync = (run: GitCommandRunner = runGit): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });
  const again = async (...picks: string[]): Promise<void> => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    screen.picks.push(...picks);
    await sync();
  };
  const isSent = (): void => {
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  };

  test("編集履歴が4MBを超えて重なっても、両方の行を残して送れる", async () => {
    const long = "あ".repeat(1000);
    // 2台とも4MBを超えている（分かれる前から大きい）
    const mine = Array.from({ length: 1600 }, (_, index) => `{"at":"h${index}","text":"${long}"}`).join("\n");
    two.sendFromThere({ [LEDGER]: `{"at":"0"}\n${mine}\n` });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [LEDGER]: `{"at":"0"}\n${mine}\n{"at":"there"}\n` });
    two.here.write(LEDGER, `{"at":"0"}\n${mine}\n{"at":"here"}\n`);
    await sync();
    expect(screen.text()).not.toContain("混ぜられませんでした");
    isSent();
    const text = two.here.read(LEDGER);
    expect(text).toContain('"there"');
    expect(text).toContain('"here"');
    expect(text).toContain('"h0"');
    expect(text).toContain('"h1599"');
  });

  test("全角の英字の大小だけを変えた話を送れて、もう1台でも話が消えない", async (context) => {
    const before = "本文/第3話Ａ.txt";
    const after = "本文/第3話ａ.txt";
    two.sendFromThere({ [before]: episode("三話の二行目") });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    // 名前の大小を分けるディスク（Linux）では起きない
    if (!two.here.exists(after)) return context.skip();
    fs.renameSync(nodePath.join(two.here.work, before), nodePath.join(two.here.work, after));
    two.here.write(after, episode("三話の直した二行目"));
    await sync();
    expect(screen.text()).not.toContain("残っている");
    isSent();
    const names = two.here.git("-c", "core.quotepath=false", "ls-files").split("\n");
    expect(names).toContain(two.inRepo(after));
    expect(names).not.toContain(two.inRepo(before));
    expect(two.here.read(after)).toBe(episode("三話の直した二行目"));

    // もう1台で受け取る。文が消えず、案内のとおりにすれば進む
    const there = two.works.map((work) => ({ ...work, folderPath: work.folderPath.replace(/here(?=$|[\\/])/, "there") }));
    const receive = async (...picks: string[]): Promise<void> => {
      screen.reset();
      screen.answers.push("同期する", "次へ");
      screen.picks.push(...picks);
      await syncAllWorks({
        registry: { list: () => there } as unknown as WorkRegistry,
        monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
        run: runGit,
      });
    };
    await receive();
    expect(two.there.read(before)).toBe(episode("三話の二行目"));
    expect(screen.text()).toContain("まったく別の名前");
    expect(screen.text()).toContain("「作品フォルダを開く」");
    expect(screen.buttons).not.toContain("どちらを残すか選ぶ");
    fs.renameSync(nodePath.join(two.there.work, before), nodePath.join(two.there.work, "本文/第3話手元.txt"));
    await receive("左");
    expect(two.there.git("status", "--porcelain").trim()).toBe("");
    expect(two.there.git("rev-parse", "HEAD")).toBe(two.there.git("rev-parse", "@{u}"));
    expect(two.there.read("本文/第3話手元.txt")).toBe(episode("三話の直した二行目"));
  });

  test("前のバージョンで2つの名前が両方記録に入っている作品も、文を失わずに同期でき、別の名前にすれば片づく", async (context) => {
    const [before, after] = ["本文/第3話Ａ.txt", "本文/第3話ａ.txt"];
    two.here.write(before, episode("三話の二行目"));
    if (!two.here.exists(after)) return context.skip();
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "三話");
    fs.renameSync(nodePath.join(two.here.work, before), nodePath.join(two.here.work, after));
    two.here.write(after, episode("三話の直した二行目"));
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "古いほうの名前も残った");
    two.here.git("push", "-q", "origin", "HEAD:main");
    two.there.git("pull", "-q");
    two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    await sync();
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
    expect(two.here.read(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(two.here.read(after)).toBe(episode("三話の直した二行目"));

    fs.renameSync(nodePath.join(two.here.work, after), nodePath.join(two.here.work, "本文/第3話改.txt"));
    await again();
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.read("本文/第3話改.txt")).toBe(episode("三話の直した二行目"));
    expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
    expect(two.here.git("-c", "core.quotepath=false", "ls-files")).not.toMatch(/第3話[Ａａ]/u);
  });

  test("古い名前を記録から外せなかったら、記録せずに止まり、押し直せば進む", async (context) => {
    const [before, after] = ["本文/第3話Ａ.txt", "本文/第3話ａ.txt"];
    two.here.write(before, episode("三話の二行目"));
    if (!two.here.exists(after)) return context.skip();
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "三話");
    fs.renameSync(nodePath.join(two.here.work, before), nodePath.join(two.here.work, after));
    const head = two.here.git("rev-parse", "HEAD");
    const { commitAll } = await import("../../../src/core/gitSetup");
    const stopped = await commitAll(two.here.work, "記録", async (args, ...rest) =>
      args[0] === "update-index" ? { code: 128, stdout: "", stderr: "fatal: だめ" } : runGit(args, ...rest)
    );
    expect(stopped).toMatchObject({ ok: false, stopped: true });
    expect(stopped.detail).not.toMatch(GIT_WORDS);
    expect(two.here.git("rev-parse", "HEAD")).toBe(head);
    expect(two.here.git("diff", "--cached", "--name-only")).toBe("");
    expect((await commitAll(two.here.work, "記録", runGit)).ok).toBe(true);
    const names = two.here.git("-c", "core.quotepath=false", "ls-files").split("\n");
    expect(names).toContain(two.inRepo(after));
    expect(names).not.toContain(two.inRepo(before));
  });

  test("core.longpaths が効いていれば、足せないわけを道の長さにしない", async (context) => {
    if (process.platform !== "win32") return context.skip();
    two.here.write(`資料/${"長い名前".repeat(20)}/${"もっと長い名前".repeat(18)}.txt`, "資料。\n");
    two.here.git("config", "core.longpaths", "true");
    const { commitAll } = await import("../../../src/core/gitSetup");
    const refused = await commitAll(two.here.work, "記録", async (args, ...rest) =>
      args[0] === "add" ? { code: 128, stdout: "", stderr: "fatal: だめ" } : runGit(args, ...rest)
    );
    expect(refused.ok).toBe(false);
    expect(refused.detail).not.toContain("長すぎ");
  });

  test("名前の大小を分ける機械で作った2つの話（中身が違う）は、記録のときに片方を外さない", async (context) => {
    const names = ["本文/番外Ａ.txt", "本文/番外ａ.txt"];
    names.forEach((name, index) => {
      fs.writeFileSync(nodePath.join(two.here.root, "写し.tmp"), episode(`番外${index}`));
      const id = two.here.git("hash-object", "-w", "写し.tmp").trim();
      two.here.git("update-index", "--add", "--cacheinfo", `100644,${id},${two.inRepo(name)}`);
    });
    fs.rmSync(nodePath.join(two.here.root, "写し.tmp"));
    two.here.git("commit", "-qm", "大小だけ違う2つの話");
    two.here.write(names[0], episode("番外0"));
    if (!two.here.exists(names[1])) return context.skip();
    two.here.write(EPISODE, episode("手元の直し"));
    const { commitAll } = await import("../../../src/core/gitSetup");
    expect((await commitAll(two.here.work, "記録", runGit, { acceptDeleted: "all" })).ok).toBe(true);
    const listed = two.here.git("-c", "core.quotepath=false", "ls-files");
    for (const name of names) expect(listed).toContain(two.inRepo(name));
  });

  test("道が長すぎて git に入らないファイルは、その名前と直し方を言い、直せば送れる", async (context) => {
    if (process.platform !== "win32") return context.skip();
    const folder = `資料/${"長い名前".repeat(20)}`;
    const long = `${folder}/${"もっと長い名前".repeat(18)}.txt`;
    two.here.write(long, "資料。\n");
    two.here.write(EPISODE, episode("手元の直し"));
    await sync();
    expect(screen.text()).not.toMatch(GIT_WORDS);
    expect(screen.text()).toContain("長すぎ");
    expect(two.here.read(EPISODE)).toBe(episode("手元の直し"));
    fs.renameSync(nodePath.join(two.here.work, long), nodePath.join(two.here.work, "短い名前.txt"));
    await again();
    isSent();
    expect(two.remoteText("短い名前.txt")).toBe("資料。\n");
  });

  test.each([
    ["控えのブランチを作れない", (args: string[]) => args[0] === "branch" && (args[1] ?? "").startsWith("backup/")],
    ["両方とも残した別ファイルを足せない", (args: string[]) => args[0] === "add" && args.some((one) => one.includes(".conflict-"))],
  ])("%s とき、git の英語の文を画面に出さない", async (_label, refuses) => {
    two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
    two.here.write(EPISODE, episode("手元の直し"));
    screen.picks.push("両方とも残す");
    let refused = 0;
    await sync(async (args, cwd, timeoutMs, options) => {
      if (!refuses(args)) return runGit(args, cwd, timeoutMs, options);
      refused++;
      return { code: 128, stdout: "", stderr: "fatal: cannot lock ref 'refs/heads/backup/x': Permission denied" };
    });
    expect(refused).toBe(1);
    expect(screen.text()).not.toMatch(GIT_WORDS);
    expect(screen.text()).toContain("まだ GitHub へは送信していません");
    expect(two.here.read(EPISODE)).toBe(episode("手元の直し"));
    screen.reset();
    screen.answers.push("同期する", "次へ");
    screen.picks.push("左");
    await sync();
    isSent();
  });

  /** 選ぶ窓が出ている間にすること */
  const whileChoosing = (act: () => void): void => {
    const show = window.showQuickPick as unknown as (...args: unknown[]) => Promise<unknown>;
    let done = false;
    window.showQuickPick = (async (...args: unknown[]) => {
      if (!done) act();
      done = true;
      return show(...args);
    }) as never;
  };

  test("残す文を選んでいる間にほかの話を保存したら、まだ記録していないと言い、もう一度押せば送れる", async () => {
    two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
    two.here.write(EPISODE, episode("手元の直し"));
    screen.picks.push("左");
    whileChoosing(() => two.here.write(OTHER_EPISODE, "選ぶ間に直した別の話。\n"));
    await sync();
    expect(screen.text()).toContain("第2話.txt");
    expect(screen.text()).toContain("まだ記録していません");
    expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
    await again();
    isSent();
    expect(two.remoteText(OTHER_EPISODE)).toBe("選ぶ間に直した別の話。\n");
  });

  test("残す文を選んでいる間に何も保存していなければ、記録していないとは言わない", async () => {
    two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
    two.here.write(EPISODE, episode("手元の直し"));
    screen.picks.push("左");
    whileChoosing(() => undefined);
    await sync();
    expect(screen.text()).not.toContain("まだ記録していません");
    isSent();
  });

  test("フォルダーを2台で半角の大小だけ違う名前に変えて止まったら、次にすることを言う", async (context) => {
    const stats = (folder: string): string => `${folder}/.aiwriter/stats/pc.json`;
    const body = (count: number): string => `{"schemaVersion":"0.1","days":{"2026-12-01":{"written":${count}}},"note":"${"字".repeat(200)}"}\n`;
    two.sendFromThere({ [stats("資料")]: body(1), "資料/覚え書き.txt": "覚え書き。\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    if (!fs.existsSync(two.here.work.toUpperCase())) return context.skip();
    two.there.git("mv", two.inRepo("資料"), two.inRepo("資料x"));
    two.there.write(stats("資料x"), body(2));
    two.there.git("add", "-A");
    two.there.git("commit", "-qm", "もう1台の名前");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("fetch", "-q");
    two.here.git("mv", two.inRepo("資料"), two.inRepo("資料X"));
    two.here.write(stats("資料X"), body(3));
    screen.picks.push("左");
    await sync();
    expect(screen.text()).toContain("このパソコンのほうを");
    expect(two.here.read("資料X/覚え書き.txt")).toBe("覚え書き。\n");
    // 案内のとおりに、まったく別の名前へ変えると進む
    fs.renameSync(nodePath.join(two.here.work, "資料X"), nodePath.join(two.here.work, "資料手元"));
    await again("左");
    isSent();
    expect(two.here.read("資料手元/覚え書き.txt")).toBe("覚え書き。\n");
  });

  test("はじめから別に作られた置き場どうしは、押し直させずに、そのわけと次にすることを言う", async () => {
    two.there.git("checkout", "-q", "--orphan", "別の始まり");
    two.there.git("commit", "-qm", "別に作った");
    two.there.git("push", "-q", "-f", "origin", "HEAD:main");
    two.here.write(EPISODE, episode("手元の直し"));
    await sync();
    expect(screen.text()).toContain("はじめから別に作られた");
    expect(screen.text()).not.toContain("もう一度お試しください");
    expect(two.here.read(EPISODE)).toBe(episode("手元の直し"));
    expect(two.here.git("branch", "--list", "backup/*").trim()).toBe("");
  });

  test("2台で別々の名前に変えた1組を、押す前の窓でも1件と数える", async () => {
    two.sendFromThere({ [EPISODE]: undefined, "本文/第1話_もう1台.txt": episode("もう1台の直し") });
    two.here.remove(EPISODE);
    two.here.write("本文/第1話_手元.txt", episode("手元の直し"));
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の名前");
    const counted = await readDivergenceConflicts(two.here.root, "origin/main", runGit);
    expect(describeConflictCounts(counted)).toContain("同じ箇所の衝突 1件");
    screen.picks.push("左");
    await sync();
    expect(screen.quickPicks).toHaveLength(1);
    expect(screen.text()).toContain("本文 1件）");
    isSent();
  });

  test("2つの話を互い違いの名前に変えても、押す前の件数は0にならず、訊く回数と合う", async () => {
    const [first, second] = ["甲", "乙"].map((which) => Array.from({ length: 12 }, (_, line) => `${which}の${line}行目、${which}の文。`).join("\n") + "\n");
    two.sendFromThere({ [EPISODE]: first, [OTHER_EPISODE]: second });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [EPISODE]: undefined, [OTHER_EPISODE]: undefined, "本文/d.txt": first, "本文/c.txt": second });
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    two.here.write("本文/c.txt", first);
    two.here.write("本文/d.txt", second);
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の名前");
    const counted = await readDivergenceConflicts(two.here.root, "origin/main", runGit);
    expect(describeConflictCounts(counted)).toContain("同じ箇所の衝突 2件");
    screen.picks.push("左", "左", "左", "左");
    await sync();
    expect(screen.quickPicks).toHaveLength(2);
  });

  test("1組でない衝突は、組の分だけを引いて数える", async () => {
    two.sendFromThere({
      [EPISODE]: undefined,
      "本文/第1話_もう1台.txt": episode("もう1台の直し"),
      [OTHER_EPISODE]: "もう1台の二話。\n",
    });
    two.here.remove(EPISODE);
    two.here.write("本文/第1話_手元.txt", episode("手元の直し"));
    two.here.write(OTHER_EPISODE, "手元の二話。\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の名前");
    const counted = await readDivergenceConflicts(two.here.root, "origin/main", runGit);
    expect(describeConflictCounts(counted)).toContain("同じ箇所の衝突 2件");
  });

  test("設定資料を選ぶ画面に、食い違った欄の名前を出す", async () => {
    const at = "2026-12-02T00:00:00.000Z";
    two.sendFromThere({ [CHARACTER]: character({ summary: "もとの紹介", authorNotes: "もう1台のメモ", updatedAt: at }) });
    two.here.write(CHARACTER, character({ summary: "もとの紹介", authorNotes: "手元のメモ", updatedAt: at }));
    two.here.git("commit", "-qam", "手元のメモ");
    screen.answers.push("同期する（1件ずつ選ぶ）");
    const placeholders: string[] = [];
    const show = window.showQuickPick as unknown as (items: unknown, options?: { placeHolder?: string }) => Promise<unknown>;
    window.showQuickPick = (async (items: unknown, options?: { placeHolder?: string }) => {
      placeholders.push(options?.placeHolder ?? "");
      return show(items, options);
    }) as never;
    screen.picks.push("左");
    await sync();
    expect(placeholders.join("\n")).toContain("作者メモ");
    expect(placeholders.join("\n")).not.toContain("authorNotes");
    expect(screen.text()).toContain("古い側のメモも失われます");
    isSent();
  });
});

describe("編集用フォルダーの合わせ直し（本物の git）", { timeout: 180_000 }, () => {
  const template = twoMachinesTemplate("作品が置き場");

  /** 控えに残った、渡した道のファイルの中身 */
  const saved = (two: TwoMachines, file: string): string[] => {
    const home = nodePath.join(two.here.root, ".novelai-recovery");
    if (!fs.existsSync(home)) return [];
    return fs.readdirSync(home).map((one) => nodePath.join(home, one, file)).filter((one) => fs.existsSync(one)).map((one) => fs.readFileSync(one, "utf8"));
  };

  test("reset で消える物を控えへ写してから合わせ直す（新しいファイル・add 済み・書きかけ・送っていない記録）", async () => {
    screen.reset();
    const two = template.copy();
    const files = { fresh: "本文/第9話.txt", staged: "本文/第10話.txt", unsent: "本文/第11話.txt" };
    two.sendFromThere({ [files.fresh]: "もう1台の九話。\n", [EPISODE]: episode("もう1台の直し") });
    two.here.write(files.unsent, "送っていない十一話。\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "送っていない");
    two.here.write(files.staged, "add 済みの十話。\n");
    two.here.git("add", "-A");
    two.here.write(files.fresh, "手元の九話。\n");
    two.here.write(EPISODE, episode("手元の書きかけ"));
    two.here.write(LEDGER, '{"at":"here"}\n');

    const result = await reconcileDiverged(two.here.root, runGit);

    expect(result).toMatchObject({ ok: true });
    expect(saved(two, files.fresh)).toEqual(["手元の九話。\n"]);
    expect(saved(two, files.staged)).toEqual(["add 済みの十話。\n"]);
    expect(saved(two, files.unsent)).toEqual(["送っていない十一話。\n"]);
    expect(saved(two, EPISODE)).toEqual([episode("手元の書きかけ")]);
    // 台帳は行を混ぜるので写さない。届いた物と同じ話も写さない
    expect(saved(two, LEDGER)).toEqual([]);
    expect(saved(two, OTHER_EPISODE)).toEqual([]);
    expect(two.here.read(files.fresh)).toBe("もう1台の九話。\n");
    expect(result.ok && result.kept).toMatchObject({ count: 4 });
    // 控えは次の送信に入らない
    two.here.git("add", "-A");
    expect(two.here.git("-c", "core.quotepath=false", "status", "--porcelain")).not.toContain("novelai-recovery");
    // もう消える物は無いので、2回目は写さない
    two.here.git("reset", "-q", "--hard");
    const again = await reconcileDiverged(two.here.root, runGit);
    expect(again).toEqual({ ok: true });
  });

  test("写しかけの残った編集用フォルダーでも、受け渡しが止まり続けない", async () => {
    screen.reset();
    const two = template.copy();
    two.sendFromThere({ "本文/第9話.txt": "もう1台の九話。\n" });
    two.here.write("本文/第9話.txt", "写しかけの九話。\n");
    const kept: string[] = [];
    expect(await prepareEditingFolder(two.here.root, runGit, [], { onKept: (one) => kept.push(one.place) })).toBeUndefined();
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(nodePath.join(kept[0], "本文/第9話.txt"), "utf8")).toBe("写しかけの九話。\n");
  });

  test("同期から外してある物とぶつかっても、控えへ写して進む。作品に同じ中身で在る物は写さない", async () => {
    screen.reset();
    const two = template.copy();
    fs.appendFileSync(nodePath.join(two.here.root, ".git/info/exclude"), "資料/\n");
    two.sendFromThere({ "資料/覚え.txt": "もう1台の覚え。\n", "本文/第9話.txt": "もう1台の九話。\n" });
    two.here.write("資料/覚え.txt", "手元の覚え。\n");
    two.here.write("本文/第9話.txt", "作品と同じ九話。\n");
    const source = nodePath.join(two.here.root, "..", "もとの作品");
    fs.mkdirSync(nodePath.join(source, "本文"), { recursive: true });
    fs.writeFileSync(nodePath.join(source, "本文/第9話.txt"), "作品と同じ九話。\n");
    const kept: number[] = [];
    expect(await prepareEditingFolder(two.here.root, runGit, [], { source, onKept: (one) => kept.push(one.count) })).toBeUndefined();
    expect(kept).toEqual([1]);
    expect(saved(two, "資料/覚え.txt")).toEqual(["手元の覚え。\n"]);
    expect(two.here.read("資料/覚え.txt")).toBe("もう1台の覚え。\n");
    fs.rmSync(source, { recursive: true });
  });

  test.each([
    ["写しにだけ在る物が無ければ、控えも知らせも作らない", false],
    ["写しにだけ在る話は控えに残り、知らせは1回。控えは送られない", true],
  ])("渡す途中で送信が断られても、合わせ直して送る：%s", async (_name, mine) => {
    screen.reset();
    const two = template.copy();
    const EXTRA = "メモ/写しにだけ.txt";
    // 作者の作品は、写し（置き場）とは別のフォルダー。写しより新しい話を持つ
    const source = nodePath.join(two.here.root, "..", "もとの作品");
    fs.cpSync(two.here.root, source, { recursive: true, filter: (one) => nodePath.basename(one) !== ".git" });
    fs.writeFileSync(nodePath.join(source, EPISODE), episode("作者の直し"));
    if (mine) two.here.write(EXTRA, "写しに直に書いた物。\n");
    const work = { ...two.work, folderPath: source };
    let refused = 0;
    Object.assign(workspace.fs, {
      // cpSync は使わない。Node 22 では、写す元の道に日本語があるとプロセスごと落ちる
      copy: async (from: { fsPath: string }, to: { fsPath: string }) =>
        fs.promises.cp(from.fsPath, to.fsPath, { recursive: true }),
    });
    // 送り先の名前だけを GitHub の物に見せる。送るのは一時フォルダーの置き場
    const remoteUrl = "https://github.com/example/example-editing.git";
    const run: GitCommandRunner = async (args, ...rest) => {
      if (args[0] === "remote" && args[1] === "get-url") return { code: 0, stdout: `${remoteUrl}\n`, stderr: "" };
      if (args[0] === "push" && refused++ === 0) {
        two.sendFromThere({ [EPISODE]: episode("編集者の側"), [EXTRA]: "届いた物。\n", [LEDGER]: '{"at":"there"}\n' });
      }
      return runGit(args, ...rest);
    };
    const result = await sendToEditor(work, two.here.root, { run, works: [work], site: { remoteUrl }, allowCreate: false });

    expect(result.ok ? "" : result.detail).toBe("");
    expect(refused).toBe(2);
    expect(two.remoteText(EPISODE)).toBe(episode("作者の直し"));
    expect(two.here.git("ls-tree", "-r", "--name-only", "origin/main")).not.toContain("novelai-recovery");
    expect(screen.shown.filter((one) => one.includes("バックアップの保存先"))).toHaveLength(mine ? 1 : 0);
    expect(saved(two, EXTRA)).toEqual(mine ? ["写しに直に書いた物。\n"] : []);
    expect(saved(two, EPISODE)).toEqual([]);
    expect(fs.existsSync(nodePath.join(two.here.root, ".novelai-recovery"))).toBe(mine);
  });

  test("控えを書けなければ、合わせ直さずに止め、そのフォルダーの場所を言う", async () => {
    screen.reset();
    const two = template.copy();
    two.sendFromThere({ "本文/第9話.txt": "もう1台の九話。\n" });
    two.here.write("本文/第9話.txt", "手元の九話。\n");
    // 控えの置き場と同じ名前のファイルがあって、フォルダーを作れない
    fs.writeFileSync(nodePath.join(two.here.root, ".novelai-recovery"), "じゃま\n");
    const result = await reconcileDiverged(two.here.root, runGit);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.detail).toContain(two.here.root);
    expect(two.here.read("本文/第9話.txt")).toBe("手元の九話。\n");
  });

  test("編集者の作業フォルダー（作者の側から作り直せない）では、写さずに止める", async () => {
    screen.reset();
    const two = template.copy();
    two.sendFromThere({ "本文/第9話.txt": "もう1台の九話。\n" });
    two.here.write("本文/第9話.txt", "手元の九話。\n");
    expect(await reconcileDiverged(two.here.root, runGit, { ledgerOnly: true })).toMatchObject({ ok: false });
    expect(two.here.read("本文/第9話.txt")).toBe("手元の九話。\n");
    expect(saved(two, "本文/第9話.txt")).toEqual([]);
  });

  test("4MBを超えた台帳でも、GitHub の側の行を落とさずに合わせ直す", async () => {
    screen.reset();
    const two = template.copy();
    const long = "あ".repeat(1000);
    const theirs = Array.from({ length: 1600 }, (_, index) => `{"at":"t${index}","text":"${long}"}`).join("\n");
    two.sendFromThere({ [LEDGER]: `{"at":"0"}\n${theirs}\n` });
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
    expect(await reconcileDiverged(two.here.root, runGit)).toEqual({ ok: true });
    expect(two.here.read(LEDGER)).toContain('"t1599"');
    expect(two.here.read(LEDGER)).toContain('"here"');
  });
});

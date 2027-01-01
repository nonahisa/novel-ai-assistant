import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { window, workspace } from "../support/vscodeStub";
import {
  CHARACTER,
  CONFIG,
  EPISODE,
  LEDGER,
  OTHER_EPISODE,
  PLACE_SHAPES,
  character,
  config,
  episode,
  refuseReading,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * もう1台が送った分と、このパソコンで記録していない直しが重なったときの［保存・同期］（設計書5.5.18 ①）。
 *
 * **本物の git で、押したあとの終わりの状態を見る**：原稿にも履歴にも競合の印が無い・2台の文がどちらも
 * どこかに残っている・退避（stash）に取り残された書きかけが無い。以前は書きかけを退避して取り込み、戻す
 * ときに食い違うと、印の入った原稿を記録して送っていた（git は食い違っても終了コード0を返す。2026-12-23）。
 */

const screen = useRealFilesAndScreen();
const MARKERS = /^\+?(<<<<<<<|=======|>>>>>>>)( |$)/m;

const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";

describe.each(PLACE_SHAPES)("もう1台の分と、記録していない直しが重なったとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  const sync = (run: GitCommandRunner = runGit, editor = false): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
      ...(editor ? { editor } : {}),
    });

  /** どの場合でも守ること。印がどこにも無く、退避に取り残しが無い */
  const expectClean = (): void => {
    expect(two.here.git("stash", "list").trim(), "退避に書きかけが残っています").toBe("");
    expect(two.here.git("ls-files", "-u").trim(), "食い違ったままのファイルがあります").toBe("");
    expect(two.here.git("log", "--all", "-p", "--format=%h"), "履歴に競合の印が入っています").not.toMatch(MARKERS);
    for (const file of two.here.git("-c", "core.quotePath=false", "ls-files").split("\n").filter(Boolean)) {
      const at = nodePath.join(two.here.root, file);
      if (fs.existsSync(at)) expect(fs.readFileSync(at, "utf8"), `${file} に競合の印があります`).not.toMatch(MARKERS);
    }
  };
  const history = (): string => two.here.git("log", "--all", "-p", "--format=%s");

  test("同じ行なら、送る前に「どちらの文を残しますか」と訊き、選んだ文を1回の操作で送る", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    screen.picks.push("左の文を残す");
    await sync();

    expect(screen.quickPicks.map((one) => one.title)).toEqual(["第1話.txt：どちらの文を残しますか"]);
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    // 残さなかったほうの文も、履歴にある
    expect(history()).toContain(THERE);
    expectClean();
  });

  test("「もう1台」を選べば、もう1台の文が残り、手元の文は履歴に残る", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    screen.picks.push("右の文を残す");
    await sync();

    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    expect(history()).toContain(HERE);
    expectClean();
  });

  test("途中でやめたら、本文は押す前と1バイトも変わらない。GitHub へも送らない", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    // 改行の混じり・末尾の改行なしも、そのまま戻ること
    two.here.write(EPISODE, `一行目\r\n${HERE}\r\n三行目\n四行目\n五行目\n六行目`);
    const before = two.here.bytes(EPISODE);
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync();

    expect(two.here.bytes(EPISODE).equals(before)).toBe(true);
    expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    // 書きかけは記録してある（文が失われない）。件名はいつもの記録と同じ形
    expect(two.here.git("log", "-1", "--format=%s")).toMatch(/の執筆（1件）/);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expectClean();
  });

  test("同じ話の離れた行なら、訊かずに両方の直しが入り、送られる", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode("二行目", "手元で直した六行目"));
    await sync();

    expect(screen.quickPicks).toEqual([]);
    expect(two.here.read(EPISODE)).toBe(episode(THERE, "手元で直した六行目"));
    expect(two.remoteText(EPISODE)).toBe(episode(THERE, "手元で直した六行目"));
    expectClean();
  });

  test("別の話どうしなら、今までどおり先に取り込んでから記録する（合わせた記録を増やさない）", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    two.here.write("本文/第3話.txt", "手元で書いた新しい話。\n");
    await sync();

    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(two.remoteText("本文/第3話.txt")).toBe("手元で書いた新しい話。\n");
    expect(two.here.git("log", "--merges", "--format=%s").trim()).toBe("");
    expect(screen.text()).toContain("記録より先に、GitHubの変更を取り込みました");
    expectClean();
  });

  test("編集履歴の台帳が両方で1行ずつ増えただけなら、訊かずに両方の行が残って送られる", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE), [LEDGER]: '{"at":"0"}\n{"at":"there"}\n' });
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    await sync();

    expect(screen.quickPicks).toEqual([]);
    for (const text of [two.here.read(LEDGER), two.remoteText(LEDGER)]) {
      expect(text.trim().split("\n").sort()).toEqual(['{"at":"0"}', '{"at":"here"}', '{"at":"there"}']);
    }
    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expectClean();
  });

  test("設定資料と作品の設定（config.json）が両方で変わっていても、1回で送れる", async () => {
    two.sendFromThere({
      [CHARACTER]: character({ summary: "もう1台の紹介", updatedAt: "2026-12-03T00:00:00.000Z" }),
      [CONFIG]: config("もう1台"),
    });
    two.here.write(
      CHARACTER,
      character({ summary: "もとの紹介", authorNotes: "手元で書いた覚え書き", updatedAt: "2026-12-02T00:00:00.000Z" })
    );
    two.here.write(CONFIG, config("手元"));
    await sync();

    expect(screen.quickPicks).toEqual([]);
    const sent = JSON.parse(two.remoteText(CHARACTER)) as { summary: string; authorNotes: string };
    expect(sent).toMatchObject({ summary: "もう1台の紹介", authorNotes: "手元で書いた覚え書き" });
    expect(two.remoteText(CONFIG)).toBe(config("手元"));
    expectClean();
  });

  test("何をしたかを、起きた条件と一緒に知らせる（機械の記録の名前は出さない）", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE), [LEDGER]: '{"at":"0"}\n{"at":"there"}\n' });
    two.here.write(EPISODE, episode("二行目", "手元で直した六行目"));
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
    await sync();
    expect(screen.text()).toContain(
      "もう1台で直したファイルを、このパソコンでも直していたため（第1話.txt）、先に記録してから合わせました。"
    );
    expect(screen.text()).not.toContain("edits.jsonl");
  });

  test("字数の記録の基準だけが変わっていて、もう1台も同じ記録を送っていたら、記録してから合わせる", async () => {
    const stats = (at: string, days: unknown[]): string =>
      `${JSON.stringify({
        schemaVersion: "1",
        deviceId: "desk",
        baseline: { net: 100, gross: 120, fileCount: 1, conflictedCount: 0, at },
        days,
      })}\n`;
    const STATS = ".aiwriter/stats/desk.json";
    const day = { date: "2026-12-05", net: 10, gross: 12, saves: 2 };
    two.sendFromThere({ [STATS]: stats("2026-12-05T01:00:00.000Z", [day]) });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [STATS]: stats("2026-12-06T01:00:00.000Z", [day]), [EPISODE]: episode(THERE) });
    two.here.write(STATS, stats("2026-12-06T02:00:00.000Z", [day]));
    await sync();

    // 前は「取り込めませんでした」で止まったままになる形。日の記録（書いた字数）は1日ぶんのまま増えない
    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect((JSON.parse(two.here.read(STATS)) as { days: unknown[] }).days).toEqual([day]);
    expect(screen.text()).toContain(
      "もう1台で変わった字数の記録が、このパソコンでも変わっていたため、記録してから合わせました。"
    );
    expectClean();
  });

  test("端末ごとの字数の記録は、重なって合わせたあとも、どちらも書いたままの数で残る（二重に数えない）", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE), ".aiwriter/stats/note.json": '{"deviceId":"note","days":[1]}\n' });
    two.here.write(EPISODE, episode("二行目", "手元で直した六行目"));
    two.here.write(".aiwriter/stats/desk.json", '{"deviceId":"desk","days":[2]}\n');
    await sync();
    expect(two.remoteText(".aiwriter/stats/note.json")).toBe('{"deviceId":"note","days":[1]}\n');
    expect(two.remoteText(".aiwriter/stats/desk.json")).toBe('{"deviceId":"desk","days":[2]}\n');
    expectClean();
  });

  test("編集者モードでは、重なっていたら受け取らず、記録もせず、「校閲終了・返却」へ案内する", async () => {
    const proposals = ".aiwriter/proposals/proposals.jsonl";
    two.sendFromThere({ [proposals]: '{"id":"作者の採否"}\n', [EPISODE]: episode(THERE) });
    two.here.write(proposals, '{"id":"編集者の提案"}\n');
    screen.answers.push("受け取る", "校閲終了・返却");
    await sync(runGit, true);

    expect(two.here.read(proposals)).toBe('{"id":"編集者の提案"}\n');
    expect(two.here.read(EPISODE)).toBe(episode("二行目"));
    expect(two.here.git("log", "--format=%s").trim()).toBe("最初の記録");
    expect(screen.text()).toContain("このパソコンにある未返却の提案の記録が重なっているため、受信を中止しました。");
    expect(screen.executed).toEqual([
      { command: "novelai.finishReviewAndReturn", args: [{ type: "work", work: two.work }] },
    ]);
    expectClean();
  });

  test("手元で消した話をもう1台が直していたら、黙って戻さずに訊く", async () => {
    // 2話のうち1話を消した形なので、まとめて消えた形の確かめ（設計書5.5.22）が先に出る
    screen.answers.push("自分で消した（同期する）");
    // git は、記録していない「消した」を、取り込みのときに断らず、もう1台の文で書き戻す
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.remove(EPISODE);
    screen.picks.push("右の文を残す");
    await sync();

    expect(screen.quickPicks.map((one) => one.title)).toEqual(["第1話.txt：どちらの文を残しますか"]);
    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    expectClean();
  });

  test("もう1台が消した話を手元で直していたら、手元の文を残して送れる", async () => {
    two.sendFromThere({ [EPISODE]: undefined });
    two.here.write(EPISODE, episode(HERE));
    screen.picks.push("左の文を残す");
    await sync();

    expect(two.here.read(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    expectClean();
  });

  test("もう1台が消した話を手元で直していて、消すほうを選んだら、1回で送れて、手元の文は履歴に残る", async () => {
    two.sendFromThere({ [EPISODE]: undefined });
    two.here.write(EPISODE, episode(HERE));
    screen.picks.push("右の文を残す");
    await sync();

    expect(two.here.exists(EPISODE)).toBe(false);
    expect(() => two.remoteText(EPISODE)).toThrow();
    expect(history()).toContain(HERE);
    expectClean();
  });

  test.each(["手元", "もう1台"] as const)("承認待ちの提案を%sで片づけて（消して）、もう一方が書き換えていても、訊かずに手元の側で1回で送れる", async (removedBy) => {
    const pending = ".aiwriter/pending-characters/char_002.json";
    two.sendFromThere({ [pending]: '{"v":0}\n' });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    const hereRemoves = removedBy === "手元";
    two.sendFromThere({ [pending]: hereRemoves ? '{"v":"there"}\n' : undefined, [EPISODE]: episode(THERE) });
    if (hereRemoves) two.here.remove(pending);
    else two.here.write(pending, '{"v":"here"}\n');
    await sync();
    expect(screen.quickPicks).toEqual([]);
    expect(two.here.exists(pending)).toBe(!hereRemoves);
    expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    if (hereRemoves) expect(() => two.remoteText(pending)).toThrow();
    else expect(two.remoteText(pending)).toBe('{"v":"here"}\n');
    expectClean();
  });

  test("git の版を読めなかったとき（大きすぎる・時間切れ）は、消したことにしない", async () => {
    const cover = "表紙.png";
    const pending = ".aiwriter/pending-characters/char_002.json";
    const png = (one: number): Uint8Array => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, one, 0xff]);
    two.sendFromThere({ [cover]: png(1) as unknown as string, [pending]: '{"v":"there"}\n' });
    two.here.write(cover, png(2));
    two.here.write(pending, '{"v":"here"}\n');
    screen.picks.push("左の文を残す");
    await sync(async (args, cwd, timeout, options) =>
      args[0] === "show" ? { code: -1, stdout: "", stderr: "" } : runGit(args, cwd, timeout, options)
    );
    expect(two.here.bytes(cover).equals(png(2))).toBe(true);
    expect(two.here.read(pending)).toBe('{"v":"here"}\n');
    expect(two.remoteText(pending)).toBe('{"v":"here"}\n');
    expectClean();
  });

  test("同じ話を2台で別々の名前に変えていても止まらない。「このパソコン」を選べば、手元の名前の話が残る", async () => {
    two.sendFromThere({ [EPISODE]: undefined, "本文/第1話_もう1台の題.txt": episode("二行目") });
    two.here.remove(EPISODE);
    two.here.write("本文/第1話_手元の題.txt", episode("二行目"));
    screen.picks.push("左の名前を残す");
    await sync();
    expect(two.here.exists(EPISODE)).toBe(false);
    expect(two.here.exists("本文/第1話_もう1台の題.txt")).toBe(false);
    expect(two.remoteText("本文/第1話_手元の題.txt")).toBe(episode("二行目"));
    expect(screen.text()).toContain("を完了しました。");
    expectClean();
  });

  describe("この PC でフォルダーの名前を変えて記録したあと、もう1台が旧い名前のフォルダーへ新しいファイルを足していた", () => {
    /** 訊かれず、「消しています」とも言われず、GitHub にも残る */
    const expectKept = (): void => {
      expect(screen.quickPicks).toEqual([]);
      expect(screen.text()).not.toContain("削除しています");
      expect(screen.text()).toContain("を完了しました。");
      expectClean();
    };

    test("新しい話を「この PC で消した」と読まず、訊かずに残す", async () => {
      two.sendFromThere({ "本文/旧章/第3話.txt": "三話。\n", "本文/旧章/第4話.txt": "四話。\n" });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.here.git("mv", two.inRepo("本文/旧章"), two.inRepo("本文/新章"));
      two.here.git("commit", "-qm", "章の名前を変えた");
      two.sendFromThere({ "本文/旧章/第5話.txt": "もう1台で書いた五話。\n" });
      await sync();
      expect(two.here.read("本文/新章/第5話.txt")).toBe("もう1台で書いた五話。\n");
      expect(two.remoteText("本文/新章/第5話.txt")).toBe("もう1台で書いた五話。\n");
      expectKept();
    });

    test("もう1台の字数の記録（作り直せない）を、黙って消さない", async () => {
      if (shape !== "書庫") return; // 作品のフォルダーの名前を変えられるのは、書庫だけ
      two.sendFromThere({ ".aiwriter/stats/この PC.json": '{"days":{}}\n' });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.here.git("mv", "作品B", "作品C");
      two.here.git("commit", "-qm", "作品の名前を変えた");
      two.works[1] = { ...two.works[1], folderPath: nodePath.join(two.here.root, "作品C") };
      const stats = '{"days":{"2026-12-23":{"net":1200}}}\n';
      two.sendFromThere({ ".aiwriter/stats/書斎のPC.json": stats });
      await sync();
      const at = ".aiwriter/stats/書斎のPC.json";
      expect(fs.readFileSync(nodePath.join(two.here.root, "作品C", at), "utf8")).toBe(stats);
      expect(two.here.git("show", `origin/main:作品C/${at}`)).toBe(stats);
      expectKept();
    });
  });

  test.each([1, 2])("選ぶ窓が出ている間に%s件目の話を手で直して保存し、やめても、直した文は控えに残る", async (which) => {
    const edited = which === 1 ? EPISODE : OTHER_EPISODE;
    two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の別の話。\n" });
    two.here.write(EPISODE, episode(HERE));
    two.here.write(OTHER_EPISODE, "手元の別の話。\n");
    const byHand = "印を消して、手で合わせた文。\n";
    const picker = window.showQuickPick;
    window.showQuickPick = async (items: unknown, options?: unknown) => {
      two.here.write(edited, byHand);
      return picker(items, options);
    };
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync();

    // 原稿は押す前へ戻る。手で直した文は控えにあり、そのことを言う
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
    const kept = nodePath.join(two.here.work, "本文", ".novelai-recovery");
    const texts = fs.existsSync(kept)
      ? fs.readdirSync(kept, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => fs.readFileSync(nodePath.join(one.parentPath, one.name), "utf8"))
      : [];
    expect(texts).toContain(byHand);
    expect(screen.text()).toContain(`${edited.slice(3)}）は、バックアップ`);
  });

  describe("選ぶ窓が出ている間に、手で合わせて保存した話", () => {
    const byHand = episode("2台の文を手で合わせた二行目");
    /** 控え（どのフォルダーの `.novelai-recovery` でも）にある文 */
    const recovered = (): string[] =>
      fs
        .readdirSync(two.here.work, { recursive: true, withFileTypes: true })
        .filter((one) => one.isFile() && one.parentPath.includes(".novelai-recovery"))
        .map((one) => fs.readFileSync(nodePath.join(one.parentPath, one.name), "utf8"));
    /** 選ぶ窓が `at` 回目に出たとき、答えを返す前に `act` をする */
    const duringPick = (at: number, act: () => void): void => {
      const picker = window.showQuickPick;
      let count = 0;
      window.showQuickPick = async (items: unknown, options?: unknown) => {
        const picked = await picker(items, options);
        if (++count === at) act();
        if (count > 10) throw new Error("選ぶ窓が終わりません");
        return picked;
      };
    };
    const lastChoices = (): string[] => screen.quickPicks.at(-1)?.items.map((one) => one.label) ?? [];

    test("未保存と言われて保存し直したら、「いまの原稿のまま確定」を先頭に出し、選ぶとその文が残って送られる", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE) });
      two.here.write(EPISODE, episode(HERE));
      const open = { isDirty: true, isUntitled: false, uri: { scheme: "file", fsPath: nodePath.join(two.here.work, EPISODE) }, getText: () => byHand };
      duringPick(1, () => {
        workspace.textDocuments.push(open as never);
        // ［もう一度選ぶ］を押す前に、作者が保存する
        const warn = window.showWarningMessage;
        window.showWarningMessage = (async (message: string, ...rest: unknown[]) => {
          if (message.includes("まだ保存していない書き換えがあります")) {
            two.here.write(EPISODE, byHand);
            workspace.textDocuments.length = 0;
          }
          return (warn as (...args: unknown[]) => Promise<unknown>)(message, ...rest);
        }) as never;
      });
      screen.answers.push("もう一度選ぶ");
      screen.picks.push("左の文を残す", "いまの原稿のまま確定");
      await sync();
      expect(lastChoices()[0]).toContain("いまの原稿のまま確定");
      expect(two.here.read(EPISODE)).toBe(byHand);
      expect(two.remoteText(EPISODE)).toBe(byHand);
      expectClean();
    });

    test("1件目を選んでいる間に2件目を合わせても同じ。片側の文を選んだときは、合わせた文を控えに残す", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の別の話。\n" });
      two.here.write(EPISODE, episode(HERE));
      two.here.write(OTHER_EPISODE, "手元の別の話。\n");
      duringPick(1, () => two.here.write(OTHER_EPISODE, "手で合わせた別の話。\n"));
      screen.picks.push("左の文を残す", "左の文を残す");
      await sync();
      expect(lastChoices()[0]).toContain("いまの原稿のまま確定");
      expect(two.remoteText(OTHER_EPISODE)).toBe("手元の別の話。\n");
      expect(recovered()).toContain("手で合わせた別の話。\n");
      expectClean();
    });

    const THIRD = "本文/第3話.txt";
    const UNRELATED = "本文/第4話.txt";
    /** 3件の食い違い（1話・2話・3話）と、関係ない話（4話） */
    const threeConflicts = (): void => {
      two.sendFromThere({ [THIRD]: "三話。\n", [UNRELATED]: "四話。\n" });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の二話。\n", [THIRD]: "もう1台の三話。\n" });
      two.here.write(EPISODE, episode(HERE));
      two.here.write(OTHER_EPISODE, "手元の二話。\n");
      two.here.write(THIRD, "手元の三話。\n");
    };
    const SECOND_BY_HAND = "手で合わせた二話。\n";

    test("「いまの原稿のまま確定」にした文は、そのあとでやめても控えに残り、控えの場所を言う", async () => {
      threeConflicts();
      duringPick(1, () => two.here.write(OTHER_EPISODE, SECOND_BY_HAND));
      screen.picks.push("左の文を残す", "いまの原稿のまま確定", undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expect(two.here.read(OTHER_EPISODE)).toBe("手元の二話。\n");
      expect(recovered()).toContain(SECOND_BY_HAND);
      expect(screen.text()).toContain("第2話.txt）は、バックアップ");
    });

    test("手を入れたあとにその話を読めなくなったら、「手を入れていない」とみなして戻さず、そのまま止める", async () => {
      threeConflicts();
      duringPick(1, () => {
        two.here.write(THIRD, "手で合わせた三話。\n");
        refuseReading(nodePath.join(two.here.work, THIRD));
      });
      screen.picks.push("左の文を残す", undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expect(two.here.read(THIRD)).toBe("手で合わせた三話。\n");
      expect(screen.text()).toContain("（第3話.txt）のバックアップを保存できなかったため、元の状態へ戻さずに中止しました");
      // 次に押す所。言われたとおりに押すと、そのボタンが出る
      expect(screen.text()).toContain("「保存・同期」を押すと、完了の通知の「残す文を選ぶ」から、残す文を選べます。");
      screen.buttons.length = 0;
      await sync();
      expect(screen.buttons).toContain("残す文を選ぶ");
      expect(two.here.read(THIRD)).toBe("手で合わせた三話。\n");
    });

    /** やめたあとの形。本文は押す前のまま、合流の途中でもない */
    const expectBackToStart = (): void => {
      expect(screen.text()).not.toContain("完全には戻せませんでした");
      expect(fs.existsSync(nodePath.join(two.here.root, ".git", "MERGE_HEAD"))).toBe(false);
      expect(two.here.read(EPISODE)).toBe(episode(HERE));
    };

    test("訊かれていない話（もう1台の分が自動で入った話）を直してからやめても、元の形へ戻る。直した文は控えに残る", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の二話。\n" });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => two.here.write(OTHER_EPISODE, "もう1台の二話に、書き足した。\n"));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expectBackToStart();
      expect(two.here.read(OTHER_EPISODE)).toBe("別の話。\n");
      expect(recovered()).toContain("もう1台の二話に、書き足した。\n");
      expect(screen.text()).toContain("第2話.txt）は、バックアップ");
      expectClean();
    });

    test("選ぶ窓の間に保存して編集の記録が書き足されても、やめれば元の形へ戻る。書き足した行は残る", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [LEDGER]: '{"at":"0"}\n{"at":"もう1台"}\n' });
      two.here.write(EPISODE, episode(HERE));
      two.here.write(LEDGER, '{"at":"0"}\n{"at":"手元"}\n');
      duringPick(1, () => two.here.write(LEDGER, two.here.read(LEDGER) + '{"at":"窓の間"}\n'));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expectBackToStart();
      expect(two.here.read(LEDGER)).toBe('{"at":"0"}\n{"at":"手元"}\n{"at":"窓の間"}\n');
      // 記録のファイルは作者が書いた文ではないので、控えの知らせには出さない
      expect(screen.text()).not.toContain("は、バックアップ");
      expectClean();
    });

    test.each([
      // 手元の文に決めた話は、合わせる前と同じ中身。書き足した分は、ふつうの直しとして原稿に残る
      ["左の文を残す", "原稿"],
      ["右の文を残す", "控え"],
    ])("もう決めた話（%s）を、そのあとで直してからやめても、元の形へ戻る。直した文は%sに残る", async (choice, where) => {
      const later = episode("決めたあとで直した二行目");
      threeConflicts();
      duringPick(2, () => two.here.write(EPISODE, later));
      screen.picks.push(choice, "左の文を残す", undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expect(screen.text()).not.toContain("完全には戻せませんでした");
      expect(fs.existsSync(nodePath.join(two.here.root, ".git", "MERGE_HEAD"))).toBe(false);
      expect(two.here.read(EPISODE)).toBe(where === "原稿" ? later : episode(HERE));
      if (where === "控え") {
        expect(recovered()).toContain(later);
        expect(screen.text()).toContain("第1話.txt）は、バックアップ");
      }
      expectClean();
    });

    test("字数の記録がもう1台の分と合わさったあとで書き換わっても、やめれば戻る。書き換えた記録は残る", async () => {
      const STATS = ".aiwriter/stats/2026-12.json";
      two.sendFromThere({ [EPISODE]: episode(THERE), [STATS]: '{"a":1}\n' });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => two.here.write(STATS, '{"a":1,"b":2}\n'));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expectBackToStart();
      expect(two.here.read(STATS)).toBe('{"a":1,"b":2}\n');
      // 残った記録のせいで、次の［保存・同期］が止まらないこと
      screen.picks.push("左の文を残す");
      screen.answers.push("同期する", "次へ");
      await sync();
      expect(two.remoteText(EPISODE)).toBe(episode(HERE));
      expectClean();
    });

    test("もう1台が消した話を、元の名前で保存し直してからやめても、元の形へ戻る。直した文は控えに残る", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: undefined });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => two.here.write(OTHER_EPISODE, "開いていたタブから保存した二話。\n"));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync();
      expectBackToStart();
      expect(two.here.read(OTHER_EPISODE)).toBe("別の話。\n");
      expect(recovered()).toContain("開いていたタブから保存した二話。\n");
      expectClean();
    });

    test("まだ決まっていない話を、戻す直前に保存しても、控えに残る", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の二話。\n" });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => two.here.write(OTHER_EPISODE, "二話の直し。\n"));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync(async (args, cwd, timeout, options) => {
        // 決まっていない話の1回目の控えが済み、ほかの話を控えている最中
        if (args[0] === "add" && args[1] === "-f") two.here.write(EPISODE, "戻す直前に保存した一話。\n");
        return runGit(args, cwd, timeout, options);
      });
      expectBackToStart();
      expect(recovered()).toContain("戻す直前に保存した一話。\n");
      expectClean();
    });

    test("控えたあと、戻す直前にまた書き換わったら、戻さずに止める。書いた文は原稿に残る", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台の二話。\n" });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => two.here.write(OTHER_EPISODE, "1回目の直し。\n"));
      screen.picks.push(undefined);
      screen.answers.push("そろえるのをやめる");
      await sync(async (args, cwd, timeout, options) => {
        if (args[0] === "merge" && args[1] === "--abort") two.here.write(OTHER_EPISODE, "戻す直前の、もっと長い直し。\n");
        return runGit(args, cwd, timeout, options);
      });
      expect(two.here.read(OTHER_EPISODE)).toBe("戻す直前の、もっと長い直し。\n");
      expect(recovered()).toContain("1回目の直し。\n");
      expect(screen.text()).toContain("元の状態へ完全には戻せませんでした。");
    });

    test("窓が出ている間に関係ない話を保存しても、選んだ分は戻らずに送られる。保存した文はそのまま残る", async () => {
      threeConflicts();
      duringPick(2, () => two.here.write(UNRELATED, "窓の間に書いた四話。\n"));
      screen.picks.push("左の文を残す", "右の文を残す", "左の文を残す");
      await sync();
      expect(screen.text()).not.toContain("問題が見つかった");
      expect(screen.quickPicks).toHaveLength(3);
      expect(two.remoteText(EPISODE)).toBe(episode(HERE));
      expect(two.remoteText(OTHER_EPISODE)).toBe("もう1台の二話。\n");
      // 窓の間の直しは、そろえた記録には混ぜない（まだ記録していない直しとして手元に残る）
      expect(two.here.read(UNRELATED)).toBe("窓の間に書いた四話。\n");
      expect(two.remoteText(UNRELATED)).toBe("四話。\n");
      expect(two.here.git("-c", "core.quotePath=false", "status", "--porcelain").trim()).toBe(`M ${two.inRepo(UNRELATED)}`);
      expectClean();
    });

    test.each([
      ["窓が出る前", "merge -c merge.autoStash=false"],
      ["選び終わったあと", "diff --cached --name-only --no-renames"],
    ])("%sに、訊いていない話の中身が変わったら、今までどおり検査で止める。確定した文は控えに残り、控えの場所を言う", async (_when, moment) => {
      threeConflicts();
      duringPick(1, () => two.here.write(OTHER_EPISODE, SECOND_BY_HAND));
      screen.picks.push("左の文を残す", "いまの原稿のまま確定", "左の文を残す");
      let changed = 0;
      await sync(async (args, cwd, timeout, options) => {
        const result = await runGit(args, cwd, timeout, options);
        const name = args.includes("--no-commit") ? "merge -c merge.autoStash=false" : args.slice(0, 4).join(" ");
        // 合流の外の「diff --cached」（記録の前の確かめ）では起こさない
        if (name === moment && fs.existsSync(nodePath.join(two.here.root, ".git", "MERGE_HEAD"))) {
          changed++;
          two.here.write(UNRELATED, "git が変えた四話。\n");
        }
        return result;
      });
      expect(changed).toBeGreaterThan(0);
      expect(screen.text()).toContain("問題が見つかった");
      expect(two.remoteText(EPISODE)).toBe(episode(THERE));
      expect(recovered()).toContain(SECOND_BY_HAND);
      expect(screen.text()).toContain("第2話.txt）は、バックアップ");
    });

    test("手を入れたあとで止めて、元の形へ戻せなかったときも、控えの場所を言う", async () => {
      threeConflicts();
      duringPick(1, () => two.here.write(OTHER_EPISODE, SECOND_BY_HAND));
      screen.picks.push("左の文を残す", undefined);
      screen.answers.push("そろえるのをやめる");
      await sync(async (args, cwd, timeout, options) =>
        args[0] === "merge" && args[1] === "--abort"
          ? { code: 128, stdout: "", stderr: "fatal: Could not reset index file to revision" }
          : runGit(args, cwd, timeout, options)
      );
      expect(screen.text()).toContain("元の状態へ完全には戻せませんでした。");
      expect(recovered()).toContain(SECOND_BY_HAND);
      expect(screen.text()).toContain("第2話.txt）は、バックアップ");
    });

    test("書き戻せなくて止めた（作者がやめたのではない）ときも、控えの場所を言う", async () => {
      threeConflicts();
      duringPick(1, () => two.here.write(OTHER_EPISODE, SECOND_BY_HAND));
      screen.picks.push("左の文を残す", "左の文を残す");
      await sync(async (args, cwd, timeout, options) =>
        args[0] === "checkout" && args[1] === "--ours" && args.at(-1) === two.inRepo(OTHER_EPISODE)
          ? { code: 1, stdout: "", stderr: "error: unable to unlink" }
          : runGit(args, cwd, timeout, options)
      );
      expect(two.here.read(OTHER_EPISODE)).toBe("手元の二話。\n");
      expect(recovered()).toContain(SECOND_BY_HAND);
      expect(screen.text()).toContain("第2話.txt）は、バックアップ");
    });

    test("印の行がまだ残っているのに「いまの原稿のまま確定」を選んだら、確定せずに、消して選び直すよう言う", async () => {
      threeConflicts();
      const half = `${SECOND_BY_HAND}>>>>>>> origin/main\n`;
      duringPick(1, () => two.here.write(OTHER_EPISODE, half));
      duringPick(2, () => {
        const warn = window.showWarningMessage;
        window.showWarningMessage = (async (message: string, ...rest: unknown[]) => {
          if (message.includes("印の行")) two.here.write(OTHER_EPISODE, SECOND_BY_HAND);
          return (warn as (...args: unknown[]) => Promise<unknown>)(message, ...rest);
        }) as never;
      });
      screen.answers.push("もう一度選ぶ");
      screen.picks.push("左の文を残す", "いまの原稿のまま確定", "いまの原稿のまま確定", "左の文を残す");
      await sync();
      expect(screen.text()).toContain("第2話.txt に、印の行");
      expect(two.remoteText(OTHER_EPISODE)).toBe(SECOND_BY_HAND);
      expectClean();
    });

    /** 1件目の窓の間に2件目へ手を入れ、2件目で片側を選ぶ。**手を入れた文は、どの形でも控えに残る** */
    describe("手を入れた話で片側の文を選んでも、手を入れた文は控えに残る", () => {
      const old = (sixth: string): string =>
        `一行目\n<<<<<<< Updated upstream\n前に取り込んだ文\n=======\n書きかけだった文\n>>>>>>> Stashed changes\n三行目\n四行目\n五行目\n${sixth}\n`;
      const added = "窓の間に書き足した。\n";
      const shapes: Array<[string, { base?: string; theirs: string | undefined; mine: string; hand?: string; pick?: string }]> = [
        ["前の印の残った話に、印を残したまま書き足した", { base: old("六行目"), theirs: old("もう1台の六行目"), mine: old("手元の六行目") }],
        ["もう1台が消した話に書き足した（左を選ぶ）", { theirs: undefined, mine: "手元の二話。\n" }],
        ["もう1台が消した話に書き足した（右＝消すほうを選ぶ）", { theirs: undefined, mine: "手元の二話。\n", pick: "右の文を残す" }],
        ["始まりの印の行だけが残った", { theirs: "もう1台の二話。\n", mine: "手元の二話。\n", hand: "<<<<<<< HEAD\n手で合わせた二話。\n" }],
        ["「=======」の飾りがある話に書き足した", { theirs: "もう1台\n=======\n二話。\n", mine: "手元\n=======\n二話。\n" }],
      ];
      test.each(shapes)("%s", async (_name, shape) => {
        const file = OTHER_EPISODE;
        if (shape.base !== undefined) {
          two.sendFromThere({ [file]: shape.base });
          two.here.git("merge", "-q", "--ff-only", "origin/main");
        }
        two.sendFromThere({ [EPISODE]: episode(THERE), [file]: shape.theirs });
        two.here.write(EPISODE, episode(HERE));
        two.here.write(file, shape.mine);
        let hand = "";
        duringPick(1, () => {
          hand = shape.hand ?? two.here.read(file) + added;
          two.here.write(file, hand);
        });
        screen.picks.push("左の文を残す", shape.pick ?? "左の文を残す");
        await sync();
        expect(hand).not.toBe("");
        expect(recovered()).toContain(hand);
        expect(screen.text()).toContain("バックアップ（同じフォルダーの .novelai-recovery）に残しました");
      });

      test("設定資料に、印を残したまま書き足した", async () => {
        const second = "設定/characters/char_002.json";
        const note = (text: string): string =>
          character({ summary: "紹介", authorNotes: text, updatedAt: "2026-12-02T00:00:00.000Z" });
        two.sendFromThere({ [second]: note("") });
        two.here.git("merge", "-q", "--ff-only", "origin/main");
        two.sendFromThere({ [CHARACTER]: note("もう1台のメモ"), [second]: note("もう1台のメモ") });
        two.here.write(CHARACTER, note("手元のメモ"));
        two.here.write(second, note("手元のメモ"));
        let hand = "";
        duringPick(1, () => {
          hand = two.here.read(second) + added;
          two.here.write(second, hand);
        });
        screen.answers.unshift("1件ずつ選ぶ");
        screen.picks.push("左の文を残す", "左の文を残す");
        await sync();
        expect(hand).toContain("手元のメモ");
        expect(recovered()).toContain(hand);
      });

      test("2台で別々の名前に変えた話に書き足した", async () => {
        two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: undefined, "本文/第2話_もう1台の題.txt": "別の話。\n" });
        two.here.write(EPISODE, episode(HERE));
        two.here.remove(OTHER_EPISODE);
        two.here.write("本文/第2話_手元の題.txt", "別の話。\n");
        const hand = `別の話。\n${added}`;
        duringPick(1, () => two.here.write("本文/第2話_手元の題.txt", hand));
        screen.picks.push("左の文を残す", "右の名前と文を残す");
        await sync();
        expect(recovered()).toContain(hand);
      });
    });

    test("「両方とも残す」でも、控えを写せなければ別ファイルを作らずに止まる", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE) });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => {
        two.here.write(EPISODE, byHand);
        const write = workspace.fs.writeFile;
        workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
          if (uri.fsPath.includes(".novelai-recovery")) throw new Error("ディスクがいっぱい");
          await write(uri as never, bytes as never);
        }) as never;
      });
      screen.answers.push("もう一度選ぶ");
      screen.picks.push("左の文を残す", "両方とも残す");
      await sync();
      expect(screen.text()).toContain("手で入力した文のバックアップを保存できなかったため、何も変更せずに中止しました");
      expect(two.here.read(EPISODE)).toBe(byHand);
      expect(fs.readdirSync(nodePath.join(two.here.work, "本文")).filter((name) => name.includes(".conflict-"))).toEqual([]);
    });

    test("控えを写せなければ、上書きにも取りやめにも進まない", async () => {
      threeConflicts();
      duringPick(1, () => {
        two.here.write(OTHER_EPISODE, SECOND_BY_HAND);
        const write = workspace.fs.writeFile;
        workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
          if (uri.fsPath.includes(".novelai-recovery")) throw new Error("ディスクがいっぱい");
          await write(uri as never, bytes as never);
        }) as never;
      });
      screen.picks.push("左の文を残す", "左の文を残す");
      await sync();
      expect(two.here.read(OTHER_EPISODE)).toBe(SECOND_BY_HAND);
      expect(two.remoteText(OTHER_EPISODE)).toBe("もう1台の二話。\n");
      expect(screen.text()).toContain("バックアップを保存できなかった");
    });

    test("手を付けていない話には「いまの原稿のまま確定」を出さない（もう1台が消した話でも）", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: undefined });
      two.here.write(EPISODE, episode(HERE));
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      screen.picks.push("左の文を残す", "左の文を残す");
      await sync();
      expect(screen.quickPicks).toHaveLength(2);
      expect(JSON.stringify(screen.quickPicks)).not.toContain("いまの原稿のまま確定");
      expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    });

    test("その間に製品が機械の記録（セッション・履歴）を書き足しても、選んだ分は戻らない", async () => {
      const session = ".aiwriter/sessions/書斎のPC.json";
      two.sendFromThere({ [session]: '{"at":"0"}\n' });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.sendFromThere({ [EPISODE]: episode(THERE) });
      two.here.write(EPISODE, episode(HERE));
      duringPick(1, () => {
        two.here.write(session, '{"at":"1"}\n');
        two.here.write(LEDGER, '{"at":"0"}\n{"at":"選んでいる間"}\n');
      });
      screen.picks.push("左の文を残す");
      await sync();
      expect(screen.text()).not.toContain("問題が見つかった");
      expect(two.remoteText(EPISODE)).toBe(episode(HERE));
      expect(two.here.read(LEDGER)).toContain("選んでいる間");
    });
  });

  test("もう1台が印ごと送った話があっても、別の話の直しは送れる。印の残った話は知らせる", async () => {
    const marked = `一行目\n<<<<<<< Updated upstream\n${THERE}\n=======\n${HERE}\n>>>>>>> Stashed changes\n三行目\n`;
    two.sendFromThere({ [EPISODE]: marked, [LEDGER]: '{"at":"0"}\n{"at":"there"}\n' });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
    await sync();
    expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(two.here.read(EPISODE)).toBe(marked);
    expect(screen.text()).toContain("第1話.txt に、2台の文が両方入ったままです。");
  });

  test("途中でやめたのに元の形へ戻せなかったら、「元のまま」と言わない", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync(async (args, cwd, timeout, options) =>
      args[0] === "merge" && args[1] === "--abort"
        ? { code: 128, stdout: "", stderr: "fatal: Could not reset index file to revision" }
        : runGit(args, cwd, timeout, options)
    );
    expect(screen.text()).toContain("元の状態へ完全には戻せませんでした。");
    expect(screen.text()).toContain("合わせる前に記録してあるため、失われていません。");
    expect(screen.text()).not.toMatch(/元のまま|元に戻しました|fatal/);
    expect(history()).toContain(HERE);
  });

  test("合わせる git が時間切れで切れたら、戻しにも送信にも行かずに止める", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    const calls: string[] = [];
    await sync(async (args, cwd, timeout, options) => {
      calls.push(args.join(" "));
      return args.includes("--no-commit") ? { code: -1, stdout: "", stderr: "" } : runGit(args, cwd, timeout, options);
    });
    expect(calls.filter((line) => line.startsWith("push") || line.includes("--abort"))).toEqual([]);
    expect(screen.text()).toContain("もう1台の直しを合わせる途中で停止しました。GitHub へは送信していません。");
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
  });

  test("ステージ済みの変更（VS Code の画面で足したもの）があっても、別の話ならそのまま記録して送る", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(OTHER_EPISODE, "ステージした中身。\n");
    two.here.git("add", "-A");
    two.here.write(OTHER_EPISODE, "ステージのあとに、さらに書いた中身。\n");
    await sync();

    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("ステージのあとに、さらに書いた中身。\n");
    expectClean();
  });

  test("突き合わせてから取り込むまでの間に作者が同じ話を保存しても、印は入らず、訊く道へ進む", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    let saved = false;
    const racing: GitCommandRunner = async (args, cwd, timeout, options) => {
      if (!saved && (args.includes("merge") || args.includes("pull")) && args.includes("--ff-only")) {
        saved = true;
        two.here.write(EPISODE, episode(HERE));
      }
      return runGit(args, cwd, timeout, options);
    };
    screen.picks.push("左の文を残す");
    await sync(racing);

    expect(saved).toBe(true);
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(history()).toContain(THERE);
    expectClean();
  });

  test("取り込みの git が時間切れで切れたら、記録も送信も合流もせずに止める。押し直せば、続きから通る", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE), "本文/第3話.txt": "もう1台が書いた新しい話。\n" });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    const calls: string[] = [];
    // 外側の git だけが止まり、作業ツリーは途中まで書き換わった形
    const cutOff: GitCommandRunner = async (args, cwd, timeout, options) => {
      calls.push(args.join(" "));
      if (args.includes("merge") && args.includes("--ff-only")) {
        two.here.write(EPISODE, episode(THERE));
        return { code: -1, stdout: "", stderr: "" };
      }
      return runGit(args, cwd, timeout, options);
    };
    await sync(cutOff);
    // `stash list` は退避の一覧を読むだけ（1.32.2 の「原稿に戻っていない書きかけ」の知らせ）
    // 頭に付けた設定（`-c 名前=値`）は外して見る。合わせる命令と早送りには付いている。早送りは、切れた1回だけ
    const steps = calls.map((line) => line.replace(/^(-c \S+ )+/, ""));
    expect(steps.filter((line) => /^(add|commit|push|branch|merge|pull|reset|checkout|stash(?! list))\b/.test(line))).toEqual([
      expect.stringMatching(/^merge --ff-only /),
    ]);
    expect(two.here.git("log", "--format=%s").trim()).toBe("最初の記録");
    expect(two.here.read(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(screen.text()).toContain("取り込みが途中で止まったため、記録も送信もしていません。");

    await sync();
    expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    expect(two.remoteText("本文/第3話.txt")).toBe("もう1台が書いた新しい話。\n");
    expectClean();
  });

  test("確認の窓を出している間にもう1台が送った分も、突き合わせてから取り込む", async () => {
    two.sendFromThere({ [OTHER_EPISODE]: "もう1台が直した別の話。\n" });
    two.here.write(EPISODE, episode(HERE));
    let sent = false;
    const late: GitCommandRunner = async (args, cwd, timeout, options) => {
      // 確認の窓のあと、取り込みの1手目が始まる直前に、同じ話の直しが GitHub に届く
      if (!sent && screen.shown.some((text) => text.includes("か所を同期します"))) {
        sent = true;
        two.there.write(EPISODE, episode(THERE));
        two.there.git("commit", "-qam", "窓の間に送った");
        two.there.git("push", "-q", "origin", "HEAD:main");
      }
      return runGit(args, cwd, timeout, options);
    };
    screen.picks.push("左の文を残す");
    await sync(late);

    expect(sent).toBe(true);
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    expect(two.remoteText(OTHER_EPISODE)).toBe("もう1台が直した別の話。\n");
    expect(history()).toContain(THERE);
    expectClean();
  });
});

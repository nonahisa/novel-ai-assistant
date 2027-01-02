import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, resolveWorkConflicts, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  CHARACTER,
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  character,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 同じ話を、2台で別々の名前に変えたとき（設計書5.5.18 ①）。
 *
 * git は新しい名前を2つとも「片方にしか無い」と渡してくる。1つずつ訊くと、左と右を別々に選んだときに
 * 両方とも消えた。同じ行も直していると、git は印を8文字で書き、7文字を探す見張りをすり抜けた（2026-12-25）。
 */
const screen = useRealFilesAndScreen();
const HERE_NAME = "本文/第1話_手元の題.txt";
const THERE_NAME = "本文/第1話_もう1台の題.txt";
const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";
/** git が書く印。名前の変更が絡むと、7文字より長い */
const ANY_MARKER = /^(<{7,}|>{7,})/m;

describe.each(PLACE_SHAPES)("同じ話を2台で別々の名前に変えたとき（%s・本物の git）", { timeout: 300_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 300_000);

  const sync = (run: GitCommandRunner = runGit): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });
  const renameApart = (here: string, there: string): void => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: there });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, here);
  };
  const onlyNames = (...names: string[]): void => {
    for (const name of [EPISODE, HERE_NAME, THERE_NAME]) {
      expect(two.here.exists(name), name).toBe(names.includes(name));
    }
    for (const name of names) expect(two.here.read(name)).not.toMatch(ANY_MARKER);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  };

  test("訊くのは1回だけで、左を選べば手元の名前、右を選べばもう1台の名前で残る", async () => {
    for (const [pick, name] of [["左", HERE_NAME], ["右", THERE_NAME]] as const) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ");
      renameApart(episode("二行目"), episode("二行目"));
      screen.picks.push(pick, "右", "左");
      await sync();
      expect(screen.quickPicks).toHaveLength(1);
      onlyNames(name);
      expect(two.here.read(name)).toBe(episode("二行目"));
    }
  });

  // 自動で書かれる名前の側だけを片づけて残りを1件で訊くと、「この話は消えます」のほうの答えだけが通っていた
  test.each([
    ["手元が自動の名前", "設定/characters.md", "設定2/characters.md", "設定/人物覚え書き.md"],
    ["もう1台が自動の名前", "本文/地図.md", "本文/地図（改）.md", "本文/world.md"],
  ])("1組の片方だけが自動で書かれる名前なら、訊かずに両方残す（%s）", async (_label, from, mine, theirs) => {
    const body = (middle: string): string => `一\n二\n三\n四\n${middle}\n六\n七\n八\n九\n`;
    two.sendFromThere({ [from]: body("もと") });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [from]: undefined, [theirs]: body(THERE) });
    two.here.remove(from);
    two.here.write(mine, body(HERE));
    await sync();
    expect(screen.quickPicks).toHaveLength(0);
    expect(two.here.read(mine)).toBe(body(HERE));
    expect(two.here.read(theirs)).toBe(body(THERE));
    expect(two.remoteText(mine)).toBe(body(HERE));
    expect(two.remoteText(theirs)).toBe(body(THERE));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test("半角の大小だけの違いは git が合わせられるので、別のわけで止まったときに名前のせいにしない", async () => {
    two.sendFromThere({ "本文/Ep1.txt": "話。\n" });
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.here.write(EPISODE, episode(HERE));
    two.here.git("commit", "-qam", "手元");
    two.there.git("mv", two.inRepo("本文/Ep1.txt"), two.inRepo("本文/ep1.txt"));
    two.there.git("commit", "-qm", "名前");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("fetch", "-q");
    await sync(async (args, cwd, timeoutMs, options) =>
      args.includes("merge") && args.includes("--no-commit")
        ? { code: 1, stdout: "", stderr: "error: unable to unlink old: Invalid argument" }
        : runGit(args, cwd, timeoutMs, options)
    );
    expect(screen.text()).not.toContain("大文字と小文字だけが違う");
    expect(screen.text()).toContain("ほかのアプリ");
    expect(two.here.read(EPISODE)).toBe(episode(HERE));
  });

  test("全角の英字の大小だけ違う名前に変えていたら、取り込まずに止まり、そのわけと、別の名前にすることを言う", async (context) => {
    const mine = "本文/第1話Ａ.txt";
    const theirs = "本文/第1話ａ.txt";
    two.sendFromThere({ [EPISODE]: undefined, [theirs]: episode(THERE) });
    two.here.remove(EPISODE);
    two.here.write(mine, episode(HERE));
    // 名前の大小を分けるディスク（Linux）では、別々のファイルとして置ける
    if (!two.here.exists(theirs)) return context.skip();
    await sync();
    expect(screen.text()).toContain("大文字と小文字だけが違う");
    expect(screen.text()).toContain("第1話ａ.txt");
    expect(screen.text()).not.toContain("ほかのアプリ");
    expect(two.here.read(mine)).toBe(episode(HERE));
    expect(two.remoteText(theirs)).toBe(episode(THERE));

    // 言われたとおりに別の名前にすれば、次は1回で進み、2台の話のどちらを残すかを訊かれる
    const renamed = "本文/第1話Ａ手元.txt";
    fs.renameSync(nodePath.join(two.here.work, mine), nodePath.join(two.here.work, renamed));
    screen.picks.push("両方とも残す");
    await sync();
    expect(screen.quickPicks).toHaveLength(1);
    expect(two.remoteText(renamed)).toBe(episode(HERE));
    expect(two.remoteText(theirs)).toBe(episode(THERE));
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  test("離れた行をそれぞれ直していれば、どちらの名前でも両方の直しが入る", async () => {
    renameApart(episode(HERE), episode("二行目", "もう1台の六行目"));
    screen.picks.push("右");
    await sync();
    onlyNames(THERE_NAME);
    expect(two.here.read(THERE_NAME)).toBe(episode(HERE, "もう1台の六行目"));
  });

  test("同じ行も直していれば、選んだ側の名前と文で残り、印は入らない", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push("左", "左");
    await sync();
    onlyNames(HERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    // 訊いたのは1回なので、1件と数える
    expect(screen.text()).toContain("本文など 1件は選択していただきました");
  });

  test("「両方とも残す」なら、それぞれの名前に、それぞれの文が残る", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push("両方とも残す");
    await sync();
    onlyNames(HERE_NAME, THERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.read(THERE_NAME)).toBe(episode(THERE));
  });

  test("Shift_JIS の話でも、選んだ側のバイトがそのまま残る", async () => {
    // 「あ」= 82 A0・「い」= 82 A2・「う」= 82 A4
    const sjis = (second: number): Uint8Array =>
      Uint8Array.from([0x82, 0xa0, 0x0d, 0x0a, 0x82, second, 0x0d, 0x0a, 0x82, 0xa0, 0x82, 0xa0, 0x0d, 0x0a, 0x82, 0xa0, 0x82, 0xa0, 0x82, 0xa0]);
    two.sendFromThere({ [EPISODE]: sjis(0xa0) as unknown as string });
    two.here.git("merge", "-q", "--ff-only", "@{u}");
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: sjis(0xa2) as unknown as string });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, sjis(0xa4));
    screen.picks.push("右");
    await sync();
    expect(two.here.bytes(THERE_NAME).equals(Buffer.from(sjis(0xa2)))).toBe(true);
    expect(two.here.exists(HERE_NAME)).toBe(false);
  });

  test("別の話の食い違いが混ざっていても、1組は1回だけ訊く", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE), [OTHER_EPISODE]: "もう1台の別の話。\n" });
    two.here.remove(EPISODE);
    two.here.write(HERE_NAME, episode(HERE));
    two.here.write(OTHER_EPISODE, "手元の別の話。\n");
    screen.picks.push("右", "右");
    await sync();
    expect(screen.quickPicks).toHaveLength(2);
    onlyNames(THERE_NAME);
    expect(two.here.read(THERE_NAME)).toBe(episode(THERE));
    expect(two.here.read(OTHER_EPISODE)).toBe("もう1台の別の話。\n");
    expect(screen.text()).toContain("本文など 2件は選択していただきました");
  });

  test("選ぶ間に手で直して保存したら、訊き直し、直した文は控えにも残る", async () => {
    renameApart(episode(HERE), episode(THERE));
    const byHand = episode("手で合わせた二行目");
    const { window } = await import("../support/vscodeStub");
    const pick = window.showQuickPick;
    let first = true;
    (window as { showQuickPick: unknown }).showQuickPick = async (...args: unknown[]) => {
      if (first) two.here.write(HERE_NAME, byHand);
      first = false;
      return (pick as (...given: unknown[]) => unknown)(...args);
    };
    screen.answers.push("もう一度選ぶ");
    screen.picks.push("左", "左");
    await sync();
    onlyNames(HERE_NAME);
    expect(two.here.read(HERE_NAME)).toBe(byHand);
    const recovery = nodePath.join(two.here.work, "本文/.novelai-recovery");
    const copies = fs.readdirSync(recovery).map((name) => fs.readFileSync(nodePath.join(recovery, name), "utf8"));
    expect(copies).toContain(byHand);
  });

  test("食い違ったまま止まった置き場でも、［残す文を選ぶ］から1回で決まる", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => two.here.git("merge", "--no-commit", "--no-ff", "@{u}")).toThrow();
    screen.picks.push("第1話", "左");
    await resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.exists(THERE_NAME)).toBe(false);
  });

  test("別々の話を同じ名前に変えて、中に長い印が残っても、印ごと送らない", async () => {
    const same = "本文/まとめ.txt";
    two.sendFromThere({ [EPISODE]: episode("もう1台の元の直し"), [OTHER_EPISODE]: undefined, [same]: "別の話。\nもう1台\n" });
    two.here.write(OTHER_EPISODE, "別の話。\n手元\n");
    two.here.remove(EPISODE);
    two.here.write(same, episode("手元の元の直し"));
    screen.picks.push("左", "左", "左");
    await sync();
    for (const name of two.here.git("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "@{u}").split("\n").filter(Boolean)) {
      expect(two.here.git("show", `@{u}:${name}`), name).not.toMatch(ANY_MARKER);
    }
  });

  describe.each([
    ["中身が同じ", episode("二行目"), episode("二行目")],
    ["同じ行も直している", episode(HERE), episode(THERE)],
  ])("片方がフォルダーごと、もう片方が1話だけ名前を変えたとき（%s）", (_label, mine, theirs) => {
    const MOVED = "原稿/第1話.txt";
    const PLACED = "原稿/第1話_もう1台の題.txt";
    const THIRD = "本文/第3話.txt";
    const setUp = (): void => {
      two.sendFromThere({ [THIRD]: "三つ目の話。\n" });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: theirs });
      two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
      two.here.write(MOVED, mine);
    };

    test("1組で1回だけ訊き、どれを選んでも話が残る", async () => {
      for (const [pick, kept] of [["左", { [MOVED]: mine }], ["右", { [PLACED]: theirs }], ["両方とも残す", { [MOVED]: mine, [PLACED]: theirs }]] as const) {
        two = template.copy();
        screen.reset();
        screen.answers.push("同期する", "次へ");
        setUp();
        screen.picks.push(pick, "左", "右");
        await sync();
        expect(screen.quickPicks, pick).toHaveLength(1);
        for (const name of [EPISODE, THERE_NAME, MOVED, PLACED]) {
          expect(two.here.exists(name), `${pick} ${name}`).toBe(name in kept);
        }
        for (const [name, body] of Object.entries(kept)) expect(two.remoteText(name)).toBe(body);
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
      }
    });
  });

  test("止まった置き場で選ばずに閉じ、開き直しても、印ごと決まったことにしない", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => two.here.git("merge", "--no-commit", "--no-ff", "@{u}")).toThrow();
    const open = (): Promise<void> =>
      resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    screen.picks.push(undefined);
    await open();
    expect(two.here.git("ls-files", "-u").trim()).not.toBe("");
    screen.picks.push("第1話", "左");
    await open();
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.exists(THERE_NAME)).toBe(false);
  });

  test("印の残った新しい名前のファイルを git が「決まった」としていても、記録して送らない", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => two.here.git("merge", "--no-commit", "--no-ff", "@{u}")).toThrow();
    // ほかの道具や、前の版の［残す文を選ぶ］が、印ごと「決まった」ことにした形
    two.here.git("rm", "-q", "--cached", two.inRepo(EPISODE));
    two.here.git("add", "-A");
    const before = two.here.git("rev-parse", "@{u}");
    await sync();
    expect(two.here.git("ls-remote", "origin", "main").split("\t")[0]).toBe(before.trim());
    expect(screen.text()).toContain("2台の文が両方");
  });

  describe.each([
    ["話", EPISODE, "本文/第1話A.txt", "本文/第1話a.txt"],
    ["設定資料", CHARACTER, "設定/characters/Hana.json", "設定/characters/hana.json"],
  ])("大文字と小文字だけ違う名前に変えたとき（%s）", (_label, from, mine, theirs) => {
    test("どちらを選んでも、選んだ名前でファイルが残り、次の同期でも消えない", async () => {
      for (const [pick, name] of [["左", mine], ["右", theirs]] as const) {
        two = template.copy();
        screen.reset();
        screen.answers.push("同期する", "次へ", "1件ずつ選ぶ");
        const body = two.here.read(from);
        two.sendFromThere({ [from]: undefined, [theirs]: body });
        two.here.remove(from);
        two.here.write(mine, body);
        screen.picks.push(pick);
        await sync();
        if (!fs.existsSync(two.here.root.toUpperCase())) return; // 大小を区別するディスクでは起きない
        expect(screen.quickPicks, pick).toHaveLength(1);
        expect(screen.quickPicks[0].items.some((one) => one.label.includes("両方"))).toBe(false);
        const folder = nodePath.dirname(nodePath.join(two.here.work, name));
        expect(fs.readdirSync(folder)).toContain(nodePath.basename(name));
        expect(two.here.read(name)).toBe(body);
        await sync();
        expect(two.remoteText(name)).toBe(body);
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
      }
    });

    test("選ばずに閉じても、手元の話が消えず、次の同期でも消えない", async () => {
      screen.answers.push("1件ずつ選ぶ");
      const body = two.here.read(from);
      two.sendFromThere({ [from]: undefined, [theirs]: body });
      two.here.remove(from);
      two.here.write(mine, body);
      for (let press = 1; press <= 2; press += 1) {
        screen.picks.push(undefined);
        await sync();
        if (!fs.existsSync(two.here.root.toUpperCase())) return;
        expect(screen.quickPicks.length).toBeGreaterThanOrEqual(1);
        expect(two.here.exists(mine)).toBe(true);
        expect(two.here.read(mine)).toBe(body);
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
        expect(two.remoteText(theirs)).toBe(body);
      }
    });

    test("同じ行も直していれば、選んだ側の文で残る", async () => {
      if (from !== EPISODE) return;
      for (const [pick, name, text] of [["左", mine, HERE], ["右", theirs, THERE]] as const) {
        two = template.copy();
        screen.reset();
        screen.answers.push("同期する", "次へ");
        two.sendFromThere({ [from]: undefined, [theirs]: episode(THERE) });
        two.here.remove(from);
        two.here.write(mine, episode(HERE));
        screen.picks.push(pick);
        await sync();
        if (!fs.existsSync(two.here.root.toUpperCase())) return;
        expect(two.here.read(name), pick).toBe(episode(text));
        expect(two.remoteText(name)).toBe(episode(text));
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
      }
    });
  });

  test("全角の英字の大小だけ違う名前は、git が置けないので止める。文は消えず、送られない", async () => {
    const [mine, theirs] = ["本文/第1話Ａ.txt", "本文/第1話ａ.txt"];
    two.sendFromThere({ [EPISODE]: undefined, [theirs]: episode(THERE) });
    two.here.remove(EPISODE);
    two.here.write(mine, episode(HERE));
    screen.picks.push("左");
    await sync();
    if (!fs.existsSync(two.here.root.toUpperCase())) return;
    expect(two.here.read(mine)).toBe(episode(HERE));
    expect(two.remoteText(theirs)).toBe(episode(THERE));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test("フォルダーごと名前を変えた側へ置き直された JSON も、選んだ側の中身を丸ごと残す", async () => {
    const [at, moved, renamed, placed] = ["本文/並び.json", "原稿/並び.json", "本文/並び_新.json", "原稿/並び_新.json"];
    const body = (second: string): string => `{\n  "一": 1,\n  "二": "${second}",\n  "三": 3,\n  "四": 4,\n  "五": 5\n}\n`;
    for (const [pick, name, text] of [["左", moved, body("手元")], ["右", placed, body("もう1台")]] as const) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ");
      two.sendFromThere({ [at]: body("もと") });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [at]: undefined, [renamed]: body("もう1台") });
      two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
      two.here.write(moved, body("手元"));
      screen.picks.push(pick);
      await sync();
      expect(screen.quickPicks, pick).toHaveLength(1);
      expect(two.here.read(name), pick).toBe(text);
      expect(two.remoteText(name)).toBe(text);
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
    }
  });

  /** 2026-12-24 までの取り込みが、印ごと記録して送っていた話 */
  const recordedWithMarkers = (last: string): string =>
    `一行目\n<<<<<<< HEAD\n手元の文\n=======\nもう1台の文\n>>>>>>> origin/main\n三行目\n四行目\n五行目\n${last}\n`;

  test("前から印ごと記録されていた話が、フォルダーの名前の変更で別の場所へ置き直されても、選んだとおりに合わさる", async () => {
    const [mine, placed] = ["原稿/第1話.txt", "原稿/第1話_もう1台の題.txt"];
    for (const [pick, names] of [["左", [mine]], ["右", [placed]], ["両方とも残す", [mine, placed]]] as const) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ");
      two.sendFromThere({ [EPISODE]: recordedWithMarkers("もと") });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: recordedWithMarkers("もう1台の直し") });
      two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
      two.here.write(mine, recordedWithMarkers("手元の直し"));
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "フォルダーの名前を変えた");
      screen.picks.push(pick);
      await sync();
      expect(screen.text(), pick).not.toContain("問題が見つかった");
      expect(two.here.git("rev-parse", "HEAD"), pick).toBe(two.here.git("rev-parse", "@{u}"));
      expect([mine, placed].filter((name) => two.here.exists(name)), pick).toEqual(names);
      if (names.some((name) => name === placed)) expect(two.remoteText(placed), pick).toBe(recordedWithMarkers("もう1台の直し"));
    }
  });

  test("もう1台が元のフォルダーへ足した、印の残った話も、名前を変えたフォルダーへ入る", async () => {
    const added = recordedWithMarkers("もう1台だけの話");
    two.sendFromThere({ "本文/第9話.txt": added });
    two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
    two.here.git("commit", "-qm", "フォルダーの名前を変えた");
    screen.picks.push("右", "右");
    await sync();
    expect(screen.text()).not.toContain("問題が見つかった");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
    expect(two.remoteText("原稿/第9話.txt")).toBe(added);
  });

  describe("番号のずらし方が2台で違う JSON（人物カードのほか）", () => {
    const [one, three] = ["設定/memo/001.json", "設定/memo/003.json"];
    const [fifth, sixth] = ["設定/memo/005.json", "設定/memo/006.json"];
    const body = (fields: Record<string, string>): string =>
      `${JSON.stringify({ ...Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`欄${at}`, `もとの${at}`])), ...fields }, null, 2)}\n`;
    const other = `${JSON.stringify(Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`丙${at}`, `丙の${at}`])), null, 2)}\n`;
    const renumberApart = (id: Record<string, string>): void => {
      two.sendFromThere({ [one]: body(id), [three]: other });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [one]: undefined, [three]: undefined, [sixth]: body({ ...id, 欄10: "もう1台の直し" }), [fifth]: other });
      two.here.remove(one);
      two.here.write(fifth, body({ ...id, 欄1: "手元の直し" }));
    };

    test.each([["id が同じ", { id: "memo_001" }], ["id が無い", {}]])("%s：右を選んでも、読める JSON で残り、別の物の中身にならない", async (_name, id) => {
      screen.answers.push("1件ずつ選ぶ");
      renumberApart(id);
      screen.picks.push("右", "右");
      await sync();
      // 合わせ終えて送れている（やめて戻ったのに、もう1台の分だけを見て「残った」と読まない）
      expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
      expect(two.here.git("rev-list", "--merges", "-1", "HEAD").trim()).not.toBe("");
      const now = JSON.parse(two.remoteText(sixth)) as Record<string, string>;
      expect(now.欄10).toBe("もう1台の直し");
      // 番号が無ければ同じ資料と言えないので、もう1台の記録のまま（手元の直しは履歴に残る）
      expect(now.欄1).toBe("id" in id ? "手元の直し" : "もとの1");
    });
  });

  test.each(["訊くことが無い", "別の話が食い違う"])("もう1台が名前を変えただけの話があっても、分かれた分を合わせて送る（%s）", async (kind) => {
    const clash = kind === "別の話が食い違う";
    two.sendFromThere({
      [OTHER_EPISODE]: undefined,
      "本文/第2話_新しい題.txt": "別の話。\n",
      ...(clash ? { [EPISODE]: episode(THERE) } : {}),
    });
    two.here.write(EPISODE, episode(HERE));
    two.here.git("commit", "-qam", "手元");
    screen.picks.push("左");
    await sync();
    expect(screen.quickPicks).toHaveLength(clash ? 1 : 0);
    expect(two.here.exists(OTHER_EPISODE)).toBe(false);
    expect(two.remoteText("本文/第2話_新しい題.txt")).toBe("別の話。\n");
    expect(two.remoteText(EPISODE)).toBe(episode(HERE));
  });

  test("中身の似た人物カードを git が取り違えても、別の人物の中身で上書きしない・消さない", async () => {
    const at = (name: string): string => `設定/characters/${name}.json`;
    const card = (id: string, name: string, notes: string): string =>
      character({ summary: `${name}の紹介`, authorNotes: notes, updatedAt: "2026-12-20T00:00:00.000Z" })
        .replace("char_001", id)
        .replace("太志", name);
    const taro = card("char_010", "太郎", "手元の太郎のメモ");
    const hanako = card("char_020", "花子", "手元の花子の、とても長い作者のメモ。".repeat(3));
    const hanakoThere = card("char_020", "花子", "もう1台のメモ");
    for (const pick of ["左", "右", "両方とも残す", "改行を変える設定"]) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ", "1件ずつ選ぶ");
      if (pick === "改行を変える設定") two.here.git("config", "core.autocrlf", "true");
      two.sendFromThere({ [at("char_010")]: card("char_010", "太郎", ""), [at("char_020")]: card("char_020", "花子", "") });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [at("char_020")]: undefined, [at("花子")]: hanakoThere });
      two.here.remove(at("char_010"));
      two.here.remove(at("char_020"));
      two.here.write(at("char_011"), taro);
      two.here.write(at("char_021"), hanako);
      screen.picks.push(pick, pick, pick);
      await sync();
      expect(two.remoteText(at("char_011")), pick).toBe(taro);
      expect(two.remoteText(at("char_021")), pick).toBe(hanako);
      expect(two.remoteText(at("花子")), pick).toBe(hanakoThere);
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
    }
  });

  test("番号のずらし方が2台で違っても、どれを選んだときも第1話が消えない", async () => {
    const [one, three] = [episode("二行目"), "丙の一行目\n丙の二行目\n丙の三行目\n丙の四行目\n"];
    const [THIRD, FIFTH, SIXTH] = ["本文/第3話.txt", "本文/第5話.txt", "本文/第6話.txt"];
    for (const picks of [["左", "左"], ["右", "右"], ["左", "右"], ["右", "左"]]) {
      two = template.copy();
      screen.reset();
      screen.answers.push("同期する", "次へ");
      two.sendFromThere({ [EPISODE]: one, [THIRD]: three });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.sendFromThere({ [EPISODE]: undefined, [THIRD]: undefined, [SIXTH]: episode(THERE), [FIFTH]: three });
      two.here.remove(EPISODE);
      two.here.write(FIFTH, episode(HERE));
      screen.picks.push(...picks);
      await sync();
      const bodies = [FIFTH, SIXTH, EPISODE].filter((name) => two.here.exists(name)).map((name) => two.here.read(name));
      expect(bodies.some((body) => body === episode(HERE) || body === episode(THERE)), picks.join()).toBe(true);
      for (const name of two.here.git("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "@{u}").split("\n").filter(Boolean)) {
        expect(two.here.git("show", `@{u}:${name}`), name).not.toMatch(ANY_MARKER);
      }
    }
  });

  test.each(["rebase", "cherry-pick"])("%s で止まった置き場でも、両方とも消す道は無い", async (how) => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => (how === "rebase" ? two.here.git("rebase", "@{u}") : two.here.git("cherry-pick", "@{u}"))).toThrow();
    screen.picks.push("第1話", "右", "第1話", "左");
    await resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.read(THERE_NAME)).toBe(episode(THERE));
  });

  test("番号のずらし方が2台で違っても、離れた行の直しは2台とも残る", async () => {
    const three = "丙の一行目\n丙の二行目\n丙の三行目\n丙の四行目\n";
    const [THIRD, FIFTH, SIXTH] = ["本文/第3話.txt", "本文/第5話.txt", "本文/第6話.txt"];
    two.sendFromThere({ [THIRD]: three });
    two.here.git("merge", "-q", "--ff-only", "@{u}");
    two.sendFromThere({ [EPISODE]: undefined, [THIRD]: undefined, [SIXTH]: episode("二行目", "もう1台の六行目"), [FIFTH]: three });
    two.here.remove(EPISODE);
    two.here.write(FIFTH, episode(HERE));
    screen.picks.push("右", "右");
    await sync();
    expect(two.remoteText(SIXTH)).toBe(episode(HERE, "もう1台の六行目"));
  });

  test.each(["rebase", "cherry-pick"])("%s で止まった置き場の Shift_JIS の話へ手を入れていれば、開いただけでは戻さない", async (how) => {
    // 「あ」= 82 A0。2文字目だけを変えて、2台の直しと手直しを作る
    const sjis = (second: number): Uint8Array =>
      Uint8Array.from([...Array<number[]>(6).fill([0x82, 0xa0, 0x82, 0xa0, 0x0a]).flat(), 0x82, second, 0x0a, ...Array<number[]>(6).fill([0x82, 0xa0, 0x0a]).flat()]);
    two.sendFromThere({ [EPISODE]: sjis(0xa0) as unknown as string });
    two.here.git("merge", "-q", "--ff-only", "@{u}");
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: sjis(0xa2) as unknown as string });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(HERE_NAME));
    two.here.write(HERE_NAME, sjis(0xa4));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => (how === "rebase" ? two.here.git("rebase", "@{u}") : two.here.git("cherry-pick", "@{u}"))).toThrow();
    const edited = two.here.bytes(HERE_NAME);
    edited[1] = 0xa8;
    two.here.write(HERE_NAME, edited);
    screen.picks.push(undefined);
    await resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    expect(two.here.bytes(HERE_NAME).equals(edited)).toBe(true);
    // 控えを写していないのに「控えに残しました」と言わない
    expect(screen.text()).not.toContain("バックアップ");
  });

  test("rebase で止まった置き場の、大小だけ違う名前は、訊かずに片方の文へそろえない", async () => {
    const [mine, theirs] = ["本文/EP1.txt", "本文/ep1.txt"];
    two.sendFromThere({ [EPISODE]: undefined, [theirs]: episode(THERE) });
    two.here.git("mv", two.inRepo(EPISODE), two.inRepo(mine));
    two.here.write(mine, episode(HERE));
    two.here.git("commit", "-qam", "手元の名前");
    expect(() => two.here.git("rebase", "@{u}")).toThrow();
    if (!fs.existsSync(two.here.root.toUpperCase())) return;
    screen.picks.push(undefined);
    await resolveWorkConflicts(two.work, { run: runGit, provider: new ConflictContentProvider() });
    expect(two.here.git("ls-files", "-u").trim()).not.toBe("");
    expect(screen.text()).not.toContain("すべて決まりました");
  });

  test("2台で別々の名前に変えた話があっても、もう1台がただ足した話は訊かずに残す", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [THERE_NAME]: episode(THERE), "本文/第4話.txt": "足した話。\n" });
    two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
    two.here.write("原稿/第1話.txt", episode(HERE));
    screen.picks.push("左", "左");
    await sync();
    expect(screen.quickPicks).toHaveLength(1);
    expect(two.remoteText("原稿/第4話.txt")).toBe("足した話。\n");
  });

  test("選ばずにやめれば、手元の名前と文のまま", async () => {
    renameApart(episode(HERE), episode(THERE));
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync();
    expect(two.here.read(HERE_NAME)).toBe(episode(HERE));
    expect(two.here.exists(THERE_NAME)).toBe(false);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });
});

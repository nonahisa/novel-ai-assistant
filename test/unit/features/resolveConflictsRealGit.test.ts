import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import {
  ConflictContentProvider,
  keepRecoveryCopy,
  resolveWorkConflicts,
  useConflictProvider,
} from "../../../src/features/resolveConflicts";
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

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 残す文を選ぶ画面（設計書5.5.4・5.5.18）。**見せた文と、残る文が同じか**を、本物の git とファイルで見る。
 *
 * 来る道は3つ：［保存・同期］の合流の途中（`walkConflicts`）、作者やほかの道具が git を直に使って
 * 食い違ったまま止まった置き場、競合の印ごと記録・送信されてしまった話（どちらも `resolveWorkConflicts`）。
 */

const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";
const DONE = "残す文がすべて決まりました。";
const screen = useRealFilesAndScreen();
const MARKERS = /^\+?(<<<<<<<|=======|>>>>>>>)( |$)/m;

/** 差分の画面に並べた左右の文（呼ばれた順の最後） */
function shownSides(provider: ConflictContentProvider): { left: string; right: string } {
  const diff = screen.executed.filter((one) => one.command === "vscode.diff").at(-1);
  const [left, right] = (diff?.args ?? []) as Array<never>;
  return { left: provider.provideTextDocumentContent(left), right: provider.provideTextDocumentContent(right) };
}

describe.each(PLACE_SHAPES)("残す文を選ぶ画面（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let provider: ConflictContentProvider;

  beforeEach(() => {
    screen.reset();
    provider = new ConflictContentProvider();
    useConflictProvider(provider);
    two = template.copy();
  }, 60_000);

  const sync = async (): Promise<void> => {
    screen.answers.push("同期する", "次へ");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  };
  /** ボタンが渡す作品（書庫では、食い違った作品とは別の先頭の作品のことがある） */
  const choose = (work = two.works[0]): Promise<void> => resolveWorkConflicts(work, { provider });

  const mergeByHand = (theirs: Record<string, string | undefined>, mine: () => void): void => {
    two.sendFromThere(theirs);
    mine();
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の直し");
    expect(() => two.here.git("merge", "origin/main")).toThrow();
  };
  const popByHand = (theirs: Record<string, string | undefined>, mine: () => void): void => {
    two.sendFromThere(theirs);
    mine();
    two.here.git("add", "-A");
    two.here.git("stash", "-q");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    expect(() => two.here.git("stash", "pop")).toThrow();
  };

  describe("見せたとおりの文を残す", () => {
    test("同期の途中：もう1台だけが直した別の行は、「このパソコン」を選んでも消えない", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE, "もう1台だけが直した六行目") });
      two.here.write(EPISODE, episode(HERE));
      screen.picks.push("左の文を残す");
      await sync();
      const expected = episode(HERE, "もう1台だけが直した六行目");
      expect(shownSides(provider).left).toBe(expected);
      expect(two.here.read(EPISODE)).toBe(expected);
      expect(two.remoteText(EPISODE)).toBe(expected);
    });

    test("改行（CRLF）・文字コード（Shift_JIS）・末尾の改行の無い形を、1バイトも変えない", async () => {
      const sjis = (text: string): Buffer => {
        const table: Record<string, number[]> = { 〇: [0x81, 0x5a], ー: [0x81, 0x5b], ソ: [0x83, 0x5c], 表: [0x95, 0x5c] };
        return Buffer.from([...text].flatMap((one) => table[one] ?? [one.charCodeAt(0)]));
      };
      const base = sjis("ソ\r\n表\r\nー\r\n1\r\n2\r\n3");
      two.sendFromThere({ [EPISODE]: base as unknown as string });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.sendFromThere({ [EPISODE]: sjis("ソ\r\n〇〇\r\nー\r\n1\r\n2\r\n3") as unknown as string });
      const mine = sjis("ソ\r\n表表表\r\nー\r\n1\r\n2\r\n3");
      two.here.write(EPISODE, mine);
      screen.picks.push("左の文を残す");
      await sync();
      expect(two.here.bytes(EPISODE).equals(mine)).toBe(true);
    });

    test.each([
      ["左", "手元"],
      ["右", "手元"],
      ["左", "もう1台"],
      ["右", "もう1台"],
    ])("「=======」だけの行を含む文がぶつかっても、段落が消えない（%sを残す・飾りの行は%sの文）", async (side, owner) => {
      const decorated = "第二章\n=======\n大事な段落";
      const mine = episode(owner === "手元" ? decorated : HERE);
      const other = episode(owner === "手元" ? THERE : decorated);
      two.sendFromThere({ [EPISODE]: other });
      two.here.write(EPISODE, mine);
      screen.picks.push(`${side}の文を残す`);
      await sync();
      expect(shownSides(provider)).toEqual({ left: mine, right: other });
      expect(two.here.read(EPISODE)).toBe(side === "左" ? mine : other);
      expect(two.remoteText(EPISODE)).toBe(side === "左" ? mine : other);
    });

    test("選んでいる間に原稿が書き換わっていたら、確定せずに、いまの文で並べ直す。書いた文は残る", async () => {
      mergeByHand({ [EPISODE]: episode(THERE) }, () => two.here.write(EPISODE, episode(HERE)));
      const picker = window.showQuickPick;
      let edited = false;
      window.showQuickPick = async (items: unknown, options?: unknown) => {
        const picked = await picker(items, options);
        if (!edited && (options as { title?: string }).title?.includes("どちらの文を残しますか")) {
          edited = true;
          two.here.write(EPISODE, two.here.read(EPISODE).replace("六行目", "選んでいる間に書いた六行目"));
        }
        return picked;
      };
      screen.answers.push("もう一度選ぶ");
      screen.picks.push("第1話.txt", "左の文を残す", "左の文を残す");
      await choose();
      expect(screen.text()).toContain("選んでいる間に、第1話.txt が書き換わりました。");
      expect(two.here.read(EPISODE)).toBe(episode(HERE, "選んでいる間に書いた六行目"));
    });

    test("保存していない書き換えがあるときは、確定せずに、保存を頼む", async () => {
      mergeByHand({ [EPISODE]: episode(THERE) }, () => two.here.write(EPISODE, episode(HERE)));
      const before = two.here.read(EPISODE);
      workspace.textDocuments.push({
        uri: { fsPath: nodePath.join(two.here.work, EPISODE), scheme: "file" } as never,
        isDirty: true,
        getText: () => "まだ保存していない文",
      });
      screen.picks.push("第1話.txt", "左の文を残す");
      await choose();
      expect(screen.text()).toContain("まだ保存していない書き換えがあります");
      expect(two.here.read(EPISODE)).toBe(before);
      expect(two.here.git("ls-files", "-u").trim()).not.toBe("");
    });
  });

  describe("食い違ったまま止まった置き場から、［残す文を選ぶ］で抜けられる", () => {
    test.each([
      ["退避した書きかけを戻したとき", "pop"],
      ["合流の途中", "merge"],
    ] as const)("%s：左がこのパソコン、右がもう1台。選んだ文で確定し、［保存・同期］で送れる", async (_, how) => {
      const mine = (): void => two.here.write(EPISODE, episode(HERE));
      if (how === "pop") popByHand({ [EPISODE]: episode(THERE) }, mine);
      else mergeByHand({ [EPISODE]: episode(THERE) }, mine);
      screen.picks.push("第1話.txt", "左の文を残す");
      await choose();
      expect(shownSides(provider)).toEqual({ left: episode(HERE), right: episode(THERE) });
      expect(two.here.read(EPISODE)).toBe(episode(HERE));
      expect(screen.text()).toContain(DONE);
      if (how === "pop") two.here.git("stash", "drop", "-q");
      await sync();
      expect(two.remoteText(EPISODE)).toBe(episode(HERE));
    });

    test("手で印を消して保存しただけなら、「いまの原稿のまま確定」で抜けられる", async () => {
      mergeByHand({ [EPISODE]: episode(THERE) }, () => two.here.write(EPISODE, episode(HERE)));
      two.here.write(EPISODE, episode("両方を合わせた二行目"));
      screen.picks.push("第1話.txt", "いまの原稿のまま確定");
      await choose();
      expect(screen.text()).toContain(DONE);
      await sync();
      expect(two.remoteText(EPISODE)).toBe(episode("両方を合わせた二行目"));
    });

    test.each(["pop", "merge"] as const)("話でないファイル（履歴の台帳・設定・設定資料）は、合流と同じ決まりで片づく（%s）", async (how) => {
      const theirs = {
        [LEDGER]: '{"at":"0"}\n{"at":"there"}\n',
        [CONFIG]: config("もう1台"),
        [CHARACTER]: character({ summary: "もう1台の紹介", updatedAt: "2026-12-03T00:00:00.000Z" }),
      };
      const mine = (): void => {
        two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
        two.here.write(CONFIG, config("手元"));
        two.here.write(
          CHARACTER,
          character({ summary: "もとの紹介", authorNotes: "手元の覚え書き", updatedAt: "2026-12-02T00:00:00.000Z" })
        );
      };
      if (how === "pop") popByHand(theirs, mine);
      else mergeByHand(theirs, mine);
      // 止まっているあいだに製品が書き足した行も、落とさない
      fs.appendFileSync(nodePath.join(two.here.work, LEDGER), '{"at":"止まってから"}\n');
      await choose();
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
      expect(two.here.read(LEDGER).trim().split("\n").sort()).toEqual(
        ['{"at":"0"}', '{"at":"here"}', '{"at":"there"}', '{"at":"止まってから"}'].sort()
      );
      expect(two.here.read(CONFIG)).toBe(config("手元"));
      expect(JSON.parse(two.here.read(CHARACTER))).toMatchObject({
        summary: "もう1台の紹介",
        authorNotes: "手元の覚え書き",
      });
      expect(screen.text()).toContain(DONE);
    });

    test("手で直した設定資料は、規則で上書きせず、訊く", async () => {
      mergeByHand(
        { [CHARACTER]: character({ summary: "もう1台の紹介", updatedAt: "2026-12-03T00:00:00.000Z" }) },
        () => two.here.write(CHARACTER, character({ summary: "手元の紹介", updatedAt: "2026-12-02T00:00:00.000Z" }))
      );
      const fixed = character({ summary: "手で合わせた紹介", updatedAt: "2026-12-04T00:00:00.000Z" });
      two.here.write(CHARACTER, fixed);
      screen.picks.push("char_001.json", "いまの中身のまま確定");
      await choose();
      expect(two.here.read(CHARACTER)).toBe(fixed);
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
    });

    describe("止まっている間に作者が手を入れたファイルは、訊かずに片づける前に控えへ写し、控えの場所を言う", () => {
      const recovered = (): string[] =>
        fs
          .readdirSync(two.here.work, { recursive: true, withFileTypes: true })
          .filter((one) => one.isFile() && one.parentPath.includes(".novelai-recovery"))
          .map((one) => fs.readFileSync(nodePath.join(one.parentPath, one.name), "utf8"));
      const NOTE = "バックアップ（同じフォルダーの .novelai-recovery）に残しました";

      test("規則で決まる設定資料に、印を残したまま書き足した", async () => {
        mergeByHand({ [CHARACTER]: character({ summary: "もう1台の紹介", updatedAt: "2026-12-03T00:00:00.000Z" }) }, () =>
          two.here.write(CHARACTER, character({ summary: "手元の紹介", updatedAt: "2026-12-02T00:00:00.000Z" }))
        );
        const hand = two.here.read(CHARACTER).replace("手元の紹介", "手元の紹介。止まっている間に書いた覚え書き");
        two.here.write(CHARACTER, hand);
        await choose();
        expect(two.here.git("ls-files", "-u").trim()).toBe("");
        expect(recovered()).toContain(hand);
        expect(screen.text()).toContain(NOTE);
      });

      test("手で合わせた作品の設定（config.json）は、上書きせずに訊く（ほかの設定資料と同じ）", async () => {
        mergeByHand({ [CONFIG]: config("もう1台") }, () => two.here.write(CONFIG, config("手元")));
        const hand = config("手で合わせた");
        two.here.write(CONFIG, hand);
        screen.picks.push("config.json", "いまの中身のまま確定");
        await choose();
        expect(two.here.read(CONFIG)).toBe(hand);
        expect(two.here.git("ls-files", "-u").trim()).toBe("");
      });

      test("2台で別々の名前に変えた話の、元の名前のファイルを作り直して書いた", async () => {
        mergeByHand({ [EPISODE]: undefined, "本文/第1話_もう1台の題.txt": episode("二行目") }, () => {
          two.here.remove(EPISODE);
          two.here.write("本文/第1話_手元の題.txt", episode("二行目"));
        });
        const hand = "元の名前で書き直した本文。\n";
        two.here.write(EPISODE, hand);
        await choose();
        expect(recovered()).toContain(hand);
        expect(screen.text()).toContain(NOTE);
      });

      test("控えを写せなければ、訊かずに片づけない（一覧で訊く）", async () => {
        mergeByHand({ [CONFIG]: config("もう1台") }, () => two.here.write(CONFIG, config("手元")));
        const hand = config("手で合わせた");
        two.here.write(CONFIG, hand);
        const write = workspace.fs.writeFile;
        workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
          if (uri.fsPath.includes(".novelai-recovery")) throw new Error("ディスクがいっぱい");
          await write(uri as never, bytes as never);
        }) as never;
        screen.picks.push(undefined);
        await choose();
        expect(two.here.read(CONFIG)).toBe(hand);
        expect(JSON.stringify(screen.quickPicks)).toContain("config.json");
      });

      test("選ばずに閉じるのを何度くり返しても、同じ中身の控えを増やさず、前からあった控えを押し出さない", async () => {
        const note = (text: string, day: number): string =>
          character({ summary: "紹介", authorNotes: text, updatedAt: `2026-12-0${day}T00:00:00.000Z` });
        mergeByHand({ [CHARACTER]: note("もう1台のメモ", 3) }, () => two.here.write(CHARACTER, note("手元のメモ", 2)));
        const stopped = two.here.read(CHARACTER);
        const target = nodePath.join(two.here.work, CHARACTER);
        two.here.write(CHARACTER, "そこにしか無い文");
        expect(await keepRecoveryCopy(target)).toBe(true);
        two.here.write(CHARACTER, stopped);
        for (let index = 0; index < 6; index += 1) await choose();
        expect(recovered().sort()).toEqual(["そこにしか無い文", stopped].sort());
      });

      test("片づける前の中身を読めなければ、無いとみなさず、訊かずに片づけない", async () => {
        mergeByHand({ [CONFIG]: config("もう1台") }, () => two.here.write(CONFIG, config("手元")));
        const hand = config("手で合わせた");
        two.here.write(CONFIG, hand);
        refuseReading(nodePath.join(two.here.work, CONFIG));
        screen.picks.push("config.json", "右の文を残す");
        await choose();
        expect(two.here.read(CONFIG)).toBe(hand);
        expect(screen.text()).toContain("config.json を読み込めなかったため、何も変更せずに中止しました");
      });

      test.each(["右の文を残す", "両方とも残す"])("読めない話で「%s」を選んでも、別ファイルも作らず、何も変えずに止める", async (choice) => {
        mergeByHand({ [EPISODE]: episode(THERE) }, () => two.here.write(EPISODE, episode(HERE)));
        const now = two.here.read(EPISODE);
        refuseReading(nodePath.join(two.here.work, EPISODE));
        screen.picks.push("第1話.txt", choice);
        await choose();
        expect(two.here.read(EPISODE)).toBe(now);
        expect(fs.readdirSync(nodePath.join(two.here.work, "本文")).sort()).toEqual(["第1話.txt", "第2話.txt"]);
        expect(screen.text()).toContain("第1話.txt を読み込めなかったため、何も変更せずに中止しました");
      });

      test("履歴の台帳を読めないときは、git の持つ行だけで書き直さない（止まってから書き足した行が落ちる）", async () => {
        mergeByHand({ [LEDGER]: '{"at":"0"}\n{"at":"there"}\n' }, () => two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n'));
        fs.appendFileSync(nodePath.join(two.here.work, LEDGER), '{"at":"止まってから"}\n');
        const now = two.here.read(LEDGER);
        refuseReading(nodePath.join(two.here.work, LEDGER));
        await choose();
        expect(two.here.read(LEDGER)).toBe(now);
      });

      test("同期の途中の「全部、新しいほうを採る」でも、読めなくなった設定資料は置き換えない", async () => {
        const note = (text: string, day: number): string =>
          character({ summary: "紹介", authorNotes: text, updatedAt: `2026-12-0${day}T00:00:00.000Z` });
        two.sendFromThere({ [CHARACTER]: note("もう1台のメモ", 3) });
        two.here.write(CHARACTER, note("手元のメモ", 2));
        const info = window.showInformationMessage;
        let hand = "";
        window.showInformationMessage = (async (message: string, ...rest: unknown[]) => {
          if (rest.includes("全部、新しいほうを採る")) {
            hand = two.here.read(CHARACTER).replace("手元のメモ", "手元のメモ。窓の間に書いた");
            two.here.write(CHARACTER, hand);
            refuseReading(nodePath.join(two.here.work, CHARACTER));
          }
          return (info as (...args: unknown[]) => Promise<unknown>)(message, ...rest);
        }) as never;
        screen.answers.push("全部、新しいほうを採る");
        screen.picks.push("右の文を残す");
        await sync();
        expect(hand).toContain("窓の間に書いた");
        expect(two.here.read(CHARACTER)).toBe(hand);
      });

      test("同期の途中の「全部、新しいほうを採る」でも、入口の窓の間に手を入れた設定資料は控えに残る", async () => {
        const note = (text: string, day: number): string =>
          character({ summary: "紹介", authorNotes: text, updatedAt: `2026-12-0${day}T00:00:00.000Z` });
        two.sendFromThere({ [CHARACTER]: note("もう1台のメモ", 3) });
        two.here.write(CHARACTER, note("手元のメモ", 2));
        const info = window.showInformationMessage;
        let hand = "";
        window.showInformationMessage = (async (message: string, ...rest: unknown[]) => {
          if (rest.includes("全部、新しいほうを採る")) {
            hand = two.here.read(CHARACTER).replace("手元のメモ", "手元のメモ。窓の間に書いた");
            two.here.write(CHARACTER, hand);
          }
          return (info as (...args: unknown[]) => Promise<unknown>)(message, ...rest);
        }) as never;
        screen.answers.push("全部、新しいほうを採る");
        await sync();
        expect(hand).toContain("窓の間に書いた");
        expect(recovered()).toContain(hand);
        expect(screen.text()).toContain(NOTE);
      });
    });

    test.each(["読める", "読めない"])("もう1台が新しく足した話へ、止まっている間に書き足していても、書き足した文を残す（%s）", async (state) => {
      two.sendFromThere({ "本文/旧章/第3話.txt": "三話。\n", "本文/旧章/第4話.txt": "四話。\n" });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      mergeByHand({ "本文/旧章/第5話.txt": "もう1台の五話。\n" }, () =>
        two.here.git("mv", two.inRepo("本文/旧章"), two.inRepo("本文/新章"))
      );
      const written = "もう1台の五話。\n止まっている間に書き足した。\n";
      two.here.write("本文/新章/第5話.txt", written);
      if (state === "読めない") refuseReading(nodePath.join(two.here.work, "本文/新章/第5話.txt"));
      await choose();
      expect(two.here.read("本文/新章/第5話.txt")).toBe(written);
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
      expect(two.here.git("show", `:${two.inRepo("本文/新章/第5話.txt")}`)).toBe(written);
    });

    test("もう1台が消した話：残すほうも、消すほうも選べる", async () => {
      const setUp = (): void =>
        mergeByHand({ [EPISODE]: undefined }, () => two.here.write(EPISODE, episode(HERE)));
      setUp();
      screen.picks.push("第1話.txt", "左の文を残す");
      await choose();
      expect(two.here.read(EPISODE)).toBe(episode(HERE));
      expect(screen.text()).toContain(DONE);
      const items = screen.quickPicks.at(-1)?.items ?? [];
      expect(items.find((one) => one.label.includes("右の文"))?.description).toBe("もう1台では、この話を削除しています");
      // 片方が無いので、別のファイルへ残すものが無い
      expect(items.some((one) => one.label.includes("両方とも残す"))).toBe(false);

      two = template.copy();
      setUp();
      screen.picks.push("第1話.txt", "右の文を残す");
      await choose();
      expect(two.here.exists(EPISODE)).toBe(false);
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
    });

    test("版はあるのに中身を読めなかったファイル（大きな写真など）を、「消した」と読まない", async () => {
      const cover = "表紙.png";
      const png = (one: number): string => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, one, 0xff]) as unknown as string;
      mergeByHand({ [cover]: png(1) }, () => two.here.write(cover, png(2)));
      const unreadable: typeof runGit = async (args, cwd, timeout, options) =>
        args[0] === "show" ? { code: -1, stdout: "", stderr: "" } : runGit(args, cwd, timeout, options);
      screen.picks.push(cover, "右の文を残す");
      await resolveWorkConflicts(two.works[0], { provider, run: unreadable });
      expect(screen.quickPicks.at(-1)?.items.map((one) => one.description).join()).not.toContain("削除しています");
      expect(two.here.bytes(cover).equals(png(1) as unknown as Buffer)).toBe(true);
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
    });

    test("自分で直すを選ぶと、消す行と、そのあと押す所を言う", async () => {
      mergeByHand({ [EPISODE]: episode(THERE) }, () => two.here.write(EPISODE, episode(HERE)));
      screen.picks.push("第1話.txt", "自分で直す");
      await choose();
      expect(screen.text()).toContain(
        "この話には、2台の文が両方入ったままです。不要なほうの文と、「<<<<<<<」「=======」「>>>>>>>」の行を消して保存してください。"
      );
      expect(screen.text()).toContain("いまの原稿のまま確定");
    });

    test("作品の設定を訊いている途中で落ちたあとは、「2台の文が両方入った」と言わず、このパソコンの内容だけだと言う", async () => {
      const mine = config("手元");
      mergeByHand({ [CONFIG]: config("もう1台") }, () => two.here.write(CONFIG, mine));
      // 訊く前に、このパソコンの中身を置いてある（`keepWorkConfigReadable`）。そこで落ちた形
      two.here.git("checkout", "--ours", "--", two.inRepo(CONFIG));
      screen.picks.push("config.json", "自分で直す");
      await choose();
      expect(two.here.read(CONFIG)).toBe(mine);
      const said = JSON.stringify([screen.shown, screen.quickPicks]);
      expect(said).not.toContain("両方入った");
      expect(said).not.toContain("<<<<<<<");
      expect(screen.text()).toContain("config.json に入っているのは、このパソコンの内容だけです。残したい形に直して保存してください。");
      expect(screen.text()).toContain("「残す文を選ぶ」で「いまの中身のまま確定」を選びます。");

      // 自分で直したあとは、もうこのパソコンの内容だけではない
      two.here.write(CONFIG, config("手で合わせた"));
      screen.reset();
      screen.picks.push("config.json", "いまの中身のまま確定");
      await choose();
      expect(JSON.stringify(screen.quickPicks)).not.toContain("このパソコンの内容だけ");
      expect(two.here.read(CONFIG)).toBe(config("手で合わせた"));
      expect(two.here.git("ls-files", "-u").trim()).toBe("");
    });
  });

  describe("競合の印ごと記録・送信されてしまった話", () => {
    const marked = (upper: string, lower: string): string =>
      `一行目\n<<<<<<< Updated upstream\n${upper}\n=======\n${lower}\n>>>>>>> Stashed changes\n三行目\n四行目\n五行目\n六行目\n`;

    test("受け取った側のパソコンでも選んで直せる。左右は「前に取り込んだ文」「書きかけだった文」と言う", async () => {
      two.sendFromThere({ [EPISODE]: marked(THERE, HERE) });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      screen.picks.push("第1話.txt", "右の文を残す（書きかけだった文）");
      await choose(two.work);
      expect(shownSides(provider)).toEqual({ left: episode(THERE), right: episode(HERE) });
      const rows = screen.quickPicks.flatMap((one) => one.items.map((item) => [item.label, item.description, item.detail]));
      const texts = JSON.stringify([rows, screen.shown, screen.executed.map((one) => one.args.at(2))]);
      expect(texts).not.toContain("このパソコン");
      expect(texts).not.toContain("もう1台");
      expect(two.here.read(EPISODE)).toBe(episode(HERE));
      await sync();
      expect(two.remoteText(EPISODE)).toBe(episode(HERE));
      expect(two.here.read(EPISODE)).not.toMatch(MARKERS);
    });

    test("［保存・同期］は止めずに、2台の文が両方入ったままの話を知らせ、［残す文を選ぶ］を出す", async () => {
      two.here.write(EPISODE, marked(THERE, HERE));
      two.here.git("commit", "-qam", "印ごと記録した");
      two.here.write(OTHER_EPISODE, "続きを書いた。\n");
      screen.answers.push("残す文を選ぶ");
      await sync();
      expect(two.remoteText(OTHER_EPISODE)).toBe("続きを書いた。\n");
      expect(screen.text()).toContain("第1話.txt に、2台の文が両方入ったままです。");
      await vi.waitFor(() =>
        expect(screen.executed.filter((one) => one.command === "novelai.resolveConflicts")).toEqual([
          { command: "novelai.resolveConflicts", args: [{ type: "work", work: two.work }] },
        ])
      );

      // 同期するものが無いときも、同じことを言う
      screen.shown.length = 0;
      await sync();
      expect(screen.text()).toContain("第1話.txt に、2台の文が両方入ったままです。");
    });

    test.each([
      ["左", "上"],
      ["右", "上"],
      ["両方", "上"],
      ["左", "下"],
      ["右", "下"],
      ["両方", "下"],
    ])("この PC で片づけた話を、もう1台が印を残したまま直していても、抜けられる（%s・もう1台が直したのは%sの文）", async (side, where) => {
      two.sendFromThere({ [EPISODE]: marked(THERE, HERE) });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      two.here.write(EPISODE, episode(HERE));
      const other = where === "上" ? marked(`${THERE}。もっと直した`, HERE) : marked(THERE, `${HERE}。もっと直した`);
      two.sendFromThere({ [EPISODE]: other });
      screen.picks.push(side === "両方" ? "両方とも残す" : `${side}の文を残す`);
      await sync();
      expect(screen.text()).not.toContain("決められませんでした");
      expect(shownSides(provider)).toEqual({ left: episode(HERE), right: other });
      expect(two.here.read(EPISODE)).toBe(side === "右" ? other : episode(HERE));
      expect(two.remoteText(EPISODE)).toBe(side === "右" ? other : episode(HERE));
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
      // 印の残った側を選んだときは、そのことを知らせる
      expect(screen.text().includes("2台の文が両方入ったままです。")).toBe(side === "右");
    });

    test.each(["左", "右"])("印の残った話の別の行を2台で直したら、前の印には触らずに、選んだ側の版を丸ごと残す（%s）", async (side) => {
      two.sendFromThere({ [EPISODE]: marked(THERE, HERE) });
      two.here.git("merge", "-q", "--ff-only", "origin/main");
      const mine = marked(THERE, HERE).replace("六行目", "手元で直した六行目");
      const other = marked(THERE, HERE).replace("六行目", "もう1台が直した六行目");
      two.sendFromThere({ [EPISODE]: other });
      two.here.write(EPISODE, mine);
      screen.picks.push(`${side}の文を残す`);
      await sync();
      // 前の印の左右は、このパソコン・もう1台と同じ向きとは限らない。一緒に片側へ決めない
      expect(shownSides(provider)).toEqual({ left: mine, right: other });
      expect(two.here.read(EPISODE)).toBe(side === "左" ? mine : other);
      expect(two.remoteText(EPISODE)).toBe(side === "左" ? mine : other);
      expect(screen.text()).toContain("第1話.txt に、2台の文が両方入ったままです。");
    });

    test("2台の文の境目が決められないとき（「=======」の行が2つ）は、分けずに手で直すよう案内する。原稿は変えない", async () => {
      const text = marked("第二章\n=======\n大事な段落", HERE);
      two.here.write(EPISODE, text);
      two.here.git("commit", "-qam", "印ごと記録した");
      screen.picks.push("第1話.txt", "左の文を残す");
      await choose(two.work);
      expect(two.here.read(EPISODE)).toBe(text);
      expect(screen.text()).toContain("2台の文を分けられませんでした");
    });

    test("作品の設定（config.json）・設定資料に印ごと記録されていても、選んで直せる（作品が開けない形から抜ける）", async () => {
      const both = (upper: string, lower: string): string =>
        `<<<<<<< Updated upstream\n${upper}=======\n${lower}>>>>>>> Stashed changes\n`;
      two.here.write(CONFIG, both(config("前の分"), config("書きかけ")));
      two.here.write(
        CHARACTER,
        both(
          character({ summary: "前の紹介", updatedAt: "2026-12-03T00:00:00.000Z" }),
          character({ summary: "書きかけの紹介", updatedAt: "2026-12-04T00:00:00.000Z" })
        )
      );
      two.here.git("commit", "-qam", "印ごと記録した");
      await sync();
      expect(screen.text()).toContain("2台の文が両方入ったままです。");
      screen.picks.push("config.json", "右の文を残す", "char_001.json", "左の文を残す");
      await choose(two.work);
      expect(two.here.read(CONFIG)).toBe(config("書きかけ"));
      expect(JSON.parse(two.here.read(CHARACTER))).toMatchObject({ summary: "前の紹介" });
      expect(screen.text()).toContain(DONE);
    });

    test("本文の中の「=======」の飾りの行だけでは、知らせない", async () => {
      two.here.write(EPISODE, "一行目\n=======\n三行目\n");
      await sync();
      expect(screen.text()).not.toContain("2台の文が両方入ったまま");
    });
  });
});

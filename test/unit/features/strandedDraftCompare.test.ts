import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import iconv from "iconv-lite";
import { runGit } from "../../../src/core/git";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { PREVIOUS_VERSIONS_DIR } from "../../../src/core/previousVersions";
import { scanWork } from "../../../src/core/scanner";
import { setBodyWriteGuard } from "../../../src/core/textFile";
import { chooseLeftDraft } from "../../../src/features/strandedDraftCompare";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { workspace } from "../support/vscodeStub";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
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
 * 同期の退避に残った文を、話ごとに今の本文と並べて見せる画面（設計書5.5.18 ①。作者の決定 D0080）。
 * 本物の git・本物のファイルで、作品＝置き場と書庫の両方を通す。
 *
 * 見ること：右が本物の本文になるのは、差分の画面で保存しても触っていない所が変わらない話だけ。取り出しは新しい
 * ファイルを作るだけ。どの道でも、話のファイルと退避の一覧は変わらない。
 */

const screen = useRealFilesAndScreen();
const DRAFT = "退避に残った二行目";
const EXTRACT = "別ファイルに取り出す";

type OpenedUri = { scheme: string; path: string; fsPath: string };

describe.each(PLACE_SHAPES)("退避の文の画面（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let provider: ConflictContentProvider;
  /** VS Code が開いている字。無ければファイルのとおり（UTF-8 で読む） */
  let opened: { text: string; dirty: boolean } | undefined;

  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    provider = new ConflictContentProvider();
    useConflictProvider(provider);
    opened = undefined;
    Object.assign(workspace, {
      openTextDocument: async (uri: OpenedUri) => ({
        uri,
        isDirty: opened?.dirty ?? false,
        getText: () => opened?.text ?? fs.readFileSync(uri.fsPath, "utf8").replace(/^\uFEFF/, ""),
      }),
    });
    two = template.copy();
  }, 60_000);

  afterEach(() => {
    useConflictProvider(undefined);
    setBodyWriteGuard(undefined);
    delete (workspace as unknown as Record<string, unknown>).openTextDocument;
  });

  /** `changes` を書いて退避し、原稿はもとへ戻す。`at` は退避を作った時刻 */
  function leave(changes: Record<string, string | Uint8Array>, at = new Date(2026, 11, 24, 3, 36)): void {
    for (const [file, body] of Object.entries(changes)) two.here.write(file, body);
    const stamp = `${Math.floor(at.getTime() / 1000)} +0900`;
    const before = process.env.GIT_COMMITTER_DATE;
    process.env.GIT_COMMITTER_DATE = stamp;
    try {
      const kept = two.here.git("stash", "create", "autostash").trim();
      two.here.git("checkout", "--", ":/");
      two.here.git("stash", "store", "-m", "autostash", kept);
    } finally {
      if (before === undefined) delete process.env.GIT_COMMITTER_DATE;
      else process.env.GIT_COMMITTER_DATE = before;
    }
  }
  /** もとの本文を差し替えて記録する */
  function commitEpisode(body: string | Uint8Array): void {
    two.here.write(EPISODE, body);
    two.here.git("commit", "-qam", "もとの本文");
  }
  const choose = async (): Promise<void> => {
    await chooseLeftDraft(two.here.work, runGit);
    // 知らせのボタンは、出した側が待たずに動かす
    await vi.waitFor(() => expect(screen.shown.length).toBeGreaterThan(0));
  };
  const diff = () => {
    const found = screen.executed.filter((one) => one.command === "vscode.diff").at(-1);
    if (!found) return undefined;
    const [left, right, title] = found.args as [OpenedUri, OpenedUri, string];
    const textOf = (uri: OpenedUri): string => provider.provideTextDocumentContent(uri as never);
    return { left, right, title, leftText: textOf(left), rightText: textOf(right) };
  };
  /** 一覧に並んだ話（「取りやめる」の行を除く） */
  const rows = () => screen.quickPicks[0].items.filter((one) => !one.label.includes("取りやめる"));
  const stashes = (): string => two.here.git("stash", "list", "--format=%H %gs");
  const copies = (): string[] => {
    const folder = nodePath.join(two.here.work, PREVIOUS_VERSIONS_DIR);
    return fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
  };

  test("今の本文に無い文が残っている話だけを並べ、選ぶと左に退避の文・右に本物の本文を開く。原稿も退避も変えない", async () => {
    leave({ [EPISODE]: episode(DRAFT), [OTHER_EPISODE]: "別の話の書きかけ。\n" });
    // 2話目の書きかけは、もう今の本文に入っている
    two.here.write(OTHER_EPISODE, "別の話の書きかけ。\n続き。\n");
    const before = two.here.bytes(EPISODE);
    const kept = stashes();
    screen.picks.push("第1話");
    await choose();

    expect(rows().map((one) => [one.label, one.description, one.detail])).toEqual([
      ["第1話", "2026-12-24 03:36 の退避", two.inRepo(EPISODE)],
    ]);
    const shown = diff();
    expect(shown?.leftText).toBe(episode(DRAFT));
    expect(shown?.right.scheme).toBe("file");
    expect(nodePath.resolve(shown?.right.fsPath ?? "").toLowerCase()).toBe(
      nodePath.resolve(two.here.work, EPISODE).toLowerCase()
    );
    expect(shown?.title).toBe("第1話：退避の文 ↔ 今の本文");
    expect(two.here.bytes(EPISODE).equals(before)).toBe(true);
    expect(stashes()).toBe(kept);
    expect(copies()).toEqual([]);
  });

  test("左の名前は .txt・.md で終わらせない（終わると差分まで原稿エディターで開き、矢印が出ない）", async () => {
    leave({ [EPISODE]: episode(DRAFT) });
    screen.picks.push("第1話");
    await choose();
    expect(diff()?.left.scheme).toBe("novelai-conflict");
    expect(diff()?.left.path).not.toMatch(/\.(txt|md)$/i);
  });

  test("退避が2つあれば、新しい順に、いつの物かを添えて並べる", async () => {
    leave({ [EPISODE]: episode("古い書きかけ") }, new Date(2026, 11, 20, 1, 2));
    leave({ [EPISODE]: episode("新しい書きかけ") }, new Date(2026, 11, 24, 3, 36));
    screen.picks.push("2026-12-20");
    await choose();
    expect(rows().map((one) => one.description)).toEqual([
      "2026-12-24 03:36 の退避",
      "2026-12-20 01:02 の退避",
    ]);
  });

  const mixed = "一行目\r\n二行目\n三行目\n";
  const marked = "一行目\n<<<<<<< HEAD\nこちら\n=======\nあちら\n>>>>>>> origin/main\n三行目\n";
  test.each<[string, (now: () => string) => void | Promise<void>, string, string | undefined]>([
    ["Shift_JIS", () => two.here.write(EPISODE, iconv.encode("一行目\r\n二行目\r\n", "Shift_JIS")), "Shift_JIS", "一行目\n二行目\n"],
    ["改行の混ざった", () => two.here.write(EPISODE, mixed), "改行コード", mixed.replace(/\r/g, "")],
    ["競合の印のある", () => two.here.write(EPISODE, marked), "印", marked],
    ["編集者が校閲中の", () => setBodyWriteGuard(async () => "校閲中です"), "校閲中", episode("二行目")],
    ["未保存の字のある", () => void (opened = { text: "まだ保存していない字\n", dirty: true }), "未保存の文字", "まだ保存していない字\n"],
    ["VS Code が別の文字コードで開く", () => void (opened = { text: "荳?陦檎岼\n", dirty: false }), "編集していない箇所", episode("二行目")],
    ["今の本文が無い", () => two.here.remove(EPISODE), "ファイルがない", ""],
  ])("%s話は、右も読むだけにして、理由を出す", async (_name, arrange, reason, right) => {
    leave({ [EPISODE]: episode(DRAFT) });
    await arrange(() => two.here.read(EPISODE));
    const before = two.here.exists(EPISODE) ? two.here.bytes(EPISODE) : undefined;
    screen.picks.push("第1話");
    await choose();
    expect(diff()?.right.scheme).toBe("novelai-conflict");
    expect(diff()?.rightText).toBe(right);
    expect(screen.text()).toContain(reason);
    expect(screen.buttons).toContain(EXTRACT);
    if (before) expect(two.here.bytes(EPISODE).equals(before)).toBe(true);
    else expect(two.here.exists(EPISODE)).toBe(false);
  });

  test("頭に BOM のある CRLF の話は、右を本物の本文で開く", async () => {
    commitEpisode("\uFEFF一行目\r\n二行目\r\n");
    leave({ [EPISODE]: `\uFEFF一行目\r\n${DRAFT}\r\n` });
    screen.picks.push("第1話");
    await choose();
    expect(diff()?.leftText).toBe(`一行目\n${DRAFT}\n`);
    expect(diff()?.right.scheme).toBe("file");
  });

  test("UTF-16 の退避の文は、化けた字で並べず、取り出しだけを出す", async () => {
    commitEpisode(Buffer.from("\uFEFF一行目\r\n二行目\r\n", "utf16le"));
    leave({ [EPISODE]: Buffer.from(`\uFEFF一行目\r\n${DRAFT}\r\n`, "utf16le") });
    screen.picks.push("第1話");
    await choose();
    expect(diff()).toBeUndefined();
    expect(screen.text()).toContain("文字コードを読み取れない");
    expect(screen.buttons).toContain(EXTRACT);
  });

  test("知らせに答えるまで、下の帯に開き直す口を1つだけ出す", async () => {
    const { window } = await import("../support/vscodeStub");
    const original = window.createStatusBarItem;
    let shown = 0;
    let most = 0;
    let made = 0;
    window.createStatusBarItem = () => ({
      ...original(),
      show: () => void ((made += 1), (shown += 1), (most = Math.max(most, shown))),
      dispose: () => void (shown -= 1),
    });
    try {
      leave({ [EPISODE]: episode(DRAFT) });
      screen.picks.push("第1話");
      await choose();
      // 押さずに閉じた形（代わりの画面は、答えが無ければすぐ閉じる）
      await vi.waitFor(() => expect(shown).toBe(0));
      expect([made, most]).toEqual([1, 1]);
    } finally {
      window.createStatusBarItem = original;
    }
  });

  test("今の本文を読めなければ、空の本文と並べず、取り出しだけを出す", async () => {
    leave({ [EPISODE]: episode(DRAFT) });
    // 一覧を作るときは読めて、並べる直前に読めなくなった
    screen.picks.push("第1話");
    const pick = (await import("../support/vscodeStub")).window as unknown as { showQuickPick: (...args: unknown[]) => Promise<unknown> };
    const original = pick.showQuickPick;
    pick.showQuickPick = async (...args) => {
      const picked = await original(...args);
      const { vscodeFileReaderForTests } = await import("../../../src/core/fileRead");
      setFileReaderForTests(vscodeFileReaderForTests());
      refuseReading(nodePath.join(two.here.work, EPISODE));
      return picked;
    };
    await choose();
    expect(diff()).toBeUndefined();
    expect(screen.text()).toContain("今の本文を読み込めない");
    expect(screen.buttons).toContain(EXTRACT);
  });

  test("［別ファイルに取り出す］は、元のバイトのまま「以前のバージョン」へ新しく作る。同じ名前があれば番号を足し、話には数えない", async () => {
    const sjis = (text: string): Buffer => iconv.encode(text, "Shift_JIS");
    commitEpisode(sjis("一行目\r\n二行目\r\n"));
    const draft = sjis(`一行目\r\n「ソ」と表示した${DRAFT}\r\n`);
    leave({ [EPISODE]: draft });
    const before = two.here.bytes(EPISODE);
    const kept = stashes();
    const episodes = (await scanWork(two.work)).episodes.map((one) => one.fileName);
    const first = "第1話（退避の文 2026-12-24 0336）.txt";
    const taken = `${PREVIOUS_VERSIONS_DIR}/${first}`;
    two.here.write(taken, "前からある物");

    screen.picks.push("第1話");
    screen.answers.push(EXTRACT);
    await choose();
    await vi.waitFor(() => expect(copies()).toHaveLength(2));
    await vi.waitFor(() => expect(screen.buttons).toContain("開く"));

    expect(diff()?.leftText).toBe(`一行目\n「ソ」と表示した${DRAFT}\n`);
    const second = "第1話（退避の文 2026-12-24 0336 2）.txt";
    expect(copies()).toEqual([second, first].sort());
    expect(two.here.read(taken)).toBe("前からある物");
    expect(two.here.bytes(`${PREVIOUS_VERSIONS_DIR}/${second}`).equals(draft)).toBe(true);
    expect(two.here.bytes(EPISODE).equals(before)).toBe(true);
    expect(stashes()).toBe(kept);
    expect((await scanWork(two.work)).episodes.map((one) => one.fileName)).toEqual(episodes);
  });

  test("もう残っていなければ、一覧を出さずにそう言う。退避の一覧を読めないときは「無い」と言わない", async () => {
    await choose();
    expect(screen.quickPicks).toEqual([]);
    expect(screen.text()).toContain("もうありません");
    screen.shown.length = 0;
    await chooseLeftDraft(two.here.work, async (args, ...rest) =>
      args[0] === "stash" ? { code: -1, stdout: "", stderr: "" } : runGit(args, ...rest)
    );
    expect(screen.text()).toContain("確認できませんでした");
    expect(screen.text()).not.toContain("もうありません");
  });
});

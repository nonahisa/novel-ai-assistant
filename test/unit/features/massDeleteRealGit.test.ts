import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import { listCommits, planRestore, restoreToCommit } from "../../../src/core/gitHistory";
import { commitAll } from "../../../src/core/gitSetup";
import type { WorkEntry } from "../../../src/models/types";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { finishReviewAndReturn, publishLedger } from "../../../src/features/finishReview";
import { checkDeletionBeforeSend, commitAllAsking } from "../../../src/features/massDeletionAsk";
import { setUpAndPush } from "../../../src/features/shareWithEditor";
import { configureTestRepo, git } from "../support/gitTemplate";
import { useRealFilesAndScreen } from "../support/twoMachines";
import { window, workspace } from "../support/vscodeStub";
import { removeTempFolder } from "../support/tempFolder";
import { slowGitTests } from "../support/slowGit";

slowGitTests();

/**
 * まとめて消えた形を、記録・送信の前に作者へ確かめる（設計書5.5.22）。**本物の git** で見る。
 *
 * フォルダーが読めない・一覧が空・本当に無い、のどれでも、最後はここで止まる。ふつうの1話の削除・改名・
 * 章のフォルダーへの移動では止めない。
 */

// 編集者へ渡す・返却は VS Code の口からもファイルを見るので、そちらも本物のディスクへ向ける
useRealFilesAndScreen();

let base: string;
let here: string;
/** 窓に出た文（題・中身・ボタン）と、返す答え。関数なら窓を出している間に走らせる */
let asked: { message: string; detail: string; buttons: string[] }[] = [];
let answers: (string | (() => string | undefined))[] = [];

beforeEach(() => {
  // 下ごしらえ（`setup.ts`）が作り物に固定する読み口を、本物のディスクへ戻す
  setFileReaderForTests(undefined);
  asked = [];
  answers = [];
  Object.assign(window, {
    showWarningMessage: async (message: string, options: { detail?: string }, ...buttons: string[]) => {
      asked.push({ message, detail: options.detail ?? "", buttons });
      const next = answers.shift();
      return typeof next === "function" ? next() : next;
    },
  });
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yomenai_"));
  git(base, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  git(base, "clone", "--quiet", "origin.git", "here");
  here = nodePath.join(base, "here");
  configureTestRepo(here);
  git(here, "checkout", "--quiet", "-B", "main");
});
afterEach(() => removeTempFolder(base));

const write = (relative: string, text: string): void => {
  const target = nodePath.join(here, ...relative.split("/"));
  fs.mkdirSync(nodePath.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
};
const drop = (relative: string): void => fs.rmSync(nodePath.join(here, ...relative.split("/")), { recursive: true });
const move = (from: string, to: string): void => {
  fs.mkdirSync(nodePath.dirname(nodePath.join(here, to)), { recursive: true });
  fs.renameSync(nodePath.join(here, from), nodePath.join(here, to));
};
const bodyOf = (number: number): string => `第${number}話の本文。\n${`${number}の場面が続く。\n`.repeat(20)}`;
const story = (number: number, folder = "本文"): string => `${folder}/第${number}話.txt`;
/** 話を書いて記録し、GitHub 役へ送っておく */
function sent(paths: string[]): void {
  paths.forEach((one, index) => write(one, bodyOf(index + 1)));
  git(here, "add", "-A");
  git(here, "commit", "--quiet", "-m", "最初の記録");
  git(here, "push", "--quiet", "-u", "origin", "main");
}
const many = (n: number, folder?: string): string[] => Array.from({ length: n }, (_, i) => story(i + 1, folder));
const head = (): string => git(here, "rev-parse", "HEAD").trim();
const record = () => commitAllAsking(here, "記録", runGit, "send");

describe("記録の前", () => {
  test("全部の話が消えていたら訊く。［消していない］なら記録せず、消したことにした印も残さない", async () => {
    sent(many(10));
    const before = head();
    drop("本文");
    answers = ["消していない（同期をやめる）"];
    const result = await record();
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toBe("原稿が10話、この端末で見つからなくなっています。");
    expect(asked[0].detail).toContain("・第1話\n");
    expect(asked[0].detail).toMatch(/ほか 2話$/);
    expect(asked[0].buttons).toEqual(["消していない（同期をやめる）", "自分で消した（同期する）"]);
    expect(result.ok).toBe(false);
    expect(result.massDeletion?.stories).toHaveLength(10);
    expect(head()).toBe(before);
    expect(git(here, "diff", "--cached", "--name-only", "--diff-filter=D").trim()).toBe("");
  });

  test("窓を押さずに閉じても、記録しない", async () => {
    sent(many(3));
    drop("本文");
    expect((await record()).ok).toBe(false);
  });

  test("［自分で消した］なら記録し、そのまま送る前にもう一度は訊かない", async () => {
    sent(many(4));
    drop("本文");
    answers = ["自分で消した（同期する）"];
    expect(await record()).toMatchObject({ ok: true });
    expect(await checkDeletionBeforeSend(here, runGit, true)).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  test("書庫の1作品だけ・1つの章だけが丸ごと消えたときも訊く", async () => {
    sent([...many(20, "作品A/本文"), ...many(2, "作品B/本文"), ...many(3, "作品A/本文/第二章")]);
    drop("作品B/本文");
    await record();
    expect(asked[0].message).toContain("原稿が2話、");
    git(here, "checkout", "--", ".");
    drop("作品A/本文/第二章");
    await record();
    expect(asked[1].message).toContain("原稿が3話、");
  });

  test("作品のフォルダーから呼び、git の設定で道が「呼んだフォルダーから」になっていても、書庫ぜんぶを見る", async () => {
    sent([...many(3, "作品A/本文"), ...many(3, "作品B/本文")]);
    git(here, "config", "diff.relative", "true");
    const inWorkA = nodePath.join(here, "作品A");
    drop("作品B/本文");
    answers = ["消していない（同期をやめる）"];
    expect((await commitAllAsking(inWorkA, "記録", runGit, "send")).ok).toBe(false);
    drop("作品A/本文");
    answers = ["消していない（同期をやめる）"];
    expect((await commitAllAsking(inWorkA, "記録", runGit, "send")).ok).toBe(false);
    expect(asked.map((one) => /\d+話/.exec(one.message)?.[0])).toEqual(["3話", "6話"]);
    git(here, "add", "-A");
    git(here, "commit", "--quiet", "-m", "ほかの道の記録");
    expect((await checkDeletionBeforeSend(inWorkA, runGit, false))?.reason).toContain("原稿が6話、");
  });

  test("1話の削除・改名・並べ替え・章のフォルダーへの移動では訊かない", async () => {
    sent(many(8));
    drop(story(8));
    move(story(1), "本文/第1話 出会い.txt");
    move(story(2), "本文/tmp.txt");
    move(story(3), story(2));
    move("本文/tmp.txt", story(3));
    for (const number of [4, 5, 6]) move(story(number), story(number, "本文/第二章"));
    expect(await record()).toMatchObject({ ok: true });
    expect(asked).toEqual([]);
  });

  test("書き出しだけの1話に題を付けて書き進めても、消えたと数えない", async () => {
    write(story(1), "あ\n");
    git(here, "add", "-A");
    git(here, "commit", "--quiet", "-m", "最初の記録");
    drop(story(1));
    write("本文/第1話 出会い.txt", bodyOf(1));
    expect(await record()).toMatchObject({ ok: true });
    expect(asked).toEqual([]);
  });
});

describe("窓を出している間に、手元が変わったとき", () => {
  test("話が戻ったら、戻った話は消さずに記録する", async () => {
    sent(many(6));
    for (const number of [1, 2, 3, 4]) drop(story(number));
    answers = [
      () => {
        for (const number of [1, 2, 3]) write(story(number), bodyOf(number));
        return "自分で消した（同期する）";
      },
    ];
    expect(await record()).toMatchObject({ ok: true });
    expect(asked).toHaveLength(1);
    expect(git(here, "ls-files", "-z").split("\0").filter(Boolean)).toHaveLength(5);
  });

  test("別の話も消えていたら、もう一度訊く", async () => {
    sent(many(6));
    for (const number of [1, 2, 3]) drop(story(number));
    answers = [
      () => {
        drop(story(4));
        return "自分で消した（同期する）";
      },
      "消していない（同期をやめる）",
    ];
    expect((await record()).ok).toBe(false);
    expect(asked.map((one) => /\d+話/.exec(one.message)?.[0])).toEqual(["3話", "4話"]);
  });
});

/** ほかの道（VS Code のソース管理など）で、消えた形のまま記録された */
function recordedElsewhere(): void {
  sent(many(5));
  drop("本文");
  git(here, "add", "-A");
  git(here, "commit", "--quiet", "-m", "ほかの道の記録");
}
/** GitHub 役にある話の数 */
const storiesOnGithub = (): number =>
  git(here, "ls-remote", "origin", "main") === ""
    ? 0
    : git(nodePath.join(base, "origin.git"), "ls-tree", "-r", "-z", "--name-only", "main")
        .split("\0")
        .filter((one) => one.startsWith("本文/")).length;

describe("送る前（記録済みで、まだ送っていない分）", () => {
  test("押した同期では訊き、［消していない］なら止める", async () => {
    recordedElsewhere();
    answers = ["消していない（同期をやめる）"];
    const reason = (await checkDeletionBeforeSend(here, runGit, true))?.reason;
    expect(reason).toContain("原稿が5話、削除された形で記録に入っているため、同期を中止しました。GitHub からは削除されていません");
    // もう記録に入っているので「変更を破棄」では戻らない。言った「復元」で本当に戻ることも見る
    expect(reason).toContain("「復元」で、削除される前の日時を選んでください");
    expect(reason).not.toContain("変更を破棄");
    answers = ["自分で消した（同期する）"];
    expect(await checkDeletionBeforeSend(here, runGit, true)).toBeUndefined();
    // 回線が無くて送れなかったあとの、自動の送り直しでは止めない
    expect(await checkDeletionBeforeSend(here, runGit, false)).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  test("止めたあとの知らせのとおり「復元」で戻せば、話が戻り、次は止めずに送れる", async () => {
    recordedElsewhere();
    const [, before] = await listCommits(here, 10, runGit);
    expect(await restoreToCommit(here, before.id, await planRestore(here, before.id, runGit), runGit)).toEqual({ ok: true });
    expect((await commitAll(here, "戻した", runGit)).ok).toBe(true);
    expect(fs.readdirSync(nodePath.join(here, "本文"))).toHaveLength(5);
    expect(await checkDeletionBeforeSend(here, runGit, false)).toBeUndefined();
  });

  test("自動の道では、訊かずに送らず、件数と題を言う", async () => {
    recordedElsewhere();
    const stop = await checkDeletionBeforeSend(here, runGit, false);
    expect(stop?.reason).toContain("原稿が5話、削除された形で記録に入っているため、GitHub への自動の送信を中止しました");
    expect(stop?.reason).toContain("・第1話");
    expect(stop?.lasting).toBe(true);
    expect(asked).toEqual([]);
  });

  test("消していなければ何も言わない。もう1台が足した話を、こちらが消したと数えない", async () => {
    sent(many(2));
    git(base, "clone", "--quiet", "origin.git", "there");
    const there = nodePath.join(base, "there");
    configureTestRepo(there);
    for (const number of [3, 4, 5, 6]) fs.writeFileSync(nodePath.join(there, "本文", `第${number}話.txt`), bodyOf(number));
    git(there, "add", "-A");
    git(there, "commit", "--quiet", "-m", "もう1台");
    git(there, "push", "--quiet");
    write(story(1), "手元の直し\n");
    git(here, "commit", "--quiet", "-am", "手元");
    git(here, "fetch", "--quiet");
    expect(await checkDeletionBeforeSend(here, runGit, false)).toBeUndefined();
  });

  test("調べられなければ、送らない", async () => {
    write(story(1), "あ\n");
    git(here, "add", "-A");
    git(here, "commit", "--quiet", "-m", "送り先と比べられない");
    expect(await checkDeletionBeforeSend(here, runGit, false)).toMatchObject({
      reason: expect.stringContaining("確認できなかった"),
      lasting: false,
    });
  });
});

describe("編集者へ渡す送信（記録済みで、まだ送っていない分）", () => {
  const work = { id: "w", title: "作品", folderPath: "使わない" } as WorkEntry;
  const send = (askDeletion: boolean) => setUpAndPush(work, here, { run: runGit, askDeletion });

  test("押した受け渡しでは訊き、［消していない］なら送らない。［自分で消した］なら送る", async () => {
    recordedElsewhere();
    answers = ["消していない（渡すのをやめる）"];
    expect(await send(true)).toMatchObject({
      ok: false,
      stopped: true,
      detail:
        "原稿が5話、削除された形で記録に入っているため、編集者へは渡していません。" +
        "作品の話を戻してから、もう一度「編集者へ受け渡し」を押してください。",
    });
    expect(storiesOnGithub()).toBe(5);
    answers = ["自分で消した（渡す）"];
    expect((await send(true)).ok).toBe(true);
    expect(storiesOnGithub()).toBe(0);
  });

  test("写しにまだ記録していない形でも、渡すときの言い方で訊き、断ったら作品の側の戻し方を言う", async () => {
    sent(many(5));
    drop("本文");
    answers = ["消していない（渡すのをやめる）"];
    const result = await send(true);
    expect(asked[0].detail).toContain("このまま渡すと、編集者のパソコンからも、次の受け取りで削除されます。");
    expect(asked[0].buttons).toEqual(["消していない（渡すのをやめる）", "自分で消した（渡す）"]);
    expect(result).toMatchObject({
      ok: false,
      stopped: true,
      detail:
        "原稿が5話、この端末で見つからなくなっているため、編集者へは渡していません。" +
        "作品の話を戻してから、もう一度「編集者へ受け渡し」を押してください。",
    });
    expect(storiesOnGithub()).toBe(5);
  });

  test("自動の送り返しでは、訊かずに送らず、押す所を言う", async () => {
    recordedElsewhere();
    const result = await send(false);
    expect(result).toMatchObject({ ok: false, stopped: true });
    expect(result.detail).toContain("「編集者へ受け渡し」を押すと、確認してから進めます");
    expect(asked).toEqual([]);
    expect(storiesOnGithub()).toBe(5);
  });

  test("初めて送るとき（向こうにまだ何も無い）は、比べる相手が無いことを理由に止めない", async () => {
    many(3).forEach((one, index) => write(one, bodyOf(index + 1)));
    expect((await send(true)).ok).toBe(true);
    expect(asked).toEqual([]);
    expect(storiesOnGithub()).toBe(3);
  });
});

describe("編集者の返却の送信（記録済みで、まだ送っていない分）", () => {
  const original = workspace.getConfiguration;
  beforeEach(() => {
    workspace.getConfiguration = (() => ({
      get: <T>(key: string, fallback: T): T => (key === "mode" ? ("editor" as T) : fallback),
    })) as typeof workspace.getConfiguration;
    write(".aiwriter/history/edits.jsonl", '{"at":"0"}\n');
  });
  afterEach(() => {
    workspace.getConfiguration = original;
  });
  const copy = (): WorkEntry => ({ id: "e", title: "預かった作品", folderPath: here }) as WorkEntry;

  test("「校閲終了・返却」では訊き、［消していない］なら送らずに作者へ知らせるよう言う", async () => {
    recordedElsewhere();
    answers = ["返す", "消していない（返すのをやめる）"];
    expect(await finishReviewAndReturn(copy(), { run: runGit })).toMatchObject({
      kind: "failed",
      detail:
        "原稿が5話、削除された形で記録に入っているため、作者へは返していません。" +
        "このまま送信せずに、作者へ知らせてください。",
    });
    expect(storiesOnGithub()).toBe(5);
    answers = ["返す", "自分で消した（返す）"];
    expect(await finishReviewAndReturn(copy(), { run: runGit })).toMatchObject({ kind: "done" });
    expect(storiesOnGithub()).toBe(0);
  });

  test("静かな口（校閲の範囲を知らせる）では、訊かずに送らない", async () => {
    recordedElsewhere();
    const detail = await publishLedger(copy(), "校閲の範囲を知らせる", runGit);
    expect(detail).toContain("「校閲終了・返却」を押すと、確認してから進めます");
    expect(asked).toEqual([]);
    expect(storiesOnGithub()).toBe(5);
  });
});

test("260字以上の道で git が読めない話は、接続のせいにせず、長さのことと直し方を言う", async (context) => {
  if (process.platform !== "win32") return context.skip();
  git(here, "config", "core.longpaths", "true");
  const name = `第1話_${"長".repeat(100)}.txt`;
  const folder = "章".repeat(259 - here.length - 1 - 1 - name.length);
  // 259字までは読める。もう1字で読めない
  for (const [path, tooLong] of [[`${folder}/${name}`, false], [`${folder}章/${name}`, true]] as const) {
    write(path, bodyOf(1));
    git(here, "add", "-A");
    git(here, "commit", "--quiet", "-m", path.slice(-5));
    git(here, "config", "core.longpaths", "false");
    write("本文/第2話.txt", bodyOf(tooLong ? 3 : 2));
    const before = head();
    const result = await commitAll(here, "記録", runGit);
    git(here, "config", "core.longpaths", "true");
    expect(result.ok).toBe(!tooLong);
    if (!tooLong) continue;
    expect(head()).toBe(before);
    expect(result.detail).toContain(`Windows の上限（260字）を超えて、読み込めないものがあるため、記録を中止しました（${name}）`);
    expect(result.detail).toContain("名前を短くしてから");
    expect(result.detail).not.toContain("外付けドライブ");
  }
});

test("訊く口の無い記録は、訊かずに止めて、わけを言う", async () => {
  sent(many(3));
  drop("本文");
  const result = await commitAll(here, "自動の記録", runGit);
  expect(result).toMatchObject({ ok: false });
  expect(result.detail).toContain("3話");
  expect(asked).toEqual([]);
});

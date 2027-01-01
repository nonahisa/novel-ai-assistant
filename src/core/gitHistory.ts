import { AUTO_WRITTEN_PATHS } from "./autoWrittenPaths";
import { isLearningSubject } from "./imeWorkLearningPaths";
import { runGit, runGitForPaths, WORKTREE_WRITE_TIMEOUT_MS, type GitCommandRunner } from "./git";
import { IGNORED_CHECK_FAILED, isSameFile, readIgnoredCollisions } from "./ignoredCollisions";

/**
 * 過去の版から原稿を戻すための問い合わせ（設計書5.5.10）。
 *
 * **履歴は消さない。** `reset --hard` のように過去を書き換える方法は使わない。
 * 「戻す」も1つの変更として履歴の先に積む。こうしておけば、戻したこと自体を
 * さらに戻せる。作者はプログラマではないので、取り返しのつかない操作を
 * 用意してはいけない。
 */

/** ローカルだけで完結する問い合わせの上限 */
const LOCAL_TIMEOUT_MS = 10_000;

/** 履歴に出す件数。これ以上さかのぼりたいことは稀で、選ぶのが大変になる */
export const HISTORY_LIMIT = 30;

/** 項目の区切り。件名に現れない制御文字（US, 0x1f）を使う */
const FIELD_SEPARATOR = String.fromCharCode(31);

export interface CommitEntry {
  /** 完全なコミットID */
  id: string;
  /** 表示用の短いID */
  shortId: string;
  /** 「2026-08-14 21:03」の形 */
  date: string;
  /** コミットの件名 */
  subject: string;
}

/** 新しい順に履歴を読む */
export async function listCommits(
  cwd: string,
  limit: number = HISTORY_LIMIT,
  run: GitCommandRunner = runGit
): Promise<CommitEntry[]> {
  const wanted = Math.max(1, Math.floor(limit));
  const result = await run(
    [
      "log",
      // 学習した文字変換の記録は原稿の送信につき1つまで続く（設計書5.5.23）。原稿の変わらない行は一覧に出さないので、倍まで読む
      `--max-count=${wanted * 2}`,
      `--format=%H${FIELD_SEPARATOR}%h${FIELD_SEPARATOR}%ad${FIELD_SEPARATOR}%s`,
      "--date=format:%Y-%m-%d %H:%M",
    ],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (result.code !== 0) return [];
  return parseCommitLog(result.stdout)
    .filter((entry) => !isLearningSubject(entry.subject))
    .slice(0, wanted);
}

export function parseCommitLog(stdout: string): CommitEntry[] {
  const entries: CommitEntry[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue;
    const [id, shortId, date, ...rest] = line.split(FIELD_SEPARATOR);
    if (!id || !shortId) continue;
    entries.push({
      id: id.trim(),
      shortId: shortId.trim(),
      date: (date ?? "").trim(),
      // 件名に区切り文字が入ることはないが、入っても落とさず戻す
      subject: rest.join(FIELD_SEPARATOR).trim(),
    });
  }
  return entries;
}

/**
 * 復元の書き戻しから、同期から外す設定（`.gitignore`）を除く。戻すと、いままで外してあった私物のファイルが
 * 「戻した」記録に入り、次の送信で外へ出る
 */
const KEEP_IGNORE_RULES = ":(exclude,glob)**/.gitignore";

/**
 * 製品が自分で同期から外している、機械ごとのファイルの決まり（`workRegistry.ts` の `IGNORED_PATHS` など。この作品からの道）の
 * うち、**選んだ版には在って、いまの記録には1つも無いもの**。復元では書き戻さず、いまの中身を残す。
 *
 * 昔は記録されていて、あとで記録から外した作品では、書き戻すと、この機械の登録や控えが古い中身になり（在れば止めるしか
 * なく、毎回「名前を変えるか移して」と断っていた）、無ければ「戻した」記録に入って外へ出る。いまも記録しているものは、
 * ほかのファイルと同じに戻す
 *
 * **執筆量の記録（`AUTO_WRITTEN_PATHS`）は、いつも書き戻さない**（作者の答え 2026-12-31「統計は戻さない」）。原稿を前へ戻しても、
 * その日に書いた事実は変わらない。戻すと、選んだ時点より後の日ごとの字数が消えていた
 */
async function readMachineRules(
  cwd: string,
  commit: string,
  rules: readonly string[],
  run: GitCommandRunner
): Promise<string[] | undefined> {
  if (rules.length === 0) return [...AUTO_WRITTEN_PATHS];
  const namesIn = async (ref: string): Promise<string[] | undefined> => {
    const listed = await run(["ls-tree", "-r", "-z", "--name-only", ref], cwd, LOCAL_TIMEOUT_MS);
    return listed.code === 0 ? listed.stdout.split("\0").filter((name) => name !== "") : undefined;
  };
  const [then, now] = [await namesIn(commit), await namesIn("HEAD")];
  if (!then || !now) return undefined;
  const found: string[] = [...AUTO_WRITTEN_PATHS];
  for (const rule of rules) {
    const sample = then.find((name) => underRule(rule, name));
    if (sample === undefined || now.some((name) => underRule(rule, name))) continue;
    // いま本当に外してあるものだけ（作者が外す設定を消した作品では、ほかのファイルと同じに戻す）
    const checked = await run(["check-ignore", "--no-index", "-q", "--", sample], cwd, LOCAL_TIMEOUT_MS);
    if (checked.code === 0) found.push(rule);
    else if (checked.code !== 1) return undefined;
  }
  return found;
}

/** `.gitignore` の決まり1つに、その道が当たるか。使うのは製品が書く形だけ（末尾が `/`＝フォルダー、途中に `/`＝作品の根から） */
function underRule(rule: string, name: string): boolean {
  if (!rule.endsWith("/")) return name === rule;
  return name.startsWith(rule) || (isAnyDepth(rule) && name.includes(`/${rule}`));
}

function isAnyDepth(rule: string): boolean {
  return !rule.slice(0, -1).includes("/");
}

/** 決まりに当たるものを、書き戻しから除く指定 */
function excludeRule(rule: string): string {
  if (!rule.endsWith("/")) return `:(exclude,literal)${rule}`;
  return isAnyDepth(rule) ? `:(exclude,glob)**/${rule}**` : `:(exclude,literal)${rule.slice(0, -1)}`;
}

export interface RestorePlan {
  /** その版と今とで中身が違うファイル */
  changed: string[];
  /** その版のあとで増えたファイル。戻すと消える */
  addedSince: string[];
  /** その版のあとで消したファイル。戻すと復活する */
  removedSince: string[];
}

export function isEmptyPlan(plan: RestorePlan): boolean {
  return (
    plan.changed.length === 0 &&
    plan.addedSince.length === 0 &&
    plan.removedSince.length === 0
  );
}

/**
 * 戻すと何が起きるかを先に数える。
 *
 * **「消える」ファイルがあることを、実行前に必ず作者へ見せる。**
 * 戻した版より後に書いた話は、戻すと無くなる。件数だけでも見えていれば、
 * 意図しない操作をその場で止められる。
 *
 * **その作品のファイルだけを、作品のフォルダーからの道で返す**（`--relative` と `-- .`）。付けないと、
 * 書庫（1つの置き場に作品が複数）では全部の作品ぶんが置き場の根からの道で返り、窓の件数が違ううえ、
 * `restoreToCommit` が消す所で止まる（2026-12-24 に再現）。改名は「消える」と「復活する」に分けて数える
 *
 * **同期から外す設定（`.gitignore`）と執筆量の記録は戻さないので、数えない**（`KEEP_IGNORE_RULES`・`readMachineRules`）
 *
 * @throws 調べられなかったとき。空を返すと「今と同じ」と読まれる
 */
export async function planRestore(
  cwd: string,
  commit: string,
  run: GitCommandRunner = runGit,
  /** 製品が自分で同期から外している決まり（`readMachineRules`） */
  machineRules: readonly string[] = []
): Promise<RestorePlan> {
  const result = await run(
    ["diff", "--relative", "--no-renames", "--name-status", "-z", commit, "HEAD", "--", "."],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (result.code !== 0) throw new Error(failureDetail(result.stderr, result.stdout));
  const plan = parseNameStatus(result.stdout);
  const machine = await readMachineRules(cwd, commit, machineRules, run);
  if (!machine) throw new Error("選んだ時点のファイルの一覧を読み込めませんでした");
  const kept = (file: string): boolean =>
    file.split("/").at(-1) !== ".gitignore" && !machine.some((rule) => underRule(rule, file));
  return {
    changed: plan.changed.filter(kept),
    addedSince: plan.addedSince.filter(kept),
    removedSince: plan.removedSince.filter(kept),
  };
}

/**
 * `git diff --name-status -z` の出力を読む。
 *
 * NUL区切りで「状態」「パス」が交互に並ぶ。改名（R）と複製（C）だけは
 * 「状態」「元のパス」「新しいパス」の3つ組になる。
 *
 * 状態は**その版から今へ向かった向き**で付く。今しか無いファイル（A）は、
 * 戻すと消える側になる。
 */
export function parseNameStatus(stdout: string): RestorePlan {
  const tokens = stdout.split("\0").filter((token) => token.length > 0);
  const plan: RestorePlan = { changed: [], addedSince: [], removedSince: [] };

  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index++];
    const code = status[0];
    if (code === "R" || code === "C") {
      const from = tokens[index++];
      const to = tokens[index++];
      if (from === undefined || to === undefined) break;
      // 改名は「元の名前が戻り、今の名前が消える」
      plan.removedSince.push(from);
      plan.addedSince.push(to);
      continue;
    }
    const file = tokens[index++];
    if (file === undefined) break;
    if (code === "A") {
      plan.addedSince.push(file);
    } else if (code === "D") {
      plan.removedSince.push(file);
    } else {
      plan.changed.push(file);
    }
  }
  return plan;
}

export interface RestoreResult {
  ok: boolean;
  detail?: string;
  /** 本文は書き戻したが、あとで増えたファイルを消し切れていない */
  partial?: true;
  /** 途中で失敗し、書き戻し済みの話を戻す前の内容へ返し切れていない */
  mixed?: true;
  /** 戻すと消える、同期から外してあるファイル（置き場の根からの道）。**何も書き戻していない** */
  ignored?: string[];
  /** 記録していない変更があった。**何も書き戻していない**ので、記録してからやり直せる */
  unrecorded?: true;
}

/**
 * 戻すと上書きされる、**いまは同期から外してあるファイル**（置き場の根からの道。設計書5.5.10）。
 * 調べられなければ undefined（戻さないこと）。
 *
 * git の `checkout` は、外してあるファイルを何も言わずに上書きする。履歴に無いので、戻す前の自動保存にも残らない。
 */
export async function findIgnoredOverwrites(
  cwd: string,
  commit: string,
  run: GitCommandRunner = runGit,
  /** 製品が自分で同期から外している決まり。書き戻さない（`readMachineRules`）ので、止めるわけにもならない */
  machineRules: readonly string[] = []
): Promise<string[] | undefined> {
  // 戻すのはこの作品だけ。書庫のほかの作品にあるもので止めない
  const prefix = await run(["rev-parse", "--show-prefix"], cwd, LOCAL_TIMEOUT_MS);
  if (prefix.code !== 0) return undefined;
  // 落とすのは行の終わりだけ（名前の頭や末尾の空白まで落とすと、1つも当たらなくなる）
  const within = prefix.stdout.replace(/\r?\n$/, "");
  const machine = await readMachineRules(cwd, commit, machineRules, run);
  const stop = (await readIgnoredCollisions(cwd, commit, "replace", run, within))?.stop;
  if (!machine || !stop) return undefined;
  return stop.filter((one) => !machine.some((rule) => underRule(rule, one.slice(within.length))));
}

/**
 * その版の中身を作業フォルダーへ書き戻す。
 *
 * `checkout` は「その版にあるファイル」しか戻さないため、**あとで増えた
 * ファイルは残ってしまう**。それでは戻したことにならないので、増えた分は
 * 明示的に消す。消す対象は `planRestore` で作者に見せたものと同じである。
 */
export async function restoreToCommit(
  cwd: string,
  commit: string,
  plan: RestorePlan,
  run: GitCommandRunner = runGit,
  /** 製品が自分で同期から外している決まり（`readMachineRules`） */
  machineRules: readonly string[] = []
): Promise<RestoreResult> {
  // 窓を出す前にも見るが、戻す前の自動保存が「同期から外した」を記録して、初めて当たる形がある
  const ignored = await findIgnoredOverwrites(cwd, commit, run, machineRules);
  if (!ignored) return { ok: false, detail: `${IGNORED_CHECK_FAILED}。` };
  if (ignored.length > 0) return { ok: false, ignored };
  const machine = await readMachineRules(cwd, commit, machineRules, run);
  if (!machine) return { ok: false, detail: `${IGNORED_CHECK_FAILED}。` };

  // その版に在る名前の全部。変わっていない話も要る（いまの記録に `Foo.txt` と `foo.txt` が両方あることがある）
  const listed = await run(["ls-tree", "-r", "-z", "--name-only", commit], cwd, LOCAL_TIMEOUT_MS);
  if (listed.code !== 0) return { ok: false, detail: failureDetail(listed.stderr, listed.stdout) };
  const { gone, renamed } = await splitCaseRenames(cwd, plan, listed.stdout.split("\0").filter((name) => name !== ""));

  // 途中で失敗したら元へ戻せるように、書き戻す前の様子を控える
  const undo = await prepareUndo(cwd, commit, renamed, run);
  /*
    **書き戻す直前に、記録していない変更が無いかをもう一度見る。** 残し終えてからここまでに git を10回ほど起こすので、
    その間に自動保存された字が、履歴にも残らず上書きされていた（2026-12-28）。
    中の置き場（submodule）の書きかけは記録できず、いつまでも残るので数えない
  */
  const left = await run(["status", "--porcelain", "--ignore-submodules=dirty", "--", "."], cwd, LOCAL_TIMEOUT_MS);
  if (left.code !== 0) return { ok: false, detail: failureDetail(left.stderr, left.stdout) };
  if (left.stdout.trim() !== "") return { ok: false, unrecorded: true };
  // **先に**ディスクの名前を戻す。全角の大小だけの改名（Ａ → ａ）は git が同じファイルと見抜けず、
  // 「File exists」で書き戻しごと止まる
  await renameOnDisk(cwd, renamed.map(({ before, now }) => ({ from: now, to: before })));

  const restored = await run(
    ["checkout", commit, "--", ".", KEEP_IGNORE_RULES, ...machine.map(excludeRule)],
    cwd,
    WORKTREE_WRITE_TIMEOUT_MS
  );
  if (restored.code !== 0) {
    const detail = failureDetail(restored.stderr, restored.stdout);
    return (await undo()) ? { ok: false, detail } : { ok: false, mixed: true, detail };
  }

  if (renamed.length > 0) {
    // ディスクの上では、いま戻したファイルそのもの。**git の控えからだけ外す**（ファイルを消すと、戻した話が消える）
    const dropped = await runGitForPaths(
      run,
      ["rm", "--cached", "--force", "--quiet", "--ignore-unmatch"],
      renamed.map(({ now }) => `:(literal)${now}`),
      cwd,
      WORKTREE_WRITE_TIMEOUT_MS
    );
    if (dropped.code !== 0) {
      return { ok: false, partial: true, detail: failureDetail(dropped.stderr, dropped.stdout) };
    }
  }

  if (gone.length > 0) {
    // `:(literal)`：名前の [ ] や * を「似た名前ぜんぶ」と読ませない（別の話まで消える）。
    // `--ignore-unmatch`：窓を見せたあとに作者が消していた話は、もう無いだけなので止めない。
    // `--force` は付けない：書き戻している間に保存された話は、履歴に無いので git に断らせる
    const removed = await runGitForPaths(
      run,
      ["rm", "--quiet", "--ignore-unmatch"],
      gone.map((file) => `:(literal)${file}`),
      cwd,
      WORKTREE_WRITE_TIMEOUT_MS
    );
    if (removed.code !== 0) {
      return { ok: false, partial: true, detail: failureDetail(removed.stderr, removed.stdout) };
    }
  }
  return { ok: true };
}

/** 大文字と小文字だけの改名。`before` が戻す名前、`now` がいまの名前 */
interface CaseRename {
  before: string;
  now: string;
}

/**
 * あとで増えたファイルを、消してよいものと、**その版の話と大文字小文字だけが違う名前**に分ける。Windows・Mac では
 * 2つの名前が同じ1つのファイルを指すので、いまの名前で消すと、戻したばかりの話が消える
 */
async function splitCaseRenames(
  cwd: string,
  plan: RestorePlan,
  wanted: readonly string[]
): Promise<{ gone: string[]; renamed: CaseRename[] }> {
  const keyOf = (file: string): string => file.normalize("NFC").toLowerCase();
  const byKey = new Map(wanted.map((file) => [keyOf(file), file]));
  const gone: string[] = [];
  const renamed: CaseRename[] = [];
  for (const now of plan.addedSince) {
    const before = byKey.get(keyOf(now));
    // 大文字と小文字を分ける置き場（Linux など）では別々のファイルなので、今までどおり消す
    if (before !== undefined && (await isSameFile(`${cwd}/${before}`, `${cwd}/${now}`))) renamed.push({ before, now });
    else gone.push(now);
  }
  return { gone, renamed };
}

/** ディスクの上の名前の大文字小文字を替える。できなくても止めない（ほかのアプリが開いているなど） */
async function renameOnDisk(cwd: string, names: readonly { from: string; to: string }[]): Promise<void> {
  if (names.length === 0) return;
  const { rename } = await import("node:fs/promises");
  for (const { from, to } of names) await rename(`${cwd}/${from}`, `${cwd}/${to}`).catch(() => undefined);
}

/**
 * 書き戻しが途中で失敗したときに、**書き戻し済みの話を、戻す前の内容へ返す**手を用意する。
 *
 * git の `checkout` は、1つのファイルで失敗しても、ほかの話はもう古い内容に替えている。そのままだと、次の同期が
 * 古い内容を最新として記録し、もう1台の新しい文も古くする。返すのは**選んだ版と同じ中身になった話だけ**——
 * 待っている間に作者が打った字には触らない。
 *
 * @returns 全部返せたら true
 */
async function prepareUndo(
  cwd: string,
  commit: string,
  renamed: readonly CaseRename[],
  run: GitCommandRunner
): Promise<() => Promise<boolean>> {
  // 作者に見せた数えは自動保存の前のもの。返す相手は、いまの記録（HEAD）から数え直す
  const plan = await planRestore(cwd, commit, run).catch(() => undefined);
  const { lstat, unlink } = await import("node:fs/promises");
  const absent: string[] = [];
  for (const file of plan?.removedSince ?? []) {
    const isThere = await lstat(`${cwd}/${file}`).then(() => true, () => false);
    if (!isThere) absent.push(file);
  }
  return async () => {
    if (!plan) return false;
    const compared = await run(["diff", "--relative", "--no-renames", "--name-only", "-z", commit, "--", "."], cwd, LOCAL_TIMEOUT_MS);
    if (compared.code !== 0) return false;
    const untouched = new Set(compared.stdout.split("\0"));
    const written = (file: string): boolean => !untouched.has(file);

    await renameOnDisk(cwd, renamed.map(({ before, now }) => ({ from: before, to: now })));
    const back = [
      ...plan.changed.filter(written),
      ...renamed.filter(({ before }) => written(before)).map(({ now }) => now),
    ].map((file) => `:(literal)${file}`);
    // 控え（索引）を先に戻す。鍵が残っていて戻せなくても、控えが変わっていなければ構わない
    const reset = await run(["reset", "-q", "--", "."], cwd, LOCAL_TIMEOUT_MS);
    let ok = reset.code === 0 || (await run(["diff", "--cached", "--quiet", "HEAD", "--", "."], cwd, LOCAL_TIMEOUT_MS)).code === 0;
    if (back.length > 0) {
      const returned = await runGitForPaths(run, ["checkout", "HEAD"], back, cwd, WORKTREE_WRITE_TIMEOUT_MS);
      ok = returned.code === 0 && ok;
    }
    // いまは無いはずの話。書き戻す前に無かったと確かめてあるものだけ消す（中身はその版の履歴に在る）
    for (const file of absent.filter(written)) {
      const removed = await unlink(`${cwd}/${file}`).then(() => true, (error: { code?: unknown }) => error.code === "ENOENT");
      ok = removed && ok;
    }
    return ok;
  };
}

function failureDetail(stderr: string, stdout: string): string {
  const detail = `${stderr}\n${stdout}`.trim();
  return detail.length > 0 ? detail : "gitが理由を返しませんでした。";
}

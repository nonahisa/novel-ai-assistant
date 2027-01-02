import { isPostingLedgerPath, postingsAcrossStories, touchesPostingMarks, workFolderOf, type ChangedFile } from "./postingStoryShift";
import { decodeBytes } from "./textDecode";
import { execFile } from "node:child_process";
// 同じ場所かの判定は `locationCompare` が持つ。**写しを作らない**——
// 以前は「編集部へ渡す」側に別の判定があり、片方だけが大文字小文字を
// そろえていた（`locationCompare.ts` の冒頭に経緯がある）
import { mentionsAutoWrittenPath } from "./autoWrittenPaths";
import { GIT_END_PATTERN, GIT_START_PATTERN } from "./conflictMarkers";
import { isLearningPath, LEARNING_ONLY } from "./imeWorkLearningPaths";
import { isSameLocation } from "./locationCompare";
import { withoutMarkTwins } from "./markTwins";
// 一巡の使い回し（`SyncStatusBatch`）の鍵。見張り側（`rootKey`）と同じ正規化で
// そろえ、区切りや大小文字の違いで同じ置き場を割らない
import { describeNameClash, dropFromIndex, forwardWithoutArrivals, forwardWithoutNames, gitSeesTwins, markDropped, putBack, putBackInterrupted, readTwinPlan, shareText, TWINS_NOT_SETTLED, unmarkDropped, type TwinPlan } from "./caseTwins";
import { folderKeyForComparison } from "./pathText";
import { isPushRejected, pickGitFailureReason } from "./gitFailureReason";
import { IGNORED_CHECK_FAILED, readIgnoredCollisions } from "./ignoredCollisions";
import { learnRealPlaces } from "./realPlace";

/**
 * gitコマンドの薄い層。
 *
 * VS Code組込みGit拡張のAPIは「ワークスペースに入っているフォルダー」しか
 * 見てくれない。この拡張機能は作品フォルダーをワークスペースへ入れない方針
 * （設計書5.5節末尾、2026-08-10の作者判断）なので、gitを直接実行する。
 *
 * **ローカルを変更するコマンドは、この層では自動実行しない。**
 * 自動で走ってよいのは fetch（取得のみ）だけであり、
 * pull / push は作者がボタンを押したときにだけ呼ぶこと（設計書5.5.1）。
 *
 * vscodeに依存させないのは、テストで実際のgitを動かして確かめるため。
 */

export interface GitCommandResult {
  /** 終了コード。実行できなかった場合は -1 */
  code: number;
  stdout: string;
  stderr: string;
}

/** 実行口に添えられるもの */
export interface GitRunOptions {
  /**
   * 標準入力へ流す文字列。**パスの一覧を命令の外で渡すために使う**
   * （`--pathspec-from-file=-`。`runGitForPaths` の下の説明）。
   */
  input?: string;
  /** 受け取る出力の上限（バイト）。越えると、時間切れと同じ -1 が返る。既定は4MB */
  maxOutput?: number;
  /** 出力を原稿の文として読む（Shift_JIS も見分ける）。無ければ UTF-8 */
  asManuscript?: boolean;
  /**
   * 出力のバイトを変えずに受け取る。`stdout` の1字が1バイト（`bytesOfOutput` で戻す）。
   * 原稿を別のファイルへ写すときに使う（字に直すと、元の文字コードと改行へ戻せない）
   */
  asBytes?: boolean;
  /**
   * いつもの索引の代わりに使う、一時の索引のファイル。作業の木と索引を動かさずに記録を組む
   * （`imeWorkLearningCommit.ts`）ためだけに使う
   */
  indexFile?: string;
}

/** テストで差し替えるための実行口 */
export type GitCommandRunner = (
  args: string[],
  cwd: string,
  timeoutMs: number,
  options?: GitRunOptions
) => Promise<GitCommandResult>;

/** `asBytes` で受け取った出力を、元のバイトに戻す */
export function bytesOfOutput(stdout: string): Uint8Array {
  return Uint8Array.from(stdout, (one) => one.charCodeAt(0));
}

/** ローカルだけで完結する問い合わせの上限。すぐ返るはず */
const LOCAL_TIMEOUT_MS = 10_000;

/** fetchの上限。回線が遅いこともあるので長めに取る */
const FETCH_TIMEOUT_MS = 30_000;

/**
 * git for Windows の、フォルダーの一覧の覚え（`core.fscache`。既定で入）を切る指定を、記録する命令にだけ足す。
 *
 * 覚えが入っていると、一覧に失敗したフォルダーの中身が全部「無い」になり、`add -A` が警告だけ出して
 * 全話を「消した」と記録する（設計書5.5.22）。切れば1つずつ調べ直すので、在る話は消えない。
 * **読むだけの命令（`status` など）には足さない**——見張りが繰り返し呼ぶうえ、9,600ファイルの置き場で
 * 27ミリ秒が80ミリ秒になる（2026-12-24 に測った。`add` は40が72）。ほかの OS の git は、この指定を読み飛ばす
 */
function withFreshListing(args: string[]): string[] {
  return args[0] === "add" || args[0] === "commit" ? ["-c", "core.fscache=false", ...args] : args;
}

/**
 * 渡した道を、git に**字のとおりに**読ませるか。
 *
 * git は道の中の `[2]` や `*` を「当てはまる名前ぜんぶ」と読むので、`第[2]話.txt` だけのつもりの命令が
 * `第2話.txt` にも当たり、別の話の直しや話そのものを消していた（2026-12-27）。呼ぶ所ごとに印を付けると
 * 付け忘れるので、ここで決める。`:(glob)`・`:/` のように、呼ぶ側が読み方を書いてあるときは、それに任せる。
 * `check-ignore` はこの指定を受け付けない（渡した道を、もともと字のとおりに読む）
 */
export function readsPathsLiterally(args: readonly string[], input = ""): boolean {
  if (args[0] === "check-ignore") return false;
  const mark = args.indexOf("--");
  const listed = args.includes("--pathspec-from-file=-") ? input.split(String.fromCharCode(0)) : [];
  const given = [...(mark < 0 ? [] : args.slice(mark + 1)), ...listed];
  return given.length > 0 && !given.some((one) => one.startsWith(":"));
}

/**
 * gitを1回だけ起こす（やり直しはしない。`runGit` がこれを包む）。
 *
 * **シェルを介さない**（`execFile`）。作品フォルダーのパスには空白も
 * 日本語も入るため、シェル経由にすると引用の取り扱いで事故る。
 */
const runGitOnce: GitCommandRunner = (args, cwd, timeoutMs, options) =>
  new Promise((resolve) => {
    const child = execFile(
      "git",
      withFreshListing(args),
      {
        cwd,
        timeout: timeoutMs,
        // 認証を聞かれても待ち続けないようにする。
        // 拡張機能ホストには入力する手段がないので、
        // 止めておかないと fetch がタイムアウトまで固まる
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_ASKPASS: "echo",
          SSH_ASKPASS: "echo",
          // ページャが起動すると終了しないコマンドがある
          GIT_PAGER: "cat",
          // 出力の言語を固定する。ログの読み手を揃えるため。文面で判定するのは
          // ロックの取り合いだけ（`isIndexLockContention` の理由）
          LC_ALL: "C",
          // **読むだけの命令に index.lock を握らせない。** `git status` は
          // 読んだついでに index を書き直そうとして、一瞬 index.lock を握る。
          // 見張り（`GitSyncMonitor`）の読みが、同じ製品の記録（add・commit）を
          // 断らせていた（2026-11-07）。失うのは stat の覚えの書き戻しだけで、
          // 答えは変わらない
          GIT_OPTIONAL_LOCKS: "0",
          ...(readsPathsLiterally(args, options?.input) ? { GIT_LITERAL_PATHSPECS: "1" } : {}),
          ...(options?.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
        },
        // 巨大な出力でメモリを食わないよう上限を置く
        maxBuffer: options?.maxOutput ?? 4 * 1024 * 1024,
        windowsHide: true,
        encoding: "buffer",
      },
      (error, rawOut, rawErr) => {
        const stdout = options?.asBytes
          ? rawOut.toString("latin1")
          : options?.asManuscript
            ? decodeBytes(rawOut).text
            : rawOut.toString("utf8");
        const stderr = rawErr.toString("utf8");
        if (error) {
          const code =
            typeof (error as { code?: unknown }).code === "number"
              ? (error as { code: number }).code
              : -1;
          resolve({ code, stdout, stderr });
          return;
        }
        resolve({ code: 0, stdout, stderr });
      }
    );
    // **書き込みの失敗は拾って捨てる。** git が入力を読み終える前に終わると
    // （断られた・入力を読まない命令だった）EPIPE が出る。拾わないと捕まえて
    // いない例外として拡張機能ホストまで上がる（2026-11-21、全件のテストの流しで2件）。
    // 命令の成否は終了コードのほう（上の callback）が返すので、ここで失うものは無い
    child.stdin?.on("error", () => undefined);
    // **渡すものが無いときも閉じる。** 開いたままだと、標準入力を読む
    // 命令（`--pathspec-from-file=-`）が入力の終わりを待ち続ける
    child.stdin?.end(options?.input ?? "");
  });

/**
 * ほかの git が index.lock を握っていたために断られたか（設計書5.5）。
 *
 * **文面で見分ける。** `LC_ALL=C` で起こすので、git の文は
 * `Unable to create '…/index.lock': File exists.` に決まる（lockfile.c の
 * 決まった文）。ロックのファイルがあるかを後から見に行く案は採らない——
 * 取り合いは数十〜数百ミリ秒で解けるので、失敗を受け取ってから見に行くと
 * もう消えていて、肝心の場面でやり直さない。
 *
 * 実装ルール5「エラー文から原因を当てない」はクラウドAIの話で、ここは文面を
 * 自分で固定した git である。外れたときの害も小さい（同じ命令を数回やり直して、
 * 駄目なら元の失敗をそのまま返すだけ）。
 *
 * **index.lock に限る。** 枝や設定のロック（`refs/heads/…lock`・`config.lock`）は
 * 今のところ取り合いが起きておらず、やり直してよいかを命令ごとに確かめていない。
 */
export function isIndexLockContention(result: GitCommandResult): boolean {
  // 時間切れ・起動できない（-1）はロックの取り合いではない。やり直すと
  // 時間切れの上にさらに待ちが重なる
  if (result.code === 0 || result.code === -1) return false;
  return /index\.lock['"]?: File exists/.test(result.stderr);
}

/**
 * やり直してはいけない命令か。
 *
 * **途中で退避を作ってから断られうる命令は、やり直さない。** `stash` と
 * `--autostash` は、書きかけを退避（stash）してから作業ツリーを戻す。戻す段で
 * ロックに断られると、退避だけが残った状態から同じ命令をもう一度走らせることに
 * なり、退避が二重になる。ほかの index を書く命令（add・commit・rm・reset・
 * checkout・merge・pull）は、index.lock を**最初に**取り、取れなければ何も
 * 変えずに終わるので、やり直しても記録は二重にならない。
 */
function mustNotRetry(args: readonly string[]): boolean {
  return args[0] === "stash" || args.includes("--autostash");
}

/** index.lock の取り合いで断られたときの、やり直す前の待ち（ミリ秒）。長さがやり直しの回数 */
export const INDEX_LOCK_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400, 800, 1600];

/**
 * やり直しの最後の1回に残しておく時間（ミリ秒）。これより短くなるなら待たずに
 * 失敗を返す——残り時間の少ない1回は、時間切れで落ちて理由が分かりにくくなる
 */
const MIN_ATTEMPT_MS = 1_000;

export interface IndexLockRetryOptions {
  /** やり直す前の待ち。既定は `INDEX_LOCK_RETRY_DELAYS_MS` */
  delaysMs?: readonly number[];
  /** 待つ部品（試験で時間を進めずに済ますため差し替える） */
  sleep?: (ms: number) => Promise<void>;
  /** 今の時刻（試験で差し替える） */
  now?: () => number;
}

/**
 * index.lock の取り合いで断られたら、少し待って同じ命令をやり直す実行口を作る。
 *
 * - **時間切れと待ちを重ねない。** 呼び手が渡した `timeoutMs` を、やり直しも
 *   含めた全体の上限にする（2回目以降は残りの時間だけを渡す）。pull のように
 *   取り寄せのあとで断られる命令でも、呼び手の思う上限を越えない
 * - 上限（回数か時間）に届いたら、**最後の失敗をそのまま返す**。黙って成功にしない
 * - 読むだけの命令も同じ口を通るが、`status`・`diff`・`rev-parse` は index.lock を
 *   取れなくても失敗しない（`GIT_OPTIONAL_LOCKS=0` のうえ、取れなければ書き戻しを
 *   諦めるだけ）ので、ここでやり直しが起きることは無い
 */
export function withIndexLockRetry(
  run: GitCommandRunner,
  retry: IndexLockRetryOptions = {}
): GitCommandRunner {
  const delays = retry.delaysMs ?? INDEX_LOCK_RETRY_DELAYS_MS;
  const sleep =
    retry.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = retry.now ?? (() => Date.now());
  return async (args, cwd, timeoutMs, options) => {
    const deadline = now() + timeoutMs;
    let result = await run(args, cwd, timeoutMs, options);
    if (mustNotRetry(args)) return result;
    for (const delay of delays) {
      if (!isIndexLockContention(result)) return result;
      if (deadline - now() - delay < MIN_ATTEMPT_MS) return result;
      await sleep(delay);
      result = await run(args, cwd, deadline - now(), options);
    }
    return result;
  };
}

/**
 * gitを実行する。ほかの git が index.lock を一瞬握っていて断られたときは、
 * 少し待ってやり直す（`withIndexLockRetry`）。
 *
 * 握っている側は、VS Code の組み込み Git（作品フォルダーの書き込みを見て
 * 状態を読み直す）や、製品の別の道である。製品の外が握るので、製品の中の
 * 順番待ち（`runSerialized`）では防げない（2026-11-07、Mac の e2e で
 * 校閲の範囲を知らせる記録が断られた）。
 *
 * `status` の答えからは、もう記録にある話の、濁点の書き方だけが違う名前を除く（`withoutMarkTwins`）。
 */
export const runGit: GitCommandRunner = withoutMarkTwins(withIndexLockRetry(runGitOnce));

/**
 * 1回の命令に並べてよいパスの字数の目安。
 *
 * **Windows では、1回の起動に渡せるコマンドの長さが 32,767 字まで**
 * （CreateProcess の上限。日本語も1字は1字）。git の実行ファイルの場所・
 * 引用符・空白・ほかの引数のぶんを差し引いて、余裕を大きく取る。
 * 超えると git が起動すらせず、エラーの文面も「長すぎる」とは言わない。
 */
export const COMMAND_LINE_PATH_BUDGET = 24_000;

/** パス1つが命令の中で占める字数（前後の引用符と区切りの空白を足す） */
function commandLineCost(entry: string): number {
  return entry.length + 3;
}

/**
 * パスの一覧を、1回の命令に収まる束に分ける（設計書6.67、残課題 F2）。
 *
 * 1つだけで目安を超えるパスも、その1つで1束にする（落とさない）。
 */
export function splitPathsForCommandLine(
  entries: readonly string[],
  budget: number = COMMAND_LINE_PATH_BUDGET
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let used = 0;
  for (const entry of entries) {
    const cost = commandLineCost(entry);
    if (current.length > 0 && used + cost > budget) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(entry);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * パスを名指しする命令（`add`・`ls-files` など）を、長さの上限に収まる
 * 束に分けて走らせる。
 *
 * **分けてよい命令にだけ使う。** 何回に分けても結果が同じもの（ステージ・
 * 問い合わせ）に限る。`commit` を分けると記録が割れる（`commitPaths` を使う）。
 * 出力は束の順に繋ぐ。1つでも失敗したら、そこで止めてその結果を返す。
 */
export async function runGitForPaths(
  run: GitCommandRunner,
  baseArgs: readonly string[],
  entries: readonly string[],
  cwd: string,
  timeoutMs: number
): Promise<GitCommandResult> {
  let stdout = "";
  let stderr = "";
  for (const batch of splitPathsForCommandLine(entries)) {
    const result = await run([...baseArgs, "--", ...batch], cwd, timeoutMs);
    if (result.code !== 0) return result;
    stdout += result.stdout;
    stderr += result.stderr;
  }
  return { code: 0, stdout, stderr };
}

/**
 * 名指ししたパスだけを1つのコミットにする（`git commit -m … -- パス…`）。
 *
 * **分けられない。** 名前の変更を2つのコミットに割ると、GitHub 上で改名が
 * 途切れて見える。そこで、並べると長すぎるときだけ**パスを標準入力で渡す**
 * （`--pathspec-from-file=- --pathspec-file-nul`。区切りはNUL——日本語の
 * ファイル名に改行は入らないが、区切りの取り違えの余地を残さない）。
 * 短いときは今までどおり命令に並べる。標準入力の道は git 2.26 以降にしか
 * 無いので、要らないときにまで古い git を締め出さない。
 *
 * パスを添えたコミットは、索引に別の仕事で載っていたものを巻き込まない
 * （`--only` の働き）。標準入力で渡しても同じである。
 */
export async function commitPaths(
  run: GitCommandRunner,
  message: string,
  entries: readonly string[],
  cwd: string,
  timeoutMs: number,
  /** 目安の字数。試験で標準入力の道を短いパスで通すために差し替えられる */
  budget: number = COMMAND_LINE_PATH_BUDGET
): Promise<GitCommandResult> {
  const total = entries.reduce((sum, entry) => sum + commandLineCost(entry), 0);
  if (total <= budget) {
    return run(["commit", "-m", message, "--", ...entries], cwd, timeoutMs);
  }
  return run(
    ["commit", "-m", message, "--pathspec-from-file=-", "--pathspec-file-nul"],
    cwd,
    timeoutMs,
    // **区切りのNULは生で書かない**（CLAUDE.md。`sourceHygiene.test.ts` が見る）
    { input: entries.join(String.fromCharCode(0)) }
  );
}

/**
 * 分かれているとき、同じ箇所で衝突しているファイル（設計書5.5.18）。
 *
 * **`readSyncStatus` は埋めない。** 数えるには `merge-tree` を走らせる必要が
 * あり、一覧を描くたびに全作品ぶん動かすと重い。分かれている置き場だけを
 * 見張り側（`GitSyncMonitor`）が数えて添える。
 *
 * 誰が決めることになるかで分けてある——**「競合解決があるかないか
 * わからない」**（作者、2026-09-10）に答えるための数字だからである。
 */
export interface DivergenceConflicts {
  /** 設定資料のJSON。規則で決まることが多い（`settingsConflictRule.ts`） */
  settings: string[];
  /**
   * `settings` のうち、**規則で決まらず作者が選ぶ見込みのもの**（2026-10-01 案2）。
   *
   * 確認の窓に「設定資料は新しいほうへ／1件ずつ」を並べるかどうかを決める。
   * 机上で3つの版を読んで規則にかけた結果なので、調べなかった・調べられなかった
   * ときは undefined（呼び出し側は `settings` 全部を選ぶ側に数える。安全な側）
   */
  undecidedSettings?: string[];
  /** 本文。**同じ箇所を両方で書いたものだけ**がここに来る */
  manuscripts: string[];
  /** 拡張機能が自動で書くもの。この端末の側を残す */
  autoWritten: string[];
  /** 追記型。両方の行を残して畳む（履歴・提案・ロック） */
  appendOnly: string[];
}

/**
 * 同期状態。
 *
 * 「まだ判断できない」と「問題がある」を型で分けている。
 * リポジトリでない作品や、リモートを設定していない作品は**異常ではない**ので、
 * 警告として出すと毎回消せない表示が残ってしまう。
 */
export type GitSyncStatus =
  /** gitコマンドが見つからない */
  | { kind: "git_missing" }
  /** Gitリポジトリではない（Gitを使わずに執筆している作品） */
  | { kind: "not_a_repo" }
  /** リポジトリだがリモートが未設定（ローカルだけで履歴を取っている） */
  | {
      kind: "no_remote";
      root: string;
      dirty: number;
      dirtyHere: number;
      /** 置き場の最後の記録（HEAD のコミット）の日時。ISO 形式。`lastCommitAtOf` の説明 */
      lastCommitAt?: string;
    }
  /** ブランチではなく特定のコミットを直接見ている */
  | { kind: "detached"; root: string }
  /** 現在のブランチに上流が無い（push -u がまだ） */
  | {
      kind: "no_upstream";
      root: string;
      branch: string;
      dirty: number;
      dirtyHere: number;
      lastCommitAt?: string;
    }
  /** 判定できた */
  | {
      kind: "tracked";
      root: string;
      branch: string;
      upstream: string;
      /** 別環境で進んでいて、まだ取り込んでいないコミット数。**置き場ぜんぶ** */
      behind: number;
      /** この環境で進んでいて、まだ送信していないコミット数。**置き場ぜんぶ** */
      ahead: number;
      /**
       * **その作品に触れた**ぶんだけの、取り込み待ち・送信待ちの数。
       *
       * 書庫では `ahead` が全作品の合計になる。作品一覧の各行にそれを出すと
       * **全部の行に同じ数字が並び、どの作品を送ればよいのか分からない**
       * （実データで11作品すべてに「送信待ち13」と出た）。
       *
       * 送るのも取り込むのも置き場ぜんぶが単位なので、`ahead`／`behind` は残す。
       */
      behindHere: number;
      aheadHere: number;
      /** 変更のあるファイル数（未追跡を含む）。**置き場ぜんぶ** */
      dirty: number;
      /**
       * **訊ねたフォルダーの中だけ**の変更のあるファイル数。
       *
       * 書庫（1つの置き場に複数の作品）では、`dirty` は置き場ぜんぶの数に
       * なる。作品一覧の各行に置き場の数を出すと、**どの作品に書きかけが
       * あるのか分からない**（作者の指摘、2026-08-26：
       * 「未同期の作品がわかりません」）。
       *
       * 取り込みの可否は置き場ぜんぶで決まるので、`dirty` は残す。
       */
      dirtyHere: number;
      /** Gitがマージ未解決としているファイル数 */
      unmerged: number;
      /**
       * 分かれているとき、同じ箇所で衝突するファイル（設計書5.5.18）。
       *
       * **`readSyncStatus` は埋めない**（`merge-tree` を走らせる必要があり、
       * 一覧の描き直しごとに全作品ぶん動かすと重い）。分かれている置き場に
       * ついてだけ、見張り側が数えて添える。
       */
      conflicts?: DivergenceConflicts;
      /**
       * 置き場の最後の記録（HEAD のコミット）の日時。ISO 形式。**置き場ぜんぶ**。
       * 作品一覧の書庫の見出しに日付を出すのに使う（設計書6.97.7）。
       * 記録が1つも無い・読めないときは無い
       */
      lastCommitAt?: string;
    }
  /** 実行はできたが失敗した。理由はログへ回す */
  | { kind: "failed"; detail: string };

/** gitコマンドを使えるか */
export async function isGitAvailable(
  run: GitCommandRunner = runGit,
  cwd: string = process.cwd()
): Promise<boolean> {
  const result = await run(["--version"], cwd, LOCAL_TIMEOUT_MS);
  return result.code === 0;
}

/**
 * そのフォルダーが入っている置き場（リポジトリ）の根だけを読む。
 *
 * **git 1回で済む。** 書庫の作品を置き場でまとめるのに、状態を全部
 * 読む（`readSyncStatus`、git 7〜9回）必要は無い（2026-10-29 の測定。
 * 写しの「全作品同期」で、確認の窓まで git 73回・1.3秒）。
 *
 * リポジトリでない・git が無い・読めないは区別せず undefined を返す。
 * 区別が要る呼び出し側は、その作品で `readSyncStatus` を読む。
 */
export async function readRepoRoot(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  const result = await run(["rev-parse", "--show-toplevel"], cwd, LOCAL_TIMEOUT_MS);
  if (result.code !== 0) return undefined;
  const root = result.stdout.trim();
  if (root.length === 0) return undefined;
  await learnRealPlaces([root], [cwd]);
  return root;
}

/**
 * 一巡（1つの関数呼び出しの中のループ）のあいだだけ、**置き場ぜんぶ**の
 * 読みを覚えておく入れ物（2026-10-29 の測定）。
 *
 * 書庫では、作品ごとに `readSyncStatus` を読むと、置き場ぜんぶの数
 * （`status` 全体・`remote`・枝・上流・`rev-list` 全体）を作品の数だけ
 * 読み直す。どの作品から訊いても同じ答えなので、根ごとに1回にする。
 *
 * - **覚えるのは置き場ぜんぶの命令だけ。** 根の確かめと、その作品の中だけの
 *   数（`status -- .`・`rev-list ... -- .`）は毎回 git に読ませる。パスを
 *   自分で切り分けない方針（`readWorkingTree` の理由）はそのまま
 * - **一巡が済んだら捨てる。** モジュールの大域には置かない——長く持つと、
 *   記録や取り込みのあとに古い数を返す
 * - **取り寄せ（fetch）のあとは `forget` する。** 上流の位置が変わり、
 *   覚えた `rev-list` 全体が古くなる
 */
export interface SyncStatusBatch {
  /** その置き場について覚えた読みを捨てる（根を渡さなければ全部） */
  forget(root?: string): void;
  /** @internal `readSyncStatus` だけが使う */
  readonly shared: Map<string, Map<string, Promise<GitCommandResult>>>;
}

export function createSyncStatusBatch(): SyncStatusBatch {
  const shared = new Map<string, Map<string, Promise<GitCommandResult>>>();
  return {
    shared,
    forget(root?: string): void {
      if (root === undefined) shared.clear();
      else shared.delete(folderKeyForComparison(root));
    },
  };
}

/**
 * 置き場ぜんぶの命令を走らせる。入れ物を渡されていれば、同じ根の同じ命令は
 * 1回だけ走らせて答えを分ける（同時に訊かれても1回で済むよう、約束ごと覚える）。
 *
 * どの作品から訊いても答えは同じ——`status --porcelain` の道は作業ツリーの
 * 場所に関わらず置き場の根からの形で出る（git の取り決め）うえ、ここでは
 * 件数しか使わない。
 */
/** 非ゼロが失敗を意味する、置き場ぜんぶの命令（覚えずに読み直す） */
const TRANSIENT_ON_NONZERO: ReadonlySet<string> = new Set(["status", "remote", "rev-list"]);

function runWholeRepo(
  args: string[],
  cwd: string,
  root: string,
  run: GitCommandRunner,
  batch: SyncStatusBatch | undefined
): Promise<GitCommandResult> {
  if (!batch) return run(args, cwd, LOCAL_TIMEOUT_MS);
  const rootKeyText = folderKeyForComparison(root);
  let byCommand = batch.shared.get(rootKeyText);
  if (!byCommand) {
    byCommand = new Map();
    batch.shared.set(rootKeyText, byCommand);
  }
  // 区切りに制御文字を使わない（規則4）。JSON にすれば引数の境目が崩れない
  const commandKey = JSON.stringify(args);
  const known = byCommand.get(commandKey);
  if (known) return known;
  const started = run(args, cwd, LOCAL_TIMEOUT_MS);
  byCommand.set(commandKey, started);
  /*
    **失敗した答えは覚えない**（2026-10-30、母艦のレビュー）。ほかの git が
    index を握っていた等の一時的な失敗を覚えると、同じ置き場の残りの作品が
    みな同じ失敗になる。いま待っている呼び手には同じ答えを返し、次の作品は
    読み直す。捨てるのは自分の約束がまだ残っているときだけ（forget のあとに
    入った別の約束を消さない）
  */
  const forgetIfStillMine = (): void => {
    if (byCommand?.get(commandKey) === started) byCommand.delete(commandKey);
  };
  /*
    **非ゼロが正常な答えの命令は覚える**（2026-10-30、母艦の再レビュー）。
    切り離された HEAD の `symbolic-ref`、上流なしの `@{upstream}` は、非ゼロが
    その置き場の状態そのものなので、作品ごとに読み直さない。覚えないのは
    非ゼロが失敗を意味する命令（`status`・`remote`・`rev-list`）だけ。
    git を起こせずに約束が拒否されたときは、どの命令でも覚えない
  */
  const failureIsTransient = TRANSIENT_ON_NONZERO.has(args[0] ?? "");
  started.then(
    (result) => {
      if (result.code !== 0 && failureIsTransient) forgetIfStillMine();
    },
    forgetIfStillMine
  );
  return started;
}

/**
 * 作品フォルダーの同期状態を調べる。
 *
 * ここではネットワークに触れない。取得済みの情報だけで判定するので、
 * 最新かどうかは直前に fetch したかで決まる。
 *
 * `batch` を渡すと、置き場ぜんぶの読みをその一巡のあいだ使い回す
 * （`createSyncStatusBatch`）。渡さなければ毎回 git に読ませる。
 */
export async function readSyncStatus(
  cwd: string,
  run: GitCommandRunner = runGit,
  batch?: SyncStatusBatch,
  knownRoot?: string
): Promise<GitSyncStatus> {
  // 作業ツリーの中かどうかと根を**1回で**読む（2行出る）。
  // 分けて2回走らせていたが、git の起動が待ちのほぼ全部なので1回にした
  // （2026-10-29 の測定）。答えの分かれ方は分けていたときと同じにする。
  // 呼び手が `readRepoRoot` で根を読めているなら、作業ツリーの中であることも
  // 根も分かっている（`--show-toplevel` は作業ツリーの外・`.git` の中では
  // 失敗する）ので、同じ命令をもう一度走らせない
  const located: GitCommandResult = knownRoot
    ? { code: 0, stdout: `true\n${knownRoot}`, stderr: "" }
    : await run(
        ["rev-parse", "--is-inside-work-tree", "--show-toplevel"],
        cwd,
        LOCAL_TIMEOUT_MS
      );
  const [insideLine = "", rootLine = ""] = located.stdout.split(/\r?\n/);
  const inside = insideLine.trim();
  if (located.code !== 0) {
    // 作業ツリーの中なのに根が読めない——分けていたころの
    // 「`--show-toplevel` だけ失敗した」形。異常なので失敗として返す
    if (inside === "true") {
      return { kind: "failed", detail: describeFailure(located) };
    }
    // `.git` の中は "false" を出してから失敗で終わる。分けていたころは
    // 1回目が "false" を返して「リポジトリでない」になっていた
    if (inside === "false") return { kind: "not_a_repo" };
    // gitが無い場合と、リポジトリでない場合を区別する。
    // 「リポジトリでない」は正常な状態なので、警告として扱わない
    if (!(await isGitAvailable(run, cwd))) return { kind: "git_missing" };
    return { kind: "not_a_repo" };
  }
  if (inside !== "true") return { kind: "not_a_repo" };
  const root = rootLine.trim();
  if (!root) {
    return { kind: "failed", detail: "リポジトリの場所を読み込めませんでした" };
  }
  await learnRealPlaces([root], [cwd]);

  // **作業ツリーの状態は、どの分かれ道でも要る。** リモートが無くても
  // 「記録していない変更が何件あるか」は作者に見せたい
  const working = await readWorkingTree(cwd, root, run, batch);
  if (!working) {
    return { kind: "failed", detail: "作業ツリーの状態を読み込めませんでした" };
  }

  const remotes = await runWholeRepo(["remote"], cwd, root, run, batch);
  if (remotes.code !== 0) {
    return { kind: "failed", detail: describeFailure(remotes) };
  }
  // 最後の記録の日時（書庫の見出し。設計書6.97.7）。**置き場ぜんぶの命令**なので、
  // 一巡の中では置き場ごとに1回で済む。見出しを描くときに git を呼ばないよう、
  // 状態の読みに相乗りさせる
  const lastCommitAt = lastCommitAtOf(
    await runWholeRepo(["log", "-1", "--format=%cI"], cwd, root, run, batch)
  );
  const dated = lastCommitAt ? { lastCommitAt } : {};
  if (remotes.stdout.trim() === "") {
    return {
      kind: "no_remote",
      root,
      dirty: working.dirty,
      dirtyHere: working.dirtyHere,
      ...dated,
    };
  }

  // --quiet を付けるのは、切り離されたHEADでエラー文を出さないため
  const branchResult = await runWholeRepo(
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    cwd,
    root,
    run,
    batch
  );
  if (branchResult.code !== 0) return { kind: "detached", root };
  const branch = branchResult.stdout.trim();
  if (!branch) return { kind: "detached", root };

  const upstreamResult = await runWholeRepo(
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    cwd,
    root,
    run,
    batch
  );
  if (upstreamResult.code !== 0) {
    return {
      kind: "no_upstream",
      root,
      branch,
      dirty: working.dirty,
      dirtyHere: working.dirtyHere,
      ...dated,
    };
  }
  const upstream = upstreamResult.stdout.trim();

  const counts = await runWholeRepo(
    ["rev-list", "--left-right", "--count", `${upstream}...HEAD`],
    cwd,
    root,
    run,
    batch
  );
  if (counts.code !== 0) {
    return { kind: "failed", detail: describeFailure(counts) };
  }
  const parsed = parseAheadBehind(counts.stdout);
  if (!parsed) {
    return {
      kind: "failed",
      detail: `コミット数を解析できません: ${counts.stdout.trim()}`,
    };
  }

  // その作品に触れたコミットだけを数え直す。
  // **置き場の根そのものなら同じ**なので、gitを二度呼ばない
  const here = isSameLocation(cwd, root)
    ? parsed
    : parseAheadBehind(
        (
          await run(
            [
              "rev-list",
              "--left-right",
              "--count",
              `${upstream}...HEAD`,
              "--",
              ".",
            ],
            cwd,
            LOCAL_TIMEOUT_MS
          )
        ).stdout
      ) ?? parsed;

  return {
    kind: "tracked",
    root,
    branch,
    upstream,
    behind: parsed.behind,
    ahead: parsed.ahead,
    behindHere: here.behind,
    aheadHere: here.ahead,
    dirty: working.dirty,
    dirtyHere: working.dirtyHere,
    unmerged: working.unmerged,
    ...dated,
  };
}

/**
 * `git log -1 --format=%cI` の答えから、最後の記録の日時を取る。
 *
 * 記録が1つも無い置き場では git が失敗で終わるので、無いことにする（見出しに日付が
 * 出ないだけで、同期の判断には使わない）。日時として読めない答えも捨てる
 */
export function lastCommitAtOf(result: GitCommandResult): string | undefined {
  if (result.code !== 0) return undefined;
  const text = result.stdout.trim();
  if (!text || Number.isNaN(new Date(text).getTime())) return undefined;
  return text;
}

/**
 * fetch のあとの読み直し。**fetch で変わりうるものだけ**を読む（2026-11-05）。
 *
 * fetch が変えるのはリモートの追跡の参照だけで、作業木（status）・remote の
 * 一覧・今の枝は変わらない。変わりうるのは上流の解決（初めて現れることもある）と
 * ahead／behind の数だけなので、残りは fetch の前に読んだ `previous` の値を使う。
 * 結果は `readSyncStatus(root, run)`（置き場の根を訊ねる）と同じ形にする——
 * `…Here` は根で訊ねたときと同じく置き場ぜんぶの値になる。
 *
 * - tracked：上流の解決＋数え直しの2本（丸ごと読むと6本）
 * - no_upstream：まず上流の解決1本。まだ無ければ前の値のまま。現れたときは
 *   `unmerged` など前の状態に無い値が要るので、丸ごと読み直す
 * - それ以外（detached・no_remote・失敗など）：丸ごと読み直す（速さより正しさ）
 */
export async function refreshAfterFetch(
  previous: GitSyncStatus,
  root: string,
  run: GitCommandRunner = runGit
): Promise<GitSyncStatus> {
  if (previous.kind !== "tracked" && previous.kind !== "no_upstream") {
    return readSyncStatus(root, run);
  }
  const upstreamResult = await run(
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    root,
    LOCAL_TIMEOUT_MS
  );
  if (upstreamResult.code !== 0) {
    return {
      kind: "no_upstream",
      root: previous.root,
      branch: previous.branch,
      dirty: previous.dirty,
      dirtyHere: previous.dirty,
      // fetch は HEAD を動かさないので、最後の記録の日時も前の読みのまま
      ...(previous.lastCommitAt ? { lastCommitAt: previous.lastCommitAt } : {}),
    };
  }
  if (previous.kind !== "tracked") return readSyncStatus(root, run);
  const upstream = upstreamResult.stdout.trim();
  const counts = await run(
    ["rev-list", "--left-right", "--count", `${upstream}...HEAD`],
    root,
    LOCAL_TIMEOUT_MS
  );
  if (counts.code !== 0) {
    return { kind: "failed", detail: describeFailure(counts) };
  }
  const parsed = parseAheadBehind(counts.stdout);
  if (!parsed) {
    return {
      kind: "failed",
      detail: `コミット数を解析できません: ${counts.stdout.trim()}`,
    };
  }
  return {
    kind: "tracked",
    root: previous.root,
    branch: previous.branch,
    upstream,
    behind: parsed.behind,
    ahead: parsed.ahead,
    behindHere: parsed.behind,
    aheadHere: parsed.ahead,
    dirty: previous.dirty,
    dirtyHere: previous.dirty,
    unmerged: previous.unmerged,
    ...(previous.lastCommitAt ? { lastCommitAt: previous.lastCommitAt } : {}),
  };
}

/**
 * 作業ツリーの状態を読む。
 *
 * **置き場ぜんぶと、訊ねたフォルダーの中との2つを返す。**
 * 書庫では前者が全作品の合計になるため、作品一覧に出すと
 * どの作品に書きかけがあるのか分からない。
 *
 * 訊ねた先が置き場の根そのものなら**2つは同じ**なので、gitを二度呼ばない
 * （作品の数だけプロセスを起こすと、一覧の描き直しが目に見えて遅くなる）。
 */
async function readWorkingTree(
  cwd: string,
  root: string,
  run: GitCommandRunner,
  batch: SyncStatusBatch | undefined
): Promise<{ dirty: number; dirtyHere: number; unmerged: number } | undefined> {
  // 置き場ぜんぶの数は、一巡のあいだ使い回せる（`SyncStatusBatch`）。
  // その作品の中だけの数（下の `-- .`）は毎回読む
  const whole = await runWholeRepo(["status", "--porcelain"], cwd, root, run, batch);
  if (whole.code !== 0) return undefined;
  const counted = parseStatusPorcelain(whole.stdout);

  if (isSameLocation(cwd, root)) {
    return { ...counted, dirtyHere: counted.dirty };
  }

  // `-- .` で、いま居るフォルダーの下だけに絞る。
  // **パスを自分で切り分けない**——日本語のパスは引用符で囲まれるうえ、
  // 改名は2つのパスを持つ。gitに絞らせるほうが確かである
  const here = await run(
    ["status", "--porcelain", "--", "."],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  return {
    ...counted,
    dirtyHere: here.code === 0 ? parseStatusPorcelain(here.stdout).dirty : counted.dirty,
  };
}

/**
 * リモートの状態を取り込む（**ローカルは変更しない**）。
 *
 * 設計書5.5.1が自動実行を許しているのはこれだけである。
 * fetchは取得のみで作業ツリーにもブランチにも触れないため、
 * 執筆中に走っても原稿が変わることはない。
 */
export async function fetchRemote(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: boolean; detail?: string }> {
  const result = await run(
    // --no-tags: タグまで持ってくる必要はない
    // --quiet: 進捗表示はこちらのUIで出す
    ["fetch", "--no-tags", "--quiet"],
    cwd,
    FETCH_TIMEOUT_MS
  );
  if (result.code === 0) return { ok: true };
  return { ok: false, detail: describeFailure(result) };
}

/** 取り込みの失敗理由。作者に出す文言はfeatures側で決める */
export type PullFailure =
  /** ローカルに未コミットの変更があり、上書きの恐れがある */
  | { kind: "dirty" }
  /** 早送りできない（両方で別々に進んでいる） */
  | { kind: "diverged" }
  /**
   * 手元で同期から外してあるファイルと同じ名前で、中身の違うものが届く（`readIgnoredCollisions`）。
   * **何も書き換えていない。** 記録・合流へ進んでも上書きされるので、作者に名前を見せて止める
   */
  | { kind: "ignored_files"; files: string[] }
  | { kind: "failed"; detail: string };

/**
 * 作業ツリーを書き換える git の上限。通信をしないので長くてよい——途中で切るほうが危ない
 * （外側の git だけが止まり、中の git が書き換えを続ける）
 */
export const WORKTREE_WRITE_TIMEOUT_MS = 10 * 60_000;

/** 書きかけを抱えたままの取り込み（`fastForwardKeepingEdits`）が進めなかったわけ */
export type FastForwardFailure =
  | Exclude<PullFailure, { kind: "dirty" }>
  /**
   * GitHub の側で変わったファイルを、手元でも記録せずに直している（調べられなかったときも含む）。
   * **何も書き換えていない。** 手元を記録してから、合流の道（`resolveDivergence.ts`）へ通す
   */
  | { kind: "overlapped"; files: string[] }
  /**
   * 早送りの git が時間切れ・異常終了で切れた。止まったのは外側の git だけで、中の git が作業ツリーを
   * 書き換え続けていることがある。**記録・送信・合流のどれへも進まないこと**（途中の中身が記録に混ざる）
   */
  | { kind: "interrupted"; detail: string }
  /**
   * 取り込みは済んだが、食い違ったままのファイルがある。**記録・送信へ進まないこと。**
   * この製品の取り込みでは起きない形で、別の git が割り込んだときの最後の守り
   */
  | { kind: "conflicted" };

/**
 * 取り込む。**必ず作者の操作を起点に呼ぶこと。**
 *
 * `--ff-only` にするのは、マージコミットを勝手に作らないため。
 * 早送りできない＝両方の環境で別々に書いた状態であり、
 * それは機械が解決してよい話ではない（設計書5.5.4）。
 *
 * `git pull` は使わず、取り寄せ → 確かめ → **名指しの**早送りに分ける。`git pull` は中でもう一度取り寄せるので、
 * 確かめていない記録が入りうる（`fastForwardKeepingEdits` と同じ）。
 */
export async function pullFastForward(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: true } | { ok: false; failure: PullFailure }> {
  // 未コミットの変更があるとpullは原稿を巻き込みうる。
  // gitも多くの場合は拒否するが、拒否の条件は状況によって変わるため、
  // こちら側で先に止める。作者の書きかけを守るほうを優先する
  const status = await readSyncStatus(cwd, run);
  if (status.kind === "tracked" && status.dirty > 0) {
    return { ok: false, failure: { kind: "dirty" } };
  }

  const incoming = await fetchTarget(cwd, run);
  if (!incoming.ok) return { ok: false, failure: { kind: "failed", detail: incoming.detail } };
  const checked = await checkIgnoredFiles(cwd, incoming.target, run);
  if (!checked.ok) return checked;

  let result = await mergeFastForward(cwd, incoming.target, checked, run);
  // 学習した文字変換の記録だけが手元で変わっていて断られたなら、戻してからもう一度（数には出ないので、ここでしか分からない）
  if (result.code > 0 && (await settleLearningFiles(cwd, run))) {
    result = await mergeFastForward(cwd, incoming.target, checked, run);
  }
  if (result.code === 0) return { ok: true };

  const after = await readSyncStatus(cwd, run);
  if (after.kind === "tracked" && after.ahead > 0 && after.behind > 0) {
    return { ok: false, failure: { kind: "diverged" } };
  }
  return {
    ok: false,
    failure: { kind: "failed", detail: describeFailure(result) },
  };
}

/**
 * 書きかけを抱えたまま、**早送りだけで**取り込む（設計書5.5.18 ①）。
 *
 * **分岐は、遅れている側が先にコミットした瞬間に生まれる。** 21件遅れた
 * 手元で「取り込む前の自動保存」をすると、その1件で ahead が立ち、
 * 早送りで済むはずだった取り込みが合流になる（2026-09-11、作者のノートPCが
 * 25件先・21件遅れになり、衝突を1件ずつ選ばされて抜けられなくなった）。
 * **早送りできるうちに取り込めば、分岐そのものが生まれない。**
 *
 * そのため `pullFastForward` と違い、**未コミットの変更があっても止めない。**
 * ただし、書きかけを退避（stash）して戻すことはしない（2026-12-24）。戻すときに食い違うと
 * 本文に競合マーカーが入り、しかも git は終了コード0を返す。戻しが断られると、書きかけは
 * 退避にだけ残る。代わりに、次の順にする。
 *
 * 1. 取り寄せる（作業中のファイルには触らない）
 * 2. GitHub の側で変わったファイルと、手元で記録していないファイルを突き合わせる。1つでも
 *    重なれば `overlapped` で返す（何も書き換えていない）
 * 3. 突き合わせた記録を**名指しで**早送りする。`git pull` は中でもう一度取り寄せるので、
 *    突き合わせていない記録が入りうる
 *
 * 突き合わせのあとに作者が同じ話を保存しても、git は手元の直しを上書きする早送りを断る（何も
 * 書き換えない）。そのときは突き合わせからもう一度だけやり直す。早送りは手元の履歴を動かさないので、
 * 作者のコミットは1つも書き換わらない。**`--rebase` は使わない**（作者のコミットを作り直すことになる）。
 */
export async function fastForwardKeepingEdits(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: true } | { ok: false; failure: FastForwardFailure }> {
  const failed = (detail: string): { ok: false; failure: FastForwardFailure } => ({
    ok: false,
    failure: { kind: "failed", detail },
  });

  const incoming = await fetchTarget(cwd, run);
  if (!incoming.ok) return failed(incoming.detail);
  const target = incoming.target;
  // 重なりより先に見る。重なりは「記録してから合流」へ回るが、こちらは合流でも上書きされる
  const checked = await checkIgnoredFiles(cwd, target, run);
  if (!checked.ok) return checked;

  let merged: GitCommandResult | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let overlap = await readIncomingOverlap(cwd, target, run);
    // 学習した文字変換の記録は、手元の変わりを残さない。重なりに数えて記録へ進むと、記録には入らないので抜け出せない
    if (overlap?.some(isLearningPath)) {
      await settleLearningFiles(cwd, run);
      overlap = overlap.filter((file) => !isLearningPath(file));
    }
    if (overlap === undefined || overlap.length > 0) {
      return { ok: false, failure: { kind: "overlapped", files: overlap ?? [] } };
    }
    merged = await mergeFastForward(cwd, target, checked, run);
    if (merged.code === 0) break;
    if (merged.code < 0) return { ok: false, failure: { kind: "interrupted", detail: describeFailure(merged) } };
  }

  if (merged?.code === 0) {
    // 最後の守り。**終了コード0だけで「取り込めた」と言わない**（2026-12-23）
    const left = await readUnmergedFiles(cwd, run);
    if (!left) return failed("取り込んだあとの状態を読み込めませんでした");
    return left.length === 0 ? { ok: true } : { ok: false, failure: { kind: "conflicted" } };
  }

  // 失敗の読み分けは `pullFastForward` と揃える。
  // 早送りできない＝分かれている、が最も多い
  const after = await readSyncStatus(cwd, run);
  if (after.kind === "tracked" && after.ahead > 0 && after.behind > 0) {
    return { ok: false, failure: { kind: "diverged" } };
  }
  return failed(merged ? describeFailure(merged) : "取り込めませんでした");
}

/**
 * 作業の木の、**学習した文字変換の記録だけ**を、最後の記録のとおりに戻す（設計書5.5.23）。戻したものがあれば true。
 *
 * このファイルは製品が直に書かず（記録から展開されるだけ）、元は IME が持っている。手元で消えた・変わった形は
 * 途中で切れた取り込みなどの跡で、残すと git が取り込みを断り続ける。**ほかのファイルには触らない**
 */
export async function settleLearningFiles(cwd: string, run: GitCommandRunner = runGit): Promise<boolean> {
  const status = await run(
    ["status", "--porcelain", "-z", "--untracked-files=all", "--", LEARNING_ONLY],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  const changed = status.code === 0 ? parseStatusPorcelainPaths(status.stdout).filter(isLearningPath) : [];
  for (const file of changed) {
    const only = `:(top,literal)${file}`;
    const restored = await run(["checkout", "-q", "HEAD", "--", only], cwd, LOCAL_TIMEOUT_MS);
    // 最後の記録に無いもの（作業の木にだけ在る）。同じ名前が届くと上書きを断られるので外す
    if (restored.code !== 0) {
      await run(["rm", "--cached", "-q", "--ignore-unmatch", "--", only], cwd, LOCAL_TIMEOUT_MS);
      await run(["clean", "-f", "-q", "--", only], cwd, LOCAL_TIMEOUT_MS);
    }
  }
  return changed.length > 0;
}

/** 取り寄せて、GitHub の側の先頭の記録を返す（作業中のファイルには触らない） */
async function fetchTarget(
  cwd: string,
  run: GitCommandRunner
): Promise<{ ok: true; target: string } | { ok: false; detail: string }> {
  const fetched = await fetchRemote(cwd, run);
  if (!fetched.ok) return { ok: false, detail: fetched.detail ?? "GitHub からダウンロードできませんでした" };
  const upstream = await run(["rev-parse", "-q", "--verify", "@{upstream}^{commit}"], cwd, LOCAL_TIMEOUT_MS);
  const target = upstream.stdout.trim();
  if (upstream.code !== 0 || target === "") return { ok: false, detail: describeFailure(upstream) };
  return { ok: true, target };
}

/** 名指しした記録へ早送りする */
async function mergeFastForward(
  cwd: string,
  target: string,
  guard: { keepIgnored: boolean },
  run: GitCommandRunner,
  planned?: TwinPlan
): Promise<GitCommandResult> {
  // 大文字と小文字だけが違う名前の片方が消えて届くと、git は残るほうの話のファイルまで消す（受付 T0113）
  const plan = planned ?? (await readTwinPlan(cwd, target, "forward", run));
  if (plan?.clash) return { code: 1, stdout: "", stderr: describeNameClash(plan.clash) };
  if (!plan) return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
  if (plan.drop.length === 0 && plan.arrive.length === 0) {
    const straightOn = await runFastForward(cwd, target, guard, run);
    if (straightOn.code === 0) await shareText(plan, run);
    return straightOn;
  }
  // 2台で分かれていれば git が断る。断られると分かっている回に、索引を触らない
  const straight = await run(["merge-base", "--is-ancestor", "HEAD", target], cwd, LOCAL_TIMEOUT_MS);
  if (straight.code !== 0) return { code: 1, stdout: "", stderr: "2台で分かれています" };
  // 消える名前と新しく届く名前が一緒にある回は、どちらの早送りでも足りない
  if (plan.drop.length > 0 && plan.arrive.length > 0) return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
  if (plan.arrive.length > 0) {
    // 割り当てる前に切れると「消した」に見えるので、外した回と同じ印を置く
    if (!(await markDropped(plan.root, run))) return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
    const arrived = await forwardWithoutArrivals(plan.root, plan.arrive, target, run, WORKTREE_WRITE_TIMEOUT_MS);
    if (arrived.code < 0) return arrived;
    if (arrived.code === 0) await shareText(plan, run);
    // 割り当てられなくても、残した印から、届いた文が次の記録の前に戻る
    await putBackInterrupted(plan.root, run);
    return arrived;
  }
  if (!(await markDropped(plan.root, run)) || !(await dropFromIndex(plan.root, plan.drop, run))) {
    return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
  }
  const merged = (await gitSeesTwins(plan.root, plan.drop, run))
    ? await runFastForward(cwd, target, guard, run)
    : await forwardWithoutNames(plan.root, plan.drop, target, run, WORKTREE_WRITE_TIMEOUT_MS);
  // 途中で切れた（code が負）ときは、中の git がまだ動いていることがあるので、索引に触らない（印を残し、次に戻す）
  if (merged.code < 0) return merged;
  if (merged.code > 0) await putBack(plan.root, plan.drop, run);
  await unmarkDropped(plan.root, run);
  if (merged.code === 0) await shareText(plan, run);
  return merged;
}

/** 合流の記録を先に作ってあるとき、そこへ早送りする（`resolveDivergence.ts`） */
export async function fastForwardToMerge(
  root: string,
  merge: string,
  run: GitCommandRunner,
  /** 合流の形で決めた分け方。早送りの形で決め直すと、手元で直した文を「前の文」と読む */
  plan: TwinPlan
): Promise<GitCommandResult> {
  const checked = await checkIgnoredFiles(root, merge, run);
  if (!checked.ok) return { code: 1, stdout: "", stderr: "同期から外してあるファイルが上書きされます" };
  return mergeFastForward(root, merge, checked, run, plan);
}

function runFastForward(
  cwd: string,
  target: string,
  guard: { keepIgnored: boolean },
  run: GitCommandRunner
): Promise<GitCommandResult> {
  return run(
    [
      // **作者の設定（merge.autoStash）で退避が走らないようにする。** `--no-autostash` は古い git が
      // 知らずに断るので、設定の側で切る（知らない設定は読み飛ばされる）
      "-c",
      "merge.autoStash=false",
      "merge",
      "--ff-only",
      // 確かめのあとにできたファイルは、git に断らせる
      ...(guard.keepIgnored ? ["--no-overwrite-ignore"] : []),
      target,
    ],
    cwd,
    WORKTREE_WRITE_TIMEOUT_MS
  );
}

/**
 * 早送りの前に、同期から外してあるファイルが上書きされないかを見る。調べられなかったときも止める。
 * 上書きされてよいものが在るときは、git に断らせない（中身が同じでも断るため）
 */
async function checkIgnoredFiles(
  cwd: string,
  target: string,
  run: GitCommandRunner
): Promise<
  | { ok: true; keepIgnored: boolean }
  | { ok: false; failure: Extract<PullFailure, { kind: "ignored_files" | "failed" }> }
> {
  const found = await readIgnoredCollisions(cwd, target, "replace", run);
  if (found === undefined) return { ok: false, failure: { kind: "failed", detail: IGNORED_CHECK_FAILED } };
  if (found.stop.length > 0) {
    // 2台で分かれていれば、早送りは git が断る（何も書き換えない）。ここで止めず、合流の道に確かめさせる。
    // 合流なら上書きされない形（手元でだけ外し、もう1台は触っていない）で、毎回止まらないようにする
    const straight = await run(["merge-base", "--is-ancestor", "HEAD", target], cwd, LOCAL_TIMEOUT_MS);
    if (straight.code === 1) return { ok: true, keepIgnored: true };
    return { ok: false, failure: { kind: "ignored_files", files: found.stop } };
  }
  return { ok: true, keepIgnored: found.passed.length === 0 };
}

/**
 * `target` を早送りで取り込むと変わるファイルのうち、**手元でも記録せずに変えているもの**（置き場の根からの道）。
 *
 * **読むだけで、何も書き換えない。** 調べられなければ undefined（重なりがあるものとして扱うこと）。
 *
 * 重なりは git 自身も断るが、1つだけ断らない形がある——手元で消した（記録していない）話を、もう1台が
 * 直していたとき、git は黙ってもう1台の文で書き戻す。そのため、先に突き合わせる。
 */
export async function readIncomingOverlap(
  cwd: string,
  target: string,
  run: GitCommandRunner = runGit
): Promise<string[] | undefined> {
  // 名前の変更は、元の名前と新しい名前の両方を数える（`--no-renames` で「消した」と「足した」に分かれる）。
  // `git diff` は作者の設定（diff.relative）で道の形が変わるので、設定に左右されない `diff-tree` で訊く
  const incoming = await run(
    ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "HEAD", target],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (incoming.code !== 0) return undefined;
  const working = await run(
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (working.code !== 0) return undefined;
  const local = parseStatusPorcelainPaths(working.stdout);
  const arriving = splitNulPaths(incoming.stdout);
  const mine = new Set(local.map(overlapKey));
  const overlap = arriving.filter((name) => mine.has(overlapKey(name)));
  // 投稿の記録と話の並びが別々に変わった形は、名前は重ならないのに、印が別の話に付く（設計書5.5.18）
  if (![...local, ...arriving].some(isPostingLedgerPath)) return overlap;
  const raw = ["--raw", "-z", "--no-abbrev", "--no-renames", "--no-relative", REWRITTEN_PAIR];
  const kinds = await run(["diff-tree", "-r", ...raw, "HEAD", target], cwd, LOCAL_TIMEOUT_MS);
  const localKinds = await run(["diff", ...raw, "HEAD"], cwd, LOCAL_TIMEOUT_MS);
  if (kinds.code !== 0 || localKinds.code !== 0) return undefined;
  const changedHere = readRawDiff(localKinds.stdout);
  const listed = new Set(changedHere.map(({ file }) => file));
  // まだ git が知らない新しいファイルは、差分には出ない
  const untracked = local.filter((file) => !listed.has(file)).map((file): ChangedFile => ({ file, how: "added" }));
  // 作品の場所は、作品の設定が在る所で決める（設定の置き場は、作品ごとに深さが違う）
  const configs = await run(["ls-files", "-z", "--full-name", "--", ":(top,glob)**/.aiwriter/config.json"], cwd, LOCAL_TIMEOUT_MS);
  if (configs.code !== 0) return undefined;
  const known = new Set([...splitNulPaths(configs.stdout), ...arriving, ...local].map((name) => name.normalize("NFC")));
  const workOf = (file: string): string => workFolderOf(file, (name) => known.has(name));
  const crossed: string[] = [];
  for (const file of postingsAcrossStories([...changedHere, ...untracked], readRawDiff(kinds.stdout), workOf)) {
    // 順位や読者の反応を書いただけなら、印は動かない
    const lines = await run(["diff", "-U0", "--no-color", "--no-ext-diff", "HEAD", "--", `:(top,literal)${file}`], cwd, LOCAL_TIMEOUT_MS);
    const arrivingLines = await run(["diff", "-U0", "--no-color", "--no-ext-diff", "HEAD", target, "--", `:(top,literal)${file}`], cwd, LOCAL_TIMEOUT_MS);
    if (lines.code !== 0 || arrivingLines.code !== 0) return undefined;
    if (untracked.some((one) => one.file === file) || touchesPostingMarks(`${lines.stdout}\n${arrivingLines.stdout}`)) crossed.push(file);
  }
  return [...new Set([...overlap, ...crossed])];
}

/**
 * 道の突き合わせの鍵。**同じファイルを別のファイルと読まない側へ倒す**——大文字と小文字だけの違い
 * （Windows・Mac では同じファイル）と、Mac の濁点の書き方（NFD）の違いを揃える。
 * 揃えすぎても、重なりとして扱う道（記録してから合流）へ回るだけで、文は失われない
 */
function overlapKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/**
 * git が食い違ったままとしているファイル。**置き場ぜんぶを、置き場の根からの道で**返す。
 *
 * 書庫では1つの置き場に複数の作品が入る。`git ls-files -u` をそのまま打つと、いま居る作品の下しか
 * 見ず、別の作品の食い違いを見落とす。読めなければ undefined（「無い」と決めつけない）。
 */
export async function readUnmergedFiles(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string[] | undefined> {
  const stages = await readUnmergedStages(cwd, run);
  return stages && [...stages.keys()];
}

/**
 * 食い違ったままのファイルごとに、git が持っている版の番号（1＝共通の祖先・2・3）。道は `readUnmergedFiles` と同じ。
 *
 * **「片方で消した」は、必ずここで見分ける。** `showStage` が undefined を返すのは、版が無いときだけではない
 * （大きすぎて受け取れない・時間切れ）。それを「消した」と読むと、読めなかったファイルを消してしまう。
 */
export async function readUnmergedStages(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<Map<string, ReadonlySet<number>> | undefined> {
  const listed = await run(["ls-files", "-u", "-z", "--full-name", "--", ":/"], cwd, LOCAL_TIMEOUT_MS);
  if (listed.code !== 0) return undefined;
  const stages = new Map<string, Set<number>>();
  for (const line of splitNulPaths(listed.stdout)) {
    // 1行は「権限 番号 版<タブ>道」。同じ道が版の数だけ並ぶ
    const tab = line.indexOf("\t");
    const name = line.slice(tab + 1);
    const known = stages.get(name) ?? new Set<number>();
    known.add(Number(line.slice(0, tab).split(" ").at(-1)));
    stages.set(name, known);
  }
  return stages;
}

/**
 * gitがマージ未解決としているファイル（**訊ねたフォルダーの中だけ・そこからの道**）。
 *
 * 本文に競合マーカーが残っているだけの状態とは区別する。
 * こちらは「マージの途中」なので、`checkout --ours` でgitに
 * 版を書き戻させることができる。
 *
 * 置き場ぜんぶを根からの道で訊くのは `readUnmergedFiles`。ここで `git diff --name-only` を使うと、
 * 書庫では道が置き場の根からになり、作品からの道と突き合わせても1件も当たらない（2026-12-24）。
 */
export async function unmergedPaths(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string[]> {
  const result = await run(["ls-files", "-u", "-z"], cwd, LOCAL_TIMEOUT_MS);
  if (result.code !== 0) return [];
  return [...new Set(splitNulPaths(result.stdout).map((line) => line.slice(line.indexOf("\t") + 1)))];
}

/**
 * マージ未解決で、**競合マーカーの行が残っている**ファイル（置き場の根からの道）。記録の直前に見る。
 *
 * 作者が手で合わせて印を消したファイルは、git ではまだ未解決でも記録してよいので、中身で見る。
 * 調べられなければ undefined（無いと決めつけると、マーカー入りの原稿を記録しうる）。
 */
export async function readLeftoverConflicts(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string[] | undefined> {
  const unmerged = await readUnmergedFiles(cwd, run);
  if (!unmerged) return undefined;
  if (unmerged.length === 0) return [];
  // 道を並べて訊かない（多いと Windows の命令の長さを越えて git が起きない）。置き場ぜんぶを探して突き合わせる。
  // 文字コードを問わず探す（-a）。終了コードは 0＝ある／1＝無い
  const found = await run(
    ["grep", "--full-name", "-a", "-l", "-z", "-E", `${GIT_START_PATTERN}|${GIT_END_PATTERN}`, "--", ":/"],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (found.code === 1) return [];
  if (found.code !== 0) return undefined;
  const marked = new Set(splitNulPaths(found.stdout));
  return unmerged.filter((name) => marked.has(name));
}

/**
 * 競合したファイルを、選んだ側の版で確定させる。
 *
 * **書き込むのはgitである。** この拡張機能は既存の原稿ファイルを
 * 上書きしないという不変条件を持つ（`atomicWrite.ts` 参照）ので、
 * 自分でバイト列を書かず、gitに索引から書き戻させる。
 * 文字コードもgitが持っているものがそのまま出る。
 */
export async function checkoutSide(
  cwd: string,
  relativePath: string,
  side: "ours" | "theirs",
  run: GitCommandRunner = runGit
): Promise<{ ok: boolean; detail?: string }> {
  const checkout = await run(
    ["checkout", `--${side}`, "--", relativePath],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (checkout.code !== 0) {
    return { ok: false, detail: describeFailure(checkout) };
  }

  // 解決済みとして印を付けないと、マージが終わらず
  // 「未解決の競合」が残り続ける
  const add = await run(["add", "--", relativePath], cwd, LOCAL_TIMEOUT_MS);
  if (add.code !== 0) return { ok: false, detail: describeFailure(add) };
  return { ok: true };
}

/** いまの中身のまま「決まった」と git に伝える（食い違ったままのファイルを片づける） */
export async function settleAsIs(
  cwd: string,
  relativePath: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: boolean; detail?: string }> {
  const added = await run(["add", "--", relativePath], cwd, LOCAL_TIMEOUT_MS);
  return added.code === 0 ? { ok: true } : { ok: false, detail: describeFailure(added) };
}

/** 「消した」ほうを残すと決めた。食い違ったままのファイルを、置き場から外す */
export async function settleAsRemoved(
  cwd: string,
  relativePath: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: boolean; detail?: string }> {
  const removed = await run(["rm", "-q", "--", relativePath], cwd, LOCAL_TIMEOUT_MS);
  return removed.code === 0 ? { ok: true } : { ok: false, detail: describeFailure(removed) };
}

/**
 * 選んだ側で確定できたかどうかだけを返す。
 *
 * **合流の途中から呼ぶ側のための形である。** 落ちたらファイル単位で
 * 知らせるのではなく `merge --abort` でまとめて戻すので、理由の文字列は
 * 使い道が無い。**写しを作らないため、中身は `checkoutSide` に任せる**
 * ——合流（`features/resolveDivergence.ts`）と1件ずつの見比べ
 * （`features/resolveConflicts.ts`）の両方がここを通る。
 */
export async function keepSideOfConflict(
  cwd: string,
  relativePath: string,
  side: "ours" | "theirs",
  run: GitCommandRunner = runGit
): Promise<boolean> {
  return (await checkoutSide(cwd, relativePath, side, run)).ok;
}

/** 索引の特定の版を取り出す。1=共通の祖先 / 2=この環境 / 3=別環境 */
export async function showStage(
  cwd: string,
  relativePath: string,
  stage: 1 | 2 | 3,
  run: GitCommandRunner = runGit,
  /** 受け取る上限（バイト）。省けば既定の4MB——越えたものは「文字で見せられない」側に落ちる（写真など） */
  maxOutput?: number
): Promise<string | undefined> {
  const args = ["show", `:${stage}:${relativePath}`];
  const result =
    maxOutput === undefined
      ? await run(args, cwd, LOCAL_TIMEOUT_MS)
      : await run(args, cwd, LOCAL_TIMEOUT_MS, { maxOutput });
  return result.code === 0 ? result.stdout : undefined;
}

/**
 * 台帳（編集履歴など）を git から受け取るときの上限。使っていれば何MBにも育つので、既定の4MBでは読めず、
 * 行を混ぜられなくなる。GitHub に送れる1ファイルの上限（100MB）より大きくしておく
 */
export const LEDGER_MAX_OUTPUT = 128 * 1024 * 1024;

/** 現在のHEADのコミットID。取れなければ undefined */
export async function headCommit(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  const result = await run(["rev-parse", "HEAD"], cwd, LOCAL_TIMEOUT_MS);
  if (result.code !== 0) return undefined;
  const id = result.stdout.trim();
  return /^[0-9a-f]{7,64}$/i.test(id) ? id : undefined;
}

/**
 * 2つのコミットの間で変わったファイル（作品フォルダーからの相対パス）。
 *
 * pullで一度に大量のファイルが変わるため、**何が変わったかはgitに聞く**
 * （設計書5.5.13）。こちらで全ファイルのハッシュを取り直すより速く、
 * 削除・改名も正確に分かる。
 */
export async function changedFilesBetween(
  cwd: string,
  from: string,
  to: string,
  run: GitCommandRunner = runGit
): Promise<string[]> {
  const result = await run(
    // -z: パスをNUL区切りで出す。日本語や空白を含むパスが
    // 引用符付きで返るのを避ける（引用の解除で事故りやすい）
    ["diff", "--name-only", "-z", from, to],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (result.code !== 0) return [];
  return result.stdout.split("\0").filter((name) => name !== "");
}

/**
 * 分かれたあと、**それぞれの側で変わったファイル**（設計書6.15.1）。
 *
 * 機械を行き来したときに「自動で揃えてよいか」を決めるのに使う。
 * **重なりはファイル単位で見る**——行単位で見て自動で混ぜると、
 * どちらの文章が消えたか作者が気づけない（設計書6.15）。
 *
 * 3点（`...`）で訊くと、gitが分かれ目（merge-base）を自分で見つけてくれる。
 * 分かれ目を別に訊かずに済むので、往復が1回減る。
 *
 * **ローカルだけで完結する**（取得済みの上流を見るだけ）。読めなければ
 * 両側とも空で返す——呼び出し側は「調べられなかった」を
 * **重なっている側へ倒して**扱うこと。
 */
export async function changedFilesEachSide(
  cwd: string,
  upstream: string,
  run: GitCommandRunner = runGit
): Promise<{ ok: boolean; local: string[]; remote: string[] }> {
  const local = await run(
    ["diff", "--name-only", "-z", `${upstream}...HEAD`],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (local.code !== 0) return { ok: false, local: [], remote: [] };
  const remote = await run(
    ["diff", "--name-only", "-z", `HEAD...${upstream}`],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (remote.code !== 0) return { ok: false, local: [], remote: [] };
  return {
    ok: true,
    local: splitNulPaths(local.stdout),
    remote: splitNulPaths(remote.stdout),
  };
}

/**
 * 同期でこの回に関わる道（置き場の根からの相対の道）を集める（作者の指摘、2026-10-12 夜）。
 *
 * 記録待ち（作業ツリーの変更・未追跡）と、上流があれば送信待ち・取り込み待ちの
 * 両側。「すべて同期」が書庫の中の**どの作品の名前を出すか**を決める材料で、
 * 手順そのもの（何を記録・送信するか）には使わない。
 *
 * **自動で書き換わるもの（執筆量の記録）は除く。** 件数の数え方
 * （`parseStatusPorcelain`）と同じ考えで、作者が何もしていない作品の名前を出さない。
 *
 * 読めなかったら undefined——呼び出し側は作品名を出さず、置き場の名前だけにする。
 */
export async function readPendingPaths(
  root: string,
  status: GitSyncStatus,
  run: GitCommandRunner = runGit
): Promise<string[] | undefined> {
  const working = await run(
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    root,
    LOCAL_TIMEOUT_MS
  );
  if (working.code !== 0) return undefined;
  const found = parseStatusPorcelainPaths(working.stdout);

  if (status.kind === "tracked" && (status.ahead > 0 || status.behind > 0)) {
    const sides = await changedFilesEachSide(root, status.upstream, run);
    if (!sides.ok) return undefined;
    found.push(...sides.local, ...sides.remote);
  }
  return [...new Set(found)].filter(
    (one) => !mentionsAutoWrittenPath(one)
  );
}

/**
 * `git status --porcelain -z` の出力から道だけを取り出す。
 *
 * `-z` では1件が「XY 道」で、**改名・複写（X か Y が R/C）だけは、続く1件に
 * 元の道が前置きなしで来る。** 両方を返す（元の場所の作品も変わっている）。
 */
export function parseStatusPorcelainPaths(stdout: string): string[] {
  const fields = splitNulPaths(stdout);
  const paths: string[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    paths.push(field.slice(3));
    if (/[RC]/.test(code) && index + 1 < fields.length) {
      index++;
      paths.push(fields[index]);
    }
  }
  return paths;
}

/** 半分近くが置き換わったファイルを、git に「書き換わった」（M に数字が付く）と言わせる指定 */
const REWRITTEN_PAIR = "-B40%/40%";

/**
 * `--raw -z` の差分。同じ文を直しただけ（`how` が edited）と言うのは、書き換わっておらず、中身がほかの変わった
 * ファイルから来たのでもないとき（短い話を入れ替えると、git は書き換わったと言わない）
 */
function readRawDiff(stdout: string): ChangedFile[] {
  const fields = splitNulPaths(stdout);
  const rows = fields.flatMap((field, at) => {
    const file = fields[at + 1];
    if (!field.startsWith(":") || at % 2 !== 0 || file === undefined) return [];
    const [, , before, after, kind] = field.split(" ");
    return [{ file, before, after, kind }];
  });
  const old = new Set(rows.map(({ before }) => before));
  return rows.map(({ file, after, kind }) => ({
    file,
    // 足した話の中身が、前から在る話の物なら、並びが動いている
    how: old.has(after) ? "other" : kind === "M" ? "edited" : kind === "A" ? "added" : "other",
  }));
}

/** NUL区切りのパス一覧をほどく。**区切りはエスケープで書く**（生の制御文字を置かない） */
function splitNulPaths(stdout: string): string[] {
  return stdout.split("\0").filter((name) => name !== "");
}

/** 送信の結果 */
export interface PushResult {
  ok: boolean;
  /** git の文の全文。**ログ用**で、画面にはそのまま出さない */
  detail?: string;
  /**
   * 送り先が受け取ったうえで断った（`! [remote rejected]`・`! [rejected]`。設計書5.5.21）。
   * 回線が無くて届かなかったときは立たない（`isPushRejected`）
   */
  rejected?: boolean;
  /** 画面に出す理由の行（warning・hint を外し、エラーの行を前に出したもの） */
  reason?: string;
}

/** 送信する。**必ず作者の操作を起点に呼ぶこと。** */
export async function push(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<PushResult> {
  const result = await run(["push"], cwd, FETCH_TIMEOUT_MS);
  if (result.code === 0) return { ok: true };
  const text = `${result.stderr}\n${result.stdout}`;
  const reason = pickGitFailureReason(text);
  return {
    ok: false,
    detail: describeFailure(result),
    ...(isPushRejected(text) ? { rejected: true } : {}),
    ...(reason ? { reason } : {}),
  };
}

/**
 * 合流（merge）・取り込み直し（cherry-pick）・打ち消し（revert）の途中か。
 *
 * **途中の置き場は、自動では送らない**（設計書6.15.1、自動の送り直し）。
 * 競合が残っていれば `unmerged` で分かるが、競合を解いたあと記録する前の
 * 合流は `unmerged` が0になる。そこで送ると、作者がまだ確かめていない
 * 段階の履歴が出ていく。
 *
 * 取り込み直し（rebase）の途中はHEADが枝から外れる（`detached`）ので、
 * `readSyncStatus` の時点で分かる。ここでは見ない。
 *
 * **読めなかったら「途中」とみなす**——送らない側へ倒す。
 */
export async function readOperationInProgress(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  for (const ref of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    const result = await run(
      ["rev-parse", "-q", "--verify", ref],
      cwd,
      LOCAL_TIMEOUT_MS
    );
    // 0 は「ある」、1 は「無い」（-q で黙って1を返す）。それ以外は読めていない
    if (result.code === 0) return ref;
    if (result.code !== 1) return `${ref}（読み込めませんでした）`;
  }
  return undefined;
}

/**
 * `rev-list --left-right --count <upstream>...HEAD` の出力を読む。
 *
 * 左が上流にだけあるコミット（＝この環境が遅れている数）、
 * 右がHEADにだけあるコミット（＝まだ送っていない数）。
 */
export function parseAheadBehind(
  stdout: string
): { behind: number; ahead: number } | undefined {
  const matched = /^\s*(\d+)\s+(\d+)\s*$/.exec(stdout);
  if (!matched) return undefined;
  return { behind: Number(matched[1]), ahead: Number(matched[2]) };
}

/**
 * `git status --porcelain` を数える。
 *
 * 未追跡ファイル（`??`）も変更に含める。原稿を新しく足しただけで
 * まだ追加していない状態は、送信し忘れると失われるため。
 */
export function parseStatusPorcelain(stdout: string): {
  dirty: number;
  unmerged: number;
} {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
  let unmerged = 0;
  let dirty = 0;
  for (const line of lines) {
    const conflicted = isUnmergedCode(line.slice(0, 2));
    if (conflicted) unmerged++;
    // **競合しているなら数える。** 自動で書かれるものでも、
    // 競合を見逃すわけにはいかない
    if (conflicted || !isAutoWrittenLine(line)) dirty++;
  }
  return { dirty, unmerged };
}

/** その行が、拡張機能の自動書き換えぶんか */
export function isAutoWrittenLine(line: string): boolean {
  // porcelain の行は「XY パス」の形。日本語のパスは引用符で囲まれるので、
  // パスを取り出そうとせず、行に含まれるかだけを見る
  const normalized = line.replace(/\\/g, "/");
  return mentionsAutoWrittenPath(normalized);
}

/**
 * マージ未解決を表すコード。
 *
 * 片側でも `U` ならマージ未解決。加えて `AA`（両方で追加）と
 * `DD`（両方で削除）も未解決として扱う（gitの定義どおり）。
 */
function isUnmergedCode(code: string): boolean {
  if (code.length < 2) return false;
  const [x, y] = code;
  if (x === "U" || y === "U") return true;
  return code === "AA" || code === "DD";
}

/** 失敗の説明。ログへ残す用で、通知にはそのまま出さない */
function describeFailure(result: GitCommandResult): string {
  const detail = [result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join(" / ");
  return detail || `gitが終了コード ${result.code} で終了しました`;
}

/**
 * この環境の git の `user.name`。
 *
 * **編集履歴と競合画面で、同じ名前を出すために使う**（設計書5.6）。
 * 履歴では「誰が直したか」、競合では「どちらの版か」を示すが、
 * **別々の名前を出すと、作者は同じ人だと分からない。**
 */
export async function gitUserName(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  const result = await run(["config", "user.name"], cwd, LOCAL_TIMEOUT_MS);
  if (result.code !== 0) return undefined;
  const name = result.stdout.trim();
  return name || undefined;
}

/**
 * そのファイルを最後に触ったコミットの著者名。
 *
 * **競合の画面で「誰の版か」を出すために使う**（設計書5.5.4）。
 * 「別環境の版」とだけ出すと、**編集部の直しが自分の書き忘れに見える。**
 *
 * @param revision 見たい側。競合中なら `MERGE_HEAD`（取り込もうとしている側）
 */
export async function lastAuthorOf(
  cwd: string,
  relativePath: string,
  revision: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  const result = await run(
    // %an は著者名。-1 で最後の1件だけ
    ["log", "-1", "--format=%an", revision, "--", relativePath],
    cwd,
    LOCAL_TIMEOUT_MS
  );
  if (result.code !== 0) return undefined;
  const name = result.stdout.trim();
  return name || undefined;
}

/**
 * この作品での `core.autocrlf` の設定。
 *
 * **gitの書き換えは、この拡張機能の管轄外である**（設計書5.5.1）。
 * 本拡張機能は「文字コード・改行コードを保持して書き戻す」を最優先の
 * 決まりにしているが、`git pull` は `core.autocrlf` が有効だと
 * **チェックアウトのときに改行を書き換える。**
 *
 * Windowsでは既定で `true` になっていることが多い。**LFで書いた原稿が、
 * 取り込んだだけでCRLFに変わる。** 投稿サイトのダウンロード形式を
 * そのまま置いている作品では、元の場所へ戻せなくなる。
 *
 * 止める手立ては無いので、**起きうることを伝える**。
 */
export async function readAutoCrlf(
  cwd: string,
  run: GitCommandRunner = runGit
): Promise<string | undefined> {
  const result = await run(["config", "core.autocrlf"], cwd, LOCAL_TIMEOUT_MS);
  // 設定が無ければ非0で返る。それは「未設定」であって失敗ではない
  if (result.code !== 0) return undefined;
  const value = result.stdout.trim().toLowerCase();
  return value || undefined;
}

/**
 * その設定だと、取り込みで改行が書き換わりうるか。
 *
 * - `true` … チェックアウトでCRLFへ、コミットでLFへ変える。**書き換わる**
 * - `input` … コミットでLFへ変えるだけ。チェックアウトでは触らない
 * - `false` / 未設定 … 触らない
 */
export function rewritesLineEndings(autoCrlf: string | undefined): boolean {
  return autoCrlf === "true";
}

/** 作者へ伝える文。**何が起きるか・どうすれば止まるかの両方を言う** */
export function describeAutoCrlfRisk(): string {
  return (
    "Gitの設定（core.autocrlf）が有効なため、取り込みのときに改行コードが" +
    "書き換わることがあります。\n\n" +
    "この拡張機能は改行を保ったまま書き戻しますが、Gitによる書き換えまでは" +
    "止められません。投稿サイトからダウンロードした原稿をそのまま保存している" +
    "場合、元の形と変わってしまうことがあります。\n\n" +
    "気になる場合は、この作品のフォルダーで次を実行してください。\n\n" +
    "  git config core.autocrlf false"
  );
}

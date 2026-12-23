import * as vscode from "vscode";
import * as path from "./paths";
import { redactUrlCredentials } from "./redactUrl";
import { concatBytes } from "./concatBytes";
import { isWorkFolderPresent } from "./workFolderPresence";
import { isNotFound } from "./fileRead";

/**
 * 診断用のログ。
 *
 * AI呼び出しの失敗は、通知には「何が起きたか」と「次にどうするか」だけを出し、
 * プロバイダーが返した本文は載せていない。通知は目に入りやすく、
 * 応答本文に何が混ざるかを制御できないため。
 *
 * ただし本文が**どこにも残らない**と、作者が原因にたどり着けず、
 * こちらも直しようがない。そこで作者が自分で開くログにだけ残す。
 *
 * **出力パネルに加えてファイルにも書く。** パネルの内容はVS Codeを閉じると消え、
 * 作者が画面を写して伝えるしかなくなる。とくに「止まった」ときは
 * 失敗の記録が残らないため、どこまで進んだかを後から追えることが要る。
 * 置き場所は `.aiwriter/logs/`（Git同期の対象外）。
 */

let channel: vscode.OutputChannel | undefined;

/** ログを書き込む先。作品を開いたときに設定する */
let logFilePaths: readonly string[] = [];
/** 書き込みは順番に行う。並行して呼ばれると行が混ざる */
let writeQueue: Promise<void> = Promise.resolve();

/**
 * 作品が決まらない処理のログを置く場所（拡張機能の保管庫）。
 *
 * `extension.ts` の起動時に一度だけ登録する。**作品を選ばせない**
 * ——AIチューニングのように作品をまたぐ処理で作品を訊くのは、答えが
 * 結果に影響しないのに手を止めさせるだけである。
 */
let fallbackLogRoot: string | undefined;

/** 作品が決まらない処理のログの置き場所。起動時に一度だけ呼ぶ */
export function setFallbackLogRoot(rootPath: string): void {
  fallbackLogRoot = rootPath;
}

/**
 * ログファイルの置き場所を決める。
 * 作品ごとに分けず1つにするのは、作品をまたいだ操作の順序も追いたいため。
 *
 * **作品が決まらないときは保管庫へ倒す**（作者の裁定、2026-09-19）。
 * それまでは書き先が定まらず、**直前に別の作品を触っていればその作品の
 * ログへ紛れ、触っていなければどこにも残らなかった。** 実機では書庫に
 * 作品が複数あったためチューニングの記録が1行も残らず、12分かけて測った
 * 結果も「反映待ちで止まっていること」も、通知が消えた時点で失われた。
 *
 * 置き場所の考え方は生成文書（`views/openDocument.ts`）と同じで、
 * **作品が分かるなら作品の下、分からないなら拡張機能の保管庫**である。
 */
export function useLogFile(workFolderPath: string | undefined): void {
  useLogFiles(workFolderPath === undefined ? [] : [workFolderPath]);
}

/**
 * ログの書き先を**複数**に向ける（作者の裁定 2026-11-05、残課題 J10）。
 *
 * 書庫をまとめて同期した記録は、その同期に関わった作品それぞれのログへ同じ行を
 * 書く。空配列は「書き先を決めない」＝`useLogFile(undefined)` と同じで、
 * 既定の置き場（`setFallbackLogRoot`）へ書く。
 */
export function useLogFiles(workFolderPaths: readonly string[]): void {
  if (workFolderPaths.length === 0) {
    const fallback = resolveLogFilePath(undefined);
    logFilePaths = fallback ? [fallback] : [];
    return;
  }
  const resolved: string[] = [];
  for (const folder of workFolderPaths) {
    const file = resolveLogFilePath(folder);
    if (file && !resolved.includes(file)) resolved.push(file);
  }
  logFilePaths = resolved;
}

function resolveLogFilePath(
  workFolderPath: string | undefined
): string | undefined {
  const root = workFolderPath ?? fallbackLogRoot;
  return root ? path.join(root, ".aiwriter", "logs", "actions.log") : undefined;
}

/** 書き先を束ねた記録係（`workLog`） */
export interface WorkLog {
  line(message: string): void;
  step(message: string): void;
  failure(context: string, detail: Record<string, unknown>): void;
}

/**
 * **書き先を、呼んだ時点の作品に固定した記録係**を返す。
 *
 * `useLogFile` の書き先は拡張機能の中で1つの共有の値で、どの操作でも
 * 向け直せる。短い操作はそれで足りるが、**AIを何十秒も待つ長い処理**では、
 * 待っているあいだに作者が別の作品の画面を開くと共有の値が向け直され、
 * 処理の残りの行が**別の作品のログへ紛れる**（2026-10-10 の実機：
 * 「ハイエルフ未亡人」の抽出を中止した「チャンクの処理を終了: 0/4」の行が、
 * 直前に触っていた「肉片とラジオと心霊現象」のログに入り、本来の作品の
 * ログには残らなかった）。
 *
 * 長い処理は始めにこれで作品を決め、以後の行はこの記録係から書く。
 * **共有の値には触らない**——触ると、同時に動いているほかの操作の行が
 * 今度はこちらの作品へ紛れる。作品が決まらないとき（`undefined`）の
 * 保管庫も、**束ねた時点で**決める。
 */
export function workLog(workFolderPath: string | undefined): WorkLog {
  const target = resolveLogFilePath(workFolderPath);
  const line = (message: string): void =>
    writeLine(message, target ? [target] : []);
  return {
    line,
    step: line,
    failure: (context, detail) => line(formatFailure(context, detail)),
  };
}

/**
 * **AIの層（プロバイダー・関所）が1回の呼び出しの中で書く記録係**
 * （2026-10-11。0.101.15 の残り）。
 *
 * 長い処理は `workLog` で作品へ束ねたが、その中で呼ばれるAIの層は共有の
 * 書き先へ書いていた。待っているあいだに別の作品の画面が開かれると、
 * 「指定を外して再試行します」のような行が開いた作品のログへ紛れる。
 * 呼び出しは `GenerateMeta.workFolder` で作品を持っているので、それへ書く。
 *
 * **`workLog(undefined)` とは振る舞いが違う。** あちらは作品が決まらない
 * 処理を保管庫へ固定する。こちらは作品の分からない呼び出し（接続確認・
 * モデル一覧など）を、**今までどおり呼んだ時点の共有の書き先**へ書く——
 * 作品の画面から接続確認をした行は、その作品のログに残っていてよい。
 *
 * 引数は `GenerateMeta` の形だけを受ける（`core` から `ai` の型を引かない）。
 */
export function aiCallLog(
  meta: { workFolder?: string } | undefined
): WorkLog {
  const workFolder = meta?.workFolder;
  if (workFolder) return workLog(workFolder);
  return {
    line: logLine,
    step: logLine,
    failure: logFailure,
  };
}

/**
 * 動作の記録（`.aiwriter/logs/actions.log`）1ファイルの上限。
 *
 * **ログのバイト上限は3つある。値も違う**（設計書6.77の第2段で名前だけ揃えた）。
 * `chatLog.ts` の `MAX_CHAT_LOG_BYTES`（相談の記録）と
 * `usageLog.ts` の `MAX_USAGE_LOG_BYTES`（呼び出し量の表）がそれで、
 * **用途が違うので値も違う**——寄せない。ここは1行が短い代わりに件数が多く、
 * 直近が読めればよいので、いちばん小さい。
 */
const MAX_ACTION_LOG_BYTES = 1_000_000;

/**
 * 書きかけのログの書き込みが終わるのを待つ（試験の後始末のため）。
 *
 * ログは待ち行列で順に書くので、呼んだ処理が終わったあとにも書き込みが届く。開発用の試験が
 * 一時フォルダーを消したあとにそれが届くと、`.aiwriter/logs/actions.log` だけのフォルダーが
 * 作り直されて %TEMP% に残っていた（2026-11-05、数百個）。消す前にこれを待つ。
 * もう1つの道は、あとの処理が書き先を決め直さずに `logLine` を呼び、消した作品のログへ書くこと
 * （共有の書き先 `logFilePaths` が残っているため）。試験は消す前に `useLogFile(undefined)` で外す
 */
export function settleLogWrites(): Promise<void> {
  return writeQueue;
}

/** 書き先ごとの、まだ書いていない行（次の書き込みでまとめて書く） */
let pendingLines = new Map<string, string[]>();
let flushQueued = false;

function appendToFile(text: string, targets: readonly string[]): void {
  if (targets.length === 0) return;

  /*
    **待っている行は、書き先ごとに1回の読み書きへまとめる**（2026-11-05）。
    1行ごとにファイルを丸ごと読んで書き直す作りなので、書庫の全作品（7つ）へ向けた
    ところに行が10本続くと、読み書き140回になる。待ち行列の順は保ったまま、
    前の書き込みが終わるまでに溜まった行を1回で書く（読み書きは書き先の数だけ）。
  */
  for (const target of targets) {
    const lines = pendingLines.get(target);
    if (lines) lines.push(text);
    else pendingLines.set(target, [text]);
  }
  if (flushQueued) return;
  flushQueued = true;

  // 失敗しても本来の処理は止めない。ログが書けないことより、
  // 抽出が中断するほうが作者にとって困る。
  // 書き先が複数でも待ち行列は1本のまま、書き先ごとに順に書く
  // （1か所の失敗でほかの書き先を落とさない）
  writeQueue = writeQueue
    .then(async () => {
      flushQueued = false;
      const taken = pendingLines;
      pendingLines = new Map();
      // 先に取り分けてから訊く（訊いている間に届いた行は、次のまとめに入る）
      const batch = await divertMissingWorks(taken);
      for (const [target, lines] of batch) {
        try {
          await appendOne(lines.join("\n"), target);
        } catch (error) {
          // 次の書き先へ。**在るのに読めなかったログは、空とみなして書き直さない**（前の行が全部消える）。
          // 行は控えておき、次にその書き先へ書くときに一緒に書く
          if (error instanceof LogUnreadableError) keepForLater(target, lines);
        }
      }
    })
    .catch(() => undefined);
}

/**
 * **フォルダーが見つからない作品へは書かない。その行は保管庫のログへ回す**（2026-11-14。設計書5.5.14）。
 *
 * 書く前の `createDirectory` は親を全部作るので、無い作品の `<作品>/.aiwriter/logs/` へ書くと
 * 作品のフォルダーごと作り直す。作り直された作品は「在る」と読まれ、次の同期で守り
 * （`findMissingWorks`）が効かなくなる——移した作品の削除を記録・送信した 11-14 の件と同じ形になる。
 * 書き先を決める側（`useLogFile` を呼ぶ所）は何十か所もあるので、書く所の1か所で止める。
 *
 * - 判定は同期と同じ `isWorkFolderPresent`（写しを作らない）。**まとめた1回の書き込みごとに
 *   書き先1つにつき1回**だけ訊く（1行ごとには訊かない）
 * - 作品のフォルダーが在って `.aiwriter/logs` が無いだけなら、今までどおり作って書く
 * - 保管庫の置き場は、今までどおり作ってよい（拡張機能の持ち物）
 * - 保管庫が決まっていなければ、その行はファイルには残らない（出力パネルには出ている）
 */
async function divertMissingWorks(
  batch: Map<string, string[]>
): Promise<Map<string, string[]>> {
  const fallback = resolveLogFilePath(undefined);
  const result = new Map<string, string[]>();
  const add = (target: string, lines: readonly string[]): void => {
    const found = result.get(target);
    if (found) found.push(...lines);
    else result.set(target, [...lines]);
  };
  for (const [target, lines] of batch) {
    if (target === fallback) {
      add(target, lines);
      continue;
    }
    // 書き先は `<作品>/.aiwriter/logs/actions.log`（`resolveLogFilePath`）
    const workFolder = path.dirname(path.dirname(path.dirname(target)));
    if (await isWorkFolderPresent(workFolder)) {
      add(target, lines);
      continue;
    }
    if (!fallback) continue;
    add(fallback, [
      `（作品のフォルダーが見つからないので、${workFolder} のログの代わりにここへ書きます）`,
      ...lines,
    ]);
  }
  return result;
}

/** ログのファイルは在るのに、読めなかった */
class LogUnreadableError extends Error {}

/** 書けずに控えておく行の上限（書き先ごと）。読めないままなら、古いほうから捨てる */
const MAX_KEPT_LINES = 500;

function keepForLater(target: string, lines: readonly string[]): void {
  pendingLines.set(target, [...lines, ...(pendingLines.get(target) ?? [])].slice(-MAX_KEPT_LINES));
}

async function appendOne(text: string, target: string): Promise<void> {
  const uri = path.toUri(target);
  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
  let existing: Uint8Array;
  try {
    existing = await vscode.workspace.fs.readFile(uri);
  } catch (error) {
    if (!isNotFound(error)) throw new LogUnreadableError();
    existing = new Uint8Array();
  }
  const addition = new TextEncoder().encode(`${text}\n`);
  // 上限を超えたら古いほうから捨てる。直近が読めることを優先する
  const merged =
    existing.byteLength + addition.byteLength > MAX_ACTION_LOG_BYTES
      ? addition
      : concatBytes(existing, addition);
  await vscode.workspace.fs.writeFile(uri, merged);
}

export function outputChannel(): vscode.OutputChannel {
  if (!channel) {
    channel = vscode.window.createOutputChannel("小説AI執筆補助");
  }
  return channel;
}

export function disposeLog(): void {
  channel?.dispose();
  channel = undefined;
}

export function showLog(): void {
  outputChannel().show(true);
}

/**
 * ログの時刻。**作者の時計に合わせる（現地時刻）。**
 *
 * 以前は `toISOString()`（UTC）で書いていた。日本時間とは9時間ずれるため、
 * 実際には1分前に書かれた行が「9時間前」に見え、**動いているのに
 * 止まったように見える。** 実際に作者が「また止まってそう」と判断した
 * ときの抽出は、その1〜2分前まで正常に進んでいた。
 *
 * 日付も入れる。ファイルには複数日ぶんが残るので、
 * 時刻だけだと「今日のものか」が分からない。
 */
export function formatLogTime(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  );
}

export function logLine(message: string): void {
  // 書き先は**呼ばれた瞬間の**共有の値で決まる（長い処理は `workLog` を使う）
  writeLine(message, logFilePaths);
}

function writeLine(message: string, targets: readonly string[]): void {
  const line = `[${formatLogTime()}] ${redactSecrets(message)}`;
  outputChannel().appendLine(line);
  appendToFile(line, targets);
}

/**
 * 処理の区切りを記録する。
 *
 * **止まったときは失敗が記録されない。** 何番目のチャンクまで進んで、
 * どこから応答が返らなくなったのかが、あとから追えるようにしておく。
 * 本文そのものは書かない（原稿がログへ漏れるのを避ける）。
 */
export function logStep(message: string): void {
  logLine(message);
}

/**
 * AIの応答をログに残すときの字数（設計書6.77の第2段）。
 *
 * **全文は残さない。** 読み取れなかった応答は数万字のこともあり、
 * そのまま書くとログが1件で埋まって、ほかの失敗が見えなくなる。
 * 原因の見当をつけるには先頭だけで足りる（形が違うのか、断り文句なのか、
 * 途中で切れたのかは冒頭に出る）。
 *
 * **14の機能が同じ切り詰めを自分で書いていた**うち、5つが300字、
 * 9つが400字と割れていた。少ないほうへ揃えると手がかりが減るので、
 * 多いほう（最頻値）に合わせた。
 */
export const MAX_LOGGED_RESPONSE_CHARS = 400;

/**
 * AIの応答を、ログへ載せられる長さに切り詰める。
 *
 * **切り詰めた印（「…」など）は足さない。** ログに残る文字列が
 * 「AIが返した本文そのもの」でなくなると、作者がそのまま検索したときに
 * 見つからない。
 */
export function responseExcerptForLog(text: string): string {
  return text.slice(0, MAX_LOGGED_RESPONSE_CHARS);
}

/**
 * 読み取れなかった応答の「形」を1行で表す（全文の代わり）。
 *
 * **400字の抜粋だけでは、形が違うのか途中で切れたのかが分からないことがある。**
 * 2026-10-10 の冒頭診断では、抜粋が長い1項目の途中で終わり、答えの最上位に
 * `elements` が無い（`five_w1h` という別の形で返った）ことは、抜粋の先頭を
 * 読み解いて初めて分かった。総字数と最上位の鍵を並べれば一目で分かる。
 * 全文は残さない（`MAX_LOGGED_RESPONSE_CHARS` の理由と同じ）。
 */
export function responseShapeForLog(text: string): string {
  const length = `${text.length.toLocaleString("ja-JP")}字`;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return `${length}／JSONの括弧が見当たらない`;
  }
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return `${length}／JSONだが object ではない`;
    }
    return `${length}／最上位の鍵: ${Object.keys(parsed).join(", ") || "（なし）"}`;
  } catch {
    // 閉じ括弧まで揃わない＝途中で切れた可能性が高い
    return `${length}／JSONとして読めない（途中で切れた可能性）`;
  }
}

/** 失敗の詳細を、作者が読める形で残す */
export function logFailure(
  context: string,
  detail: Record<string, unknown>
): void {
  logLine(formatFailure(context, detail));
}

function formatFailure(
  context: string,
  detail: Record<string, unknown>
): string {
  const lines = [`--- ${context} ---`];
  for (const [key, value] of Object.entries(detail)) {
    if (value === undefined || value === null || value === "") continue;
    lines.push(`  ${key}: ${String(value)}`);
  }
  return lines.join("\n");
}

/**
 * APIキーらしき文字列を伏せる。
 *
 * キー自体はヘッダーで送っており応答本文には現れないはずだが、
 * 作者がログを貼って助けを求めることを考えると、
 * 万一混ざったときの被害が大きい。念のため伏せる。
 */
export function redactSecrets(text: string): string {
  // 実際に使っているキーそのものを先に消す。
  // 接頭辞での判定より確実で、形式が変わっても効く
  let result = text;
  for (const secret of knownSecrets) {
    if (secret && result.includes(secret)) {
      result = result.split(secret).join("***");
    }
  }

  // URLに埋め込まれた資格情報。GitHub同期の失敗はURLごとログに残るので、
  // 接頭辞の判定より先に、形そのものを落とす
  result = redactUrlCredentials(result);

  // 登録し損ねたキーへの保険。接頭辞は変わりうるので、これだけに頼らない
  for (const prefix of SECRET_PREFIXES) {
    result = result.replace(secretPattern(prefix), `${prefix}***`);
  }
  return result;
}

/**
 * 伏せ字にするキーの接頭辞。
 *
 * **`scripts/releaseSupport.mjs` の出口走査と揃える。** 片方だけに足すのが
 * 一番ありがちな壊れ方なので、`test/unit/core/secretScanParity.test.ts` が
 * 「同じ形の値を両方が知っているか」を見張っている。
 *
 * GitHubのトークン（`ghp_` など）は、`https://<トークン>@github.com/...` の
 * 形でURLに埋め込まれてログへ流れ込む。
 */
export const SECRET_PREFIXES = [
  "sk-",
  "AIza",
  "AQ.",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  // Google のサインイン（ドライブ同期）。アクセストークン・リフレッシュトークン・
  // クライアントの秘密。失敗の応答や URL ごとログへ流れ込みうる（2026-11-21 の点検）
  "ya29.",
  "1//",
  "GOCSPX-",
] as const;

/**
 * 接頭辞から、伏せ字の判定に使う正規表現を作る。
 *
 * **語の途中は見ない**（`(?<![A-Za-z0-9])`）。`sk-` は `task-` `risk-` の
 * 中にも現れるので、そこまで潰すと「task-list-item-checkbox」が
 * 「task-***」になってログが読めなくなる。
 */
function secretPattern(prefix: string): RegExp {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}[A-Za-z0-9_-]{8,}`, "g");
}

/**
 * 伏せ字にすべきキーの実物。
 *
 * **接頭辞での判定に頼らない。** このプロジェクトは以前、
 * 接頭辞（`AIza`）でキーの形式を検証して、Googleが形式を変えた結果
 * 正しいキーを弾いた。同じ理屈で、接頭辞での伏せ字も将来外れる。
 *
 * 実際に使っている値そのものを控えておけば、形式が何であれ消せる。
 * ログはファイルにも残るようになったので、取りこぼしが残り続ける。
 */
const knownSecrets = new Set<string>();

/**
 * キーを伏せ字の対象に加える。読み込み・保存のたびに呼ぶ。
 *
 * 短い値は登録しない。ありふれた文字列を消すと、
 * ログが伏せ字だらけになって読めなくなる。
 */
export function registerSecret(value: string | undefined): void {
  const secret = value?.trim();
  if (!secret || secret.length < 8) return;
  knownSecrets.add(secret);
}

/** キーを消したときに呼ぶ。控えたままにしない */
export function forgetSecret(value: string | undefined): void {
  const secret = value?.trim();
  if (secret) knownSecrets.delete(secret);
}

/** テスト用。控えをすべて捨てる */
export function clearSecrets(): void {
  knownSecrets.clear();
}

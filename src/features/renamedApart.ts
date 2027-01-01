// ログの書き先：呼ぶ側が向ける——残す文を選ぶ画面（`resolveConflicts.ts`）と、合流の側が先に作品のログへ向けている
import * as path from "../core/paths";
import * as vscode from "vscode";
import { keepConflictSide, parseConflicts } from "../core/conflictFile";
import { hasMarkerLines } from "../core/conflictMarkers";
import { countChars, formatCount } from "../core/charCount";
import { isNotFound } from "../core/fileRead";
import {
  readUnmergedStages,
  runGit,
  settleAsIs,
  settleAsRemoved,
  type GitCommandRunner,
} from "../core/git";
import { sha256Bytes } from "../core/hash";
import { isSameFile, isUnsupported } from "../core/ignoredCollisions";
import { logFailure, showLog } from "../core/logger";
import { parseRenamedApart, type RenamedApart } from "../core/mergePreview";
import { parseNameStatus } from "../core/recordGuard";
import { decodeBytes, hasUnsavedChanges, settleConflictedText } from "../core/textFile";
import { cancelItem } from "../views/dialogs";
import { whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { ConflictContentProvider } from "./resolveConflicts";

/**
 * 同じ話を、2台で別々の名前に変えたとき（設計書5.5.18 ①）。
 *
 * git は、新しい名前を2つとも「片方のパソコンにしか無い」ファイルとして渡してくる。1つずつ「左か右か」と訊くと、
 * 左と右を別々に選んだときに**両方とも消えた**。2つを1組にして、1回だけ訊く（2026-12-25）。
 *
 * どちらのファイルにも、git は**2台の直しを合わせた同じ中身**を置く。同じ行を直していれば、2台の文が印つきで
 * 両方入る（印は7文字より長い。`core/conflictFile.ts`）。
 */

const TIMEOUT_MS = 15_000;
/** 合流の結果を作らせる上限（通信はしない） */
const MERGE_TREE_TIMEOUT_MS = 60_000;

/**
 * 決まっていないファイルから、1組になるものを探す。合流の途中でなければ空。
 * 調べられなければ空にする（1つずつ訊く、今までの道へ落ちる）
 */
export async function findRenamedApart(
  folder: string,
  files: readonly string[],
  run: GitCommandRunner = runGit
): Promise<RenamedApart[]> {
  if (files.length < 2) return [];
  const stages = await readUnmergedStages(folder, run);
  if (!stages) return [];
  const waiting = new Set(files);
  const onlyIn = (file: string, stage: 2 | 3): boolean => {
    const known = stages.get(file);
    return waiting.has(file) && known !== undefined && known.size === 1 && known.has(stage);
  };
  const pairs = (await readRenamedApart(folder, run)).filter((one) => onlyIn(one.here, 2) && onlyIn(one.there, 3));
  if (pairs.length === 0) return [];
  const renames = { here: await readRenames(folder, "HEAD", run), there: await readRenames(folder, "MERGE_HEAD", run) };
  const found: RenamedApart[] = [];
  for (const pair of pairs) if (await isSameStory(folder, pair, renames, run)) found.push(pair);
  return found;
}

/**
 * 本当に同じ話（資料）の2つの名前か。**git は、中身の似た別の物を1組と答えることがある**（項目のほとんどが同じ
 * 人物の資料など）。信じて片方の中身を置くと、別の人物で上書きして送ってしまう（2026-12-25）。疑わしければ組に
 * しない。組にしなかった物は、どちらも元の中身のまま残る（`settleRemovedByBoth`）
 */
async function isSameStory(
  folder: string,
  pair: RenamedApart,
  renames: Record<"here" | "there", ReadonlyMap<string, string> | undefined>,
  run: GitCommandRunner
): Promise<boolean> {
  // 大文字と小文字だけの違いは、どちらも残すことができない。1つに決めてもらう
  if (pair.here.toLowerCase() === pair.there.toLowerCase()) return true;
  const ids: unknown[] = [];
  for (const which of ["here", "there"] as const) {
    const version = await findVersion(folder, pair, which, renames[which], run);
    if (!version) return false;
    // 名前の変更を片側だけで調べ直した答えと違えば、取り違えのおそれがある
    if (version.asPlaced && renames[which]?.get(pair.from) !== pair[which]) return false;
    if (pair[which].toLowerCase().endsWith(".json")) ids.push(readId(version.text));
  }
  return ids.length < 2 || ids[0] === ids[1];
}

/**
 * 片方だけにある JSON に git が合わせた中身を置いたとき、それが**同じ資料どうしを合わせたもの**か。
 *
 * git は、中身の似た別の資料を1組と取り違えて、別の人物の欄を混ぜることがある。番号（`id`）が、分かれる前・
 * このパソコン・もう1台・合わさった中身の4つともで同じときだけ true。番号の無い資料・読めない資料・
 * 調べられないときは false（その側の記録へ戻す）
 */
export async function isSameRecordMerged(
  folder: string,
  file: string,
  stage: 2 | 3,
  run: GitCommandRunner
): Promise<boolean> {
  const which = stage === 2 ? "here" : "there";
  const pairs = (await readRenamedApart(folder, run)).filter((one) => one[which] === file);
  if (pairs.length !== 1) return false;
  const base = await run(["merge-base", "HEAD", "MERGE_HEAD"], folder, TIMEOUT_MS);
  if (base.code !== 0) return false;
  const [{ from, here, there }] = pairs;
  const ids = new Set<unknown>();
  for (const version of [`${base.stdout.trim()}:${from}`, `HEAD:${here}`, `MERGE_HEAD:${there}`, `:${stage}:${file}`]) {
    const shown = await run(["show", version], folder, TIMEOUT_MS);
    if (shown.code !== 0) return false;
    ids.add(readId(shown.stdout));
  }
  const [id] = ids;
  return ids.size === 1 && typeof id === "string" && id !== "";
}

function readId(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && "id" in parsed ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * その側で記録した版。置かれた名前のまま在ればそれ（`asPlaced`）。無いのは、もう片方がフォルダーごと名前を変えて
 * いて git が置き直したときで、変えたとおりの道に在る。**フォルダーが違うだけのときに限る**（別の話を拾わない）
 */
async function findVersion(
  folder: string,
  pair: RenamedApart,
  which: "here" | "there",
  renames: ReadonlyMap<string, string> | undefined,
  run: GitCommandRunner
): Promise<{ version: string; text: string; asPlaced: boolean } | undefined> {
  const ref = which === "here" ? "HEAD" : "MERGE_HEAD";
  const placed = await run(["show", `${ref}:${pair[which]}`], folder, TIMEOUT_MS);
  if (placed.code === 0) return { version: `${ref}:${pair[which]}`, text: placed.stdout, asPlaced: true };
  const before = renames?.get(pair.from);
  if (before === undefined || path.basename(before) !== path.basename(pair[which])) return undefined;
  const moved = await run(["show", `${ref}:${before}`], folder, TIMEOUT_MS);
  return moved.code === 0 ? { version: `${ref}:${before}`, text: moved.stdout, asPlaced: false } : undefined;
}

/**
 * 2台で別々の名前になった話を、git に訊く。**名前の変更を1つずつ突き合わせて推し量らない。** 片方がフォルダーごと
 * 名前を変えていると、git はもう片方の話も新しいフォルダーへ置くので、変えたとおりの道には無い（2026-12-25）
 */
async function readRenamedApart(folder: string, run: GitCommandRunner): Promise<RenamedApart[]> {
  const merged = await run(
    ["merge-tree", "--write-tree", "--messages", "-z", "HEAD", "MERGE_HEAD"],
    folder,
    MERGE_TREE_TIMEOUT_MS
  );
  if (merged.code === 0) return [];
  if (merged.code !== 1) return isUnsupported(merged) ? readRenamesOneByOne(folder, run) : [];
  return parseRenamedApart(merged.stdout);
}

/** 古い git（2.38 より前）は合流の結果を答えられない。分かれる前からの名前の変更を、両側で突き合わせる */
async function readRenamesOneByOne(folder: string, run: GitCommandRunner): Promise<RenamedApart[]> {
  const [mine, theirs] = [await readRenames(folder, "HEAD", run), await readRenames(folder, "MERGE_HEAD", run)];
  const found: RenamedApart[] = [];
  for (const [from, here] of mine ?? []) {
    const there = theirs?.get(from);
    if (there !== undefined && there !== here) found.push({ from, here, there });
  }
  return found;
}

/** 分かれる前から、その側で名前の変わったもの（元の名前 → 新しい名前）。調べられなければ undefined */
async function readRenames(
  folder: string,
  side: "HEAD" | "MERGE_HEAD",
  run: GitCommandRunner
): Promise<Map<string, string> | undefined> {
  const base = await run(["merge-base", "HEAD", "MERGE_HEAD"], folder, TIMEOUT_MS);
  if (base.code !== 0) return undefined;
  const diff = await run(
    ["diff-tree", "-r", "-M", "-z", "--name-status", "--diff-filter=R", base.stdout.trim(), side],
    folder,
    TIMEOUT_MS
  );
  if (diff.code !== 0) return undefined;
  return new Map(parseNameStatus(diff.stdout).kept.map(({ from, to }) => [from, to]));
}

/** フォルダーごと2台で別々の名前に変えた、中の話の組 */
export interface ApartFolder {
  from: string;
  here: string;
  there: string;
  pairs: RenamedApart[];
}

/** フォルダーの名前だけが違う組を、フォルダーごとに束ねる。1件だけなら束ねない（訊く回数が減らない） */
export function groupByFolder(pairs: readonly RenamedApart[]): ApartFolder[] {
  const groups = new Map<string, ApartFolder>();
  for (const pair of pairs) {
    const [here, there, from] = [pair.here.split("/"), pair.there.split("/"), pair.from.split("/")];
    while (here.length > 0 && there.length > 0 && here[here.length - 1] === there[there.length - 1]) {
      const name = here.pop();
      there.pop();
      if (from[from.length - 1] === name) from.pop();
    }
    // 話の名前から違う・片方が置き場の直下なら、フォルダーの名前の違いではない
    if (here.length === 0 || there.length === 0 || here.length === pair.here.split("/").length) continue;
    const folder = { from: from.join("/"), here: here.join("/"), there: there.join("/") };
    // 大文字と小文字だけの違いは、ディスクの上では1つのフォルダー。1件ずつの道が扱う
    if (folder.here.toLowerCase() === folder.there.toLowerCase()) continue;
    const key = `${folder.here}\0${folder.there}`;
    const group = groups.get(key) ?? { ...folder, pairs: [] };
    group.pairs.push(pair);
    groups.set(key, group);
  }
  // 中のフォルダーも両方で変えていれば、上のフォルダーの答えに合わせる。別々に答えると、作品が2か所に割れる
  const outermost: ApartFolder[] = [];
  for (const one of [...groups.values()].sort((a, b) => a.here.length - b.here.length)) {
    const outer = outermost.find((it) => one.here.startsWith(`${it.here}/`) && one.there.startsWith(`${it.there}/`));
    if (outer) outer.pairs.push(...one.pairs);
    else outermost.push(one);
  }
  return outermost.filter((one) => one.pairs.length > 1);
}

/** フォルダーの名前をどちらにそろえるか。"each" は1件ずつ訊く。選ばずに閉じたら undefined */
export async function askFolderName(
  folder: ApartFolder,
  onClosed?: () => Promise<boolean>
): Promise<"here" | "there" | "each" | undefined> {
  const others = "もう片方のフォルダーには、そこにだけ追加したファイルと、自動の記録が残ります。";
  const items: Array<vscode.QuickPickItem & { choice: "here" | "there" | "each" }> = [
    { label: "$(arrow-left) 左の名前にそろえる（このパソコン）", description: `「${folder.here}」`, detail: others, choice: "here" },
    { label: "$(arrow-right) 右の名前にそろえる（もう1台）", description: `「${folder.there}」`, detail: others, choice: "there" },
    { label: "$(list-unordered) 1件ずつ選ぶ", description: `${folder.pairs.length}件`, choice: "each" },
  ];
  for (;;) {
    const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
      title: `フォルダー「${folder.from || folder.here}」：2台で別々の名前に変えています。どちらの名前に統一しますか`,
      placeHolder: `中の${folder.pairs.length}件を、選んだ名前のフォルダーへまとめます。同じ行を直した話は、このあと残す文を選びます`,
      ignoreFocusOut: true,
    });
    if (picked && "choice" in picked) return picked.choice;
    if (!(await onClosed?.())) return undefined;
  }
}

/**
 * 文の同じ組を、選んだフォルダーの側だけにする。文が違う・未保存の書き換えがある・書き換わったものは、
 * 決めずに "ask"（1件ずつ訊く側へ）
 */
export async function settleByFolder(
  folder: string,
  pair: RenamedApart,
  side: "here" | "there",
  options: Omit<ReviewApartOptions, "provider">
): Promise<"resolved" | "ask" | "failed"> {
  const run = options.run ?? runGit;
  try {
    const here = await readSide(folder, pair, "here", run);
    const there = await readSide(folder, pair, "there", run);
    if (here.text !== there.text || (here.hash !== undefined && (await isSameFile(here.absolute, there.absolute)))) return "ask";
    if (await movedSinceShown([here, there])) return "ask";
    return await settleChoice(folder, pair, { here, there }, side, false, options, run);
  } catch (error) {
    return failed(folder, pair, error instanceof Error ? error.message : String(error));
  }
}

export interface ReviewApartOptions {
  run?: GitCommandRunner;
  provider: ConflictContentProvider;
  /** 合わせた直後の中身の指紋。これと違えば、作者の手が入っている。無ければ、いつも控えを写す */
  asMerged?: ReadonlyMap<string, string>;
  /** いまのファイルを控えへ写す。写せなければ false */
  keepCopy(filePath: string): Promise<boolean>;
  /** 控えへ写したファイル（置き場からの道）を足す先 */
  kept?: string[];
  /** 選ばずに閉じたとき、もう一度出すか */
  onClosed?: () => Promise<boolean>;
  /** フォルダーの名前をもう決めてあるなら、その側。文だけを訊き、選んだ文をこの側の名前で置く */
  nameFrom?: "here" | "there";
}

/** 片側の名前と、残すと決めたときに置く中身 */
interface ApartSide {
  relative: string;
  absolute: string;
  name: string;
  text: string;
  /** 置く中身（印の行と、もう片側の行を除いたもの）。いまのファイルのままでよければ無い */
  bytes?: Uint8Array;
  /** 印から文を分けられないので、合わせる前の版を丸ごと戻す（`HEAD:道` の形） */
  restoreFrom?: string;
  hash?: string;
  /** いまのファイルの中身。無ければ、ファイルが無い */
  current?: Uint8Array;
}

type Choice = "here" | "there" | "both";

/** 1組を見比べて決める。決まれば "resolved" */
export async function reviewRenamedApart(
  folder: string,
  pair: RenamedApart,
  options: ReviewApartOptions
): Promise<"resolved" | "cancelled" | "failed"> {
  const run = options.run ?? runGit;
  for (;;) {
    let here: ApartSide;
    let there: ApartSide;
    try {
      here = await readSide(folder, pair, "here", run);
      there = await readSide(folder, pair, "there", run);
    } catch (error) {
      return failed(folder, pair, error instanceof Error ? error.message : String(error));
    }
    // 大文字と小文字だけ違う名前は、ディスクの上では1つのファイル。両方は残せず、片方を消すと残すほうも消える
    const oneFile = here.hash !== undefined && (await isSameFile(here.absolute, there.absolute));
    const choice = await ask(pair, here, there, oneFile, options);
    if (!choice) return "cancelled";

    const moved = await movedSinceShown([here, there]);
    if (moved) {
      const again = await vscode.window.showWarningMessage(
        moved.unsaved
          ? `${moved.side.name} に、まだ保存していない書き換えがあります。保存してから、選び直してください。`
          : `選んでいる間に、${moved.side.name} が書き換わりました。いまの中身で選び直します。`,
        { modal: true, detail: "原稿は、まだ何も変えていません。" },
        "もう一度選ぶ"
      );
      if (again !== "もう一度選ぶ") return "cancelled";
      continue;
    }

    return settleChoice(folder, pair, { here, there }, choice, oneFile, options, run);
  }
}

/** 選んだとおりに置く */
async function settleChoice(
  folder: string,
  pair: RenamedApart,
  { here, there }: Record<"here" | "there", ApartSide>,
  choice: Choice,
  oneFile: boolean,
  options: Pick<ReviewApartOptions, "asMerged" | "keepCopy" | "kept" | "nameFrom">,
  run: GitCommandRunner
): Promise<"resolved" | "failed"> {
  // **作者の手が入った文は、何をするより先に控えへ写す。** 写せなければ、何も変えずに止める
  for (const side of [here, there]) {
    if (side.hash === undefined || (options.asMerged && options.asMerged.get(side.relative) === side.hash)) continue;
    if (!(await options.keepCopy(side.absolute))) return failed(folder, pair, "バックアップを保存できない");
    options.kept?.push(side.relative);
    if (oneFile) break;
  }
  // 残すほうを先に置く。途中で失敗しても、両方とも無い形を作らない
  const sides = { here, there };
  let keep = choice === "both" ? [here, there] : [sides[choice]];
  let drop = choice === "both" ? [] : [choice === "here" ? there : here];
  if (choice !== "both" && options.nameFrom && options.nameFrom !== choice) {
    // 文は選んだ側、名前は決めてあるフォルダーの側
    const [text, name] = [sides[choice], sides[options.nameFrom]];
    if (!text.restoreFrom && name.hash === undefined) return failed(folder, pair, `${name.relative} がない`);
    keep = [{ ...name, bytes: text.bytes ?? text.current, restoreFrom: text.restoreFrom }];
    drop = [text];
  }
  if (oneFile) {
    const named = await leaveOneName(folder, keep[0], drop[0], run);
    if (!named.ok) return failed(folder, pair, named.detail ?? "");
  }
  for (const side of keep) {
    const placed = await place(folder, side, run);
    if (!placed.ok) return failed(folder, pair, placed.detail ?? "");
  }
  for (const side of oneFile ? [] : drop) {
    const removed = await settleAsRemoved(folder, side.relative, run);
    if (!removed.ok) return failed(folder, pair, removed.detail ?? "");
  }
  return "resolved";
}

/** 大文字と小文字だけ違う2つの名前のうち、残すほうだけにする。**ファイルは消さない**（名前と、git の控えだけを直す） */
async function leaveOneName(
  folder: string,
  keep: ApartSide,
  drop: ApartSide,
  run: GitCommandRunner
): Promise<{ ok: boolean; detail?: string }> {
  try {
    const names = await vscode.workspace.fs.readDirectory(path.toUri(path.dirname(keep.absolute)));
    if (!names.some(([name]) => name === keep.name)) {
      // VS Code の口は、全角の英字の大小だけの違いを別のファイルと見て断る
      const { rename } = await import("node:fs/promises");
      await rename(drop.absolute, keep.absolute);
    }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
  const removed = await run(["rm", "-q", "--cached", "--", drop.relative], folder, TIMEOUT_MS);
  return removed.code === 0 ? { ok: true } : { ok: false, detail: (removed.stderr || removed.stdout).trim() };
}

async function readSide(
  folder: string,
  pair: RenamedApart,
  which: "here" | "there",
  run: GitCommandRunner
): Promise<ApartSide> {
  const relative = pair[which];
  const ref = which === "here" ? "HEAD" : "MERGE_HEAD";
  const side = { relative, absolute: path.join(folder, relative), name: path.basename(relative) };
  const known = await findVersion(folder, pair, which, await readRenames(folder, ref, run), run);
  if (!known) throw new Error(`${relative} の合わせる前の内容を読み込めない`);
  const { version, text: recorded } = known;
  let current: Uint8Array;
  try {
    current = await vscode.workspace.fs.readFile(path.toUri(side.absolute));
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return { ...side, text: recorded, restoreFrom: version };
  }
  const hash = sha256Bytes(current);
  const text = decodeBytes(current).text;
  const parsed = parseConflicts(text);
  if (parsed.hunks.length === 0 && !parsed.malformed) return { ...side, text, hash, current };
  // 前から印ごと記録されていた話は、いまの印と境目を取り違える。JSON は行で混ぜると壊れる
  const divisible = !parsed.malformed && !hasMarkerLines(recorded) && !relative.toLowerCase().endsWith(".json");
  const bytes = divisible
    ? keepConflictSide(current, which === "here" ? "ours" : "theirs", recorded !== "" && !recorded.endsWith("\n"))
    : undefined;
  return bytes
    ? { ...side, text: decodeBytes(bytes).text, bytes, hash, current }
    : { ...side, text: recorded, restoreFrom: version, hash, current };
}

async function place(folder: string, side: ApartSide, run: GitCommandRunner): Promise<{ ok: boolean; detail?: string }> {
  if (side.restoreFrom) {
    return restoreVersion(folder, side.restoreFrom, side.relative, run);
  }
  if (side.bytes && side.hash !== undefined) {
    const written = await settleConflictedText(side.absolute, side.bytes, side.hash);
    if (!written.ok) return { ok: false, detail: `${written.reason} ${written.detail ?? ""}`.trim() };
  }
  return settleAsIs(folder, side.relative, run);
}

/** 記録の中の版を、その名前で置く。元の道と置く道が違うことがあるので、`checkout` では戻せない */
export async function restoreVersion(
  folder: string,
  version: string,
  relative: string,
  run: GitCommandRunner
): Promise<{ ok: boolean; detail?: string }> {
  const id = await run(["rev-parse", "--verify", "-q", version], folder, TIMEOUT_MS);
  if (id.code !== 0) return { ok: false, detail: `${version} を読み込めない` };
  for (const args of [
    ["update-index", "--add", "--cacheinfo", `100644,${id.stdout.trim()},${relative}`],
    ["checkout-index", "-f", "-u", "--", relative],
  ]) {
    const done = await run(args, folder, TIMEOUT_MS);
    if (done.code !== 0) return { ok: false, detail: (done.stderr || done.stdout).trim() };
  }
  return { ok: true };
}

async function movedSinceShown(
  sides: readonly ApartSide[]
): Promise<{ side: ApartSide; unsaved: boolean } | undefined> {
  for (const side of sides) {
    if (hasUnsavedChanges(side.absolute)) return { side, unsaved: true };
    let now: string | undefined;
    try {
      now = sha256Bytes(await vscode.workspace.fs.readFile(path.toUri(side.absolute)));
    } catch {
      // 無い。並べた時点でも無かったなら変わっていない
    }
    if (now !== side.hash) return { side, unsaved: false };
  }
  return undefined;
}

async function ask(
  pair: RenamedApart,
  here: ApartSide,
  there: ApartSide,
  oneFile: boolean,
  options: ReviewApartOptions
): Promise<Choice | undefined> {
  const sameText = here.text === there.text;
  const key = `apart-${Date.now()}`;
  await vscode.commands.executeCommand(
    "vscode.diff",
    options.provider.register(key, `このパソコン：${here.name}`, here.text),
    options.provider.register(key, `もう1台：${there.name}`, there.text),
    `${here.name} ↔ ${there.name}`,
    { preview: true }
  );
  const { nameFrom } = options;
  const what = nameFrom ? "文" : sameText ? "名前" : "名前と文";
  const size = (side: ApartSide): string => `「${side.name}」 ${formatCount(countChars(side.text).net)}字`;
  const items: Array<vscode.QuickPickItem & { choice: Choice }> = [
    {
      label: `$(arrow-left) 左の${what}を残す（このパソコン）`,
      description: size(here),
      detail: nameFrom
        ? "もう1台の文は残りません（履歴には残ります）。"
        : sameText
          ? "もう1台の名前のファイルは残りません。"
          : "もう1台の名前と文は残りません（履歴には残ります）。",
      choice: "here",
    },
    {
      label: `$(arrow-right) 右の${what}を残す（もう1台）`,
      description: size(there),
      detail: nameFrom
        ? "このパソコンの文は残りません（履歴には残ります）。"
        : sameText
          ? "このパソコンの名前のファイルは残りません。"
          : "このパソコンの名前と文は残りません（履歴には残ります）。",
      choice: "there",
    },
  ];
  if (!oneFile) {
    items.push({
      label: "$(files) 両方とも残す",
      description: nameFrom
        ? "それぞれのフォルダーに、それぞれの文が残ります（迷ったときのおすすめ）"
        : sameText
          ? "同じ中身が、2つの名前で並びます"
          : "別々のファイルとして並びます（迷ったときのおすすめ）",
      choice: "both",
    });
  }
  for (;;) {
    const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
      title: nameFrom
        ? `${path.basename(pair[nameFrom])}：どちらの文を残しますか`
        : `${path.basename(pair.from)}：2台で別々の名前に変えています。どちらを残しますか`,
      placeHolder: sameText ? "話の中身は同じです" : "左がこのパソコン、右がもう1台です",
      ignoreFocusOut: true,
    });
    if (picked && "choice" in picked) return picked.choice;
    if (!(await options.onClosed?.())) return undefined;
  }
}

function failed(folder: string, pair: RenamedApart, detail: string): "failed" {
  logFailure("別々の名前に変えた話を決められなかった", { このパソコン: pair.here, もう1台: pair.there, 詳細: detail });
  whenNoticePicked(
    vscode.window.showErrorMessage(
      `${path.basename(pair.here)} の残す名前と文を決められませんでした。それぞれのパソコンで記録した文は、どちらも履歴に残っています。`,
      "ログを表示",
      "閉じる"
    ),
    (answer) => {
      if (answer === "ログを表示") showLog();
    },
    { label: "別々の名前に変えた話の失敗の案内", workFolder: folder }
  );
  return "failed";
}

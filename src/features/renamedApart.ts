import * as path from "../core/paths";
import * as vscode from "vscode";
import { hasMarkerLines, keepConflictSide, parseConflicts } from "../core/conflictFile";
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
import { logFailure, showLog } from "../core/logger";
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
export interface RenamedApart {
  /** 元の名前（どちらのパソコンにも、もう無い） */
  from: string;
  /** このパソコンで付けた名前 */
  here: string;
  /** もう1台で付けた名前 */
  there: string;
}

const TIMEOUT_MS = 15_000;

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
  const base = await run(["merge-base", "HEAD", "MERGE_HEAD"], folder, TIMEOUT_MS);
  if (base.code !== 0) return [];
  const renames = async (side: string): Promise<Map<string, string> | undefined> => {
    const diff = await run(
      ["diff-tree", "-r", "-M", "-z", "--name-status", "--diff-filter=R", base.stdout.trim(), side],
      folder,
      TIMEOUT_MS
    );
    if (diff.code !== 0) return undefined;
    return new Map(parseNameStatus(diff.stdout).kept.map(({ from, to }) => [from, to]));
  };
  const [mine, theirs] = [await renames("HEAD"), await renames("MERGE_HEAD")];
  const stages = await readUnmergedStages(folder, run);
  if (!mine || !theirs || !stages) return [];
  const waiting = new Set(files);
  const onlyIn = (file: string, stage: 2 | 3): boolean => {
    const known = stages.get(file);
    return known !== undefined && known.size === 1 && known.has(stage);
  };
  const found: RenamedApart[] = [];
  for (const [from, here] of mine) {
    const there = theirs.get(from);
    if (there === undefined || there === here || !waiting.has(here) || !waiting.has(there)) continue;
    if (onlyIn(here, 2) && onlyIn(there, 3)) found.push({ from, here, there });
  }
  return found;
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
}

/** 片側の名前と、残すと決めたときに置く中身 */
interface ApartSide {
  relative: string;
  absolute: string;
  name: string;
  text: string;
  /** 置く中身（印の行と、もう片側の行を除いたもの）。いまのファイルのままでよければ無い */
  bytes?: Uint8Array;
  /** 印から文を分けられないので、合わせる前の版を丸ごと戻す（どの記録から戻すか） */
  restoreFrom?: string;
  hash?: string;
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
      here = await readSide(folder, pair.here, "HEAD", "ours", run);
      there = await readSide(folder, pair.there, "MERGE_HEAD", "theirs", run);
    } catch (error) {
      return failed(folder, pair, error instanceof Error ? error.message : String(error));
    }
    const choice = await ask(pair, here, there, options);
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

    // **作者の手が入った文は、何をするより先に控えへ写す。** 写せなければ、何も変えずに止める
    for (const side of [here, there]) {
      if (side.hash === undefined || (options.asMerged && options.asMerged.get(side.relative) === side.hash)) continue;
      if (!(await options.keepCopy(side.absolute))) return failed(folder, pair, "控えを写せない");
      options.kept?.push(side.relative);
    }
    // 残すほうを先に置く。途中で失敗しても、両方とも無い形を作らない
    const keep = choice === "here" ? [here] : choice === "there" ? [there] : [here, there];
    const drop = choice === "here" ? [there] : choice === "there" ? [here] : [];
    for (const side of keep) {
      const placed = await place(folder, side, run);
      if (!placed.ok) return failed(folder, pair, placed.detail ?? "");
    }
    for (const side of drop) {
      const removed = await settleAsRemoved(folder, side.relative, run);
      if (!removed.ok) return failed(folder, pair, removed.detail ?? "");
    }
    return "resolved";
  }
}

async function readSide(
  folder: string,
  relative: string,
  ref: string,
  which: "ours" | "theirs",
  run: GitCommandRunner
): Promise<ApartSide> {
  const side = { relative, absolute: path.join(folder, relative), name: path.basename(relative) };
  const shown = await run(["show", `${ref}:${relative}`], folder, TIMEOUT_MS);
  if (shown.code !== 0) throw new Error(`${relative} の合わせる前の版を読めない`);
  const version = shown.stdout;
  let current: Uint8Array;
  try {
    current = await vscode.workspace.fs.readFile(path.toUri(side.absolute));
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return { ...side, text: version, restoreFrom: ref };
  }
  const hash = sha256Bytes(current);
  const text = decodeBytes(current).text;
  const parsed = parseConflicts(text);
  if (parsed.hunks.length === 0 && !parsed.malformed) return { ...side, text, hash };
  // 前から印ごと記録されていた話は、いまの印と境目を取り違える。JSON は行で混ぜると壊れる
  const divisible = !parsed.malformed && !hasMarkerLines(version) && !relative.toLowerCase().endsWith(".json");
  const bytes = divisible
    ? keepConflictSide(current, which, version !== "" && !version.endsWith("\n"))
    : undefined;
  return bytes
    ? { ...side, text: decodeBytes(bytes).text, bytes, hash }
    : { ...side, text: version, restoreFrom: ref, hash };
}

async function place(folder: string, side: ApartSide, run: GitCommandRunner): Promise<{ ok: boolean; detail?: string }> {
  if (side.restoreFrom) {
    const restored = await run(["checkout", side.restoreFrom, "--", side.relative], folder, TIMEOUT_MS);
    return restored.code === 0 ? { ok: true } : { ok: false, detail: (restored.stderr || restored.stdout).trim() };
  }
  if (side.bytes && side.hash !== undefined) {
    const written = await settleConflictedText(side.absolute, side.bytes, side.hash);
    if (!written.ok) return { ok: false, detail: `${written.reason} ${written.detail ?? ""}`.trim() };
  }
  return settleAsIs(folder, side.relative, run);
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
  const what = sameText ? "名前" : "名前と文";
  const size = (side: ApartSide): string => `「${side.name}」 ${formatCount(countChars(side.text).net)}字`;
  const items: Array<vscode.QuickPickItem & { choice: Choice }> = [
    {
      label: `$(arrow-left) 左の${what}を残す（このパソコン）`,
      description: size(here),
      detail: sameText ? "もう1台の名前のファイルは残りません。" : "もう1台の名前と文は残りません（履歴には残ります）。",
      choice: "here",
    },
    {
      label: `$(arrow-right) 右の${what}を残す（もう1台）`,
      description: size(there),
      detail: sameText ? "このパソコンの名前のファイルは残りません。" : "このパソコンの名前と文は残りません（履歴には残ります）。",
      choice: "there",
    },
    {
      label: "$(files) 両方とも残す",
      description: sameText ? "同じ話が、2つの名前で並びます" : "2つの話として並びます（迷ったらこれ）",
      choice: "both",
    },
  ];
  for (;;) {
    const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
      title: `${path.basename(pair.from)}：2台で別々の名前に変えています。どちらを残しますか`,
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
      `${path.basename(pair.here)} の残す名前と文を決められませんでした。2台の文は、どちらも履歴に残っています。`,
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

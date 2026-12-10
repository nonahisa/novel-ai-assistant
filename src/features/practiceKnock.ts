import * as vscode from "vscode";
import * as path from "../core/paths";
import { atomicWriteFile } from "../core/atomicWrite";
import { messageOf } from "../core/errorMessage";
import { isDirectory, pathExists } from "../core/fileSystem";
import { workLog } from "../core/logger";
import {
  PRACTICE_DIR,
  PRACTICE_KIND_LABELS,
  PRACTICE_MINUTES,
  practiceFileNames,
  practiceHeader,
  practiceRecordPath,
  type PracticeKind,
} from "../core/practiceFile";
import { drawPracticePrompt, type PracticePrompt, type PracticeRandom } from "../core/practicePrompts";
import { looksLikeWork, scanCollection } from "../core/workCollection";
import { foldersToProbeForGit, groupWorksByLibrary, type LibraryGroup } from "../core/workLibraries";
import { practiceEntriesOf, type PracticeBook } from "../models/practiceRecord";
import type { WorkEntry } from "../models/types";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { showLoadingPicker } from "../views/loadingPicker";
import { whenNoticePicked } from "../views/notify";
import { openInDefaultEditor } from "../views/openDocument";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { pickNewFolderParent } from "./pickFolder";
import type { PracticeAgain, PracticeSessions } from "./practiceSession";

/**
 * 「千本ノック」（設計書6.110）：型 → 時間 → お題を決め、修行の1本を作って原稿エディターで開く。
 *
 * 作品は要らない。書いている間の残り時間と、書き終えの記録は `practiceSession.ts`。
 */

/** 修行の置き場（`修行` フォルダーの場所）の覚え。機械ごとの場所なので globalState に置く */
export const PRACTICE_FOLDER_KEY = "novelai.practice.folder";

export interface PracticeKnockDeps {
  readonly works: readonly WorkEntry[];
  /** 渡すのは守りで包んだ口（`verifiedState`。設計書5.7.8） */
  readonly state: {
    get<T>(key: string): T | undefined;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  readonly sessions: Pick<PracticeSessions, "load" | "start">;
  openManuscript(filePath: string): Promise<void>;
  /** 試験から差し替える */
  readonly now?: () => Date;
  readonly random?: PracticeRandom;
}

export async function runPracticeKnock(deps: PracticeKnockDeps, again?: PracticeAgain): Promise<void> {
  const kind = again?.kind ?? (await chooseKind());
  if (!kind) return;
  const minutes = again?.minutes ?? (await chooseMinutes(kind));
  if (minutes === undefined) return;
  const folder = await resolvePracticeFolder(deps);
  if (!folder) return;

  // **書く前に記録を読む。** 壊れていたら、1本書いたあとで「記録できない」と言わずに済むよう、ここで止める
  let book: PracticeBook;
  try {
    book = await deps.sessions.load(folder);
  } catch (error) {
    tellRecordUnreadable(folder, error);
    return;
  }
  const prompt = await choosePrompt(kind, book, deps.random ?? Math.random);
  if (!prompt) return;

  let filePath: string | undefined;
  try {
    await preparePracticeFolder(folder);
    const at = deps.now?.() ?? new Date();
    const constraints = prompt.constraints.map((constraint) => constraint.text);
    filePath = await createPracticeFile(
      folder,
      practiceFileNames(kind, prompt.theme, at),
      practiceHeader({ kind, theme: prompt.theme, constraints, minutes })
    );
    await deps.sessions.start(folder, {
      fileName: path.basename(filePath),
      kind,
      theme: prompt.theme,
      constraints,
      startedAt: at.toISOString(),
      limitMinutes: minutes,
      inTimeChars: null,
      finishedAt: null,
      totalChars: null,
    });
  } catch (error) {
    workLog(undefined).failure("千本ノックを始められませんでした", {
      置き場: folder,
      詳細: messageOf(error),
    });
    void vscode.window.showErrorMessage(
      `千本ノックを始められませんでした。${messageOf(error)}` +
        (filePath ? `（お題だけのファイル「${path.basename(filePath)}」ができています）` : "")
    );
    return;
  }
  // 覚えられなくても、書くほうは止めない（次に場所を決め直すだけ）
  await Promise.resolve(deps.state.update(PRACTICE_FOLDER_KEY, folder)).catch((error: unknown) =>
    workLog(undefined).failure("修行の置き場を覚えられませんでした", { 詳細: messageOf(error) })
  );
  await deps.openManuscript(filePath);
}

// ── 選ぶ窓（名前だけで分かるので、説明の行は置かない。設計書6.82.1） ──

const TITLE = "千本ノック";

async function chooseKind(): Promise<PracticeKind | undefined> {
  const rows = (Object.keys(PRACTICE_KIND_LABELS) as PracticeKind[]).map((kind) => ({
    label: PRACTICE_KIND_LABELS[kind],
    kindKey: kind,
  }));
  const picked = await showQuickPickKeepingFocus<vscode.QuickPickItem & { kindKey?: PracticeKind }>(
    [...rows, cancelItem()],
    { title: TITLE, ignoreFocusOut: true }
  );
  return picked && !isCancelItem(picked) ? picked.kindKey : undefined;
}

async function chooseMinutes(kind: PracticeKind): Promise<number | undefined> {
  const { choices, initial } = PRACTICE_MINUTES[kind];
  const labelOf = (minutes: number): string => `${minutes}分`;
  const picked = await showLoadingPicker(
    {
      title: `${TITLE}：${PRACTICE_KIND_LABELS[kind]}`,
      placeholder: "",
      items: choices.map((minutes) => ({ label: labelOf(minutes), minutes })),
      initialLabel: labelOf(initial),
      ignoreFocusOut: true,
    },
    () => undefined
  );
  return picked?.minutes;
}

const START = "このお題で始める";
const REDRAW = "引き直す";

async function choosePrompt(
  kind: PracticeKind,
  book: PracticeBook,
  random: PracticeRandom
): Promise<PracticePrompt | undefined> {
  const recent = practiceEntriesOf(book).map((entry) => entry.theme);
  for (;;) {
    const prompt = drawPracticePrompt(kind, recent, random);
    const picked = await showQuickPickKeepingFocus<vscode.QuickPickItem>(
      [
        // 縛りはお題の一部。入力欄の薄い字に置くと、1字打った所で消える
        { label: START, detail: prompt.constraints.map((constraint) => constraint.text).join("／") },
        { label: REDRAW },
        cancelItem(),
      ],
      {
        title: `お題：${prompt.theme}`,
        ignoreFocusOut: true,
      }
    );
    if (picked?.label === START) return prompt;
    if (picked?.label !== REDRAW) return undefined;
    // 見送ったお題も「直近に出した」に数える（引き直して同じものが出ない）
    recent.push(prompt.theme);
  }
}

// ── 置き場 ──

/**
 * 修行の置き場を決める。
 *
 * 前に使った場所 → 書庫が1つならその中 → 書庫が分かれていれば選ぶ → 書庫が無ければ場所を選ぶ。
 * **「書庫」は、git の置き場か、作品が2つ以上並ぶフォルダーのときだけ**（作品一覧の見出しと同じ
 * `groupWorksByLibrary`）。作品1つの親まで書庫とみなすと、書庫を使わない作者のドキュメントの
 * 直下などに、断りなく `修行` ができる
 */
export async function resolvePracticeFolder(
  deps: Pick<PracticeKnockDeps, "works" | "state">
): Promise<string | undefined> {
  const remembered = deps.state.get<string>(PRACTICE_FOLDER_KEY);
  // 消した・別の場所へ移したときは、覚えを使わずに決め直す
  if (typeof remembered === "string" && remembered !== "" && (await isDirectory(remembered))) {
    return remembered;
  }
  const { libraries } = groupWorksByLibrary(deps.works, await foldersWithGit(deps.works));
  const home = libraries.length === 1 ? libraries[0].folderPath : await chooseLibrary(libraries);
  if (home === undefined) return undefined;
  if (home !== ELSEWHERE) {
    const folder = path.join(home, PRACTICE_DIR);
    if (!(await isWorkFolder(folder, deps.works))) return folder;
    // 「修行」という名前の作品がもうある。その中へは置かず、場所を選んでもらう
  }
  return pickPlace(deps.works);
}

const ELSEWHERE = "__elsewhere__";

async function chooseLibrary(libraries: readonly LibraryGroup[]): Promise<string | undefined> {
  if (libraries.length === 0) return ELSEWHERE;
  const sameName = new Set(libraries.map((library) => library.name)).size < libraries.length;
  const picked = await showQuickPickKeepingFocus<vscode.QuickPickItem & { home?: string }>(
    [
      ...libraries.map((library) => ({
        label: `$(library) ${library.name}`,
        // 場所は、名前だけでは選べないときだけ
        ...(sameName ? { description: library.folderPath } : {}),
        home: library.folderPath,
      })),
      { label: "$(folder) ほかの場所", home: ELSEWHERE },
      cancelItem(),
    ],
    { title: `${TITLE}：「${PRACTICE_DIR}」の置き場`, ignoreFocusOut: true }
  );
  return picked && !isCancelItem(picked) ? picked.home : undefined;
}

async function pickPlace(works: readonly WorkEntry[]): Promise<string | undefined> {
  const parent = await pickNewFolderParent({
    purpose: `「${PRACTICE_DIR}」フォルダーを置く場所を選択`,
    openLabel: "ここに置く",
    works,
  });
  if (!parent) return undefined;
  const name = path.basename(parent).normalize("NFC");
  const folder = name === PRACTICE_DIR ? parent : path.join(parent, PRACTICE_DIR);
  // 作品の中へ置くと、作品の引き渡しや取り込みに練習が混ざる（`newWorkHome.ts` と同じ断り方）
  const insideWork = (await scanCollection(parent, () => false)).kind === "single_work";
  if (insideWork || (await isWorkFolder(folder, works))) {
    void vscode.window.showWarningMessage(
      `「${path.basename(parent)}」は作品そのもののようです。修行は作品の外に置きます。ほかの場所を選び直してください。`
    );
    return undefined;
  }
  return folder;
}

async function isWorkFolder(folder: string, works: readonly WorkEntry[]): Promise<boolean> {
  if (works.some((work) => path.isSameFolder(work.folderPath, folder))) return true;
  return (await isDirectory(folder)) && (await looksLikeWork(folder)).isWork;
}

async function foldersWithGit(works: readonly WorkEntry[]): Promise<Set<string>> {
  const found = new Set<string>();
  await Promise.all(
    foldersToProbeForGit(works).map(async ({ key, folderPath }) => {
      // 確かめられない所は「無い」に倒す（訊く側になるだけ）
      if (await pathExists(path.join(folderPath, ".git")).catch(() => false)) found.add(key);
    })
  );
  return found;
}

/**
 * 修行フォルダーを作る。**新しく作ったときだけ**、中に `.gitignore`（`*`）を置く
 * ——書庫が git の置き場でも、練習は既定では記録も送信もされない（設計書6.110.3）。
 * 書庫の `.gitignore` には触らない。作者が消せば同期に入る（作り直さない）。
 */
async function preparePracticeFolder(folder: string): Promise<void> {
  if (await isDirectory(folder)) return;
  await vscode.workspace.fs.createDirectory(path.toUri(folder));
  await atomicWriteFile(path.join(folder, ".gitignore"), new TextEncoder().encode("*\n"), {
    mode: "create",
  });
}

/** 空いている名前で新しく作る。**既にあるファイルには書かない** */
async function createPracticeFile(
  folder: string,
  names: readonly string[],
  text: string
): Promise<string> {
  for (const name of names) {
    const target = path.join(folder, name);
    if (await pathExists(target)) continue;
    await atomicWriteFile(target, new TextEncoder().encode(text), { mode: "create" });
    return target;
  }
  throw new Error("同じ名前のファイルが多すぎます。1分ほどおいてから、もう一度お試しください。");
}

function tellRecordUnreadable(folder: string, error: unknown): void {
  const recordPath = practiceRecordPath(folder);
  workLog(undefined).failure("修行の記録を読めませんでした", {
    ファイル: recordPath,
    詳細: messageOf(error),
  });
  const open = "ファイルを開く";
  whenNoticePicked(
    vscode.window.showErrorMessage(
      `千本ノックを始めていません。${messageOf(error)} 中身は書き換えていません。直すか、別の名前に変えてから、もう一度お試しください。`,
      open
    ),
    (picked) => (picked === open ? openInDefaultEditor(recordPath) : undefined),
    { label: TITLE }
  );
}

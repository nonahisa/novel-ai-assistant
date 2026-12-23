import * as vscode from "vscode";
import * as paths from "../core/paths";
import { fromUri, toUri } from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import { isEditorMode } from "../core/actorContext";
import { hasUnsavedEdits } from "../core/documentDirty";
import { editorLockOf } from "../core/fileLockStore";
import { useLogFile, workLog } from "../core/logger";
import { cachedMemoMarkersForPath } from "../core/memoMarkerStore";
import {
  NOTE_TITLE_KEPT_KEY,
  isNoteTitleKept,
  keepNoteTitle,
  noteTitleModeOf,
  parseNoteTitleKept,
  planNoteTitleRename,
  runNoteTitleSwap,
  sameNameReason,
  type NoteTitleMode,
  type NoteTitlePlan,
  type NoteTitleSwapResult,
} from "../core/noteTitleFileName";
import { readTextFile } from "../core/textFile";
import { notifyDone, whenNoticePicked } from "../views/notify";
import { applyEpisodeRename } from "./episodeCopy";
import { manuscriptRenameFaces, type ManuscriptRenameFaces } from "./manuscriptEditor";
import { moveNoteCover } from "./noteCoverHost";
import { settleManuscriptsOf } from "./presave";

/**
 * 原稿（note）の記事の題（頭の `# 題`）を、保存のあとに訊いてファイル名へ反映する
 * （作者の頼みと答え 2026-12-20。設計書6.69「記事の題をファイル名へ」）。
 *
 * - 呼ばれるのは、note の面で**作者が自分で保存したとき**だけ（`ManuscriptEditorDeps.noteSavedByAuthor`）。
 *   自動保存・同期の前・検知の前の保存では呼ばれない
 * - 名前の決まりと順番は `core/noteTitleFileName.ts`、改名は `applyEpisodeRename`（写しを作らない）
 * - **知らせは待たない**（`whenNoticePicked`）。押されるまで作者は書き続けられる
 */

/** 設定の名前（package.json の `novelai.noteEditor.titleToFileName`） */
export const NOTE_TITLE_SETTING = "noteEditor.titleToFileName";

const RENAME_LABEL = "変える";
const AUTO_LABEL = "次回からは自動で変える";
const KEEP_LABEL = "今の名前のまま";
const ACTION_LABEL = "ファイル名の変更";

/** 手が止まったと見るまでの長さ。打っている最中に面を替えない */
const IDLE_MS = 800;
/** 手が止まるのを待つ上限。過ぎたら今回は変えない（次の保存でまた来る） */
const IDLE_WAIT_MS = 60_000;
const IDLE_POLL_MS = 200;

export interface NoteTitleRenameDeps {
  workOf(filePath: string): WorkEntry | undefined;
  episodesOf(work: WorkEntry): Promise<readonly EpisodeFile[]>;
  /** ［今の名前のまま］の控え（作業場ごと。`verifiedState` で包んだもの） */
  state: {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  /** 名前が変わったあと、作品一覧を読み直す */
  refresh(workId: string): void;
}

export class NoteTitleRenamer {
  /** 訊いている・変えている最中のファイル。重ねて訊かない・重ねて変えない */
  private readonly busy = new Set<string>();
  /** もう出した「変えられない」理由（この起動中。同じ題の間は繰り返さない） */
  private readonly refusedShown = new Set<string>();

  constructor(private readonly deps: NoteTitleRenameDeps) {}

  /** 作者が note の面で保存した。待たせずに続きを走らせる */
  savedByAuthor(document: vscode.TextDocument): void {
    const filePath = fromUri(document.uri);
    void this.look(document, filePath).catch((error: unknown) => {
      const work = this.deps.workOf(filePath);
      if (work) logRename(work, `確かめる途中で失敗しました：${messageOf(error)}`);
    });
  }

  private async look(document: vscode.TextDocument, filePath: string): Promise<void> {
    const mode = readMode(document.uri);
    // 編集者は作者の原稿の名前を変えない
    if (mode === "off" || isEditorMode()) return;
    const key = paths.pathKeyForComparison(filePath);
    if (this.busy.has(key)) return;
    const work = this.deps.workOf(filePath);
    if (!work) return;

    const plan = planOf(filePath, document.getText());
    if (plan.kind === "none") return;
    // 断った題は、自動に切り替えたあとも変えない（作者がその名前を選んでいる）
    if (isNoteTitleKept(this.readKept(), key, plan.title)) return;

    this.busy.add(key);
    let asking = false;
    try {
      if (!(await this.findEpisode(work, filePath)) || (await isLocked(work, filePath))) return;
      if (plan.kind === "refused") {
        this.tellRefused(filePath, plan.title, plan.reason);
        return;
      }
      if (await sameNameExists(filePath, plan.fileName)) {
        this.tellRefused(filePath, plan.title, sameNameReason(plan.fileName));
        return;
      }
      if (mode === "auto") {
        // 待つ間に打ちかけた題では変えない（作者が保存した題のときだけ）
        await this.change(work, filePath, plan.title);
        return;
      }
      asking = true;
      this.ask(work, filePath, key, plan);
    } finally {
      // 訊いている間は持ったまま（押すか閉じるかで外す。ask）
      if (!asking) this.busy.delete(key);
    }
  }

  private ask(
    work: WorkEntry,
    filePath: string,
    key: string,
    plan: Extract<NoteTitlePlan, { kind: "rename" }>
  ): void {
    const shown = vscode.window.showInformationMessage(
      `記事の題に合わせて、ファイル名を変えますか？「${paths.basename(filePath)}」→「${plan.fileName}」`,
      RENAME_LABEL,
      AUTO_LABEL,
      KEEP_LABEL
    );
    whenNoticePicked(
      shown,
      async (picked) => {
        try {
          // 閉じただけなら控えない（次の保存でまた訊く）
          if (picked === undefined) return;
          if (picked === KEEP_LABEL) {
            await this.keep(key, titleNow(filePath) ?? plan.title);
            return;
          }
          const result = await this.change(work, filePath);
          if (result.kind === "none") {
            useLogFile(work.folderPath);
            notifyDone("記事の題が変わったため、ファイル名はそのままです。");
          } else if (result.kind === "busy") {
            void vscode.window.showWarningMessage(
              "書いている途中のため、ファイル名を変えませんでした。保存すると、もう一度訊きます。"
            );
          }
          if (picked === AUTO_LABEL) await setAuto();
        } finally {
          this.busy.delete(key);
        }
      },
      { label: "記事の題をファイル名へ", workFolder: work.folderPath }
    );
  }

  /**
   * いまの題でファイル名を変える。
   *
   * @param autoTitle 自動のときの、作者が保存した題。押して変えるときは省く（いまの題で変える）
   */
  private async change(
    work: WorkEntry,
    filePath: string,
    autoTitle?: string
  ): Promise<NoteTitleSwapResult> {
    /*
      自動は、保存の直後にここへ来る。Ctrl+S は VS Code 本体の保存も同時に走らせ、未変更でもファイルへ
      書く。書いている途中で名前を変えると、古い名前のファイルが戻ってくるので、済むのを待ってから変える
    */
    const readyAt = autoTitle === undefined ? 0 : Date.now() + IDLE_MS;
    const deadline = Date.now() + IDLE_WAIT_MS;
    for (;;) {
      const faces = manuscriptRenameFaces(filePath);
      if (Date.now() >= readyAt && faces.idleMs() >= IDLE_MS) {
        const result = await this.swap(work, filePath, faces, autoTitle);
        if (result.kind === "refused") this.tellRefused(filePath, result.title, result.reason);
        // 変換中・待つ間に字が入った。手が止まるのをもう一度待つ
        if (result.kind !== "busy") return result;
      }
      if (Date.now() >= deadline) {
        logRename(work, `書いている途中のため、「${paths.basename(filePath)}」の名前は変えませんでした。`);
        return { kind: "busy" };
      }
      await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
    }
  }

  private async swap(
    work: WorkEntry,
    filePath: string,
    faces: ManuscriptRenameFaces,
    autoTitle: string | undefined
  ): Promise<NoteTitleSwapResult> {
    const episode = await this.findEpisode(work, filePath);
    if (!episode || (await isLocked(work, filePath))) return { kind: "failed" };
    const folder = paths.dirname(filePath);
    const oldName = paths.basename(filePath);
    let reopened: Promise<void> | undefined;
    const result = await runNoteTitleSwap(
      {
        hold: () => faces.hold(),
        settle: () => settleManuscriptsOf(work, ACTION_LABEL),
        hasUnsaved: () => openDocumentsOf(filePath).some(hasUnsavedEdits),
        save: async () => {
          for (const document of openDocumentsOf(filePath)) {
            if (hasUnsavedEdits(document) && !(await document.save())) return false;
          }
          return true;
        },
        block: () => faces.block(),
        // 訊いている間に原稿を閉じていれば、ディスクの本文で決める
        text: async () =>
          openDocumentsOf(filePath)[0]?.getText() ?? (await readTextFile(filePath)).text,
        plan: (text) => planOf(filePath, text),
        exists: (fileName) => sameNameExists(filePath, fileName),
        rename: (fileName) => {
          faces.prepare(paths.join(folder, fileName));
          return applyEpisodeRename(
            work,
            episode,
            fileName,
            "記事の題をファイル名に反映した",
            `${oldName} → ${fileName}`,
            {
              doneText: `「${oldName}」を「${fileName}」に変えました。`,
              onRenamed: (target) => {
                reopened = afterRenamed(work, filePath, target, faces);
              },
            }
          );
        },
        finish: (renamed) => {
          if (!renamed && !reopened) faces.release();
        },
      },
      autoTitle
    );
    await reopened;
    if (result.kind === "renamed") this.deps.refresh(work.id);
    return result;
  }

  private async findEpisode(work: WorkEntry, filePath: string): Promise<EpisodeFile | undefined> {
    return (await this.deps.episodesOf(work)).find((one) => paths.isSamePath(one.filePath, filePath));
  }

  private tellRefused(filePath: string, title: string, reason: string): void {
    const shownKey = JSON.stringify([paths.pathKeyForComparison(filePath), title]);
    if (this.refusedShown.has(shownKey)) return;
    this.refusedShown.add(shownKey);
    void vscode.window.showWarningMessage(
      `「${paths.basename(filePath)}」の名前は、記事の題に合わせて変えられません。${reason}`
    );
  }

  private readKept(): ReturnType<typeof parseNoteTitleKept> {
    return parseNoteTitleKept(this.deps.state.get(NOTE_TITLE_KEPT_KEY));
  }

  /** 断った題を控える。**書く口はここ1か所**（`mementoWrites.test.ts` が数える。設計書5.7.8） */
  private async keep(file: string, title: string): Promise<void> {
    await this.deps.state.update(NOTE_TITLE_KEPT_KEY, keepNoteTitle(this.readKept(), file, title));
  }
}

function readMode(uri: vscode.Uri): NoteTitleMode {
  return noteTitleModeOf(vscode.workspace.getConfiguration("novelai", uri).get(NOTE_TITLE_SETTING));
}

async function setAuto(): Promise<void> {
  await vscode.workspace
    .getConfiguration("novelai")
    .update(NOTE_TITLE_SETTING, "auto", vscode.ConfigurationTarget.Global);
}

function planOf(filePath: string, text: string): NoteTitlePlan {
  return planNoteTitleRename({ filePath, text, memoMarkers: cachedMemoMarkersForPath(filePath) });
}

/** 開いている原稿の、いまの題（閉じていれば undefined） */
function titleNow(filePath: string): string | undefined {
  const document = openDocumentsOf(filePath)[0];
  const plan = document ? planOf(filePath, document.getText()) : undefined;
  return plan && plan.kind !== "none" ? plan.title : undefined;
}

function openDocumentsOf(filePath: string): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter((document) =>
    paths.isSamePath(fromUri(document.uri), filePath)
  );
}

/** 編集者が校閲中の話か。鍵が読めないときは、名前を変えない側へ倒す */
async function isLocked(work: WorkEntry, filePath: string): Promise<boolean> {
  try {
    return (await editorLockOf(work, filePath)) !== undefined;
  } catch {
    return true;
  }
}

async function sameNameExists(filePath: string, fileName: string): Promise<boolean> {
  const target = paths.join(paths.dirname(filePath), fileName);
  // 英字の大小だけが違う名前は、Windows では自分自身が見つかる
  if (paths.isSamePath(target, filePath)) return false;
  try {
    await vscode.workspace.fs.stat(toUri(target));
    return true;
  } catch {
    return false;
  }
}

/** 名前が変わった直後：扉絵を連れて行き、書いていた所で開き直す */
async function afterRenamed(
  work: WorkEntry,
  from: string,
  to: string,
  faces: ManuscriptRenameFaces
): Promise<void> {
  try {
    // 面が扉絵を探す前に動かす（あとだと、枠が空のまま開く）
    const problem = await moveNoteCover(work, from, to);
    if (problem) void vscode.window.showWarningMessage(problem);
  } catch (error) {
    logRename(work, `扉絵の名前を変えられませんでした：${messageOf(error)}`);
  }
  try {
    await faces.moved(to);
  } catch (error) {
    logRename(work, `名前を変えたあと、原稿を開き直せませんでした：${messageOf(error)}`);
  }
  if (openDocumentsOf(from).some(hasUnsavedEdits)) {
    void vscode.window.showWarningMessage(
      `古い名前「${paths.basename(from)}」の画面に、保存していない字が残っています。` +
        `保存せずに、その字を「${paths.basename(to)}」へ写してください（保存すると、同じ話が2つのファイルになります）。`
    );
  }
}

function logRename(work: WorkEntry, text: string): void {
  workLog(work.folderPath).line(`記事の題をファイル名へ：${text}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

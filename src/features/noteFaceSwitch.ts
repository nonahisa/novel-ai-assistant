import * as vscode from "vscode";
import * as paths from "../core/paths";
import { toUri } from "../core/paths";
import type { WorkEntry } from "../models/types";
import { isEditorMode, recordEdit } from "../core/actorContext";
import { keepRecoveryCopy, pruneManagedRecoveries } from "../core/atomicWrite";
import { hasConflictMarkers } from "../core/conflictMarkers";
import { saveDocument } from "../core/documentSave";
import { editHistoryFile } from "../core/editHistoryFormat";
import { toLf } from "../core/eolSpace";
import { editorLockOf } from "../core/fileLockStore";
import { useLogFile, workLog } from "../core/logger";
import { MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE, isManuscriptEditorViewType, manuscriptViewTypeFor } from "../core/manuscriptViewTypes";
import { isPlainTextManuscript, planConversion } from "../core/markdownConversion";
import { isNoteFile } from "../core/noteWork";
import { rememberedFaceOrUnset } from "../core/manuscriptFaceStore";
import {
  FILE_MOVED_REASON,
  runNoteTitleSwap,
  sameNameReason,
  type NoteTitleSwapResult,
} from "../core/noteTitleFileName";
import { ownWriteOf } from "../core/runningSaves";
import { countSiteNotation } from "../core/ruby";
import { readTextFile } from "../core/textFile";
import { readWorkKind } from "../core/workKindStore";
import { notifyDone } from "../views/notify";
import { followRenamedEpisodeFiles, renameFollowNotice } from "./episodeLedgers";
import { manuscriptRenameFaces } from "./manuscriptEditor";
import { announceManuscriptFace, chooseManuscriptFace } from "./manuscriptFaceChoice";
import { manuscriptLedgerKey, markOwnOpening } from "./manuscriptTab";
import { renamePreservingContent, siblingNames } from "./markdownConvert";
import {
  afterRenamed,
  encodingOf,
  encodingRefusal,
  hasUnsaved,
  openDocumentsOf,
  presenceOf,
  sameNameExists,
  textNow,
} from "./noteTitleRename";
import { openingViewTypeOf } from "./openingFace";
import { settleManuscriptsOf } from "./presave";

/**
 * 原稿エディターの［表示］の「note の画面で書く」「ふつうの原稿の画面で書く」
 * （作者の頼み 2026-12-26。設計書6.69）。
 *
 * - 原稿（note）が開けるのは `.md` だけ。`.md` の話は入口を替えるだけで、ファイルには触らない
 * - `.txt` の話は、**同じ中身のまま名前だけ** `.md` に替えてから開く。記法も1字も直さない
 *   （`markdownConvert.ts` の `importNotation` は通さない）
 * - 名前を替える順番は、記事の題の反映と同じ `runNoteTitleSwap` を通す。打つのを止め、届いた字を当て、
 *   保存が静かなのを見てから替えるので、古い名前の `.txt` が戻って同じ話が2つに割れることを防げる
 */

const ACTION = "画面の切り替え";
const CONVERT_LABEL = "替えて開く";
/** 走っている保存が書き終わるのを待つ上限。過ぎたら替えずに知らせる */
const SETTLE_LIMIT_MS = 15_000;
const POLL_MS = 100;

export interface NoteFaceSwitchDeps {
  workOf(filePath: string): WorkEntry | undefined;
  /** 保存が走っておらず、最後の保存から十分に間が空いているか（`NoteTitleRenamer.quiet`） */
  quiet(filePath: string): boolean;
  /** 名前が変わったあと、作品一覧を読み直す */
  refresh(workId: string): void;
  /** 作品の開く画面が変わったあと、開いている原稿のボタンを出し直す */
  markChanged(work: WorkEntry): void;
}

/** 替えている途中の話。二度押しで重ねて走らせない */
const running = new Set<string>();

export async function switchNoteFace(
  filePath: string,
  toNote: boolean,
  deps: NoteFaceSwitchDeps
): Promise<void> {
  const key = paths.pathKeyForComparison(filePath);
  if (running.has(key)) return;
  running.add(key);
  try {
    const work = deps.workOf(filePath);
    if (!toNote) {
      /*
        **その場だけ**（作者の決定、台帳 D0292）。note を選んだ作品の記録は替えず、次に開くと note に戻る。
        note をやめるのは、VS Code の「エディターを再度開く」で「原稿（縦書）」などを選んだとき
      */
      const isNoteWork = work !== undefined && (await rememberedFaceOrUnset(work)) === "note";
      await reopenAs(
        filePath,
        isNoteWork ? manuscriptViewTypeFor(await readWorkKind(work)) : await openingViewTypeOf(work, filePath)
      );
      return;
    }
    const opened = isNoteFile(filePath)
      ? await reopenAs(filePath, MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE)
      : await convertAndOpen(filePath, work, deps);
    if (!opened || !work) return;
    // 作者が note の画面を選んだ。作品に記録し、替わったことを知らせる（台帳 D0286）
    const chosen = await chooseManuscriptFace(work, "note");
    if (chosen?.kind !== "written") return;
    deps.markChanged(work);
    announceManuscriptFace(work, "note", chosen.before);
  } finally {
    running.delete(key);
  }
}

function refuse(reason: string): false {
  void vscode.window.showWarningMessage(`書く画面を替えていません。${reason}`);
  return false;
}

/* ── .md：入口だけを替える ───────────────────────── */

/** 開いているタブを閉じて、別の入口で開き直す。同じ話の面を2枚にしない（設計書6.25.11） */
async function reopenAs(filePath: string, viewType: string): Promise<boolean> {
  const uri = toUri(filePath);
  const faces = manuscriptRenameFaces(filePath);
  let done = false;
  try {
    if (!(await faces.hold())) return refuse("変換中の文字を確定してから、もう一度お試しください。");
    if (!(await faces.block())) return refuse("入力した文字がまだ原稿に入っていません。少し待ってから、もう一度お試しください。");
    if (!(await saveAll(filePath))) return refuse("入力した文字を保存できませんでした。保存してから、もう一度お試しください。");
    const tabs = manuscriptTabsOf(filePath);
    const column = (tabs.find((tab) => tab.isActive) ?? tabs[0])?.group.viewColumn;
    faces.prepare(filePath, viewType);
    // 閉じる直前にもう一度見る（未保存で閉じると、VS Code の問いで打ちかけを捨てられる）
    if (hasUnsaved(filePath)) return refuse("入力した文字がまだ保存されていません。もう一度お試しください。");
    for (const tab of tabs) {
      if (!(await vscode.window.tabGroups.close(tab))) return refuse("開いているタブを閉じられませんでした。");
    }
    done = true;
    markOwnOpening(uri, viewType);
    // 共通の口（openManuscriptFile）は「タブがあれば前の入口のまま前に出す」ので、入口を替えるここでは通さない
    await vscode.commands.executeCommand("vscode.openWith", uri, viewType, column);
    return true;
  } finally {
    if (!done) faces.release();
  }
}

function manuscriptTabsOf(filePath: string): vscode.Tab[] {
  const key = manuscriptLedgerKey(filePath);
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputCustom &&
        isManuscriptEditorViewType(tab.input.viewType) &&
        manuscriptLedgerKey(tab.input.uri) === key
    );
}

/** 開いている文書を保存する。書けて、残りの字も無いときだけ true */
async function saveAll(filePath: string): Promise<boolean> {
  for (const document of openDocumentsOf(filePath)) {
    if (!hasUnsaved(filePath)) return true;
    try {
      const saved = await saveDocument(document);
      if (!saved.written || saved.pending) return false;
    } catch {
      return false;
    }
  }
  return !hasUnsaved(filePath);
}

/* ── .txt：同じ中身の .md に替えて開く ─────────────────── */

async function convertAndOpen(
  filePath: string,
  work: WorkEntry | undefined,
  deps: NoteFaceSwitchDeps
): Promise<boolean> {
  if (!work) return refuse("この話は、登録した作品の中にありません。");
  const stopped = await refusalOf(work, filePath);
  if (stopped) return refuse(stopped);
  const decision = planConversion(filePath, await siblingNames(filePath));
  if (!decision.plan) {
    return refuse(
      decision.refusal === "target_exists"
        ? sameNameReason(`${paths.basename(filePath, paths.extname(filePath))}.md`) +
            "上書きはしません。どちらかの名前を変えてから、もう一度お試しください。"
        : "この形のファイルは、note の画面で開けません。"
    );
  }
  const { from, to } = decision.plan;

  const text = await textNow(filePath);
  if (text !== "" && !(await confirmConversion(from, to, text))) return false;

  // 問いを見ている間に打つのを再開していれば、届いた字ごと先に保存する
  if (!(await settleManuscriptsOf(work, ACTION))) return false;
  if (!(await saveAll(filePath))) {
    return refuse("入力した文字を保存できませんでした。保存してから、もう一度お試しください。");
  }
  const result = await swapWhenQuiet(work, from, to, deps);
  if (result.kind === "renamed") return true;
  // 替えられなかったわけを出す（`reason` が無い失敗は、起きた所がもう知らせている）
  if (result.kind === "refused") return refuse(result.reason);
  if (result.kind === "failed") return result.reason ? refuse(`${result.reason}、名前を替えられませんでした。`) : false;
  return refuse("書いている途中のため、名前を替えられませんでした。入力を止めてから、もう一度お試しください。");
}

/** 替えてはいけない話なら、そのわけ */
async function refusalOf(work: WorkEntry, filePath: string): Promise<string | undefined> {
  if (isEditorMode()) return "編集者は、原稿のファイルの名前を替えられません。";
  if (!isPlainTextManuscript(filePath)) return "この形のファイルは、note の画面で開けません。";
  try {
    if (await editorLockOf(work, filePath)) return "この話は、編集者が校閲しています。校閲が終わってから替えてください。";
  } catch {
    // 見られないときは、替えない側へ倒す
    return "編集者が校閲している話かどうかを確認できませんでした。";
  }
  try {
    if (hasConflictMarkers(await textNow(filePath))) {
      return "どちらの文を残すか決まっていない所（<<<<<<< など）が残っています。先に決めてください。";
    }
    return await encodingRefusal(filePath);
  } catch (error) {
    return `ファイルを読み込めませんでした（${messageOf(error)}）。`;
  }
}

async function confirmConversion(from: string, to: string, text: string): Promise<boolean> {
  const counts = countSiteNotation(text);
  const notation = counts.ruby + counts.emphasis;
  const picked = await vscode.window.showWarningMessage(
    "この話のファイルを、note の画面で書ける形に替えますか？",
    {
      modal: true,
      detail: [
        `note の画面では「.md」のファイルしか開けないため、「${paths.basename(from)}」を「${paths.basename(to)}」に替えます。本文は1字も変えません。`,
        ...(notation > 0
          ? [
              `ルビ・傍点の記号（${notation}か所）もそのまま残り、note の画面では記号のまま見えます。` +
                "ファイルは「.md」のまま変わらないため、ふつうの原稿の画面へ戻しても、｜漢字《かんじ》のように記号のまま見えます。",
            ]
          : []),
        "替える前の本文は、同じ場所の .novelai-recovery にバックアップします。",
      ].join("\n"),
    },
    CONVERT_LABEL
  );
  return picked === CONVERT_LABEL;
}

async function swapWhenQuiet(
  work: WorkEntry,
  from: string,
  to: string,
  deps: NoteFaceSwitchDeps
): Promise<NoteTitleSwapResult> {
  const deadline = Date.now() + SETTLE_LIMIT_MS;
  for (;;) {
    const result: NoteTitleSwapResult = canStart(from, deps) ? await swapOnce(work, from, to, deps) : { kind: "busy" };
    // none は、控えたあとに本文が変わった。控え直してからやり直す
    if (result.kind !== "busy" && result.kind !== "none") return result;
    if (Date.now() >= deadline) return { kind: "busy" };
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (hasUnsaved(from) && !(await saveAll(from))) return { kind: "busy" };
  }
}

function canStart(filePath: string, deps: NoteFaceSwitchDeps): boolean {
  return deps.quiet(filePath) && ownWriteOf(paths.pathKeyForComparison(filePath)) === undefined;
}

async function swapOnce(
  work: WorkEntry,
  from: string,
  to: string,
  deps: NoteFaceSwitchDeps
): Promise<NoteTitleSwapResult> {
  // **控えは、打つのを止める前に写す**（写し終わるまで打てない時間を作らない）
  let kept: string;
  try {
    const bytes = await vscode.workspace.fs.readFile(toUri(from));
    kept = toLf((await readTextFile(from)).text);
    const copy = await keepRecoveryCopy(from, bytes);
    await pruneManagedRecoveries(from, copy.path);
  } catch (error) {
    return { kind: "refused", title: "", reason: `替える前の本文をバックアップできませんでした（${messageOf(error)}）。` };
  }
  const faces = manuscriptRenameFaces(from);
  const encoding = encodingOf(from);
  const fileName = paths.basename(to);
  let reopened: Promise<void> | undefined;
  let refusal: string | undefined;
  const result = await runNoteTitleSwap(
    {
      hold: () => faces.hold(),
      settle: () => settleManuscriptsOf(work, ACTION),
      hasUnsaved: () => hasUnsaved(from),
      // 止めている間は書かない。未保存が残っていたら、画面を戻して出直す
      save: async () => (hasUnsaved(from) ? "timeout" : "saved"),
      quiet: () => canStart(from, deps),
      block: () => faces.block(),
      text: async () => toLf(await textNow(from)),
      // 替えてよいのは、控えた本文のままのときだけ
      plan: (text) => (text === kept ? { kind: "rename", title: "", fileName } : { kind: "none" }),
      allowed: () => !isEditorMode(),
      present: () => presenceOf(from),
      exists: (name) => sameNameExists(from, name),
      rename: async () => {
        faces.prepare(to, MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE);
        try {
          await renamePreservingContent({ from, to });
        } catch (error) {
          refusal = `名前を替えられませんでした（${messageOf(error)}）。元のファイルはそのままです。`;
          return false;
        }
        // 開き直しを先に始める。記録の付け替えは長いことがあり、その間は書く画面が無い
        reopened = afterRenamed(work, from, to, faces, encoding, MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE);
        return true;
      },
      finish: (renamed) => {
        if (!renamed) faces.release();
      },
    },
    ""
  );
  if (refusal) return { kind: "refused", title: "", reason: refusal };
  if (result.kind === "refused") {
    return { ...result, reason: `${result.reason}上書きはしません。` };
  }
  if (result.kind !== "renamed") {
    return result.kind === "failed" && result.reason === FILE_MOVED_REASON
      ? { kind: "failed", reason: FILE_MOVED_REASON }
      : result;
  }
  await reopened;
  await followRecords(work, from, to);
  deps.refresh(work.id);
  return result;
}

/** 投稿の記録・話の並びなどを新しい名前へ付け替え、したことを知らせる */
async function followRecords(work: WorkEntry, from: string, to: string): Promise<void> {
  // 済んだ記録を、この作品のログへ向ける
  useLogFile(work.folderPath);
  const done = `「${paths.basename(from)}」を「${paths.basename(to)}」に替えました。`;
  try {
    await recordEdit(work, {
      actor: "author",
      action: "note の画面で書く形に替えた",
      file: editHistoryFile(work.folderPath, to),
      detail: `${paths.basename(from)} → ${paths.basename(to)}`,
    });
  } catch (error) {
    workLog(work.folderPath).line(`${ACTION}：編集の記録を残せませんでした：${messageOf(error)}`);
  }
  try {
    const notice = renameFollowNotice(
      done,
      await followRenamedEpisodeFiles([{ fromPath: from, toPath: to }], work)
    );
    if (notice.warn) void vscode.window.showWarningMessage(notice.text);
    else notifyDone(notice.text);
  } catch (error) {
    void vscode.window.showWarningMessage(
      `投稿の記録などを、新しい名前へ付け替えられませんでした（${messageOf(error)}）。${done}`
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

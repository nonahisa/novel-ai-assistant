import * as vscode from "vscode";
import { isEditorMode } from "../core/actorContext";
import { logLine, useLogFile } from "../core/logger";
import { parseNoteBackupClipboard } from "../core/noteBackupEnvelope";
import {
  isNoteExportFileName,
  noteExportBody,
  NOTE_EXPORT_MAX_BYTES,
  NoteExportError,
  readNoteExport,
  readNoteExportImages,
  type NoteExportArticle,
} from "../core/noteExport";
import { noteLinkGaps, withEmbedLinks, withoutNoteToc, type NoteLinkGaps } from "../core/noteLinkGaps";
import { noteArticleText, noteDraftPaths, noteLocalTitle, sameNoteText } from "../core/noteLibrary";
import { sameAsSentToNote } from "../core/noteArticleMatch";
import { resolveMemoMarkers } from "../core/memoMarkers";
import * as path from "../core/paths";
import { canRunProcesses } from "../core/runtime";
import { decodeBytes, writeTextFilePreservingFormat } from "../core/textFile";
import { readWorkConfig } from "../core/workRegistry";
import type { PostingRecord } from "../models/posting";
import type { WorkEntry } from "../models/types";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { withCancellableProgress } from "../views/progress";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import {
  accountWorks,
  canReplace,
  changed,
  exclusively,
  findLocalArticles,
  importArticle,
  importNoteBackup,
  keepDraftPlace,
  ImportStopped,
  loadWork,
  loadWorks,
  placeArticle,
  readManuscript,
  recordOf,
  REPLACE_FAILURE,
  resolveAccountWork,
  stopWhilePostingKitOpen,
  type LoadedWork,
  type NoteBackupImportDeps,
} from "./importNoteBackup";

/**
 * note 本家のエクスポート（全記事の ZIP）からの取り込み（作者の決定 D0180・D0188・D0189。設計書6.121）。
 *
 * メニューの［note記事取込］から入る。ダウンロードフォルダーの ZIP を新しい順に見せ、選んだ1つを読む。
 * **ZIP は動かさず、消さない。** 記事を置く・手元と照らす道は、ヘルパーから1本ずつ届くとき（`importNoteBackup.ts`）と同じ。
 *
 * 手元に在る記事は、既定では触らない。例外は、エクスポートに在る埋め込みリンクが手元で抜けている・字に化けている記事で、
 * リンクの行だけを直す（D0189）。作者が印を付けた記事の違いを並べて見せ、［直す］と答えたときだけ書く。
 */

/** ダウンロードフォルダーを見る口（Node 専用なので、呼ぶ側が動的に渡す） */
export interface NoteExportDownloads {
  /** 名前・大きさ・更新の時刻。フォルダーが無ければ空 */
  list(): Promise<ReadonlyArray<{ readonly filePath: string; readonly size: number; readonly mtime: number }>>;
}

type SourceItem = vscode.QuickPickItem & { source: { kind: "file"; filePath: string } | { kind: "clipboard" } | { kind: "browse" } };

/** メニューから押したとき。エクスポートの ZIP と、ヘルパーが置いた封筒の、在るほうを使う */
export async function importNoteFromMenu(deps: NoteBackupImportDeps, downloads: NoteExportDownloads): Promise<void> {
  // ブラウザ版からはダウンロードフォルダーが見えない。編集者モードの断りは、今までの入口が言う
  if (isEditorMode() || !canRunProcesses()) return importNoteBackup(deps);
  const clipboard = await vscode.env.clipboard.readText().then(
    (text) => parseNoteBackupClipboard(text),
    () => undefined
  );
  const arrived = clipboard !== undefined && (clipboard.ok || clipboard.kind === "invalid");
  const files = [...(await downloads.list())].filter((file) => isNoteExportFileName(path.basename(file.filePath))).sort((a, b) => b.mtime - a.mtime);
  if (files.length === 0 && arrived) return importNoteBackup(deps);

  const items: SourceItem[] = [
    ...(arrived ? [{ label: "$(clippy) ヘルパーで読んだ記事", source: { kind: "clipboard" as const } }] : []),
    ...files.slice(0, 10).map((file) => ({
      label: `$(archive) ${new Date(file.mtime).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" })}のエクスポート`,
      description: `${Math.max(1, Math.round(file.size / 1_000_000))}MB`,
      detail: file.filePath,
      source: { kind: "file" as const, filePath: file.filePath },
    })),
    { label: "$(folder-opened) ファイルの選択", source: { kind: "browse" } },
  ];
  const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
    title: "note記事取込",
    placeHolder:
      files.length > 0
        ? "取り込むものを選んでください"
        : "ダウンロードフォルダーに、note のエクスポート（ZIP）が見つかりません",
    ignoreFocusOut: true,
  });
  if (!picked || isCancelItem(picked) || !("source" in picked)) return;
  if (picked.source.kind === "clipboard") return importNoteBackup(deps);
  const filePath = picked.source.kind === "file" ? picked.source.filePath : await browse();
  if (filePath) await importNoteExportFile(filePath, deps);
}

async function browse(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { "note のエクスポート": ["zip"] },
    openLabel: "読む",
  });
  return picked?.[0]?.fsPath;
}

export function importNoteExportFile(filePath: string, deps: NoteBackupImportDeps): Promise<void> {
  return exclusively(() => run(filePath, deps));
}

/** 手元の記事と照らした結果 */
type Held =
  | { readonly kind: "same" }
  | { readonly kind: "different" }
  | { readonly kind: "gaps"; readonly gaps: NoteLinkGaps; readonly before: string };

type Task =
  | { readonly kind: "new" | "draft"; readonly article: NoteExportArticle }
  | { readonly kind: "different"; readonly article: NoteExportArticle; readonly holder: LoadedWork; readonly record: PostingRecord }
  | LinkTask;

/** リンクの行を直す記事。作者に見せた前後の本文を持ち、見せたものと違う書き換えはしない */
interface LinkTask {
  readonly kind: "gaps";
  readonly article: NoteExportArticle;
  readonly holder: LoadedWork;
  readonly record: PostingRecord;
  readonly gaps: NoteLinkGaps;
  readonly before: string;
}

type TaskItem = vscode.QuickPickItem & { task?: Task };

async function run(filePath: string, deps: NoteBackupImportDeps): Promise<void> {
  const works = deps.listWorks();
  if (works.length === 0) {
    throw new ImportStopped("作品が1つも登録されていないため、取り込めませんでした。「新規作品」か「フォルダー登録」で作品を1つ登録してください。");
  }
  const bytes = await readZip(filePath);
  let read: ReturnType<typeof readNoteExport>;
  try {
    read = readNoteExport(bytes, new Date().toISOString());
  } catch (error) {
    if (error instanceof NoteExportError) throw new ImportStopped(error.message);
    throw error;
  }
  const drafts = read.articles.filter((one) => one.draft).length;
  logLine(`note のエクスポートを読みました：公開${read.articles.length - drafts}本・下書き${drafts}本・読めない記事${read.unreadable}本。`);

  if (read.account === undefined) throw new ImportStopped("ZIP の記事から note のアカウント名を読み込めなかったため、取り込んでいません。");
  const { account } = read;
  const loaded = await loadWorks(works);
  const own = accountWorks(account, loaded);
  // 投稿の記録を読めない作品が混ざっていると、「まだ無い」と言い切れない。入れてから2本になるより、先に止める
  const broken = own.find((entry) => entry.problem);
  if (broken) throw new ImportStopped(`「${broken.work.title}」の記録を読み込めないため、取り込んでいません。${broken.problem ?? ""}`);

  const { items, same, empty } = await sortArticles(read.articles, loaded, own);
  if (items.length === 0) {
    void vscode.window.showInformationMessage(`note のエクスポートの記事は、どれも手元にあり、内容も同じでした（${same}本）。`);
    return;
  }
  const picked = await showQuickPickKeepingFocus(items, {
    canPickMany: true,
    title: `note のエクスポート：公開${read.articles.length - drafts}本・下書き${drafts}本`,
    placeHolder:
      "取り込む記事を選んでください" +
      (same > 0 ? `（手元と同じ${same}本は表示していません）` : "") +
      (empty > 0 ? `（本文のない${empty}本は取り込めません）` : ""),
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  const chosen = (picked ?? []).flatMap((item) => (item.task ? [item.task] : []));
  const fixing = chosen.filter((task) => task.kind === "gaps");
  const tasks = (await confirmLinkFixes(fixing)) ? chosen : chosen.filter((task) => task.kind !== "gaps");
  if (tasks.length === 0) return;

  // 入れる先は、新しい記事があるときだけ決める（リンクを足すだけなら要らない）
  let target: LoadedWork | undefined;
  if (tasks.some((task) => task.kind === "new" || task.kind === "draft")) {
    target = await resolveAccountWork(account, loaded, deps);
    if (!target) return;
  }
  // 選んだ入れ先を、このアカウントの作品として渡す（控えに書くのは1本目を置いたあとなので、渡さないと2度訊く）
  await carryOut(tasks, target && { ...target, account }, loaded, bytes, deps);
}

async function readZip(filePath: string): Promise<Uint8Array> {
  const uri = path.toUri(filePath);
  const name = path.basename(filePath);
  try {
    const { size } = await vscode.workspace.fs.stat(uri);
    if (size > NOTE_EXPORT_MAX_BYTES) throw new ImportStopped(`「${name}」が大きすぎるため、読みませんでした。`);
    return await vscode.workspace.fs.readFile(uri);
  } catch (error) {
    if (error instanceof ImportStopped) throw error;
    throw new ImportStopped(`「${name}」を読み込めませんでした（${error instanceof Error ? error.message : String(error)}）。`);
  }
}

/* ── 選ぶ一覧 ─────────────────────────────────── */

async function sortArticles(
  articles: readonly NoteExportArticle[],
  loaded: readonly LoadedWork[],
  own: readonly LoadedWork[]
): Promise<{ items: TaskItem[]; same: number; empty: number }> {
  const groups: Record<"new" | "gaps" | "different" | "draft", TaskItem[]> = { new: [], gaps: [], different: [], draft: [] };
  let same = 0;
  let empty = 0;
  // 新しい記事を上に
  for (const article of [...articles].reverse()) {
    const { envelope, draft } = article;
    const body = noteExportBody(envelope);
    if (body.broken || body.text.trim() === "") {
      empty += 1;
      continue;
    }
    const label = envelope.title || `（題なし）${body.text.replace(/\s+/gu, " ").slice(0, 24)}`;
    const holder = loaded.find((entry) => recordOf(entry, envelope.id) !== undefined);
    if (holder) {
      const record = recordOf(holder, envelope.id)!;
      const held = await compareHeld(holder.work, record, article, body.text, own.some((entry) => entry.work.id === holder.work.id));
      if (held.kind === "same") same += 1;
      else if (held.kind === "gaps") {
        groups.gaps.push({
          label,
          description: linkCounts(held.gaps),
          task: { kind: "gaps", article, holder, record, gaps: held.gaps, before: held.before },
        });
      } else groups.different.push({ label, description: holder.work.title, task: { kind: "different", article, holder, record } });
      continue;
    }
    if (draft) {
      const held = await heldDraft(article, body.text, own);
      if (held === "same") same += 1;
      else {
        groups.draft.push({
          label,
          ...(held === "different" ? { description: "前に入れたものと中身が違う（別のファイルで追加）" } : {}),
          task: { kind: "draft", article },
        });
      }
      continue;
    }
    groups.new.push({
      label,
      ...(envelope.date ? { description: envelope.date.slice(0, 10) } : {}),
      picked: true,
      task: { kind: "new", article },
    });
  }
  const section = (title: string, items: TaskItem[]): TaskItem[] =>
    items.length === 0 ? [] : [{ label: `${title}（${items.length}本）`, kind: vscode.QuickPickItemKind.Separator }, ...items];
  return {
    items: [
      ...section("まだ手元に無い記事", groups.new),
      ...section("手元で、埋め込みリンクが抜けている・字になっている記事", groups.gaps),
      ...section("手元と中身が違う記事（1本ずつ見比べる）", groups.different),
      ...section("下書き", groups.draft),
    ],
    same,
    empty,
  };
}

/** 前に入れた下書き。手元で消していれば undefined */
async function heldDraft(article: NoteExportArticle, body: string, own: readonly LoadedWork[]): Promise<"same" | "different" | undefined> {
  for (const { work, articles } of own) {
    const held = noteDraftPaths(articles).get(article.envelope.id);
    if (held === undefined) continue;
    const filePath = path.join(work.folderPath, held);
    if (!path.isPathInside(work.folderPath, filePath)) continue;
    const name = path.basename(filePath);
    const bytes = await readManuscript(filePath, name);
    if (bytes) return (await sameArticle(work, name, decodeBytes(bytes).text, article, body)) ? "same" : "different";
  }
  return undefined;
}

/** 画像のアドレスと、アドレスだけの行を見ずに比べる（行のほうは `linkGaps` が見る） */
async function sameArticle(work: WorkEntry, name: string, local: string, article: NoteExportArticle, body: string): Promise<boolean> {
  const { title } = article.envelope;
  const memoMarkers = resolveMemoMarkers((await readWorkConfig(work))?.memoMarkers);
  return (
    sameNoteText(withEmbedLinks(withoutNoteToc(local)), noteArticleText(title || noteLocalTitle(local), body)) ||
    sameAsSentToNote({ text: local, fileName: name, memoMarkers }, { title, body })
  );
}

async function compareHeld(work: WorkEntry, record: PostingRecord, article: NoteExportArticle, body: string, noteWork: boolean): Promise<Held> {
  const filePath = path.join(work.folderPath, record.episodePath);
  const name = path.basename(filePath);
  if (!path.isPathInside(work.folderPath, filePath)) return { kind: "different" };
  const bytes = await readManuscript(filePath, name);
  // 無くなったファイルは「違う」に入れる。選べば、入れ直すかを今までの窓が訊く
  if (!bytes) return { kind: "different" };
  const local = decodeBytes(bytes);
  if (local.hasConflictMarkers) return { kind: "different" };
  // 小説の話を note に出した記録には足さない（note だけに付けた「前の話へ」などのリンクが、小説の原稿へ入る）。
  // 下の「同じか」はアドレスの行を見ないので、note の記事で足せないリンクも、ここで行に出して知らせる
  if (noteWork) {
    const gaps = linkGaps(record, name, local.text, body);
    if (gaps.added.length + gaps.restored.length + gaps.unplaced.length > 0) return { kind: "gaps", gaps, before: local.text };
  }
  return { kind: (await sameArticle(work, name, local.text, article, body)) ? "same" : "different" };
}

/** 書き換えてよい形の記事（.md）でなければ、どのリンクも「足せない」に入れる */
function linkGaps(record: PostingRecord, name: string, local: string, body: string): NoteLinkGaps {
  const gaps = noteLinkGaps(local, body);
  if (canReplace(record, name)) return gaps;
  return { text: local, added: [], restored: [], unplaced: [...gaps.restored, ...gaps.added, ...gaps.unplaced] };
}

function linkCounts(gaps: NoteLinkGaps): string {
  return [
    ...(gaps.restored.length > 0 ? [`字になったリンク${gaps.restored.length}件を戻す`] : []),
    ...(gaps.added.length > 0 ? [`抜けたリンク${gaps.added.length}件を追加`] : []),
    ...(gaps.unplaced.length > 0 ? [`場所の分からないリンク${gaps.unplaced.length}件（足さない）`] : []),
  ].join("・");
}

/** 違いの画面の、仮の文書の置き場 */
const LINK_DIFF_SCHEME = "novelai-note-links";
let linkDiffSequence = 0;

/**
 * 直す前と後を、選んだ記事ぶん1つの画面に並べて見せ、直すかを訊く。
 * 選ぶ一覧の中では、替わる字を見せきれない（1行に収まる分しか出ない）
 */
async function confirmLinkFixes(tasks: readonly LinkTask[]): Promise<boolean> {
  const shown = tasks.filter((task) => task.gaps.text !== task.before);
  // 場所を決められないリンクだけの記事は、書き換えずにアドレスを知らせるだけ
  if (shown.length === 0) return true;
  linkDiffSequence += 1;
  const texts = new Map<string, string>();
  const rows = shown.map(({ record, before, gaps }, index) => {
    const uriOf = (side: string, text: string): vscode.Uri => {
      const uri = vscode.Uri.from({ scheme: LINK_DIFF_SCHEME, path: `/${linkDiffSequence}/${index}/${side}/${path.basename(record.episodePath)}` });
      texts.set(uri.toString(), text);
      return uri;
    };
    const after = uriOf("直したあと", gaps.text);
    return [after, uriOf("いま", before), after];
  });
  const count = shown.reduce((sum, { gaps }) => sum + gaps.restored.length + gaps.added.length, 0);
  const title = `埋め込みリンクの直し：${shown.length}本`;
  const provider = vscode.workspace.registerTextDocumentContentProvider(LINK_DIFF_SCHEME, {
    provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? "",
  });
  try {
    await vscode.commands.executeCommand("vscode.changes", title, rows);
    const picked = await showQuickPickKeepingFocus(
      // 続けて Enter を押しただけで書かないように、「手元のまま」を先頭に置く
      [cancelItem("手元のまま"), { label: "$(check) 直す", detail: "左の文は原稿に残りません（バックアップには残ります）", fix: true }],
      { title, placeHolder: `左がいまの原稿、右が直したあとです（リンク${count}件）`, ignoreFocusOut: true }
    );
    return picked !== undefined && "fix" in picked;
  } finally {
    await closeLinkDiff(title);
    provider.dispose();
  }
}

async function closeLinkDiff(title: string): Promise<void> {
  try {
    // まとめた違いの画面は、タブの中身から見分ける口が無いので、題で見る
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.label.startsWith(title));
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs);
  } catch (error) {
    // 読み取り専用の仮の文書なので、残っても作者が閉じればよい
    logLine(`リンクの違いの画面を閉じられませんでした：${error instanceof Error ? error.message : String(error)}`);
  }
}

/* ── 書く ────────────────────────────────────── */

async function carryOut(
  tasks: readonly Task[],
  target: LoadedWork | undefined,
  loaded: readonly LoadedWork[],
  zip: Uint8Array,
  deps: NoteBackupImportDeps
): Promise<void> {
  const touched = new Map<string, { work: WorkEntry; manuscripts: boolean }>();
  const problems: string[] = [];
  const batch: NoteBackupImportDeps = {
    ...deps,
    batch: {
      images: (addresses) => {
        const read = readNoteExportImages(zip, addresses);
        return {
          body: new Map(addresses.map((address) => {
            const bytes = read.get(address);
            return [address, bytes ? { bytes: new Uint8Array(bytes) } : { again: false }] as const;
          })),
        };
      },
      told: (message, problem) => {
        logLine(message);
        if (problem) problems.push(message);
      },
      changed: (work, manuscripts) => {
        touched.set(work.id, { work, manuscripts: manuscripts || (touched.get(work.id)?.manuscripts ?? false) });
      },
    },
  };

  const done = { new: 0, draft: 0, gaps: 0, different: 0 };
  let links = 0;
  /** 選ばれた下書きのうち、同じものが手元に在った数 */
  let already = 0;
  let stopped = false;
  let entry = target;
  await withCancellableProgress("note の記事を取り込んでいます", async (progress, token) => {
    for (const [index, task] of tasks.entries()) {
      if (token.isCancellationRequested) {
        stopped = true;
        return;
      }
      const { envelope } = task.article;
      progress.report({ message: `${index + 1}/${tasks.length}：${envelope.title || envelope.id}` });
      try {
        if (task.kind === "gaps") links += await fillLinks(task, batch);
        else if (task.kind === "different") await importArticle(envelope, [task.holder], batch);
        else if (entry) {
          if (task.kind === "draft") {
            if (!(await placeDraft(task.article, entry, batch))) {
              already += 1;
              continue;
            }
          }
          else {
            // 前の1本で台帳が替わっているので、読み直してから渡す
            const next: LoadedWork = { ...(await loadWork(entry.work)), ...(entry.account ? { account: entry.account } : {}) };
            entry = next;
            await importArticle(envelope, [next, ...loaded.filter((one) => one.work.id !== next.work.id)], batch);
          }
        }
        done[task.kind] += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logLine(`記事 ${envelope.id}：${message}`);
        problems.push(`「${envelope.title || envelope.id}」：${message}`);
        // 投稿の記録が途中で読めなくなったなど。残りも同じになるので止め、済んだ分の始末と知らせは下でする
        if (!(error instanceof ImportStopped)) {
          stopped = true;
          return;
        }
      }
    }
  });
  for (const { work, manuscripts } of touched.values()) await changed(deps, work, { manuscripts });

  useLogFile(undefined);
  const parts = [
    ...(done.new > 0 ? [`記事${done.new}本を取り込みました`] : []),
    ...(done.gaps > 0 ? [`${done.gaps}本の埋め込みリンク${links}件を直しました`] : []),
    ...(done.different > 0 ? [`${done.different}本を見比べました`] : []),
    ...(done.draft > 0 ? [`下書き${done.draft}本を「記事／下書き」に入れました`] : []),
    ...(already > 0 ? [`下書き${already}本は、同じものが手元にありました`] : []),
  ];
  const summary = `${stopped ? "途中で中止しました。" : ""}${parts.length > 0 ? `${parts.join("。")}。` : ""}`;
  logLine(`note のエクスポートの取り込み：${summary}${problems.length > 0 ? `知らせ${problems.length}件。` : ""}`);
  if (problems.length > 0) {
    // 入らなかったものを先に言う。全部は並べず、残りはログに在る
    void vscode.window.showWarningMessage(
      `${problems[0]}${problems.length > 1 ? `ほか${problems.length - 1}件（ログにあります）。` : ""}${summary}`
    );
  } else if (summary) void vscode.window.showInformationMessage(summary);
}

async function placeDraft(article: NoteExportArticle, entry: LoadedWork, deps: NoteBackupImportDeps): Promise<boolean> {
  const body = noteExportBody(article.envelope);
  // 手元で書いて note の下書きへ送った記事。1字も違わなければ、もう1つ作らず、場所だけを控える
  const same = (await findLocalArticles(article.envelope, body, [entry])).find((one) => one.identical);
  if (same) {
    try {
      await keepDraftPlace(entry.work, article.envelope, same.filePath);
    } catch (error) {
      // 控えられなくても害は、次の一覧にもう一度並ぶだけ
      logLine(`下書き ${article.envelope.id} の場所を控えられませんでした：${error instanceof Error ? error.message : String(error)}`);
    }
    return false;
  }
  await placeArticle(article.envelope, body, entry.work, "", deps, true);
  return true;
}

/** 埋め込みリンクの行だけを直す。作者が見た違いと同じものだけを書く */
async function fillLinks(task: LinkTask, deps: NoteBackupImportDeps): Promise<number> {
  const { work } = task.holder;
  const filePath = path.join(work.folderPath, task.record.episodePath);
  const name = path.basename(filePath);
  useLogFile(work.folderPath);
  stopWhilePostingKitOpen(work);
  const bytes = await readManuscript(filePath, name);
  if (!bytes) throw new ImportStopped(`手元の「${name}」が見つからないため、リンクを追加していません。`);
  const local = decodeBytes(bytes);
  if (local.hasConflictMarkers) throw new ImportStopped(`手元の「${name}」に、同期の食い違いの印が残っているため、リンクを追加していません。`);
  if (local.text !== task.before) throw new ImportStopped(`違いを見ている間に手元の「${name}」が変わったため、リンクを直していません。もう一度取り込むと、今の内容と比べます。`);
  const { gaps } = task;
  if (gaps.added.length + gaps.restored.length === 0) {
    if (gaps.unplaced.length > 0) throw new ImportStopped(`入れる場所を決められないため、追加していません。手動で追加するリンク：${gaps.unplaced.join("、")}`);
    return 0;
  }
  const result = await writeTextFilePreservingFormat(filePath, gaps.text, local, local.hash);
  if (!result.ok) logLine(`${name} のリンクを直せませんでした：${result.reason}${result.detail ? `／${result.detail}` : ""}`);
  if (!result.ok) throw new ImportStopped(`「${name}」にリンクを追加していません。${REPLACE_FAILURE[result.reason]}`);
  // 引用やカードの字がアドレスに替わると字数が大きく減る。その分を「今日書いた字」から引かない
  await changed(deps, work, { manuscripts: true });
  deps.batch?.told(
    `「${name}」の埋め込みリンクを直しました（${linkCounts(gaps)}）。` +
      (gaps.unplaced.length > 0 ? `場所を決められず、追加していないリンク：${gaps.unplaced.join("、")}。` : ""),
    gaps.unplaced.length > 0
  );
  return gaps.added.length + gaps.restored.length;
}


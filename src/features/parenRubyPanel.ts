import * as vscode from "vscode";
import { manualActor, recordEdit } from "../core/actorContext";
import { editHistoryFile } from "../core/editHistoryFormat";
import { collectedEpisodeIndexAt, collectedEpisodeStarts, parseCollectedFile } from "../core/collectedFile";
import { formatChapterLabel } from "../core/episodeLabel";
import { logFailure, logStep, useLogFile } from "../core/logger";
import {
  parenRubyLineMark,
  parenRubyRows,
  parseParenRubyMessage,
  restoreParenRubies,
  rewriteParenRubies,
  type ParenRubyLine,
  type ParenRubyMessage,
  type ParenRubyRow,
  type ParenRubySpot,
} from "../core/parenRuby";
import { ParenRubyKeptStore } from "../core/parenRubyKeptStore";
import * as path from "../core/paths";
import { PostingStore } from "../core/postingStore";
import { rubyNotationFor } from "../core/ruby";
import { scanWork } from "../core/scanner";
import { readTextFile, writeTextFilePreservingFormat, type WriteTextFileResult } from "../core/textFile";
import { UTF8_CONVERT_HINT } from "../core/utf8ConvertHint";
import { createNonce } from "../core/webviewNonce";
import { readWorkFormat } from "../core/workFormatStore";
import type { ParenRubyKeepChange, ParenRubyKept } from "../models/parenRubyKept";
import { postingEpisodeKey } from "../models/posting";
import type { WorkEntry } from "../models/types";
import { confirmRun } from "../views/notify";
import { buildParenRubyPanelHtml } from "../views/parenRubyPanelHtml";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { withCancellableProgress } from "../views/progress";
import { wideViewColumn } from "./editorColumn";
import { collectedEpisodeLabel } from "./pickCollectedEpisode";
import { reloadOpenDocumentAfterWrite } from "./reloadAfterWrite";
import { revealTextLocation, type RevealInManuscript } from "./revealLocation";

/**
 * 丸括弧ルビ一覧（設計書6.12.9。作者の決定 D0240・D0255「原稿も直す」）。
 *
 * 作品の全話から `漢字(かな)` を集めて並べ、作者が「ルビにする」と選んだ所だけ、原稿の字を
 * ルビの書き方へ直す。**選んだだけでは書かない。**［原稿に反映］で数を見せてから、話ごとに書き戻す
 */

const SOURCE = "丸括弧ルビ一覧";

/** 「そのまま」を書くまでの間。押すたびに書くと、控えの世代が1回の仕分けで埋まる */
const KEEP_WAIT_MS = 1_500;

export interface ParenRubyPanelDeps {
  readonly revealInManuscript?: RevealInManuscript;
}

/** 画面に並べる1話。1つのファイルに全話が入った作品では、その中の1話 */
interface EpisodeRow {
  key: string;
  filePath: string;
  label: string;
  posted: boolean;
}

/** 直した1話。元へ戻すのに使う */
interface Rewritten {
  filePath: string;
  /** そのファイルの中の話の数 */
  episodes: number;
  lines: ParenRubyLine[];
}

interface OpenPanel {
  panel: vscode.WebviewPanel;
  files: EpisodeRow[];
  /** 最後の［原稿に反映］で直した分 */
  done: Rewritten[];
  /** まだ書いていない「そのまま」 */
  keeping: ParenRubyKeepChange[];
  keepTimer?: ReturnType<typeof setTimeout>;
  /** 書き込み・読み直しは1つずつ */
  turn: Promise<void>;
  disposed: boolean;
}

const openPanels = new Map<string, OpenPanel>();

export async function openParenRubyPanel(context: vscode.ExtensionContext, work: WorkEntry, deps: ParenRubyPanelDeps): Promise<void> {
  const existing = openPanels.get(work.id);
  if (existing) {
    existing.panel.reveal();
    await inTurn(existing, work, () => refresh(existing, work, deps));
    return;
  }
  const panel = vscode.window.createWebviewPanel("novelai.parenRuby", `${SOURCE}: ${work.title}`, wideViewColumn(), {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  context.subscriptions.push(panel);
  const open: OpenPanel = { panel, files: [], done: [], keeping: [], turn: Promise.resolve(), disposed: false };
  openPanels.set(work.id, open);
  panel.onDidDispose(() => {
    open.disposed = true;
    openPanels.delete(work.id);
    void inTurn(open, work, () => saveKept(open, work));
  });
  panel.webview.html = buildParenRubyPanelHtml(createNonce(), panel.webview.cspSource);
  listenForFocusWithoutPointer(panel.webview, SOURCE);
  // 隠れている間に原稿が変わっていることがある
  let shown = panel.visible;
  panel.onDidChangeViewState(() => {
    const came = panel.visible && !shown;
    shown = panel.visible;
    if (came) void inTurn(open, work, () => refresh(open, work, deps));
  });
  panel.webview.onDidReceiveMessage(async (raw: unknown) => {
    const message = parseParenRubyMessage(raw);
    if (message) await handle(open, work, deps, message);
  });
}

async function handle(open: OpenPanel, work: WorkEntry, deps: ParenRubyPanelDeps, message: ParenRubyMessage): Promise<void> {
  switch (message.type) {
    case "ready":
      return inTurn(open, work, () => refresh(open, work, deps));
    case "open": {
      const episode = open.files[message.file];
      if (episode) await revealTextLocation(episode.filePath, message.line, deps.revealInManuscript, SOURCE, work);
      return;
    }
    case "keep":
      open.keeping.push(...message.words.map(({ word, lineText }) => ({ on: message.on, word, line: lineText === undefined ? "" : parenRubyLineMark(word, lineText) })));
      clearTimeout(open.keepTimer);
      open.keepTimer = setTimeout(() => void inTurn(open, work, () => saveKept(open, work)), KEEP_WAIT_MS);
      return;
    case "apply":
      return inTurn(open, work, () => apply(open, work, deps, message.chosen));
    case "undo":
      return inTurn(open, work, () => undo(open, work, deps));
  }
}

/** 順に1つずつ。書いている間の読み直しや、2度押しを重ねない */
function inTurn(open: OpenPanel, work: WorkEntry, act: () => Promise<void>): Promise<void> {
  open.turn = open.turn.then(act).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure(SOURCE, { 詳細: detail });
    post(open, { type: "idle" });
    void vscode.window.showWarningMessage(`${SOURCE}：途中で止まりました。${detail}`);
  });
  return open.turn;
}

function post(open: OpenPanel, message: object): void {
  if (!open.disposed) void open.panel.webview.postMessage(message);
}

/** 全話を読み直して並べる */
async function refresh(open: OpenPanel, work: WorkEntry, deps: ParenRubyPanelDeps, note = ""): Promise<void> {
  if (open.disposed) return;
  await saveKept(open, work);
  const scan = await scanWork(work, { announce: true });
  const posted = await postedKeys(work);
  const format = await readWorkFormat(work);
  const files: EpisodeRow[] = [];
  const rows: ParenRubyRow[] = [];
  const unread: string[] = [];
  for (const episode of scan.episodes) {
    const name = path.basename(episode.filePath);
    try {
      const content = await readTextFile(episode.filePath);
      if (content.hasConflictMarkers) {
        unread.push(`${name}（競合の印が残っています）`);
        continue;
      }
      const mine = parenRubyRows(content.text, 0);
      if (mine.length === 0) continue;
      const episodePath = editHistoryFile(work.folderPath, episode.filePath).normalize("NFC");
      const starts = collectedEpisodeStarts(content.text);
      const inside = starts.length > 0 ? parseCollectedFile(content.text) ?? [] : [];
      let last: number | undefined;
      for (const row of mine) {
        const at = starts.length > 0 ? collectedEpisodeIndexAt(starts, row.line) : 0;
        if (at !== last) {
          last = at;
          const one = inside[at];
          files.push({
            key: one ? `${episode.filePath}#${one.order}` : episode.filePath,
            filePath: episode.filePath,
            label: one ? collectedEpisodeLabel(one, format) : formatChapterLabel(episode),
            // ファイルまるごとの記録は、中の話を全部出したと読む（`models/posting.ts` の `isPosted` と同じ）
            posted: posted.has(episodePath) || (one !== undefined && posted.has(postingEpisodeKey({ episodePath, chapter: one.chapter, order: one.order }))),
          });
        }
        rows.push({ ...row, file: files.length - 1 });
      }
    } catch (error) {
      unread.push(`${name}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  open.files = files;
  let kept: ParenRubyKept[] = [];
  try {
    kept = (await new ParenRubyKeptStore(work).load()).kept;
  } catch (error) {
    unread.push(error instanceof Error ? error.message : String(error));
  }
  const lines = new Set(kept.filter((one) => one.line).map((one) => JSON.stringify([one.word, one.line])));
  post(open, {
    type: "list",
    files: files.map((one) => ({ key: one.key, label: one.label, posted: one.posted })),
    rows,
    keptWords: kept.filter((one) => !one.line).map((one) => one.word),
    keptLines: rows.filter((row) => lines.has(JSON.stringify([row.word, parenRubyLineMark(row.word, row.lineText)]))).map((row) => JSON.stringify([row.word, row.lineText])),
    canUndo: open.done.length > 0,
    note: [note, unread.length > 0 ? `読み込めなかったものがあります。\n${unread.join("\n")}` : ""].filter(Boolean).join("\n"),
  });
}

/** 投稿した話の鍵。読めなくても一覧は出す（印が付かないだけ） */
async function postedKeys(work: WorkEntry): Promise<Set<string>> {
  try {
    return new Set((await new PostingStore(work).load()).posts.map((one) => postingEpisodeKey(one).normalize("NFC")));
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure(`${SOURCE}：投稿の記録を読めなかった`, { 詳細: error instanceof Error ? error.message : String(error) });
    return new Set();
  }
}

/** ためた「そのまま」を書く。書けなくても、一覧と原稿の直しは止めない */
async function saveKept(open: OpenPanel, work: WorkEntry): Promise<void> {
  clearTimeout(open.keepTimer);
  const changes = open.keeping.splice(0);
  if (changes.length === 0) return;
  try {
    await new ParenRubyKeptStore(work).record(changes);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure(`${SOURCE}：「そのまま」を書けなかった`, { 詳細: detail });
    void vscode.window.showWarningMessage(`${SOURCE}：「そのまま」を記録できませんでした。${detail}`);
  }
}

async function apply(open: OpenPanel, work: WorkEntry, deps: ParenRubyPanelDeps, chosen: readonly (ParenRubySpot & { file: number })[]): Promise<void> {
  const byFile = new Map<string, { spots: ParenRubySpot[]; episodes: Set<EpisodeRow> }>();
  for (const { file, ...spot } of chosen) {
    const episode = open.files[file];
    if (!episode) continue;
    const one = byFile.get(episode.filePath) ?? { spots: [], episodes: new Set<EpisodeRow>() };
    one.spots.push(spot);
    one.episodes.add(episode);
    byFile.set(episode.filePath, one);
  }
  if (byFile.size === 0) return post(open, { type: "idle" });

  const words = new Map<string, number>();
  for (const { word } of chosen) words.set(word, (words.get(word) ?? 0) + 1);
  const listed = [...words].map(([word, count]) => `${word} ${count}か所`);
  const episodes = [...byFile.values()].flatMap((one) => [...one.episodes]);
  const posted = episodes.filter((one) => one.posted).length;
  const ok = await confirmRun(`${episodes.length}話の${chosen.length}か所を、ルビの書き方に直します。原稿の字が変わります。`, "原稿に反映", {
    kind: "warning",
    detail: [
      ...listed.slice(0, 12),
      ...(listed.length > 12 ? [`ほか${listed.length - 12}語`] : []),
      ...(posted > 0 ? [`投稿済みの話が${posted}話あります。投稿サイトの文は変わらないため、直すときは貼り直してください。`] : []),
    ].join("\n"),
  });
  if (!ok) return post(open, { type: "idle" });

  const done: Rewritten[] = [];
  const failed: string[] = [];
  let count = 0;
  let missed = 0;
  await withCancellableProgress("ルビに直しています…", async (progress, token) => {
    let index = 0;
    for (const [filePath, { spots, episodes: inFile }] of byFile) {
      if (token.isCancellationRequested) break;
      const name = path.basename(filePath);
      progress.report({ message: `${name}（${++index}/${byFile.size}）` });
      try {
        // 選んでいる間に原稿が変わっていることがある。いまの本文から探し直す
        const current = await readTextFile(filePath);
        const next = rewriteParenRubies(current.text, spots, rubyNotationFor(filePath));
        missed += next.missed;
        if (next.count === 0) continue;
        const result = await writeTextFilePreservingFormat(filePath, next.text, current, current.hash);
        if (!result.ok) {
          failed.push(`${name}：${describeFailure(result)}`);
          continue;
        }
        count += next.count;
        done.push({ filePath, episodes: inFile.size, lines: next.lines });
        await afterWrite(work, filePath, "丸括弧をルビに直した", `${next.count}か所`);
      } catch (error) {
        failed.push(`${name}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  if (done.length > 0) open.done = done;
  const doneEpisodes = done.reduce((sum, one) => sum + one.episodes, 0);
  finish(open, work, `丸括弧をルビに直した: ${doneEpisodes}話・${count}か所`, failed);
  await refresh(open, work, deps, [
    ...(failed.length > 0 ? [`直せなかった話があります。\n${failed.join("\n")}`] : []),
    ...(missed > 0 ? [`選んだあとに原稿が変わっていたため、${missed}か所は直していません。`] : []),
  ].join("\n"));
  if (count > 0) void vscode.window.showInformationMessage(`${doneEpisodes}話の${count}か所を、ルビに直しました。戻すときは「${SOURCE}」の［元に戻す］を押してください。`);
}

/** 直した行だけを戻す。あとから書いた分は残す */
async function undo(open: OpenPanel, work: WorkEntry, deps: ParenRubyPanelDeps): Promise<void> {
  const failed: string[] = [];
  const left: Rewritten[] = [];
  let count = 0;
  let missed = 0;
  let files = 0;
  for (const entry of open.done) {
    const name = path.basename(entry.filePath);
    try {
      const current = await readTextFile(entry.filePath);
      const next = restoreParenRubies(current.text, entry.lines);
      if (next.count > 0) {
        const result = await writeTextFilePreservingFormat(entry.filePath, next.text, current, current.hash);
        if (!result.ok) {
          failed.push(`${name}：${describeFailure(result)}`);
          left.push(entry);
          continue;
        }
        await afterWrite(work, entry.filePath, "ルビを丸括弧に戻した", `${next.count}行`);
        files += entry.episodes;
      }
      count += next.count;
      missed += next.missed;
    } catch (error) {
      failed.push(`${name}：${error instanceof Error ? error.message : String(error)}`);
      left.push(entry);
    }
  }
  // 書けなかった話は、保存してからもう一度戻せるように残す
  open.done = left;
  finish(open, work, `ルビを丸括弧に戻した: ${files}話・${count}行`, failed);
  await refresh(open, work, deps, [
    ...(failed.length > 0 ? [`戻せなかった話があります。\n${failed.join("\n")}`] : []),
    ...(missed > 0 ? [`あとから書き直した行など、${missed}行は戻していません。`] : []),
  ].join("\n"));
  if (count > 0) void vscode.window.showInformationMessage(`${files}話の${count}行を、元の丸括弧に戻しました。`);
}

async function afterWrite(work: WorkEntry, filePath: string, action: string, detail: string): Promise<void> {
  await recordEdit(work, { actor: manualActor(), action, file: editHistoryFile(work.folderPath, filePath), detail });
  await reloadOpenDocumentAfterWrite(filePath, work);
}

function finish(open: OpenPanel, work: WorkEntry, done: string, failed: readonly string[]): void {
  useLogFile(work.folderPath);
  logStep(done);
  for (const one of failed) logFailure(SOURCE, { 詳細: one });
  // 開いている原稿を読み直すと、その原稿が前へ出る
  if (!open.disposed) open.panel.reveal(undefined, false);
}

function describeFailure(result: Extract<WriteTextFileResult, { ok: false }>): string {
  switch (result.reason) {
    case "unsaved_changes":
      return "保存していない変更があります。保存してから、もう一度お試しください";
    case "conflict_markers":
      return "競合の印（<<<<<<<）が残っています";
    case "modified_externally":
      return "読み込んだあとに、ほかの場所で変わりました。もう一度お試しください";
    case "encoding_error":
      return `この原稿の文字コードで保存できない文字があります。${UTF8_CONVERT_HINT}`;
    default:
      return result.detail ?? "書き込めませんでした";
  }
}

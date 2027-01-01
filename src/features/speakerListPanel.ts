import * as vscode from "vscode";
import type { AIRegistry } from "../ai/registry";
import { collectedEpisodeStarts, parseCollectedFile } from "../core/collectedFile";
import { formatChapterLabel } from "../core/episodeLabel";
import { logFailure, useLogFile } from "../core/logger";
import type { MemoMarkers } from "../core/memoMarkers";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as path from "../core/paths";
import { scanWork } from "../core/scanner";
import {
  parseSpeakerListMessage,
  speakerRows,
  speakerSections,
  type SpeakerListMessage,
  type SpeakerRow,
} from "../core/speakerList";
import { readTextFile } from "../core/textFile";
import { castDialogues, castEntryKey, type CastDialogue, type CastPerson } from "../core/voiceCast";
import { editSpeaker, type SpeakerAnswer } from "../core/voiceCastSpeakers";
import { loadVoiceCast, saveVoiceCast, VoiceCastChangedError } from "../core/voiceCastStore";
import { createNonce } from "../core/webviewNonce";
import { readWorkFormat } from "../core/workFormatStore";
import type { WorkEntry } from "../models/types";
import { cancelItem } from "../views/dialogs";
import { listenForFocusWithoutPointer, showQuickPickKeepingFocus } from "../views/pickerFocus";
import { buildSpeakerListPanelHtml } from "../views/speakerListPanelHtml";
import { wideViewColumn } from "./editorColumn";
import { collectedEpisodeLabel } from "./pickCollectedEpisode";
import { revealTextLocation, type RevealInManuscript } from "./revealLocation";
import { assignSpeakersToEpisodes } from "./voiceCastSpeakers";
import { loadPeople, toCastPerson } from "./voiceReading";

/**
 * 台詞の話者（設計書6.42.6。作者の答え D0270「A：本文の順だけ」）。
 *
 * 全話の台詞を本文の順に並べ、決まっていない所だけを見て直せるようにする。書くのは朗読の配役と同じ
 * 記録だけで、**原稿は変えない**
 */

const SOURCE = "台詞の話者";

export interface SpeakerListPanelDeps {
  readonly registry: AIRegistry;
  readonly revealInManuscript?: RevealInManuscript;
}

interface ListedFile {
  filePath: string;
  dialogues: CastDialogue[];
  rows: SpeakerRow[];
}

interface OpenPanel {
  panel: vscode.WebviewPanel;
  files: ListedFile[];
  /** 画面の見出し1つ。`rows` は、そのファイルの台詞の添字 */
  sections: Array<{ label: string; file: ListedFile; rows: number[] }>;
  people: CastPerson[];
  markers?: MemoMarkers;
  running: boolean;
  /** 書き込み・読み直しは1つずつ */
  turn: Promise<void>;
  disposed: boolean;
}

const openPanels = new Map<string, OpenPanel>();

export async function openSpeakerListPanel(context: vscode.ExtensionContext, work: WorkEntry, deps: SpeakerListPanelDeps): Promise<void> {
  const existing = openPanels.get(work.id);
  if (existing) {
    existing.panel.reveal();
    await inTurn(existing, work, () => refresh(existing, work));
    return;
  }
  const panel = vscode.window.createWebviewPanel("novelai.speakerList", `${SOURCE}: ${work.title}`, wideViewColumn(), {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  context.subscriptions.push(panel);
  const open: OpenPanel = { panel, files: [], sections: [], people: [], running: false, turn: Promise.resolve(), disposed: false };
  openPanels.set(work.id, open);
  panel.onDidDispose(() => {
    open.disposed = true;
    openPanels.delete(work.id);
  });
  panel.webview.html = buildSpeakerListPanelHtml(createNonce(), panel.webview.cspSource);
  listenForFocusWithoutPointer(panel.webview, SOURCE);
  // 隠れている間に、原稿や朗読の側の記録が変わっていることがある
  let shown = panel.visible;
  panel.onDidChangeViewState(() => {
    const came = panel.visible && !shown;
    shown = panel.visible;
    if (came) void inTurn(open, work, () => refresh(open, work));
  });
  panel.webview.onDidReceiveMessage(async (raw: unknown) => {
    const message = parseSpeakerListMessage(raw);
    if (message) await handle(open, work, deps, message);
  });
}

async function handle(open: OpenPanel, work: WorkEntry, deps: SpeakerListPanelDeps, message: SpeakerListMessage): Promise<void> {
  if (message.type === "ready") return inTurn(open, work, () => refresh(open, work));
  if (message.type === "run") return run(open, work, deps);
  const section = open.sections[message.section];
  const at = section?.rows[message.row];
  const row = at === undefined ? undefined : section.file.rows[at];
  const dialogue = at === undefined ? undefined : section.file.dialogues[at];
  if (!section || !row || !dialogue) return;
  if (message.type === "open") {
    await revealTextLocation(section.file.filePath, row.line, deps.revealInManuscript, SOURCE, work);
    return;
  }
  let answer: SpeakerAnswer | undefined;
  if (message.type === "set") {
    const person = open.people.find((one) => one.id === message.speakerId);
    if (person) answer = { speakerId: person.id, speakerName: person.name };
  } else answer = await pickSpeaker(open, section, row);
  if (!answer) return;
  const chosen = answer;
  await inTurn(open, work, () => write(open, work, section.file, dialogue, chosen));
}

/** 人物を選ぶ窓。その話でよく話している人を先に並べる */
async function pickSpeaker(open: OpenPanel, section: OpenPanel["sections"][number], row: SpeakerRow): Promise<SpeakerAnswer | undefined> {
  const counts = new Map<string, number>();
  for (const at of section.rows) {
    const id = section.file.rows[at].speakerId;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const people = [...open.people].sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0));
  const items: Array<vscode.QuickPickItem & { answer?: SpeakerAnswer }> = [
    ...people.map((person) => ({
      label: person.name,
      description: person.id === row.speakerId ? "いまの話者" : undefined,
      answer: { speakerId: person.id, speakerName: person.name },
    })),
    { label: "不明のままにする", answer: { speakerId: null, speakerName: null } },
  ];
  const picked: vscode.QuickPickItem & { answer?: SpeakerAnswer } | undefined = await showQuickPickKeepingFocus([...items, cancelItem()], { title: `話者を選ぶ：${row.quote}`, placeHolder: "登場人物の名前で探す" });
  return picked?.answer;
}

/** 1つの台詞の話者を書く。待っている間に原稿が変わっていたら、別の台詞に付けずに読み直す */
async function write(open: OpenPanel, work: WorkEntry, file: ListedFile, dialogue: CastDialogue, answer: SpeakerAnswer): Promise<void> {
  const text = await readEpisodeText(file.filePath);
  const dialogues = castDialogues(text, open.markers);
  const same = (list: readonly CastDialogue[]): number => list.filter((one) => one.quote === dialogue.quote).length;
  const target = dialogues.find((one) => castEntryKey(one) === castEntryKey(dialogue));
  // 同じ字の台詞の数が変わっていれば、何番目かの指す先がずれている
  if (!target || same(dialogues) !== same(file.dialogues)) {
    await refresh(open, work, "原稿が変わっていたため、読み直しました。話者は変えていません。もう一度選んでください。");
    return;
  }
  for (let attempt = 0; ; attempt++) {
    const loaded = await loadVoiceCast(work, file.filePath);
    const entries = editSpeaker(loaded.file.entries, dialogues, target, answer);
    try {
      await saveVoiceCast(work, file.filePath, { ...loaded.file, entries }, loaded.hash);
    } catch (error) {
      // 推定がちょうど同じ話を書いたとき。読み直せば、どちらも残る
      if (error instanceof VoiceCastChangedError && attempt === 0) continue;
      throw error;
    }
    break;
  }
  if (!open.files.includes(file)) return refresh(open, work);
  const at = file.dialogues.indexOf(dialogue);
  file.rows[at] = { ...file.rows[at], ...answer, state: "author" };
  const section = open.sections.findIndex((one) => one.file === file && one.rows.includes(at));
  post(open, { type: "row", section, row: open.sections[section].rows.indexOf(at), value: file.rows[at] });
}

/** 全部の話の推定。終わるまで長いので、選び直しの順番（`turn`）には並ばせない */
async function run(open: OpenPanel, work: WorkEntry, deps: SpeakerListPanelDeps): Promise<void> {
  if (open.running) return;
  open.running = true;
  post(open, { type: "running", on: true });
  try {
    await assignSpeakersToEpisodes(work, deps.registry);
  } catch (error) {
    stoppedBy(open, work, error);
  } finally {
    open.running = false;
    post(open, { type: "running", on: false });
  }
  await inTurn(open, work, () => refresh(open, work));
}

function inTurn(open: OpenPanel, work: WorkEntry, act: () => Promise<void>): Promise<void> {
  open.turn = open.turn.then(act).catch((error: unknown) => stoppedBy(open, work, error));
  return open.turn;
}

function stoppedBy(open: OpenPanel, work: WorkEntry, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  useLogFile(work.folderPath);
  logFailure(SOURCE, { 詳細: detail });
  void vscode.window.showWarningMessage(`${SOURCE}：途中で止まりました。${detail}`);
}

function post(open: OpenPanel, message: object): void {
  if (!open.disposed) void open.panel.webview.postMessage(message);
}

/** 台詞の番号を、推定と原稿の画面（改行は LF）に揃える */
async function readEpisodeText(filePath: string): Promise<string> {
  const content = await readTextFile(filePath);
  if (content.hasConflictMarkers) throw new Error(`${path.basename(filePath)} に競合の印が残っています`);
  return content.text.replace(/\r\n?/g, "\n");
}

async function refresh(open: OpenPanel, work: WorkEntry, note = ""): Promise<void> {
  if (open.disposed) return;
  const markers = await readMemoMarkers(work);
  const people = (await loadPeople(work)).map(toCastPerson);
  const scan = await scanWork(work, { announce: true });
  const format = await readWorkFormat(work);
  const files: ListedFile[] = [];
  const sections: OpenPanel["sections"] = [];
  const unread: string[] = [];
  for (const episode of scan.episodes) {
    try {
      const text = await readEpisodeText(episode.filePath);
      const dialogues = castDialogues(text, markers);
      if (dialogues.length === 0) continue;
      const { entries } = (await loadVoiceCast(work, episode.filePath)).file;
      const file: ListedFile = { filePath: episode.filePath, dialogues, rows: speakerRows(text, dialogues, entries, people, markers) };
      files.push(file);
      const starts = collectedEpisodeStarts(text);
      const inside = starts.length > 0 ? parseCollectedFile(text) ?? [] : [];
      for (const one of speakerSections(file.rows, starts)) {
        const at = inside[one.episode];
        sections.push({ label: at ? collectedEpisodeLabel(at, format) : formatChapterLabel(episode), file, rows: one.rows });
      }
    } catch (error) {
      unread.push(`${path.basename(episode.filePath)}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  Object.assign(open, { files, sections, people, markers });
  post(open, {
    type: "list",
    sections: sections.map(({ label, file, rows }) => ({ label, rows: rows.map((at) => file.rows[at]) })),
    note: [note, unread.length > 0 ? `読み込めなかった話があります。\n${unread.join("\n")}` : ""].filter(Boolean).join("\n"),
  });
}

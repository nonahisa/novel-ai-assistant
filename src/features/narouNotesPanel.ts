// ログの書き先：呼ぶ側が向ける（投稿キットが作品のログへ向けてから呼ぶ）
import * as vscode from "vscode";
import { logFailure } from "../core/logger";
import { POSTING_NOTE_MAX_CHARS } from "../core/postingEnvelope";
import { createNonce } from "../core/webviewNonce";
import type { PostingEpisodeTarget } from "../models/posting";
import { buildNarouNotesPanelHtml } from "../views/narouNotesPanelHtml";
import { answerFront, isInFront } from "../views/frontFocus";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { wideViewColumn } from "./editorColumn";
import { writeNarouNotes, type NarouNotes } from "./postingPublishMemory";

interface OpenPanel {
  panel: vscode.WebviewPanel;
  closed: Promise<NarouNotes>;
}

/** 同じ話の画面を2つ出さない（両方で打つと、後から保存したほうだけが残る） */
const openPanels = new Map<string, OpenPanel>();

/**
 * なろうの前書き・後書きを打つ画面を出し、**閉じるまで待つ**（設計書6.79.10）。
 *
 * 打つたびに下書きを保管庫へ入れる。閉じたタブには「保存しますか」を出せないため。
 *
 * @returns 閉じたときの字（保存できなかった回も、この投稿のあいだは使えるように返す）
 */
export function editNarouNotes(input: {
  workId: string;
  target: PostingEpisodeTarget;
  label: string;
  notes: NarouNotes;
}): Promise<NarouNotes> {
  const key = JSON.stringify([input.workId, input.target]);
  const existing = openPanels.get(key);
  if (existing) {
    existing.panel.reveal();
    return existing.closed;
  }

  const panel = vscode.window.createWebviewPanel(
    "novelai.narouNotes",
    `前書き・後書き: ${input.label}`,
    wideViewColumn(),
    { enableScripts: true, retainContextWhenHidden: true }
  );
  let latest = input.notes;
  let unsaved: NarouNotes | undefined;
  let failed = false;
  let disposed = false;
  let saving: Promise<void> = Promise.resolve();
  const post = (message: object): void => {
    if (!disposed) void panel.webview.postMessage(message);
  };
  // 順に1つずつ書く。待っている間に打った分は、最後の字だけを書けば足りる
  const save = (): void => {
    saving = saving.then(async () => {
      if (!unsaved) return;
      const next = unsaved;
      unsaved = undefined;
      try {
        await writeNarouNotes(input.workId, input.target, next);
        failed = false;
      } catch (error) {
        failed = true;
        logFailure("前書き・後書きの下書きの保存", {
          話: input.label,
          内容: error instanceof Error ? error.message : String(error),
        });
      }
      post({ type: "saved", ok: !failed });
    });
  };

  const closed = new Promise<NarouNotes>((resolve) => {
    panel.onDidDispose(() => {
      disposed = true;
      openPanels.delete(key);
      void saving.then(() => {
        if (failed) {
          void vscode.window.showWarningMessage(
            "前書き・後書きの下書きを保存できませんでした。この投稿の案内を終えると、入力した文字は残りません。"
          );
        }
        resolve(latest);
      });
    });
  });
  openPanels.set(key, { panel, closed });

  panel.webview.html = buildNarouNotesPanelHtml(createNonce(), panel.webview.cspSource, POSTING_NOTE_MAX_CHARS);
  listenForFocusWithoutPointer(panel.webview, "前書き・後書きの画面");
  // 前に出ているかを画面へ知らせる（裏にいる間は、前書きの欄へ焦点を入れない）
  panel.onDidChangeViewState(() => post({ type: "front", on: isInFront(panel) }));
  panel.webview.onDidReceiveMessage((raw: unknown) => {
    const message = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    if (message.type === "ready") post({ type: "fill", ...latest });
    if (message.type === "askFront") answerFront(panel, message, post, "前書き・後書きの画面");
    if (message.type === "close") panel.dispose();
    if (message.type === "notes" && typeof message.preface === "string" && typeof message.postscript === "string") {
      latest = { preface: message.preface, postscript: message.postscript };
      unsaved = latest;
      save();
    }
  });
  return closed;
}

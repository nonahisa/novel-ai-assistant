import * as vscode from "vscode";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import type { EpisodeExtractRequest } from "./extractThisEpisode";
import { openManuscriptCaret } from "./manuscriptEditor";
import { activeManuscriptTabUri, activeTabFileUri } from "./manuscriptTab";
import type { EpisodeFile, WorkEntry } from "../models/types";

/** 話を指して呼ぶ形。作品一覧の話の節点（`EpisodeNode`）もこの形に合う */
export interface EpisodeExtractPick {
  work?: WorkEntry;
  episode?: Pick<EpisodeFile, "filePath">;
}

/**
 * どの話かを決める。指された話があればその話、無ければ前に出ている原稿。
 *
 * 行は、呼び手が言ったものを優先し、無ければ**同じ原稿が前に出ているときだけ**カーソルの行を使う。
 * どちらも無ければ行なしで返す（合本なら、送らずに理由を言って止まる）。
 */
export function episodeRequestFor(
  pickedPath: string | undefined,
  line: number | undefined,
  front: EpisodeExtractRequest | undefined
): EpisodeExtractRequest | undefined {
  if (pickedPath === undefined) return front;
  const frontLine =
    front && path.isSamePath(front.filePath, pickedPath) ? front.line : undefined;
  return { filePath: pickedPath, line: line ?? frontLine };
}

/** 最後のカーソルが、その原稿のものなら行を返す（相談の画面が前にあるとき用） */
export function lastCaretLineIn(filePath: string): number | undefined {
  const caret = openManuscriptCaret();
  return caret && path.isSamePath(fromUri(caret.document.uri), filePath) ? caret.line : undefined;
}

/**
 * 前に出ているタブの原稿と、カーソルの行（「設定一括抽出（この話）」。設計書6.17.2）。
 *
 * 原稿エディターでも素のエディターでも同じ答えを返す。**前に出ているタブだけを見る**——
 * `activeTextEditor` は、原稿エディターを前にしていても別の列の素のエディターを
 * 返すことがあり、見ている原稿と違う話を AI へ送りかねない。
 *
 * **行は、そのファイルのものと確かめられたときだけ付ける。** 原稿エディターの
 * カーソルの控え（`lastCaret`）は作品をまたいで1つなので、前に開いていた別の原稿の
 * 行が残っている。合本でその行を使うと、違う話を選ぶ。
 */
export function frontEpisodeRequest(): EpisodeExtractRequest | undefined {
  const uri = activeTabFileUri();
  if (!uri) return undefined;
  const filePath = fromUri(uri);
  return { filePath, line: caretLineOf(filePath) };
}

function caretLineOf(filePath: string): number | undefined {
  // WebView の画面（原稿エディター・VS Code の Markdown の画面）が前なら、素のエディターの行は見ない
  if (activeManuscriptTabUri()) return lastCaretLineIn(filePath);
  const editor = vscode.window.activeTextEditor;
  return editor && path.isSamePath(fromUri(editor.document.uri), filePath)
    ? editor.selection.active.line + 1
    : undefined;
}

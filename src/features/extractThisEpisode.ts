import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import type { CharacterStore } from "../core/characterStore";
import { pickEpisodeSource, type EpisodeBodySource } from "../core/episodeChunks";
import { readExtractedIndex, writeExtractedIndex } from "../core/extractedIndexStore";
import { hasUnsavedEdits } from "../core/documentDirty";
import { logFailure, useLogFile } from "../core/logger";
import {
  overlayPendingUpdates,
  restorePendingIdentity,
  type PendingMergeBase,
} from "../core/pendingMergeBase";
import { PendingUpdateStore } from "../core/pendingUpdates";
import { scanWork } from "../core/scanner";
import { hasConflictMarkers } from "../core/textDecode";
import { readTextFile } from "../core/textFile";
import { toRelative } from "./extractionFreshness";

/**
 * 「この話だけの抽出」にだけ要る部品（作者の頼み 2026-12-23。設計書6.17.2）。
 *
 * **抽出の道は1本のまま**（`extractCharacters`）。ここが持つのは、作品全体のときには
 * 要らなかった3つだけである。
 *
 * - どの話かを決める（決められなければ、送らずに理由を言う）
 * - 承認待ちの更新案の上に重ねる（1話ぶんの結果で、ほかの話の分を消さない）
 * - 「全話を取り込んだ」と記録しない
 */

/** この話だけの抽出の呼び名。確認・知らせ・保存の断りに入れる */
export const EPISODE_EXTRACT_LABEL = "設定資料の抽出（この話）";

/** 話が見つからないとき。原稿エディターの［校正］などと同じ言い方に揃える */
export const EPISODE_NOT_FOUND_MESSAGE =
  "開いている原稿が、登録した作品の話として見つかりませんでした。" +
  "作品一覧から話を開いてから、もう一度実行してください。";

/** 話の指し方。合本（1ファイルに全話）では、カーソルの行でどの話かを決める */
export interface EpisodeExtractRequest {
  filePath: string;
  /** カーソルの行（1始まり。ファイル全体での行）。合本でなければ見ない */
  line?: number;
}

/** 決まった話 */
export interface EpisodeExtractTarget {
  filePath: string;
  fileName: string;
  source: EpisodeBodySource;
  /** 読んだファイルの中身。「取り込んだ話」の記録に使う */
  text: string;
  /** 「第3話」。話数の無い話はファイル名 */
  label: string;
}

/**
 * どの話かを決める。決められなければ、理由を画面に出して undefined を返す。
 *
 * **AI の設定を確かめるより先に呼ぶ。** 話を開いていないだけなのに、AI への接続の
 * 失敗を先に見せても作者は直しようがない。
 *
 * @param options.unsaved 未保存の字も見るか。**確認の窓で保存する回の1度目だけ立てる**
 *   ——［実行］で保存してから読み直すので、ディスクの古い行で数えると、確認に出した話と
 *   実際に送る話がずれる（合本の前のほうへ書き足して、まだ保存していないとき）
 */
export async function resolveEpisodeTarget(
  work: WorkEntry,
  request: EpisodeExtractRequest,
  options: { unsaved: boolean }
): Promise<EpisodeExtractTarget | undefined> {
  const scan = await scanWork(work);
  const episode = scan.episodes.find((entry) =>
    path.isSamePath(entry.filePath, request.filePath)
  );
  if (!episode) {
    void vscode.window.showWarningMessage(EPISODE_NOT_FOUND_MESSAGE);
    return undefined;
  }

  let text: string;
  try {
    const file = await readTextFile(episode.filePath);
    const typed = options.unsaved ? unsavedTextOf(episode.filePath) : undefined;
    text = typed ?? file.text;
    // 競合を直してまだ保存していないなら、［実行］の保存で直る。打った字のほうを見る
    if (typed === undefined ? file.hasConflictMarkers : hasConflictMarkers(typed)) {
      void vscode.window.showWarningMessage(
        `「${episode.fileName}」は、どちらの文を残すか決まっていないため、${EPISODE_EXTRACT_LABEL}を止めました。` +
          "残す文を選んでから、もう一度実行してください。"
      );
      return undefined;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure(`${EPISODE_EXTRACT_LABEL}：原稿を読めなかった`, {
      ファイル: episode.fileName,
      内容: message,
    });
    void vscode.window.showErrorMessage(
      `「${episode.fileName}」を読み込めなかったため、${EPISODE_EXTRACT_LABEL}を止めました。${message}`
    );
    return undefined;
  }

  const pick = pickEpisodeSource(episode.filePath, text, episode, request.line);
  if (pick.kind === "needsLine") {
    void vscode.window.showWarningMessage(
      `「${episode.fileName}」には何話も入っていて、どの話を抽出するかを決められませんでした。` +
        "抽出する話の本文にカーソルを置いてから、もう一度実行してください。"
    );
    return undefined;
  }
  if (pick.kind === "empty") {
    warnNoBody(pick.chapter === null ? episode.fileName : `第${pick.chapter}話`);
    return undefined;
  }
  return {
    filePath: episode.filePath,
    fileName: episode.fileName,
    source: pick.source,
    text,
    label: labelOf(pick.source, episode.fileName, pick.insideNumber),
  };
}

function labelOf(
  source: EpisodeBodySource,
  fileName: string,
  insideNumber: number | undefined
): string {
  const { chapterStart: start, chapterEnd: end } = source;
  if (start !== null) {
    return end !== null && end !== start ? `第${start}〜${end}話` : `第${start}話`;
  }
  // 合本の中の「プロローグ」など。何番目かを言わないと、どれを読むのか分からない
  return insideNumber === undefined ? fileName : `${fileName} の${insideNumber}番目の話`;
}

/** 送る本文が無かったとき（空の話・覚え書きの行だけの話） */
export function warnNoBody(label: string): void {
  void vscode.window.showWarningMessage(
    `「${label}」には抽出できる本文がありません。`
  );
}

function unsavedTextOf(filePath: string): string | undefined {
  const document = vscode.workspace.textDocuments.find(
    (entry) => path.isSamePath(path.fromUri(entry.uri), filePath) && hasUnsavedEdits(entry)
  );
  return document?.getText();
}

/** 人物を合わせる相手。いまの台帳に、承認待ちの更新案を重ねたもの */
export interface EpisodeMergeBase extends PendingMergeBase {
  /** 読めない更新案のある人物の id。**この人物の案は積まない**（壊れたファイルを上書きしない） */
  unreadable: ReadonlySet<string>;
}

/**
 * 合わせる相手を、**AI の答えがそろったあとに**読み直して作る。
 *
 * 待っているあいだに作者が承認すると、台帳は新しくなり、更新案は片づいている。
 * 始めに読んだ台帳のまま合わせると、承認した分の無い案ができ、それを承認した瞬間に
 * 古い台帳へ戻る。作品全体の抽出は全話を通し直すので、ここまで大きくは戻らない。
 *
 * 読めない人物設定があれば例外を投げる（呼ぶ側が、保存せずに止めて理由を出す）。
 */
export async function loadEpisodeMergeBase(
  work: WorkEntry,
  store: CharacterStore
): Promise<EpisodeMergeBase> {
  const ledger = await store.loadAll();
  if (ledger.errors.length > 0) {
    const files = ledger.errors.map((entry) => path.basename(entry.file)).join("」「");
    throw new Error(`人物設定「${files}」を読み込めませんでした。`);
  }
  const pending = await new PendingUpdateStore(work).loadAll();
  return {
    ...overlayPendingUpdates(ledger.characters, pending.updates),
    unreadable: new Set(pending.errors.map((entry) => entry.file.replace(/\.json$/u, ""))),
  };
}

/**
 * 既にいる人物の変更を承認待ちへ積む。先の案の出どころと理由は引き継ぐ。
 *
 * @returns 積めなかった人物の名前（読めない更新案があったもの）
 */
export async function stageEpisodeUpdates(
  work: WorkEntry,
  updated: readonly Character[],
  base: EpisodeMergeBase
): Promise<{ staged: number; held: string[] }> {
  const store = new PendingUpdateStore(work);
  const held: string[] = [];
  let staged = 0;
  for (const character of updated) {
    if (base.unreadable.has(character.id)) {
      held.push(character.name);
      continue;
    }
    const previous = base.overlaid.get(character.id);
    await store.stage([restorePendingIdentity(character, previous)], {
      source: previous?.source,
      reason: previous?.reason,
    });
    staged += 1;
  }
  return { staged, held };
}

/**
 * 「取り込んだ話」の記録（設計書6.21.3）を、この話の分だけ直す。
 *
 * - **一度も作品全体を抽出していなければ、記録を作らない。** 記録ができた時点で
 *   「残り N 話を抽出しませんか」の申し出が始まる。1話だけ試した作者への催促になる
 * - **合本では書かない。** 記録はファイルごとなので、1話の分で書くと残りの話まで
 *   取り込んだことになる
 */
export async function recordEpisodeExtracted(
  work: WorkEntry,
  target: EpisodeExtractTarget
): Promise<void> {
  if (target.source.insideCollected) return;
  const index = await readExtractedIndex(work);
  if (!index || Object.keys(index.files).length === 0) return;
  await writeExtractedIndex(work, [
    { relativePath: toRelative(work, target.filePath), text: target.text },
  ]);
}

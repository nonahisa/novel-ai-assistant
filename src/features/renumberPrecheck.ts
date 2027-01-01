import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import { BookStore } from "../core/bookStore";
import { ChapterStore } from "../core/chapterStore";
import { CharacterStore } from "../core/characterStore";
import { messageOf } from "../core/errorMessage";
import { createForeshadowStore } from "../core/foreshadowStore";
import { logFailure, useLogFile } from "../core/logger";
import { PendingUpdateStore } from "../core/pendingUpdates";
import { PostingStore } from "../core/postingStore";
import { SynopsisStore } from "../core/synopsisStore";
import { TimelineStore } from "../core/timelineStore";
import { bookEditorHasUnsaved } from "./episodeLedgers";
import { episodePlotsDirOf, listEpisodePlotChapters } from "./episodePlotNav";

/**
 * 話数の付け替えを始めてよいか。読めない資料があれば、始めない理由を返す（2026-12-24）。
 *
 * **始めてからでは直せない。** 読めなかった資料だけ古い話数のまま残り、あとから見ても、ずれた話数と
 * 作者が書いた話数は見分けられない。読むだけで、何も書かない。追従する台帳（`episodeLedgers.ts` の `followEpisodeLedgers`）と
 * 同じ並びで見る——台帳を足したら、ここにも足す。
 *
 * @param notDone 済んでいないこと（「話を挿入していません」）
 */
export async function renumberBlockedByLedgers(
  work: WorkEntry,
  notDone: string
): Promise<string | undefined> {
  useLogFile(work.folderPath);
  // 画面の中の挿絵・ページ位置は古い話を指したままになり、あとから保存すると別の話に付く（未保存の本文と同じ扱い）
  if (bookEditorHasUnsaved(work)) {
    return `${notDone}。EPUBエディターに保存していない変更があるためです。EPUBエディターで保存してから、もう一度お試しください。`;
  }
  const unreadable: string[] = [];
  const check = async (
    label: string,
    read: () => Promise<unknown>
  ): Promise<void> => {
    try {
      const loaded = await read();
      const errors = (loaded as { errors?: readonly { file: string; message: string }[] } | undefined)?.errors;
      for (const entry of errors ?? []) {
        logFailure("話数の付け替えの前の確かめ", { 資料: entry.file, 内容: entry.message });
        unreadable.push(`${label}「${paths.basename(entry.file)}」`);
      }
    } catch (error) {
      logFailure("話数の付け替えの前の確かめ", { 資料: label, 内容: messageOf(error) });
      unreadable.push(label);
    }
  };
  await check("章立て", () => new ChapterStore(work).load());
  await check("本の設計図", () => new BookStore(work).load());
  await check("人物", () => new CharacterStore(work).loadAll());
  await check("能力", () => createAbilityStore(work).loadAll());
  await check("場所", () => createLocationStore(work).loadAll());
  await check("組織", () => createOrganizationStore(work).loadAll());
  await check("世界観", () => createWorldStore(work).loadAll());
  await check("伏線", () => createForeshadowStore(work).loadAll());
  await check("各話あらすじ", () => new SynopsisStore(work).load());
  await check("年表", () => new TimelineStore(work).load());
  await check("承認待ちの人物の更新", () => new PendingUpdateStore(work).loadAll());
  await check("投稿の記録", () => new PostingStore(work).load());
  await check("単話プロット", async () => listEpisodePlotChapters(await episodePlotsDirOf(work)));
  if (unreadable.length === 0) return undefined;
  const listed = unreadable.slice(0, 5).join("、") + (unreadable.length > 5 ? ` ほか${unreadable.length - 5}件` : "");
  return (
    `${notDone}。次の資料を読み込めず、そこだけ古い話数のまま残るためです：${listed}。` +
    "中身が破損していれば直してから、ほかのソフトが使っているだけなら少し待ってから、もう一度お試しください。"
  );
}

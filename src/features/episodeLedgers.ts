import type { WorkEntry } from "../models/types";
import { followPublishMemory } from "./postingPublishMemory";
import { ChapterStore, ChapterStoreError } from "../core/chapterStore";
import { BookStore, BookStoreError, episodePathFor } from "../core/bookStore";
import { CharacterStore, CharacterStoreError } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import { SettingsStore, SettingsStoreError, type StorableRecord } from "../core/settingsStore";
import { createForeshadowStore } from "../core/foreshadowStore";
import { SynopsisStore } from "../core/synopsisStore";
import { TypoDismissedHistory } from "../core/typoIssueHistory";
import { TimelineStore } from "../core/timelineStore";
import { PendingUpdateStore } from "../core/pendingUpdates";
import { followPendingLedgerProposals } from "../core/ledgerProposalFollow";
import type { RecordConflict } from "../models/jsonValidation";
import {
  episodeNumberMoves,
  relativeMoves,
  renamedFileNamesByNumber,
  renameUnnumberedSynopses,
  renumberBookPositions,
  renumberCharacter,
  renumberChapterSet,
  renumberForeshadow,
  renumberPostingPosts,
  renumberSettingsRecord,
  renumberSynopses,
  renumberTimelineEpisodes,
  type EpisodeRename,
  type EpisodeShift,
} from "../core/episodeRenumber";
import { PostingStore, PostingStoreError } from "../core/postingStore";
import type { RecordLoadError } from "../core/recordLoadError";
import { normalizeEpisodePath } from "../models/chapter";
import { logFailure, useLogFile } from "../core/logger";
import * as paths from "../core/paths";
import {
  moveReadingDictionary,
  readingDictionaryExists,
  setAsideReadingDictionary,
} from "../core/readingDictionaryStore";
import { moveVoiceCast, setAsideVoiceCast, voiceCastExists } from "../core/voiceCastStore";

/**
 * 話数を指している台帳を、付け替えと同じ操作の中で追従させる（設計書6.67.3）。
 *
 * **原稿の付け替え（呼び出し側で既に済んでいる）は巻き戻さない。** ここで
 * 1つの台帳が失敗しても、原因をこの台帳ぶんだけ `failures` に積んで
 * 次の台帳へ進む——1つの台帳の不調で、ほかの台帳への追従まで諦める
 * 理由が無い。
 *
 * 洗い出した台帳（実装時に全台帳を検索して確かめた）：
 *   - パスで指すもの：章立て（`ChapterStore`）、本の設計図の挿絵・
 *     ページ分割（`BookStore`）、年表の話の指し先（`TimelineStore`）、
 *     投稿状態（`PostingStore`。設計書6.68.2）
 *   - 話数の数字で指すもの：登場人物（`CharacterStore`）、能力・場所・
 *     組織・世界観（`SettingsStore` 系）、伏線（`foreshadowStore`）、
 *     各話あらすじ（`SynopsisStore`）、保留中の人物更新案
 *     （`PendingUpdateStore`。作者の承認前の下書きだが、承認後に古い話数の
 *     まま反映されると人物の記録が狂うため対象に含めた）
 *   - あとで採る物：外部AIの案（章・伏線。`ledgerProposalFollow.ts`）、保存せずに閉じた
 *     EPUBエディターの控え（`BookStore.followStashedDraft`）。開いている画面は `setOpenBookEditor`
 *
 * **追従しないと判断したもの**（設計書6.67.3の「追従しないもの」に加えて
 * 確かめたもの）：
 *   - 提案（`proposalStore.ts`）・編集履歴（`editHistory.ts`）・校閲ロック
 *     （`fileLockStore.ts`）・校正の結果（`findingStore.ts`・`verdictStore.ts`）：**追記専用で複数環境から同期される特殊な台帳**。
 *     話数の付け替えのついでに書き換えると、同期の「追記だけ」という
 *     前提を崩し、他環境からの取り込みと衝突しうる。触るなら別途の設計判断が要る
 *   - シーンメモ（`sceneMemo.ts`）：台帳を持たず、原稿の中に書き込まれた
 *     コメント行を都度読み取るだけ。ファイル名の付け替えに自動でついてくる
 *   - 追加項目の定義（`customFieldStore.ts`）：項目の名前や型を持つだけで、
 *     話数を持つ値そのものは各レコードの `customFields` に入り、
 *     構造化されていないため機械的に追従できない
 */
export interface LedgerFollowSummary {
  chapters: number;
  /** 開始の話が消えたので、次の話へ移した章（「第二章」→「第3話」） */
  chapterStartMoves: Array<{ name: string; toLabel: string }>;
  /** 中身が空になったので外した章の名前 */
  chapterDrops: string[];
  bookPositions: number;
  bookOrphaned: number;
  /** 保存せずに閉じたEPUBエディターの控えの、挿絵・ページ位置 */
  bookDraftPositions: number;
  characters: number;
  abilities: number;
  locations: number;
  organizations: number;
  world: number;
  foreshadows: number;
  synopses: number;
  synopsesOrphaned: number;
  timeline: number;
  pendingCharacterUpdates: number;
  /** 外部AIが置いた、まだ採っていない案（章・伏線） */
  ledgerProposals: number;
  /** 指し先を付け替えた投稿の記録（設計書6.68.2） */
  posting: number;
  /** 消えた話を指していたので外した投稿の記録。**黙って外さない**ために数える */
  postingDropped: number;
  /**
   * 話数をずらした単話プロット（作者の裁定、2026-09-23）。数えるのは
   * `followEpisodePlots`（`episodePlotFiles.ts`）で、台帳の追従とは別に呼ぶ
   * ——予定の話の扱いに、付け替えの計画（基準の話数・最後まで済んだか）が要る
   */
  episodePlots: number;
  /**
   * 新しい名前へ付け替えた読みの辞書（`.aiwriter/readings/`）。話の名前だけを変えたとき
   * だけ数える（辞書は話の相対パスを名前にして置くので、話数に関わらず外れる。設計書6.68.2）
   */
  readingDictionaries: number;
  /**
   * 消えた話の読みの辞書（消さずに残した）。あらすじの `synopsesOrphaned` と同じく、
   * **黙って残さない**ために数える
   */
  readingDictionariesOrphaned: number;
  /** 新しい名前へ付け替えた、台詞の話者と感情の記録（`.aiwriter/voiceCast/`。設計書6.42.3） */
  voiceCasts: number;
  /** 消えた話の、台詞の話者と感情の記録（消さずに残した） */
  voiceCastsOrphaned: number;
  /** 台帳ごとの失敗。「台帳名：理由」の形。原稿の付け替えは失敗しても戻さない */
  failures: string[];
}

export function emptyLedgerFollowSummary(): LedgerFollowSummary {
  return {
    chapters: 0,
    chapterStartMoves: [],
    chapterDrops: [],
    bookPositions: 0,
    bookOrphaned: 0,
    bookDraftPositions: 0,
    characters: 0,
    abilities: 0,
    locations: 0,
    organizations: 0,
    world: 0,
    foreshadows: 0,
    synopses: 0,
    synopsesOrphaned: 0,
    timeline: 0,
    pendingCharacterUpdates: 0,
    ledgerProposals: 0,
    posting: 0,
    postingDropped: 0,
    episodePlots: 0,
    readingDictionaries: 0,
    readingDictionariesOrphaned: 0,
    voiceCasts: 0,
    voiceCastsOrphaned: 0,
    failures: [],
  };
}

/** 削除された話。削除の追従にだけ渡す（挿入では渡さない） */
export interface RemovedEpisode {
  /** 消えた話の絶対パス（本の設計図の孤児検出・章立ての付け替えに使う） */
  filePath: string;
  /** 消えた話の話数。台帳からはこの番号だけを落とす */
  number: number;
  /**
   * 消えた話の**次の話**（付け替えが済んだあとの姿）。後ろに話が無ければ
   * undefined。開始の話を消された章を、どこへ移すかに使う（6.67.3）。
   */
  next?: { filePath: string; number: number | null };
}

/**
 * 読めなかった資料を「追従できなかったもの」に数える。始める前の確かめ（`renumberPrecheck.ts`）のあとに
 * 読めなくなった分で、ここへ来るのはまれだが、黙って飛ばすと「付け替えました」とだけ言う
 */
function noteLoadErrors(
  label: string,
  errors: readonly Pick<RecordLoadError, "file" | "message">[],
  summary: LedgerFollowSummary
): void {
  for (const entry of errors) {
    logFailure(`${label}の話数の追従`, { 資料: entry.file, 内容: entry.message });
    summary.failures.push(`${label}「${paths.basename(entry.file)}」：読み込めないため、話数は古いままです`);
  }
}

/**
 * 台帳を、**実際に動いた話の対応表**で追従させる。
 *
 * `done` は済んだ付け替えだけなので、途中で止まった付け替えや、動かせ
 * なかった話（合本・名前の読めない話）は対応表に入らない——入らない話数は
 * 台帳でも動かさない。**算術（pivot 以降を ±1）に戻さないこと。**
 */
export async function followEpisodeLedgers(
  work: WorkEntry,
  done: readonly EpisodeRename[],
  removed?: RemovedEpisode
): Promise<LedgerFollowSummary> {
  // **この先の記録は、その作品のログファイルへ残す**（0.43.3 と同じ）。
  // 失敗をまとめる `messageOf` は作品を受け取らないので、入口で向ける
  useLogFile(work.folderPath);
  const summary = emptyLedgerFollowSummary();
  const toRelative = (filePath: string) => episodePathFor(work.folderPath, filePath);
  const moves = relativeMoves(done, toRelative);
  const shift: EpisodeShift = {
    moved: episodeNumberMoves(done),
    removed: removed?.number,
  };
  const removedPaths = removed
    ? {
        path: normalizeEpisodePath(toRelative(removed.filePath)),
        nextPath: removed.next
          ? normalizeEpisodePath(toRelative(removed.next.filePath))
          : undefined,
      }
    : undefined;

  await followChapters(work, moves, removedPaths, removed?.next?.number, summary);
  await followBook(work, moves, removedPaths?.path, summary);
  await followCharacters(work, shift, summary);
  await followSettingsRecords(work, shift, summary);
  await followForeshadows(work, shift, summary);
  await followSynopses(work, shift, renamedFileNamesByNumber(done), summary);
  await followTimeline(work, moves, summary);
  await followPendingCharacterUpdates(work, shift, summary);
  await followLedgerProposals(work, moves, shift, removedPaths, summary);
  await followPosting(work, moves, removedPaths?.path, summary);
  await followPublishNotes(work, moves, removedPaths?.path, summary);
  await followRenumberedReadingDictionaries(work, done, removed, summary);
  await new TypoDismissedHistory(work).followRenames(done);
  await statsFollower?.(work, done, removed?.filePath);
  await openBookEditor?.reload(work);

  return summary;
}

/**
 * 話数の付け替えで名前が変わった話の、読みの辞書を付け替える（設計書6.68.2）。
 *
 * **`done` の順（実際に名前を変えた順）のまま動かす。** 付け替えは行き先が空いている順に
 * 並んでいるので、同じ順で動かせば辞書の行き先も必ず空いている。
 *
 * 消えた話の辞書は**消さない**。詰めた後ろの話が同じ名前に来るときだけ控えの名前へ退ける
 * （`setAsideReadingDictionary`）——そのままだと、消えた話の読みが別の話に効く。
 */
async function followRenumberedReadingDictionaries(
  work: WorkEntry,
  done: readonly EpisodeRename[],
  removed: RemovedEpisode | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  if (removed) {
    const reused = done.some(
      (item) =>
        paths.normalizeForComparison(item.toPath) === paths.normalizeForComparison(removed.filePath)
    );
    try {
      if (await voiceCastExists(work, removed.filePath)) {
        if (reused) await setAsideVoiceCast(work, removed.filePath);
        summary.voiceCastsOrphaned++;
      }
    } catch (error) {
      summary.failures.push(
        `台詞の話者と感情「${paths.basename(removed.filePath)}」：${messageOf(error, "消えた話の台詞の話者と感情の退け")}`
      );
    }
    try {
      if (await readingDictionaryExists(work, removed.filePath)) {
        if (reused) await setAsideReadingDictionary(work, removed.filePath);
        summary.readingDictionariesOrphaned++;
      }
    } catch (error) {
      summary.failures.push(
        `読みの辞書「${paths.basename(removed.filePath)}」：${messageOf(error, "消えた話の読みの辞書の退け")}`
      );
    }
  }
  await followReadingDictionaries(work, done, summary);
}

async function followChapters(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  removed: { path: string; nextPath?: string } | undefined,
  /** 次の話の、付け替え後の話数（通知の「第◯話へ移しました」に使う） */
  nextNumber: number | null | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new ChapterStore(work);
    const set = await store.load();
    const result = renumberChapterSet(set.chapters, moves, removed);
    if (result.changed === 0) return;
    await store.save({ ...set, chapters: result.chapters });
    summary.chapters = result.changed;
    // **移した先・外したことは、必ず作者へ見せる**（黙って章を動かさない）
    summary.chapterStartMoves = result.movedStarts.map((moved) => ({
      name: moved.name,
      toLabel:
        nextNumber !== null && nextNumber !== undefined
          ? `第${nextNumber}話`
          : `「${moved.toPath}」`,
    }));
    summary.chapterDrops = result.dropped;
  } catch (error) {
    summary.failures.push(`章立て：${messageOf(error, "章立ての追従")}`);
  }
}

async function followBook(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  removedRelPath: string | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    summary.bookDraftPositions = await new BookStore(work).followStashedDraft((episodePath) => {
      const key = normalizeEpisodePath(episodePath);
      return key === removedRelPath ? undefined : moves.get(key);
    });
  } catch (error) {
    summary.failures.push(`保存していないEPUBの編集：${messageOf(error, "EPUBエディターの控えの追従")}`);
  }
  try {
    const store = new BookStore(work);
    const config = await store.load();
    const result = renumberBookPositions(
      { illustrations: config.illustrations, pageBreaks: config.pageBreaks },
      moves,
      removedRelPath
    );
    if (result.changed === 0 && result.orphaned === 0) return;
    if (result.changed > 0) {
      await store.save({
        ...config,
        illustrations: result.illustrations,
        pageBreaks: result.pageBreaks,
      });
      summary.bookPositions = result.changed;
    }
    summary.bookOrphaned = result.orphaned;
  } catch (error) {
    summary.failures.push(`本の設計図：${messageOf(error, "本の設計図の追従")}`);
  }
}

/** 外部AIの案（章・伏線）。話数が動かない名前の変更では `shift` を渡さない */
async function followLedgerProposals(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  shift: EpisodeShift | undefined,
  removed: { path: string; nextPath?: string } | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  const result = await followPendingLedgerProposals(work, moves, shift, removed);
  summary.ledgerProposals = result.changed;
  for (const { file, error } of result.failures) {
    summary.failures.push(`外部AIの案「${file}」：${messageOf(error, "外部AIの案の追従")}`);
  }
}

/**
 * 開いているEPUBエディターとの口（起動のときに差し込む。`setEpisodeRenameStatsFollower` と同じ形）。
 * 画面は話の一覧を持っているので、付け替えたあとに読み直さないと、次に置く挿絵が別の話に付く
 */
export interface OpenBookEditor {
  /** その作品の画面に、保存していない変更があるか */
  hasUnsaved(work: WorkEntry): boolean;
  /** 保存していない変更が無ければ読み直す。失敗は投げない */
  reload(work: WorkEntry): Promise<void>;
}
let openBookEditor: OpenBookEditor | undefined;

export function setOpenBookEditor(editor: OpenBookEditor | undefined): void {
  openBookEditor = editor;
}

export function bookEditorHasUnsaved(work: WorkEntry): boolean {
  return openBookEditor?.hasUnsaved(work) ?? false;
}

async function followCharacters(
  work: WorkEntry,
  shift: EpisodeShift,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new CharacterStore(work);
    const { characters, errors } = await store.loadAll();
    noteLoadErrors("人物", errors, summary);
    let changed = 0;
    for (const character of characters) {
      const result = renumberCharacter(character, shift);
      if (result.changed === 0) continue;
      try {
        // **`save()` を直接呼ばない。** 既存人物は退避→新規作成で書き換える
        // 決まり（CLAUDE.md 規則2）を `saveOrUpdate` が引き受ける
        await store.saveOrUpdate(result.character);
        changed += result.changed;
      } catch (error) {
        summary.failures.push(
          `人物「${character.name}」：${messageOf(error, "人物の話数の追従")}`
        );
      }
    }
    summary.characters = changed;
  } catch (error) {
    summary.failures.push(`人物設定：${messageOf(error, "人物一覧の読み込み")}`);
  }
}

/** 話数を持つ4つの設定資料（能力・場所・組織・世界観）。同じ形で持つので1つの関数で足りる */
async function followSettingsRecords(
  work: WorkEntry,
  shift: EpisodeShift,
  summary: LedgerFollowSummary
): Promise<void> {
  await followSettingsStore(
    "能力",
    createAbilityStore(work),
    shift,
    summary,
    "abilities"
  );
  await followSettingsStore(
    "場所",
    createLocationStore(work),
    shift,
    summary,
    "locations"
  );
  await followSettingsStore(
    "組織",
    createOrganizationStore(work),
    shift,
    summary,
    "organizations"
  );
  await followSettingsStore("世界観", createWorldStore(work), shift, summary, "world");
}

interface ChapteredStorable extends StorableRecord {
  /** 失敗を伝えるときの呼び名。IDだけでは作者にどれか分からない */
  name: string;
  appearedChapters: number[];
  conflicts: RecordConflict[];
}

async function followSettingsStore<T extends ChapteredStorable>(
  label: string,
  store: SettingsStore<T>,
  shift: EpisodeShift,
  summary: LedgerFollowSummary,
  key: "abilities" | "locations" | "organizations" | "world"
): Promise<void> {
  try {
    const { records, errors } = await store.loadAll();
    noteLoadErrors(label, errors, summary);
    summary[key] = await saveEachRecord(
      records.map((record) => ({
        display: `${label}「${record.name}」`,
        result: renumberSettingsRecord(record, shift),
      })),
      (record) => store.saveAll([record]),
      `${label}の話数の追従`,
      summary
    );
  } catch (error) {
    summary.failures.push(`${label}：${messageOf(error, `${label}の話数の追従`)}`);
  }
}

async function followForeshadows(
  work: WorkEntry,
  shift: EpisodeShift,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = createForeshadowStore(work);
    const { records, errors } = await store.loadAll();
    noteLoadErrors("伏線", errors, summary);
    summary.foreshadows = await saveEachRecord(
      records.map((record) => ({
        display: `伏線「${record.label}」`,
        result: renumberForeshadow(record, shift),
      })),
      (record) => store.saveAll([record]),
      "伏線の話数の追従",
      summary
    );
  } catch (error) {
    summary.failures.push(`伏線：${messageOf(error, "伏線の話数の追従")}`);
  }
}

/**
 * 1件ずつ保存して、**書けたものだけを数える**（設計書6.67.3）。
 *
 * まとめて保存したうえで件数を後から代入すると、途中で失敗したときに
 * 「0件」になる。実際には何件か書けているので、**作者が次に何を確かめれば
 * よいのか分からなくなる**（人物の追従は元から1件ずつで、そちらに合わせた）。
 */
async function saveEachRecord<T>(
  entries: ReadonlyArray<{
    display: string;
    result: { record: T; changed: number };
  }>,
  save: (record: T) => Promise<void>,
  context: string,
  summary: LedgerFollowSummary
): Promise<number> {
  let changed = 0;
  for (const entry of entries) {
    if (entry.result.changed === 0) continue;
    try {
      await save(entry.result.record);
      changed += entry.result.changed;
    } catch (error) {
      summary.failures.push(`${entry.display}：${messageOf(error, context)}`);
    }
  }
  return changed;
}

async function followSynopses(
  work: WorkEntry,
  shift: EpisodeShift,
  /** 旧話数 → 旧・新のファイル名。**名前でなく話数から引く**（取り違え防止） */
  renamedFileNames: ReadonlyMap<
    number,
    { fromFileName: string; toFileName: string }
  >,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new SynopsisStore(work);
    const set = await store.load();
    if (set.episodes.length === 0) return;
    const result = renumberSynopses(set.episodes, shift, renamedFileNames);
    // **`changed` にはファイル名だけが変わった行も入る**（数えないと、
    // 名前を書き換えたまま保存されずに捨てられる）
    if (result.changed === 0 && result.orphaned === 0) return;
    if (result.changed > 0) {
      await store.save({ ...set, episodes: result.episodes });
    }
    summary.synopses = result.changed;
    summary.synopsesOrphaned = result.orphaned;
  } catch (error) {
    summary.failures.push(`各話あらすじ：${messageOf(error, "各話あらすじの追従")}`);
  }
}

async function followTimeline(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  summary: LedgerFollowSummary
): Promise<void> {
  if (moves.size === 0) return;
  try {
    const store = new TimelineStore(work);
    const timeline = await store.load();
    if (timeline.episodes.length === 0) return;
    const result = renumberTimelineEpisodes(timeline.episodes, moves);
    if (result.changed === 0) return;
    await store.save({ ...timeline, episodes: result.episodes });
    summary.timeline = result.changed;
  } catch (error) {
    summary.failures.push(`年表：${messageOf(error, "年表の追従")}`);
  }
}

async function followPendingCharacterUpdates(
  work: WorkEntry,
  shift: EpisodeShift,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new PendingUpdateStore(work);
    const { updates, errors } = await store.loadAll();
    noteLoadErrors("承認待ちの人物の更新", errors, summary);
    const changed = updates
      .map((update) => ({ update, result: renumberCharacter(update.character, shift) }))
      .filter((pair) => pair.result.changed > 0);
    if (changed.length === 0) return;
    // 保留ファイルは作者の原稿ではない（承認前の下書き）ので上書きしてよい。
    // `PendingUpdateStore.stage` がその前提で書く（ハッシュ照合は行わない）
    await store.stage(changed.map((pair) => pair.result.character));
    summary.pendingCharacterUpdates = changed.reduce(
      (sum, pair) => sum + pair.result.changed,
      0
    );
  } catch (error) {
    summary.failures.push(
      `保留中の人物更新案：${messageOf(error, "保留中の更新案の追従")}`
    );
  }
}

/**
 * 投稿状態の記録を付け替える（設計書6.68.2）。
 *
 * **投稿サイトへは何もしない。** 書き換えるのは手元の台帳だけである。
 */
async function followPosting(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  removedRelPath: string | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new PostingStore(work);
    const ledger = await store.load();
    const revisions = ledger.revisions ?? [];
    if (ledger.posts.length === 0 && revisions.length === 0) return;
    const result = renumberPostingPosts(ledger.posts, moves, removedRelPath);
    /*
      **修正版の出し直しの記録（6.68.7）も同じ規則で付け替える。** 投稿の記録だけ動かすと、
      詰めたあとに同じパスへ来た別の話が「出し直し済み」に見える。数は報告に足さない
      （報告の件数は「投稿の記録」の数として作者に見せている）
    */
    const revised = renumberPostingPosts(revisions, moves, removedRelPath);
    const revisionsMoved = revised.changed + revised.dropped > 0;
    if (result.changed === 0 && result.dropped === 0 && !revisionsMoved) return;
    await store.save({
      ...ledger,
      posts: result.posts,
      ...(revisions.length > 0 ? { revisions: revised.posts } : {}),
    });
    summary.posting = result.changed;
    summary.postingDropped = result.dropped;
  } catch (error) {
    summary.failures.push(`投稿状態：${messageOf(error, "投稿状態の追従")}`);
  }
}

/** なろうの前書き・後書きの下書きと、ヘルパーへ渡した公開日時を付け替える（設計書6.79.10） */
async function followPublishNotes(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  removedRelPath: string | undefined,
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    await followPublishMemory(work.id, moves, removedRelPath);
  } catch (error) {
    summary.failures.push(`前書き・後書きの下書き：${messageOf(error, "前書き・後書きの下書きの追従")}`);
  }
}

/** 話の名前だけを変えた1件（絶対パス）。話数は変わらない */
export interface EpisodeFileRename {
  fromPath: string;
  toPath: string;
}

/**
 * 話の**名前だけ**を変えたとき、パスで話を指す台帳を付け替える（設計書6.68.2。0.125.4）。
 *
 * 製品の中で名前を変える道は3つある——サブタイトルを付ける（右クリック）、
 * サブタイトル案の採用（各話あらすじのあと）、本文の .md 化。どれも話数の部分は
 * 残すので、**話数で指す台帳（人物・設定資料・伏線・各話あらすじ）は動かさない**。
 * 動かすのは相対パスで話を指す4つだけ：章立て・本の設計図・年表・投稿状態。
 *
 * **0.125.3 まではここが無く**、名前を変えた話は投稿状態の台帳から見失われ、
 * 「未投稿」に見えていた（出し直しの促し・題の貼り替えの案内・サイトの話の番号も
 * 届かない。同じ話を新しい話として二重に出すおそれ）。話数の付け替え
 * （`followEpisodeLedgers`）と同じ追従の部品を、名前だけの対応表で呼ぶ。
 *
 * **製品の外で変えた名前も、ここを通して追う**（作者の決定 2026-11-04）。拾うのは
 * `episodeRenameWatch.ts`：VS Code のエクスプローラーでの改名は `onDidRenameFiles` で
 * 訊かずに、OS・git pull での改名は次に作品を開いたときに訊いてから、ここへ渡す。
 */
export async function followEpisodeFileRenames(
  work: WorkEntry,
  renames: readonly EpisodeFileRename[]
): Promise<LedgerFollowSummary> {
  useLogFile(work.folderPath);
  const summary = emptyLedgerFollowSummary();
  if (renames.length === 0) return summary;
  const moves = new Map<string, string>();
  for (const rename of renames) {
    moves.set(
      normalizeEpisodePath(episodePathFor(work.folderPath, rename.fromPath)),
      normalizeEpisodePath(episodePathFor(work.folderPath, rename.toPath))
    );
  }
  await followChapters(work, moves, undefined, undefined, summary);
  await followBook(work, moves, undefined, summary);
  await followTimeline(work, moves, summary);
  await followLedgerProposals(work, moves, undefined, undefined, summary);
  await followPosting(work, moves, undefined, summary);
  await followPublishNotes(work, moves, undefined, summary);
  /*
    **名前で引く記録も3つある**（0.126.3 まで付いてこなかった）。話数の読めない話の
    各話あらすじ（ファイル名で引く）と、読みの辞書・台詞の話者と感情（話の相対パスを
    名前にして置く。話数に関わらず。後ろは 1.36.0 から付いてくる）。作者の書いた中身は変えず、指し先だけを付け替える
  */
  await followUnnumberedSynopses(work, renames, summary);
  await followReadingDictionaries(work, renames, summary);
  await new TypoDismissedHistory(work).followRenames(renames);
  await statsFollower?.(work, renames);
  await openBookEditor?.reload(work);
  return summary;
}

async function followUnnumberedSynopses(
  work: WorkEntry,
  renames: readonly EpisodeFileRename[],
  summary: LedgerFollowSummary
): Promise<void> {
  try {
    const store = new SynopsisStore(work);
    const set = await store.load();
    if (set.episodes.length === 0) return;
    const result = renameUnnumberedSynopses(
      set.episodes,
      renames.map((rename) => ({
        fromFileName: paths.basename(rename.fromPath),
        toFileName: paths.basename(rename.toPath),
      }))
    );
    for (const name of result.collisions) {
      summary.failures.push(
        `各話あらすじ「${name}」：新しい名前のあらすじが既にあるため、付け替えませんでした`
      );
    }
    if (result.changed === 0) return;
    // 退避→新規作成（`SynopsisStore.save`。既存ファイルは上書きできない決まり）
    await store.save({ ...set, episodes: result.episodes });
    summary.synopses += result.changed;
  } catch (error) {
    summary.failures.push(`各話あらすじ：${messageOf(error, "各話あらすじの名前の追従")}`);
  }
}

/** 話ごとに置く記録（読みの辞書・台詞の話者と感情）。1話ずつ動かし、**動かせたものだけを数える**（`saveEachRecord` と同じ考え） */
async function followReadingDictionaries(
  work: WorkEntry,
  renames: readonly EpisodeFileRename[],
  summary: LedgerFollowSummary
): Promise<void> {
  for (const rename of renames) {
    try {
      if (await moveReadingDictionary(work, rename.fromPath, rename.toPath)) {
        summary.readingDictionaries++;
      }
    } catch (error) {
      summary.failures.push(
        `読みの辞書「${paths.basename(rename.fromPath)}」：${messageOf(error, "読みの辞書の名前の追従")}`
      );
    }
    try {
      if (await moveVoiceCast(work, rename.fromPath, rename.toPath)) summary.voiceCasts++;
    } catch (error) {
      summary.failures.push(
        `台詞の話者と感情「${paths.basename(rename.fromPath)}」：${messageOf(error, "台詞の話者と感情の名前の追従")}`
      );
    }
  }
}

/**
 * 執筆量の記録の「話ごとの今日の字数」を新しい名前へ移す口（設計書6.3）。記録の書き込みは
 * `WritingProgressTracker` が1列に並べているので、ここから直に書かず、起動のときに差し込む。
 * 失敗は投げない約束（統計のせいで改名の知らせを警告にしない）
 */
export type EpisodeRenameStatsFollower = (
  work: WorkEntry,
  renames: readonly EpisodeFileRename[],
  removedPath?: string
) => Promise<void>;
let statsFollower: EpisodeRenameStatsFollower | undefined;

export function setEpisodeRenameStatsFollower(follower: EpisodeRenameStatsFollower | undefined): void {
  statsFollower = follower;
}

/**
 * 作品を受け取らない入口（本文の .md 化）のために、ファイルから作品を引く口。
 * 作品の登録簿は `extension.ts` が持つので、起動のときに差し込む
 * （`onPostingSaved` と同じ形）。差し込まれていなければ台帳を追わない。
 */
let renameWorkLookup: ((filePath: string) => WorkEntry | undefined) | undefined;

export function setEpisodeRenameWorkLookup(
  lookup: ((filePath: string) => WorkEntry | undefined) | undefined
): void {
  renameWorkLookup = lookup;
}

/**
 * 作品が分かれば `followEpisodeFileRenames` を呼ぶ。**登録した作品の外の
 * ファイルなら何もしない**（台帳が無い）。
 */
export async function followRenamedEpisodeFiles(
  renames: readonly EpisodeFileRename[],
  work?: WorkEntry
): Promise<LedgerFollowSummary | undefined> {
  if (renames.length === 0) return undefined;
  const target = work ?? renameWorkLookup?.(renames[0].fromPath);
  if (!target) return undefined;
  return followEpisodeFileRenames(target, renames);
}

/**
 * 名前を変えた知らせへ添える、台帳の付け替えの結果（黙って書き換えない）。
 *
 * **付け替えに失敗したものがあれば、それを先に書く**（失敗を含む知らせの決まり）。
 * 作者が次にすることは「その台帳を確かめる」なので、`warn` で警告の形にさせる。
 */
export function renameFollowNotice(
  done: string,
  summary: LedgerFollowSummary | undefined
): { text: string; warn: boolean } {
  if (!summary) return { text: done, warn: false };
  const followed = describeLedgerFollowSummary(summary);
  if (summary.failures.length > 0) {
    return {
      text:
        `記録の付け替えが完了していないものがあります（${summary.failures.join("　")}）。` +
        `${done}` +
        (followed ? followed : ""),
      warn: true,
    };
  }
  return { text: followed ? `${done}${followed}` : done, warn: false };
}

function messageOf(error: unknown, context: string): string {
  const message = error instanceof Error ? error.message : String(error);
  // `kind` を持つのはハッシュ照合系のエラーだけ（各話あらすじ・年表は
  // 退避→新規作成だけで種類を持たない。`core/git.ts` の3つの経路の②③に近い）
  const kind =
    error instanceof ChapterStoreError ||
    error instanceof BookStoreError ||
    error instanceof CharacterStoreError ||
    error instanceof SettingsStoreError ||
    error instanceof PostingStoreError
      ? error.kind
      : "unknown";
  logFailure(context, {
    種類: kind,
    内容: message,
  });
  return message;
}

/**
 * 追従の結果を作者の言葉にする（「章立て1件・挿絵2件・登場人物の話数14件を
 * 付け替えました」の形、設計書6.67.3）。**黙って書き換えない**ための表示。
 */
export function describeLedgerFollowSummary(summary: LedgerFollowSummary): string {
  const parts: string[] = [];
  if (summary.chapters > 0) parts.push(`章立て${summary.chapters}件`);
  if (summary.bookPositions > 0) parts.push(`挿絵・ページ位置${summary.bookPositions}件`);
  if (summary.characters > 0) parts.push(`登場人物の話数${summary.characters}件`);
  if (summary.abilities > 0) parts.push(`能力の話数${summary.abilities}件`);
  if (summary.locations > 0) parts.push(`場所の話数${summary.locations}件`);
  if (summary.organizations > 0) parts.push(`組織の話数${summary.organizations}件`);
  if (summary.world > 0) parts.push(`世界観の話数${summary.world}件`);
  if (summary.foreshadows > 0) parts.push(`伏線の話数${summary.foreshadows}件`);
  if (summary.synopses > 0) parts.push(`各話あらすじ${summary.synopses}件`);
  if (summary.timeline > 0) parts.push(`年表${summary.timeline}件`);
  if (summary.pendingCharacterUpdates > 0)
    parts.push(`保留中の人物更新案${summary.pendingCharacterUpdates}件`);
  if (summary.ledgerProposals > 0) parts.push(`外部AIの案${summary.ledgerProposals}件`);
  if (summary.bookDraftPositions > 0)
    parts.push(`保存していないEPUBの編集の挿絵・ページ位置${summary.bookDraftPositions}件`);
  if (summary.posting > 0) parts.push(`投稿状態${summary.posting}件`);
  if (summary.episodePlots > 0) parts.push(`単話プロット${summary.episodePlots}件`);
  if (summary.readingDictionaries > 0) parts.push(`読みの辞書${summary.readingDictionaries}件`);
  if (summary.voiceCasts > 0) parts.push(`台詞の話者と感情${summary.voiceCasts}件`);

  const notes: string[] = [];
  // **章の開始が動いたことは、件数ではなく章の名前で伝える**（作者は
  // 「章立て1件」では、どの章がどこへ移ったのか分からない）
  for (const moved of summary.chapterStartMoves) {
    notes.push(`章「${moved.name}」の開始を${moved.toLabel}へ移しました`);
  }
  for (const name of summary.chapterDrops) {
    notes.push(`章「${name}」は中身が空になったため外しました`);
  }
  if (summary.bookOrphaned > 0)
    notes.push(`消えた話を指す挿絵・ページ位置が${summary.bookOrphaned}件残っています`);
  if (summary.synopsesOrphaned > 0)
    notes.push(`消えた話のあらすじが${summary.synopsesOrphaned}件残っています`);
  if (summary.readingDictionariesOrphaned > 0)
    notes.push(`消えた話の読みの辞書が${summary.readingDictionariesOrphaned}件残っています`);
  if (summary.voiceCastsOrphaned > 0)
    notes.push(`消えた話の台詞の話者と感情が${summary.voiceCastsOrphaned}件残っています`);
  // **外したことは必ず言う。** 残すと別の話が投稿済みに見えるので落としたが、
  // 黙って落とすと「出したはずの記録が消えた」と読まれる
  if (summary.postingDropped > 0)
    notes.push(`消えた話の投稿の記録を${summary.postingDropped}件外しました`);

  if (parts.length === 0 && notes.length === 0) return "";
  const body = parts.length > 0 ? `${parts.join("・")}を付け替えました。` : "";
  const noteText = notes.length > 0 ? notes.join("。") + "。" : "";
  return `${body}${noteText}`.trim();
}

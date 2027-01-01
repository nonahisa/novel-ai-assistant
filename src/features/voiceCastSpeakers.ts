import type { Character } from "../models/character";
import type { WorkEntry } from "../models/types";
import type { AIRegistry } from "../ai/registry";
import { ensureConfigured } from "../ai/registry";
import { AIError, isConnectivityFailure, isFatalProviderFailure } from "../ai/types";
import { resolveOutputLimitForSend, resolveOutputTokensForPlanning } from "../ai/outputLimit";
import { ChunkCache, type CacheKeyBase } from "../core/chunkCache";
import { logFailure, logStep, responseExcerptForLog, useLogFile } from "../core/logger";
import { readMemoMarkers } from "../core/memoMarkerStore";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import {
  castChunksOf,
  castDialogues,
  castSpeakersFromText,
  parseCastResult,
  validateCastSpeakers,
  type CastChunk,
  type CastDialogue,
  type CastDrop,
  type CastPerson,
} from "../core/voiceCast";
import {
  absentFromEpisode,
  authorHeldDialogues,
  mergeSpeakerAnswers,
  tallySpeakers,
  type SpeakerAnswer,
} from "../core/voiceCastSpeakers";
import { loadVoiceCast, saveVoiceCast } from "../core/voiceCastStore";
import {
  VOICE_CAST_CHUNK_CHARS,
  VOICE_CAST_CONTEXT_AFTER_CHARS,
  VOICE_CAST_CONTEXT_BEFORE_CHARS,
  VOICE_CAST_VERSION,
  voiceCastStageRequests,
} from "../prompts/voiceCast";
import { startRunEta } from "../views/progress";
import { confirmRun, notifyDone, warnWithLog } from "../views/notify";
import { confirmPaidUsage, confirmProviderReachable } from "./aiConnectivity";
import { withAiTurnProgress } from "./aiTurn";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitWaitHooks,
  sleepUnlessAborted,
} from "./rateLimitRetry";
import { reportAIError } from "./reportAIError";
import {
  dropSummary,
  isCachedCastChunk,
  loadPeople,
  peopleForChunk,
  sentChars,
  stageCacheHash,
  toCastPerson,
} from "./voiceReading";

/**
 * 台詞の話者を、作品の全部の話へ付ける（設計書6.42.6。P-54 の1段目だけを使う）。
 *
 * 朗読の配役（`runVoiceCast`）との違い：
 * - **話者だけを訊く**。気持ちは朗読にしか要らず、一緒に訊くとAIを呼ぶ回数が倍になる
 * - **話ごとに保存する**。1話の失敗で止めず、中止しても済んだ話は残す
 *
 * 頼み方と控えは配役の1段目と同じなので、ここで訊いた分は、あとで朗読の推定を押しても送り直さない。
 */

const LABEL = "台詞の話者の推定";
/** 続けてこの回数だけ繋がらなければ、残りを試さずに止める */
const CONNECTIVITY_FAILURE_LIMIT = 3;

export interface SpeakerRunResult {
  /** 記録を書いた話 */
  saved: number;
  /** 答えが欠けて書かなかった話（ファイルの場所） */
  failedEpisodes: string[];
  /** 競合の印がある・読めない・記録が壊れていて、始めから外した話 */
  skippedEpisodes: string[];
  /** 話者を決める台詞の数と、決まらずに残った数 */
  dialogues: number;
  open: number;
  cancelled: boolean;
}

interface PlannedStage {
  chunk: CastChunk;
  people: CastPerson[];
  request: NonNullable<ReturnType<typeof voiceCastStageRequests>["speaker"]>;
  hash: string;
}

interface PlannedEpisode {
  filePath: string;
  fileName: string;
  dialogues: CastDialogue[];
  chunks: CastChunk[];
  /** 訊く区切り（全部の話者がコードか作者で決まった区切りは入らない） */
  stages: PlannedStage[];
  /** この話に名前が出てこない人物（`absentFromEpisode`）。AIが答えても「不明」にする */
  absent: Set<string>;
}

/** 全部の話の台詞に話者を付ける。取りやめ・始められなかったときは undefined */
export async function assignSpeakersToEpisodes(
  work: WorkEntry,
  registry: AIRegistry,
  options: { filePaths?: readonly string[] } = {}
): Promise<SpeakerRunResult | undefined> {
  useLogFile(work.folderPath);
  const characters = await loadPeople(work);
  const people = characters.map(toCastPerson);
  if (people.length === 0) {
    void warnWithLog("登場人物が登録されていないため、台詞の話者を決められません。先に登場人物を登録してください。");
    return undefined;
  }

  const { episodes, skipped, markers } = await planEpisodes(work, characters, options.filePaths);
  if (episodes.length === 0) {
    if (skipped.length > 0) void warnWithLog(skippedNote(skipped));
    else notifyDone("話者を推定する台詞（「」）がありません。");
    return undefined;
  }

  const resolved = await ensureConfigured(registry, "voiceCast");
  if (!resolved) return undefined;
  const { provider, model } = resolved;
  if (!(await confirmProviderReachable(provider, LABEL, model))) return undefined;

  const base: CacheKeyBase = {
    feature: "voiceCast",
    promptVersion: VOICE_CAST_VERSION,
    providerId: provider.id,
    model,
  };
  const cache = new ChunkCache(work);
  await cache.load();
  const cachedItems = (hash: string): unknown[] | undefined => {
    const cached = cache.get(hash, base);
    return isCachedCastChunk(cached) ? cached.items : undefined;
  };

  const pending = episodes.flatMap((episode) => episode.stages).filter((stage) => !cachedItems(stage.hash));
  if (pending.length > 0) {
    const chars = pending.reduce((sum, stage) => sum + sentChars("speaker", stage.chunk), 0).toLocaleString("ja-JP");
    const count = pending.reduce((sum, stage) => sum + stage.chunk.dialogues.length, 0);
    const left = skipped.length > 0 ? skippedNote(skipped) : "";
    // **「以降は訊かない」は出さない**。1話ぶんの確認と違い、作品まるごとは回数も料金も毎回大きく変わる
    const ok = provider.isPaid
      ? await confirmPaidUsage(provider, {
          actionLabel: LABEL,
          model,
          calls: pending.length,
          sends: `${episodes.length}話の本文 ${chars}字と登場人物の名前・口調（前回から変わっていない箇所は送信しません）`,
          more: [...(left ? [left] : []), "本文は書き換えません。自分で直した話者も変わりません。"],
          work,
        })
      : await confirmRun(
          `${episodes.length}話の台詞${count}個の話者を推定します。AIを${pending.length}回呼びます（` +
            `${provider.displayName}・${model}、本文 ${chars}字）。前回から変わっていない所は送りません。` +
            `本文は書き換えません。自分で直した話者も変わりません。${left}`,
          "推定する",
          { work }
        );
    if (!ok) return undefined;
  }

  const result: SpeakerRunResult = {
    saved: 0,
    failedEpisodes: [],
    skippedEpisodes: skipped,
    dialogues: 0,
    open: 0,
    cancelled: false,
  };
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  const dropped: CastDrop[] = [];
  let absentAnswers = 0;
  /** 続けても通らない失敗（鍵・残高・続けて繋がらない）で止めたか */
  let stopped = false;

  /** 答えのそろった1話を書く。本文を読んだあとに作者が直した行も残すよう、書く直前に読み直す */
  const finish = async (episode: PlannedEpisode): Promise<void> => {
    const answers = new Map<number, SpeakerAnswer>();
    const answer = (dialogue: CastDialogue, id: string | null): void => {
      answers.set(dialogue.index, { speakerId: id, speakerName: id === null ? null : nameOf.get(id) ?? null });
    };
    for (const chunk of episode.chunks) {
      for (const [number, id] of chunk.decided) answer(chunk.dialogues[number - 1], id);
    }
    for (const stage of episode.stages) {
      // **AIを信用しない**（実装ルール3）。検算は控えから取り出すたびに行う
      const checked = validateCastSpeakers(
        cachedItems(stage.hash) ?? [],
        stage.chunk.dialogues.length,
        stage.people,
        stage.chunk.decided
      );
      dropped.push(...checked.dropped);
      for (const [number, id] of checked.speakers) {
        const absent = id !== null && episode.absent.has(id);
        if (absent) absentAnswers++;
        answer(stage.chunk.dialogues[number - 1], absent ? null : id);
      }
    }
    try {
      // 待つ間に話を差し込む・消すと、同じ名前のファイルが別の話になる（`021.txt`）。台詞が変わっていたら書かない
      const now = castDialogues((await readTextFile(episode.filePath)).text.replace(/\r\n?/g, "\n"), markers);
      if (now.length !== episode.dialogues.length || now.some((one, i) => one.quote !== episode.dialogues[i].quote)) {
        throw new Error("推定している間に本文が変わったため、話者を書いていません");
      }
      const loaded = await loadVoiceCast(work, episode.filePath);
      const entries = mergeSpeakerAnswers(loaded.file.entries, episode.dialogues, answers);
      if (JSON.stringify(entries) !== JSON.stringify(loaded.file.entries)) {
        await saveVoiceCast(work, episode.filePath, { ...loaded.file, entries }, loaded.hash);
        result.saved++;
      }
      const tally = tallySpeakers(entries, episode.dialogues);
      result.dialogues += tally.dialogues;
      result.open += tally.open.length;
    } catch (error) {
      logFailure(LABEL, { 話: episode.fileName, 内容: error instanceof Error ? error.message : String(error) });
      result.failedEpisodes.push(episode.filePath);
    }
  };

  const ready = (episode: PlannedEpisode): boolean => episode.stages.every((stage) => cachedItems(stage.hash));

  if (pending.length === 0) {
    for (const episode of episodes) await finish(episode);
  } else {
    const plannedOutputTokens = resolveOutputTokensForPlanning(provider.id, model, "voiceCast");
    const outputLimit = resolveOutputLimitForSend(provider.id, model, "voiceCast");
    logStep(
      `${LABEL}を開始: ${work.title} / ${episodes.length}話 / ${pending.length}回 / ` +
        `${provider.displayName} / ${model} / v${VOICE_CAST_VERSION}`
    );
    await withAiTurnProgress(
      "台詞の話者を推定しています",
      { label: "台詞の話者の推定", onCancelled: () => (result.cancelled = true) },
      async (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => {
          result.cancelled = true;
          controller.abort();
        });
        const rateLimit = newRateLimitRetryState();
        const eta = startRunEta("回");
        let sent = 0;
        let unreachable = 0;
        progress.report({ message: `0/${pending.length}回` });

        for (const episode of episodes) {
          for (const stage of episode.stages) {
            if (result.cancelled || token.isCancellationRequested || stopped) break;
            if (cachedItems(stage.hash)) continue;
            try {
              const response = await callWithRateLimitWait(
                () =>
                  provider.generate({
                    systemPrompt: stage.request.systemPrompt,
                    userPrompt: stage.request.userPrompt,
                    model,
                    temperature: 0,
                    maxOutputTokens: outputLimit.tokens,
                    plannedOutputTokens,
                    jsonSchema: stage.request.jsonSchema,
                    disableThinking: true,
                    signal: controller.signal,
                    meta: { feature: "voiceCast", workFolder: work.folderPath },
                  }),
                rateLimit,
                rateLimitWaitHooks({
                  sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
                  report: (message) => progress.report({ message }),
                  log: logStep,
                  position: () => `${sent + 1}/${pending.length}回`,
                })
              );
              unreachable = 0;
              const items = parseCastResult(response.text);
              if (items) await cache.set(stage.hash, base, { items });
              else {
                logFailure(LABEL, {
                  話: episode.fileName,
                  理由: response.truncated ? "応答が出力上限で切り詰められました" : "応答を読み取れません",
                  応答: responseExcerptForLog(response.text),
                });
              }
            } catch (error) {
              if (error instanceof AIError && error.kind === "aborted") {
                result.cancelled = true;
                break;
              }
              const kind = error instanceof AIError ? error.kind : undefined;
              if (kind && isConnectivityFailure(kind)) unreachable++;
              if ((kind && isFatalProviderFailure(kind)) || unreachable >= CONNECTIVITY_FAILURE_LIMIT) stopped = true;
              // 知らせは止めるときの1回だけ。話ごとに窓を出すと、200話ぶん重なる
              if (stopped) reportAIError(LABEL, error, provider.id);
              else logFailure(LABEL, { 話: episode.fileName, 内容: error instanceof Error ? error.message : String(error) });
            }
            sent++;
            progress.report({
              message: `${sent}/${pending.length}${eta.step(sent, pending.length).suffix}  ${episode.fileName}`,
              increment: 100 / pending.length,
            });
          }
          // 中止・停止のあとも、控えだけでそろう話は書く（済んだ分を捨てない）
          if (ready(episode)) await finish(episode);
          else if (!result.cancelled) result.failedEpisodes.push(episode.filePath);
        }
      }
    );
    await cache.save();
  }

  if (dropped.length > 0) logStep(`${LABEL}：検算で${dropped.length}件を捨てました（${dropSummary(dropped)}）`);
  if (absentAnswers > 0) logStep(`${LABEL}：その話に名前が出てこない人物の答え${absentAnswers}件を「不明」にしました`);
  logStep(
    `${LABEL}が終わりました: 書いた話${result.saved}・答えの欠けた話${result.failedEpisodes.length}・` +
      `外した話${skipped.length}・台詞${result.dialogues}個・決まらない台詞${result.open}個`
  );
  tell(result, stopped);
  return result;
}

/** 話ごとに区切り、訊く分を決める。AIを呼ぶ前に、扱えない話を外す */
async function planEpisodes(
  work: WorkEntry,
  characters: readonly Character[],
  filePaths: readonly string[] | undefined
): Promise<{ episodes: PlannedEpisode[]; skipped: string[]; markers: Awaited<ReturnType<typeof readMemoMarkers>> }> {
  const people = characters.map(toCastPerson);
  const markers = await readMemoMarkers(work);
  const scan = await scanWork(work, { announce: true });
  const wanted = filePaths ? new Set(filePaths) : undefined;
  const episodes: PlannedEpisode[] = [];
  const skipped: string[] = [];
  for (const file of scan.episodes) {
    if (wanted && !wanted.has(file.filePath)) continue;
    if (file.hasConflictMarkers) {
      skipped.push(file.filePath);
      continue;
    }
    try {
      // 台詞の番号と控えの鍵を、原稿の画面（改行は LF）から推定したときと同じにする
      const text = (await readTextFile(file.filePath)).text.replace(/\r\n?/g, "\n");
      const dialogues = castDialogues(text, markers);
      if (dialogues.length === 0) continue;
      // 壊れた記録は、訊いてから書けないと分かっても遅い
      const held = authorHeldDialogues((await loadVoiceCast(work, file.filePath)).file.entries, dialogues);
      const chunks = castChunksOf(
        text,
        VOICE_CAST_CHUNK_CHARS,
        castSpeakersFromText(text, people, markers),
        { before: VOICE_CAST_CONTEXT_BEFORE_CHARS, after: VOICE_CAST_CONTEXT_AFTER_CHARS },
        markers
      );
      const stages: PlannedStage[] = [];
      for (const chunk of chunks) {
        if (chunk.dialogues.every((dialogue, i) => held.has(dialogue.index) || chunk.decided.has(i + 1))) continue;
        const chunkPeople = peopleForChunk(chunk, people);
        const request = voiceCastStageRequests(chunk, chunkPeople).speaker;
        if (request) stages.push({ chunk, people: chunkPeople, request, hash: stageCacheHash("speaker", chunk, chunkPeople) });
      }
      const absent = new Set(characters.filter((one) => absentFromEpisode(text, one)).map((one) => one.id));
      episodes.push({ filePath: file.filePath, fileName: file.fileName, dialogues, chunks, stages, absent });
    } catch (error) {
      logFailure(LABEL, { 話: file.fileName, 内容: error instanceof Error ? error.message : String(error) });
      skipped.push(file.filePath);
    }
  }
  return { episodes, skipped, markers };
}

function skippedNote(skipped: readonly string[]): string {
  return `読み込めない・競合の印がある${skipped.length}話は外しています（どの話かはログにあります）。`;
}

/** 結果を1回で伝える。**済んでいないことを先に書く** */
function tell(result: SpeakerRunResult, stopped: boolean): void {
  const failed = result.failedEpisodes.length;
  const summary = `台詞${result.dialogues}個のうち、話者が決まっていないものは${result.open}個です。`;
  if (result.cancelled) {
    notifyDone("台詞の話者の推定を中止しました。済んだ話の分は残っていて、もう一度始めると続きから推定します。");
    return;
  }
  if (failed > 0 || stopped) {
    void warnWithLog(
      `${failed}話で台詞の話者を推定できませんでした。その話の記録は変えていません。もう一度始めると、残りだけを推定します。` +
        (result.dialogues > 0 ? `ほかの話では、${summary}` : "")
    );
    return;
  }
  if (result.skippedEpisodes.length > 0) {
    void warnWithLog(`${skippedNote(result.skippedEpisodes)}ほかの話では、${summary}`);
    return;
  }
  notifyDone(summary);
}

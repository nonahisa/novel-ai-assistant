import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import type { AIRegistry } from "../ai/registry";
import { ensureConfigured } from "../ai/registry";
import { AIError, isFatalProviderFailure, recoveryForAIError, type AIProvider } from "../ai/types";
import { resolveOutputTokensForPlanning, resolveOutputTokensForSend } from "../ai/outputLimit";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import { checkLooks, LOOK_FIELDS, lookExcerpts, looksMaterialKey, openLookKeys, sharesEvidence, withLooks, type LookKey, type LookProposal } from "../core/characterLooks";
import { describeDecisionBlockedByLoadErrors } from "../core/characterPairDecision";
import { checkReading, needsReading, readingFromRuby } from "../core/characterReading";
import { CharacterStore } from "../core/characterStore";
import { ChunkCache, type CacheKeyBase } from "../core/chunkCache";
import { confirmAiOf } from "../core/confirmMemory";
import { hashText } from "../core/hash";
import { logFailure, responseExcerptForLog, useLogFile, workLog } from "../core/logger";
import { loadExcerptSources } from "../core/manuscriptSources";
import type { ExcerptSource, MentionExcerpt } from "../core/mentionExcerpts";
import { paidCostLines } from "../core/paidUsageNotice";
import { findRuby, fromSiteNotation } from "../core/ruby";
import { otherRecordNamesFor, searchTermsFor } from "../core/settingsEnrichCheck";
import {
  buildCharacterLooksPrompt,
  CHARACTER_LOOKS_SCHEMA,
  CHARACTER_LOOKS_SYSTEM_PROMPT,
  CHARACTER_LOOKS_TEMPERATURE,
  CHARACTER_LOOKS_VERSION,
} from "../prompts/characterLooks";
import {
  buildCharacterReadingPrompt,
  CHARACTER_READING_BATCH,
  CHARACTER_READING_SCHEMA,
  CHARACTER_READING_SYSTEM_PROMPT,
  CHARACTER_READING_TEMPERATURE,
  CHARACTER_READING_VERSION,
} from "../prompts/characterReading";
import { confirmRun, whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { confirmProviderReachable } from "./aiConnectivity";
import { withAiTurnProgress } from "./aiTurn";
import { showLoadErrorNotice } from "./duplicateIdRepair";
import { localAiDestinationLine } from "./localAiDestination";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitGiveUpNote,
  rateLimitWaitHooks,
  sleepUnlessAborted,
} from "./rateLimitRetry";

/**
 * 人物の空いている読みと容姿の細目を、本文から埋める（設計書6.126、P-16・P-17。作者の答え 2026-12-06）。
 *
 * AI の答えは控え（チャンクキャッシュ）にだけ置き、**作者が選んだ分だけを資料へ入れる**。
 * 閉じてしまっても、もう一度押せば、訊き直さずに選ぶ窓が開く。
 *
 * **AI の割当は「設定資料の抽出」を借りる**（同じ資料を作る仕事）
 */

const LABEL = "読み・容姿の補完";
/** 出力の実測に使う機能名（`meta.feature` と同じ） */
const FEATURE = "character_details";

export interface DetailRunResult {
  /** 選んでもらう案の数 */
  proposals: number;
  failed: number;
  aiFailures: AIError[];
  cancelled: boolean;
}

export interface DetailProposal {
  characterId: string;
  name: string;
  key: "reading" | LookKey;
  value: string;
  /** どこから来た値か。選ぶ窓に出す */
  from: string;
  /** 初めから選んでおくか。AI の推定だけの読みと、ほかの人物と同じ所を根拠にした容姿は選ばない */
  backed: boolean;
}

interface Material {
  characters: Character[];
  rubyReadings: Map<string, string>;
  excerpts: Map<string, MentionExcerpt[]>;
}

interface DetailJob {
  label: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  schema: object;
  /** 読めた答えを控えへ入れる。読めなければ false */
  keep(answer: unknown): Promise<boolean>;
}

const labelOf = (key: DetailProposal["key"]): string =>
  key === "reading" ? "読み" : (LOOK_FIELDS.find((one) => one.key === key)?.label ?? key);
const declinedHash = (characterId: string): string => `declined:${characterId}`;
const choiceKey = (one: Pick<DetailProposal, "key" | "value">): string => `${one.key}=${one.value}`;
const readingHash = (name: string): string => `reading:${hashText(name)}`;

function basesOf(providerId: string, model: string): { looks: CacheKeyBase; reading: CacheKeyBase } {
  return {
    looks: { feature: FEATURE, promptVersion: `looks-${CHARACTER_LOOKS_VERSION}`, providerId, model },
    reading: { feature: FEATURE, promptVersion: `reading-${CHARACTER_READING_VERSION}`, providerId, model },
  };
}
/** 選ばなかった案の控え。AI を替えても、同じ値をまた勧めない */
const DECLINED_BASE: CacheKeyBase = { feature: FEATURE, promptVersion: "declined", providerId: "author", model: "author" };

function materialOf(
  characters: readonly Character[],
  sources: readonly ExcerptSource[],
  /** 調べる人物。ほかの人物の名前は、抜粋の取り違えを避けるのに使う */
  targets: readonly Character[] = characters
): Material {
  // `.txt` の作品は投稿サイトの書き方（`漢字《かんじ》`）なので、揃えてから拾う
  const rubies = sources.flatMap((source) => findRuby(fromSiteNotation(source.text)));
  const material: Material = { characters: targets.filter((one) => !one.isMob), rubyReadings: new Map(), excerpts: new Map() };
  for (const character of material.characters) {
    if (needsReading(character)) {
      const reading = readingFromRuby(character.name, rubies);
      if (reading) material.rubyReadings.set(character.id, reading);
    }
    if (openLookKeys(character).length === 0) continue;
    const found = lookExcerpts(sources, searchTermsFor("character", character, characters), otherRecordNamesFor(character, characters));
    if (found.length > 0) material.excerpts.set(character.id, found);
  }
  return material;
}

/** 控えの答えを検算し、まだ空いている所の案だけを並べる */
function proposalsOf(material: Material, cache: ChunkCache, bases: ReturnType<typeof basesOf>): DetailProposal[] {
  const looks: Array<LookProposal & { characterId: string }> = material.characters.flatMap((character) => {
    const excerpts = material.excerpts.get(character.id);
    if (!excerpts) return [];
    const { proposals } = checkLooks(cache.get(looksMaterialKey(character.name, excerpts), bases.looks), excerpts, openLookKeys(character));
    return proposals.map((one) => ({ ...one, characterId: character.id }));
  });
  return material.characters.flatMap((character) => {
    const { id: characterId, name } = character;
    const found: DetailProposal[] = [];
    if (needsReading(character)) {
      const ruby = material.rubyReadings.get(characterId);
      const value = ruby ?? checkReading(name, cache.get(readingHash(name), bases.reading));
      if (value) found.push({ characterId, name, key: "reading", value, from: ruby ? "本文のルビ" : "AIの推定", backed: Boolean(ruby) });
    }
    for (const look of looks.filter((one) => one.characterId === characterId)) {
      const { key, value, evidence, label } = look;
      const shared = sharesEvidence(look, looks);
      const from = `${label}「${evidence.replace(/\s+/gu, " ")}」${shared ? "（ほかの人物の案も同じ箇所です）" : ""}`;
      found.push({ characterId, name, key, value, from, backed: !shared });
    }
    const declined = cache.get(declinedHash(characterId), DECLINED_BASE);
    const skip = new Set(Array.isArray(declined) ? declined : []);
    return found.filter((one) => !skip.has(choiceKey(one)));
  });
}

function jobsOf(work: WorkEntry, material: Material, cache: ChunkCache, bases: ReturnType<typeof basesOf>): DetailJob[] {
  const jobs: DetailJob[] = [];
  const names = [...new Set(
    material.characters
      .filter((one) => needsReading(one) && !material.rubyReadings.has(one.id) && cache.get(readingHash(one.name), bases.reading) === undefined)
      .map((one) => one.name)
  )];
  for (let at = 0; at < names.length; at += CHARACTER_READING_BATCH) {
    const batch = names.slice(at, at + CHARACTER_READING_BATCH);
    jobs.push({
      label: `読み（${batch.length}人）`,
      systemPrompt: CHARACTER_READING_SYSTEM_PROMPT,
      userPrompt: buildCharacterReadingPrompt(work.title, batch),
      temperature: CHARACTER_READING_TEMPERATURE,
      schema: CHARACTER_READING_SCHEMA,
      async keep(answer) {
        const readings = (answer as { readings?: unknown }).readings;
        if (!Array.isArray(readings)) return false;
        const byNumber = new Map(
          (readings as unknown[]).flatMap((one) => {
            const { number, reading } = (one ?? {}) as { number?: unknown; reading?: unknown };
            return typeof number === "number" && typeof reading === "string" ? [[number, reading] as const] : [];
          })
        );
        for (const [index, name] of batch.entries()) {
          const reading = byNumber.get(index + 1);
          // 答えの抜けた名前は控えない（次の回にまた訊く）
          if (reading !== undefined) await cache.set(readingHash(name), bases.reading, reading);
        }
        return byNumber.size > 0;
      },
    });
  }
  for (const character of material.characters) {
    const excerpts = material.excerpts.get(character.id);
    if (!excerpts) continue;
    const hash = looksMaterialKey(character.name, excerpts);
    if (cache.get(hash, bases.looks) !== undefined) continue;
    jobs.push({
      label: character.name,
      systemPrompt: CHARACTER_LOOKS_SYSTEM_PROMPT,
      userPrompt: buildCharacterLooksPrompt({ workTitle: work.title, name: character.name, aliases: character.aliases, excerpts }),
      temperature: CHARACTER_LOOKS_TEMPERATURE,
      schema: CHARACTER_LOOKS_SCHEMA,
      async keep(answer) {
        const { proposals, dropped } = checkLooks(answer, excerpts, LOOK_FIELDS.map((one) => one.key));
        workLog(work.folderPath).step(
          `${LABEL}：容姿 ${proposals.length}件${dropped.length > 0 ? `、使わない答え ${dropped.map((one) => `${one.key}（${one.reason}）`).join("・")}` : ""}`
        );
        await cache.set(hash, bases.looks, answer);
        return true;
      },
    });
  }
  return jobs;
}

export async function fillCharacterDetails(
  work: WorkEntry,
  registry: AIRegistry,
  /** 選んだ分を入れたあと。開いている画面を読み直す */
  onChanged: () => Promise<void>
): Promise<DetailRunResult | undefined> {
  useLogFile(work.folderPath);
  const log = workLog(work.folderPath);
  const loaded = await new CharacterStore(work).loadAll();
  const blocked = describeDecisionBlockedByLoadErrors(loaded.errors);
  if (blocked) {
    showLoadErrorNotice(work, "error", blocked, loaded.errors);
    return undefined;
  }
  const material = materialOf(loaded.characters, (await loadExcerptSources(work)).sources);
  if (!material.characters.some((one) => needsReading(one) || material.excerpts.has(one.id))) {
    void vscode.window.showInformationMessage(
      "埋める所はありません。読みの空いている人物も、本文に外見が書いてあって細目の空いている人物もいませんでした。"
    );
    return undefined;
  }

  const resolved = await ensureConfigured(registry, "extract");
  if (!resolved) return undefined;
  const { provider, model } = resolved;
  const cache = new ChunkCache(work);
  await cache.load();
  const bases = basesOf(provider.id, model);
  const jobs = jobsOf(work, material, cache, bases);
  const result: DetailRunResult = { proposals: 0, failed: 0, aiFailures: [], cancelled: false };
  if (jobs.length === 0) {
    // 訊き終わっている。知らせを閉じたあとでも、もう一度押せば選べる
    const proposals = proposalsOf(material, cache, bases);
    if (proposals.length === 0) {
      void vscode.window.showInformationMessage("新しい案はありません。本文が変わると、変わった人物だけをもう一度調べます。");
    } else if (await reviewProposals(work, cache, proposals)) {
      await onChanged();
    }
    return undefined;
  }

  if (!(await confirmProviderReachable(provider, LABEL, model))) return undefined;
  if (!(await confirmJobs(work, provider, model, jobs))) return undefined;
  log.step(`${LABEL}を開始: ${work.title} / ${provider.displayName} / ${model} / ${jobs.length}回`);
  await runJobs(work, provider, model, jobs, result);
  await cache.save();

  const proposals = proposalsOf(material, cache, bases);
  result.proposals = proposals.length;
  if (proposals.length > 0) {
    // 押されるのを待たない（待つと操作の札を持ったままになる）。窓も自分からは開かない（原稿からキーを取らないため）
    const people = new Set(proposals.map((one) => one.characterId)).size;
    whenNoticePicked(
      vscode.window.showInformationMessage(
        `${work.title}：${people}人の読み・容姿の案が${proposals.length}件あります。選んだ分だけが設定資料に入ります。`,
        REVIEW_BUTTON
      ),
      async (picked) => {
        if (picked === REVIEW_BUTTON && (await reviewProposals(work, cache, proposals))) await onChanged();
      },
      { label: LABEL, workFolder: work.folderPath }
    );
  }
  return result;
}

/**
 * 1人ぶんの案（「AIで再読込」の窓に並べる。作者の答え D0279）。控え・検算・勧めない値の覚えは、まとめて埋める道と同じ。
 * 選ばせるのも書くのも呼ぶ側
 */
export async function characterDetailProposals(
  work: WorkEntry,
  ai: { provider: AIProvider; model: string },
  character: Character,
  characters: readonly Character[],
  sources: readonly ExcerptSource[]
): Promise<{ proposals: DetailProposal[]; failed: number; cancelled: boolean }> {
  const material = materialOf(characters, sources, [character]);
  const cache = new ChunkCache(work);
  await cache.load();
  const bases = basesOf(ai.provider.id, ai.model);
  const jobs = jobsOf(work, material, cache, bases);
  const result: DetailRunResult = { proposals: 0, failed: 0, aiFailures: [], cancelled: false };
  if (jobs.length > 0) {
    await runJobs(work, ai.provider, ai.model, jobs, result);
    await cache.save();
  }
  return { proposals: proposalsOf(material, cache, bases), failed: result.failed, cancelled: result.cancelled };
}

const REVIEW_BUTTON = "案を見て選ぶ";

async function confirmJobs(work: WorkEntry, provider: AIProvider, model: string, jobs: readonly DetailJob[]): Promise<boolean> {
  const chars = jobs.reduce((sum, job) => sum + job.userPrompt.length, 0);
  const detail = [
    `AI に${jobs.length}回問い合わせます（合わせて約${chars.toLocaleString("ja-JP")}字）。前に調べて変わっていない人物は飛ばします。`,
    estimateRunTimeText({ providerId: provider.id, model, feature: FEATURE, count: jobs.length, unit: "回" }),
    "",
    "送るのは、名前と、本文のうち外見が書いてありそうな所だけです。",
    "空いている所の案を作ります。入れるのは、あなたが選んだ分だけです。",
    localAiDestinationLine(provider.id),
    provider.isPaid ? `\n${paidCostLines(provider.displayName).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return Boolean(
    await confirmRun(`${work.title} の人物の、空いている読みと容姿の細目を本文から探します。`, "実行", {
      detail,
      remember: { id: "ai.run.fillCharacterDetails", ai: confirmAiOf(provider, model) },
      work,
    })
  );
}

async function runJobs(work: WorkEntry, provider: AIProvider, model: string, jobs: readonly DetailJob[], result: DetailRunResult): Promise<void> {
  const log = workLog(work.folderPath);
  const plannedOutputTokens = resolveOutputTokensForPlanning(provider.id, model, FEATURE);
  const maxOutputTokens = resolveOutputTokensForSend(provider.id, model, FEATURE);
  await withAiTurnProgress(
    "人物の読みと容姿を調べています",
    { label: "読み・容姿の補完", onCancelled: () => (result.cancelled = true) },
    async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      const rateLimit = newRateLimitRetryState();
      for (const [index, job] of jobs.entries()) {
        if (token.isCancellationRequested) {
          result.cancelled = true;
          break;
        }
        const position = `${index + 1}/${jobs.length}`;
        progress.report({ message: `${position}：${job.label}` });
        try {
          const response = await callWithRateLimitWait(
            () =>
              provider.generate({
                systemPrompt: job.systemPrompt,
                userPrompt: job.userPrompt,
                model,
                temperature: job.temperature,
                maxOutputTokens,
                plannedOutputTokens,
                jsonSchema: job.schema,
                disableThinking: true,
                signal: controller.signal,
                // `numCtx` は渡さない。受け皿が送る量から決めて必ず明示する（実装ルール6）
                meta: { feature: FEATURE, workFolder: work.folderPath },
              }),
            rateLimit,
            rateLimitWaitHooks({
              sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
              report: (message) => progress.report({ message }),
              log: log.step,
              position: () => position,
            })
          );
          const answer = parsed(response.text);
          if (answer === undefined || !(await job.keep(answer))) {
            result.failed++;
            log.failure(`${LABEL}：読めない答え`, { 対象: job.label, 応答: responseExcerptForLog(response.text) });
          }
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            result.cancelled = true;
            break;
          }
          result.failed++;
          log.failure(LABEL, { 対象: job.label, 詳細: error instanceof Error ? error.message : String(error) });
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            void vscode.window.showErrorMessage(`${LABEL}を止めました。${rateLimitGiveUpNote(rateLimit)}${recoveryForAIError(error)}`);
            result.aiFailures.length = 0;
            break;
          }
          if (error instanceof AIError) result.aiFailures.push(error);
        }
      }
    }
  );
}

/** 案を並べ、入れる物を選んでもらう。入れたら true。窓を閉じただけなら、何も覚えない */
async function reviewProposals(work: WorkEntry, cache: ChunkCache, proposals: readonly DetailProposal[]): Promise<boolean> {
  const picked = await showQuickPickKeepingFocus(
    proposals.map((proposal) => ({
      label: `${proposal.name}　${labelOf(proposal.key)}：${proposal.value}`,
      detail: proposal.from,
      picked: proposal.backed,
      proposal,
    })),
    {
      canPickMany: true,
      title: "設定資料に入れる読み・容姿",
      placeHolder: "入れる物にチェックを付けて、OKを押してください。外した物は、もう勧めません",
      matchOnDetail: true,
      ignoreFocusOut: true,
    }
  );
  if (!picked) return false;
  const chosen = new Set(picked.map((item) => item.proposal));

  const store = new CharacterStore(work);
  const characters = new Map((await store.loadAll()).characters.map((one) => [one.id, one]));
  let changed = 0;
  const failed: string[] = [];
  for (const id of new Set(proposals.map((one) => one.characterId))) {
    const own = proposals.filter((one) => one.characterId === id);
    const character = characters.get(id);
    const taken = own.filter((one) => chosen.has(one));
    const left = own.filter((one) => !chosen.has(one)).map(choiceKey);
    if (left.length > 0) {
      const before = cache.get(declinedHash(id), DECLINED_BASE);
      await cache.set(declinedHash(id), DECLINED_BASE, [...new Set([...(Array.isArray(before) ? before : []), ...left])]);
    }
    if (taken.length === 0) continue;
    if (!character) {
      failed.push(own[0].name);
      continue;
    }
    // 選んでいる間に作者が書いた所は替えない
    let next = withLooks(character, taken.flatMap(({ key, value }) => (key === "reading" ? [] : [{ key, value }])));
    const reading = taken.find((one) => one.key === "reading");
    if (reading && needsReading(next)) next = { ...next, reading: reading.value };
    if (next === character) continue;
    try {
      await store.update(next);
      changed++;
    } catch (error) {
      failed.push(character.name);
      logFailure(`${LABEL}：保存できませんでした`, { 人物: character.name, 詳細: error instanceof Error ? error.message : String(error) });
    }
  }
  await cache.save();
  if (failed.length > 0) {
    void vscode.window.showWarningMessage(
      `${failed.join("、")}には入れられませんでした。人物の資料が、選んでいる間に変わったようです。もう一度実行してください。`
    );
  }
  return changed > 0;
}

function parsed(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

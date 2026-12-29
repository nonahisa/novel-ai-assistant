import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { StoryFact } from "../../models/storyFact";
import { AIWRITER_DIR } from "../../models/types";
import { parseCharacter } from "../../models/character";
import { judgeAges } from "../../core/ageArithmetic";
import {
  PENDING_SETTINGS_DIR,
  buildPendingSettingsPayload,
  combinePendingSettingsPayloads,
  parsePendingSettingsPayload,
  pendingSettingsFileName,
} from "../../core/pendingSettingsMerge";
import {
  TRAVEL_DISTANCE_DISMISSED_FILE,
  parseTravelDistanceDismissed,
  runTravelCues,
  type TravelDistanceProposal,
} from "../../core/travelCues";
import { parseLocation, type Location } from "../../models/location";
import type { Character } from "../../models/character";
import type { IdentityCueStats, TravelStageStats } from "../../core/factContradiction";
import { runIdentityCues } from "../../core/identityCues";
import { withLineNumbers, type Chunk } from "../../core/chunker";
import {
  buildFactVerifyIssue,
  buildKnownCharacterTable,
  describeCandidateTypes,
  describeFactRun,
  linesAround,
  type KnownCharacterTable,
} from "../../core/factContradiction";
import {
  afterlifeMarksFromCharacters,
  factsFromCharacters,
} from "../../core/factsFromRecords";
import {
  buildFactContradictionIssue,
  withSimilarAllowedNote,
  candidateSidesOf,
  collectFactsFromChunk,
  factVerifyPromptVersion,
  factVerifySourceOf,
  settleVerifyOutcome,
  deathVerifyMaterialOf,
  knowledgeVerifyMaterialOf,
  identityVerifyMaterialOf,
  lineTextOf,
  parseFactJsonObject,
  TOPIC_CARRY_LIMIT,
  travelVerifyMaterialOf,
  VERIFY_CONTEXT_LINES,
  type FactContradictionIssue,
  type FactPlace,
} from "../../core/factContradictionFlow";
import {
  findCandidatesExceptAllowed,
  postDeathStageStats,
  type AfterlifeMark,
  type DeathStageStats,
} from "../../core/contradictionMatch";
import {
  describeStoryFactRejections,
  type RejectedStoryFact,
} from "../../core/storyFactValidation";
import {
  describeVerifyResults,
  parseVerifyOutcome,
  undecidedOutcome,
  type VerifyOutcome,
} from "../../core/contradictionVerifyValidation";
import {
  buildStoryFactExtractPrompt,
  STORY_FACT_EXTRACT_SCHEMA,
  STORY_FACT_EXTRACT_SYSTEM_PROMPT,
  STORY_FACT_EXTRACT_TEMPERATURE,
  STORY_FACT_EXTRACT_VERSION,
} from "../../prompts/storyFactExtract";
import {
  buildContradictionVerifyPrompt,
  CONTRADICTION_VERIFY_SCHEMA,
  CONTRADICTION_VERIFY_SYSTEM_PROMPT,
  CONTRADICTION_VERIFY_TEMPERATURE,
  type VerifyRejectReason,
} from "../../prompts/contradictionVerify";
import {
  ALLOWED_FACT_CONTRADICTIONS_FILE,
  parseAllowedFactContradictionSet,
  type AllowedFactContradiction,
} from "../../models/allowedFactContradiction";
import {
  McpToolError,
  SETTINGS_SUBDIRS,
  chapterLabelOf,
  chunkFromId,
  chunkIdOf,
  chunksOfWorkFile,
  describeError,
  listBodyFiles,
  readBody,
  readSettingsRecords,
  selectChunks,
  readSettingsFileStrict,
} from "./shared";
import { ollamaGenerate } from "./ollama";
import { askSampling } from "./sampling";
import {
  assertRunner,
  describeOutcome,
  failureSummaryOf,
  type FailureGroup,
  claudeNote,
  temperatureFor,
  validateWith,
  type RunnerKind,
  timeoutMsOf,
} from "./run";

/**
 * 矛盾検知（事実の照合）を外から呼ぶ——設計書6.88 の**評価セット**（第5段）。
 *
 * ## なぜ口を開けたのか
 *
 * 6.88 は 0.46.0〜0.46.3 で4段まで実装され、**製品では動いていた**。
 * ところが MCP の feature 一覧に無かったため `scripts/measure.mjs` から
 * 呼べず、**効くのかどうかを一度も測れていなかった**（2026-09-18 の測定は
 * 古いほうの道（P-12）だけを測っている）。ここはその測る道である。
 *
 * ## 判定のロジックは書き直さない
 *
 * 通る部品は製品とまったく同じである——抽出（P-37）・検算
 * （`core/storyFactValidation.ts`）・機械照合（`core/contradictionMatch.ts`）・
 * 判定（P-12b）。**写しを作ると、製品と測定がずれる**（CLAUDE.md の
 * 「繰り返し起きた失敗」5）。ここがするのは、ファイルを読んで順に呼ぶことだけ。
 *
 * ## P-12（`contradiction`）とは別の feature である
 *
 * **許可も別に要る。** `contradiction` を許したことは、こちらを許したことに
 * ならない——通るプロンプトも、本文が出る回数も違う。古い道具名の
 * 読み替え表（`LEGACY_TOOL_KEYS`）にも足さない（そんな道具は無かった）。
 *
 * ## 作品ぜんたいを一度に見る
 *
 * **`filePath` は任意である。** 6.88 の値打ちは**話をまたいで事実を追う**
 * ところにあり（第2話で折った足が、第4話でどちらのギプスか）、
 * 1話ずつ回すとその型は原理的に拾えない。省略すると作品ぜんたいを見る。
 */

const VALIDATE_WITH = validateWith("factContradiction");

/** 読み込んだ材料。**AIを呼ぶ前に揃うものだけ** */
interface FactWorkContext {
  table: KnownCharacterTable;
  /** 既にある人物レコードから組んだ事実（設計書6.88.5の第2段） */
  recordFacts: StoryFact[];
  /** 設定資料の宿り（心と体の記録）の印。「死亡後の登場」から外す人物（製品と同じ） */
  afterlives: AfterlifeMark[];
  /** 人物の記録（モブを除く）。体と心の照合が心と体の記録を読む（製品と同じ） */
  characters: Character[];
  /** 場所の記録。移動の照合の所要時間の表と、所在の引き当てに使う（製品と同じ） */
  locations: Location[];
  /** 本文を読む順のファイル（相対パス）。移動の照合の時計に使う */
  files: string[];
  chunks: Array<{ chunkId: string; chunk: Chunk; chapterLabel: string }>;
  /** 内訳から話数が引けないときの落とし先 */
  chapterByFile: Map<string, number | null>;
  chapterLabelByFile: Map<string, string>;
  /** 読めなかった設定資料の件数（黙って直さない） */
  unreadableSettings: number;
  /** 本文そのものを読めなかったファイルと、その理由 */
  unreadableFiles: Array<{ filePath: string; reason: string }>;
}

export interface FactContradictionInput {
  folder: string;
  /** 省略すると作品ぜんたい。**話をまたぐ食い違いは、絞ると拾えない** */
  filePath?: string;
  numCtx: number;
  chunkIndex?: number;
}

/**
 * 人物レコードと本文のチャンクを揃える。
 *
 * **設定資料が無くても走る。** 事実は本文から抜けるので、資料は
 * 「あれば混ぜる」材料にすぎない（製品と同じ）。
 */
function loadFactWork(input: FactContradictionInput): FactWorkContext {
  const loaded = readSettingsRecords(
    input.folder,
    SETTINGS_SUBDIRS.characters,
    parseCharacter
  );
  // モブは資料が薄く、対応表を太らせるだけなので外す（製品と揃える）
  const characters = loaded.records.filter((character) => !character.isMob);
  const table = buildKnownCharacterTable(characters);

  const files =
    input.filePath !== undefined && input.filePath.trim()
      ? [input.filePath.trim()]
      : listBodyFiles(input.folder);
  if (files.length === 0) {
    throw new McpToolError(
      `検知できる本文がありません: ${input.folder}（本文/ の下に .txt か .md を置いてください）`
    );
  }

  const chunks: FactWorkContext["chunks"] = [];
  const chapterByFile = new Map<string, number | null>();
  const chapterLabelByFile = new Map<string, string>();
  const unreadableFiles: FactWorkContext["unreadableFiles"] = [];

  for (const filePath of files) {
    let built: ReturnType<typeof chunksOfWorkFile>;
    try {
      built = chunksOfWorkFile(input.folder, filePath, input.numCtx);
    } catch (error) {
      // **1つ読めなくても止めない**（製品と同じ）。理由は残す
      unreadableFiles.push({ filePath, reason: describeError(error) });
      continue;
    }
    for (const chunk of built.chunks) {
      const label = chapterLabelOf(chunk);
      if (!chapterLabelByFile.has(filePath)) {
        chapterLabelByFile.set(filePath, label);
        chapterByFile.set(filePath, chunk.chapterStart);
      }
      chunks.push({
        chunkId: chunkIdOf(filePath, chunk, built.maxChars),
        chunk,
        chapterLabel: label,
      });
    }
  }

  // 場所の記録は読めなくても止めない（無ければ移動の照合をしないだけ。製品と同じ）
  const locations = readSettingsRecords(
    input.folder,
    SETTINGS_SUBDIRS.locations,
    parseLocation
  );

  return {
    table,
    recordFacts: factsFromCharacters(characters),
    afterlives: afterlifeMarksFromCharacters(characters),
    characters,
    locations: locations.records,
    files: files.filter(
      (filePath) => !unreadableFiles.some((entry) => entry.filePath === filePath)
    ),
    // `chunkIndex` は**切り終えた並びの何番目か**（`selectChunks` と同じ数え方）
    chunks: selectFrom(chunks, input.chunkIndex),
    chapterByFile,
    chapterLabelByFile,
    unreadableSettings: loaded.unreadable + locations.unreadable,
    unreadableFiles,
  };
}

/**
 * `chunkIndex` の絞り込み。
 *
 * `selectChunks` と同じ断り方をするために、いったんチャンクの並びへ戻す
 * ——断り文句を写すと、片方だけが古くなる。
 */
function selectFrom<T extends { chunk: Chunk }>(
  items: T[],
  chunkIndex?: number
): T[] {
  if (chunkIndex === undefined) return items;
  selectChunks(
    items.map((item) => item.chunk),
    chunkIndex
  );
  return [items[chunkIndex]];
}

/* ── プロンプトを組む ───────────────────────────────────── */

export interface FactExtractChunkPrompt {
  chunkId: string;
  index: number;
  chapterLabel: string;
  chars: number;
  userPrompt: string;
}

export interface FactContradictionPromptResult {
  /** 事実の抽出（P-37）の版。**ここが返すプロンプトの版である** */
  promptVersion: string;
  /**
   * 判定（P-12b）の版。
   *
   * **この道は2つのプロンプトを通る。** 片方の版しか記録に残さないと、
   * あとから「前 → 後」を並べても何が変わったのかが分からない。
   */
  verifyPromptVersion: string;
  systemPrompt: string;
  schema: unknown;
  /** 製品がこのプロンプトで使う温度（`prompts/*.ts`）。**写しを持たない** */
  temperature: number;
  validateWith: string;
  /** 対応表に載せた人物の数。0なら本文の表記のまま扱う */
  knownCharacters: number;
  /** **これは第1段だけである**と断る */
  note: string;
  chunks: FactExtractChunkPrompt[];
  unreadableFiles: Array<{ filePath: string; reason: string }>;
}

/**
 * 事実を抜く（P-37）プロンプトを、チャンクごとに組む。
 *
 * **ここで返せるのは第1段だけである。** 機械照合は**作品ぜんたいの事実が
 * 揃ってから**でないと動かず、判定（P-12b）はその候補を見て初めて組める。
 * `novel.run`（runner: ollama／sampling）は4段を続けて通す。
 *
 * **既知の topic は空で組む。** 製品は前のチャンクで出た topic を次へ渡すが、
 * ここは全チャンクを先に組むので渡しようがない。topic は「同じ事柄に同じ語を
 * 付けさせる」ための助けであって、答えの正しさを決めるものではない。
 */
export function factContradictionPrompt(
  input: FactContradictionInput
): FactContradictionPromptResult {
  const context = loadFactWork(input);
  return {
    promptVersion: STORY_FACT_EXTRACT_VERSION,
    // 移動の照合・体と心の照合・死亡後の登場・知識の候補だけ文面が違う（travel・identity・death・knowledge）。どの版も読める形で残す
    verifyPromptVersion: `${factVerifyPromptVersion("travel")}|${factVerifyPromptVersion("identity")}|${factVerifyPromptVersion("death")}|${factVerifyPromptVersion("knowledge")}`,
    systemPrompt: STORY_FACT_EXTRACT_SYSTEM_PROMPT,
    schema: STORY_FACT_EXTRACT_SCHEMA,
    temperature: STORY_FACT_EXTRACT_TEMPERATURE,
    validateWith: VALIDATE_WITH,
    knownCharacters: context.table.entries.length,
    note:
      "本文から「事実」を取り出す段（P-37）のプロンプトです。" +
      "食い違いの照合と判定は拡張機能側が行うため、" +
      "この段の応答だけでは矛盾は出ません（novel.run が4段と、移動の照合の手がかり" +
      "（P-51 本文の距離・P-52 場面の頭の時の経過）と、体と心の照合（P-53 場面の体と心。" +
      "心と体の記録がある作品だけ）を続けて通します）。",
    chunks: context.chunks.map((item) => ({
      chunkId: item.chunkId,
      index: item.chunk.index,
      chapterLabel: item.chapterLabel,
      chars: item.chunk.text.length,
      userPrompt: promptForChunk(context, item, []),
    })),
    unreadableFiles: context.unreadableFiles,
  };
}

function promptForChunk(
  context: FactWorkContext,
  item: FactWorkContext["chunks"][number],
  knownTopics: string[]
): string {
  return buildStoryFactExtractPrompt({
    chunkText: withLineNumbers(item.chunk),
    chapterLabel: item.chapterLabel,
    chapterNumber: item.chunk.chapterStart,
    knownCharacters: context.table.entries,
    knownTopics,
  });
}

/* ── 1チャンクぶんの検算 ────────────────────────────────── */

export interface FactContradictionValidateResult {
  chunkId: string;
  chapterLabel: string;
  /** 受理した事実。行は元のファイルへ戻してある */
  accepted: StoryFact[];
  rejected: RejectedStoryFact[];
  rejectionNote: string;
  note: string;
}

/**
 * P-37 の応答を、製品と同じ検算に掛ける。
 *
 * **ここで出るのは事実であって、矛盾ではない。** 照合には作品ぜんたいの
 * 事実が要るので、1チャンクだけでは決められない——そう断って返す。
 */
export function factContradictionValidate(input: {
  folder: string;
  chunkId: string;
  response: string;
}): FactContradictionValidateResult {
  const chunk = chunkFromId(input.folder, input.chunkId);
  const raw = parseFactJsonObject(input.response);
  if (!raw) {
    throw new McpToolError(
      "応答を読み取れませんでした（事実の抽出のスキーマに沿っていません。JSONの形か、項目が合っていません）。"
    );
  }
  const loaded = readSettingsRecords(
    input.folder,
    SETTINGS_SUBDIRS.characters,
    parseCharacter
  );
  const table = buildKnownCharacterTable(
    loaded.records.filter((character) => !character.isMob)
  );
  const got = collectFactsFromChunk({ raw, chunk, table });
  return {
    chunkId: input.chunkId,
    chapterLabel: chapterLabelOf(chunk),
    accepted: got.accepted,
    rejected: got.rejected,
    rejectionNote: describeStoryFactRejections(got.rejected),
    note:
      "取り出した事実です（矛盾ではありません）。" +
      "食い違いの照合には作品ぜんたいの事実が要るので、novel.run を使ってください。",
  };
}

/* ── 4段を通す ──────────────────────────────────────────── */

/** ファイルごとにまとめた結果。**`contradiction` と同じ並びにしてある** */
export interface FactContradictionFileResult {
  /** ファイルの相対パス。**`chunkId` の位置に置く**（集計が同じ形で読める） */
  chunkId: string;
  chapterLabel: string;
  accepted: FactContradictionIssue[];
  /** 判定（P-12b）で取り下げた候補 */
  rejected: Array<{ reason: string; excerpt: string; explanation: string }>;
}

export interface FactContradictionRunInput extends FactContradictionInput {
  runner: RunnerKind;
  endpoint?: string;
  model?: string;
  allowRemote?: boolean;
  temperature?: number;
  /** 1回の呼び出しを待つ秒数（`run.ts` の `RunnerContext.timeoutSeconds`） */
  timeoutSeconds?: number;
}

export type FactContradictionRunOutcome =
  | {
      runner: "claude";
      note: string;
      systemPrompt: string;
      schema: unknown;
      temperature: number;
      validateWith: string;
      chunks: FactExtractChunkPrompt[];
    }
  | {
      runner: "ollama" | "sampling";
      note: string;
      model: string;
      /** 2段のどちらも同じ値で回す。**明示されたときはその値** */
      temperature: { extract: number; verify: number };
      results: FactContradictionFileResult[];
      failures: Array<{ chunkId: string; reason: string }>;
      /** 失敗を理由ごとに畳んだもの（`run.ts` の `summarizeFailures`）。失敗した回だけ付く */
      failureSummary?: FailureGroup[];
      /**
       * 本文から読んだ距離を置いた承認待ちのファイル（作品フォルダーからの相対パス。
       * 設計書6.88.13）。作者が「設定資料更新分反映」で採るまで台帳は変わらない
       */
      pendingProposals: string[];
      /** 工程ごとの数（どこで減ったのかが分からないと、直す場所が決まらない） */
      stages: {
        chunks: number;
        acceptedFacts: number;
        recordFacts: number;
        rejectedFacts: number;
        rejectionNote: string;
        candidates: number;
        /** 作者が「意図的」と登録してあったので、判定へ送らず出さなかった候補（設計書6.88.8） */
        allowedSkipped: number;
        candidateNote: string;
        kept: number;
        verifyNote: string;
        /** 移動の照合の工程ごとの件数（所在→場所に引けた→時計に載った、表の組） */
        travel: TravelStageStats;
        /**
         * 体と心の照合の件数（設計書6.88.14）。心と体の記録の組・訊いたチャンク・場面の読み
         * （捨てた数）・本文の遷移・付け替えた心の項目・記録の無い組
         */
        identity: IdentityCueStats;
        /**
         * 死亡と死亡後の登場の突き合わせの内訳（`postDeathStageStats`）。死亡の事実・外した人物・
         * 死亡後の事実・候補・「死亡」の出来事でない死の事実・id に結べなかった主語
         */
        death: DeathStageStats;
      };
      unreadableFiles: Array<{ filePath: string; reason: string }>;
    };

/**
 * 作者が［これは意図的］とした食い違いの登録（容認リスト。設計書6.88.8）。
 * 製品と同じファイルを同じ読み方で読む。**壊れていたら止める**——空として進めると、
 * 作者が外した食い違いが黙って戻る
 */
function readAllowed(folder: string): AllowedFactContradiction[] {
  try {
    const raw = readSettingsFileStrict(folder, ALLOWED_FACT_CONTRADICTIONS_FILE);
    if (raw === undefined) return [];
    return parseAllowedFactContradictionSet(raw).entries;
  } catch (error) {
    throw new McpToolError(
      `設定/${ALLOWED_FACT_CONTRADICTIONS_FILE} を読めませんでした: ${describeError(error)}`
    );
  }
}

export async function factContradictionRun(
  input: FactContradictionRunInput
): Promise<FactContradictionRunOutcome> {
  // **省略を既定で埋めない**（設計書6.87.8 の5）
  assertRunner(input.runner);

  if (input.runner === "claude") {
    const prompts = factContradictionPrompt(input);
    return {
      runner: "claude",
      // **4段のうち1段しか渡せないことを黙らない**
      note: `${claudeNote(VALIDATE_WITH)} ${prompts.note}`,
      systemPrompt: prompts.systemPrompt,
      schema: prompts.schema,
      temperature: temperatureFor(input, prompts.temperature),
      validateWith: VALIDATE_WITH,
      chunks: prompts.chunks,
    };
  }

  const context = loadFactWork(input);
  // AI を呼ぶ前に読む（壊れていたら、送る前に止める。製品と同じ）
  const allowed = readAllowed(input.folder);
  const ask = askerOf(input);

  /* ── 第1段：本文から事実を抜く（P-37）───────────────── */
  const facts: StoryFact[] = [];
  const places = new Map<string, FactPlace>();
  const rejected: RejectedStoryFact[] = [];
  const knownTopics: string[] = [];
  const failures: Array<{ chunkId: string; reason: string }> = [];
  const models = new Set<string>();

  for (const item of context.chunks) {
    try {
      const reply = await ask({
        systemPrompt: STORY_FACT_EXTRACT_SYSTEM_PROMPT,
        // 直近のものだけを渡す（指示だけが太らないように。製品と同じ）
        userPrompt: promptForChunk(
          context,
          item,
          knownTopics.slice(-TOPIC_CARRY_LIMIT)
        ),
        schema: STORY_FACT_EXTRACT_SCHEMA,
        temperature: temperatureFor(input, STORY_FACT_EXTRACT_TEMPERATURE),
      });
      models.add(reply.model);
      const raw = parseFactJsonObject(reply.text);
      if (!raw) throw new McpToolError("応答を読み取れません（JSONの形ではありません）");

      const got = collectFactsFromChunk({
        raw,
        chunk: item.chunk,
        table: context.table,
        chapterOfFile: (filePath) => context.chapterByFile.get(filePath) ?? null,
      });
      facts.push(...got.accepted);
      for (const [id, place] of got.places) places.set(id, place);
      rejected.push(...got.rejected);
      for (const topic of got.topics) {
        if (!knownTopics.includes(topic)) knownTopics.push(topic);
      }
    } catch (error) {
      // **1つ失敗しても全体を止めない**（製品と同じ）
      failures.push({ chunkId: item.chunkId, reason: describeError(error) });
    }
  }

  /* ── 第2・3段：機械照合（**AIを使わない**。設計書6.88.6）───── */
  /** 本文は1回だけ読む（時計と判定の両方が引く） */
  const sourceCache = new Map<string, string | undefined>();
  /** 移動の照合の手がかり（P-51・P-52）・体と心の照合（P-53）と、距離の提案を置くときの失敗 */
  const travelFailures: Array<{ chunkId: string; reason: string }> = [];
  /*
    移動の照合の材料（所要時間の表・所在・時計）と、AIの手がかり（P-51 本文の距離・
    P-52 場面の頭の時の経過。設計書6.88.13）。**製品と同じ関数で回す**——ここがするのは
    AIの呼び方を渡すことと、距離の提案を承認待ちへ書くことだけ
  */
  /** 時計・場面の読み・年齢の引き算が引く本文（事実の置き場所と同じファイル名） */
  const episodes = context.files.map((filePath) => ({
    filePath,
    chapter: context.chapterByFile.get(filePath) ?? null,
    text: readSourceCached(input.folder, filePath, sourceCache) ?? "",
  }));
  const cues = await runTravelCues({
    locations: context.locations,
    facts,
    places,
    episodes,
    chunks: context.chunks.map((item) => item.chunk),
    // 作者が拡張機能の提案パネルで見送った距離は、ここでも提案も照合もしない（製品と同じ）
    dismissedKeys: readTravelDistanceDismissedFs(input.folder),
    ask: async (request) => {
      try {
        const reply = await ask({
          systemPrompt: request.systemPrompt,
          userPrompt: request.userPrompt,
          schema: request.schema,
          temperature: temperatureFor(input, request.temperature),
        });
        models.add(reply.model);
        const raw = parseFactJsonObject(reply.text);
        if (!raw) throw new McpToolError("応答を読み取れません（JSONの形ではありません）");
        return raw;
      } catch (error) {
        // 1回の失敗で全体を止めない（数えるのは runTravelCues。理由はここで残す）。
        // 抽出のチャンクの失敗とは別に持つ（チャンクの「何件できたか」の数を狂わせない）
        travelFailures.push({
          chunkId: request.stage === "distance" ? "移動の照合：本文の距離" : "移動の照合：場面の頭の時の経過",
          reason: describeError(error),
        });
        return undefined;
      }
    },
  });
  const travel = cues.material;
  const pendingFiles = stageTravelProposalsFs(input.folder, cues.proposals, travelFailures);
  cues.stats.proposedLocations = pendingFiles.length;
  /*
    体と心の照合（P-53。設計書6.88.14）。**製品と同じ関数で回す**——ここがするのは
    AIの呼び方を渡すことだけ。心と体の記録が無い作品では AI を呼ばない（作者の判断①）
  */
  const identity = await runIdentityCues({
    characters: context.characters,
    facts,
    places,
    episodes,
    chunks: context.chunks.map((item) => item.chunk),
    ask: async (request) => {
      try {
        const reply = await ask({
          systemPrompt: request.systemPrompt,
          userPrompt: request.userPrompt,
          schema: request.schema,
          temperature: temperatureFor(input, request.temperature),
        });
        models.add(reply.model);
        const raw = parseFactJsonObject(reply.text);
        if (!raw) throw new McpToolError("応答を読み取れません（JSONの形ではありません）");
        return raw;
      } catch (error) {
        // 1回の失敗で全体を止めない（数えるのは runIdentityCues。理由はここで残す）
        travelFailures.push({ chunkId: "体と心の照合：場面の体と心", reason: describeError(error) });
        return undefined;
      }
    },
  });
  // 場面の表示用の事実の場所を足す（候補の飛び先。事実の列には入れない。製品と同じ）
  for (const [id, place] of identity.scenePlaces) places.set(id, place);
  // 照合へ渡す本文の事実は、心の項目を付け替え・外したあとの写し（作者の判断⑥。製品と同じ）
  const matchFacts = [...identity.facts, ...context.recordFacts];
  // 作者が［これは意図的］とした食い違いは、判定へ送らず出さない（設計書6.88.8。製品と同じ）
  /** 人物を名前で出すための表（候補の理由・内訳の `stages.death`・確かめへ渡す材料） */
  const nameById = new Map(context.characters.map((character) => [character.id, character.name]));
  const { candidates, matchedKeys } = findCandidatesExceptAllowed(
    {
      facts: matchFacts,
      transitions: identity.transitions,
      scenes: identity.scenes,
      dwellings: identity.dwellings,
      // 心と体の記録が無い作品では `identity.names` が空なので、人物の表を下に敷く（製品と同じ）
      names: new Map([...nameById, ...identity.names]),
      // 設定資料の宿りの印でも幽霊・転生・憑依を外す（製品と同じ）
      afterlives: context.afterlives,
      travelTimes: travel.travelTimes,
      whereabouts: travel.whereabouts,
      // 年齢と経った年数の引き算（6.88.6。製品と同じ関数）
      ageVerdicts: judgeAges({
        facts: identity.facts,
        places,
        episodes,
        characters: context.characters,
      }),
    },
    allowed.map((entry) => entry.key)
  );
  const allowedSkipped = matchedKeys.length;
  const allowedHits = new Set(matchedKeys);
  const factById = new Map([...matchFacts, ...identity.sceneFacts].map((fact) => [fact.id, fact]));

  /* ── 第4段：候補を1件ずつ確かめる（P-12b）───────────── */
  const issuesByFile = new Map<string, FactContradictionIssue[]>();
  const rejectedByFile = new Map<
    string,
    FactContradictionFileResult["rejected"]
  >();
  const verifyRejected: Array<{ reason?: VerifyRejectReason }> = [];
  let verifyUndecided = 0;
  /** 確かめられなかったので出さなかった候補（topic を寄せたもの） */
  let verifyWithheld = 0;

  for (const candidate of candidates) {
    const sides = candidateSidesOf({ candidate, factById, places });
    // 両側とも資料由来なら本文の飛び先が無い（製品と同じく、いまは出せない）
    if (!sides) continue;

    const source = readSourceCached(input.folder, sides.place.filePath, sourceCache);
    const rightLineText = sides.rightInBody
      ? lineTextOf(source, sides.place.line)
      : undefined;
    const issue = buildFactVerifyIssue({
      candidate,
      left: sides.left,
      right: sides.right,
      rightLineText,
      reassigned: identity.reassigned,
    });

    // 移動の照合の候補だけ、所要時間・コードの読み・前側の前後を添える（travel 1.0。製品と同じ関数）
    const leftPlace = places.get(sides.left.id);
    const travel = travelVerifyMaterialOf({
      candidate,
      leftPlace,
      leftSourceText: leftPlace
        ? readSourceCached(input.folder, leftPlace.filePath, sourceCache)
        : undefined,
      rightPlace: sides.place,
      rightLineText,
      // 判定へ渡す時の手がかりも、時計に入れた AI の読みと同じもの（製品と同じ）
      aiMarkers: cues.material.aiMarkers,
    });

    let outcome: VerifyOutcome;
    try {
      const reply = await ask({
        systemPrompt: CONTRADICTION_VERIFY_SYSTEM_PROMPT,
        userPrompt: buildContradictionVerifyPrompt({
          chapterLabel: context.chapterLabelByFile.get(sides.place.filePath) ?? "",
          contextWithLineNumbers: source
            ? linesAround(source, sides.place.line, VERIFY_CONTEXT_LINES)
            : "",
          excerpt: issue.excerpt,
          settingSays: issue.settingSays,
          textSays: issue.textSays,
          category: issue.category,
          // **前側の話数を渡す。** 検証は「まだ明かされていない」を
          // 見分けるのにこれを使う（前側が後の話なら怪しむ）
          settingKnownAt:
            sides.left.chapter !== null ? `第${sides.left.chapter}話` : "",
          source: factVerifySourceOf(candidate),
          travel,
          // 体と心の照合の候補だけ、心と体の記録とコードの読みを添える（identity 1.0。製品と同じ関数）
          identity: identityVerifyMaterialOf(candidate),
          // 死亡後の登場の候補だけ、コードの読みと死亡の箇所の前後を添える（death 1.0。製品と同じ関数）
          death: deathVerifyMaterialOf({
            candidate,
            leftPlace,
            leftSourceText: leftPlace
              ? readSourceCached(input.folder, leftPlace.filePath, sourceCache)
              : undefined,
            rightPlace: sides.place,
          }),
          // 知識の照合の候補だけ、口にした人物・コードの読み・口にした所の前後を添える（knowledge 1.0。製品と同じ関数）
          knowledge: knowledgeVerifyMaterialOf({
            candidate,
            leftPlace,
            leftSourceText: leftPlace
              ? readSourceCached(input.folder, leftPlace.filePath, sourceCache)
              : undefined,
            names: nameById,
          }),
        }),
        schema: CONTRADICTION_VERIFY_SCHEMA,
        temperature: temperatureFor(input, CONTRADICTION_VERIFY_TEMPERATURE),
      });
      models.add(reply.model);
      outcome = parseVerifyOutcome(reply.text);
    } catch (error) {
      // **判定できなかったら通す。** 通信の失敗で本物の候補を消さない
      outcome = undecidedOutcome(`判定できませんでした（${describeError(error)}）`);
    }

    // コードで決まっていること（年齢の引き算・確かめが要る候補）を当てる（製品と同じ関数）
    outcome = settleVerifyOutcome(candidate, outcome);
    if (outcome.undecided && !outcome.keep) {
      verifyWithheld++;
      continue;
    }
    if (outcome.undecided) verifyUndecided++;
    if (!outcome.keep) {
      verifyRejected.push({ reason: outcome.reason });
      push(rejectedByFile, sides.place.filePath, {
        reason: outcome.reason ?? "理由なし",
        excerpt: issue.excerpt,
        explanation: outcome.explanation,
      });
      continue;
    }
    push(
      issuesByFile,
      sides.place.filePath,
      // 外れた登録に似ていれば、そう添える（製品と同じ関数。台帳 D0077）
      withSimilarAllowedNote(
        buildFactContradictionIssue({
          candidate,
          sides,
          rightLineText,
          explanation: outcome.explanation,
          reassigned: identity.reassigned,
          names: nameById,
        }),
        allowed,
        allowedHits
      )
    );
  }

  const kept = [...issuesByFile.values()].reduce(
    (total, list) => total + list.length,
    0
  );
  const rejectionNote = describeStoryFactRejections(rejected);
  const verifyNote = describeVerifyResults(verifyRejected, verifyUndecided, verifyWithheld);
  const candidateNote = describeCandidateTypes(candidates);

  const files = new Set([...issuesByFile.keys(), ...rejectedByFile.keys()]);
  const results: FactContradictionFileResult[] = [...files]
    .sort((left, right) => left.localeCompare(right, "ja"))
    .map((filePath) => ({
      chunkId: filePath,
      chapterLabel: context.chapterLabelByFile.get(filePath) ?? "",
      accepted: issuesByFile.get(filePath) ?? [],
      rejected: rejectedByFile.get(filePath) ?? [],
    }));

  return {
    runner: input.runner,
    /*
      **どこで減ったのかを、報告の1行に出す**（`describeFactRun`。製品の
      ログと同じ文）。この道は工程が4つあり、件数だけでは
      「本当に無い」のか「どこかで消しすぎている」のかが切り分けられない。
    */
    note: `${describeOutcome({
      done: context.chunks.length - failures.length,
      failed: failures.length,
      where:
        input.runner === "ollama"
          ? "手元の Ollama で"
          : "呼び出し元に考えてもらい、",
      aside:
        input.runner === "ollama"
          ? "原稿はこの機械から出ていません"
          : "本文は呼び出し元へ渡っており、その先は呼び出し元の設定によります",
      failures,
    })} ${describeFactRun({
      chunksDone: context.chunks.length - failures.length,
      chunksTotal: context.chunks.length,
      skippedChunks: 0,
      failedChunks: failures.length,
      acceptedFacts: facts.length,
      recordFacts: context.recordFacts.length,
      rejectedFacts: rejected.length,
      rejectionNote,
      candidates: candidates.length,
      allowedSkipped,
      candidateNote,
      kept,
      verifyNote,
      cancelled: false,
      travel: travel.stats,
      identity: identity.stats,
    })}`,
    // **何で回したかを残す**（`num_ctx` と同じ扱い。6.87.16）
    temperature: {
      extract: temperatureFor(input, STORY_FACT_EXTRACT_TEMPERATURE),
      verify: temperatureFor(input, CONTRADICTION_VERIFY_TEMPERATURE),
    },
    model:
      models.size > 0
        ? [...models].join(" / ")
        : (input.model ?? "（不明）"),
    results,
    failures: [...failures, ...travelFailures],
    // 理由ごとの要約（チャンクを回すほかの道と同じ形。設計書6.87.15 の柱2の4）
    ...failureSummaryOf([...failures, ...travelFailures]),
    pendingProposals: pendingFiles,
    stages: {
      chunks: context.chunks.length,
      acceptedFacts: facts.length,
      recordFacts: context.recordFacts.length,
      rejectedFacts: rejected.length,
      rejectionNote,
      candidates: candidates.length,
      allowedSkipped,
      candidateNote,
      kept,
      verifyNote,
      travel: travel.stats,
      identity: identity.stats,
      // 照合器と同じ入力・同じ判定で数える（26b で死亡後の登場が候補にならなかった原因を追うため）
      death: postDeathStageStats(
        {
          facts: matchFacts,
          transitions: identity.transitions,
          afterlives: context.afterlives,
        },
        (subject) => nameById.get(subject) ?? subject
      ),
    },
    unreadableFiles: context.unreadableFiles,
  };
}

/** 行き先を1つの呼び方に揃える（`runByRunner` は2段に分かれた道を回せない） */
function askerOf(
  input: FactContradictionRunInput
): (params: {
  systemPrompt: string;
  userPrompt: string;
  schema: unknown;
  /** その段のプロンプトの温度。**段ごとに違いうる**ので、ここで決めない */
  temperature: number;
}) => Promise<{ text: string; model: string }> {
  if (input.runner === "sampling") {
    return async (params) => {
      const reply = await askSampling({
        folder: input.folder,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        temperature: params.temperature,
      });
      return { text: reply.text, model: reply.model };
    };
  }
  const model = input.model;
  if (!model) {
    throw new McpToolError("runner が ollama のときは model が要ります。");
  }
  return async (params) => {
    const response = await ollamaGenerate({
      endpoint: input.endpoint,
      model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      schema: params.schema,
      numCtx: input.numCtx,
      allowRemote: input.allowRemote,
      timeoutMs: timeoutMsOf(input.timeoutSeconds),
      // **段ごとの値を、呼ぶ側から受け取る**（製品の `prompts/*.ts` の値）
      temperature: params.temperature,
    });
    return { text: response.text, model: response.model };
  };
}

/**
 * 本文から読んだ距離の案を、承認待ち（`.aiwriter/pending-settings/`）へ書く（設計書6.88.13）。
 *
 * MCP の束は `vscode` を持てないので、製品の `PendingSettingsUpdateStore.stage` を通らず
 * Node の `fs` で**同じ形と同じ合わせ方**（`buildPendingSettingsPayload`・
 * `combinePendingSettingsPayloads`）を書く（`proposeRecord.ts`・`extractCommit.ts` と同じ考え）。
 *
 * - 同じ場所の案がもうあれば、差し替えずに合わせる
 * - 先の案が壊れていたら、**直さず・上書きせずに**飛ばして失敗に数える（CLAUDE.md 規則2）
 * - 一時ファイルへ書いてから置き換える（拡張機能が書きかけを読まないように）
 *
 * 返すのは置けたファイル（作品フォルダーからの相対パス）。
 */
function readTravelDistanceDismissedFs(folder: string): Set<string> {
  try {
    return parseTravelDistanceDismissed(
      JSON.parse(
        fs.readFileSync(
          nodePath.join(nodePath.resolve(folder), AIWRITER_DIR, "cache", TRAVEL_DISTANCE_DISMISSED_FILE),
          "utf8"
        )
      ) as unknown
    );
  } catch {
    // 無い・読めないときは覚えていないのと同じ（見送った距離がまた提案されるだけ。製品と同じ）
    return new Set();
  }
}

function stageTravelProposalsFs(
  folder: string,
  proposals: readonly TravelDistanceProposal[],
  failures: Array<{ chunkId: string; reason: string }>
): string[] {
  if (proposals.length === 0) return [];
  const directory = nodePath.join(nodePath.resolve(folder), AIWRITER_DIR, PENDING_SETTINGS_DIR);
  const written: string[] = [];
  for (const proposal of proposals) {
    const target = nodePath.join(directory, pendingSettingsFileName(proposal.record));
    try {
      const incoming = buildPendingSettingsPayload("location", proposal.record, {
        source: "fact",
        reason: proposal.reason,
      });
      let payload = incoming;
      if (fs.existsSync(target)) {
        let existing;
        try {
          existing = parsePendingSettingsPayload(JSON.parse(fs.readFileSync(target, "utf8")) as unknown);
        } catch (error) {
          throw new McpToolError(
            `承認待ちの案（${nodePath.basename(target)}）が読めないため、上書きせずに飛ばしました: ${describeError(error)}`
          );
        }
        payload = combinePendingSettingsPayloads(existing, incoming);
      }
      // 製品の出口が読める形かを、書く前に確かめる（製品と同じ検証を通す）
      parsePendingSettingsPayload(JSON.parse(JSON.stringify(payload)) as unknown);
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fs.renameSync(temporary, target);
      written.push(nodePath.relative(nodePath.resolve(folder), target).split(nodePath.sep).join("/"));
    } catch (error) {
      failures.push({
        chunkId: `移動の照合：距離の提案（${proposal.record.name}）`,
        reason: describeError(error),
      });
    }
  }
  return written;
}

/** 本文は1回だけ読む。判定は同じファイルを何度も引く */
function readSourceCached(
  folder: string,
  filePath: string,
  cache: Map<string, string | undefined>
): string | undefined {
  if (cache.has(filePath)) return cache.get(filePath);
  let text: string | undefined;
  try {
    text = readBody(folder, filePath);
  } catch {
    // 読めなければ前後の文脈なしで判定する（候補ごと捨てるよりよい）
    text = undefined;
  }
  cache.set(filePath, text);
  return text;
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

import { memoMarkersOfFolder } from "./memoMarkersOfFolder";
import {
  findIjiDokunCandidatesInFile,
  mixedIjiDokunGroups,
  narrowIjiDokunCandidates,
  type IjiDokunCandidate,
} from "../../core/ijiDokunScan";
import { parseIjiDokunChoiceSet, type IjiDokunChoice } from "../../models/ijiDokunChoice";
import { ijiDokunGroupById } from "../../core/ijiDokunTable";
import {
  describeIjiDokunFinding,
  ijiDokunFindingOf,
  parseIjiDokunAnswers,
  validateIjiDokunAnswers,
} from "../../core/ijiDokunValidation";
import {
  buildIjiDokunJudgePrompt,
  buildIjiDokunJudgeSchema,
  IJI_DOKUN_BATCH_SIZE,
  IJI_DOKUN_JUDGE_SYSTEM_PROMPT,
  IJI_DOKUN_JUDGE_TEMPERATURE,
  IJI_DOKUN_JUDGE_VERSION,
  type IjiDokunQuestion,
} from "../../prompts/ijiDokunJudge";
import { isKeptWord, parseKeepWordSet, type KeepWord } from "../../models/keepWord";
import {
  KEEP_WORDS_FILE,
  listBodyFiles,
  McpToolError,
  readBody,
  readSettingsFile,
  readSettingsFileStrict,
} from "./shared";

/**
 * 「この字で通す」の置き場（`core/ijiDokunChoiceStore.ts` と同じ名前）。
 * あちらは vscode を読むので、MCP からは名前だけを持つ
 */
const IJI_DOKUN_CHOICES_FILE = "iji_dokun_choices.json";
import { ollamaGenerate } from "./ollama";
import { runByRunner, validateWith, type RunnerKind } from "./run";

/**
 * 異字同訓（P-55。設計書6.9.4）を外から呼ぶ。**測定の台本（`scripts/measure.mjs`）が
 * 製品と同じ道で回すための口**でもある（CLAUDE.md の失敗5）。
 *
 * 1話（`filePath`）ずつ見る。1段目（機械）で拾った文を `IJI_DOKUN_BATCH_SIZE` 件ずつ
 * 「回」に分け、回ごとに AI へ訊いて、製品と同じ検算（`validateIjiDokunAnswers`）を通す。
 * 拾い方・作者の「直さない語」・シーンメモの扱いも製品（`features/checkIjiDokun.ts`）と同じ。
 *
 * `chunkId` は「相対パス#b回の番号@1回の件数」（推敲の chunkId と同じく `#` と `@` で
 * 区切る。測定の台本の `filePathOfChunkId` がそのまま話の道を取り出せる形）。
 * 検算はこの id から同じ回の問いを組み直して照らす。
 */

const VALIDATE_WITH = validateWith("ijiDokun");

/**
 * Ollama の `num_ctx` の既定（実装ルール6「必ず明示する」）。1回に送るのは文20件と
 * 組の要点で、多くても4,000字ほど。答えは短い。呼ぶ側が渡せばそちらが勝つ
 */
const DEFAULT_NUM_CTX = 8192;

export interface IjiDokunInput {
  folder: string;
  filePath: string;
  /** 0始まりの回の番号。省略すると全部の回 */
  chunkIndex?: number;
}

function readKeepWords(folder: string): KeepWord[] {
  const raw = readSettingsFile(folder, KEEP_WORDS_FILE);
  if (raw === undefined) return [];
  try {
    return parseKeepWordSet(raw).words;
  } catch {
    return [];
  }
}

/**
 * 作者が［この字で通す］と決めた字（設計書6.9.4）。**壊れていたら止める**——製品と同じく、
 * 空として扱って訊くと、作者が外した字への提案が黙って戻る
 */
function readFixedChoices(folder: string): IjiDokunChoice[] {
  try {
    const raw = readSettingsFileStrict(folder, IJI_DOKUN_CHOICES_FILE);
    if (raw === undefined) return [];
    return parseIjiDokunChoiceSet(raw).choices;
  } catch (error) {
    throw new McpToolError(
      `設定/${IJI_DOKUN_CHOICES_FILE} を読めませんでした: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

/**
 * 作品の中で字が混ざっている組（製品と同じく作品全体で、手がかりの語で絞る前に数える）。
 * 1話ずつ見ても、prompt と validate で同じ回が組み直せるよう、毎回同じ材料から作る
 */
function mixedGroupsOf(folder: string): Set<string> {
  const memoMarkers = memoMarkersOfFolder(folder);
  const usages: IjiDokunCandidate[] = [];
  for (const relative of listBodyFiles(folder)) {
    let text: string;
    try {
      text = readBody(folder, relative);
    } catch {
      // 競合マーカーのあるファイル・読めないファイルは製品と同じく数えない
      continue;
    }
    usages.push(...findIjiDokunCandidatesInFile(text, memoMarkers, { ignoreQuiet: true }));
  }
  return mixedIjiDokunGroups(usages);
}

/** 1話の候補（製品と同じ拾い方・同じ絞り方） */
function candidatesOf(folder: string, filePath: string): IjiDokunCandidate[] {
  const keepWords = readKeepWords(folder);
  const found = findIjiDokunCandidatesInFile(
    readBody(folder, filePath),
    memoMarkersOfFolder(folder)
  ).filter(
    (candidate) => !isKeptWord(candidate.original, keepWords)
  );
  return narrowIjiDokunCandidates(
    found,
    (candidate) => candidate,
    mixedGroupsOf(folder),
    readFixedChoices(folder)
  ).kept;
}

function batchesOf(candidates: readonly IjiDokunCandidate[]): IjiDokunCandidate[][] {
  const batches: IjiDokunCandidate[][] = [];
  for (let at = 0; at < candidates.length; at += IJI_DOKUN_BATCH_SIZE) {
    batches.push(candidates.slice(at, at + IJI_DOKUN_BATCH_SIZE));
  }
  return batches;
}

function questionsOf(batch: readonly IjiDokunCandidate[]): IjiDokunQuestion[] {
  return batch.flatMap((candidate, index) => {
    const group = ijiDokunGroupById(candidate.groupId);
    return group
      ? [
          {
            id: index + 1,
            sentence: candidate.sentence,
            sentenceOffset: candidate.sentenceOffset,
            target: candidate.target,
            kanji: candidate.kanji,
            group,
          },
        ]
      : [];
  });
}

export function ijiDokunChunkIdOf(filePath: string, index: number): string {
  return `${filePath}#b${index}@${IJI_DOKUN_BATCH_SIZE}`;
}

function parseChunkId(chunkId: string): { filePath: string; index: number } {
  const match = /^(.+)#b(\d+)@\d+$/u.exec(chunkId);
  if (!match) {
    throw new McpToolError(`chunkId の形が違います（「相対パス#b回の番号@件数」）: ${chunkId}`);
  }
  return { filePath: match[1], index: Number(match[2]) };
}

/** 1話の回ごとのプロンプト（`chunkIndex` があればその回だけ） */
export function ijiDokunPrompt(input: IjiDokunInput) {
  const candidates = candidatesOf(input.folder, input.filePath);
  const batches = batchesOf(candidates);
  const indexes =
    input.chunkIndex === undefined ? batches.map((_, index) => index) : [input.chunkIndex];
  const chosen = indexes.filter((index) => batches[index] !== undefined);
  return {
    promptVersion: IJI_DOKUN_JUDGE_VERSION,
    systemPrompt: IJI_DOKUN_JUDGE_SYSTEM_PROMPT,
    /**
     * 字の列挙は、この話の全部の回の問いから作る（回ごとの列挙より広いが、
     * 組の照合は検算が回ごとに見る）。外から投げる側が1つのスキーマで回せるように
     */
    schema: buildIjiDokunJudgeSchema(chosen.flatMap((index) => questionsOf(batches[index]))),
    temperature: IJI_DOKUN_JUDGE_TEMPERATURE,
    validateWith: VALIDATE_WITH,
    filePath: input.filePath,
    /** 1段目で拾った文の数（AI を呼ばない数え上げ） */
    candidateCount: candidates.length,
    batchCount: batches.length,
    chunks: chosen.map((index) => {
      const questions = questionsOf(batches[index]);
      return {
        chunkId: ijiDokunChunkIdOf(input.filePath, index),
        questionCount: questions.length,
        userPrompt: buildIjiDokunJudgePrompt({ questions }),
      };
    }),
  };
}

/**
 * 製品と同じ検算。返すのは `{ chunkId, accepted, rejected }`（推敲などと同じ形。
 * 測定の台本がそのまま数えられる）。`accepted` の1件は行・語・修正案と、指摘の3行の文
 */
export function ijiDokunValidate(input: { folder: string; chunkId: string; response: string }) {
  const { filePath, index } = parseChunkId(input.chunkId);
  const batch = batchesOf(candidatesOf(input.folder, filePath))[index];
  if (!batch) {
    throw new McpToolError(`この話にその回はありません（本文が変わったかもしれません）: ${input.chunkId}`);
  }
  const answers = parseIjiDokunAnswers(input.response);
  if (!answers) {
    throw new McpToolError("応答を読み取れませんでした（answers の配列がありません）。");
  }
  const check = validateIjiDokunAnswers(answers, batch);
  return {
    chunkId: input.chunkId,
    accepted: check.accepted.map((accepted) => ({
      ...ijiDokunFindingOf(accepted),
      text: describeIjiDokunFinding(accepted),
    })),
    keptCount: check.keptCount,
    rejected: check.rejected.map((rejected) => ({ id: rejected.id, reason: rejected.reason })),
  };
}

/** 回ごとに AI を撃ち、検算まで通す。Claude（runner: claude）ならプロンプトだけを返す */
export async function ijiDokunRun(
  input: IjiDokunInput & {
    runner: RunnerKind;
    endpoint?: string;
    model?: string;
    allowRemote?: boolean;
    numCtx?: number;
    temperature?: number;
    timeoutSeconds?: number;
  }
) {
  const prompts = ijiDokunPrompt(input);
  // 行き先ごとの分岐は `runByRunner` が持つ（設計書6.87.12）。控えは使わない
  // （製品の鍵は問い1件ずつで、回の束とは合わない）
  const outcome = await runByRunner(
    { ...input, numCtx: input.numCtx ?? DEFAULT_NUM_CTX },
    prompts,
    VALIDATE_WITH,
    (chunkId, responseText) =>
      ijiDokunValidate({ folder: input.folder, chunkId, response: responseText }),
    ollamaGenerate
  );
  return {
    ...outcome,
    candidateCount: prompts.candidateCount,
    batchCount: prompts.batchCount,
  };
}

import { memoMarkersOfFolder } from "./memoMarkersOfFolder";
import * as nodePath from "node:path";
import {
  MAX_ISSUES_PER_1000_CHARS,
  PROOFREAD_SCHEMA,
  PROOFREAD_SYSTEM_PROMPT,
  PROOFREAD_TEMPERATURE,
  PROOFREAD_VERSION,
  buildProofreadPrompt,
  issueBudget,
} from "../../prompts/proofread";
import {
  parseProofreadResult,
  validateProofreadIssues,
  type AcceptedProofreadIssue,
  type RejectedProofreadIssue,
  type ViewpointNarrator,
} from "../../core/proofreadValidation";
import { withLineNumbers, type Chunk } from "../../core/chunker";
import { blankMemoLines } from "../../core/sceneMemo";
import {
  episodeBodySources,
  type EpisodeBodySource,
} from "../../core/episodeChunks";
import {
  describeNarratorNameSlip,
  episodeNarratorOf,
  findNarratorNameSlips,
  resolveWorkNarrator,
  viewpointNarratorsOf,
} from "../../core/narratorNameSlip";
import { hasNarratorMark } from "../../core/narratorMark";
import { findWordMeanings } from "../../core/wordMeaningScan";
import { describeWordMeaning, WORD_MEANING_REASON } from "../../core/wordMeaningTable";
import { parseCharacter, type Character } from "../../models/character";
import {
  workNarratorContextOf,
  type WorkNarratorContext,
} from "../../core/sceneNarrators";
import { parseEpisodeFileName } from "../../core/episodeParser";
import { parsePlotMarkdown } from "../../core/plotDoc";
import { buildStyleNote, collectWorkStyle } from "../../core/workStyleFacts";
import {
  isKeptWord,
  parseKeepWordSet,
  type KeepWord,
} from "../../models/keepWord";
import {
  KEEP_WORDS_FILE,
  McpToolError,
  SETTINGS_SUBDIRS,
  readSettingsRecords,
  chapterLabelOf,
  chunkFromId,
  chunkIdOf,
  chunksOfWorkFile,
  listBodyFiles,
  readBody,
  readPlotMarkdown,
  readSettingsFile,
  selectChunks,
} from "./shared";
import { ollamaGenerate } from "./ollama";
import {
  runByRunner,
  type RunOutcome,
  type RunnerKind,
  validateWith,
} from "./run";

/**
 * 推敲（P-09）を外から呼ぶ（設計書6.87.8 の4）。
 *
 * **並びは製品のまま**（6.87.6 の3）——`collectWorkStyle`／`buildStyleNote` で
 * 作品の書き方をまとめ、`buildProofreadPrompt` へ渡し、応答は
 * `parseProofreadResult` → `validateProofreadIssues` で検算する。
 *
 * **文体メモを省かない。** 渡さずに測ったとき、文語体の作品で漢字ひらきの
 * 指摘が乱発した（実機確認 F-21）。提案の数を減らすのはプロンプトの仕事、
 * 原稿へ入れないのはコードの仕事で、**両方いる。**
 */

const VALIDATE_WITH = validateWith("proofread");

/** 作品の書き方。プロンプトにも検算にも要る */
export interface WorkStyle {
  narrativeStyle: string;
  styleNote: string;
  keepWords: KeepWord[];
  /**
   * 文語体の作品か（`looksArchaicText`）。誤字脱字の検算で、文語の一覧を
   * 効かせるかを決める（R17。製品の `checkTypos.ts` と同じ判定）
   */
  archaic: boolean;
}

/**
 * 作品の書き方をまとめる。
 *
 * **全話を繋いで見る**（製品と同じ）。1話だけでは、語り手の一人称も
 * 文語かどうかも決められない。**シーンメモは落とす**
 * （`splitIntoChunks` が本文から消すのと同じ）。
 */
export function collectStyle(folder: string): WorkStyle {
  const bodies = readWorkSources(folder).map((source) =>
    blankMemoLines(source.body, memoMarkersOfFolder(folder))
  );

  const plot = readPlotMarkdown(folder);
  const narrativeStyle = plot
    ? parsePlotMarkdown(plot).sections.narrativePerson.trim()
    : "";

  const keepWords = readKeepWords(folder);

  const facts = collectWorkStyle({
    bodyText: bodies.join("\n"),
    narrativePerson: narrativeStyle,
    keepWords: keepWords.map((entry) => entry.word),
  });
  const styleNote = buildStyleNote(facts);

  return { narrativeStyle, styleNote, keepWords, archaic: facts.archaic };
}

/** 作者が「直さない」と決めた語。壊れていても直さない・止めない（守る語が無い状態で進む） */
function readKeepWords(folder: string): KeepWord[] {
  const rawKeepWords = readSettingsFile(folder, KEEP_WORDS_FILE);
  if (rawKeepWords === undefined) return [];
  try {
    return parseKeepWordSet(rawKeepWords).words;
  } catch {
    return [];
  }
}

/**
 * 全話の本文を、話ごとに切り出して読む（`filePath` は作品からの相対パス）。
 *
 * 競合マーカーのあるファイル・読めないファイルは外す。**ここで止めない**
 * ——作法や語り手の材料が少し痩せるだけで、推敲そのものはできる。
 */
function readWorkSources(folder: string): EpisodeBodySource[] {
  const sources: EpisodeBodySource[] = [];
  for (const relative of listBodyFiles(folder)) {
    let text: string;
    try {
      text = readBody(folder, relative);
    } catch {
      continue;
    }
    const parsed = parseEpisodeFileName(nodePath.basename(relative));
    sources.push(
      ...episodeBodySources(relative, text, {
        chapterStart: parsed.chapterStart,
        chapterEnd: parsed.chapterEnd,
      })
    );
  }
  return sources;
}

/**
 * 作品の語り手（場面ごとの語り手の断り書きと検算に使う。2026-10-10、設計書6.5.12）。
 *
 * **製品と同じ決め方**——全話を繋ぎ、シーンメモの行を空にした本文で
 * `detectNarrator` を通す（推敲の `viewpointNarratorFor` と同じ材料）。
 */
export function workNarratorContextFor(
  folder: string,
  people: readonly Character[]
): WorkNarratorContext | null {
  return workNarratorContextOf(
    readWorkSources(folder)
      .map((source) => blankMemoLines(source.body, memoMarkersOfFolder(folder)))
      .join("\n"),
    people
  );
}

/** 語り手の名前が地の文に出る所（設計書6.9.2）。1件ぶん */
export interface NarratorSlipResult {
  filePath: string;
  /** ファイルの行番号（1始まり） */
  line: number;
  original: string;
  /** 一人称へ置き換えた形。同じ行に同じ範囲が2か所あれば空 */
  suggestion: string;
  /** 製品の推敲と同じ札 */
  reason: "視点";
  explanation: string;
}

export interface NarratorSlipScan {
  /**
   * 作品全体から決めた語り手。決まらなければ null（そのときに探すのは、作者の
   * 「地の文の語り手」の印で語り手の決まる話だけ）
   */
  narrator: { firstPerson: string; name: string } | null;
  /** 何も出さなかった理由（語り手が決まらない・人物の資料が読めない） */
  note: string;
  slips: NarratorSlipResult[];
  /**
   * 見なかった話と、その理由（`NarratorSlipSkip`）。
   * **同じファイル・同じ理由は1件にまとめ、何話ぶんかを `episodes` に添える**——合本は
   * 1ファイルに何十話も入るので、話ごとに積むと同じ名前が並んで読めない
   * （3巡目のコールドスリープで `N5078JI.txt` が3回並んだ）
   */
  skipped: Array<{ filePath: string; reason: string; episodes: number }>;
}

/**
 * 検算の視点の札へ渡す語り手（設計書6.9.2、2026-10-10）。
 *
 * **製品と同じ決め方**（`features/checkProofread.ts` の `findNarratorSlipsInSources`）。
 * 全話を繋いで決め、人物の資料に読めないファイルがあれば渡さない（null）。
 * ここで別の決め方をすると、MCP の測定が製品と違う検算を通ることになる。
 */
export function viewpointNarratorFor(folder: string): ViewpointNarrator | null {
  const people = readSettingsRecords(
    folder,
    SETTINGS_SUBDIRS.characters,
    parseCharacter
  );
  if (people.unreadable > 0) return null;
  const narrator = resolveWorkNarrator(
    readWorkSources(folder)
      .map((source) => blankMemoLines(source.body, memoMarkersOfFolder(folder)))
      .join("\n"),
    people.records
  );
  return viewpointNarratorsOf(narrator, people.records);
}

/**
 * 語り手の名前が地の文に三人称で出る所を、**AIを使わずに**探す（設計書6.9.2）。
 *
 * **製品と同じ関数・同じ決め方**（`core/narratorNameSlip.ts`）。語り手は
 * 全話を繋いで決め、話ごとに「その話がその語り手の一人称か」を確かめる。
 * 人物の資料に読めないファイルがあれば探さない（製品と同じ。苗字の重なりが
 * 分からなくなる）。
 */
export function scanNarratorSlips(
  folder: string,
  filePath?: string
): NarratorSlipScan {
  const people = readSettingsRecords(
    folder,
    SETTINGS_SUBDIRS.characters,
    parseCharacter
  );
  if (people.unreadable > 0) {
    return {
      narrator: null,
      note: `人物の資料に読めないファイルが${people.unreadable}件あるため、探していません（製品も同じ）。`,
      slips: [],
      skipped: [],
    };
  }
  const sources = readWorkSources(folder);
  const narrator = resolveWorkNarrator(
    sources.map((source) => blankMemoLines(source.body, memoMarkersOfFolder(folder))).join("\n"),
    people.records
  );
  // 作者の「地の文の語り手」の印のある作品は、決まらなくても印のある話を見る（設計書6.5.9）
  if (!narrator && !hasNarratorMark(people.records)) {
    return {
      narrator: null,
      note: "語り手が1人に決まらないため、探していません（三人称の作品・一人称が人物に登録されていない作品では出しません）。",
      slips: [],
      skipped: [],
    };
  }

  // 作者が「直さない」と決めた語を含むなら出さない（製品と同じ）
  const keepWords = readKeepWords(folder);
  const slips: NarratorSlipResult[] = [];
  const skipped: NarratorSlipScan["skipped"] = [];
  for (const source of sources) {
    if (filePath && !sameRelative(source.filePath, filePath)) continue;
    const found = findNarratorNameSlips({
      text: source.body,
      narrator: episodeNarratorOf(narrator, people.records, source),
      people: people.records,
      memoMarkers: memoMarkersOfFolder(folder),
    });
    if (found.skipped) {
      const relative = source.filePath.replace(/\\/g, "/");
      const same = skipped.find(
        (entry) => entry.filePath === relative && entry.reason === found.skipped
      );
      if (same) same.episodes++;
      else skipped.push({ filePath: relative, reason: found.skipped, episodes: 1 });
    }
    for (const slip of found.slips) {
      if (isKeptWord(slip.original, keepWords)) continue;
      slips.push({
        // **区切りは「/」に揃える。** Windows では `listBodyFiles` が「\」で
        // 返すが、呼ぶ側（novel.run の filePath）は「/」で渡してくる
        filePath: source.filePath.replace(/\\/g, "/"),
        line: source.lineOffset + slip.line,
        original: slip.original,
        suggestion: slip.suggestion,
        reason: "視点",
        explanation: describeNarratorNameSlip(slip),
      });
    }
  }
  return {
    narrator: narrator && { firstPerson: narrator.firstPerson, name: narrator.name },
    note: "AIを使わずに数えた結果です。製品の推敲では「視点」と付いて並びます。",
    slips,
    skipped,
  };
}

/** 意味を取り違えやすい言葉（設計書6.9.5）。1件ぶん */
export interface WordMeaningResult {
  filePath: string;
  /** ファイルの行番号（1始まり） */
  line: number;
  original: string;
  target: string;
  /** 製品の推敲と同じ札。修正案は無い */
  reason: typeof WORD_MEANING_REASON;
  explanation: string;
}

/**
 * 意味を取り違えやすい言葉を、**AIを使わずに**拾う（設計書6.9.5）。
 * 製品と同じ関数（`core/wordMeaningScan.ts`）を通し、「直さない語」も同じに効かせる。
 */
export function scanWordMeanings(folder: string, filePath?: string): WordMeaningResult[] {
  const keepWords = readKeepWords(folder);
  const memoMarkers = memoMarkersOfFolder(folder);
  return readWorkSources(folder)
    .filter((source) => !filePath || sameRelative(source.filePath, filePath))
    .flatMap((source) =>
      findWordMeanings(source.body, memoMarkers)
        .filter((hit) => !isKeptWord(hit.target, keepWords))
        .map((hit) => ({
          filePath: source.filePath.replace(/\\/g, "/"),
          line: source.lineOffset + hit.line,
          original: hit.original,
          target: hit.target,
          reason: WORD_MEANING_REASON,
          explanation: describeWordMeaning(hit.entry),
        }))
    );
}

function sameRelative(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  return normalize(left) === normalize(right);
}

export interface ProofreadChunkPrompt {
  chunkId: string;
  index: number;
  chapterLabel: string;
  chars: number;
  maxIssues: number;
  userPrompt: string;
}

export interface ProofreadPromptResult {
  promptVersion: string;
  systemPrompt: string;
  schema: unknown;
  /** 製品がこのプロンプトで使う温度（`prompts/*.ts`）。**写しを持たない** */
  temperature: number;
  /** AIへ渡す作品の書き方。**空のまま投げない**（F-21） */
  styleNote: string;
  narrativeStyle: string;
  maxIssuesPer1000Chars: number;
  validateWith: string;
  chunks: ProofreadChunkPrompt[];
}

export interface ProofreadPromptInput {
  folder: string;
  filePath: string;
  numCtx: number;
  chunkIndex?: number;
}

export function proofreadPrompt(
  input: ProofreadPromptInput
): ProofreadPromptResult {
  const style = collectStyle(input.folder);
  const { chunks, maxChars } = chunksOfWorkFile(
    input.folder,
    input.filePath,
    input.numCtx
  );

  return {
    promptVersion: PROOFREAD_VERSION,
    systemPrompt: PROOFREAD_SYSTEM_PROMPT,
    schema: PROOFREAD_SCHEMA,
    temperature: PROOFREAD_TEMPERATURE,
    styleNote: style.styleNote,
    narrativeStyle: style.narrativeStyle,
    maxIssuesPer1000Chars: MAX_ISSUES_PER_1000_CHARS,
    validateWith: VALIDATE_WITH,
    chunks: selectChunks(chunks, input.chunkIndex).map((chunk) =>
      promptForChunk(input.filePath, chunk, maxChars, style)
    ),
  };
}

function promptForChunk(
  relative: string,
  chunk: Chunk,
  maxChars: number,
  style: WorkStyle
): ProofreadChunkPrompt {
  const maxIssues = issueBudget(chunk.text.length);
  return {
    chunkId: chunkIdOf(relative, chunk, maxChars),
    index: chunk.index,
    chapterLabel: chapterLabelOf(chunk),
    chars: chunk.text.length,
    maxIssues,
    userPrompt: buildProofreadPrompt({
      chunkTextWithLineNumbers: withLineNumbers(chunk),
      narrativeStyle: style.narrativeStyle,
      styleNote: style.styleNote,
      maxIssues,
    }),
  };
}

export interface ProofreadValidateResult {
  chunkId: string;
  chapterLabel: string;
  accepted: AcceptedProofreadIssue[];
  rejected: RejectedProofreadIssue[];
}

export function proofreadValidate(input: {
  folder: string;
  chunkId: string;
  response: string;
}): ProofreadValidateResult {
  const chunk = chunkFromId(input.folder, input.chunkId);
  const style = collectStyle(input.folder);
  return validateAgainst(
    input.chunkId,
    chunk,
    input.response,
    style,
    viewpointNarratorFor(input.folder)
  );
}

/**
 * 応答を検算する。
 *
 * **解析も製品のもの**（`parseProofreadResult`）。構造化出力でも前後に
 * 説明やコードフェンスが付くモデルがあるので、ここを自前で書くと
 * 「製品では通る応答が MCP では捨てられる」という差ができる。
 */
function validateAgainst(
  chunkId: string,
  chunk: Chunk,
  response: string,
  style: WorkStyle,
  /** 作品全体で決まった語り手（`viewpointNarratorFor`）。製品と同じものを渡す */
  narrator: ViewpointNarrator | null
): ProofreadValidateResult {
  const parsed = parseProofreadResult(response);
  if (!parsed) {
    throw new McpToolError(
      "応答を読み取れませんでした（推敲のスキーマに沿っていません。JSONの形か、項目が合っていません）。"
    );
  }
  // **作者が「直さない」と決めた語を渡す。** 推敲は原文まるごとを
  // 置き換えるので、守る語が原文に含まれていたらその指摘ごと出さない
  const result = validateProofreadIssues(
    parsed,
    chunk,
    style.keepWords,
    narrator,
    // 文体メモと同じ判定。文語の作品では漢字ひらきを落とす（製品と同じ）
    style.archaic
  );
  return {
    chunkId,
    chapterLabel: chapterLabelOf(chunk),
    accepted: result.accepted,
    rejected: result.rejected,
  };
}

export interface ProofreadRunInput extends ProofreadPromptInput {
  runner: RunnerKind;
  endpoint?: string;
  model?: string;
  allowRemote?: boolean;
  temperature?: number;
}

export async function proofreadRun(input: ProofreadRunInput): Promise<
  RunOutcome<ProofreadChunkPrompt, ProofreadValidateResult> & {
    /**
     * 語り手の名前が地の文に出る所（設計書6.9.2）。**AIを呼ばずに数えた**もの。
     * 製品はこれを推敲の結果へ「視点」の札で混ぜて出す。**空でも欄は出す**
     */
    narratorSlips: NarratorSlipScan;
    /**
     * 意味を取り違えやすい言葉（設計書6.9.5）。**AIを呼ばずに拾った**もの。
     * 製品はこれを推敲の結果へ「言葉の意味」の札で混ぜて出す。**空でも欄は出す**
     */
    wordMeanings: WordMeaningResult[];
  }
> {
  const prompts = proofreadPrompt(input);
  // **作法は1回だけ集める**（チャンクごとに読み直さない）
  const style = collectStyle(input.folder);
  const narratorSlips = scanNarratorSlips(input.folder, input.filePath);
  const viewpointNarrator = viewpointNarratorFor(input.folder);

  // 行き先ごとの分岐は `runByRunner` が持つ（設計書6.87.12）
  const outcome = await runByRunner(
    input,
    prompts,
    VALIDATE_WITH,
    (chunkId, responseText) =>
      validateAgainst(
        chunkId,
        chunkFromId(input.folder, chunkId),
        responseText,
        style,
        viewpointNarrator
      ),
    ollamaGenerate,
    {
      folder: input.folder,
      // **製品と同じ鍵**（`features/checkProofread.ts` の `cacheKeyBase`）
      feature: "proofread",
      promptVersion: PROOFREAD_VERSION,
      hashOf: (chunkId) => chunkFromId(input.folder, chunkId).hash,
      parse: (responseText) => parseProofreadResult(responseText),
    }
  );
  return {
    ...outcome,
    narratorSlips,
    wordMeanings: scanWordMeanings(input.folder, input.filePath),
  };
}

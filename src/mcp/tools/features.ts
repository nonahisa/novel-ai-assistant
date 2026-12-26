import { z } from "zod";
import {
  CHUNKED_FEATURES,
  DETECT_FEATURES,
  FEATURE_LABELS,
  FEATURE_NAMES,
  FILE_TARGET_FEATURES,
  MATERIAL_FEATURES,
  featureListText,
  type FeatureName,
} from "../../core/mcpFeatures";
import {
  featureNeeds,
  featurePrerequisiteDetail,
  featurePrerequisiteRefusal,
  missingFeaturePrerequisites,
  prerequisitesToInspect,
} from "../../core/featurePrerequisites";
import {
  FOLDER_INPUT,
  McpToolError,
  OLLAMA_INPUT,
  RUNNER_INPUT,
} from "./shared";
import {
  presentPrerequisites,
  prerequisiteReasons,
} from "./prerequisiteState";
import { assertRunner, responseInput, type RunnerKind } from "./run";
import { typoPrompt, typoRun, typoValidate } from "./typo";
import {
  proofreadPrompt,
  proofreadRun,
  proofreadValidate,
  scanNarratorSlips,
  scanWordMeanings,
} from "./proofread";
import {
  NOTATION_GROUP_SCHEMA,
  notationDetect,
  notationPrompt,
  notationRun,
  notationValidate,
} from "./notation";
import {
  contradictionDetectLocations,
  contradictionMaterial,
  contradictionPrompt,
  contradictionRun,
  contradictionValidate,
} from "./contradiction";
import {
  factContradictionPrompt,
  factContradictionRun,
  factContradictionValidate,
} from "./factContradiction";
import {
  foreshadowPrompt,
  foreshadowRun,
  foreshadowValidate,
  type ForeshadowMode,
} from "./foreshadow";
import {
  deviationPrompt,
  deviationRun,
  deviationValidate,
  episodePlotContrastPrompt,
  episodePlotContrastRun,
  episodePlotContrastValidate,
  episodePlotPrompt,
  episodePlotRun,
  episodePlotValidate,
  synopsisPrompt,
  synopsisRun,
  synopsisValidate,
} from "./episode";
import { settingsPrompt, settingsRun, settingsValidate } from "./settings";
import {
  ENRICH_RECORD_KIND_SCHEMA,
  settingsEnrichPrompt,
  settingsEnrichRun,
  settingsEnrichValidate,
} from "./settingsEnrich";
import {
  plotReversePrompt,
  plotReverseRun,
  plotReverseValidate,
} from "./plot";
import { chapterPrompt, chapterRun, chapterValidate } from "./chapter";
import {
  blurbPrompt,
  blurbRun,
  blurbValidate,
  catchphrasePrompt,
  catchphraseRun,
  catchphraseValidate,
} from "./blurb";
import { openingPrompt, openingRun, openingValidate } from "./opening";
import { ijiDokunPrompt, ijiDokunRun, ijiDokunValidate } from "./ijiDokun";
import { announcePrompt, announceRun, announceValidate } from "./announce";
import {
  NAME_ORIGIN_SCHEMA,
  nameCollisions,
  namePrompt,
  nameRun,
  nameValidate,
} from "./name";
import {
  CHAT_ADVICE_ANSWERS_SCHEMA,
  CHAT_HISTORY_SCHEMA,
  CHAT_WRITER_STYLE_SCHEMA,
  chatPrompt,
  chatRun,
  chatValidate,
} from "./chat";
import { isRecord } from "../../core/isRecord";

/**
 * 束ねた道具の中身（設計書6.87.15 の柱1。0.66.7）。
 *
 * **入口を束ねただけで、仕事は今までどおり。** `tools/*.ts` のハンドラは
 * 1文字も書き換えていない——ここは受け取った引数を、**それぞれのハンドラが
 * 今まで受け取っていた形に組み直して渡すだけ**である。プロンプトも検算も
 * 変わらないので、測った数字も変わらない（変わったら束ね方が間違っている）。
 *
 * **入力の形を厳密にしすぎない。** feature ごとに `oneOf` で分けると、
 * 一覧が束ねる前より大きくなる（束ねた目的は一覧を小さくすることだった）。
 * **共通の形＋`options`** にして、**検証はここで行う**——`assertRunner` が
 * 「runner は省略できません」と断るのと同じ考えである。
 *
 * **足りない引数は、名前を挙げて断る。** 黙って既定値を入れると、
 * 呼んだ側は**別のものを測ったことに気づけない**。
 */

/* ── 入力の形 ─────────────────────────────────────────── */

/**
 * 数の上限。**形を小さく保つためであって、作品の大きさを決めるものではない。**
 *
 * どれも「人が書く小説では、まずここまで行かない」ところに置いてある。
 * 上限そのものに意味は無いので、足りなくなったら上げてよい。
 */
const MAX_CHAPTER = 100_000;
const MAX_CHUNK_INDEX = 100_000;
const MAX_NUM_CTX = 10_000_000;

/**
 * どの機能か。
 *
 * **名前の意味を書くのは `novel.run` と `novel.prompt` の2本**にしてある
 * （`validate` は prompt／run が返した chunkId で来るので、隣を指す）。
 * 全部に写すと千字に届く——一覧は1度にぜんぶ届く。
 */
const FEATURE_INPUT = {
  feature: z
    .enum(FEATURE_NAMES)
    .describe("どの機能か。名前の意味は novel.run の feature にあります"),
};

const FEATURE_INPUT_WITH_LABELS = {
  feature: z
    .enum(FEATURE_NAMES)
    .describe(`どの機能か。${featureListText(FEATURE_NAMES)}`),
};

/**
 * どこを見るか。
 *
 * **feature によって要るものが違う**ので、形の上では全部 optional にして、
 * 足りなければハンドラが名前を挙げて断る（`oneOf` で分けると一覧が肥大する）。
 *
 * **説明は短くする。** ここは4本の道具に写るので、1字がおよそ4字になる。
 */
const TARGET_INPUT = {
  filePath: z
    .string()
    .optional()
    .describe(
      `その話の本文（novel.scan が返す相対パス）。${FILE_TARGET_FEATURES.join("・")} で要ります`
    ),
  /*
    **上限を書いておく。** 書かないと、入力の形に
    `maximum: 9007199254740991`（安全な整数の上限）が並ぶ——AIが毎回読む
    一覧に、意味のない16桁が10個ほど載ることになる。
  */
  chapter: z
    .number()
    .int()
    .min(1)
    .max(MAX_CHAPTER)
    .optional()
    .describe("合本のときに、どの話かを指す話数（synopsis・deviation・announce）"),
  chunkIndex: z
    .number()
    .int()
    .min(0)
    .max(MAX_CHUNK_INDEX)
    .optional()
    .describe("そのチャンクだけを対象にする。省略すると全チャンク"),
  numCtx: z
    .number()
    .int()
    .min(1)
    .max(MAX_NUM_CTX)
    .optional()
    .describe(
      `モデルのコンテキスト長。切って回す ${CHUNKED_FEATURES.join("・")} では省略できません`
    ),
};

/**
 * 温度を明示する口（設計書6.87.16）。
 *
 * **省略するのが正しい使い方である。** 省くと、その機能を製品が回すときと
 * 同じ温度になる（`prompts/*.ts` の `*_TEMPERATURE`）——0.66 までは
 * `ollama.generate` の既定 0.2 で回っており、**製品が 0.0 で回している
 * 誤字脱字を、揺れた条件で測っていた。**
 *
 * それでも口を残すのは、**温度を振って出来の変わり方を見たい**ことが
 * あるため。打った回は製品の条件ではないので、返り値の `temperature` に
 * 実際の値が出る。
 */
const TEMPERATURE_INPUT = {
  temperature: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe(
      "温度。省略すると製品と同じ値になります（機能ごとに違います）。揺らして測りたいときだけ指定してください"
    ),
};

/**
 * feature ごとの追加の指定。
 *
 * **中身を書くのは `novel.run` の1本だけ**にしてある。ほかの道具は
 * そこを指す——**同じ表が4本に写ると、それだけで2千字になる**（束ねた
 * 目的は、AI が繋いだ瞬間に読む量を減らすことだった）。一覧は1度に
 * ぜんぶ届くので、隣の道具を指すのは**写しを持つより確かである。**
 */
const OPTIONS_TABLE =
  "feature ごとの追加の指定（※は要るもの）。" +
  // 決め方の1行（作者の裁定 2026-10-10「製品と同じ判定にする」。mcp/tools/modelSize.ts）
  "modelSize・categories・suppression を省くと、ollama ではモデルの申告の大きさから製品と同じ判定で決め" +
  "（結果の modelSizeDecision）、ほかの道では製品が大きいモデルへ送る形（large・all・loose）にします。" +
  "typo: modelSize（large＝大きいモデル向けの頼み方／" +
  "small＝小さいモデル向けの頼み方〈1.1 の文〉。製品は 20B 未満のモデルに small を送る）。" +
  "deviation: modelSize（large＝逸脱と間延び／small＝逸脱だけ。製品は 20B 未満のモデルに small）。" +
  "foreshadow: mode（detect＝配置を拾う〈既定〉／resolve＝回収を見る）。" +
  "contradiction: categories（light／all／区分名そのもの。" +
  "「状態」「人物,時系列」のように1つでも並びでも指せる）・" +
  "carryOver（前の話を何話ぶん引き継いで人物を探すか。0〜5。既定は2＝" +
  "製品と同じ。0で引き継がない）・" +
  "suppression（loose＝疑わしい箇所も挙げさせる／" +
  "strict＝確信の持てないものは挙げさせない）・" +
  "contextWindow（モデルの読める長さ〈トークン〉。過去の場面と世界観の量を製品と同じくここから決める。" +
  "省くと ollama ではモデルの申告を訊き、ほかの道では頭打ち。numCtx〈送る長さ〉とは別）。" +
  "notation: group※（novel.detect が返した組の1件）・limit（detect の上限）。" +
  "synopsis: needsSubtitle。" +
  "episodePlot: plotPath※（単話プロットの相対パス）・chapterLabel。" +
  "episodePlotContrast: filePath※（照らす本文）・plotPath※・chapterLabel。" +
  "chat: question※・history・adviceAnswers・writerStyle・featureIndex・" +
  "overview（省くと作品の全体像＝話の一覧と各話の場所・紹介文・プロットを添える。false で外す。製品と同じ材料）・" +
  "paid（答えるAIが有料か。省くと有料の扱い、runner が ollama なら無料。false で料金の一文を替える）。" +
  /*
    ollama／sampling は、AIが求めたファイル（needFiles）を読んで1回だけ聞き直す
    （0.85.1。製品と同じ）。claude の道はプロンプトを返すだけなので往復しない
    ——本文を渡さないと、講評を頼んでも「本文を見せてください」で終わる
    （2026-09-24、実データの測定）
  */
  "ollama／sampling は求められたファイルを読んで1回だけ聞き直します（followUp）。" +
  "claude では往復しないので、講評など本文が要る問いは filePath でその話を渡してください。" +
  "name: characterName※（いまの名前）・origin。" +
  "settingsEnrich: name※か id※（台帳の記録）・recordKind（character〈既定〉／ability／organization／location／world）・notes（作者の留意点）。" +
  "結果の proposeArgs を novel.propose へ渡すと承認待ちへ置けます（run は書きません）。" +
  "fromExtract: true なら、抽出の貯めから保存する予定の新しい人物が対象（validate の stash で、保存の前のまとめとして貯まる）。" +
  "chapter: nameOnly。" +
  "catchphrase: blurb・rejected。" +
  "announce: filePath※（告知する話）と、合本なら chapter（生成だけで投稿しない。検算を通った X用の本文は、製品と同じく前に出した告知の履歴へ足す）。";

const OPTIONS_SEE_RUN =
  "feature ごとの追加の指定。中身は novel.run の options と同じです。";

function optionsInput(describe: string) {
  return { options: z.record(z.string(), z.unknown()).optional().describe(describe) };
}

export const NOVEL_PROMPT_INPUT = {
  ...FOLDER_INPUT,
  // 入口になるのは prompt（作者の裁定 2026-10-01）。一覧が run にしか無いと、
  // prompt から入った外部AIは名前だけで機能を選ぶことになる（opening が埋もれた）
  ...FEATURE_INPUT_WITH_LABELS,
  ...TARGET_INPUT,
  ...optionsInput(OPTIONS_SEE_RUN),
};

export const NOVEL_VALIDATE_INPUT = {
  ...FOLDER_INPUT,
  ...FEATURE_INPUT,
  chunkId: z
    .string()
    .optional()
    .describe(
      `novel.prompt か novel.run が返した chunkId。${CHUNKED_FEATURES.join("・")} で要ります`
    ),
  response: responseInput(),
  /*
    **検算には、どの本文かが要る feature がある**（synopsis・deviation）。
    `chunkIndex`・`numCtx` は要らない——検算は `chunkId` から切り直すので、
    切り方はそちらに入っている。
  */
  filePath: TARGET_INPUT.filePath,
  chapter: TARGET_INPUT.chapter,
  stash: z
    .boolean()
    .optional()
    .describe(
      "settings・synopsis・blurb と settingsEnrich（options.fromExtract のとき）だけ。true なら検算が通った答えを貯め、" +
        "settings と settingsEnrich は novel.extract.commit、synopsis・blurb は novel.synopsis.commit で資料へ保存できるようにします"
    ),
  ...optionsInput(OPTIONS_SEE_RUN),
};

export const NOVEL_RUN_INPUT = {
  ...FOLDER_INPUT,
  ...FEATURE_INPUT_WITH_LABELS,
  ...RUNNER_INPUT,
  ...OLLAMA_INPUT,
  ...TARGET_INPUT,
  ...TEMPERATURE_INPUT,
  ...optionsInput(OPTIONS_TABLE),
};

export const NOVEL_DETECT_INPUT = {
  ...FOLDER_INPUT,
  feature: z
    .enum(DETECT_FEATURES)
    .describe(`どの機能か。${featureListText(DETECT_FEATURES)}`),
  ...optionsInput("notation のとき limit（返す組の上限。既定は50）を渡せます。"),
};

export const NOVEL_MATERIAL_INPUT = {
  ...FOLDER_INPUT,
  feature: z
    .enum(MATERIAL_FEATURES)
    .describe(`どの機能か。${featureListText(MATERIAL_FEATURES)}`),
  filePath: z.string().optional().describe("その話の本文（相対パス。要ります）"),
  chunkIndex: TARGET_INPUT.chunkIndex,
  numCtx: z
    .number()
    .int()
    .min(1)
    .max(MAX_NUM_CTX)
    .optional()
    .describe("モデルのコンテキスト長（要ります）"),
  /*
    **材料にも options が要る**（0.70.5）。矛盾の `carryOver`（前の話の
    引き継ぎ）は、プロンプトを組む前に**材料の欄が変わったかどうか**で
    測るものである。ここに口が無いと、渡した指定は転送層で黙って捨てられ、
    **「効かなかった」ではなく「届いていなかった」**を測ることになる
    （実際に束を起こして気づいた）。
  */
  ...optionsInput(OPTIONS_SEE_RUN),
};

/** 束ねた道具が受け取る引数。**形は1つ**（feature ごとに分けない） */
export interface FeatureCallInput {
  folder: string;
  feature: FeatureName;
  filePath?: string;
  chapter?: number;
  chunkIndex?: number;
  numCtx?: number;
  chunkId?: string;
  response?: string;
  runner?: RunnerKind;
  endpoint?: string;
  model?: string;
  allowRemote?: boolean;
  temperature?: number;
  /** runner ollama の1回の呼び出しを待つ秒数（2026-10-08。`OLLAMA_INPUT`） */
  timeoutSeconds?: number;
  /** `novel.validate`（settings・synopsis・blurb）で、検算が通った答えを貯める（2026-10-02） */
  stash?: boolean;
  options?: Record<string, unknown>;
}

/* ── 足りない引数の断り方 ───────────────────────────────── */

/** どの機能の話かを、断り文句の頭に付ける（作者も外部AIもこれを読む） */
function who(input: FeatureCallInput): string {
  return `${FEATURE_LABELS[input.feature]}（feature: ${input.feature}）`;
}

function needFilePath(input: FeatureCallInput): string {
  const value = input.filePath?.trim();
  if (value) return value;
  throw new McpToolError(
    `${who(input)} には filePath が要ります（novel.scan が返す相対パスを渡してください）。`
  );
}

function needNumCtx(input: FeatureCallInput): number {
  if (input.numCtx !== undefined) return input.numCtx;
  throw new McpToolError(
    `${who(input)} には numCtx が要ります（本文を切る大きさをここから決めます。手元のモデルの読める長さは ollama.models で分かります）。`
  );
}

function needChunkId(input: FeatureCallInput): string {
  const value = input.chunkId?.trim();
  if (value) return value;
  throw new McpToolError(
    `${who(input)} の検算には chunkId が要ります（novel.prompt か novel.run が返したものをそのまま渡してください）。`
  );
}

function needResponse(input: FeatureCallInput): string {
  if (typeof input.response === "string") return input.response;
  throw new McpToolError(`${who(input)} の検算には response が要ります。`);
}

function needRunner(input: FeatureCallInput): RunnerKind {
  // **断り文句は `run.ts` に1つだけ**（選択肢を増やしたときに写しが古くなる）
  assertRunner(input.runner);
  return input.runner;
}

/**
 * `options` の1つを読む。
 *
 * **形が違えば断る。** `z.unknown()` で受けているので、ここを通さずに
 * ハンドラへ渡すと**型が合っているふりをしたまま**奥へ入る。
 */
function option<T>(
  input: FeatureCallInput,
  name: string,
  schema: z.ZodType<T>
): T | undefined {
  const raw = input.options?.[name];
  if (raw === undefined || raw === null) return undefined;
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new McpToolError(
    `${who(input)} の options.${name} の形が違います: ${parsed.error.issues
      .map((issue) => issue.message)
      .join("・")}`
  );
}

function needOption<T>(
  input: FeatureCallInput,
  name: string,
  schema: z.ZodType<T>
): T {
  const value = option(input, name, schema);
  if (value !== undefined) return value;
  throw new McpToolError(
    `${who(input)} には options.${name} が要ります。`
  );
}

/* ── ハンドラへ渡す形に組み直す ─────────────────────────── */

/** チャンクに切る機能の共通の引数 */
function chunkArgs(input: FeatureCallInput): {
  folder: string;
  filePath: string;
  numCtx: number;
  chunkIndex?: number;
} {
  return {
    folder: input.folder,
    filePath: needFilePath(input),
    numCtx: needNumCtx(input),
    chunkIndex: input.chunkIndex,
  };
}

/**
 * 事実の照合の引数。**`filePath` は任意である。**
 *
 * ほかのチャンク機能と違い、省略すると作品ぜんたいを見る——6.88 の値打ちは
 * **話をまたいで事実を追う**ところにあり、1話ずつ絞るとその型は拾えない。
 */
function factArgs(input: FeatureCallInput): {
  folder: string;
  filePath?: string;
  numCtx: number;
  chunkIndex?: number;
} {
  return {
    folder: input.folder,
    filePath: input.filePath,
    numCtx: needNumCtx(input),
    chunkIndex: input.chunkIndex,
  };
}

/** 話を丸ごと1回で見る機能の共通の引数 */
function episodeArgs(input: FeatureCallInput): {
  folder: string;
  filePath: string;
  chapter?: number;
} {
  return {
    folder: input.folder,
    filePath: needFilePath(input),
    chapter: input.chapter,
  };
}

/**
 * 行き先の指定。**既定で埋めない**（設計書6.87.8 の5）。
 *
 * `folder` はここに入れない——**どの feature も自分の引数として既に渡している**
 * （考えさせる許可を確かめるために要る）。二重に入れると、あとから片方を
 * 変えたときにどちらが効くのかが読めなくなる。
 */
function runnerArgs(input: FeatureCallInput): {
  runner: RunnerKind;
  endpoint?: string;
  model?: string;
  allowRemote?: boolean;
  numCtx?: number;
  temperature?: number;
  timeoutSeconds?: number;
} {
  return {
    runner: needRunner(input),
    endpoint: input.endpoint,
    model: input.model,
    allowRemote: input.allowRemote,
    numCtx: input.numCtx,
    // 渡されなければ undefined のまま（道具の既定＝30分）。ここで埋めない
    timeoutSeconds: input.timeoutSeconds,
    /*
      **省略したら製品と同じ温度になる**（設計書6.87.16）。ここで既定を
      埋めない——埋めた瞬間に、**製品の値と食い違う写しが1つできる。**
      値は `prompts/*.ts` の `*_TEMPERATURE` にあり、道具がそこから引く。
    */
    temperature: input.temperature,
  };
}

/* ── feature ごとの配線 ─────────────────────────────────── */

interface FeatureEntry {
  prompt: (input: FeatureCallInput) => unknown;
  validate: (input: FeatureCallInput) => unknown;
  run: (input: FeatureCallInput) => Promise<unknown>;
  /** AIを使わずに探す（`novel.detect`） */
  detect?: (input: FeatureCallInput) => unknown;
  /** AIへ渡す材料だけを組む（`novel.material`） */
  material?: (input: FeatureCallInput) => unknown;
}

/**
 * 矛盾の区分の指定。**まとめ名（light・all）のほかに、区分名そのものを受ける**
 * （0.70.3）。ここは形だけを見て通し、**知らない名前かどうかは
 * `categoriesOf`（`tools/contradiction.ts`）が見る**——選べる名前の表は
 * あちらが持っているので、こちらに写しを作らない。
 */
const CATEGORIES_SCHEMA = z.union([
  z.string(),
  z.array(z.string()).min(1),
]);

/**
 * 前の話の引き継ぎ（設計書6.10.6）。**ここも形だけを見る。**
 *
 * **文字列も通す。** 測定の台本は `--option carryOver=2` の値を文字列の
 * まま渡す（`scripts/measure.mjs`）。数だけを受けると、台本から一度も
 * 指定できない口になる。値の中身（0以上の整数・上限）は
 * `carryOverOf`（`tools/contradiction.ts`）が見る。
 */
const CARRY_OVER_SCHEMA = z.union([z.number(), z.string()]);

/**
 * モデルの読める長さ（矛盾検知の材料の予算。作者の裁定 2026-10-11）。
 * **ここも形だけを見る**（`carryOver` と同じく文字列も通す）。値の中身は
 * `contextWindowOf`（`tools/contradiction.ts`）が見る。
 */
const CONTEXT_WINDOW_SCHEMA = z.union([z.number(), z.string()]);

/**
 * 抑制の強さ（設計書6.10.8）。**ここも形だけを見る。**
 *
 * 選べる名前（loose・strict）の表は `suppressionOf`
 * （`tools/contradiction.ts`）が持っている。**写しを作らない。**
 */
const SUPPRESSION_SCHEMA = z.string();
/**
 * 誤字脱字の版（P-09 1.2、設計書6.8.20）。**ここも形だけを見る。**
 * 選べる名前（large・small）の表は `forSmallModelOf`（`tools/typo.ts`）が持つ。
 */
const MODEL_SIZE_SCHEMA = z.string();
const MODE_SCHEMA: z.ZodType<ForeshadowMode> = z.enum(["detect", "resolve"]);

/**
 * **`Record<FeatureName, …>` にしてある。** feature を増やしたのに
 * 配線を忘れると、型検査で止まる（実行してみるまで気づかない形にしない）。
 */
const FEATURES: Record<FeatureName, FeatureEntry> = {
  typo: {
    prompt: (input) =>
      typoPrompt({
        ...chunkArgs(input),
        modelSize: option(input, "modelSize", MODEL_SIZE_SCHEMA),
      }),
    validate: (input) =>
      typoValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
      }),
    run: (input) =>
      typoRun({
        ...chunkArgs(input),
        modelSize: option(input, "modelSize", MODEL_SIZE_SCHEMA),
        ...runnerArgs(input),
      }),
  },
  proofread: {
    // 語り手の名前が地の文に出る所（設計書6.9.2）。AIを使わずに、作品
    // ぜんたいを数える（1話ぶんは novel.run の narratorSlips に同じものが載る）
    // 意味を取り違えやすい言葉（6.9.5）も、AIを使わずに拾うものなので一緒に返す
    detect: (input) => ({
      ...scanNarratorSlips(input.folder),
      wordMeanings: scanWordMeanings(input.folder),
    }),
    prompt: (input) => proofreadPrompt(chunkArgs(input)),
    validate: (input) =>
      proofreadValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
      }),
    run: (input) => proofreadRun({ ...chunkArgs(input), ...runnerArgs(input) }),
  },
  ijiDokun: {
    // 1話ずつ。回（`chunkIndex`）を省けばその話の全部の回。本文をチャンクに切らないので
    // `numCtx` は要らない（送る量は文20件ほど。Ollama は受け皿が num_ctx を決めて明示する）
    prompt: (input) =>
      ijiDokunPrompt({
        folder: input.folder,
        filePath: needFilePath(input),
        chunkIndex: input.chunkIndex,
      }),
    validate: (input) =>
      ijiDokunValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
      }),
    run: (input) =>
      ijiDokunRun({
        folder: input.folder,
        filePath: needFilePath(input),
        chunkIndex: input.chunkIndex,
        ...runnerArgs(input),
      }),
  },
  notation: {
    detect: (input) => notationDetect({
      folder: input.folder,
      limit: option(input, "limit", z.number().int().min(1).max(200)),
    }),
    prompt: (input) =>
      notationPrompt({
        folder: input.folder,
        group: needOption(input, "group", NOTATION_GROUP_SCHEMA),
      }),
    validate: (input) =>
      notationValidate({
        folder: input.folder,
        group: needOption(input, "group", NOTATION_GROUP_SCHEMA),
        response: needResponse(input),
      }),
    run: (input) =>
      notationRun({
        folder: input.folder,
        group: needOption(input, "group", NOTATION_GROUP_SCHEMA),
        ...runnerArgs(input),
      }),
  },
  contradiction: {
    // 場所の位置関係の食い違い（設計書6.93.4）。AIを使わず、設定資料だけで決まる
    detect: (input) => contradictionDetectLocations({ folder: input.folder }),
    material: (input) =>
      contradictionMaterial({
        ...chunkArgs(input),
        carryOver: option(input, "carryOver", CARRY_OVER_SCHEMA),
        contextWindow: option(input, "contextWindow", CONTEXT_WINDOW_SCHEMA),
      }),
    prompt: (input) =>
      contradictionPrompt({
        ...chunkArgs(input),
        categories: option(input, "categories", CATEGORIES_SCHEMA),
        carryOver: option(input, "carryOver", CARRY_OVER_SCHEMA),
        suppression: option(input, "suppression", SUPPRESSION_SCHEMA),
        contextWindow: option(input, "contextWindow", CONTEXT_WINDOW_SCHEMA),
      }),
    validate: (input) =>
      contradictionValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
      }),
    run: (input) =>
      contradictionRun({
        ...chunkArgs(input),
        categories: option(input, "categories", CATEGORIES_SCHEMA),
        carryOver: option(input, "carryOver", CARRY_OVER_SCHEMA),
        suppression: option(input, "suppression", SUPPRESSION_SCHEMA),
        contextWindow: option(input, "contextWindow", CONTEXT_WINDOW_SCHEMA),
        ...runnerArgs(input),
      }),
  },
  factContradiction: {
    prompt: (input) => factContradictionPrompt(factArgs(input)),
    validate: (input) =>
      factContradictionValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
      }),
    run: (input) =>
      factContradictionRun({ ...factArgs(input), ...runnerArgs(input) }),
  },
  foreshadow: {
    prompt: (input) =>
      foreshadowPrompt({
        ...chunkArgs(input),
        mode: option(input, "mode", MODE_SCHEMA),
      }),
    validate: (input) =>
      foreshadowValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
        mode: option(input, "mode", MODE_SCHEMA),
      }),
    run: (input) =>
      foreshadowRun({
        ...chunkArgs(input),
        mode: option(input, "mode", MODE_SCHEMA),
        ...runnerArgs(input),
      }),
  },
  deviation: {
    prompt: (input) =>
      deviationPrompt({
        ...episodeArgs(input),
        modelSize: option(input, "modelSize", MODEL_SIZE_SCHEMA),
      }),
    validate: (input) =>
      deviationValidate({ ...episodeArgs(input), response: needResponse(input) }),
    run: (input) =>
      deviationRun({
        ...episodeArgs(input),
        modelSize: option(input, "modelSize", MODEL_SIZE_SCHEMA),
        ...runnerArgs(input),
      }),
  },
  episodePlot: {
    prompt: (input) => episodePlotPrompt(episodePlotArgs(input)),
    validate: (input) =>
      episodePlotValidate({
        ...episodePlotArgs(input),
        response: needResponse(input),
      }),
    run: (input) =>
      episodePlotRun({ ...episodePlotArgs(input), ...runnerArgs(input) }),
  },
  episodePlotContrast: {
    prompt: (input) => episodePlotContrastPrompt(episodePlotContrastArgs(input)),
    // 検算にも本文と単話プロットの両方が要る（送ったのと同じ本文・箇条書きで照らす）
    validate: (input) =>
      episodePlotContrastValidate({
        ...episodePlotContrastArgs(input),
        response: needResponse(input),
      }),
    run: (input) =>
      episodePlotContrastRun({
        ...episodePlotContrastArgs(input),
        ...runnerArgs(input),
      }),
  },
  settings: {
    prompt: (input) => settingsPrompt(chunkArgs(input)),
    validate: (input) =>
      settingsValidate({
        folder: input.folder,
        chunkId: needChunkId(input),
        response: needResponse(input),
        stash: input.stash,
      }),
    run: (input) => settingsRun({ ...chunkArgs(input), ...runnerArgs(input) }),
  },
  settingsEnrich: {
    prompt: (input) => settingsEnrichPrompt(settingsEnrichArgs(input)),
    // 検算にも対象の指定が要る（同じ記録の同じ抜粋と照らし合わせるため）
    validate: (input) =>
      settingsEnrichValidate({
        ...settingsEnrichArgs(input),
        response: needResponse(input),
        // 貯めるのは保存の前のまとめ直し（fromExtract）だけ。断りは `novelValidate`
        stash: input.stash,
      }),
    run: (input) =>
      settingsEnrichRun({ ...settingsEnrichArgs(input), ...runnerArgs(input) }),
  },
  synopsis: {
    prompt: (input) =>
      synopsisPrompt({
        ...episodeArgs(input),
        needsSubtitle: option(input, "needsSubtitle", z.boolean()),
      }),
    validate: (input) =>
      synopsisValidate({
        ...episodeArgs(input),
        response: needResponse(input),
        stash: input.stash,
      }),
    run: (input) =>
      synopsisRun({
        ...episodeArgs(input),
        needsSubtitle: option(input, "needsSubtitle", z.boolean()),
        ...runnerArgs(input),
      }),
  },
  plotReverse: {
    prompt: (input) => plotReversePrompt({ folder: input.folder }),
    validate: (input) => plotReverseValidate({ response: needResponse(input) }),
    run: (input) => plotReverseRun({ folder: input.folder, ...runnerArgs(input) }),
  },
  chapter: {
    prompt: (input) => chapterPrompt(chapterArgs(input)),
    validate: (input) =>
      chapterValidate({ ...chapterArgs(input), response: needResponse(input) }),
    run: (input) => chapterRun({ ...chapterArgs(input), ...runnerArgs(input) }),
  },
  blurb: {
    prompt: (input) => blurbPrompt({ folder: input.folder }),
    validate: (input) =>
      blurbValidate({
        folder: input.folder,
        response: needResponse(input),
        stash: input.stash,
      }),
    run: (input) => blurbRun({ folder: input.folder, ...runnerArgs(input) }),
  },
  catchphrase: {
    prompt: (input) => catchphrasePrompt(catchphraseArgs(input)),
    validate: (input) =>
      catchphraseValidate({ response: needResponse(input) }),
    run: (input) =>
      catchphraseRun({ ...catchphraseArgs(input), ...runnerArgs(input) }),
  },
  // 更新告知文（2026-10-16 の棚卸しの9件目）。生成だけで、公開は作者
  announce: {
    prompt: (input) => announcePrompt(announceArgs(input)),
    validate: (input) =>
      announceValidate({ ...announceArgs(input), response: needResponse(input) }),
    run: (input) => announceRun({ ...announceArgs(input), ...runnerArgs(input) }),
  },
  opening: {
    prompt: (input) => openingPrompt({ folder: input.folder }),
    // `folder` を渡す。ほめる欄の引用を冒頭の本文と照合するため（1.9）
    validate: (input) =>
      openingValidate({ folder: input.folder, response: needResponse(input) }),
    run: (input) => openingRun({ folder: input.folder, ...runnerArgs(input) }),
  },
  name: {
    detect: (input) => nameCollisions({ folder: input.folder }),
    prompt: (input) => namePrompt(nameArgs(input)),
    validate: (input) =>
      nameValidate({ ...nameArgs(input), response: needResponse(input) }),
    run: (input) => nameRun({ ...nameArgs(input), ...runnerArgs(input) }),
  },
  chat: {
    prompt: (input) => chatPrompt(chatArgs(input)),
    validate: (input) =>
      // **`folder` を渡す。** 相談の答えに入っている推定（`profileSignals`）を
      // 助言方針の控えへ書き戻す先が、ここでしか分からない（設計書6.86.7）
      chatValidate({
        folder: input.folder,
        response: needResponse(input),
        // 問いが分かるときだけ、材料を渡した回かを組み直して知る（分からなければ足さない）
        helpMaterials:
          option(input, "question", z.string().min(1)) !== undefined &&
          chatPrompt(chatArgs(input)).helpMaterialsGiven,
      }),
    run: (input) => chatRun({ ...chatArgs(input), ...runnerArgs(input) }),
  },
};

function episodePlotArgs(input: FeatureCallInput): {
  folder: string;
  plotPath: string;
  chapterLabel?: string;
} {
  return {
    folder: input.folder,
    plotPath: needOption(input, "plotPath", z.string().min(1)),
    chapterLabel: option(input, "chapterLabel", z.string()),
  };
}

function episodePlotContrastArgs(input: FeatureCallInput): {
  folder: string;
  filePath: string;
  plotPath: string;
  chapterLabel?: string;
} {
  return { ...episodePlotArgs(input), filePath: needFilePath(input) };
}

/**
 * AIで再読込の対象。**name と id のどちらも無いときの断りは道具の側**
 * （`settingsEnrich.ts` の `loadTarget`）——どちらか1つで足りるので、
 * `needOption` では「name が要ります」と片方だけを言うことになる。
 */
function settingsEnrichArgs(input: FeatureCallInput): {
  folder: string;
  recordKind?: z.infer<typeof ENRICH_RECORD_KIND_SCHEMA>;
  name?: string;
  id?: string;
  notes?: string;
  fromExtract?: boolean;
} {
  return {
    folder: input.folder,
    recordKind: option(input, "recordKind", ENRICH_RECORD_KIND_SCHEMA),
    name: option(input, "name", z.string()),
    id: option(input, "id", z.string()),
    notes: option(input, "notes", z.string()),
    fromExtract: option(input, "fromExtract", z.boolean()),
  };
}

function chapterArgs(input: FeatureCallInput): {
  folder: string;
  nameOnly?: number;
} {
  return {
    folder: input.folder,
    nameOnly: option(input, "nameOnly", z.number().int().positive()),
  };
}

function catchphraseArgs(input: FeatureCallInput): {
  folder: string;
  blurb?: string;
  rejected?: string[];
} {
  return {
    folder: input.folder,
    blurb: option(input, "blurb", z.string()),
    rejected: option(input, "rejected", z.array(z.string())),
  };
}

/** 告知を作る話。**その話の本文が要る**（合本なら話数で指す。各話あらすじと同じ指し方） */
function announceArgs(input: FeatureCallInput): {
  folder: string;
  filePath: string;
  chapter?: number;
} {
  return { folder: input.folder, filePath: needFilePath(input), chapter: input.chapter };
}

function nameArgs(input: FeatureCallInput): {
  folder: string;
  characterName: string;
  origin?: string;
} {
  return {
    folder: input.folder,
    characterName: needOption(input, "characterName", z.string().min(1)),
    origin: option(input, "origin", NAME_ORIGIN_SCHEMA),
  };
}

function chatArgs(input: FeatureCallInput): {
  folder: string;
  question: string;
  filePath?: string;
  history?: z.infer<typeof CHAT_HISTORY_SCHEMA>;
  adviceAnswers?: number[];
  writerStyle?: Record<string, unknown>;
  featureIndex?: boolean;
  overview?: boolean;
  paid?: boolean;
} {
  return {
    folder: input.folder,
    question: needOption(input, "question", z.string().min(1)),
    // **相談だけは filePath が任意**（渡すと抜粋を材料に添える）
    filePath: input.filePath,
    history: option(input, "history", CHAT_HISTORY_SCHEMA),
    adviceAnswers: option(input, "adviceAnswers", CHAT_ADVICE_ANSWERS_SCHEMA),
    writerStyle: option(input, "writerStyle", CHAT_WRITER_STYLE_SCHEMA),
    featureIndex: option(input, "featureIndex", z.boolean()),
    overview: option(input, "overview", z.boolean()),
    // 測るとき、製品と同じ料金の一文で撃てるように（P-21 v3.32）
    paid: option(input, "paid", z.boolean()),
  };
}

/* ── 転送層から呼ばれる入口 ─────────────────────────────── */

/**
 * 前提が揃っていなければ、**実行せずに断る**（設計書6.94、0.67.3）。
 *
 * 作者の指示（2026-09-18）「外部AIでも同様です」。画面には関門が立ったが、
 * 外部AIは前提を知らないまま呼び、**材料の無いまま答えを受け取っていた**
 * ——設定資料の無い作品で矛盾検知を回すと、AIは本文だけを見て矛盾を作り出す。
 *
 * **代わりの道は勝手に走らせない。** 名前を返して、呼び直してもらう
 * （`core/featurePrerequisites.ts` の断り書き）。
 *
 * **`novel.validate` には掛けない。** そこまで来ているということは、AIが
 * もう答えているということである。答えを捨てさせる理由は無いし、材料を
 * 組む側（`prompt`・`run`・`material`）で既に断っている。
 */
function assertPrerequisites(input: FeatureCallInput): void {
  const needs = featureNeeds(input.feature);
  if (needs.length === 0) return;
  /*
    次の一手を決めるために、下書きを作る feature の前提まで見る
    （プロット逆算は各話あらすじが要る。2026-10-01、不具合17）。
    何を見るかは core が決める（ここへ書き写さない）
  */
  const present = presentPrerequisites(
    input.folder,
    prerequisitesToInspect(input.feature)
  );
  const missing = missingFeaturePrerequisites(input.feature, present);
  if (missing.length === 0) return;
  throw new McpToolError(
    featurePrerequisiteRefusal({
      feature: input.feature,
      missing,
      // `novel.scan` と同じ理由の文を添える（ひな形のまま、など）
      reasons: prerequisiteReasons(input.folder, missing),
      present,
    }),
    // 同じ断りを機械の読める形でも返す（nextStep。外部AIが続けて呼べるように）
    { ...featurePrerequisiteDetail({ feature: input.feature, missing, present }) }
  );
}

export function novelPrompt(input: FeatureCallInput): unknown {
  assertPrerequisites(input);
  return withValidateNext(input, FEATURES[input.feature].prompt(input));
}

/* ── validate へ戻すときの引数の雛形（設計書6.87.15 の柱2の5）──────── */

/**
 * 雛形の中で、AIの応答を入れる所。
 *
 * **文字列にしない。** 指示の言葉はそのまま答えとして返ってくる
 * （CLAUDE.md の「繰り返し起きた失敗」3）——「ここへ応答を」のような文字列を
 * 置くと、埋め忘れた雛形がそのまま検算へ流れる。null なら、入力の形
 * （`z.string()`）でもハンドラ（`needResponse`）でも「response が要ります」で止まる。
 * 何を入れるかの説明は、雛形の外（`ValidateNext.note`）に書く。
 */
const RESPONSE_SLOT = null;

/** 雛形へ写す引数。**validate が読むものだけ**（切り方は chunkId に入っている） */
const NEXT_ARG_KEYS = ["folder", "feature", "filePath", "chapter", "options"] as const;

export interface ValidateNext {
  tool: "novel.validate";
  /** 埋める所の名前（雛形の args の中） */
  fill: "response";
  note: string;
  /**
   * 呼び出し1回ぶんの引数。チャンクに切る機能は `chunks` と同じ並びで1件ずつ
   * （chunkId まで埋めてある）、切らない機能は1件だけ
   */
  calls: Array<{ args: Record<string, unknown> }>;
}

const NEXT_NOTE =
  "AIの応答（JSONの文字列）を args.response に入れ、args ごと novel.validate へ渡してください。" +
  "ほかの値は書き換えないでください。chunks があるときは、calls は chunks と同じ並びです。";

/**
 * prompt の返事に `next` を添える（設計書6.87.15 の柱2の5）。
 *
 * **後付けをここ1か所にする。** 17の機能の prompt に1つずつ書くと、
 * 機能を足したときに雛形の無い機能が生まれる。戻し先（`validateWith`）を
 * 持つ返事——`novel.prompt` と、`novel.run` の `runner: "claude"`——にだけ付ける。
 *
 * **雛形は呼んだ側の引数から写す。** validate が読む引数（どの本文か・
 * `options`）は prompt に渡したものと同じなので、機能ごとの表を持たずに済む。
 * `options` は丸ごと写す（validate は使わない名前を読まない）。`stash` は
 * 選び取るものなので入れない。
 */
function withValidateNext(input: FeatureCallInput, result: unknown): unknown {
  if (!isRecord(result) || typeof result.validateWith !== "string") return result;
  const base: Record<string, unknown> = {};
  for (const key of NEXT_ARG_KEYS) {
    if (input[key] !== undefined) base[key] = input[key];
  }
  const chunkIds = Array.isArray(result.chunks)
    ? result.chunks
        .map((chunk) => (isRecord(chunk) ? chunk.chunkId : undefined))
        .filter((chunkId): chunkId is string => typeof chunkId === "string")
    : [];
  const calls =
    chunkIds.length > 0
      ? chunkIds.map((chunkId) => ({ args: { ...base, chunkId, response: RESPONSE_SLOT } }))
      : [{ args: { ...base, response: RESPONSE_SLOT } }];
  const next: ValidateNext = { tool: "novel.validate", fill: "response", note: NEXT_NOTE, calls };
  return { ...result, next };
}

/** `novel.validate` の `stash: true` を受け付ける機能 */
const STASHABLE_FEATURES: readonly FeatureName[] = ["settings", "synopsis", "blurb"];

export function novelValidate(input: FeatureCallInput): unknown {
  /*
    **貯めるのは、資料へ保存する道のある機能だけ**（2026-10-02）——設定資料の
    抽出（novel.extract.commit）と、各話あらすじ・作品紹介文（novel.synopsis.commit）。
    ほかの機能で黙って無視すると、呼んだ側は「貯めた」と思い込み、保存で何も出てこない
  */
  /*
    AIで再読込は、**保存の前のまとめ直し（options.fromExtract）だけ**貯められる
    （2026-10-02）。台帳の記録への再読込は承認待ちへ置く道（novel.propose）で、
    貯めても保存する道が無い
  */
  if (input.stash === true && input.feature === "settingsEnrich") {
    if (input.options?.fromExtract !== true) {
      throw new McpToolError(
        `${who(input)} で stash を使えるのは、保存の前のまとめ直し（options.fromExtract: true）だけです。` +
          "台帳の記録への再読込は、結果の proposeArgs を novel.propose へ渡してください。"
      );
    }
    return FEATURES[input.feature].validate(input);
  }
  if (input.stash === true && !STASHABLE_FEATURES.includes(input.feature)) {
    throw new McpToolError(
      `stash は設定資料の抽出・各話あらすじ・作品紹介文（feature: ${STASHABLE_FEATURES.join("／")}）と、` +
        `保存の前のまとめ直し（settingsEnrich の options.fromExtract）だけで使えます。${who(input)} の答えは貯めません。`
    );
  }
  return FEATURES[input.feature].validate(input);
}

/**
 * **`async` にしてある。** 引数が足りないときの断りは同期に起きるので、
 * そのままでは「例外」と「返り値の失敗」が混ざる——受け取る側が
 * 2通りの受け止め方をしなくて済むように、ここで揃える。
 */
export async function novelRun(input: FeatureCallInput): Promise<unknown> {
  assertPrerequisites(input);
  // runner: claude はプロンプトを返すだけなので、prompt と同じ雛形を添える
  return withValidateNext(input, await FEATURES[input.feature].run(input));
}

export function novelDetect(input: FeatureCallInput): unknown {
  const detect = FEATURES[input.feature].detect;
  if (!detect) {
    throw new McpToolError(
      `${who(input)} は novel.detect では扱えません（AIを使わずに探せるのは ${DETECT_FEATURES.join("・")} だけです）。`
    );
  }
  return detect(input);
}

export function novelMaterial(input: FeatureCallInput): unknown {
  const material = FEATURES[input.feature].material;
  if (!material) {
    throw new McpToolError(
      `${who(input)} には novel.material がありません（材料を組めるのは ${MATERIAL_FEATURES.join("・")} だけです）。`
    );
  }
  assertPrerequisites(input);
  return material(input);
}

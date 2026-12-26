import * as fs from "node:fs";
import * as nodePath from "node:path";
import { z } from "zod";
import {
  WORK_CHAT_SCHEMA,
  WORK_CHAT_TEMPERATURE,
  WORK_CHAT_VERSION,
  buildWorkChatPrompt,
  buildWorkChatSystemPrompt,
  parseWorkChatAnswer,
  type WorkChatAnswer,
  type WorkChatInput,
  type WorkChatTurn,
} from "../../prompts/workChat";
import { sanitizeRequestedPaths, type FileHint } from "../../core/chatEdit";
import {
  CHAT_OVERVIEW_DOCUMENTS,
  MAX_REQUESTED_FILES,
  formatChatOverview,
  missingFileHintsFrom,
  readRequestedFiles,
  type RequestedFileAccess,
} from "../../core/chatFileRequest";
import { episodeLabel } from "../../core/episodeLabel";
import { findMenuMentions } from "../../core/menuMentions";
import {
  guideMenuEntries,
  withMenuPaths,
  type MenuPathCard,
} from "../../core/menuPath";
import { readWorkFolderMode } from "./editorGuard";
import { parseEpisodeFileName } from "../../core/episodeParser";
import { parseEpisodeMetadata } from "../../core/metadataParser";
import { parseCollectedFile } from "../../core/collectedFile";
import { isWorkInfoFile } from "../../core/workInfoFile";
import { decodeBytes } from "../../core/textDecode";
import { buildAdvicePolicyPrompt } from "../../prompts/advicePolicy";
import { buildWriterStylePrompt } from "../../prompts/writerStyle";
import { scoreAnswers, type AdviceProfile } from "../../core/advicePolicy";
// 画面の状態に依らない材料の組み方は、製品の相談パネルと同じものを通る（R6）
import {
  WORK_CHAT_HISTORY_TURNS,
  characterNamesBlock,
  joinWorkChatSystemPrompt,
  workChatFeatureGuide,
  workChatOverviewFocus,
  workChatReaderBlocks,
} from "../../core/workChatMaterials";
import type { HelpData } from "../../core/helpMaterials";
import { appendCommunityGuide } from "../../core/helpCommunityGuide";
import { decideNumCtx } from "../../core/ollamaChat";
import { OUTPUT_RESERVE_TOKENS } from "../../ai/contextGuard";
import { HELP_FAQ } from "../../core/data/helpFaq";
import { CHANGELOG_FEATURES } from "../../core/data/changelogFeatures";
import { readerReactionChatBlockFromLedger } from "../../core/readerAdviceChat";
import {
  classifyChatContext,
  describeChatContext,
  type ChatContextKind,
} from "../../core/chatContext";
import { blankImageLines } from "../../core/imageLine";
import {
  emptyPostingLedger,
  readPostingLedger,
  POSTING_FILE,
  type PostingLedger,
} from "../../models/posting";
import { DEFAULT_SETTINGS_DIR } from "../../models/types";
import {
  readAdviceProfile,
  readWriterProfile,
  updateAdviceProfile,
  updateWriterProfile,
} from "../adviceProfileMirror";
// **指紋は `core/hash.ts` から取る**（`core/textFile.ts` の `hashText` は
// `vscode` を引くので、外から呼ぶ束には持ち込めない。設計書6.87.3）
import { hashText } from "../../core/hash";
import {
  buildWriterStyle,
  describeWriterStyleChange,
  WRITER_REVISE_LABELS,
  WRITER_REVISE_STREAK_NEEDED,
} from "../../core/writerStyle";
import { parseCharacter } from "../../models/character";
import {
  McpToolError,
  SETTINGS_SUBDIRS,
  listBodyFiles,
  readBody,
  readReaderAim,
  readReaderProfile,
  readSettingsRecords,
  resolveInsideFolder,
  settingsDirOf,
} from "./shared";
import {
  DEFAULT_ENDPOINT,
  assertLocalOrAllowed,
  ollamaContextLength,
  ollamaGenerate,
} from "./ollama";
import { askSampling } from "./sampling";
import {
  assertRunner,
  claudeNote,
  temperatureFor,
  type RunnerKind,
  validateWith,
  timeoutMsOf,
} from "./run";

/**
 * AIへの相談（P-21、設計書6.19）を外から呼ぶ。
 *
 * **チャンクが無いのが、ほかの3機能と違うところ。** 推敲・誤字脱字・矛盾は
 * 本文を切って回すが、相談は「1つの問いに1つの答え」である。だから
 * `chunkId` の往復も要らない。
 *
 * ---
 *
 * **3つの診断のうち、作品フォルダーから読めるのは1つだけである**（0.64.2に
 * 調べた。残り2つは拡張機能の控えから読む）。
 *
 * | 診断 | どこに在るか | MCPから |
 * |---|---|---|
 * | ターゲット読者（P-38） | 作品の `設定/読者像.json` | **読める**（製品と同じファイル） |
 * | 助言方針（P-21） | `globalState`（機械ごと） | **控えを読む**（下記）／答えを渡してもらう |
 * | 執筆スタイル（P-39） | `globalState`（機械ごと） | **控えを読む**（2026-09-23。助言方針と同じ道）／答えを渡してもらう |
 *
 * `globalState` は VS Code の持ち物で、作品フォルダーの外にある。
 * **MCPが読むのは渡された `folder` の配下だけ**（設計書6.87.8の守り③）なので、
 * そこを覗きにいくことはしない。
 *
 * **助言方針だけは、控えを読む**（0.71.x。設計書6.86.7）。答えを渡してもらう
 * 形だと、**9問の点数までは組み立てられても「いまの調子」（受容度・自信度）が
 * 永久に渡らない**——あれは作者に聞かずに相談から推定する値なので、
 * 渡す口そのものが無い。拡張機能が `globalStorageUri` の下（作品フォルダーの
 * 外。作者の目にも Git にも触れない）へ書き出した控えを
 * `mcp/adviceProfileMirror.ts` が読む。**渡された答えのほうが優先**で、
 * 控えも無ければこれまでどおり1字も送らない。
 *
 * **執筆スタイルも控えを読む**（2026-09-23）。以前は明示したときだけ乗り、
 * 相談で読み取った直す時期（`writerStyleSignals`）も書き戻さなかった。
 * 置き場は同じ保管庫の `writer-profile.json`（`core/writerProfileMirror.ts`）。
 *
 * **代わりに「作者が診断で答えたもの」を受け取る。** 内部の保存の形ではなく
 * 答えそのものを受け取り、**製品の関数**（`scoreAnswers`・`buildWriterStyle`）で
 * 組み立てる。写しを置かずに済むうえ、**測るのにいちばん使いやすい**——
 * 「即興派だと答えが変わるか」を、答えを差し替えるだけで試せる。
 *
 * **渡さなければ、その軸は1字も送らない。** これは製品の決まりそのもので
 * （設計書6.90.1）、未診断の作者はまさにその状態である。
 *
 * ---
 *
 * **材料は製品の相談パネルと同じ関数で組む**（2026-10-01。残課題 R6）。
 * 以前は「使い方の束」も「読者を決めていないことの断り」「読者の区分の一覧」も
 * 渡しておらず、外から測ると製品に無い答えを見ることになっていた
 * （CLAUDE.md の失敗5）。組み方は `core/workChatMaterials.ts` に1つだけ置く。
 *
 * | 材料 | 製品 | ここ |
 * |---|---|---|
 * | 使い方の束（目次・説明・手順書き）と使い方の節 | 話題で切り替え | **同じ**（`featureIndex: false` のときだけ外す） |
 * | 読者（宣言／決めていない断り／区分の一覧） | 作品があれば | **同じ** |
 * | 読者の反応（PV・ブクマ等の話のとき） | `設定/投稿状態.json` | **同じ**（同じファイルを読む） |
 * | 登場人物の名前（端役を除く・60人まで） | 見出しつき1行 | **同じ** |
 * | 画面の種類と説明（【いま開いている画面】） | 開いているファイルから | **同じ判定**（`filePath` から。無ければ「作品全体」） |
 * | 覚えておくやり取りの数 | 12 | **同じ** |
 * | 作品の全体像（話の一覧・紹介文・プロット） | 作品が決まれば毎回 | **同じ**（`overview: false` のときだけ外す） |
 *
 * **意図して違うもの**（画面の状態や、作品フォルダーの外にあるもの）:
 *
 * - 抜粋：製品はカーソルの前後・選択範囲。ここは画面が無いので**先頭から** `EXCERPT_LIMIT` 字
 * - 質問に近い場面（意味検索）：**使わない**。索引は各作品の `.aiwriter/cache/vector/` にあるが、
 *   製品と同じ材料で比べて測るため、ここでは引かない（`novel.search` が別にある。6.87.23）
 * - 作品名：製品は登録した題名。ここは登録の台帳を読まないので**フォルダー名**
 * - 助言方針・執筆スタイル：製品は `globalState`。ここは渡された答えか控え（上の表）
 */

const VALIDATE_WITH = validateWith("chat");

/** 本文の抜粋の上限（字）。製品の相談も、開いている画面の一部だけを渡す */
const EXCERPT_LIMIT = 4000;

/*
  **形の定義はここ1か所。** 束ねた道具（`features.ts`）は `options` の中身を
  `z.unknown()` で受けるので、奥へ入れる前にこの形で確かめ直す
  ——写しを持つと、片方だけ緩んだときに**製品では通らない形が MCP では通る。**
*/
export const CHAT_HISTORY_SCHEMA = z.array(
  z.object({
    role: z.enum(["author", "assistant"]),
    text: z.string(),
  })
);

export const CHAT_ADVICE_ANSWERS_SCHEMA = z
  .array(z.number().int().min(0).max(2))
  .length(9);

export const CHAT_WRITER_STYLE_SCHEMA = z.object({
  situation: z.string(),
  plan: z.string(),
  revise: z.string(),
  material: z.string(),
  outlet: z.string(),
});

/** 相談へ足した診断の内訳。**何を送ったのかを、呼ぶ側が読めるように** */
export interface ChatDiagnosisReport {
  advicePolicy: boolean;
  /**
   * 助言方針をどこから取ったか。
   *
   * **中身は返さない**（タイプの方針は systemPrompt に在るが、
   * 受容度・自信度は作者にも見せないと決めたものである。6.86.2）。
   * ここで言うのは出どころだけ——測るときに「渡した答えが効いたのか、
   * 控えが効いたのか」を取り違えないために要る。
   */
  advicePolicySource?: "input" | "mirror";
  writerStyle: boolean;
  /** 執筆スタイルをどこから取ったか（渡された答えか、拡張機能の控えか） */
  writerStyleSource?: "input" | "mirror";
  /** 読者の宣言（読者像）を足したか。false でも「決めていない」ことは渡している */
  readerType: boolean;
  /** 読者の区分の一覧を添えたか（読者の話をしている回だけ。製品と同じ） */
  readerGlossary: boolean;
  /** ターゲットシートの狙いと理由を添えたか（シートに狙いがあれば毎回。製品と同じ） */
  readerAim: boolean;
  /** 読者の反応の材料を添えたか（PV・ブクマ等の話をしている回だけ。製品と同じ） */
  readerReaction: boolean;
  /** 送らなかった軸と、その理由 */
  omitted: string[];
}

/**
 * 渡した使い方の束の内訳（製品が操作ログへ残すものと同じ項目）。
 *
 * **答えがおかしいときに、説明が届いていたのかを切り分けるため**に返す。
 * 製品も `相談: 使い方の説明 …` として同じものを記録している。
 */
export interface ChatFeatureGuideReport {
  /** 話題（`craft` なら目次を落とした回） */
  topic: string;
  /** 束を選んだ理由 */
  reason: string;
  /** 選んだ束の名前 */
  selected: string[];
  /** 渡した手順書きの題。渡さなかった回は無い */
  procedure?: string;
  /** 束の字数 */
  chars: number;
  /**
   * よくある質問・新しくできることの当たり（設計書6.27.9。製品も `相談: よくある質問 …` を残す）。
   * `hit` は下限を通った項があったか（あれば話題を創作の相談に倒さない）
   */
  help: {
    hit: boolean;
    /** 渡したよくある質問の見出し */
    faq: string[];
    /** よくある質問の段の字数（見出しを含む） */
    faqChars: number;
    /** 渡した新しくできること（「版：頭の20字」） */
    features: string[];
    /** 新しくできることの段の字数（見出しを含む） */
    featureChars: number;
  };
}

/**
 * 相談を手元の Ollama で撃つときの num_ctx（呼び手が numCtx を渡さないとき）。
 *
 * **製品の相談と同じ関数（`decideNumCtx`）で、送る字数から決める**（2026-12-08。設計書6.27.9）。
 * 以前の固定の 16384 では、相談（作り物の台で 8,431〜16,779字）が出力の見込み
 * （`OUTPUT_RESERVE_TOKENS` 8,192）と合わせて収まらなかった。
 * - モデルの上限（`/api/show` の申告）で押さえる。取れなければ以前の固定の 16384 を下回らせない
 * - 字/トークンは当て推量（作者の機械の実測の台帳は MCP からは読まない。台帳の空いた製品と同じ値）
 * - `floor`：材料を求められた2回目は、1回目に決めた値を下回らせない（段が変わると Ollama が
 *   モデルを読み込み直す）
 * 以前の条件（16384）で撃ちたいときは、呼び手が numCtx を渡す（呼び手の値が勝つ）
 */
/** モデルの上限が取れないときの下限（以前の固定の値） */
const MCP_CHAT_NUM_CTX_WHEN_UNKNOWN = 16384;

export function mcpChatNumCtx(
  promptChars: number,
  contextWindow: number | null,
  floor = 0
): number {
  const decided = decideNumCtx({
    promptChars,
    ...(contextWindow ? { contextWindow } : {}),
    outputReserve: OUTPUT_RESERVE_TOKENS,
  });
  // 上限が分からないとき、`decideNumCtx` は 8192 で頭打ちにする。相談の使い方の問いは
  // 約12,000トークンあるので、そのままでは入力が黙って切られる（実装ルール6）。
  // 以前の固定の値（入力は収まっていた）を下回らせない
  if (!contextWindow) return Math.max(decided, floor, MCP_CHAT_NUM_CTX_WHEN_UNKNOWN);
  return Math.min(Math.max(decided, floor), contextWindow);
}

/** よくある質問と新しくできることの写し（MCP の束は相談のためにあるので、静的に読む） */
const MCP_HELP_DATA: HelpData = { faq: HELP_FAQ, features: CHANGELOG_FEATURES };

export interface ChatPromptResult {
  promptVersion: string;
  systemPrompt: string;
  schema: unknown;
  /** 製品が相談で使う温度（`prompts/workChat.ts`）。**写しを持たない** */
  temperature: number;
  validateWith: string;
  userPrompt: string;
  /** 材料の塊（全体像と登場人物の名前。製品と同じ形・同じ並び）。`overview: false` なら全体像は入らない */
  reference: string[];
  /** 作品の全体像（話の一覧・紹介文・プロット）を添えたか */
  overview: boolean;
  /** 渡した使い方の束。`featureIndex: false` で外した回は null */
  featureGuide: ChatFeatureGuideReport | null;
  /** 使い方の補足・最近足した機能を渡したか（答えの後処理 `appendCommunityGuide` の条件） */
  helpMaterialsGiven: boolean;
  diagnoses: ChatDiagnosisReport;
}

export interface ChatPromptInput {
  folder: string;
  question: string;
  filePath?: string;
  history?: WorkChatTurn[];
  adviceAnswers?: number[];
  writerStyle?: Record<string, unknown>;
  /**
   * 使い方の束（操作の目次・関係しそうな説明・手順書き）とシステムプロンプトの
   * 使い方の節を渡すか。
   *
   * **省くと製品と同じ**（2026-10-01。残課題 R6）——話題で切り替え、創作の相談
   * では目次を落とす。`true` も同じ扱い。**`false` を渡したときだけ外す**
   * （以前の既定。作品の相談だけを測りたいとき、過去の測定と比べるとき）。
   */
  featureIndex?: boolean;
  /**
   * 作品の全体像（話の一覧と各話のファイルの場所・紹介文・プロット）を添えるか。
   *
   * **省くと製品と同じく添える**（2026-10-01。残課題 R6、本体の裁定）。
   * 製品の相談は作品が決まれば毎回添えるので、以前の既定（添えない）では
   * 製品と違う材料で測ることになっていた（CLAUDE.md の失敗5）。
   * **`false` を渡したときだけ外す**（過去の測定と比べるとき）。
   * 組み方は製品と同じ（`core/chatFileRequest.ts` の `formatChatOverview`）。
   */
  overview?: boolean;
  /**
   * 答えるAIが有料か。**省くと有料の扱い**（製品も、分からないときに「無料」へ
   * 倒さない）。`false` のときだけ使い方の節の料金の一文を替える（P-21 v3.32）。
   * `chatRun` は runner が ollama のとき `false` を入れる（製品の Ollama も無料）
   */
  paid?: boolean;
}

/**
 * 聞き直しの回にだけ足す材料（`chatRun` が使う）。
 *
 * 形は製品の相談パネルが2回目に渡すものと同じ（`WorkChatInput` の
 * `requestedFiles`・`missingFiles`）。
 */
export interface ChatFollowUpMaterial {
  requestedFiles?: WorkChatInput["requestedFiles"];
  missingFiles?: WorkChatInput["missingFiles"];
}

/**
 * 診断の3つを、製品と同じ順で組み立てる。
 *
 * **順も製品のまま**（`features/workChatPanel.ts` の `buildSystemPrompt`）
 * ——助言方針 → 執筆スタイル → ターゲット読者。順を変えると、
 * 同じ材料でも答えが変わりうる。
 */
function buildDiagnosisBlocks(
  folder: string,
  input: ChatPromptInput,
  now: Date
): { blocks: string[]; report: ChatDiagnosisReport; readerReminder?: string } {
  const blocks: string[] = [];
  const omitted: string[] = [];
  const report: ChatDiagnosisReport = {
    advicePolicy: false,
    writerStyle: false,
    readerType: false,
    readerGlossary: false,
    readerAim: false,
    readerReaction: false,
    omitted,
  };

  if (input.adviceAnswers) {
    // **明示が最優先。** 控えがあっても上書きしない——答えを差し替えて
    // 測る道（「即興派だと答えが変わるか」）を潰さないため
    const profile: AdviceProfile = {
      scores: scoreAnswers(input.adviceAnswers),
      answers: [...input.adviceAnswers],
      updatedAt: now.toISOString(),
    };
    blocks.push(buildAdvicePolicyPrompt(profile, now));
    report.advicePolicy = true;
    report.advicePolicySource = "input";
  } else {
    // **渡されなければ、拡張機能が書き出した控えを見る**（設計書6.86.7）。
    // ここで初めて「いまの調子」（受容度・自信度）が外からの相談にも効く
    const stored = readAdviceProfile(folder);
    if (stored) {
      blocks.push(buildAdvicePolicyPrompt(stored, now));
      report.advicePolicy = true;
      report.advicePolicySource = "mirror";
    } else {
      // **黙って省かない。** 診断していないのか、控えが届いていないのかは
      // ここでは見分けられないので、両方の直し方を並べる
      omitted.push(
        "助言方針（adviceAnswers を渡すか、拡張機能で診断すると足します）"
      );
    }
  }

  if (input.writerStyle) {
    const style = buildWriterStyle(input.writerStyle);
    if (style) {
      blocks.push(
        buildWriterStylePrompt({ style, updatedAt: now.toISOString() })
      );
      report.writerStyle = true;
      report.writerStyleSource = "input";
    } else {
      // **知らない値は受け取らない**（`buildWriterStyle` の約束）。
      // 黙って既定へ倒さず、足さなかったことを言う
      omitted.push("執筆スタイル（選択肢に無い値が混ざっていました）");
    }
  } else {
    // **渡されなければ、拡張機能が書き出した控えを見る**（2026-09-23。
    // 助言方針と同じ道）。以前は明示したときしか乗らなかった
    const stored = readWriterProfile();
    if (stored) {
      blocks.push(buildWriterStylePrompt(stored));
      report.writerStyle = true;
      report.writerStyleSource = "mirror";
    } else {
      omitted.push(
        "執筆スタイル（writerStyle を渡すか、拡張機能で作家タイプ診断をすると足します）"
      );
    }
  }

  /*
    ターゲット読者。**選び方は製品と同じ関数**（`workChatReaderBlocks`）——
    決めていなければ決めていないことだけを渡し、読者の話をしている回には
    区分の一覧を添える。以前は宣言が無ければ何も足さず、AIはこの拡張機能の
    区分を知らないまま一般論で答えていた（製品では 2026-09-21 に直した形）。
  */
  const reader = workChatReaderBlocks(
    readReaderProfile(folder),
    input.question,
    readReaderAim(folder)
  );
  blocks.push(...reader.blocks);
  report.readerType = reader.declared;
  report.readerGlossary = reader.glossary;
  report.readerAim = reader.aim;
  if (!reader.declared) {
    omitted.push(
      reader.aim
        ? "ターゲット読者（設定/読者像.json に宣言が無いので、シートの狙いと理由だけを渡しました）"
        : "ターゲット読者（設定/読者像.json に宣言が無いので、決めていないことだけを渡しました）"
    );
  }

  // 読者の反応（製品と同じ判断。台帳は同じファイルを読む）
  const reaction = readerReactionBlockOf(folder, input.question);
  if (reaction.block) {
    blocks.push(reaction.block);
    report.readerReaction = true;
  } else if (reaction.failure) {
    omitted.push(reaction.failure);
  }

  return {
    blocks,
    report,
    ...(reader.reminder ? { readerReminder: reader.reminder } : {}),
  };
}

/**
 * 読者の反応の材料（設計書6.79.7.3）。判断は製品と同じ
 * （`readerReactionChatBlockFromLedger`）。
 *
 * **台帳が無ければ空の台帳として扱う**（製品の `PostingStore.load` と同じ。
 * 記録が無いことだけは渡す——渡さないと、AIは一般論の数字で答えを埋める）。
 * **壊れていたら足さずに理由を返す**（製品も足さずに記録へ残す。直さない）。
 * 読者の反応の話でなければ台帳を開かない。
 */
function readerReactionBlockOf(
  folder: string,
  question: string
): { block?: string; failure?: string } {
  const loadLedger = (): PostingLedger => {
    const settings = settingsDirOf(folder);
    if (!settings) return emptyPostingLedger();
    const file = nodePath.join(settings, POSTING_FILE);
    if (!fs.existsSync(file)) return emptyPostingLedger();
    return readPostingLedger(JSON.parse(decodeBytes(fs.readFileSync(file)).text))
      .ledger;
  };
  try {
    const found = readerReactionChatBlockFromLedger(question, loadLedger);
    return found ? { block: found.text } : {};
  } catch (error) {
    return {
      failure: `読者の反応（設定/${POSTING_FILE} を読めませんでした: ${
        error instanceof Error ? error.message : String(error)
      }）`,
    };
  }
}

/**
 * 登場人物の名前の塊。**製品と同じ形**（`characterNamesBlock`。端役を除き、
 * 見出しつきの1行・60人まで）。
 *
 * 以前は人物と場所を1件1行で並べ、端役も含めていた。製品は場所を渡さず、
 * 端役も外すので、外から測ると材料が違っていた（R6 で揃えた）。
 * 意味検索（RAG）は使わない——あれは索引を作ってあることが前提で、
 * 製品と同じ材料で比べて測るため（索引は各作品の `.aiwriter/cache/vector/` にある。
 * 引きたいときは `novel.search`。6.87.23）。
 */
function collectReference(folder: string): string[] {
  const people = readSettingsRecords(
    folder,
    SETTINGS_SUBDIRS.characters,
    parseCharacter
  );
  const block = characterNamesBlock(
    people.records
      .filter((record) => !record.isMob)
      .map((record) => record.name)
  );
  return block ? [block] : [];
}

/**
 * 話の一覧（作品フォルダーからの相対パスと表示名）。**全体像の話の一覧と、
 * 見つからなかったときの候補は、この1つから作る**（製品の相談パネルと同じ約束）。
 *
 * 表示名は製品と同じ関数（`core/episodeLabel.ts` の `episodeLabel`）で付ける。
 * 製品の走査（`core/scanner.ts`）は `vscode` を引くので使えず、走査が使う
 * 部品（ファイル名の解析・頭書き・合本の分け方）を直に通す（`workScan.ts` と同じ考え）。
 * 並びは名前順（製品は話数順に並べ直す。候補は番号の近いものを先に選ぶので、
 * 選ばれるものは変わらない）。
 *
 * 作品情報（`about.txt`）は話ではないので入れない。読めないファイルは
 * 名前だけで並べる（製品も読めないファイルを0字の話として一覧に残す）。
 */
export function episodeHintsOf(folder: string): FileHint[] {
  return episodeEntriesOf(folder).map(({ path, label }) => ({ path, label }));
}

/**
 * 話の一覧に、話数の始まりを添えたもの。**【いま開いている画面】の説明**
 * （製品の `describeChatContext` に渡す「第N話」）にだけ使う。
 * 並べ方と表示名は `episodeHintsOf` と同じ（そちらもここから作る）。
 */
function episodeEntriesOf(
  folder: string
): Array<FileHint & { chapterStart: number | null }> {
  let files: string[];
  try {
    files = listBodyFiles(folder);
  } catch {
    return [];
  }
  const hints: Array<FileHint & { chapterStart: number | null }> = [];
  for (const relative of files) {
    const fileName = nodePath.basename(relative);
    const parsed = parseEpisodeFileName(fileName);
    let metaTitle: string | null = null;
    let chapterStart = parsed.chapterStart;
    let chapterEnd = parsed.chapterEnd;
    try {
      const text = decodeBytes(
        fs.readFileSync(resolveInsideFolder(folder, relative))
      ).text;
      if (isWorkInfoFile(fileName, text)) continue;
      metaTitle = parseEpisodeMetadata(text).title;
      // 合本はファイル名から話数を取れない。中の各話から範囲を読む（製品の走査と同じ）
      const chapters = (parseCollectedFile(text) ?? [])
        .map((episode) => episode.chapter)
        .filter((chapter): chapter is number => chapter !== null);
      if (chapters.length > 0) {
        chapterStart = Math.min(...chapters);
        chapterEnd = Math.max(...chapters);
      }
    } catch {
      // 読めなくても、ファイル名だけで並べる
    }
    hints.push({
      path: relative.split(nodePath.sep).join("/"),
      label: episodeLabel({
        fileName,
        metaTitle,
        subtitle: parsed.subtitle ?? metaTitle,
        kind: parsed.kind,
        chapterStart,
        chapterEnd,
      }),
      chapterStart,
    });
  }
  return hints;
}

/**
 * 【いま開いている画面】の種類と説明。**判定は製品と同じ関数**
 * （`classifyChatContext`・`describeChatContext`）。
 *
 * - `filePath` が無い：製品で作品を選んでファイルを開いていない相談と同じ
 *   「作品全体」（以前は「作品のファイル以外」と名乗りながら人物名を渡していた）
 * - 本文かどうかは話の一覧に在るかで決める（製品は走査の結果で決める。同じ考え）
 * - 本文なら「第N話 の本文」。話数の始まりは製品と同じく合本でも最初の話
 */
function chatContextOf(
  folder: string,
  workTitle: string,
  filePath: string | undefined
): { kind: ChatContextKind; label: string } {
  if (!filePath) {
    return { kind: "workOnly", label: describeChatContext("workOnly", workTitle) };
  }
  const relative = filePath.split(/[\\/]/).filter(Boolean).join("/");
  const episode = episodeEntriesOf(folder).find((entry) => entry.path === relative);
  const kind = classifyChatContext({
    relativePath: relative,
    settingsDirName: DEFAULT_SETTINGS_DIR,
    isEpisode: episode !== undefined,
  });
  const chapterLabel =
    episode?.chapterStart !== null && episode?.chapterStart !== undefined
      ? `第${episode.chapterStart}話`
      : null;
  return {
    kind,
    label: describeChatContext(kind, nodePath.basename(relative), chapterLabel),
  };
}

/** 作品の全体像（製品と同じ組み方）。材料が何も無ければ undefined */
function overviewOf(folder: string, focus: readonly string[]): string | undefined {
  const settings = settingsDirOf(folder);
  const documents: Array<{ label: string; file: string; text: string }> = [];
  for (const document of CHAT_OVERVIEW_DOCUMENTS) {
    if (!settings) break;
    try {
      const text = decodeBytes(
        fs.readFileSync(nodePath.join(settings, document.file))
      ).text.trim();
      if (text) documents.push({ ...document, text });
    } catch {
      // 無い文書は載せないだけ（製品と同じ）
    }
  }
  // 長い各話あらすじから載せる話は、問いに合わせて選ぶ（製品と同じ手がかり）
  return formatChatOverview({ episodes: episodeHintsOf(folder), documents, focus });
}

/**
 * AIが求めたファイルを、作品フォルダーの中からだけ読む口（`RequestedFileAccess`）。
 *
 * **外を指す指定は読まない**（`resolveInsideFolder`。`sanitizeRequestedPaths` を
 * 通したあとでも、解決したパスをもう一度確かめる。製品の `isPathInside` と同じ役）。
 * 文字コードは製品の読み方（`decodeBytes`。MCP の読み方の決まり、6.87.8 の7）。
 */
function folderAccess(folder: string): RequestedFileAccess {
  const inside = (relative: string): string | undefined => {
    try {
      return resolveInsideFolder(folder, relative);
    } catch {
      return undefined;
    }
  };
  return {
    readText: async (relative) => {
      const target = inside(relative);
      if (!target) return undefined;
      try {
        return decodeBytes(fs.readFileSync(target)).text;
      } catch {
        return undefined;
      }
    },
    siblingNames: async (relative) => {
      const target = inside(relative);
      if (!target) return undefined;
      try {
        return fs
          .readdirSync(nodePath.dirname(target), { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
      } catch {
        return undefined;
      }
    },
  };
}

export function chatPrompt(
  input: ChatPromptInput,
  followUp: ChatFollowUpMaterial = {}
): ChatPromptResult {
  const now = new Date();
  // 読者の要点は問いの直前へ（製品と同じ。残課題 M7）
  const { blocks, report, readerReminder } = buildDiagnosisBlocks(input.folder, input, now);
  const history = input.history ?? [];

  /*
    **使い方の束は製品と同じ関数で選ぶ**（R6）。話題で切り替え、創作の相談
    では目次を落とし、システムプロンプトの使い方の節も外す——切り替えの
    条件は製品と同じ1つ（`featureIndex`）。

    `featureIndex: false` のときだけ渡さない。以前はこれが既定で、
    「入れると操作の話へ寄りやすい」ので外していたが、それでは製品と
    違う材料で測ることになる（CLAUDE.md の失敗5）。
  */
  // 材料は撃った作品のモードに合わせる（作者の裁定 2026-11-06）。編集用の写しなら編集者向けの目次と順路
  const guideMode = readWorkFolderMode(input.folder) === "editor" ? "editor" : "author";
  // よくある質問と新しくできることの写しも、製品と同じ関数で選ぶ（設計書6.27.9）。MCP の束は
  // 相談のためにあるので、写しは静的に読む（`chatPrompt` は同期のまま）
  const guide =
    input.featureIndex === false
      ? undefined
      : workChatFeatureGuide(input.question, history, guideMode, MCP_HELP_DATA);
  const base = buildWorkChatSystemPrompt({
    featureIndex: guide?.featureIndex ?? false,
    paid: input.paid,
    helpMaterials: (guide?.help.text.length ?? 0) > 0,
  });
  const systemPrompt = joinWorkChatSystemPrompt(base, blocks);

  const workTitle = input.folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const context = chatContextOf(input.folder, workTitle, input.filePath);

  let excerpt = "";
  let truncated = false;
  if (input.filePath) {
    const text = blankImageLines(readBody(input.folder, input.filePath));
    truncated = text.length > EXCERPT_LIMIT;
    excerpt = truncated ? text.slice(0, EXCERPT_LIMIT) : text;
  }

  // 全体像は製品と同じく材料の先頭に置く（`buildReference` の並び）
  const overview =
    input.overview === false
      ? undefined
      : overviewOf(input.folder, workChatOverviewFocus(input.question, history));
  // 設定資料そのものを指しているときは、画面の内容と重なるので名前は省く（製品と同じ）
  const reference = [
    ...(overview ? [overview] : []),
    ...(context.kind === "settingsDoc" ? [] : collectReference(input.folder)),
  ];

  return {
    promptVersion: WORK_CHAT_VERSION,
    systemPrompt,
    schema: WORK_CHAT_SCHEMA,
    temperature: WORK_CHAT_TEMPERATURE,
    validateWith: VALIDATE_WITH,
    userPrompt: buildWorkChatPrompt({
      workTitle,
      contextKind: context.kind,
      contextLabel: context.label,
      excerpt,
      excerptTruncated: truncated,
      fromSelection: false,
      reference,
      requestedFiles: followUp.requestedFiles,
      missingFiles: followUp.missingFiles,
      // 覚えておく数も製品と同じ（長い履歴をそのまま送らない）
      history: history.slice(-WORK_CHAT_HISTORY_TURNS),
      question: input.question,
      ...(guide ? { featureGuide: guide.text } : {}),
      ...(guide?.help.text ? { helpMaterials: guide.help.text } : {}),
      ...(readerReminder ? { readerReminder } : {}),
    }),
    reference,
    overview: overview !== undefined,
    helpMaterialsGiven: (guide?.help.text.length ?? 0) > 0,
    featureGuide: guide
      ? {
          topic: guide.topic,
          reason: guide.reason,
          selected: guide.selected,
          ...(guide.procedure ? { procedure: guide.procedure } : {}),
          chars: guide.text.length,
          help: {
            hit: guide.help.hit,
            faq: guide.help.faq,
            faqChars: guide.help.faqChars,
            features: guide.help.features,
            featureChars: guide.help.featureChars,
          },
        }
      : null,
    diagnoses: report,
  };
}

export interface ChatValidateResult {
  answer: WorkChatAnswer;
  /**
   * 書き込みや実行の提案が入っていたか。
   *
   * **MCPは実行しない**（設計書6.87.7「原稿を書き換える操作を外へ出さない」）。
   * 入っていたことだけを知らせる——提案の中身は `answer` にそのまま在る。
   */
  proposals: { edit: boolean; run: boolean; reloadRecord: boolean };
  /**
   * 助言方針の控えを書き戻したときの一言。
   *
   * **黙って隠さない**（作者の機械の記録を、外からの相談が静かに書き換える
   * ことになるため）。**ただし中身は言わない**——受容度・自信度は
   * 作者にも操作ログにも出さないと決めたもの（6.86.2、`advicePolicyLogLines`）で、
   * MCP の返事から漏れては意味がない。
   */
  adviceProfileNote?: string;
  /**
   * 執筆スタイル（直す時期）の控えを書き戻したときの一言。
   *
   * **こちらは中身を言う。** 直す時期は作者自身が5問で答えた値で、
   * 作者に見せている（受容度・自信度とは扱いが違う）。黙って書き換えると、
   * 案内の並びが変わった理由が作者に分からない（設計書6.90.1「変わったら
   * 必ず見せる」）。
   */
  writerStyleNote?: string;
  /**
   * 答えの中で名指しされたメニュー項目と、その場所の図（設計書6.118）。
   *
   * 製品の相談パネルが札に添えるものと同じ（`core/menuPath.ts` の `withMenuPaths`）。
   * 名指しが無ければ省く。モードは `folder` の印で読む（省いたときは作者モード）
   */
  menuPaths?: MenuPathCard[];
}

/**
 * 応答を読み解く。
 *
 * **JSONとして読めなくても止めない。** 製品の `parseWorkChatAnswer` は、
 * 読めなかったときに**本文をそのまま `reply` にする**——相談は
 * 「形が合っているか」より「作者に答えが届くか」が大事な機能で、
 * AIが素の文で返したからといって答えを捨てない作りになっている。
 *
 * **ここで自前の門番を足さない。** 足すと「製品では読める応答が
 * MCPでは捨てられる」という差ができ、測ったものが製品の姿でなくなる
 * （設計書6.87.6 の3と同じ理由）。
 *
 * **`profileSignals` はここで拾う**（0.71.x。設計書6.86.7）。製品は
 * `workChatPanel.updateAdvicePolicy` で拾っており、ここが拾わないと
 * **外部AI経由の相談だけ、調子の推定が永久に更新されない。**
 * 値の形を絞るのは `parseWorkChatAnswer`（`parseProfileSignals`）、
 * 点数の動かし方は `applyProfileSignals` で、どちらも製品と同じものを通る。
 */
export function chatValidate(input: {
  response: string;
  /** 控えの書き戻し先。**省くと書き戻さない**（読み解くだけ） */
  folder?: string;
  /**
   * 使い方の補足・最近足した機能を渡した回か。真で、答えが作者に見えない資料を指していれば、
   * 末尾に Discord の案内を足す（製品の相談パネルと同じ後処理。設計書6.27.9）
   */
  helpMaterials?: boolean;
}): ChatValidateResult {
  const answer = parseWorkChatAnswer(input.response);
  answer.reply = appendCommunityGuide(answer.reply, input.helpMaterials === true);
  const result: ChatValidateResult = {
    answer,
    proposals: {
      edit: answer.edit !== undefined && answer.edit !== null,
      run: answer.run !== undefined && answer.run !== null,
      reloadRecord:
        answer.reloadRecord !== undefined && answer.reloadRecord !== null,
    },
  };

  if (input.folder && answer.profileSignals) {
    /*
      方針がどこにも無ければ何も起きない（"absent"）。診断していない作者の
      値を、推定で生やさないため（製品の `updateAdvicePolicy` と同じ）。

      **応答の指紋を渡す。** 外部AIは `novel.validate` を撃ち直せるので、
      渡さないと同じ答えで ±0.5 が2回効き、**「段階が1つ動くまでおおよそ
      10回の相談が要る」という歯止めが撃ち直しで迂回できる。**
    */
    const outcome = updateAdviceProfile(
      input.folder,
      answer.profileSignals,
      hashText(input.response)
    );
    if (outcome === "updated") {
      result.adviceProfileNote =
        "助言方針の推定を更新しました（内訳は出しません）。";
    } else if (outcome === "duplicate") {
      // **黙って無視しない。** 撃ち直したことを伝えないと、効かなかったのが
      // 二重取りの歯止めなのか、別の失敗なのかが呼ぶ側に分からない
      result.adviceProfileNote =
        "この答えの推定は反映済みです（同じ答えは二度効かせません）。";
    }
  }

  /*
    **直す時期の読み取り（`writerStyleSignals`）も書き戻す**（2026-09-23）。
    製品は `workChatPanel.updateWriterStyle` で拾っており、ここが拾わないと
    外部AI経由の相談だけ、作者の語った直し方が永久に反映されない。

    歯止めは製品と同じ（2回続けて同じに読めたときだけ動く）。**変わったら
    必ず見せる**——助言方針と違い、執筆スタイルは作者に見せている値なので、
    何が何へ変わったか・どう戻すかまで返す（`describeWriterStyleChange`）。
  */
  if (input.folder && answer.writerStyleSignals) {
    const update = updateWriterProfile(
      answer.writerStyleSignals,
      hashText(input.response)
    );
    if (update.outcome === "updated") {
      result.writerStyleNote = describeWriterStyleChange(
        update.before,
        update.after
      );
    } else if (update.outcome === "counted" && update.after.reviseStreak) {
      const streak = update.after.reviseStreak;
      result.writerStyleNote =
        `直す時期を「${WRITER_REVISE_LABELS[streak.value]}」と読み取りました` +
        `（${streak.count}回目。${WRITER_REVISE_STREAK_NEEDED}回続けて読み取れたら反映します）。`;
    } else if (update.outcome === "duplicate") {
      result.writerStyleNote =
        "この答えの直す時期の読み取りは反映済みです（同じ答えは二度効かせません）。";
    }
  }

  /*
    **名指しされた項目の場所の図**（設計書6.118）。製品の相談パネルは札に図を添えて出す。
    外から相談を撃つ側にも同じものを返さないと、測ったものが製品の姿でなくなる
    （設計書6.87.6 の3と同じ理由）
  */
  const mode =
    input.folder && readWorkFolderMode(input.folder) === "editor" ? "editor" : "author";
  const mentioned = findMenuMentions(answer.reply, guideMenuEntries(mode));
  if (mentioned.length > 0) result.menuPaths = withMenuPaths(mentioned, mode);

  return result;
}

export interface ChatRunInput extends ChatPromptInput {
  runner: RunnerKind;
  endpoint?: string;
  model?: string;
  allowRemote?: boolean;
  temperature?: number;
  numCtx?: number;
  /** 1回の呼び出しを待つ秒数（`run.ts` の `RunnerContext.timeoutSeconds`） */
  timeoutSeconds?: number;
}

/**
 * 1往復目でAIがファイルを求めたときの、聞き直しの記録（0.85.1）。
 *
 * **測るために全部返す。** 製品の相談パネルは、読めたファイルと見つから
 * なかったファイルを記録（`chat.md`）へ残し、画面にも「読んでいます」と
 * 出す。外から測るときも、何を求められ、何を渡し、何が無かったかが
 * 分からないと、2往復目の答えの良し悪しを読めない。
 */
export interface ChatFollowUp {
  /** 1往復目の答え（`reply`）。作者の画面には出ない回の答え */
  firstReply: string;
  /** 1往復目でAIが求めたもの（AIが書いたまま。文字列だけ） */
  requested: string[];
  /** そのうち読みに行ったもの（製品と同じ関門 `sanitizeRequestedPaths` を通したあと。最大3件） */
  needFiles: string[];
  /** 読めたファイル（拡張子違いを引き当てたときは、実際に読んだほうの場所） */
  readFiles: string[];
  /** 見つからなかったファイル */
  missingFiles: string[];
  /** 見つからなかったときにAIへ示した、作品にあるファイルの候補 */
  hints: FileHint[];
  /**
   * 2往復目でもAIがファイルを求めたか。**もう読まない**（製品も聞き直しは
   * 1回だけ）。求めていたら、その回の答えは材料が足りないまま書かれている
   */
  askedAgain: string[];
}

export type ChatRunResult =
  | {
      runner: "claude";
      note: string;
      systemPrompt: string;
      userPrompt: string;
      schema: unknown;
      temperature: number;
      validateWith: string;
      diagnoses: ChatDiagnosisReport;
    }
  | {
      runner: "ollama";
      model: string;
      temperature: number;
      diagnoses: ChatDiagnosisReport;
      /** 最後の答え（聞き直したなら2往復目）を検算したもの */
      result: ChatValidateResult;
      /** 聞き直したときだけ入る。聞き直さなかった回は null */
      followUp: ChatFollowUp | null;
    }
  | {
      /** 呼び出し元に考えてもらった（設計書6.87.12） */
      runner: "sampling";
      /** 答えたモデル。**こちらでは選べない** */
      model: string;
      temperature: number;
      diagnoses: ChatDiagnosisReport;
      /** 最後の答え（聞き直したなら2往復目）を検算したもの */
      result: ChatValidateResult;
      /** 聞き直したときだけ入る。聞き直さなかった回は null */
      followUp: ChatFollowUp | null;
    };

/** AIへ1回尋ねて、答えの本文と答えたモデルを返す（`runner` ごとの違いはここだけ） */
type AskOnce = (userPrompt: string) => Promise<{ text: string; model: string }>;

/**
 * 尋ね、ファイルを求められたら読んで**1回だけ**聞き直す（製品の相談パネルと同じ流れ）。
 *
 * - 読み方・拡張子違いの引き当て・長さの上限・見つからなかったときの候補は、
 *   製品と同じ core の部品（`core/chatFileRequest.ts`）を通す
 * - **1つも読めなくても聞き直す**（0.84.7 の製品と同じ）。見つからなかったことと
 *   候補を渡して、同じ1回の枠の中で答えさせる
 * - 検算（`chatValidate`）と控えの書き戻しは**最後の答えにだけ**掛ける。
 *   製品も、作者に見せた答え（2往復目）からだけ推定を拾う
 */
async function askWithFollowUp(
  input: ChatRunInput,
  prompt: ChatPromptResult,
  ask: AskOnce
): Promise<{
  model: string;
  result: ChatValidateResult;
  followUp: ChatFollowUp | null;
}> {
  const first = await ask(prompt.userPrompt);
  const firstAnswer = parseWorkChatAnswer(first.text);
  const wanted = sanitizeRequestedPaths(firstAnswer.needFiles, MAX_REQUESTED_FILES);
  if (wanted.length === 0) {
    return {
      model: first.model,
      result: chatValidate({
        folder: input.folder,
        response: first.text,
        helpMaterials: prompt.helpMaterialsGiven,
      }),
      followUp: null,
    };
  }

  const { files, missing } = await readRequestedFiles(wanted, folderAccess(input.folder));
  const hints =
    missing.length > 0
      ? missingFileHintsFrom(missing, episodeHintsOf(input.folder))
      : undefined;
  const again = chatPrompt(input, {
    requestedFiles: files,
    missingFiles: hints ? { paths: missing, ...hints } : undefined,
  });
  const second = await ask(again.userPrompt);
  const result = chatValidate({
    folder: input.folder,
    response: second.text,
    helpMaterials: prompt.helpMaterialsGiven,
  });

  return {
    model: second.model,
    result,
    followUp: {
      firstReply: firstAnswer.reply,
      requested: Array.isArray(firstAnswer.needFiles)
        ? firstAnswer.needFiles.filter(
            (entry): entry is string => typeof entry === "string"
          )
        : [],
      needFiles: wanted,
      readFiles: files.map((file) => file.path),
      missingFiles: missing,
      hints: hints?.available ?? [],
      askedAgain: sanitizeRequestedPaths(result.answer.needFiles, MAX_REQUESTED_FILES),
    },
  };
}

export async function chatRun(given: ChatRunInput): Promise<ChatRunResult> {
  // **省略を既定で埋めない**（設計書6.87.8 の5）
  assertRunner(given.runner);
  // 手元の Ollama は無料なので、製品と同じく料金の一文を替える（P-21 v3.32）。
  // claude・sampling は呼び出し元のAIで、有料か分からないので有料の扱いのまま
  const input: ChatRunInput =
    given.runner === "ollama" && given.paid === undefined
      ? { ...given, paid: false }
      : given;
  const prompt = chatPrompt(input);
  // **明示が無ければ製品と同じ**（6.87.16）。決め方は `run.ts` に1つだけ
  const temperature = temperatureFor(input, prompt.temperature);

  if (input.runner === "claude") {
    // **この道は1往復だけ**（プロンプトを返すだけで、答えはこちらに来ない）。
    // 聞き直すなら、呼び出し元が求められたファイルを filePath で渡して呼び直す
    return {
      runner: "claude",
      note: claudeNote(VALIDATE_WITH),
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      schema: prompt.schema,
      temperature,
      validateWith: VALIDATE_WITH,
      diagnoses: prompt.diagnoses,
    };
  }

  if (input.runner === "sampling") {
    // **呼び出し元に考えてもらい、検算まで通す**（設計書6.87.12）
    const done = await askWithFollowUp(input, prompt, async (userPrompt) => {
      const reply = await askSampling({
        folder: input.folder,
        systemPrompt: prompt.systemPrompt,
        userPrompt,
        temperature,
      });
      return { text: reply.text, model: reply.model };
    });
    return {
      runner: "sampling",
      model: done.model,
      temperature,
      diagnoses: prompt.diagnoses,
      result: done.result,
      followUp: done.followUp,
    };
  }

  const model = input.model;
  if (!model) {
    throw new McpToolError("runner が ollama のときは model が要ります。");
  }
  // モデルの上限（製品の相談と同じ押さえ）。呼び手が numCtx を渡したときは引かない（その値が勝つ）。
  // 取れなければ null（`mcpChatNumCtx` が製品と同じ UNKNOWN_CONTEXT_WINDOW で押さえる）。
  // 遠くの Ollama の許しは、本文を送る `ollamaGenerate` が見る
  let contextWindow: number | null = null;
  if (input.numCtx === undefined) {
    try {
      assertLocalOrAllowed(input.endpoint ?? DEFAULT_ENDPOINT, input.allowRemote);
      contextWindow = await ollamaContextLength({ endpoint: input.endpoint, model });
    } catch {
      contextWindow = null;
    }
  }
  // 材料を求められた2回目は、1回目に決めた値を下回らせない（読み込み直しを避ける）
  let decided = 0;
  const done = await askWithFollowUp(input, prompt, async (userPrompt) => {
    decided =
      input.numCtx ??
      mcpChatNumCtx(prompt.systemPrompt.length + userPrompt.length, contextWindow, decided);
    const response = await ollamaGenerate({
      endpoint: input.endpoint,
      model,
      systemPrompt: prompt.systemPrompt,
      userPrompt,
      schema: prompt.schema,
      numCtx: decided,
      temperature,
      allowRemote: input.allowRemote,
      timeoutMs: timeoutMsOf(input.timeoutSeconds),
    });
    return { text: response.text, model };
  });

  return {
    runner: "ollama",
    model,
    temperature,
    diagnoses: prompt.diagnoses,
    result: done.result,
    followUp: done.followUp,
  };
}

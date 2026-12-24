import * as fs from "node:fs";
import * as nodePath from "node:path";
import { z } from "zod";
import { runnerRefusal } from "./runnerChoices";
import {
  DEFAULT_MANUSCRIPT_DIR,
  DEFAULT_SETTINGS_DIR,
  SUPPORTED_EXTENSIONS,
} from "../../models/types";
import { goesOutside } from "../../core/pathText";
import { resolveManuscriptDirSync } from "../../core/manuscriptFolderRule";
import { decodeBytes } from "../../core/textDecode";
import { parseEpisodeFileName } from "../../core/episodeParser";
import { isWorkInfoFile } from "../../core/workInfoFile";
import { parseReaderProfile } from "../../core/readerProfileParse";
import {
  extractAuthorBlock,
  readAim,
  TARGET_SHEET_FILE,
  type ReaderAim,
} from "../../core/targetSheetDoc";
import {
  publicityReaderFromSheet,
  type PublicityReader,
} from "../../core/publicityReader";
import {
  READER_PROFILE_FILE,
  type ReaderProfile,
} from "../../models/readerProfile";
import {
  chunksOfSources,
  episodeBodySources,
  type EpisodeBodySource,
} from "../../core/episodeChunks";
import { decideChunkSize, type Chunk } from "../../core/chunker";
import { matchWorkFormat, type WorkFormatKey } from "../../core/workFormat";
import { parsePlotMarkdown } from "../../core/plotDoc";
import { externalChunkIdOf, externalChunksOfText } from "../../core/externalExtractStash";
import { memoMarkersOfFolder } from "./memoMarkersOfFolder";

/**
 * ツールの土台（設計書6.87.8）。
 *
 * **ここには「読む」しか無い。** 外から呼ぶ口は読む・測る・提案するまでで、
 * 原稿も設定資料も書き換えない（6.87.7）。書き戻しは作者の操作を起点にする。
 *
 * **ファイルの読み方は Node の `fs`、解釈は製品の関数**（6.87.8 の7）。
 * `vscode.workspace.fs` を通らないだけで、文字コードの判定（`decodeBytes`）・
 * 話の分け方（`episodeBodySources`）・切り方（`chunksOfSources`）は
 * 拡張機能とまったく同じものを通す。写すと、直したはずの不具合が
 * MCP 側にだけ残る。
 */

/** 作者に見せる、その場で直せる失敗。転送層が `isError` にして返す */
export class McpToolError extends Error {
  /**
   * @param detail 機械の読める中身（任意）。転送層が文章の**あとに**別の
   *   text として返す（`mcpToolErrorDetail`）。前提の断りの `nextStep` が
   *   これで、外部AIが日本語を読み解かずに次の呼び出しを決められる
   *   （2026-10-01、不具合17）。文章は先頭のまま変えないので、
   *   文章だけを読む呼び出し元は今までどおり動く
   */
  constructor(
    message: string,
    readonly detail?: Readonly<Record<string, unknown>>
  ) {
    super(message);
  }
}

/** 失敗に添える機械の読める中身（JSON の文字列）。無ければ undefined */
export function mcpToolErrorDetail(error: unknown): string | undefined {
  if (!(error instanceof McpToolError) || !error.detail) return undefined;
  return JSON.stringify(error.detail, null, 2);
}

/**
 * 設定資料の置き場所（`設定/` の下）。
 *
 * 名前は `characterStore.ts`・`abilityStore.ts`・`foreshadowStore.ts` が
 * 持っているが、**どれも `vscode` を import している**ので束へ持ち込めない。
 * ずれると「資料が1件も無い」と見えるだけで止まらないので、
 * `test/unit/mcp/mcpTools.test.ts` が作り物のフォルダーで読めることを見る。
 */
export const SETTINGS_SUBDIRS = {
  characters: "characters",
  locations: "locations",
  world: "world",
  foreshadows: "foreshadows",
  /*
    **能力と組織**（0.64.1、誤字脱字を出すときに足した）。
    どちらも `core/abilityStore.ts` の `directoryName` と同じ名前である。
    固有名詞の辞書は人物・能力・場所・組織の4つで組む決まりなので、
    2つだけでは製品と違う辞書を作ることになる。
  */
  abilities: "abilities",
  organizations: "organizations",
} as const;

/** 各話あらすじ（`core/synopsisStore.ts` の `CHAPTER_SYNOPSES_FILE`） */
export const SYNOPSES_FILE = "chapter_synopses.json";
/** 作者が「直さない」と決めた語（`core/keepWordStore.ts` の `KEEP_WORDS_FILE`） */
export const KEEP_WORDS_FILE = "keep_words.json";
/** プロット（`core/workRegistry.ts` の `PLOT_FILE`） */
export const PLOT_FILE = "plot.md";
/** 作者が足した項目の定義（`core/customFieldStore.ts` の `CUSTOM_FIELDS_FILE`） */
export const CUSTOM_FIELDS_FILE = "custom_fields.json";

/** どのツールにも要る入力。**作品フォルダーの外は読まない** */
export const FOLDER_INPUT = {
  folder: z
    .string()
    .describe("作品フォルダーの場所。この配下のファイルだけを読みます"),
};

/**
 * 本文の行き先は、呼ぶ側が明示する（設計書6.87.6 の2）。
 *
 * **既定を作らない。** `ollama` なら原稿は機械の外へ出ないが、`claude` は
 * 本文が Anthropic へ渡る。省略を「安全なほう」で埋めると、作者が選んだ
 * ことにならない。
 */
export const RUNNER_INPUT = {
  runner: z
    /*
      **断るときの文は、ハンドラと同じもの**（`runnerChoices.ts`。設計書6.87.15 の柱2の3）。
      runner を省いた呼び出しはここで止まるので、既定の文（3つの名前の羅列）のままだと、
      sampling に対応していない相手にも sampling を勧めることになる。
      文は断るたびに組む（接続の宣言は、この形を作ったあとで届く）
    */
    .enum(["ollama", "claude", "sampling"], { error: () => runnerRefusal() })
    .describe(
      "本文の行き先。ollama＝手元のOllamaで検算まで通す（原稿は外へ出ない）／" +
        "claude＝プロンプトだけ返す（本文がAnthropicへ渡る）／" +
        "sampling＝呼び出し元に考えてもらい、検算まで通す" +
        "（本文は呼び出し元へ渡る。対応していない呼び出し元では使えません）。省略できません"
    ),
};

/** 手元の Ollama へ投げるときの宛先 */
export const OLLAMA_INPUT = {
  endpoint: z
    .string()
    .optional()
    .describe("Ollama の場所。既定は http://localhost:11434"),
  model: z.string().optional().describe("モデル名（runner が ollama のとき必須）"),
  allowRemote: z
    .boolean()
    .optional()
    .describe("手元以外の宛先へ本文を送ることを明示的に許す"),
  /*
    **1回の呼び出しを待つ秒数**（2026-10-08）。書き続けて終わらないモデルを
    チャンク単位で打ち切るための時計で、ここで決めた秒数を過ぎたチャンクだけが
    失敗になり、残りは続く。製品の待ち時間（設定・台帳）はこの束から読めないので、
    同じ条件で測るなら呼ぶ側が渡す
  */
  timeoutSeconds: z
    .number()
    .positive()
    .optional()
    .describe(
      "runner が ollama のとき、1回の呼び出し（1チャンク）を待つ秒数。過ぎたチャンクだけ失敗にして残りを続けます。既定と上限は1800秒"
    ),
};

/**
 * `folder` の配下だけを指しているか確かめて、絶対パスにする。
 *
 * `..` で外へ出る指定は断る。**判定は `core/pathText.ts` の `goesOutside`**
 * ——区切り文字の取り違えで「外を中と誤判定する」のを避けるため、
 * 製品と同じものを通す。
 */
export function resolveInsideFolder(folder: string, relative: string): string {
  const base = nodePath.resolve(folder);
  const candidate = nodePath.resolve(base, relative);
  if (goesOutside(base, nodePath.relative(base, candidate))) {
    throw new McpToolError(
      `作品フォルダーの外は読めません: ${relative}（${folder} の配下を指定してください）`
    );
  }
  return candidate;
}

/**
 * 本文の置き場所。`本文/` が無ければ作品フォルダーの直下。
 *
 * **決め方は拡張機能と同じもの**（`core/manuscriptFolderRule.ts`）を通す。
 * `本文/` が空で、直下に原稿があるなら直下を見る——git は空のフォルダーを
 * 運ばないので、機械ごとに `本文/` の有無が違い、見え方が割れていた
 * （机のPCで第1話が見えなかった件）。読むのは Node の同期の `fs`。
 */
export function bodyDirOf(folder: string): string {
  const base = nodePath.resolve(folder);
  if (!fs.existsSync(base)) {
    throw new McpToolError(`作品フォルダーが見つかりません: ${folder}`);
  }
  return resolveManuscriptDirSync(
    {
      root: base,
      manuscript: nodePath.join(base, DEFAULT_MANUSCRIPT_DIR),
      settings: nodePath.join(base, DEFAULT_SETTINGS_DIR),
    },
    {
      kind(location) {
        try {
          const info = fs.statSync(location);
          return info.isDirectory() ? "directory" : info.isFile() ? "file" : "other";
        } catch (error) {
          // 見つからないときだけ「無い」。それ以外は投げる（拡張機能と同じ）
          if ((error as { code?: unknown }).code === "ENOENT") return "missing";
          throw error;
        }
      },
      list(location) {
        try {
          return fs.readdirSync(location, { withFileTypes: true }).map(
            (entry) =>
              [
                entry.name,
                entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
              ] as const
          );
        } catch {
          return undefined;
        }
      },
    }
  );
}

/**
 * 作品の名前。**フォルダーの名前を使う。**
 *
 * 台帳（`workRegistry.ts`）は `vscode` を引き込むので束へ持ち込めない。
 * プロンプトでの使い道は「どの作品の話か」を伝えることなので、
 * フォルダー名で足りる。**2か所が別々に書いていたのをここへ寄せた**
 * （0.66.0。片方が末尾の区切りを落とさない書き方だった）。
 */
export function workTitleOf(folder: string): string {
  return (
    nodePath
      .resolve(folder)
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() ?? ""
  );
}

/** 設定資料の置き場所（`設定/`）。無ければ undefined */
export function settingsDirOf(folder: string): string | undefined {
  const dir = nodePath.join(nodePath.resolve(folder), DEFAULT_SETTINGS_DIR);
  return fs.existsSync(dir) ? dir : undefined;
}

export interface OrderedEpisodeBody {
  /** 作品フォルダーからの相対パス */
  filePath: string;
  /** 話数。読み取れなければ null */
  chapter: number | null;
  body: string;
}

/**
 * 本文を**話数の順**に取り出す（0.66.0）。
 *
 * **名前順では足りない。** カクヨムからダウンロードした作品には
 * `about.txt`（作品情報）が入っており、名前順では先頭に来る——
 * **冒頭診断が、第1話ではなく作品説明を診断していた**
 * （2026-09-16、作者の実データで見つけた。単体テストでは出なかった）。
 *
 * **製品の走査と同じ考えで並べる**（`core/scanner.ts` の `compareEpisodes`）。
 * 話数の読めるものを先に、小さい順。読めないものは後ろへ置く——捨てはしない
 * （話数の無い形で書いている作品もある）。
 *
 * 合本は中の話ごとに分ける（`episodeBodySources`）ので、**1ファイルに
 * 全話が入っていても第1話を取り出せる。**
 */
export function orderedEpisodeBodies(folder: string): OrderedEpisodeBody[] {
  const found: OrderedEpisodeBody[] = [];
  for (const filePath of listBodyFiles(folder)) {
    let text: string;
    try {
      text = readBody(folder, filePath);
    } catch {
      // 読めないファイルで止めない（競合マーカーのあるものもここ）
      continue;
    }
    const fileName = nodePath.basename(filePath);

    /*
      **作品情報（`about.txt`）は材料から外す**（作者の実データ、2026-09-19）。

      並べ替え（下の `sort`）だけでは「先頭に来ない」だけで、材料には
      残っていた——冒頭診断は助かるが、プロット逆算や紹介文には
      **作品説明が1話として混ざったまま**だった。
    */
    if (isWorkInfoFile(fileName, text)) continue;

    const parsed = parseEpisodeFileName(fileName);
    for (const source of episodeBodySources(filePath, text, {
      chapterStart: parsed.chapterStart,
      chapterEnd: parsed.chapterEnd,
    })) {
      if (!source.body.trim()) continue;
      found.push({
        filePath,
        chapter: source.chapterStart ?? null,
        body: source.body,
      });
    }
  }

  return found.sort((left, right) => {
    // **話数の読めないものは後ろへ**（製品の `compareEpisodes` と同じ）
    if (left.chapter === null && right.chapter === null) {
      return left.filePath.localeCompare(right.filePath, "ja");
    }
    if (left.chapter === null) return 1;
    if (right.chapter === null) return -1;
    if (left.chapter !== right.chapter) return left.chapter - right.chapter;
    return left.filePath.localeCompare(right.filePath, "ja");
  });
}

/** 本文フォルダーの `.txt`/`.md` を、名前順に並べて返す（作品フォルダーからの相対） */
export function listBodyFiles(folder: string): string[] {
  const base = nodePath.resolve(folder);
  const dir = bodyDirOf(folder);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) =>
      SUPPORTED_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))
    )
    .sort((a, b) => a.localeCompare(b, "ja"))
    .map((name) => nodePath.relative(base, nodePath.join(dir, name)));
}

/**
 * 1ファイルを読む。**バイト列を取って、解釈は製品に任せる**（6.87.8 の7）。
 *
 * 競合マーカーのあるファイルは、製品と同じくAIへ掛けない。
 */
export function readBody(folder: string, relative: string): string {
  const absolute = resolveInsideFolder(folder, relative);
  let bytes: Uint8Array;
  try {
    bytes = fs.readFileSync(absolute);
  } catch (error) {
    throw new McpToolError(
      `本文を読めませんでした: ${relative}（${describeError(error)}）`
    );
  }
  const decoded = decodeBytes(bytes);
  if (decoded.hasConflictMarkers) {
    throw new McpToolError(
      `Gitの競合マーカーが残っています: ${relative}（先に解消してください）`
    );
  }
  return decoded.text;
}

/** JSONの設定資料を1つ読む。読めなければ undefined（黙って直さない） */
function readJson(file: string): unknown | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * `設定/<subdir>/*.json` を全部読む。
 *
 * `parse` は `models/` の検証（`parseCharacter` など）。**壊れているものは
 * 飛ばして数える**——製品と同じく、勝手に直して書き戻すことはしない
 * （ここはそもそも書かない）。
 */
export function readSettingsRecords<T>(
  folder: string,
  subdir: string,
  parse: (raw: unknown) => T
): {
  records: T[];
  unreadable: number;
  /**
   * 読めなかったファイルの名前（0.85.1）。**件数だけでは足りない道具がある**
   * ——`pending.list` は、製品が「読めない人物ファイルがあるので組み立てない」
   * と止まるのと同じ場面で、どのファイルかを返す
   */
  unreadableFiles: string[];
} {
  const settings = settingsDirOf(folder);
  if (!settings) return { records: [], unreadable: 0, unreadableFiles: [] };
  const dir = nodePath.join(settings, subdir);
  if (!fs.existsSync(dir)) return { records: [], unreadable: 0, unreadableFiles: [] };

  const records: T[] = [];
  const unreadableFiles: string[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    const raw = readJson(nodePath.join(dir, name));
    if (raw === undefined) {
      unreadableFiles.push(name);
      continue;
    }
    try {
      records.push(parse(raw));
    } catch {
      unreadableFiles.push(name);
    }
  }
  return { records, unreadable: unreadableFiles.length, unreadableFiles };
}

/** `設定/` の直下のファイルを1つ読む（あらすじ・直さない語）。無ければ undefined */
export function readSettingsFile(
  folder: string,
  fileName: string
): unknown | undefined {
  const settings = settingsDirOf(folder);
  if (!settings) return undefined;
  const file = nodePath.join(settings, fileName);
  if (!fs.existsSync(file)) return undefined;
  return readJson(file);
}

/**
 * `readSettingsFile` と同じ所を読むが、**壊れた JSON は「無い」と同じにせず投げる**。
 *
 * 作者の判断の控え（［この字で通す］・［これは意図的］）に使う。空として扱うと、作者が
 * 外した指摘が黙って戻る。呼ぶ側はファイルの名前を添えて `McpToolError` に直す。
 */
export function readSettingsFileStrict(folder: string, fileName: string): unknown | undefined {
  const settings = settingsDirOf(folder);
  if (!settings) return undefined;
  const file = nodePath.join(settings, fileName);
  if (!fs.existsSync(file)) return undefined;
  const text = fs.readFileSync(file, "utf8");
  // 先頭の BOM は外す。作者がメモ帳などで手で直すと付き、拡張機能の側（TextDecoder）は
  // 読めるのに、こちらだけ「壊れている」と止まる
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/**
 * 作品の `設定/読者像.json` を読む（設計書6.91）。
 *
 * **壊れていたら足さない（止めない）。** 読者像はどの機能でも「あれば
 * 足す」材料なので、読めない台帳のせいで本来の仕事が止まるほうが困る。
 *
 * **ここに1つだけ置く。** 相談（chat）とあらすじ（episode）の両方が
 * 読むので、それぞれに写しを持つと、片方だけが直る日が来る。
 */
export function readReaderProfile(folder: string): ReaderProfile | undefined {
  const raw = readSettingsFile(folder, READER_PROFILE_FILE);
  if (raw === undefined) return undefined;
  try {
    return parseReaderProfile(raw);
  } catch {
    return undefined;
  }
}

/**
 * 狙いの読者（0.82.5。設計書6.6.5）。**製品と同じ優先順位**で決める
 * ——ターゲットシートの狙い → 読者像 → 無し。ここだけ添えないと、
 * 測った紹介文が製品と違う材料で作られたことになる（CLAUDE.md の失敗5）。
 *
 * **読めなければ添えない（止めない）。** 読者はどの機能でも「あれば足す」材料で、
 * 読めないシートのせいで本来の仕事が止まるほうが困る（`readReaderProfile` と同じ）。
 *
 * 紹介文・キャッチコピーと冒頭診断（直す方向）の両方が読むので、ここに1つだけ置く。
 */
export function readPublicityReader(folder: string): PublicityReader | undefined {
  return publicityReaderFromSheet(
    readTargetSheetText(folder),
    readReaderProfile(folder)
  );
}

/**
 * 作者の狙いと理由（相談へ渡す。設計書6.108.6 の⑤）。**製品と同じ約束**で
 * 読む——作者の欄の印が無い紙からは読まない。読めなければ undefined（止めない）。
 */
export function readReaderAim(folder: string): ReaderAim | undefined {
  const text = readTargetSheetText(folder);
  return text === undefined ? undefined : readAim(extractAuthorBlock(text));
}

/** `設定/ターゲットシート.md` の中身。無ければ（読めなければ）undefined */
function readTargetSheetText(folder: string): string | undefined {
  const settings = settingsDirOf(folder);
  if (!settings) return undefined;
  const file = nodePath.join(settings, TARGET_SHEET_FILE);
  if (!fs.existsSync(file)) return undefined;
  try {
    return decodeBytes(fs.readFileSync(file)).text;
  } catch {
    return undefined;
  }
}

/** `設定/plot.md` の中身。無ければ undefined */
export function readPlotMarkdown(folder: string): string | undefined {
  const settings = settingsDirOf(folder);
  if (!settings) return undefined;
  const file = nodePath.join(settings, PLOT_FILE);
  if (!fs.existsSync(file)) return undefined;
  try {
    return decodeBytes(fs.readFileSync(file)).text;
  } catch {
    return undefined;
  }
}

/**
 * 作品の形式（プロットの `## 形式`）。製品の `readWorkFormat` と同じ読み方。
 * 話の見出しの形が変わる（`announce`・`read` の道具が使う）
 */
export function workFormatOf(folder: string): WorkFormatKey | undefined {
  const plot = readPlotMarkdown(folder);
  return plot === undefined ? undefined : matchWorkFormat(parsePlotMarkdown(plot).sections.format);
}

/**
 * 1ファイルを、製品と同じ手順でチャンクへ切る。
 *
 * **合本は話ごとに分ける**（`episodeBodySources`）。丸ごと切ると、全チャンクの
 * 話数が先頭の話数になる。
 *
 * **まとめ送信（`mergeChars`）はしない。** 拡張機能は送信回数を減らすために
 * 隣どうしをまとめるが、外から呼ぶ口では**チャンクの番号が呼び出しをまたいで
 * 変わらない**ほうが大事である（`prompt` で受け取った番号を `validate` へ
 * 返すため）。まとめ方はファイルの並びや対象の選び方で変わる。
 */
export function chunksOfWorkFile(
  folder: string,
  relative: string,
  numCtx: number
): { chunks: Chunk[]; maxChars: number; sources: EpisodeBodySource[] } {
  const text = readBody(folder, relative);
  const parsed = parseEpisodeFileName(nodePath.basename(relative));
  const sources = episodeBodySources(relative, text, {
    chapterStart: parsed.chapterStart,
    chapterEnd: parsed.chapterEnd,
  });
  const maxChars = decideChunkSize(numCtx);
  return {
    chunks: chunksOfSources(sources, { maxChars, memoMarkers: memoMarkersOfFolder(folder) }),
    maxChars,
    sources,
  };
}

/**
 * `chunkIndex` が指定されていれば、そのチャンクだけに絞る。
 *
 * **数えるのは、切り終えた並びの何番目か**（`chunk.index` ではない）。
 * `chunk.index` は**話ごとに0から振り直される**ので、合本（1ファイルに
 * 何話も入っている）で `chunkIndex: 0` と言われると、**3話ぶんが返っていた**
 * （0.64.3で直した。それまでは「1つに絞ったつもりが絞れていない」）。
 */
export function selectChunks(chunks: Chunk[], chunkIndex?: number): Chunk[] {
  if (chunkIndex === undefined) return chunks;
  const found = chunks[chunkIndex];
  if (!found) {
    throw new McpToolError(
      `チャンク ${chunkIndex} がありません（このファイルは ${chunks.length} チャンクです）`
    );
  }
  return [found];
}

/**
 * チャンクの呼び名。
 *
 * **切り方が変われば名前も変わる**ように、切った大きさまで入れてある。
 * `prompt` を取ったときと違う `numCtx` で `validate` を呼ぶと、別の本文を
 * 相手に検算することになるので、そこで気づけるようにする。
 *
 * **話数も入れる**（0.64.3で足した）。`chunk.index` は**話ごとに0から
 * 振り直される**ので、合本（1ファイルに何話も入っている）で各話が1つの
 * チャンクに収まると、**3話とも同じ名前になっていた**。`chunkFromId` は
 * 最初に当たったものを返すので、**第2話を検算したつもりで第1話の本文と
 * 照合していた**——根拠照合（本文に実在するか）が誤り、
 * 「何も指摘しない」か「全部が本文に無い」に倒れる。
 *
 * 話数が読めないファイルは `x`。
 *
 * **形の本体は `core/externalExtractStash.ts` にある**（2026-10-16）。拡張機能の
 * `run.request`（feature: settings）も同じ名前で貯めるので、写しを持たない。
 */
export function chunkIdOf(
  relative: string,
  chunk: Chunk,
  maxChars: number
): string {
  return externalChunkIdOf(relative, chunk, maxChars);
}

export interface ParsedChunkId {
  filePath: string;
  /** 話数。読めないファイルなら null */
  chapter: number | null;
  index: number;
  maxChars: number;
}

export function parseChunkId(chunkId: string): ParsedChunkId {
  const at = chunkId.lastIndexOf("@");
  const hash = chunkId.lastIndexOf("#", at);
  if (at < 0 || hash < 0) {
    throw new McpToolError(
      `chunkId の形が違います: ${chunkId}（prompt か run が返したものをそのまま渡してください）`
    );
  }
  const body = chunkId.slice(hash + 1, at);
  const dash = body.lastIndexOf("-");
  if (dash < 0) {
    // **古い形（話数の無いもの）は受け取らない。** 受け取ると、合本で
    // 別の話と照合していた頃の鍵がそのまま通ってしまう
    throw new McpToolError(
      `chunkId の形が違います: ${chunkId}（0.64.3 で話数が入る形に変わりました。prompt を取り直してください）`
    );
  }
  const chapterText = body.slice(0, dash);
  const chapter = chapterText === "x" ? null : Number(chapterText);
  const index = Number(body.slice(dash + 1));
  const maxChars = Number(chunkId.slice(at + 1));
  if (
    (chapter !== null && !Number.isInteger(chapter)) ||
    !Number.isInteger(index) ||
    !Number.isInteger(maxChars)
  ) {
    throw new McpToolError(`chunkId の形が違います: ${chunkId}`);
  }
  return { filePath: chunkId.slice(0, hash), chapter, index, maxChars };
}

/**
 * `chunkId` から、そのチャンクをもう一度組み立てる。
 *
 * **検算には本文そのものが要る**（AIが言った箇所が本文に実在するかを
 * 照合するため）。`chunkId` に切り方まで入れてあるので、同じ切り方で
 * 切り直せば同じチャンクになる。
 */
export function chunkFromId(folder: string, chunkId: string): Chunk {
  const parsed = parseChunkId(chunkId);
  const text = readBody(folder, parsed.filePath);
  // **切り方は拡張機能の `run.request`（settings）と同じ関数**（貯めた答えを照合するため）
  const chunks = externalChunksOfText(parsed.filePath, text, parsed.maxChars, memoMarkersOfFolder(folder)).map(
    (item) => item.chunk
  );
  // **話数まで見て引く。** `index` だけで引くと、合本では最初の話の
  // チャンクが当たる（0.64.3で直した。`chunkIdOf` の断り書き）
  const chunk = chunks.find(
    (item) =>
      item.index === parsed.index &&
      (item.chapterStart ?? null) === parsed.chapter
  );
  if (!chunk) {
    throw new McpToolError(
      `${chunkId} に当たるチャンクがありません（本文が変わっていませんか）`
    );
  }
  return chunk;
}

/**
 * そのチャンクが何話か。
 *
 * `chunker.ts` の `describeChunkScope` はファイルごとの見出しを引く形なので、
 * **合本（1ファイルに何話も入っている）では全チャンクが同じ見出しになる。**
 * ここではチャンクが持っている話数をそのまま読む。
 */
export function chapterLabelOf(chunk: Chunk): string {
  const start = chunk.chapterStart;
  const end = chunk.chapterEnd;
  if (start === null) return "話数不明";
  if (end === null || end === start) return `第${start}話`;
  return `第${start}〜${end}話`;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 保存のあと、貯めた答えを消せなかったときに `nextStep` へ足す1文。**保存の成否とは別のこと**として言う */
export function stashLeftNote(detail: string): string {
  return (
    `貯めた答えを消せませんでした（${detail}）。保存の結果は上のとおりで、やり直しは要りません。` +
    "もう一度呼んでも、既にある記録は断るだけで上書きしません。"
  );
}

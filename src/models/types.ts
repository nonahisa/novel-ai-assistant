/** 登録された作品 */
export interface WorkEntry {
  /** 作品の一意ID */
  id: string;
  /** 表示名（既定はフォルダ名） */
  title: string;
  /** 作品フォルダの絶対パス */
  folderPath: string;
  /** 登録日時 (ISO8601) */
  registeredAt: string;
  /**
   * 「編集者として参加」で登録した作品か（2026-11-05 夜。設計書5.6.6）。編集者モードの
   * 編集者メニューは、この印のある作品（と、印の無い既存の参加作品）だけを出す
   */
  joinedAsEditor?: boolean;
}

/**
 * 改行コード。
 *
 * **定義をここに置くのは、`models` が `core` を引けないため**である
 * （依存の向きは views/features → core → models）。`core/textFile.ts` は
 * ここから輸入して再輸出しているので、**値の並びを2か所に書かない。**
 */
export type Eol = "\n" | "\r\n" | "\r";

/** 本文ファイル1件の情報 */
export interface EpisodeFile {
  /** 絶対パス */
  filePath: string;
  /** ファイル名（拡張子含む） */
  fileName: string;
  /** 拡張子 (".txt" | ".md") */
  ext: string;
  /** 開始話数。判定できない場合 null */
  chapterStart: number | null;
  /** 終了話数。単話なら chapterStart と同じ */
  chapterEnd: number | null;
  /** ファイル名から抽出したサブタイトル。無い場合 null */
  subtitle: string | null;
  /** 種別 */
  kind: EpisodeKind;
  /** ファイル名が初期状態（数字のみ）か */
  isInitialName: boolean;
  /**
   * 日付で名付けられたファイルの投稿日（`YYYY-MM-DD`）。無ければ null。
   * SNS記事は投稿日で管理する（設計書6.4.6）
   */
  date?: string | null;
  /** 同じ日の中での並び（`2026-08-16_2` の 2）。1日に何本でも書ける */
  dateSeq?: number | null;
  /** 文字数（メタデータヘッダーがある場合は本文のみ） */
  counts: CharCounts;
  /** 投稿サイト由来のメタデータヘッダーを持つか */
  hasMetadata: boolean;
  /** メタデータ内の【タイトル】。話のサブタイトルとして使える */
  metaTitle: string | null;
  /** メタデータ内の【文字数】記載値（照合用） */
  declaredCharCount: number | null;
  /** メタデータ内の【更新日時】 */
  metaUpdatedAt: string | null;
  /**
   * Gitの未解決な競合マーカーを含むか。
   *
   * 含むファイルは文字数計測の対象外にする。マーカーと両方の版が
   * 混ざったまま数えると、実際より多い字数を本当の進捗として見せてしまう。
   */
  hasConflictMarkers: boolean;
  /**
   * 1ファイルに全話が入っている（合本）場合の話数。
   *
   * 小説家になろうのダウンロードは、全話を1ファイルにまとめた形を出す。
   * 1話ずつのファイルと区別が付かないと、219話ぶんを1話として扱ってしまう。
   * 合本でなければ null。
   */
  collectedCount: number | null;
  /**
   * この話に残っているシーンメモの短い印（設計書6.40.5）。
   *
   * 「TODO 3」のように、いちばん多いタグと件数を出す。
   * **無ければ空文字**（無いものの印は出さない）。
   *
   * 省略できるようにしてあるのは、走査を通らずに組み立てた
   * `EpisodeFile`（試験の材料）が壊れないようにするためである。
   */
  memoBadge?: string;
  /**
   * このファイルの改行コード（設計書5.4.2）。**読めなかったときは null。**
   *
   * 走査は全ファイルを読むので、ここで一緒に持つ。作品ぜんたいの
   * 改行コードを見るために、もう一度読み直す理由は無い。
   */
  eol?: Eol | null;
  /**
   * 1つのファイルの中で CRLF と LF（か CR）が混ざっているか。
   *
   * `memoBadge` と同じく**省略できる形にしてある**——走査を通らずに
   * 組み立てた `EpisodeFile`（試験の材料）が壊れないようにするためである。
   */
  hasMixedEol?: boolean;
  /**
   * ファイル名の規則で話数が読めなかったときに、ほかの要素から話数を
   * 補ったか（`inferred`）、要素が食い違って補わなかったか（`conflict`）
   * （設計書6.2。`core/episodeChapterHint.ts`）。**規則で読めた話には付かない。**
   *
   * 補った話数は規則で読んだものと見分けられるようにしておく——作者が
   * 「なぜこの話数なのか」を一覧のホバーで確かめられるようにするため。
   * `memoBadge` と同じく省略できる形にしてある。
   */
  chapterHint?: ChapterHintNote;
}

/** 補った話数の出どころ（`EpisodeFile.chapterHint`） */
export interface ChapterHintNote {
  /** `inferred`＝補った／`conflict`＝要素が食い違ったので補わなかった */
  status: "inferred" | "conflict";
  /** 作者に見せる説明（「ファイル名の「第三話」」など） */
  evidence: string;
}

export type EpisodeKind = "本編" | "プロローグ" | "エピローグ" | "幕間" | "不明";

/** 文字数の計測結果 */
export interface CharCounts {
  /** 総文字数（改行を除く。空白は含む） */
  gross: number;
  /** 純文字数（改行・空白をすべて除く） */
  net: number;
  /** 行数（空行を含む） */
  lines: number;
  /** 段落数（空行で区切られたブロック数） */
  paragraphs: number;
  /**
   * 原稿用紙に書いたときに占める行数。
   *
   * 文字数を400で割っても原稿用紙の枚数にはならない。
   * 1行20字で折り返し、段落の最終行に余白が残るため、
   * 実際の枚数は割り算の結果よりかなり多くなる。
   * 集計時に合算できるよう、枚数ではなく行数で持つ。
   */
  manuscriptLines: number;
}

/** 作品単位の集計 */
export interface WorkStats {
  fileCount: number;
  totals: CharCounts;
  /** 未解決の競合を含むため、集計から除いたファイル数 */
  conflictedCount: number;
  /**
   * 話の本文がいちばん新しく変わった時刻（エポックからのミリ秒。ファイルの更新時刻）。
   * 作品一覧を新しい順に並べるのに使う。分からなければ無い（ブラウザ版の読み口など）
   */
  lastEditedAt?: number;
}

/**
 * 更新告知（設計書6.41）で使う、作者の決めごと。
 *
 * ここに置くのは、**作品ごとに変わり、かつ端末をまたいで同じであるべき**
 * ものだから。VSCodeの設定に置くと、別の端末では空になり、
 * 設定資料に置くと作品の中身と混ざる。
 */
export interface WorkAnnounceConfig {
  /** 告知に付けるハッシュタグ。先頭の `#` は読み込み時に補う */
  hashtags: string[];
  /** 作品ページのURL。**空でもよい**（そのときは告知文に目印を残す） */
  workUrl: string;
}

/**
 * シリーズ作品のつながり（設計書6.95）。
 *
 * **絶対パスで持たない。** `config.json` は同期されるので、
 * `C:\Users\…` と書くと別の機械で必ず壊れる。**書庫の中の隣り合わせ**
 * （同じ親フォルダーの子）として名前だけで持ち、読むときに自分の親から辿る。
 */
export interface SeriesConfig {
  /** シリーズの呼び名。作者がつける（機械が推測して書き込まない） */
  name: string;
  /** つなぐ相手の**フォルダー名**。パスではない */
  related: string[];
}

/** .aiwriter/config.json の内容（フェーズ0で使う範囲） */
export interface WorkConfig {
  schemaVersion: string;
  workTitle: string;
  /** 本文フォルダの相対パス（既定 "本文"） */
  manuscriptDir: string;
  /** 設定フォルダの相対パス（既定 "設定"） */
  settingsDir: string;
  createdAt: string;
  /**
   * 更新告知の設定。**省略できる。**
   *
   * 設定していない作品でも告知文は作れる（URLは目印のまま残す）。
   * 必須にすると、既にある `config.json` がすべて読めなくなる。
   */
  announce?: WorkAnnounceConfig;
  /**
   * シリーズのつながり（設計書6.95）。**省略できる。**
   *
   * `announce` と同じ理由で任意にしてある——必須にすると、
   * いま在るすべての `config.json` が読めなくなる。
   */
  series?: SeriesConfig;
  /**
   * 作品の種類（設計書6.109。小説・台本・漫画の原作・エッセイ・歌詞）。
   * **省略できる**——無い作品は小説として扱う（これまでの振る舞い）。
   * `announce` と同じ理由で任意にしてある。
   */
  kind?: WorkKindKey;
  /**
   * 名前の候補の系統（設計書6.37.2。「ドイツ」「フランス」など）。**省略できる。**
   * カタカナの作品で最初に決まった系統を覚え、次の候補もそれで揃える。
   *
   * 型は文字列にしてある——系統の並びは `prompts/nameSuggest.ts` が持ち、
   * `models` はそちらを引けない。読むときに `core/nameOriginFit.ts` の
   * `parseNameOrigin` で確かめ、知らない値は無かったことにする。
   */
  nameOrigin?: string;
  /**
   * ［PDF出力］で作者が最後に選んだ紙・向き・範囲（作者の裁定 2026-10-16 夜の3）。
   * **省略できる**（`announce` と同じ理由）。外部AIからの PDF の書き出し
   * （`run.request` の `exportPdf`）がこれを使い、無ければ文庫サイズ・縦書き・全話。
   * 読み方と確かめ方は `core/pdfExportConfig.ts`
   */
  pdfExport?: WorkPdfExportConfig;
  /**
   * メモ（付箋）の印（設計書6.40.8。作者の決定 2026-11-14 夜）。**省くと `//` と `／／` だけ**
   * （これまでの振る舞い）。名前の並び（`slash`・`backslash`・`percent`・`comment`）で書く。
   *
   * 型は文字列の並びにしてある——印の一覧は `core/memoMarkers.ts` が持ち、`models` は
   * そちらを引けない。**知らない名前も書かれたまま持つ**（新しい版で増えた印を、古い版が
   * 書き戻すときに消さない）。読み方と確かめ方は `core/memoMarkers.ts` の `resolveMemoMarkers`
   */
  memoMarkers?: string[];
  /**
   * 作品の変わらない番号（Rittoku IME の作品ごとの辞書の鍵。設計書6.13.7）。
   * **省略できる。** IME との連動が有効なときだけ足し、**一度書いたら変えない**。
   * 登録簿の作品ID（機械ごと・globalState）と違い、作品と一緒に同期されるので
   * 2台でも、フォルダーを動かしても同じ番号になる。
   * 読み方と確かめ方は `core/imeCurrentWork.ts` の `isValidWorkUid`
   */
  workUid?: string;
  /**
   * この作品は note の記事か（作者の頼み 2026-12-26。設計書6.69）。`true` なら新規投稿を `.md` で作り、
   * 原稿（note）で開く。`false` は「いいえ」という作者の答え。**省くと「まだ決めていない」**——
   * `false` と分けて持つのは、答えたあとに訊き直さないため。
   *
   * 1.40.0 からは、開く画面（`manuscriptFace`）の写し。前のバージョンのパソコンでも note で開けるよう、
   * 画面を選ぶたびに一緒に書く（note なら `true`、ほかは `false`）
   */
  noteArticles?: boolean;
  /**
   * 原稿を開く画面として作者が最後に選んだものと、選んだ時刻（作者の決定 2027-01-01、台帳 D0286。設計書6.25.5）。
   * **省略できる**——まだ選んでいない作品は、同じ種類で最後に選んだ向きで開く（D0290）。
   * 読み方と確かめ方は `core/manuscriptFace.ts`（画面の並びはその写し。`models` は `core` を引けない）
   */
  manuscriptFace?: { face: "vertical" | "horizontal" | "script" | "note"; chosenAt: string };
}

/**
 * ［PDF出力］の前回の設定。紙の id は `core/printHtml.ts`（`PrintPreset`）と
 * `core/printGridHtml.ts`（`GridPaper`）の写し——`models` は `core` を引けない。
 * 片方だけ増やすと、`core/pdfExportConfig.ts` の代入で型検査が落ちる
 */
export interface WorkPdfExportConfig {
  paper:
    | { kind: "preset"; preset: "bunko-vertical" | "a5-vertical" | "a4-horizontal" }
    | {
        kind: "grid";
        paper: "a4-landscape" | "a4-portrait";
        columns: number;
        rows: number;
        hanging: boolean;
        vertical: boolean;
        marginMm: number;
      };
  /**
   * 範囲。`all` は「そのときの全話」（あとから足した話も入る）。`files` は作品フォルダー
   * からの相対パス（区切りは `/`）——同期される欄なので、機械ごとの絶対パスは持たない
   */
  range: { scope: "all" } | { scope: "files"; files: string[] };
  /**
   * 上下の余白に刷るものの置き方（奇数・偶数ページ × ヘッダー・フッター × 左・中央・右。
   * 2026-10-17〜）。形は `core/printHtml.ts` の `HeaderFooter` の写し。**作者名そのものは
   * 覚えない**（置き場所だけ）。無い記録は紙の既定で組む
   */
  headerFooter?: {
    odd: PdfExportPageMargins;
    even: PdfExportPageMargins;
  };
}

/** 余白の枠に置く中身。`core/printHtml.ts` の `MarginContent` の写し */
export type PdfExportMarginContent = "title" | "episode" | "author" | "page" | "none";

export interface PdfExportPageMargins {
  top: { left: PdfExportMarginContent; center: PdfExportMarginContent; right: PdfExportMarginContent };
  bottom: { left: PdfExportMarginContent; center: PdfExportMarginContent; right: PdfExportMarginContent };
}

/**
 * 作品の種類の鍵（設計書6.109）。**並びと意味は `core/workKind.ts` が持つ。**
 * 型だけをここに置くのは、`WorkConfig` が持つのに `models` が `core` を
 * 引けないため（`Eol` と同じ事情）。
 */
export type WorkKindKey = "novel" | "script" | "manga" | "essay" | "lyrics";

export const CONFIG_SCHEMA_VERSION = "0.1";
export const AIWRITER_DIR = ".aiwriter";
export const CONFIG_FILE = "config.json";
export const DEFAULT_MANUSCRIPT_DIR = "本文";
export const DEFAULT_SETTINGS_DIR = "設定";
export const SUPPORTED_EXTENSIONS = [".txt", ".md"] as const;
/**
 * プロットのファイル名。設定フォルダーの直下に置く。
 *
 * `core/workRegistry.ts` から出しているのは写し（再輸出）。ここへ置いたのは、
 * 本文の置き場の決め方（`core/manuscriptFolderRule.ts`）が `vscode` を
 * 持ち込まずに参照するため（MCP の束にも入る）
 */
export const PLOT_FILE = "plot.md";

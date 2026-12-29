/**
 * 執筆再開の1枚（設計書6.36.1）と、単話プロットの雛形（6.36.2）。
 *
 * **AIを呼ばない。** 押した瞬間に出ることに意味がある機能なので、材料は
 * その場で読めるものだけにしてある（最新話の末尾・各話あらすじ・未回収の
 * 伏線・単話プロット）。待たされるなら、作者は原稿を開いたほうが早い。
 *
 * VS Code APIに依らない純粋関数として置く（`foreshadowMarkdown.ts` と
 * 同じ置き方）。材料を集めるのは `features/resumeWriting.ts` の仕事で、
 * ここは**渡されたものを並べるだけ**である。
 *
 * 単話プロットの雛形もここに置く。**Markdownの記法を書く場所を1か所に
 * まとめる**ためで（`plainTextUi.test.ts` の一覧に載る）、画面の文言を
 * 持つ feature 側へ記法を混ぜない。
 */

import {
  episodeBodySources,
  type EpisodeChapterRange,
} from "./episodeChunks";
import type { Foreshadow } from "../models/foreshadow";
import type { ChapterSynopsis } from "../models/synopsis";
import type { Chapter } from "../models/chapter";
import type { EpisodeFile } from "../models/types";
import { episodeUnit } from "./episodeLabel";
import { groupEpisodesByChapter } from "./chapterGrouping";
import type { WorkFormatKey } from "./workFormat";

/** 最新話の見出しに出すもの。数え方は呼び出し側の設定に従う */
export interface ResumeLatestEpisode {
  /** 「第19話」など。話数が読めないファイルではファイル名を入れる */
  label: string;
  /** 題。無ければ null */
  title: string | null;
  /** 文字数 */
  chars: number;
  /** 数え方の印（総文字数のときだけ「総」。`countModeLabel` の値） */
  countLabel: string;
  /** 末尾の数段落。白紙なら空 */
  tail: string;
}

/** 前話までのあらすじ1件 */
export interface ResumeSynopsis {
  /** 「第18話」など。話数が読めなければ空 */
  label: string;
  title: string | null;
  synopsis: string;
}

/** 未回収の伏線1件 */
export interface ResumeForeshadow {
  label: string;
  /** 張った話数。読み取れなければ null（**推測で埋めない**） */
  plantedChapter: number | null;
  /** 張った箇所の逐語引用。無ければ空 */
  quote: string;
  /** 何を示唆しているか。無ければ空 */
  note: string;
}

/**
 * この話の単話プロット。
 *
 * **「無い」と「置き場が決まらない」を分ける。** 話数が読み取れない話
 * （「プロローグ.txt」など）では `設定/episode-plots/第N話.md` という
 * 名前を作れない。同じ「まだありません」で括ると、押しても作れない案内を
 * 出すことになる。
 */
export type ResumeEpisodePlot =
  /** 中身がある。`body` はファイルの中身そのまま */
  | { kind: "found"; path: string; body: string }
  /** まだ無い。`path` は作られる場所（作者に見せる） */
  | { kind: "missing"; path: string }
  /** 話数が読み取れないので、置き場を決められない */
  | { kind: "unnumbered" };

/**
 * 本文に残っているシーンメモ1件（設計書6.40.5）。
 *
 * **書き始めに前回の付箋が目に入る**ようにするための節である。
 * どの話のどこかが分かればよいので、飛び先ではなく読み物として並べる。
 */
export interface ResumeMemo {
  /** 「第19話」など。話数が読めなければファイル名 */
  label: string;
  /** 1始まりの行番号 */
  line: number;
  tag: string;
  text: string;
}

/**
 * 単話プロットを問いにして引いた、前の話の場面（設計書6.19.10）。
 *
 * - `found`       … 見つかった場面（出典と、場面の頭の数行）
 * - `none`        … 探したが、近い場面が無かった
 * - `unavailable` … ベクトル検索が使えない。`hint` は何をすれば使えるかの1文
 */
export type ResumeRelatedScenes =
  | { kind: "found"; scenes: readonly ResumeRelatedScene[] }
  | { kind: "none" }
  | { kind: "unavailable"; hint: string };

export interface ResumeRelatedScene {
  /** 出典（「第3話 再会」） */
  label: string;
  /** 場面の頭。呼び出し側で短く切って渡す */
  excerpt: string;
}

/** 今日の執筆量と目標。目標が未設定のときは呼び出し側で null にする */
export interface ResumeTodayGoal {
  written: number;
  goal: number;
  remaining: number;
}

/**
 * 作品の大きな流れ（設計書6.36.1。作者の指摘、2026-09-13
 * 「直近の数話はわかりますが、大きな流れがわかりません。
 * コンパクトにまとめて提示できないでしょうか？」）。
 *
 * **話ごとのあらすじを全部並べない。** 200話の作品では1枚に収まらず、
 * 「大きな流れ」を読むのに端から端まで目を通すことになる。
 * 出すのは**3つだけ**——作品ぜんぶのあらすじ、章の並び、いまの位置。
 *
 * **AIを呼ばない。** 材料はどれも既に作品の中にある
 * （プロットの「あらすじ」節・`設定/章立て.json`・走査の結果）。
 */
export interface ResumeOverview {
  /** プロットの「あらすじ」節。書かれていなければ空 */
  plotOutline: string;
  /** 章の並び。章立てが無ければ空 */
  chapters: readonly ResumeChapter[];
  /** 走査で見つかった話の数（合本は中の話を数える） */
  totalEpisodes: number;
  /** いま書けている最新話の番号。読めなければ null */
  latestChapter: number | null;
}

export interface ResumeChapter {
  name: string;
  /** 章に入っている話の数 */
  episodeCount: number;
  /** 章の最初と最後の話数。読めなければ null */
  from: number | null;
  to: number | null;
  /** いま書いている話が、この章に入っているか */
  current: boolean;
}

export interface ResumeSheetInput {
  workTitle: string;
  /**
   * 作品の大きな流れ。**省略できる形にしてある**のは、
   * この1枚を組み立てる試験の材料を全部書き直さずに済ませるためである
   * （`openMemos` と同じ事情）。
   */
  overview?: ResumeOverview;
  /** 最新話。本文が1つも無ければ null */
  latest: ResumeLatestEpisode | null;
  /** 前話までのあらすじ（話数の早い順） */
  synopses: readonly ResumeSynopsis[];
  /** 未回収の伏線。0件なら節ごと出さない */
  openForeshadows: readonly ResumeForeshadow[];
  /**
   * 本文に残っているシーンメモ（設計書6.40.5）。
   *
   * **0件なら節ごと出さない。** 省略できる形にしてあるのは、
   * この1枚を組み立てる試験の材料を全部書き直さずに済ませるためである。
   */
  openMemos?: readonly ResumeMemo[];
  episodePlot: ResumeEpisodePlot;
  /**
   * これから書く話に関係しそうな前の場面（設計書6.19.10）。
   *
   * **省略したら節ごと出さない**——単話プロットが無い話・ベクトル検索を
   * 使わない作品では、これまでの1枚のままにする。
   */
  relatedScenes?: ResumeRelatedScenes;
  /** 今日の目標。取れないときは null（**無理に0を出さない**） */
  todayGoal: ResumeTodayGoal | null;
  /** 読めなかった材料の断り書き。**黙って落とさない** */
  notices?: readonly string[];
}

/** 何話ぶんのあらすじを載せるか。多いと1枚に収まらない */
export const RESUME_SYNOPSIS_COUNT = 3;

/** 末尾から切り出す文字数の目安 */
export const RESUME_TAIL_LIMIT = 400;

/** 単話プロットの置き場（設定フォルダーの下） */
export const EPISODE_PLOTS_DIR = "episode-plots";

/** タブに出す名前。空の案内と揃える（同じ画面として読めるように） */
/**
 * 生成文書の種類（ファイル名の前置き。設計書6.17.7）。
 *
 * **表示用の題（`resumeSheetTitle`）とは分ける。** 置き場が作品ごとに
 * 分かれているのでファイル名に作品名は要らないし、混ぜると古いものを
 * 片付けるときの前置きが作品ごとに変わってしまう。
 */
export const RESUME_SHEET_KIND = "執筆再開";

export function resumeSheetTitle(workTitle: string): string {
  return `${RESUME_SHEET_KIND}：${workTitle}`;
}

/**
 * 再開の1枚を組み立てる。
 *
 * 並びは「いま何字書いたか → 前回どこまで → 前話までのあらすじ →
 * 未回収の伏線 → この話の単話プロット → 次にすること」。
 * **前回の続きを最初に見せる**のが目的なので、要約より先に本文を置く。
 */
export function buildResumeSheet(input: ResumeSheetInput): string {
  const lines: string[] = [`# ${resumeSheetTitle(input.workTitle)}`, ""];

  // 読めなかったものは、先に断る。あとに回すと「まだありません」を
  // 本当だと読んでしまう
  for (const notice of input.notices ?? []) {
    lines.push(`> ${notice}`, "");
  }

  if (input.todayGoal) {
    lines.push(goalLine(input.todayGoal), "");
  }

  /*
    **大きな流れを、いちばん上に置く**（作者の指摘、2026-09-13）。

    書き出す前に思い出したいのは、まず「作品がどこへ向かっていて、
    自分がいまどのあたりにいるか」である。直近の数話から読み始めると、
    手前の細部から入ることになって、全体が見えないまま書き始める。

    **今日の1行（目標）の下、前回どこまでの上**に置く。
  */
  lines.push(...overviewSection(input.overview));
  lines.push(...latestSection(input.latest));
  lines.push(...synopsisSection(input.synopses));
  lines.push(...foreshadowSection(input.openForeshadows));
  lines.push(...memoSection(input.openMemos ?? []));
  lines.push(...episodePlotSection(input.episodePlot));
  // プロットのすぐ下に置く——プロットを読んで「前にどう書いたか」を
  // 思い出したくなる、その場所で出す
  lines.push(...relatedScenesSection(input.relatedScenes));
  lines.push(...nextStepsSection());

  return lines.join("\n");
}

/**
 * 今日の1行。
 *
 * **この作品で書いた分であることを添える。** 目標（1日）は全作品で
 * 共有する値なので、断らないと「目標に届いていない」と読み違える。
 */
function goalLine(goal: ResumeTodayGoal): string {
  const written = goal.written.toLocaleString("ja-JP");
  const target = goal.goal.toLocaleString("ja-JP");
  const rest =
    goal.remaining > 0
      ? `あと${goal.remaining.toLocaleString("ja-JP")}字`
      : "達成";
  return `今日：${written}/${target}字（${rest}。この作品で書いた分）`;
}

function latestSection(latest: ResumeLatestEpisode | null): string[] {
  const lines = ["## 前回どこまで", ""];
  if (!latest) {
    lines.push(
      "まだ本文がありません。「本文起点」で第1話を作れます。",
      ""
    );
    return lines;
  }

  const title = latest.title ? `「${latest.title}」` : "";
  const chars = latest.chars.toLocaleString("ja-JP");
  lines.push(`${latest.label}${title}／${latest.countLabel}${chars}字`, "");

  if (!latest.tail.trim()) {
    lines.push("まだ1文字も書かれていません（白紙の話です）。", "");
    return lines;
  }

  // **引用として出す。** 本文には「-」で始まる行も入りうるので、
  // そのまま置くとこの1枚の箇条書きと見分けが付かなくなる。
  // 引用にしておけば、どこからどこまでが原稿かが目で分かる
  for (const line of latest.tail.split("\n")) {
    lines.push(line.length > 0 ? `> ${line}` : ">");
  }
  lines.push("");
  return lines;
}

function synopsisSection(synopses: readonly ResumeSynopsis[]): string[] {
  const lines = ["## 前話までのあらすじ", ""];
  if (synopses.length === 0) {
    // **メニューにある名前で案内する。** 言い換えると、探しても見つからない
    lines.push(
      "まだありません（「各話あらすじ」で作れます）。",
      ""
    );
    return lines;
  }

  for (const entry of synopses) {
    const head = [entry.label, entry.title ? `「${entry.title}」` : ""]
      .join("")
      .trim();
    lines.push(head ? `- ${head}：${entry.synopsis}` : `- ${entry.synopsis}`);
  }
  lines.push("");
  return lines;
}

/**
 * 未回収の伏線。
 *
 * **0件なら節ごと出さない。** 一覧（`foreshadowMarkdown.ts`）は
 * 「未回収0件」と書くことに意味があるが、こちらは書き始める前に
 * 見る1枚なので、無いものの見出しで場所を取らない。
 */
function foreshadowSection(records: readonly ResumeForeshadow[]): string[] {
  if (records.length === 0) return [];

  const lines = [`## 未回収の伏線（${records.length}件）`, ""];
  for (const record of records) {
    const planted =
      record.plantedChapter === null
        ? "話数不明で張った"
        : `第${record.plantedChapter}話で張った`;
    lines.push(`- ${record.label}（${planted}）`);
    if (record.note.trim()) lines.push(`  - ${record.note.trim()}`);
    if (record.quote.trim()) {
      lines.push(`  - 引用：「${record.quote.trim()}」`);
    }
  }
  lines.push("");
  return lines;
}

/**
 * 本文に残っているシーンメモ（設計書6.40.5）。
 *
 * **0件なら節ごと出さない**（伏線の節と同じ理由。書き始める前に見る1枚で、
 * 無いものの見出しに場所を取らせない）。
 *
 * **TODO と要確認を上に置く。** 並べ替えるのは呼び出し側ではなくここである
 * ——「上に出す種類」は1枚の見せ方の決めごとで、材料の集め方ではない。
 */
const MEMO_PRIORITY_TAGS = ["TODO", "要確認"];

function memoSection(memos: readonly ResumeMemo[]): string[] {
  if (memos.length === 0) return [];

  const priority = memos.filter((memo) =>
    MEMO_PRIORITY_TAGS.includes(memo.tag)
  );
  const rest = memos.filter(
    (memo) => !MEMO_PRIORITY_TAGS.includes(memo.tag)
  );

  const lines = [`## 残っているメモ（${memos.length}件）`, ""];
  for (const memo of [...priority, ...rest]) {
    const where = `${memo.label} ${memo.line}行目`;
    const body = memo.text.trim() || "（中身がありません）";
    lines.push(`- **${memo.tag}** ${body}（${where}）`);
  }
  lines.push("");
  return lines;
}

function episodePlotSection(plot: ResumeEpisodePlot): string[] {
  const lines = ["## この話の単話プロット", ""];

  if (plot.kind === "unnumbered") {
    lines.push(
      "この話は話数が読み取れないため、単話プロットの置き場を決められません" +
        "（ファイル名に話数を入れると作れます）。",
      ""
    );
    return lines;
  }

  if (plot.kind === "missing") {
    lines.push(
      `まだありません。「単話プロット作成」で ${plot.path} に雛形を作れます。`,
      ""
    );
    return lines;
  }

  lines.push(`（${plot.path}）`, "", plot.body.trimEnd(), "");
  return lines;
}

/**
 * これから書く話に関係しそうな前の場面（設計書6.19.10）。
 *
 * **本文は引用で出す**（前回どこまでの節と同じ理由——「-」で始まる行が
 * この1枚の箇条書きに見えないように）。**飛び先のリンクは置かない**
 * （次にすることの節と同じ理由。押せないリンクになる）。
 */
function relatedScenesSection(related: ResumeRelatedScenes | undefined): string[] {
  if (!related) return [];
  const lines = ["## この話に関係しそうな前の場面", ""];
  if (related.kind === "unavailable") {
    lines.push(related.hint, "");
    return lines;
  }
  if (related.kind === "none" || related.scenes.length === 0) {
    lines.push("単話プロットに近い前の場面は見つかりませんでした。", "");
    return lines;
  }
  lines.push("単話プロットを手がかりに、意味の近い場面を探しました（ベクトル検索）。", "");
  for (const scene of related.scenes) {
    lines.push(`- ${scene.label}`);
    for (const line of scene.excerpt.split("\n")) {
      lines.push(line.length > 0 ? `  > ${line}` : "  >");
    }
  }
  lines.push("");
  return lines;
}

/**
 * 末尾の導線。
 *
 * **コマンドへのリンクは置かない。** この1枚は保存していないMarkdownとして
 * 開くので、作者の割り当てしだいで素のテキストとして出る。そこでは
 * `command:` のリンクは文字列のままで、押しても何も起きない
 * （Markdownのプレビューでも、コマンドのURIは既定で止められる）。
 * **押せないリンクを置くより、メニューにある名前をそのまま書く。**
 */
function nextStepsSection(): string[] {
  return [
    "## 次にすること",
    "",
    "- 続きを書く：本文を開く（原稿エディターの上の列の［表示］→［縦書きにする］／［横書きにする］で切り替えられます）。いちばん新しい話は、上の列の右の［最新話］で開けます。",
    "- 単話プロットを作る／開く：メニューの「新作構想 → 単話プロット作成」。",
    "",
  ];
}

/**
 * 1ファイルから「前回どこまで書いたか」を切り出す（設計書6.36.1）。
 *
 * **生の全文を渡してはいけない。** 合本ではファイルの物理的な末尾が
 * 最後の話の【後書き】や【リアクション】なので、「前回書いたもの」に
 * 作者の物語でない文章が出る（2026-09-12）。投稿サイト形式の単話でも、
 * 頭書きや後書きが末尾に来ることがある。
 *
 * 本文の取り出しは `episodeBodySources` に任せる——合本なら話ごと、
 * そうでなければ頭書きを外した本文が1本返る。**そこから最後の1本**を取る。
 *
 * 本文が1つも取れなければ、生の文章から切り出す（頭書きしか無いファイルでも
 * 何かを見せるほうが、黙って空にするよりましである）。
 */
export function tailOfEpisodeFile(
  filePath: string,
  rawText: string,
  episode: EpisodeChapterRange,
  limit = RESUME_TAIL_LIMIT
): string {
  const sources = episodeBodySources(filePath, rawText, episode);
  const last = sources[sources.length - 1];
  return tailParagraphs(last ? last.body : rawText, limit);
}

/**
 * 本文の末尾を、段落の切れ目で切り出す（設計書6.36.1）。
 *
 * **段落の途中では切らない。** 途中から始まる文章は読み直すのに向かず、
 * 「筆の温度を思い出す」という目的に届かない。上限に収まる範囲で、
 * 後ろから段落を足していく。
 *
 * 1段落だけで上限を超えるとき（改行を入れずに書く作者・1行の詩など）は、
 * 文の切れ目で頭を落として「…」を付ける。**切ったことを隠さない。**
 */
export function tailParagraphs(text: string, limit = RESUME_TAIL_LIMIT): string {
  // 改行コードは揃えてから見る（`readTextFile` はLFで返すが、
  // 画面から渡されることもある）。末尾の空行は切り出しの対象にしない
  const body = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (!body) return "";

  const lines = body.split("\n");
  const picked: string[] = [];
  let total = 0;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (picked.length === 0 && line.length > limit) {
      return cutInsideParagraph(line, limit);
    }
    // 段落をつなぐ改行も1字として数える。数えないと、返す文字列は
    // 上限をわずかに超える（段落の数だけ超える）
    const cost = line.length + (picked.length > 0 ? 1 : 0);
    if (picked.length > 0 && total + cost > limit) break;
    picked.unshift(line);
    total += cost;
  }

  // 先頭に残った空行は落とす（段落の切れ目そのものは残す）
  return picked.join("\n").replace(/^\n+/, "");
}

/** 1段落が長すぎるときだけ通る道。文の切れ目を探して頭を落とす */
function cutInsideParagraph(paragraph: string, limit: number): string {
  const slice = paragraph.slice(-limit);
  const at = slice.search(/[。！？」]/);
  // 切れ目で落とすと短くなりすぎるなら、そのまま出す
  const body =
    at >= 0 && slice.length - at - 1 >= limit / 2 ? slice.slice(at + 1) : slice;
  return `…${body.replace(/^\s+/, "")}`;
}

/** 単話プロットのファイル名。話数の表記は見出し（`第N話`）と揃える */
export function episodePlotFileName(chapter: number): string {
  return `第${chapter}話.md`;
}

/**
 * ファイル名から話数を読み取る（`episodePlotFileName` の逆）。
 *
 * **作る側の隣に置く。** 名前の決め方を変えたときに、読む側だけが
 * 古いまま残ると「開いているのに、どの話か分からない」が起きる
 * （単話プロットを開いたままAI判定を掛ける道で使う。設計書6.36.3）。
 * 読めなければ null——**推測で埋めない。**
 */
export function episodePlotChapterFromFileName(
  fileName: string
): number | null {
  const matched = /^第(\d+)話\.md$/.exec(fileName);
  if (!matched) return null;
  const chapter = Number(matched[1]);
  return Number.isSafeInteger(chapter) && chapter >= 0 ? chapter : null;
}

/**
 * 単話プロットの雛形（設計書6.36.2）。
 *
 * **AIに筋書きを作らせない。** 3つの問いを置くだけにして、答えるのは
 * 作者にする（6.21.2「作者のものではない話」の教訓）。空欄の書き方を
 * 括弧の問いかけにしてあるのは、消して上書きすれば済むようにするためで、
 * 見出しだけ並べると何を書く欄なのかが分からない。
 *
 * **題は見出しに入れる**（予定の話、設計書6.4.8）。本文のまだ無い話には
 * 題を置く場所がほかに無い。台帳を別に作らずプロットの1行目に持たせる
 * ——ファイルを消せば予定ごと消え、作者が見出しを書き換えればそれが題になる。
 */
export function buildEpisodePlotTemplate(
  chapter: number,
  title = "",
  /**
   * plot.md の「人称」に作者が書いた文（`narrativePersonText`。作者の依頼、
   * 2026-09-23「プロットモードと単話プロットをうまくつないで」）。
   *
   * 空でなければ、視点の問いかけの下へ「（作品の人称：…）」と添える。
   * **丸ごと括弧書きの1行にする**——`parseEpisodePlot` はそういう行を空として
   * 読むので、作者が消さずに残してもAIへ問いかけとして渡らない。
   * 作品で決めた人称を思い出す手がかりであって、この話の視点の答えではない。
   */
  narration = "",
  /**
   * plot.md の「あらすじ」のうち、この話に当たる所（`episodePlotDraft`。作者の
   * 裁定 2026-09-27）。あれば「展開」の空の箇条書きの代わりに、出どころの1行と
   * 引いた行を置く。無ければ（決められなければ）いつもの空欄のまま
   */
  draft: { note: string; lines: readonly string[] } | null = null
): string {
  // 改行が入ると見出しが2行に割れ、2行目が本文として読まれる
  const flat = title.replace(/\s+/g, " ").trim();
  const person = narration.replace(/\s+/g, " ").trim();
  return [
    flat
      ? `# 第${chapter}話「${flat}」の単話プロット`
      : `# 第${chapter}話の単話プロット`,
    "",
    "## 視点",
    "（一人称なら語り手は誰ですか。三人称なら、誰に寄り添って語りますか）",
    ...(person ? [`（作品の人称：${person}）`] : []),
    "",
    "## この話の目標",
    "（この話で何が変わりますか。読者に何を渡しますか）",
    "",
    "## 展開（箇条書き）",
    ...(draft && draft.lines.length > 0
      ? [draft.note, ...draft.lines]
      : ["- ", "- ", "- "]),
    "",
  ].join("\n");
}

/**
 * 単話プロットの見出しから題を読む（`buildEpisodePlotTemplate` の逆）。
 *
 * **作る側の隣に置く**（`episodePlotChapterFromFileName` と同じ理由）。
 * 見出しの形が崩れていれば空を返す——**推測で題を作らない。**
 * 題の中の鉤括弧も残すため、閉じの「」の単話プロット」は最後のものを取る。
 */
export function episodePlotTitleFromText(text: string): string {
  // 先頭のBOM（0xFEFF）は見出しの一部ではない。文字で書かず番号で見る
  // （生の不可視文字をソースへ置かない）
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const first = body.split(/\r\n?|\n/, 1)[0] ?? "";
  const matched = /^#\s+第\d+話「(.+)」の単話プロット\s*$/.exec(first);
  return matched ? matched[1].trim() : "";
}

/**
 * 見出しの話数だけを付け替える（予定の話の並べ替え、設計書6.4.8）。
 *
 * **題は保ち、見出しのほかは1文字も変えない**（BOM・改行コードも）。
 * 見出しが雛形の形でなければ（作者が書き換えていれば）そのまま返す
 * ——推測で見出しを作り直さない。`episodePlotTitleFromText` と同じく
 * **作る側の隣に置く**（見出しの形を変えたときに片方だけ古くならないように）。
 */
export function renumberEpisodePlotHeading(
  text: string,
  chapter: number
): string {
  const bom = text.charCodeAt(0) === 0xfeff ? text.slice(0, 1) : "";
  const body = bom ? text.slice(1) : text;
  const end = body.search(/\r\n?|\n/);
  const first = end === -1 ? body : body.slice(0, end);
  const rest = end === -1 ? "" : body.slice(end);
  const matched = /^(#\s+第)\d+(話(?:「.+」)?の単話プロット\s*)$/.exec(first);
  if (!matched) return text;
  return `${bom}${matched[1]}${chapter}${matched[2]}${rest}`;
}

/**
 * 作品の大きな流れ（1枚の冒頭）。
 *
 * **材料が1つも無ければ、節ごと出さない。** 見出しだけが並ぶと、
 * 「ここには何も無い」ではなく「壊れている」ように見える。
 *
 * **無いものは、無いと言って次の手を添える。** プロットのあらすじが
 * 空なら「書くと、ここに出ます」、章立てが無ければ「章立て提案」を指す
 * ——空欄を黙って置くより、埋め方が分かるほうがよい。
 */
export function overviewSection(overview: ResumeOverview | undefined): string[] {
  if (!overview) return [];

  const lines = ["## 作品の大きな流れ", ""];

  if (overview.plotOutline.trim()) {
    lines.push(overview.plotOutline.trim(), "");
  } else {
    lines.push(
      "プロットの「あらすじ」がまだ空です。書いておくと、ここに出ます" +
        "（設定/plot.md）。",
      ""
    );
  }

  lines.push(...chapterTable(overview));
  lines.push(positionLine(overview), "");
  return lines;
}

/** 章の並び。章立てが無ければ、作り方を1行だけ添える */
function chapterTable(overview: ResumeOverview): string[] {
  if (overview.chapters.length === 0) {
    return [
      "章立てはまだありません。話がたまってきたら、" +
        "「章立てを提案してもらう」で区切りの候補を出せます。",
      "",
    ];
  }

  const rows = overview.chapters.map((chapter) => {
    const range =
      chapter.from === null
        ? "—"
        : chapter.to === null || chapter.to === chapter.from
          ? `第${chapter.from}話`
          : `第${chapter.from}〜${chapter.to}話`;
    const here = chapter.current ? "**← いまここ**" : "";
    return `| ${chapter.name} | ${range} | ${chapter.episodeCount}話 | ${here} |`;
  });

  return ["| 章 | 範囲 | 話数 | |", "|---|---|---|---|", ...rows, ""];
}

/** いまの位置を1行で。**書けている量を責めない言い方にする** */
function positionLine(overview: ResumeOverview): string {
  const total = overview.totalEpisodes.toLocaleString("ja-JP");
  if (overview.latestChapter === null) {
    return `いまは${total}話ぶん書けています。`;
  }
  return `いまは第${overview.latestChapter}話まで書けています（${total}話）。`;
}

/* ── 材料の選び方（製品の画面と MCP の読む口で分け合う） ───────────── */

/*
  **材料を「どう選ぶか」もここに置く**（2026-10-16、MCP の読む口 `novel.read`）。
  読み方（どのファイルをどう開くか）は製品（`features/resumeWriting.ts`）と
  MCP（`mcp/tools/read.ts`）で違うが、選び方まで別々に書くと、片方だけ直った
  ときに外部AIの読む1枚が作者の1枚と食い違う。
*/

/** その話の話数。合本なら最後の話数を見る。読めなければ null */
export function resumeChapterOf(
  episode: Pick<EpisodeFile, "chapterStart" | "chapterEnd"> | undefined
): number | null {
  if (!episode) return null;
  return episode.chapterEnd ?? episode.chapterStart ?? null;
}

/** 未回収の伏線（設計書6.35.1）。話数の早い順に並べる */
export function openForeshadowsForResume(
  records: readonly Foreshadow[]
): ResumeForeshadow[] {
  return records
    .filter((record) => record.status === "open")
    .sort((left, right) => {
      const a = left.plantedChapter;
      const b = right.plantedChapter;
      if (a === b) return left.id.localeCompare(right.id);
      // 話数不明は最後へ回す（一覧のMarkdownと同じ並び）
      if (a === null) return 1;
      if (b === null) return -1;
      return a - b;
    })
    .map((record) => ({
      label: record.label,
      plantedChapter: record.plantedChapter,
      quote: record.plantedQuote,
      note: record.note,
    }));
}

/**
 * 前話までのあらすじを、直近から数話ぶん取る。
 *
 * **いま書いている話は入れない。** 「前話まで」であって、これから書く話の
 * あらすじ（前に書いていれば残っている）は思い出す材料にならない。
 */
export function recentSynopsesForResume(
  episodes: readonly ChapterSynopsis[],
  chapter: number | null,
  format: WorkFormatKey | undefined
): ResumeSynopsis[] {
  const unit = episodeUnit(format);
  return episodes
    // いま書いている話より前だけを取る。**話数の無いあらすじ（「プロローグ」）は
    // 落とす**——並びの最後に来るので、混ぜると直近3話がそちらで埋まる
    .filter((episode) =>
      chapter === null ? true : episode.chapter !== null && episode.chapter < chapter
    )
    .slice(-RESUME_SYNOPSIS_COUNT)
    .map((episode) => ({
      label: episode.chapter === null ? "" : unit.label(episode.chapter),
      title: episode.title,
      synopsis: episode.synopsis.trim(),
    }));
}

/**
 * 章の並びと、いまどの章にいるか。
 *
 * **章立てが無い作品では空を返す**（この作品には章という区切りが無い、
 * というのが事実であって、欠けているわけではない）。
 */
export function resumeChapterRows(
  episodes: readonly EpisodeFile[],
  chapters: readonly Chapter[],
  workFolder: string,
  latestChapter: number | null
): ResumeChapter[] {
  if (chapters.length === 0) return [];

  const { ungrouped, groups } = groupEpisodesByChapter(
    episodes,
    chapters,
    workFolder
  );

  const rows = groups.map((group) =>
    chapterRow(group.chapter.name, group.episodes, latestChapter)
  );
  // **章の前に置かれた話も数に入れる。** 落とすと、章ごとの合計と
  // 「いま何話まで」が食い違い、どちらが正しいのか読む側に分からない
  if (ungrouped.length > 0) {
    rows.unshift(chapterRow("（章の前）", ungrouped, latestChapter));
  }
  return rows;
}

function chapterRow(
  name: string,
  episodes: readonly EpisodeFile[],
  latestChapter: number | null
): ResumeChapter {
  const starts = episodes
    .map((episode) => episode.chapterStart)
    .filter((value): value is number => typeof value === "number");
  const ends = episodes
    .map((episode) => episode.chapterEnd ?? episode.chapterStart)
    .filter((value): value is number => typeof value === "number");
  const from = starts.length > 0 ? Math.min(...starts) : null;
  const to = ends.length > 0 ? Math.max(...ends) : null;
  return {
    name,
    episodeCount: episodes.length,
    from,
    to,
    // **いま書いている話が入っているか。** 端も含める（章の最後の話を
    // 書いているときに「いまここ」が消えると、居場所が分からなくなる）
    current:
      latestChapter !== null &&
      from !== null &&
      to !== null &&
      latestChapter >= from &&
      latestChapter <= to,
  };
}

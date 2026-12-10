/**
 * 台本の書式への変換（設計書6.70.4。作者の依頼 2026-12-09）の、書き換える本文を作る純粋関数。
 *
 * **読み分けはここでは決めない。** `scriptReading.ts` の `readScriptText` の答えをそのまま使い、
 * 候補の行だけを書き直した行（`rewritten`）に替える。判定を写すと、画面の組み（脚本の面）と
 * 変換の結果が食い違う日が来る。
 *
 * ここで足すのは、**書き直すときだけの慎重さ**（直さずに迷いへ回す。決まりは増やさない）：
 * 台詞の続きの行・最初の柱より前の「名前：」・本文の外の欄。画面の組みは変えない。
 *
 * **確かな行と迷いの行は1字も変えない。** 迷った行は行番号と理由を返し、作者が自分で直す。
 * 行の数・順番・行ごとの改行の種類・末尾の改行も変えない。
 *
 * ここはファイルにも文書にも書かない（書くのは `features/scriptConvertWrite.ts`）。
 * vscode に触らない。
 */

import { DEFAULT_MEMO_MARKERS, type MemoMarkers } from "./memoMarkers";
import { episodeReadableRanges } from "./metadataParser";
import { memoLineMask } from "./sceneMemo";
import { readScriptText, type ScriptLineReading } from "./scriptReading";

export interface ScriptConvertedLine {
  /** 行番号（1始まり。作者に見せる番号） */
  line: number;
  before: string;
  after: string;
}

export interface ScriptUnsureLine {
  /** 行番号（1始まり） */
  line: number;
  text: string;
  /** 読み分けが決めなかった理由 */
  reason: string;
}

export interface ScriptConversion {
  /** 変換後の全文（変わらない所は元のまま） */
  text: string;
  changed: ScriptConvertedLine[];
  unsure: ScriptUnsureLine[];
  /**
   * 頭の欄のある原稿で、本文の途中の【第2章】などから後ろが対象外になったときの、その行（1始まり）。
   * 後書き・リアクションは、もともと本文ではないので入れない
   */
  stoppedAt?: { line: number; text: string };
}

export interface ScriptConvertOptions {
  /** 設定資料の人物の呼び名（画面の読み分けに渡すものと同じ） */
  roles?: readonly string[];
  /** 作品の付箋の印。印の行は変えない・迷いにも数えない */
  memoMarkers?: MemoMarkers;
}

/** 本文を、行の中身と改行に分ける。つなぎ直すと必ず元に戻る */
function splitKeepingEol(text: string): { bodies: string[]; eols: string[] } {
  const parts = text.split(/(\r\n|\n|\r)/);
  const bodies: string[] = [];
  const eols: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    bodies.push(parts[i]);
    eols.push(parts[i + 1] ?? "");
  }
  return { bodies, eols };
}

/**
 * 本文の外の行か（投稿サイトの形式の、頭の欄・題・前書き・後書き）。
 *
 * 切り方は読み上げと同じ `episodeReadableRanges` を通す（写しを作らない）。返る範囲の最後が本文。
 * 頭の欄の無い原稿は全部が本文。題の「シーン1」や「駅前・夜」は柱の形に当たるので、外さないと
 * 投稿の題まで書き換わる。
 */
function outsideBody(bodies: readonly string[]): {
  outside: boolean[];
  stoppedAt?: { line: number; text: string };
} {
  const ranges = episodeReadableRanges(bodies.join("\n"));
  if (!ranges) return { outside: bodies.map(() => false) };
  const range = ranges[ranges.length - 1];
  let at = 0;
  let after = -1;
  const outside = bodies.map((body, index) => {
    const start = at;
    at += body.length + 1;
    if (after < 0 && start >= range.end && body.trim() !== "") after = index;
    return start < range.start || start >= range.end;
  });
  const label = after < 0 ? "" : bodies[after].trim();
  if (label === "" || /^【(?:後書き|リアクション)/.test(label)) return { outside };
  return { outside, stoppedAt: { line: after + 1, text: label } };
}

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** `太郎『` か、行の頭の `『` */
const DOUBLE_QUOTE_HEAD = /^[ \t]*(?:[^\s「」『』、。]{1,12})?『/;

/** 人物の表の見出しの行（`○登場人物`・`●キャスト` など）。頭の印と、表・一覧などの語を許す */
const CAST_HEADING =
  /^[ \t]*[○〇◯◎●⚪⭕][ \t　]*(?:登場人物|人物|キャスト|配役|出演者?|役名)(?:表|一覧|紹介|設定)?(?:[（(][^（）()]*[）)])?[\s　]*$/;

/** 読みを迷いに替える（直さず、理由を見せる）。書き直した行は持たせない */
function held(read: ScriptLineReading, reason: string): ScriptLineReading {
  return { kind: "unsure", confidence: "unsure", rule: read.rule, reason };
}

/**
 * 閉じていない「」『』の続きの行を、迷いにする。
 *
 * 台詞を何行にも分けて書いた原稿では、続きの行だけを見ると地の文（ト書き）や「名前：」に見え、
 * 台詞の途中に字下げや「」が入る。**確かな行は変えないので、そのまま**（迷いにも数えない）。
 * 「」の閉じ忘れで後ろ全部が迷いにならないよう、空行・柱・役名つきの台詞が来たら切る。
 * `太郎『長い台詞。` は台詞の形に数えないので（かぎの種類は作者が使い分ける）、始めの行も迷いにする。
 */
function holdOpenQuotes(
  bodies: readonly string[],
  lines: readonly ScriptLineReading[]
): ScriptLineReading[] {
  let depth = 0;
  let open = "「";
  let close = "」";
  return lines.map((read, index) => {
    const body = bodies[index];
    const quotes = countOf(body, open) - countOf(body, close);
    // 役名のすぐ後ろに原稿の「「」がある台詞（「名前：本文」を包んで台詞にする行は、続きでありうる）
    const named =
      read.kind === "serifu" &&
      (read.rewritten === undefined || countOf(read.rewritten, "「") === countOf(body, "「"));
    const cut =
      read.kind === "blank" ||
      named ||
      (read.kind === "hashira" && (read.confidence === "sure" || read.rule === 6 || read.rule === 7));
    if (depth > 0 && !cut) {
      depth = Math.max(0, depth + quotes);
      return read.confidence === "sure"
        ? read
        : held(read, `前の${open}${close}が閉じていない。台詞の続きかもしれない`);
    }
    // 台詞か、「「」のある迷いの行から始まる。ト書き・柱の中の「」は数えない
    open = "「";
    close = "」";
    const opens = read.kind === "serifu" || read.kind === "unsure";
    depth = opens ? Math.max(0, countOf(body, "「") - countOf(body, "」")) : 0;
    if (depth > 0 || read.confidence === "sure" || !DOUBLE_QUOTE_HEAD.test(body)) return read;
    depth = Math.max(0, countOf(body, "『") - countOf(body, "』"));
    if (depth === 0) return read;
    open = "『";
    close = "』";
    return held(read, "『』が閉じていない。台詞の始まりかもしれない");
  });
}

/**
 * 最初の柱より前の「名前：」を、迷いにする。台本の頭には人物の表（`太郎：高校生。17歳`）が
 * 置かれることが多く、台詞と同じ形をしている。柱の無い原稿では手がかりが無いので、何もしない。
 *
 * `○登場人物` のような**表の見出しは、柱に数えない**（数えると、その下の表がみな台詞になる）。
 * 見出しの印も直さない。見出しはあるが柱が無いときは、見出しから次の空行までを表とみなす
 */
function holdCastTable(
  bodies: readonly string[],
  lines: readonly ScriptLineReading[]
): ScriptLineReading[] {
  const isHeading = bodies.map((body) => CAST_HEADING.test(body));
  const first = lines.findIndex((read, index) => read.kind === "hashira" && !isHeading[index]);
  let underHeading = false;
  const inTable = lines.map((read, index) => {
    if (isHeading[index]) underHeading = true;
    else if (read.kind === "blank") underHeading = false;
    return first >= 0 ? index < first : underHeading;
  });
  return lines.map((read, index) => {
    if (isHeading[index] && read.confidence === "candidate") return held(read, "人物の表の見出し");
    return inTable[index] && read.confidence === "candidate" && read.kind === "serifu" && /^[^「」]*[：:]/.test(bodies[index])
      ? held(read, "最初の柱より前の「名前：」。人物の表かもしれない")
      : read;
  });
}

export function convertScriptText(
  text: string,
  options: ScriptConvertOptions = {}
): ScriptConversion {
  const { bodies, eols } = splitKeepingEol(text);
  /*
    **付箋は、作品の印で先に外す。** 読み分けが知っている付箋は行の頭の「//」「／／」だけで、
    作品ごとに選べる印（%% など）・字下げした付箋・囲みの中の行は、ト書きの候補に読まれる。
    頭の欄・後書きも同じく外す。空行にして渡す（行の番号を変えない。付箋の中の「太郎「…」」を
    役名の候補にもしない）
  */
  const memo = memoLineMask(bodies, options.memoMarkers ?? DEFAULT_MEMO_MARKERS);
  const { outside, stoppedAt } = outsideBody(bodies);
  const skip = bodies.map((_, index) => memo[index] || outside[index]);
  // 付箋は台詞の途中にも挟めるので、「」の続きを数えるときは飛ばす（空行とみなして切らない）
  const kept = bodies.map((_, index) => index).filter((index) => !memo[index]);
  const visible = bodies.map((body, index) => (skip[index] ? "" : body));
  // `hold`：画面では組むが、書き直すには手がかりが足りない行
  const read = readScriptText(visible.join("\n"), options.roles ?? []).lines.map((entry) =>
    entry.hold ? held(entry, entry.hold) : entry
  );
  const lines = [...read];
  holdOpenQuotes(
    kept.map((index) => visible[index]),
    kept.map((index) => read[index])
  ).forEach((entry, at) => {
    lines[kept[at]] = entry;
  });
  const reading = holdCastTable(visible, lines);

  const changed: ScriptConvertedLine[] = [];
  const unsure: ScriptUnsureLine[] = [];
  let out = "";
  bodies.forEach((body, index) => {
    const entry = reading[index];
    let next = body;
    if (!skip[index]) {
      if (
        entry.confidence === "candidate" &&
        entry.rewritten !== undefined &&
        entry.rewritten !== body
      ) {
        next = entry.rewritten;
        changed.push({ line: index + 1, before: body, after: next });
      } else if (entry.confidence === "unsure") {
        unsure.push({ line: index + 1, text: body, reason: entry.reason ?? "" });
      }
    }
    out += next + eols[index];
  });
  return { text: out, changed, unsure, ...(stoppedAt ? { stoppedAt } : {}) };
}

// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteCover.ts と同じ理由）
import * as path from "./pathText";
import { collectedEpisodeStarts } from "./collectedFile";
import { extractEpisodeParts } from "./episodeCopy";
import { parseEpisodeFileName } from "./episodeParser";
import { episodeBodyFirstLine } from "./metadataParser";

/**
 * 原稿（note）の書く面の「題の欄」（作者の頼みと答え 2026-12-13 案1。設計書6.69「書く面の題と扉絵の場所」）。
 *
 * **ファイルの決まりは変えない。** 題は原稿の頭（頭書きがあれば【本文】の中身の頭）の `# 題` の行で、
 * 封筒の題の決め方（`pickNoteArticleTitle`：頭の `# 題` → サブタイトル → 話の見出し）もそのまま。
 * 書く面では、その行を本文の1行目のまま大きな字で見せる（行を本文から抜かない。抜くと行の数・
 * カーソル・Ctrl+Z の道が本文と食い違う）。行が無いときだけ、本文の外の入力欄から足す。
 *
 * どの行を題と見るかの決まりは画面の台本（`core/noteLines.ts` の `noteTitleRowOf`）にあり、
 * 貼るときの題（`toNoteMarkdown` の `title`）と同じになることを試験が表で見張る。
 *
 * VS Code API には依存しない（純粋関数）。
 */

/** 書く面へ渡す、題の欄の手がかり */
export interface NoteTitleSlot {
  /**
   * 題の行を探し始める行（0始まり。頭書きの無い原稿は 0、あれば【本文】の中身の頭）。
   * **合本では -1**（1ファイルに何話もあり、どの話の頭かを書く面で決められない。題の欄は出さない）
   */
  from: number;
  /** 題が空のときに代わりに使う題の知らせ（薄い字で出す） */
  hint: string;
}

/**
 * 題の欄の手がかり。
 *
 * 代わりの題は封筒と同じ順で決まる（頭の `# 題` → サブタイトル → 話の見出し）。
 * 話の見出しは投稿キットの側で決まる（「第3話」など。ファイル名とは限らない）ので、
 * 字を約束できるのはサブタイトルだけ。サブタイトルが無ければ字を出さずに言葉で伝える
 *
 * @param text 原稿の全文（LF でも CRLF でもよい）
 * @param fileName 原稿のファイル名（サブタイトルをファイル名から読むため）
 */
export function noteTitleSlotOf(text: string, fileName: string): NoteTitleSlot {
  if (collectedEpisodeStarts(text).length > 0) return { from: -1, hint: "" };
  const base = path.basename(fileName);
  const subtitle = extractEpisodeParts(text, parseEpisodeFileName(base).subtitle).subtitle?.trim();
  return {
    from: episodeBodyFirstLine(text),
    hint: subtitle ? `題が空なら「サブタイトル：${subtitle}」を使います` : "題が空なら、話の見出しを使います",
  };
}

/** 題の欄に打った字を、1行の題にする（改行・制御文字は空白へ。前後の空白は落とす） */
export function noteTitleText(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : ch;
  }
  return out.trim();
}

/** 題の行を足した結果（`start`・`end` は足した題の字の終わり。カーソルをそこへ置く） */
export interface NoteTitleInserted {
  text: string;
  start: number;
  end: number;
}

/**
 * 題の行（`# 題`）を本文の頭へ足す。**足すのは1行だけで、ほかの行の字は1字も変えない。**
 *
 * - 足す所は本文の頭（頭書きがあれば【本文】の中身の頭。`noteTitleSlotOf` の `from`）
 * - 改行は LF（画面と拡張機能の間の本文は LF。ファイルへは原稿の改行で書き戻る）
 * - 合本・題が空のときは足さない（undefined）。題の行がもうある本文では、画面が欄を出さないので頼まない
 *
 * @param text 画面の本文（LF 区切り）
 * @param raw 題の欄に打った字
 */
export function insertNoteTitle(text: string, raw: string): NoteTitleInserted | undefined {
  const title = noteTitleText(raw);
  if (title === "") return undefined;
  if (collectedEpisodeStarts(text).length > 0) return undefined;
  const lines = text.split("\n");
  const from = Math.min(episodeBodyFirstLine(text), lines.length);
  const line = `# ${title}`;
  let at = 0;
  for (let i = 0; i < from; i++) at += lines[i].length + 1;
  // 最後の行の後ろ（改行で終わらない本文の尻）へ足すときは、前に改行を挟む
  const tail = from >= lines.length;
  const inserted = tail ? `\n${line}` : `${line}\n`;
  const pos = tail ? text.length : at;
  const next = text.slice(0, pos) + inserted + text.slice(pos);
  const end = (tail ? pos + 1 : pos) + line.length;
  return { text: next, start: end, end };
}

import type { ParenRubyKept } from "../models/parenRubyKept";
import { dropRubyAvoidingBars, escapeKeptParens, splitLongNarouEmphasis } from "./narouRuby";
import { escapeNeopageParenRuby } from "./neopageParenRuby";
import { toNoteMarkdown, type NoteMarkdownResult } from "./noteMarkdown";
import type { PostingCopyTarget } from "./postingCopyTargets";
import { toPostingNotation } from "./ruby";
import { stripMemoLines, type MemoMarkers } from "./sceneMemo";

/**
 * 「コピー（投稿サイト用）」の変換（設計書6.84）。
 *
 * ## 入口は3つ、変換は1つ
 *
 * 普通のエディタ（`features/ruby.ts`）・作品一覧の右クリック
 * （`features/episodeCopy.ts`）・原稿エディタ（`features/manuscriptEditor.ts`）が
 * 同じ関数を通る。**貼り付け先ごとの分岐を入口に書かない**——書くと、
 * noteへ貼ったときの形が入口によって違う、という直しにくい食い違いになる。
 *
 * ## noteだけ、記法の変換では足りない
 *
 * ほかの3サイトは「ルビと傍点をその site の書き方へ直す」だけで済む。
 * noteは**Markdownをそのまま解釈する**ので、noteが持っている形へ
 * 整え直す必要がある（見出しの段・引用の空行・埋め込み・画像の目印）。
 * その整えは `noteMarkdown.ts` が持ち、ここはどちらを通すかだけを決める。
 *
 * VS Code APIには依存しない。
 */

export interface PostingConversionOptions {
  /**
   * 前後の空行を落とすか（既定は落とさない）。
   *
   * **1話まるごとを渡す経路だけ真にする**（作品一覧の右クリック・投稿キット）。
   * 投稿欄の先頭に空行が入ると、サイトによっては1行目が空いた状態で公開
   * される——ヘッダーを外した本文は、その直後から空行で始まることが多い。
   *
   * **選んだ範囲を渡す経路では落とさない。** 作者が空けた行そのものが
   * 選択の一部であり、選んだものと貼られるものが食い違うほうが困る。
   */
  trimEdges?: boolean;
  /** その作品のメモの印（設計書6.40.8）。省くと既定（`//` と `／／`） */
  memoMarkers?: MemoMarkers;
  /** 丸括弧ルビ一覧で「そのまま」と決めた所（設計書6.12.10）。なろう宛てだけで使う */
  keptParens?: readonly ParenRubyKept[];
}

export interface PostingConversion {
  /** クリップボードへ入れるもの */
  text: string;
  /**
   * noteへ貼るときだけ付く、貼り付けでは入らないものの控え。
   * **知らせの文面はこれで変わる**（画像・埋め込み・題名）
   */
  note?: NoteMarkdownResult;
}

/**
 * 本文を、選んだ貼り付け先の形にする。
 *
 * **シーンメモはここで落とす**（設計書6.40.2）。入口が4つあるので、
 * 落とす場所を入口に置くと、いつか1つだけ抜ける。
 *
 * **前後の空行を落とすかは、呼ぶ側が決める**（`trimEdges`）。ここは記法の
 * 変換であって、作者が空けた行を削る場所ではない——選んだ範囲をコピーする
 * 経路では、その空行そのものが選択の一部である。1話まるごとを渡す経路だけ
 * が、投稿欄の先頭を詰めたい。
 */
export function convertForPosting(
  source: string,
  target: PostingCopyTarget,
  options: PostingConversionOptions = {}
): PostingConversion {
  if (target.site === "note") {
    // **メモを先に落とさない。** コードの中の `//` は付箋ではないので、
    // コードを読み分けられる `toNoteMarkdown` に任せる
    // （`toNoteMarkdown` は本文欄へ貼る形なので、前後の空行は元から無い）
    const note = toNoteMarkdown(dropRubyAvoidingBars(source), { memoMarkers: options.memoMarkers });
    return { text: note.body, note };
  }

  // 丸括弧の見分けは行の文で照らすので、ほかの書き換えより先
  const parens =
    target.site === "narou"
      ? escapeKeptParens(source, options.keptParens ?? [])
      : target.site === "neopage"
        ? source // ネオページも、縦線でルビを避ける
        : dropRubyAvoidingBars(source);
  const notated = toPostingNotation(
    stripMemoLines(parens, options.memoMarkers),
    target.style,
    target.emphasis
  );
  const text =
    target.site === "neopage" ? escapeNeopageParenRuby(notated) : target.site === "narou" ? splitLongNarouEmphasis(notated) : notated;
  return {
    text: options.trimEdges
      ? text.replace(/^\n+/, "").replace(/\n+$/, "")
      : text,
  };
}

/**
 * noteへ貼ったあと、目次をどこで入れるかの一言（コピーの知らせと MCP の読む口で共有）。
 */
export function noteTocNotice(note: NoteMarkdownResult): string {
  /*
    **目印の行（`[目次]`・`[TOC]`）があれば、その位置を言う**（作者の決定 2026-12-06。
    設計書6.69）。目印の行はコピーから落としてあるので、貼ったあとに位置を探せるよう、
    すぐ後ろの行の字で示す
  */
  if (note.toc) {
    return note.toc.before === undefined
      ? "目次は、本文の末尾で note の［＋］→［目次］を押して入れてください。"
      : `目次は、「${note.toc.before}」の行の前で note の［＋］→［目次］を押して入れてください。`;
  }
  return "目次は編集画面のスイッチで入れられます。";
}

/**
 * noteへコピーしたあとの知らせ（設計書6.81の規則3）。
 *
 * **貼り付けでは入らないものを、その場で言う。** noteは本文だけを
 * 受け取るので、題名・画像・目次は作者が手で入れることになる。貼ってから
 * 気づくと、何が抜けたのかを探すところからやり直しになる。
 *
 * @param length クリップボードへ入れた字数
 */
export function noteCopyMessage(
  note: NoteMarkdownResult,
  length: number
): string {
  const parts = [
    `note用に整えてコピーしました（${length.toLocaleString("ja-JP")}字）。`,
  ];

  if (note.images.length > 0) {
    parts.push(
      `画像${note.images.length}枚は貼り付けでは入りません` +
        "（【画像：…】の行の位置へアップロードしてください）。"
    );
  }
  if (note.embeds.length > 0) {
    parts.push(
      `埋め込み${note.embeds.length}件は、URLの行末でEnterを押すと展開されます。`
    );
  }
  // **目次は毎回言う。** noteの目次は編集画面のスイッチで、本文には無い
  parts.push(noteTocNotice(note));
  parts.push(...note.warnings);

  // **文どうしを繋げない。** 注意（`NOTE_UNSUPPORTED`）は句点で終わって
  // いないので、そのまま連ねると「…出ません（印は外れます）目次は…」と
  // 1文に読めてしまう。句点を補い、空白で区切る
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => (/[。！？]$/.test(part) ? part : `${part}。`))
    .join(" ");
}

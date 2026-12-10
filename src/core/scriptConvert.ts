/**
 * 台本の書式への変換（設計書6.70.4。作者の依頼 2026-12-09）の、書き換える本文を作る純粋関数。
 *
 * **読み分けはここでは決めない。** `scriptReading.ts` の `readScriptText` の答えをそのまま使い、
 * 候補の行だけを書き直した行（`rewritten`）に替える。判定を写すと、画面の組み（脚本の面）と
 * 変換の結果が食い違う日が来る。
 *
 * **確かな行と迷いの行は1字も変えない。** 迷った行は行番号と理由を返し、作者が自分で直す。
 * 行の数・順番・行ごとの改行の種類・末尾の改行も変えない。
 *
 * ここはファイルにも文書にも書かない（書くのは `features/scriptConvertWrite.ts`）。
 * vscode に触らない。
 */

import { DEFAULT_MEMO_MARKERS, type MemoMarkers } from "./memoMarkers";
import { memoLineMask } from "./sceneMemo";
import { readScriptText } from "./scriptReading";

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

export function convertScriptText(
  text: string,
  options: ScriptConvertOptions = {}
): ScriptConversion {
  const { bodies, eols } = splitKeepingEol(text);
  /*
    **付箋は、作品の印で先に外す。** 読み分けが知っている付箋は行の頭の「//」「／／」だけで、
    作品ごとに選べる印（%% など）・字下げした付箋・囲みの中の行は、ト書きの候補に読まれる。
    空行にして渡す（行の番号を変えない。付箋の中の「太郎「…」」を役名の候補にもしない）
  */
  const memo = memoLineMask(bodies, options.memoMarkers ?? DEFAULT_MEMO_MARKERS);
  const reading = readScriptText(
    bodies.map((body, index) => (memo[index] ? "" : body)).join("\n"),
    options.roles ?? []
  );

  const changed: ScriptConvertedLine[] = [];
  const unsure: ScriptUnsureLine[] = [];
  let out = "";
  bodies.forEach((body, index) => {
    const read = reading.lines[index];
    let next = body;
    if (!memo[index]) {
      if (
        read.confidence === "candidate" &&
        read.rewritten !== undefined &&
        read.rewritten !== body
      ) {
        next = read.rewritten;
        changed.push({ line: index + 1, before: body, after: next });
      } else if (read.confidence === "unsure") {
        unsure.push({ line: index + 1, text: body, reason: read.reason ?? "" });
      }
    }
    out += next + eols[index];
  });
  return { text: out, changed, unsure };
}

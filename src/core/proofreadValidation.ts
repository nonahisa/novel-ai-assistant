import { locateChunkLine, segmentsOf, type Chunk } from "./chunker";
import { normalizeForComparison } from "./groundedEvidence";
import { lineHoldingQuote } from "./relocateQuote";
import { isPlaceholderText } from "./placeholderText";
import { nonJouyouKanjiIn } from "./jouyouKanji";
import { opensOnyomiCompound } from "./onyomiReading";
import { suggestsOpeningKanji } from "./notationVariants";
import { isKeptWord, type KeepWord } from "../models/keepWord";
import { maskQuoted, quotedSpans, removeQuoted } from "./quotedSpans";
import { sceneRanges } from "./sceneBreaks";
import { chunkChapters } from "./narratorMark";
import { narratorNameSubjectPattern } from "./narratorNamePattern";
import {
  countNarrationFirstPersons,
  narrationFirstPersonOf,
} from "./workStyleFacts";
import {
  issueBudget,
  PROOFREAD_REASONS,
  PROOFREAD_VIEWPOINT_EXAMPLE,
  PROOFREAD_VIEWPOINT_GUIDE,
  type ProofreadReason,
} from "../prompts/proofread";

/**
 * 推敲の提案の検証（設計書6.9.1）。
 *
 * **この機能でいちばん危ないのは、出しすぎること。**
 * 誤字脱字には正解があるが、推敲には無い。AIはどの文にも何かしら言えるので、
 * 放っておくと**全部の文に提案が付く**。作者は読むだけで疲れて、
 * 機能ごと使わなくなる。
 *
 * したがってここでは、
 *
 * - **件数を機械的に切る**（`MAX_ISSUES_PER_1000_CHARS`）。プロンプトでも言うが守らない
 * - **確信度の高いものから残す。** 切るときに迷っている提案が残ると、
 *   質の低いものだけが手元に来る
 * - 決めた7種類以外の理由を弾く（文体への干渉が紛れ込む口を塞ぐ）
 * - **変わっていない提案を弾く。** 原文と同じものを「修正案」として返す
 *
 * VS Code APIに依存しない。
 */

export interface AcceptedProofreadIssue {
  line: number;
  original: string;
  /** 置き換える範囲。推敲では原文まるごと */
  target: string;
  suggestion: string;
  reason: ProofreadReason;
  explanation: string;
  confidence: "high" | "medium" | "low";
  /**
   * 語尾単調のときの、連続そのもの（設計書6.30.4）。
   *
   * **ここでは説明文を組まない。** 説明文には行範囲が入るが、`line` は
   * まだ**チャンクが振った番号**であって、ファイルの行番号ではない。
   * まとめたチャンク（`mergeAdjacentChunks`）ではこの2つが食い違うので、
   * 行が確定する `locateProofreadIssue` まで実体のまま持ち回る。
   */
  monotony?: MonotonousRun;
  /**
   * AIは修正案を書いたが、**検算が空にした**ときの理由（2026-10-01 の記録の不具合4）。
   *
   * 修正案だけを空にして指摘を残す扱い（作者の裁定、2026-09-17）は変えない。
   * ただ、黙って空にすると「AIが修正案を書かなかった」のか「書いたが危なくて
   * 外した」のかが結果から分からない（CLAUDE.md の失敗2「推敲は修正案が10件中
   * 10件空」を測るときにも、この2つを分けて数えられない）。
   *
   * 初めから空だったもの、語尾単調・視点（プロンプトで "" を頼み、コードでも
   * 必ず空にする札）には付けない。
   */
  suggestionCleared?: SuggestionClearedReason;
  /**
   * 修正案を書くよう頼んでいる札（冗長・漢字ひらき）なのに、**AIが初めから空で
   * 返した**（作者の裁定 2026-10-17。A23）。検算が外した `suggestionCleared` とも、
   * 初めから案の要らない札（長文など）とも分けて数えるための印。
   * 画面は修正案の無い指摘に［適用］を出さず、押す口が届いても書き換えない
   * （`proposalPanel.ts` の `applyIssue`）
   */
  suggestionMissing?: true;
}

/** 修正案を書くよう頼んでいる札（P-10 1.14） */
const FIX_EXPECTED_REASONS: ReadonlySet<string> = new Set(["冗長", "漢字ひらき"]);

/**
 * 修正案を空にした理由。
 *
 * - `placeholder`：「空文字」「なし」など、空のつもりの書き写し（注記は付けない）
 * - `drops_tail`：原文の後ろを落としている（`dropsOriginalTail`）
 * - `ambiguous_in_line`：原文がその行に2か所以上ある（`isAmbiguousInLine`）
 * - `new_kanji`：漢字ひらきなのに原文に無い漢字が入る（`introducesNewKanji`）
 * - `paraphrase`：漢字ひらきなのに言い換えている（`paraphrasesInsteadOfOpening`）
 * - `not_trimmed`：冗長なのに、原文から字を削った形になっていない（`rewritesInsteadOfTrimming`、1.13）
 * - `drops_trailing_mark`：原文の末尾の記号（読点・句点・括弧など）を落としている（`dropsTrailingMark`）
 */
export type SuggestionClearedReason =
  | "placeholder"
  | "drops_tail"
  | "drops_trailing_mark"
  | "ambiguous_in_line"
  | "new_kanji"
  | "paraphrase"
  | "not_trimmed";

/**
 * 修正案を外したことを、作者へ見える説明に添える一言。
 *
 * **画面は `explanation` しか出さない**ので、ここへ添えないと作者には
 * 「修正案の無い指摘」としか見えない。`placeholder` は AI が空のつもりで
 * 書いたものなので、外したことにはならず添えない。
 */
const SUGGESTION_CLEARED_NOTE: Record<
  Exclude<SuggestionClearedReason, "placeholder">,
  string
> = {
  drops_tail: "（修正案は原文の後ろを落としていたので外しました）",
  drops_trailing_mark: "（修正案が原文の末尾の記号を落としていたので外しました）",
  ambiguous_in_line:
    "（同じ字句がこの行に2か所あり、どちらへ当てるか決められないので修正案を外しました）",
  new_kanji: "（修正案がひらいた形ではなかったので外しました）",
  paraphrase: "（修正案がひらいた形ではなく言い換えだったので外しました）",
  not_trimmed: "（修正案が重なった語を削った形ではなかったので外しました）",
};

export interface RejectedProofreadIssue {
  raw: unknown;
  reason:
    | "shape"
    | "line_out_of_range"
    | "original_not_found"
    | "unknown_reason"
    | "no_change"
    /** 件数の上限を超えた */
    | "over_budget"
    /** 「長文」の札だが、当てはまる一文が無い */
    | "not_long"
    /** 「同語反復」の札だが、繰り返しが無い */
    | "not_repeated"
    /** 「語尾単調」の札だが、同じ語尾が4文以上続いていない */
    | "not_monotonous"
    /**
     * 「語尾単調」の札で、**すでに出した連続と同じまとまり**を指している。
     *
     * AIは同じ連続を別々の指摘として何枚も返してくる（作者の報告、
     * 2026-09-05。同じ並びに3枚並んだ）。連続は1つで1件なので畳む
     */
    | "monotony_duplicate"
    /** 作者が「直さない」と決めた語を含む */
    | "kept_word"
    /** 「同語反復」の札だが、台詞の中＝人物の話し方である */
    | "dialogue_voice"
    /**
     * 「漢字ひらき」の札だが、**音読みをつないだだけの熟語**をひらこうとしている。
     *
     * 音読みで普通に読める熟語をかなにしても読みやすくならない
     * （作者の報告、2026-09-12。「基礎学力」→「きそがくりょく」）。
     * むしろ読めなくなる。
     */
    | "onyomi_compound"
    /** 説明が、禁じた観点（語彙・文体など）を語っている */
    | "forbidden_aspect"
    /**
     * 「視点」の札だが、当たっている先がまるごと台詞である（1.10）。
     *
     * 視点は**地の文の**話である。人物が台詞で他人の気持ちを言い切るのは
     * その人物の思い込みで、語りのずれではない
     */
    | "not_narration"
    /**
     * 「視点」の札の説明が、**指示の文をそのまま写しただけ**（1.10）。
     *
     * 指示の言葉は答えの中身として返ってくる（CLAUDE.md の失敗3）。
     * 「語り手が知り得ない他人の心の中を、地の文が言い切っている」と
     * 写しただけでは、誰の話なのかが分からない
     */
    | "guide_echo"
    /*
      ここから下の5つは「視点」の札を絞るもの（1.11、2026-09-25 の2回目）。
      作者の作品3作12話で、通った視点の指摘が e4b 2件・26b 15件、
      **すべて誤検出**だった。その形ごとに落とす
    */
    /**
     * 指摘の場面（場面の区切りと話の境で割った範囲）の地の文が、一人称で
     * 語られていない。三人称の場面・代名詞の無い一人称の場面では、
     * 当たりが0で誤検出だけが出た
     */
    | "not_first_person_scene"
    /** 丸括弧の心の声。誰の考えかは作者が括弧と前後の文で示している */
    | "inner_voice"
    /**
     * 語り手の推し量り（〜のか、〜らしい、〜ようだ、〜だろう）。
     * 一人称の語り手は相手の顔色から気持ちを読む。言い切っていない
     */
    | "narrator_guess"
    /**
     * 説明が、**語り手自身の**心の声・考え・地の文の説明を指している
     * （一人称の言い方の揺れも含む）。語り手が自分の心を書くのは視点のずれではない
     */
    | "narrator_own_mind"
    /**
     * 説明が、ほかの人物の心（気持ち・感覚）にも、視点の移りにも触れていない。
     * 「年齢への言及」「確信が言い切られています」のような、誰の心の話でも
     * ない指摘。説明が空なら、誰の心かを確かめられないので同じく落とす。
     * 代名詞の無い場面（作品の語り手から見なした場面）では、原文の段落の
     * 地の文に心の語が無ければ、説明にあっても落とす（2026-10-10）
     */
    | "no_other_mind"
    /**
     * 代名詞の無い一人称の場面（作品の語り手から見なした場面）で、説明が
     * 名指しした人物が、原文の段落の地の文で主語に一度も立っていない
     * （2026-10-10。主語の無い文は語り手のこと。`namedOtherIsSubject`）
     */
    | "no_named_other"
    /**
     * 「漢字ひらき」の札だが、**原文に漢字が無いか、説明が挙げた漢字が原文に無い**
     * （しかも修正案が空）。ひらく字の無い所に貼った札で、どこを直すのか分からない
     * （推敲の比べ、2026-09-26。説明を「「事」が形式名詞…」と使い回していた）
     */
    | "kanji_not_in_original"
    /**
     * 「視点」の札だが、**語り手に見える様子**（表情・顔つき・反応・態度）を
     * 書いた文である（推敲の比べ、2026-09-26）
     */
    | "observable"
    /**
     * 「漢字ひらき」の札で、**形式名詞**（言う事・その時・大切な物・行く所）を
     * ひらこうとしている（作者の裁定、2026-09-26 午後）。漢字とかなのどちらで
     * 書くかは揃え方の話で、揃えたいときは表記ゆれの機能に任せる
     */
    | "formal_noun"
    /**
     * 「漢字ひらき」の札で、AIの修正案が**原文の漢字を1字もひらいていない**
     * （2026-10-01 の記録。台詞の「痛いところ」→「痛いとこ」）。
     * 修正案そのものが「ここにひらく字は無い」と言っているので、指摘ごと落とす。
     * 修正案だけ空にして残すと、作者には「ひらがなにできます」とだけ出て、
     * どこの何をひらくのか分からない
     */
    | "opens_no_kanji"
    /**
     * 「漢字ひらき」の札だが、**作品が文語調**（`looksArchaicText`）である
     * （プロンプト設計書 P-10、2026-10-26 の測定）。文語の文では漢字表記が
     * 正しい。プロンプトと文体メモで止めていたが、gemma4:e4b・26b とも
     * 文語の台で漢字ひらきを出し、検算を通っていた
     */
    | "archaic_work";
}

const LEVELS = new Set(["high", "medium", "low"]);
const REASON_SET = new Set<string>(PROOFREAD_REASONS);

/**
 * 「長文」の目安（プロンプト設計書P-10）。**一文が80字を超え、読点が5個以上。**
 */
const LONG_SENTENCE_CHARS = 80;
const LONG_SENTENCE_COMMAS = 5;

/**
 * 「長文」の札が、本当に長文に貼られているか。
 *
 * **実データで、長文でない箇所に貼られていた**（2026-08-16）。
 * 「文の区切りが連続しており、流れがやや急ぎ足」のような**文体の話**に
 * この札が付いてくる。**禁じたはずの干渉が、許した札で入ってくる。**
 *
 * 長文だけは目安が数で決まっているので、コードで確かめられる。
 * 当てはまる一文が無ければ、それは長文の指摘ではない。
 */
export function hasLongSentence(text: string): boolean {
  for (const body of splitIntoSentences(text)) {
    if (body.length <= LONG_SENTENCE_CHARS) continue;
    const commas = (body.match(/[、，]/g) ?? []).length;
    if (commas >= LONG_SENTENCE_COMMAS) return true;
  }
  return false;
}

/**
 * 句点・感嘆符・疑問符で文に割る（閉じ括弧が続く場合はそこまで）。
 *
 * 長文と語尾単調の両方が同じ切り方を要る。**写しを作らない**ため、
 * ここに1つだけ置いて共用する。
 */
export function splitIntoSentences(text: string): string[] {
  return splitSentencesWithOffsets(text).map((sentence) => sentence.body);
}

/**
 * 文に割りつつ、**その文が元の文字列のどこから始まるか**も返す。
 *
 * 語尾単調は「どこの連続か」を作者へ示すので、行番号が要る。
 * 行番号は位置からしか出せないため、割ると同時に位置を持って回る。
 *
 * 割り方は `splitIntoSentences` と同じ（句点・感嘆符・疑問符で切り、
 * 直後の閉じ括弧はそこまでを1文に含めずに読み飛ばす）。**写しを作らない**ため、
 * `splitIntoSentences` はこちらを呼ぶ。
 */
function splitSentencesWithOffsets(
  text: string
): Array<{ body: string; start: number }> {
  const sentences: Array<{ body: string; start: number }> = [];
  const push = (piece: string, from: number): void => {
    const body = piece.trim();
    if (body.length === 0) return;
    // trim で落ちた先頭の空白ぶん、開始位置をずらす（行番号がずれる）
    sentences.push({
      body,
      start: from + (piece.length - piece.trimStart().length),
    });
  };

  let from = 0;
  let cursor = 0;
  while (cursor < text.length) {
    if (!"。！？".includes(text[cursor])) {
      cursor++;
      continue;
    }
    const end = cursor + 1;
    let next = end;
    while (next < text.length && "」』）".includes(text[next])) next++;
    push(text.slice(from, end), from);
    from = next;
    cursor = next;
  }
  push(text.slice(from), from);
  return sentences;
}

/**
 * 「語尾単調」の札が、本当に語尾の連続に貼られているか
 * （作者の報告、2026-09-04）。
 *
 * 画面には「『〜た。』で終わる文が5連続です」と出ていたが、実際の文末は
 * 「いる。／いた。／だろう。／ないわ」／だ。」で、**どこにも5連続は無かった。**
 * AIは数を数えられない。長文・同語反復と同じで、**連続は数えられるので
 * コードで確かめる。**
 *
 * 数え方は3つ決めてある。
 *
 * 1. **語尾は「文末の1文字＋句点」で見る**（「た。」「だ。」「る。」）。
 *    **「た。」と「だ。」は別**——濁点で意味が違うので、同じ語尾として
 *    数えると今回のような数え違いが素通りする
 * 2. **台詞は数えず、地の文の連続も切らない。** 台詞を挟んでも地の文の
 *    リズムは続いているが、台詞の語尾は人物の話し方であって地の文の
 *    単調さとは別物である（`isDialogueOnly` と同じ考え方）
 * 3. **AIの言う語尾とは突き合わせない。** 説明文の解析は壊れやすいので、
 *    「どの語尾であれ4連続以上が実在するか」だけを見る。語尾の言い違いは
 *    実害が小さい（作者が本文を見れば分かる）
 *
 * 見るのはチャンク全体で、指摘の位置とは照合しない。**語尾単調は範囲の
 * 指摘で、1行に錨を下ろせない**ためである。
 */
export const MONOTONOUS_ENDING_RUN = 4;

/**
 * 連続の実体。**画面に出すのはこれだけ**（AIの言い値は使わない）。
 */
export interface MonotonousRun {
  /** 続いている語尾（文末の1文字＋句点） */
  ending: string;
  /** 続いている文の数 */
  count: number;
  /**
   * 最初の文が始まる行。
   *
   * **`withLineNumbers` が振ったのと同じ番号**（`chunk.startLine + n + 1`）で、
   * ファイルの行番号とは限らない。まとめたチャンクではまとめた本文の
   * 通し番号になる——ファイルの行へ直すのは `locateChunkLine` の仕事で、
   * その1か所に寄せてある（設計書6.30.4）。
   */
  startLine: number;
  /** 最後の文が終わる行（`startLine` と同じ番号の付け方） */
  endLine: number;
  /** 各文の書き出し（長ければ `MONOTONOUS_HEAD_CHARS` 字＋「…」） */
  heads: string[];
  /** 各文の全体（切っていないもの）。［AIに相談］へまとめて渡す（P-47） */
  sentences: string[];
  /**
   * 先頭の文（切っていないもの）。
   *
   * 画面の引用に使う。**`heads[0]` は「…」で切ってあるので使えない**——
   * 引用は本文に実在する文字列でなければならない（提案パネルは
   * 引用の当たる場所を本文から探す）
   */
  first: string;
}

/** 書き出しとして見せる字数。1文節ぶんあれば、どの文かは分かる */
const MONOTONOUS_HEAD_CHARS = 12;

/**
 * 語尾の連続を、**まとまりごとに取り出す**（作者の報告、2026-09-05）。
 *
 * `hasMonotonousEnding` は「チャンクのどこかに4連続があるか」しか
 * 答えないので、画面には**AIが選んだ1行**（「た。」で終わらない台詞のことも
 * あった）と**AIの言い値の連続数**が並んでいた。作者の言葉は
 * 「よくわからなかった」である。
 *
 * 数え方は `hasMonotonousEnding` と同じ（地の文だけ・台詞は連続を切らない・
 * 「た。」と「だ。」は別・句点で終わらない断片は数えない）。
 * 違うのは、**どこの・何文かまで返す**ところだけ。
 *
 * **台詞は消さずに空白へ置き換える。** 消すと後ろの行が繰り上がり、
 * 返す行番号が本文とずれる（改行はそのまま残す）。
 *
 * @param text 数える本文（チャンク、またはその内訳1つぶん）
 * @param firstLine その本文の1行目に付いている行番号（1始まり）
 */
export function findMonotonousRuns(
  text: string,
  firstLine: number
): MonotonousRun[] {
  const masked = maskDialogue(text);
  const lineOf = lineCounter(masked);

  // 語尾のある文だけを、位置つきで並べる。
  // **数えない文は落とすだけで、連続は切らない**（`hasMonotonousEnding` と同じ）
  const counted: Array<{ ending: string; start: number; end: number }> = [];
  for (const sentence of splitSentencesWithOffsets(masked)) {
    const ending = endingOf(sentence.body);
    if (!ending) continue;
    counted.push({
      ending,
      start: sentence.start,
      end: sentence.start + sentence.body.length,
    });
  }

  const runs: MonotonousRun[] = [];
  let from = 0;
  for (let cursor = 1; cursor <= counted.length; cursor++) {
    // 語尾が変わるまで（＝まとまりの終わりまで）伸ばす
    if (cursor < counted.length && counted[cursor].ending === counted[from].ending) {
      continue;
    }
    const group = counted.slice(from, cursor);
    from = cursor;
    if (group.length < MONOTONOUS_ENDING_RUN) continue;
    const last = group[group.length - 1];
    const sentenceOf = (sentence: { start: number; end: number }): string =>
      text.slice(sentence.start, sentence.end);
    runs.push({
      ending: group[0].ending,
      count: group.length,
      first: sentenceOf(group[0]),
      startLine: firstLine + lineOf(group[0].start),
      // 終わりの位置は句点の**次**を指しているので、句点そのものの行を見る
      endLine: firstLine + lineOf(last.end - 1),
      // **書き出しは元の本文から取る**（空白へ置き換えた側から取ると、
      // 台詞の抜けた穴がそのまま見えてしまう）
      heads: group.map((sentence) => headOf(sentenceOf(sentence))),
      sentences: group.map(sentenceOf),
    });
  }
  return runs;
}

/** 文の書き出し。改行は畳む（1文が複数行にまたがることがある） */
function headOf(sentence: string): string {
  const body = sentence.replace(/\r?\n/g, "").trim();
  const chars = Array.from(body);
  return chars.length > MONOTONOUS_HEAD_CHARS
    ? `${chars.slice(0, MONOTONOUS_HEAD_CHARS).join("")}…`
    : body;
}

/**
 * 位置から「そこまでに改行がいくつあるか」を引く。
 *
 * 文の数だけ数え直すと本文の長さに対して二乗になるので、
 * 改行の位置を一度だけ集めて二分探索する。
 */
function lineCounter(text: string): (offset: number) => number {
  const breaks: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\n") breaks.push(index);
  }
  return (offset) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle] < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}

export function hasMonotonousEnding(text: string): boolean {
  // **判定は連続の実体から出す。** 数え方を2か所に置くと必ず食い違う
  return findMonotonousRuns(text, 1).length > 0;
}

/**
 * チャンクの中の連続を、**内訳（話）ごとに**数える（設計書6.30.4）。
 *
 * まとめたチャンク（`mergeAdjacentChunks`）をひとつながりの本文として
 * 数えると、**第1話の末尾2文と第2話の冒頭2文で「た。」の4連続ができる。**
 * 話が変われば語りも切れているので、それは地の文の単調さではない。
 * 内訳の切れ目で必ず数え直す。
 *
 * 返す行番号は `withLineNumbers` と同じ番号（チャンクの中での通し番号）に
 * 揃える。ファイルの行へ直すのは `locateChunkLine` の1か所だけである。
 */
export function findMonotonousRunsInChunk(chunk: Chunk): MonotonousRun[] {
  const runs: MonotonousRun[] = [];
  for (const segment of segmentsOf(chunk)) {
    const body = chunk.text.slice(segment.start, segment.end);
    // この内訳の1行目が、チャンクの中で何行目に当たるか
    const firstLine =
      chunk.startLine + countNewlines(chunk.text, segment.start) + 1;
    runs.push(...findMonotonousRuns(body, firstLine));
  }
  return runs;
}

/** `upto` の手前までにある改行の数 */
function countNewlines(text: string, upto: number): number {
  let count = 0;
  for (let index = 0; index < upto; index++) {
    if (text[index] === "\n") count++;
  }
  return count;
}

/**
 * 指摘の行から、いちばん近い連続を選ぶ。
 *
 * AIの錨は当てにならない（台詞の1行に下ろされていた）が、**どのあたりを
 * 見て言っているかの手掛かりにはなる。** チャンクに連続が2つ以上あるとき、
 * 遠いほうへ付け替えると別の場所の話になってしまうので、近いほうを選ぶ。
 * 範囲の中に入っていれば距離0。同じ距離なら先に出てくるほうを採る。
 */
export function nearestMonotonousRun(
  runs: MonotonousRun[],
  line: number
): MonotonousRun | undefined {
  let nearest: MonotonousRun | undefined;
  let shortest = Number.POSITIVE_INFINITY;
  for (const run of runs) {
    const distance =
      line < run.startLine
        ? run.startLine - line
        : line > run.endLine
          ? line - run.endLine
          : 0;
    if (distance < shortest) {
      nearest = run;
      shortest = distance;
    }
  }
  // 行が読めない（範囲外・NaN）ときは、チャンクの最初の連続へ付ける
  return nearest ?? runs[0];
}

/** 説明文に並べる書き出しの数。多いと1行に収まらず、かえって読みにくい */
const MONOTONOUS_HEADS_SHOWN = 2;

/**
 * 語尾単調の説明文を、**コードが数えた実体から**組み立てる
 * （作者の報告、2026-09-05）。
 *
 * AIの `explanation`（「〜た。が5連続しています」）は使わない。
 * 数を数えるのはAIの苦手なことで、実際に連続していない数を言ってくる。
 * 語尾も文数も行範囲も、ここに来るのはコードが数えた値だけである。
 *
 * **直し方は書かない。** どう散らすかは文体そのものなので、決めるのは作者。
 * **「直し方は作者が決めてください」も書かない**——添えるのは提案パネルの
 * 1か所（修正案の無い指摘すべてに付く）で、ここでも書くと二重になる。
 *
 * **渡すのはファイルの行番号に直したあとの `run`**（設計書6.30.4）。
 * チャンクの通し番号のまま組むと、カードの見出し（ファイル行）と
 * 説明文の行範囲が食い違う。
 */
export function describeMonotonousRun(run: MonotonousRun): string {
  const shown = run.heads.slice(0, MONOTONOUS_HEADS_SHOWN).join(" ／ ");
  const rest = run.heads.length > MONOTONOUS_HEADS_SHOWN ? " ／ …" : "";
  const range =
    run.startLine === run.endLine
      ? `${run.startLine}行目`
      : `${run.startLine}〜${run.endLine}行目`;
  return (
    `「${run.ending}」で終わる地の文が${run.count}文続いています（${range}）：` +
    `${shown}${rest}`
  );
}

/**
 * 説明文が語尾単調のものなら、その語尾（「た。」）を返す。
 *
 * 置き場の指摘は札（語尾単調）を別の欄に持たないので、`describeMonotonousRun` が
 * 組んだ文の形で見分ける。**文の形を変えるときは、ここも一緒に変える**
 */
export function monotonousEndingOf(message: string): string | undefined {
  return /「([^「」]{1,2}[。！？])」で終わる地の文が\d+文続いています/u.exec(message)?.[1];
}

/**
 * 文末の1文字＋句点。句点で終わっていなければ語尾として数えない。
 *
 * **空白は飛ばす。** 台詞は同じ長さの空白へ置き換えてあるので
 * （`maskDialogue`）、「彼は跳ねた「うん」。」のように台詞が句点の直前に
 * あると、素直に1文字前を見ると語尾が「 。」になる。そのままだと
 * 前後の「た。」と別物になって連続が切れ、画面にも「 。」と出る。
 */
function endingOf(sentence: string): string | undefined {
  // 句点の手前に空白が挟まっていたら、それを飛ばして1文字前を見る。
  // `u` を付けた `\s` は全角空白（U+3000）も含むので、これで足りる
  const matched = /([^\s])\s*([。！？])$/u.exec(sentence);
  return matched ? matched[1] + matched[2] : undefined;
}

/**
 * 台詞（「」『』）を取り除く。閉じていない台詞は、閉じ括弧が現れないまま
 * 終わる形（本文の切れ目）なので、そこまでを台詞と見る。
 *
 * **入れ子のかぎを数える**（`quotedSpans.ts`。2026-09-25）。台詞の中の『』で
 * 台詞が閉じたと見ると、台詞の残りの語尾を地の文の連続として数える。
 */
function withoutDialogue(text: string): string {
  return removeQuoted(text);
}

/**
 * 台詞を、**同じ長さの空白へ置き換える**（改行は残す）。
 *
 * 行番号を返す処理は、消してしまうと後ろの行が繰り上がって本文とずれる。
 * 位置を保ったまま「無いことにする」ために、長さを変えずに潰す。
 */
function maskDialogue(text: string): string {
  return maskQuoted(text, " ");
}

/**
 * 「同語反復」の札が、本当に繰り返しに貼られているか。
 *
 * 長文と同じく、実データで**繰り返しの無い箇所に貼られていた**
 * （「『ばっちり』という表現が文脈に合わない」）。
 * 繰り返しは数えられるので、コードで確かめる。
 *
 * 3文字を境にするのは、日本語では2文字の並び（「して」「ている」）が
 * どの文にも出るためである。
 */
const REPEAT_MIN_LENGTH = 3;

/**
 * 修正案が、原文の**うしろを丸ごと落としていないか**（設計書6.60）。
 *
 * 推敲は**原文まるごとを置き換える**。だから修正案は、直した箇所だけでなく
 * 原文と同じ範囲を覆っていなければならない。ところがAIは、**直した断片だけ**を
 * 返すことがある。
 *
 * 作者の報告（2026-09-01、実データ）：
 *
 * - 原文　「悶絶しながらしながら沼ワニに近づくと、槍は中ほどからぽっきり折れていた。」
 * - 修正案「悶絶しながら」
 * - 理由　「冗長：『しながら』が重複しています」
 *
 * 指摘そのものは正しい。だが押すと、**一文が6文字になる**——沼ワニも槍も
 * 消える。作者の言う「適用すると変になります」はこれである。
 *
 * **見分け方は2つを重ねる。** 片方だけでは誤って弾く。
 *
 * 1. **半分以上が消えている**（`TAIL_KEEP_RATIO` 未満）。上の例は36字が6字で、
 *    17%しか残っていない
 * 2. **原文の末尾が、修正案のどこにも無い**。冗長を削っても、文の終わりは
 *    残るはずである
 *
 * **1つ目を厳しくしすぎない。** 最初 0.7 で書いたところ、
 * 「彼は静かに頷いたのであった。」→「彼は静かに頷いた。」（64%）という
 * **まっとうな語尾の直しまで弾いた**。末尾が変わるのは語尾を直す修正案では
 * 当たり前で、そこは2つ目の条件だけでは見分けられない。
 * **原稿を守るための網が、直してくれる案まで捨てては本末転倒である。**
 *
 * **弾くのは修正案だけで、指摘は残す**（`語尾単調` や「空文字」と同じ扱い）。
 * 「ここが重複している」は正しい情報なので、作者が手で直せばよい。
 * **原稿を壊すより、直し方を作者に委ねるほうがよい。**
 */
const TAIL_KEEP_RATIO = 0.5;
/** 末尾として見る長さ。1文節ぶんあれば、落ちたかどうかは分かる */
const TAIL_SAMPLE_LENGTH = 8;

export function dropsOriginalTail(
  original: string,
  suggestion: string
): boolean {
  if (!suggestion) return false;
  const from = normalizeForComparison(original);
  const to = normalizeForComparison(suggestion);
  if (!from || !to) return false;
  // 長さがさほど変わらないなら、断片だけを返したのではない
  if (to.length >= from.length * TAIL_KEEP_RATIO) return false;
  const tail = from.slice(-Math.min(TAIL_SAMPLE_LENGTH, from.length));
  return !to.includes(tail);
}

/**
 * 漢字ひらきの修正案が、**本当に「ひらいた形」か**（P-10 1.7）。
 *
 * **指示に書いた語は、答えの中身として返ってくる**（この作品で繰り返し
 * 起きた失敗。`"suggestion": "空文字"` がその実例）。1.7 で漢字ひらきの
 * 規則へ「副詞の当て字（丁度・沢山・是非・折角 など）」を足したので、
 * **「当て字」「副詞」「連体詞」といった説明の語が修正案として返る**道が
 * できた。原文が「丁度」のように短いと `dropsOriginalTail`（半分以上が
 * 消える）にも掛からず、**本文の「丁度」が「当て字」に置き換わる。**
 *
 * 見分け方は観点の定義そのものから取る——**ひらくとは漢字をかなにする
 * ことなので、原文に無い漢字が修正案に現れることはない。** 語の一覧を
 * 持たずに済むので、プロンプトの言い回しを変えても効き続ける。
 *
 * **落とすのは修正案だけで、指摘は残す**（「空文字」と同じ扱い。
 * どの語をひらくかという指摘自体は正しいことが多い）。
 */
export function introducesNewKanji(
  original: string,
  suggestion: string
): boolean {
  if (!suggestion) return false;
  // 範囲を手で並べると常用外の字を取りこぼすので、字種で見る
  const kanji = /\p{Script=Han}/u;
  const inOriginal = new Set(
    Array.from(original).filter((char) => kanji.test(char))
  );
  return Array.from(suggestion).some(
    (char) => kanji.test(char) && !inOriginal.has(char)
  );
}

/**
 * 修正案が、原文の漢字を**1字でもひらいているか**（2026-10-01 の記録）。
 *
 * 字ごとに数を比べ、修正案で減った漢字があればひらいたとみなす。読みの辞書は
 * 使わない（`paraphrasesInsteadOfOpening` と同じ理由）。言い換えでも漢字が
 * 減っていれば「その字をひらく指摘」としては正しいので、ここでは真を返す。
 */
export function opensAnyKanji(original: string, suggestion: string): boolean {
  const han = /[\p{Script=Han}々]/u;
  const count = (text: string, char: string): number =>
    Array.from(text).filter((c) => c === char).length;
  return Array.from(new Set(Array.from(original))).some(
    (char) => han.test(char) && count(suggestion, char) < count(original, char)
  );
}

/**
 * 原文が、その行の中で**2か所以上に当たる**か（P-10 1.8）。
 *
 * **適用は行の中の最初の一致へ当たる**（`features/proposalPanel.ts` の
 * `lineText.indexOf(item.original)`）。1.8 で `original` を短い範囲
 * （5〜30字）にしてよいと書いたので、「丁度」のような語が1行に2回ある本文で、
 * **AIが2つ目を指しているのに1つ目が書き換わる**道ができた。
 * 作者の原稿が、指摘と違う場所で変わることになる。
 *
 * **落とすのは修正案だけで、指摘は残す**（`dropsOriginalTail`・
 * `introducesNewKanji` と同じ扱い。作者の裁定、2026-09-17）。空の修正案は
 * 押せないので原稿は動かず、**「この行に直す語がある」は正しい情報**である。
 * 作者が本文を見れば、どちらの「丁度」かはすぐ分かる。
 *
 * **数えるのは素の文字列で**（照合用の正規化を通さない）。適用が見るのが
 * 素の行だからで、ここだけ別の見方をすると「曖昧でないと判断したのに
 * 適用は別の場所へ当たる」が起きる。
 *
 * 重なる出現（「あああ」の中の「ああ」）も2か所と数える。**始まりが
 * 2通りある時点で、どちらを指しているか決められない**ことに変わりはない。
 */
export function isAmbiguousInLine(lineText: string, original: string): boolean {
  if (!original) return false;
  const first = lineText.indexOf(original);
  if (first < 0) return false;
  return lineText.indexOf(original, first + 1) >= 0;
}

/**
 * 漢字ひらきの修正案が、**ひらいた形ではなく言い換え**か（P-10 1.8）。
 *
 * 1.8 の測定で gemma4:12b が「然し」→「でも」を返した。意味は近いが、
 * **これはひらきではなく言い換えである。** 押すと本文の「然し」が「でも」に
 * なり、**作者の文体がモデルの語彙で置き換わる。** 手前の関門はどれも
 * 効かない——漢字は増えていないので `introducesNewKanji` は通し、原文が
 * 2字では `dropsOriginalTail`（半分以上が消える）にも掛からない。
 *
 * **読みの辞書は使わない。** 常用漢字表の音訓で見ると「然し（しかし）」は
 * **表外の読み**なので、表で判定する規則は**正しい指摘まで落とす**
 * （作者が 2026-09-12 に取り下げさせた規則そのものである。下の
 * `usableSuggestion` の長いコメントに経緯がある）。代わりに、
 * **「ひらく」の定義から機械的に決まることだけ**を見る。ひらくとは漢字を
 * かなにすることなので、
 *
 * 1. 修正案の字は、**かなか、原文にある字**のどちらかに限られる
 * 2. 原文の漢字以外の字（送り仮名・助詞・句読点など）は、**同じ順で残る**
 * 3. 漢字1字の読みは1音以上なので、**修正案が原文より短くなることはない**
 *
 * 「然し」→「でも」は 2 で落ちる（原文の「し」が残らない）。
 * 「然し」→「しかし」「出来る」→「できる」「丁度」→「ちょうど」は通る。
 *
 * **知っていて通す取りこぼしが2つある。** 「出来る」→「やれる」のように
 * **送り仮名が同じ言い換え**と、「丁度」→「まさに」のように**原文にかなが
 * 無い語の言い換え**は、ここでは見分けられない。読みの辞書なしに
 * 「出来→やれ」と「然→しか」は区別できないためである。
 * **見分けられない側は通す**——正しいひらきを落とすほうが害が大きい。
 *
 * **落とすのは修正案だけで、指摘は残す**（`introducesNewKanji`・
 * `isAmbiguousInLine` と同じ扱い。作者の裁定、2026-09-17）。
 */
export function paraphrasesInsteadOfOpening(
  original: string,
  suggestion: string
): boolean {
  if (!suggestion) return false;
  const kanji = /\p{Script=Han}/u;
  // 長音符は Script=Common なので、かなの字種だけでは拾えない
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
  const originalChars = Array.from(original);
  const suggestionChars = Array.from(suggestion);

  // 1. かなでも原文の字でもない字が入っていれば、別の語に置き換えている
  const inOriginal = new Set(originalChars);
  if (
    suggestionChars.some((char) => !kana.test(char) && !inOriginal.has(char))
  ) {
    return true;
  }
  // 2. 原文の漢字以外は、ひらいても順序ごと残るはずである
  //    （「然し」→「でも」はここで落ちる。送り仮名の「し」が消えている）
  let at = 0;
  for (const char of originalChars) {
    if (kanji.test(char)) continue;
    const found = suggestion.indexOf(char, at);
    if (found < 0) return true;
    at = found + char.length;
  }
  // 3. 漢字をかなにして短くなることはない（1字の読みは1音以上ある）
  return suggestionChars.length < originalChars.length;
}

/**
 * 冗長の修正案が、**重なった語を削った形になっていない**か（P-10 1.13、2026-10-16）。
 *
 * 1.13 で冗長にも修正案を頼んだ（「重なっている語の片方を削った形を書いてください」）。
 * 指示の言葉は答えに写って返ってくる（CLAUDE.md の失敗3）。写した
 * 「重なっている語の片方を削った形」（15字）は、原文「悶絶しながらしながら沼ワニに
 * 近づくと」（18字）の半分を超えるので `dropsOriginalTail` に掛からず、
 * **押すと本文がその15字に置き換わる**ところだった。
 *
 * 冗長を直すとは、重なった片方を削ることなので、**修正案の字は原文の字を同じ順で
 * 拾ったもの（原文から字を抜いただけ）で、原文より短い**はずである。
 * 「まず最初に」→「まず」、「約10分ほど」→「約10分」はどちらも満たす。
 * 削ったあとのつなぎに**ひらがなを2字まで**足すのは認める（「門外で行われる確認が」→
 * 「門外での確認が」）。
 *
 * **知っていて外すもの**：漢字・片仮名を足す直しや、ひらがなを3字以上足す直し。
 * 外すのは修正案だけで、指摘は残す（`paraphrasesInsteadOfOpening` と同じ作法）——
 * 原稿を壊しうる案を押せる形で出すより、直し方を作者に委ねるほうがよい。
 */
export function rewritesInsteadOfTrimming(
  original: string,
  suggestion: string
): boolean {
  if (!suggestion) return false;
  // 原文と同じものは、この後の `no_change` が指摘ごと落とす（押しても何も起きない）
  if (normalizeForComparison(original) === normalizeForComparison(suggestion)) {
    return false;
  }
  const originalChars = Array.from(original);
  const suggestionChars = Array.from(suggestion);
  if (suggestionChars.length >= originalChars.length) return true;
  // 原文の字を同じ順で拾っていく。拾えない字は「足した字」として数える
  let at = 0;
  let added = 0;
  for (const char of suggestionChars) {
    const found = originalChars.indexOf(char, at);
    if (found < 0) {
      if (!TRIM_JOINT_KANA.test(char)) return true;
      added++;
      continue;
    }
    at = found + 1;
  }
  return added > TRIM_MAX_ADDED_KANA;
}

/**
 * 修正案が、**原文の末尾の記号を落としている**か（2026-10-16、本体の裁定）。
 *
 * 推敲は原文まるごとを置き換えるので、原文が「〜近づくと、」で終わり修正案が
 * 「〜近づくと」で終わると、［適用］で作者の読点が消えて次の文とつながる。
 * 1.13 の測り直し（ハイエルフ17話・26b）で、冗長の修正案3件のうち2件がこの形
 * だった（「悶絶しながらしながら沼ワニに近づくと、」→「悶絶しながら沼ワニに
 * 近づくと」、「討伐部位があれば、」→読点だけを消す）。削った形なので
 * `rewritesInsteadOfTrimming` を通り、後ろの半分は残るので `dropsOriginalTail`
 * にも掛からない。
 *
 * **札を問わずにかける。** どの札の修正案でも、原文を置き換えるのは同じなので。
 * 末尾の記号を別の記号に替える直し（読点→句点で文を切る）もここで外れるが、
 * 文の切り方は作者が決めること（プロンプトの「長文」は修正案を空にさせている）。
 * 外すのは修正案だけで、指摘は残す（`rewritesInsteadOfTrimming` と同じ作法）。
 */
export function dropsTrailingMark(original: string, suggestion: string): boolean {
  if (!suggestion) return false;
  const last = Array.from(original.trimEnd()).at(-1) ?? "";
  if (!TRAILING_MARK.test(last)) return false;
  return !suggestion.trimEnd().endsWith(last);
}

/** 原文の末尾にあれば、修正案の末尾にも残っていなければならない記号 */
const TRAILING_MARK = /^[、。，．,.！？!?」』）)】〕］\]…‥―—～〜・：:；;]$/u;

/**
 * 削ったあとのつなぎに足してよい字（ひらがなだけ）と、その数。
 *
 * 2026-10-16 の測り直しで、26b の「いつもは門外で行われる確認が行われておらず」の
 * 修正案が、この関門で外れた（中身は残らないが、「門外での確認が」のように助詞を
 * 足してつないだ形とみられる）。重なった片方を削ると、つなぎの助詞が1〜2字要る
 * ことがある。**ひらがな2字まで**なら、指示の言葉の写し（漢字を含む15字）とは
 * 混ざらない
 */
const TRIM_JOINT_KANA = /^\p{Script=Hiragana}$/u;
const TRIM_MAX_ADDED_KANA = 2;

/**
 * 同語反復を探す範囲。写した範囲を含む段落と、その前後の段落をいくつ見るか。
 *
 * 実測の繰り返し（台の第3話、25行目と27行目の「お茶を一口飲み」）は、
 * 空行をはさんだ隣の段落どうしだった。空行は数えない。
 */
const NEARBY_PARAGRAPHS = 2;

/**
 * 写した範囲が、チャンクのどの行のどこにあるか。
 *
 * AIの言う行を先に見て、無ければチャンク全体から探す（行がずれて
 * 返ることがある）。見つからなければ null——そのときは範囲の中だけで
 * 数える（今までどおり）。
 */
function locateInLines(
  lines: readonly string[],
  lineIndex: number,
  original: string
): { index: number; start: number } | null {
  const target = original.trim();
  if (!target) return null;
  const own = lines[lineIndex];
  if (own !== undefined) {
    const at = own.indexOf(target);
    if (at >= 0) return { index: lineIndex, start: at };
  }
  for (let index = 0; index < lines.length; index++) {
    const at = lines[index].indexOf(target);
    if (at >= 0) return { index, start: at };
  }
  return null;
}

/**
 * 「長文」の札が、写した範囲を**含む一文**に当たっているか。
 *
 * **指示と検算が食い違っていた**（2026-09-24 の縛りの洗い出し6番）。
 * プロンプトは「original は5〜30字の短い範囲でかまいません」と頼み、
 * 検算は original の**中に**80字を超える一文を求めていた。指示どおり
 * 短く写すと、本物の長文も必ず落ちる。**写した範囲の外まで、その文の
 * 終わりまで数える。** 前後の別の文は見ない——14字の断片に「長文」を
 * 貼った答え（実測の not_long）は、隣に長い文があっても落とす。
 */
export function hasLongSentenceAround(
  lines: readonly string[],
  lineIndex: number,
  original: string
): boolean {
  if (hasLongSentence(original)) return true;
  const found = locateInLines(lines, lineIndex, original);
  if (!found) return false;
  const from = found.start;
  const to = found.start + original.trim().length;
  return splitSentencesWithOffsets(lines[found.index]).some(
    (sentence) =>
      sentence.start < to &&
      sentence.start + sentence.body.length > from &&
      hasLongSentence(sentence.body)
  );
}

/**
 * 「同語反復」の札が、写した範囲の**近くの繰り返し**に当たっているか。
 *
 * 長文と同じ食い違い（2026-09-24）。指示どおり「母はお茶を一口飲み」と
 * 短く写すと、2行前の「海斗はお茶を一口飲み」は範囲の外にあり、本物の
 * 繰り返しが `not_repeated` で落ちていた。**写した範囲の一部（3字）が、
 * 同じ段落の残りか前後の段落にもう一度出るか**を見る。
 *
 * **範囲の外で数えるのは、漢字か片仮名を含む3字だけ。** 「になった」
 * 「ていた」のような仮名だけの並びはどの段落にも出るので、それで通すと
 * 繰り返しの無い所に貼った札（文体の話）がみな通る。範囲の中の繰り返しは
 * 今までどおり仮名でも数える（`hasRepetition`）。
 */
export function hasRepetitionNearby(
  lines: readonly string[],
  lineIndex: number,
  original: string,
  /** AIの説明。「」で挙げた語を、本文の近くで数え直すのに使う（下の `quotedWordRepeats`） */
  explanation = ""
): boolean {
  if (hasRepetition(original)) return true;
  const haystack = nearbyOutside(lines, lineIndex, original);
  if (haystack === undefined) return false;

  const body = original.replace(/\s/g, "");
  const contentChar = /[\p{Script=Han}\p{Script=Katakana}]/u;
  for (let start = 0; start + REPEAT_MIN_LENGTH <= body.length; start++) {
    const piece = body.slice(start, start + REPEAT_MIN_LENGTH);
    if (!contentChar.test(piece)) continue;
    if (haystack.includes(piece)) return true;
  }
  return quotedWordRepeats(explanation, body, `${haystack}\n${body}`);
}

/**
 * 写した範囲の**外側**の近く（同じ段落の残りと、前後の段落）を1つの文字列にする。
 * 原文が本文に見つからなければ undefined。
 */
function nearbyOutside(
  lines: readonly string[],
  lineIndex: number,
  original: string
): string | undefined {
  const found = locateInLines(lines, lineIndex, original);
  if (!found) return undefined;

  const own = lines[found.index];
  const around = [
    own.slice(0, found.start),
    own.slice(found.start + original.trim().length),
  ];
  const collect = (step: 1 | -1): void => {
    let taken = 0;
    for (
      let index = found.index + step;
      index >= 0 && index < lines.length && taken < NEARBY_PARAGRAPHS;
      index += step
    ) {
      if (lines[index].trim().length === 0) continue;
      around.push(lines[index]);
      taken++;
    }
  };
  collect(-1);
  collect(1);
  // 段落の境をまたいで3字が繋がらないよう、区切りを残して空白だけ落とす
  return around.join("\n").replace(/[^\S\n]/gu, "");
}

/**
 * 説明が「」で挙げた語を取り出す（数え直しに使える長さのものだけ）。
 *
 * **「〜ではないでしょうか」のように、波線や三点で語の一部だと示して挙げる**ことが
 * ある（2026-10-16、26b）。そのままでは本文に見つからないので、前後の 〜・～・… を落とす。
 * 長さの下限は3字の窓と同じ考え方：漢字か片仮名を含む語は2字から、仮名だけの語は
 * 4字から（「した」「ている」はどの段落にも出る）。
 */
const QUOTED_WORD = /[「『]([^」』]{2,12})[」』]/gu;
function quotedWordsOf(explanation: string, countableOnly = true): string[] {
  const words: string[] = [];
  for (const matched of explanation.matchAll(QUOTED_WORD)) {
    const word = matched[1]
      .replace(/\s/gu, "")
      .replace(/^[〜～…]+|[〜～…]+$/gu, "");
    if (!word) continue;
    if (countableOnly && !isCountableWord(word)) continue;
    words.push(word);
  }
  return words;
}

function isCountableWord(word: string): boolean {
  const hasContent = /[\p{Script=Han}\p{Script=Katakana}]/u.test(word);
  return Array.from(word).length >= (hasContent ? 2 : 4);
}

/**
 * 「冗長」の札で来た、**文をまたぐ繰り返し**を「同語反復」へ付け替える（設計書6.9.1）。
 *
 * 冗長は「同じ意味の言葉が1か所で重なっている」（まず最初に・しながらしながら）、
 * 同語反復は「近い範囲で同じ語が繰り返される」。2026-10-16 の推敲の測り直し
 * （ハイエルフ17話・26b）で、台詞の語尾「〜ではないでしょうか」が7行前の別の台詞と
 * 重なっているのを、26b は**冗長**の札で返した（説明「直前の文と重なっています」）。
 * 冗長の札には繰り返しの検算も台詞の検査も無いので、**同語反復なら人物の話し方として
 * 出さない台詞の繰り返し（`dialogue_voice`）が、そのまま作者へ届いていた。**
 *
 * **付け替えるのは、説明が挙げた語の重なりが写した範囲の外にあるときだけ。**
 * 次の3つがそろったら付け替える。
 *
 * 1. 説明が挙げた語のうち、写した範囲にあるのが**1語だけ**。「『まず』と『最初に』」
 *    「『取り出した』と『取り出す』」のように2語とも範囲にあるなら、重なりは範囲の中＝冗長
 * 2. その語が範囲の中では**1回だけ**（「しながらしながら」は範囲の中で重なる＝冗長）
 * 3. その語が範囲の外（同じチャンクのどこか）に**もう一度出る**
 *
 * 説明の言い回し（「直前の文」「繰り返し」など）では決めない。AIの言葉ではなく、
 * 本文で数えられることで決める（同語反復・長文の検算と同じ考え方）。
 * 付け替えたあとは同語反復の検算（`not_repeated`・`dialogue_voice`）をそのまま通る。
 */
export function relabelRedundancyAsRepetition(
  reason: ProofreadReason | undefined,
  lines: readonly string[],
  lineIndex: number,
  original: string,
  explanation: string
): ProofreadReason | undefined {
  if (reason !== "冗長") return reason;
  const body = original.replace(/\s/gu, "");
  // 1つ目の条件は短い語（「まず」）も数える。数え直しに使えない長さでも、
  // 範囲に2語あれば重なりは範囲の中である
  const inRange = [...new Set(quotedWordsOf(explanation, false))].filter((word) =>
    body.includes(word)
  );
  if (inRange.length !== 1) return reason;
  const word = inRange[0];
  if (!isCountableWord(word)) return reason;
  if (body.split(word).length - 1 !== 1) return reason;
  // 外側はチャンク全体で数える（同語反復の検算の「近く」より広い）。実データの重なりは
  // 3段落前の台詞で、近くの範囲の外だった。付け替えたあと近くに無ければ
  // `not_repeated` で落ちる——同語反復とも言えない遠さなら、冗長としても出さない
  if (!locateInLines(lines, lineIndex, original)) return reason;
  const whole = lines.join("\n").replace(/[^\S\n]/gu, "");
  if (whole.split(word).length - 1 < 2) return reason;
  return "同語反復";
}

/**
 * 説明が「」で挙げた語が、**写した範囲にあり、近くに2回以上出る**か
 * （推敲の比べ、2026-09-26）。
 *
 * 3字の窓だけで数えると、**2字の熟語（「説明」）と仮名だけの語（「そのまま」）の
 * 繰り返しは数えられない。** 教科書チート5話の「説明した。…基礎的な説明から…
 * 説明する。」と、8話の「そのまま…そのまま…そのまま」が `not_repeated` で落ちた。
 * プロンプトは同語反復の説明に「繰り返されている語と、何回出るか」を頼んでいるので、
 * **挙げた語を本文で数え直す**（AIの言う回数は使わない）。
 *
 * 語の取り出し方と長さの下限は `quotedWordsOf`。
 */
function quotedWordRepeats(
  explanation: string,
  body: string,
  nearby: string
): boolean {
  for (const word of quotedWordsOf(explanation)) {
    if (!body.includes(word)) continue;
    if (nearby.split(word).length - 1 >= 2) return true;
  }
  return false;
}

export function hasRepetition(text: string): boolean {
  const body = text.replace(/\s/g, "");
  for (let start = 0; start + REPEAT_MIN_LENGTH <= body.length; start++) {
    const piece = body.slice(start, start + REPEAT_MIN_LENGTH);
    if (body.indexOf(piece, start + REPEAT_MIN_LENGTH) >= 0) return true;
  }
  return false;
}

/**
 * 指摘の当たっている先が、まるごと台詞かどうか。
 *
 * **台詞の中の繰り返しは、文章の癖ではなく人物の話し方である。**
 * 作者の10作品で測ったところ（2026-08-17）、`同語反復` として挙がった
 * ものの多くが台詞だった。
 *
 * - 「あんた、クォーターやろ？　なんゆうてまんのや？」→ **関西弁**
 * - 「わた、く、しは、で　んかを、あいして　い ます……」→ **わざと崩した喋り**
 * - 「商人は帝国を打倒したりせぇへん。……商人は商人らしく」→ **強調の反復**
 *
 * どれも直したら人物が壊れる。地の文の重複とは別物なので、ここで切る。
 *
 * 地の文が少しでも混じっていれば台詞だけの指摘ではないので、通す。
 * 「ある者は……ある者は」のような**地の文の対句は作者に見せる**
 * （直すかどうかは作者が決めることで、機械が決めることではない）。
 */
export function isDialogueOnly(text: string): boolean {
  // 台詞を取り除いた残りに、意味のある文字が残るか
  const outside = withoutDialogue(text)
    // 閉じ括弧が先に来る形（台詞の途中を抜き出した場合）も落とす
    .replace(/^[^「『]*[」』]/u, "")
    .replace(/[\s　、。！？…―ー）\)]/gu, "");
  return outside.length === 0 && /[「『]/u.test(text);
}

/**
 * 説明が、禁じた観点を語っていないか。
 *
 * **実データで、語彙や文体の指摘が許した札を着て入ってきた**
 * （「『なんか』が口語的」に`係り受け`の札、「表現が文脈に合わない」に
 * `同語反復`の札）。**札だけ見ていると素通りする。**
 *
 * 矛盾検知で「矛盾していません」を弾いたのと同じ形の防ぎ方である。
 */
const FORBIDDEN_EXPLANATION =
  /(口語|文語|語彙|言い回しが|表現が|語感|リズム|テンポ|文体|描写|余韻|唐突|不自然|物足りな|くどい印象|やや古|硬い|柔らか)/;

/**
 * その札に限って許す語。
 *
 * 語尾単調はリズムの指摘**そのもの**なので、「リズムが単調」と説明されるのが
 * 自然である。漢字ひらきも「硬い・古い表記」と説明されうる。全部の札に
 * 開けると6.8.9以前（文体干渉が素通り）へ戻るので、**観点がその語を
 * 意味している札にだけ**穴を開ける（1.5。実モデルでの測定はこれから）。
 */
const ALLOWED_BY_REASON: Partial<Record<string, RegExp>> = {
  語尾単調: /(リズム|テンポ)/gu,
  漢字ひらき: /(やや古|硬い)/gu,
  // 視点のずれは「唐突に」「不自然に」移るもので、正しい指摘の説明に普通に
  // 出る（2026-09-24 の縛りの洗い出し）。**「描写」は開けない**——実測
  // （2026-09-25、gemma4:e4b）で「『俺』の語りなのに、自分の心理描写が長い」
  // という文体の話が視点の札で来た
  視点: /(唐突|不自然)/gu,
};

/**
 * 視点の札に限って、さらに落とす語（1.10）。
 *
 * 視点は「誰の心が書かれているか」の話で、**長さ・語調・流れの話ではない。**
 * 実測（2026-09-25、gemma4:e4b）で、語り手自身の独白に「自己分析的な文章が
 * 続き、地の文のトーンが不安定」「心理描写が長いため、少し流れが止まります」
 * が視点の札で来た。どちらも文体の話で、指示例の「〜の語りなのに」の形だけを
 * 真似ている。
 */
const VIEWPOINT_FORBIDDEN = /(トーン|流れが|長い|長く|語調)/u;

/**
 * 「視点」の説明が、指示の文を写しただけか（1.10）。
 *
 * **写した答えは、誰の語りに誰の心が入ったかを言っていない。** 作者は
 * どこを見ればよいか分からない。
 *
 * **語尾だけ変えた写しも写しである**（「言い切っている」→「言い切っています」）。
 * 空白と句読点を落とし、説明を6字ずつの窓に切って、**7割以上の窓が指示か
 * 例の中にあれば**写しとみる。本文の名前（「蓬田さんの内心」）を挙げた説明は、
 * その窓が指示に無いので残る。**短すぎる説明は比べない**——「視点」の二字は
 * 指示にも正しい説明にも出る。
 */
const GUIDE_ECHO_MIN_CHARS = 8;
const GUIDE_ECHO_WINDOW = 6;
const GUIDE_ECHO_SHARE = 0.7;

export function echoesViewpointGuide(explanation: string): boolean {
  const target = Array.from(compactForEcho(explanation));
  if (target.length < GUIDE_ECHO_MIN_CHARS) return false;
  const sources = [
    compactForEcho(PROOFREAD_VIEWPOINT_GUIDE),
    compactForEcho(PROOFREAD_VIEWPOINT_EXAMPLE),
  ];
  let windows = 0;
  let copied = 0;
  for (let start = 0; start + GUIDE_ECHO_WINDOW <= target.length; start++) {
    const piece = target.slice(start, start + GUIDE_ECHO_WINDOW).join("");
    windows++;
    if (sources.some((source) => source.includes(piece))) copied++;
  }
  return windows > 0 && copied / windows >= GUIDE_ECHO_SHARE;
}

function compactForEcho(text: string): string {
  return text.replace(/[\s　、。，．・「」『』（）()*"]/gu, "");
}

/**
 * 札の付け替え（1.10）。**視点の話を、ほかの札に押し込んで返してくる。**
 *
 * 2026-09-24 の測定で、AIは「一人称の『俺』の視点の中に、突然蓬田さんの内心が
 * 混ざり、視点が揺らぎます」を「係り受け」の札で返した。受け皿が無かった
 * からで、1.10 で札を足しても小さいモデルは古い札を選び続けることがある。
 * そのままにすると、長文・同語反復の検算（数で確かめる）が本物の指摘を落とす。
 *
 * **説明が視点の話をしているなら、視点の札へ付け替える。** 付け替えると
 * 修正案は必ず空になる（視点は直し方を作者が決める札）ので、原稿の側へ
 * 危険は増えない。漢字ひらき・語尾単調は、説明に「語り手」が出ても
 * その札の話なので触らない。
 */
const VIEWPOINT_TALK = /(視点|語り手)/u;

function relabelViewpoint(
  reason: ProofreadReason | undefined,
  explanation: string
): ProofreadReason | undefined {
  if (!reason) return reason;
  if (reason === "漢字ひらき" || reason === "語尾単調" || reason === "視点") {
    return reason;
  }
  return VIEWPOINT_TALK.test(explanation) ? "視点" : reason;
}

/**
 * 視点の札の説明の後ろに添える断り（1.10 から決まり文句にはあった。1.11 で
 * AIの説明にも、語り手の名前のよじれの説明にも、いつも添えるようにした）。
 *
 * **わざと視点を移す書き方がある。** 誤りと言い切らない。
 */
export const VIEWPOINT_INTENT_NOTE = "（わざとなら、このままで構いません）";

/**
 * 視点の札を出してよい場面か——**その場面の地の文が一人称で語られているか**
 * （1.11、2026-09-25 の2回目）。
 *
 * 作者の作品で測ると、三人称の7話で通った視点は e4b 2件・26b 4件、すべて誤り
 * だった（推し量り・丸括弧の心の声・語り手が自分の知らないことを言う形）。
 * 代名詞の無い一人称の話でも 26b が7件、すべて語り手自身の心の声だった。
 * 三人称の語りでは「語り手が知り得ない心」の線がそもそも引けない
 * （語り手はどの心にも入れる）ので、**当たりを出せる見込みが薄い。**
 * 一人称の場面に限る。区切り（`sceneBreaks.ts`）と話の境で場面を割り、
 * 地の文の一人称がこれだけ出ていて、その一人称が6割を占める場面だけ見る
 */
const VIEWPOINT_SCENE_MIN_FIRST_PERSON = 2;

/**
 * 作品全体で決まった語り手（`detectNarrator`。設計書6.10.6／6.9.2 の A と同じ判定）。
 *
 * **代名詞の無い一人称の場面を拾うために渡す**（2026-10-10）。上の関門だけだと、
 * 地の文に「俺」が1回も出ない話（未亡人13話）では、仕込んだ本物のよじれ（B・C）を
 * 26b が2回とも挙げたのに、4件とも `not_first_person_scene` で落ちた。
 * 作品全体で「俺」の語り手が決まっているなら、一人称の語が0回の場面も
 * その語り手の場面と見なす（`isPronounlessNarratorScene`）。
 * 作り方は `narratorNameSlip.ts` の `viewpointNarratorsOf`。
 */
export interface ViewpointNarrator {
  /** 語り手の一人称（「俺」） */
  firstPerson: string;
  /** 地の文で探す語り手の名前の形（`narratorNameForms`。長いものから） */
  nameForms: readonly string[];
  /**
   * 話ごとの語り手（作者の「地の文の語り手」の印のある作品だけ。設計書6.5.9）。
   * あれば上の2つより先にこれを引く。決まらない話は null
   */
  forChapters?: (chapters: readonly number[]) => ViewpointNarrator | null;
}

/**
 * 一人称の語が0回の場面で、語り手の名前が地の文の主語（名前＋は／が／も）に
 * これだけ立っていたら、**三人称の語り**と見て視点の札を出さない。
 *
 * 1回は許す——それは人称のよじれ（A。「俺は」を「相沢は」と書いた所）の
 * 候補で、場面そのものは一人称である。2回以上なら、語り手を外から名前で
 * 書いている場面（6.9.2 の A の2番と同じ考え方）。
 */
const PRONOUNLESS_SCENE_MAX_NAME_SUBJECTS = 1;

/**
 * 語り手の推し量り。**言い切っていない**ので、知り得ない心を書いたことにならない。
 *
 * 「〜だろうと思い」の「だろう」は、**人物の考えの中身**である（仕込み C の
 * 「千夏は…忘れるだろうと思い、胸が温かくなった」は本物の視点のずれ）。
 * だから「だろう」の後ろに「と」が続くものは推し量りと見ない。
 * 「何歳なのかは知らないが」のように、語り手が知らないと断っている形も同じ
 */
const NARRATOR_GUESS =
  /(のか[、。，]|だろうか|らしい|らしく|ようだ|ようで|ように見え|ように思え|みたいだ|みたいに|そうだった|そうだ[。、]|かもしれ|に違いな|はずだ|気がし|だろう(?!と)|でしょう(?!と)|か(は|も)?(知ら|分から|わから|判ら)ない)/u;
/**
 * 語り手に**見える・聞こえる様子**を書いている文（推敲の比べ、2026-09-26）。
 *
 * Kimi-K2.6 が「怒りに満ちた表情で牙を剥きだした」「さっきまでの照れた反応とは
 * 違って、ちょっと怒気がこもっている」「今は般若もかくやという顔をしている」を
 * 視点の札で挙げた。心の語（怒り・照れ）が入っていても、それは顔つき・反応・
 * 声の調子として語り手の目と耳に届いたもので、知り得ない心ではない。
 * **「声」だけは入れない**——「声には出さなかったが、本当は怖かった」は本物の
 * 視点のずれで、「声」の一字で落とすと見逃す。
 */
const OBSERVABLE =
  /(表情|顔つき|顔色|顔を|顔で|顔に|顔が|目つき|眼差し|まなざし|口調|声色|声音|怒気|様子|反応|態度|仕草|素振り|笑顔|笑み)/u;
/** 説明の側が「推測している」と言っているもの（e4b が「無意識なのか」をこう説明した） */
const EXPLANATION_GUESS = /(推測|推し量|推量|推察)/u;

/** 一人称の語（説明の「「俺」の心の声」を見分けるため） */
const FIRST_PERSON_WORDS =
  "俺|僕|私|わたし|あたし|わたくし|ぼく|おれ|うち|わし|儂|自分|拙者|小生|余|我|吾輩|わい|あたい";
/**
 * 説明が、**語り手自身の**心・考え・地の文の説明を指しているか。
 *
 * 26b は代名詞の無い一人称の話で、「「俺」の心の声が、地の文に直接入り込んでいます」
 * 「「俺」の視点の中に、一般的な知識の解説が…」を視点として7件挙げた。
 * 語り手が自分の心を書くのは一人称の語りそのものである。
 * 一人称の言い方の揺れ（「俺」の語りに「僕ら」）も視点の札では出さない
 * ——視点は「誰の心が書かれているか」の札に絞った（1.11）
 */
const NARRATOR_OWN_MIND = new RegExp(
  `(「(?:${FIRST_PERSON_WORDS})」|(?<!\\p{Script=Han})(?:${FIRST_PERSON_WORDS}))(自身)?の(心の声|思考|独白|内面|考え|心情|心理|感情|気持ち|思い|本音|推測|判断|感想|内心)` +
    "|(語り手|自分)(自身)?の(心|思考|独白|内面|考え|感情|心理|気持ち|思い)" +
    // 「語り手の評価です」「語り手の主観的な感想」——説明そのものが語り手の考えだと
    // 言っている（2026-10-10、代名詞の無い場面の測定で 26b）。「自分の評価」は
    // 他人が自分の評価を気にする話にも使うので、語り手だけに限る
    "|語り手(自身)?の(評価|主観|感想|判断|見立て|認識)" +
    // 「兵士の視点の中に、兵士自身の…」——視点人物が自分の心を書いている
    "|(?<who>[^\\s、。「」『』]{1,10})の(視点|語り)[^、。]{0,6}、\\k<who>自身の" +
    "|独白|一般的な|一般論|客観的|知識|解説|説明的|状況を説明|状況の説明" +
    "|という一人称|一人称が|一人称の(揺れ|混在|ぶれ|不統一)",
  "u"
);
/**
 * 心（気持ち・感覚）の話をしているか。札の定義（知り得ない他人の心・体の感覚）に
 * 当たる語。**説明か原文のどちらか**にあればよい——AIは説明で本文の語を
 * 引くだけのことがある（「蓬田さんの『気に入っていた』が言い切られています」）
 */
const OTHER_MIND =
  /(心|気持ち|感情|思い|思っ|考え|感覚|内面|本音|本心|胸|感じ|気づ|気付|気に入|怖|恐|嬉|喜|悲|寂|さびし|怒|苛立|痛|意図|つもり|信じ|願|望|疎|好|嫌|憎|愛)/u;
/** 説明が、段落の途中の視点の移りを指しているか */
const VIEWPOINT_SHIFT = /(視点|目線|語り)[^。]{0,15}(移|替|変わ|切り?替|揺|ずれ)/u;

/**
 * 説明が「三人称の語りに一人称が出ている」と言っているか（設計書6.9.3 の E）。
 * 26b の実際の説明：「三人称の海斗の視点の中に、一人称の「俺」が現れています」
 * 「三人称一元なのに、海斗の視点から「僕」という一人称が混じっています」
 */
const PERSON_SWITCH_CLAIM =
  /三人称[^。]{0,24}一人称|一人称[^。]{0,12}(現れ|混|紛れ|入り込|出て|使われ)/u;
/**
 * 地の文の主語に立った一人称（E の手がかり）。「自分」は三人称の地の文でも人物を
 * 指すので入れない。「うち」「余」「我」も別の語の一部になるので入れない
 */
const NARRATION_FIRST_PERSON_SUBJECT =
  /(?<![\p{Script=Han}\p{Script=Katakana}])(俺|僕|私|わたし|あたし|ぼく|おれ|オレ|ボク|ワタシ|儂|わし|拙者)(は|が|も)/u;
/** 人物の考えだと示す語。同じ文にあれば、地の文の語りではなく括弧の無い心の声 */
const INNER_THOUGHT_CUE = /と思|とつぶや|と呟|心の中|胸の内|と考え|と念じ|内心/u;
/**
 * 三人称の場面と見る上限：場面の地の文の一人称（「自分」を除く）がこの数まで。
 * 仕込み自身が一人称を1つ足すので、0ではなく少しだけ許す
 */
const THIRD_SCENE_MAX_FIRST_PERSON = 2;

/**
 * 三人称の場面の地の文に、一人称の主語が出ている指摘か（E。2026-11-21）。
 *
 * **コードで数えるだけでは拾えない**（作者の作品で、一人称の語をあまり書かない
 * 一人称の場面を35件とも取り違えた。設計書6.9.3）。AI が「三人称の中に一人称」と
 * 挙げたものを、本文の形で確かめて通す。確かめるのは：
 *
 * - 作品全体で一人称の語り手が決まっていない（決まっていれば A・D の受け持ち）
 * - 原文の地の文（台詞・丸括弧の外）に「一人称＋は／が／も」がある
 * - その文に心の声の手がかり（と思・心の中 など）が無く、「？！」で終わらない
 * - 場面の地の文の一人称が少ない（一人称の場面での別の一人称＝D を通さない）
 */
function isThirdPersonSlip(input: {
  chunk: Chunk;
  chunkLines: readonly string[];
  lineIndex: number;
  line: string;
  at: number;
  original: string;
  explanation: string;
  narrator: ViewpointNarrator | null;
}): boolean {
  const { chunk, chunkLines, lineIndex, line, at, original, explanation, narrator } = input;
  if (narrator) return false;
  if (!PERSON_SWITCH_CLAIM.test(explanation)) return false;
  if (/^[\s　]*[（(]/u.test(original) || insideRoundBrackets(line, at)) return false;
  const narration = maskQuoted(original, " ").replace(/（[^）]*）|\([^)]*\)/gu, " ");
  if (!NARRATION_FIRST_PERSON_SUBJECT.test(narration)) return false;
  const sentence = sentenceAround(line, at, original.length).trim();
  if (INNER_THOUGHT_CUE.test(sentence) || /[？！?!]$/u.test(sentence)) return false;
  const scene = sceneTextAt(chunk, chunkLines, lineIndex);
  if (scene === undefined) return false;
  let firstPersons = 0;
  // 丸括弧の心の声は語りではないので数えない（台詞は数える関数が落とす）
  const sceneNarration = scene.replace(/（[^）\n]*）|\([^)\n]*\)/gu, " ");
  for (const [word, hits] of countNarrationFirstPersons(sceneNarration)) {
    if (word !== "自分") firstPersons += hits;
  }
  return firstPersons <= THIRD_SCENE_MAX_FIRST_PERSON;
}

/** その行の話の語り手（`ViewpointNarrator.forChapters`。無ければ作品の語り手のまま） */
function narratorAtLine(
  chunk: Chunk,
  lineIndex: number,
  narrator: ViewpointNarrator | null
): ViewpointNarrator | null {
  if (!narrator?.forChapters) return narrator;
  // まとめたチャンクでは、その行より前に始まる最後の話
  const segment = segmentsOf(chunk)
    .filter((entry) => countNewlines(chunk.text, entry.start) <= lineIndex)
    .at(-1);
  return narrator.forChapters(segment ? chunkChapters(segment) : []);
}

/** その行を含む場面の本文（話の境でも割る。`firstPersonSceneKind` と同じ割り方） */
function sceneTextAt(
  chunk: Chunk,
  chunkLines: readonly string[],
  lineIndex: number
): string | undefined {
  const segmentStarts = segmentsOf(chunk).map((segment) =>
    countNewlines(chunk.text, segment.start)
  );
  const scene = sceneRanges(chunkLines, segmentStarts).find(
    (range) => lineIndex >= range.start && lineIndex < range.end
  );
  return scene ? chunkLines.slice(scene.start, scene.end).join("\n") : undefined;
}

/**
 * 視点の指摘を落とす理由（1.11）。落とさないなら `undefined`。
 *
 * **コードで確かめられるものはコードで落とす**（プロンプトでも絞るが、
 * 小さいモデルは守らない）。見る順は、本文から決まるもの（場面・括弧・
 * 推し量り）→ 説明の中身。
 */
function viewpointRejection(
  chunk: Chunk,
  chunkLines: readonly string[],
  lineIndex: number,
  original: string,
  explanation: string,
  workNarrator: ViewpointNarrator | null
): RejectedProofreadIssue["reason"] | undefined {
  const found = lineHolding(chunkLines, lineIndex, original);
  const narrator = narratorAtLine(chunk, found?.index ?? lineIndex, workNarrator);
  const line = found ? chunkLines[found.index] : original;
  const at = found ? found.at : 0;
  // 人称そのものの入れ替わり（E）は、一人称の場面の関門と心の語の関門の前に見る
  // ——三人称の場面の話で、心の話でもないので、後ろの関門では必ず落ちる
  if (
    isThirdPersonSlip({
      chunk,
      chunkLines,
      lineIndex: found?.index ?? lineIndex,
      line,
      at,
      original,
      explanation,
      narrator,
    })
  ) {
    return undefined;
  }
  const scene = firstPersonSceneKind(
    chunk,
    chunkLines,
    found?.index ?? lineIndex,
    narrator
  );
  if (!scene) return "not_first_person_scene";
  if (
    /^[\s　]*[（(]/u.test(original) ||
    insideRoundBrackets(line, at) ||
    /括弧/u.test(explanation)
  ) {
    return "inner_voice";
  }
  const sentence = sentenceAround(line, at, found ? original.length : line.length);
  if (NARRATOR_GUESS.test(sentence) || EXPLANATION_GUESS.test(explanation)) {
    return "narrator_guess";
  }
  if (OBSERVABLE.test(sentence)) return "observable";
  if (NARRATOR_OWN_MIND.test(explanation)) return "narrator_own_mind";
  // 説明が空・札の名前だけなら、誰の心の話かを確かめられない（原文だけでは決めない）
  if (
    !explanation ||
    explanation === "視点" ||
    isPlaceholderText(explanation) ||
    (!OTHER_MIND.test(explanation) &&
      !OTHER_MIND.test(original) &&
      !VIEWPOINT_SHIFT.test(explanation))
  ) {
    return "no_other_mind";
  }
  if (scene === "pronounless" && narrator) {
    // **代名詞の無い場面では、心の語を本文の側に求める**（2026-10-10）。
    // 一人称の語で「これは語り手の場面だ」と確かめられないぶん、AIの言い換えだけを
    // 頼りにしない。26b が「少年が腰を抜かしてへたり込む」（見える動作）を
    // 「殺気を感じて腰を抜かす」と言い換えて挙げ、説明の「感じ」で上を抜けた。
    // 見るのは**原文を含む文**（段落ではない）。段落で見ると、同じ段落の別の文の
    // 「オークが怒りの声をあげ」（見える声）の「怒」で通ってしまった（2026-10-10 の測定）
    if (!OTHER_MIND.test(sentence)) return "no_other_mind";
    if (!namedOtherIsSubject(line, explanation, narrator)) return "no_named_other";
  }
  return undefined;
}

/**
 * 段落（行）の地の文で主語に立つ名前（名前＋敬称？＋は／が／も）。
 * 片仮名2字以上か、漢字1〜6字の並びを名前の候補と見る（平仮名の名前は拾わない
 * ——拾えないときは落とす側へ倒れる）。
 */
const LINE_SUBJECT =
  /(?:(?<![\p{Script=Katakana}ー])([\p{Script=Katakana}ー]{2,})|(?<!\p{Script=Han})(\p{Script=Han}{1,6}))(?:さん|くん|さま|ちゃん)?(?:は|が|も)/gu;
/** 漢字の敬称。漢字の並びに続けて書かれるので、名前の候補から外して比べる */
const KANJI_HONORIFIC = /(君|様|殿)$/u;

/**
 * 代名詞の無い場面で、説明が名指しした人物が、原文の段落（行）の地の文で
 * 主語に立っているか（2026-10-10）。
 *
 * 一人称の語が0回の場面は、主語の無い文がすべて語り手のことである。
 * 関門を緩めたあと 26b が「特大のファイアボールが…飛ぶ。弱めと指示した
 * つもりだったんだけど、ある意味予想通りだ。」（語り手自身の考え）を
 * 「エルシーの…評価が混ざっています」として挙げ、「つもり」が心の語に当たって
 * `no_other_mind` を抜けた。**名指しされた人物が段落の主語に一度も立って
 * いなければ、その人物の心を書いた文ではない**として落とす。
 *
 * 見るのは**段落**（文ではない）——C は「段落の途中で」視点が移る形で、
 * 「エルシーさんは杖を握り直した。きっと…と思い、胸が弾んだ。」の2文目には主語が無い。
 * 一人称の語が数えられる場面（`scene === "pronoun"`）では見ない（今までどおり）。
 */
function namedOtherIsSubject(
  line: string,
  explanation: string,
  narrator: ViewpointNarrator
): boolean {
  // **説明の「」の中は見ない。** 説明が原文を「」で引くと、段落の主語の候補
  // （「火力も」の「火力」）がそこにだけ現れて、名指ししたことになってしまう
  // （26b、「「最悪エルシーさんの火力もある」は、…語り手の評価です」）
  const named = removeQuoted(explanation);
  for (const matched of maskQuoted(line, " ").matchAll(LINE_SUBJECT)) {
    const name = matched[1] ?? matched[2] ?? "";
    const bare = name.replace(KANJI_HONORIFIC, "");
    if (!bare || narrator.nameForms.includes(bare)) continue;
    if (named.includes(bare)) return true;
  }
  return false;
}

/**
 * 原文がどの行のどこにあるか。改行をまたぐ原文は見つからない（`undefined`）。
 *
 * **行は `lineHoldingQuote` で選ぶ**（2026-10-10）。以前は「申告の行 → 最初に
 * 見つかった行」の順で探していたので、同じ原文が2か所あると、申告から遠い
 * ほう（別の場面・台詞の中）で視点や台詞の検査をすることがあった。
 * 受け入れの行と同じ決め方（申告に最も近い行、同じ距離なら前）に揃える。
 * 呼び出し側はすでに直した行を渡すので、ふつうはその行がそのまま返る。
 *
 * 行の中の位置は生の `indexOf` で取る（括弧の内側か・どの文か を見るため）。
 * 空白の違いだけで一致した行では位置が取れないので `undefined`——今までも
 * 生の一致が無ければ見つからない扱いだった
 */
function lineHolding(
  chunkLines: readonly string[],
  lineIndex: number,
  original: string
): { index: number; at: number } | undefined {
  const index = lineHoldingQuote(chunkLines.join("\n"), original, lineIndex, 0);
  const at = chunkLines[index]?.indexOf(original) ?? -1;
  return at >= 0 ? { index, at } : undefined;
}

/**
 * 写した範囲が、本文の行の中で**台詞の「」の内側**にあるか（推敲の比べ、2026-09-26）。
 *
 * AIは台詞の中身を括弧を付けずに写してくる（「おとなしいのに、何でみんな
 * 警戒してるの？」）。`isDialogueOnly` は原文だけを見るので、これを地の文と取る。
 * **見るのは「」だけ**——『』は地の文で題や名前を括るのにも使う（『死の谷』）。
 */
function liesInDialogue(
  chunkLines: readonly string[],
  lineIndex: number,
  original: string
): boolean {
  const found = lineHolding(chunkLines, lineIndex, original);
  if (!found) return false;
  const text = chunkLines[found.index];
  const end = found.at + original.length;
  return quotedSpans(text).some(
    (span) => text[span.start] === "「" && span.start < found.at && end <= span.end
  );
}

/**
 * その行を含む場面（区切りと話の境で割る）の地の文が、一人称で語られているか。
 * 一人称の語で数えられた場面は "pronoun"、語り手の場面と見なした代名詞の無い
 * 場面は "pronounless"（後ろで名指しの人物を確かめる）、どちらでもなければ null。
 *
 * 作品の語り手が決まっていれば、一人称の語が0回の場面も語り手の場面と
 * 見なす（`isPronounlessNarratorScene`、2026-10-10）
 */
function firstPersonSceneKind(
  chunk: Chunk,
  chunkLines: readonly string[],
  lineIndex: number,
  narrator: ViewpointNarrator | null
): "pronoun" | "pronounless" | null {
  // まとめたチャンクでは、話の境でも場面を割る（別の話の一人称を数えない）
  const text = sceneTextAt(chunk, chunkLines, lineIndex);
  if (text === undefined) return null;
  if (narrationFirstPersonOf(text, VIEWPOINT_SCENE_MIN_FIRST_PERSON) !== null) {
    return "pronoun";
  }
  return narrator !== null && isPronounlessNarratorScene(text, narrator)
    ? "pronounless"
    : null;
}

/**
 * 地の文に一人称の語が1つも無い場面を、作品の語り手の一人称の場面と見なせるか
 * （2026-10-10。`ViewpointNarrator` の説明）。
 *
 * 見なさないのは、**別の人称がはっきり出ている場面**だけ（6.9.2 の A の2番に合わせる）。
 *
 * - **一人称の語が1つでもあれば、ここでは見ない**（上の関門の判定に任せる）。
 *   別の人物の一人称（多視点の作品の、千夏の「私」の章）が出る場面を拾わないため。
 *   語り手の一人称が1回だけの場面も今までどおり——1回では決めない
 *   （三人称の場面の地の文にも、心の声の「俺」が1つ混じることはある）
 * - **語り手の名前が地の文の主語に2回以上立つ場面**は、語り手を外から名前で
 *   書いている三人称の語りなので見ない（`PRONOUNLESS_SCENE_MAX_NAME_SUBJECTS`）
 *
 * 語り手自身の心の声を「視点」で挙げた誤検出（1.11 でこの関門を入れた理由。
 * 26b で7件）は、ここでは止めない。後ろの守り（`observable`・`narrator_own_mind`・
 * `no_other_mind` など）が受け持つ。
 */
function isPronounlessNarratorScene(
  text: string,
  narrator: ViewpointNarrator
): boolean {
  if (countNarrationFirstPersons(text).size > 0) return false;
  if (narrator.nameForms.length === 0) return true;
  const pattern = narratorNameSubjectPattern(narrator.nameForms);
  let subjects = 0;
  // 台詞（「」『』）の中の名前は、ほかの人物が呼んでいるだけなので数えない
  for (const line of maskQuoted(text, "　").split("\n")) {
    // 見出しは地の文ではない
    if (/^\s*#/u.test(line)) continue;
    for (const _ of line.matchAll(pattern)) subjects += 1;
  }
  return subjects <= PRONOUNLESS_SCENE_MAX_NAME_SUBJECTS;
}

/** 行の `at` の位置が丸括弧の中か */
function insideRoundBrackets(line: string, at: number): boolean {
  let depth = 0;
  for (let index = 0; index < at; index++) {
    const char = line[index];
    if (char === "（" || char === "(") depth++;
    else if ((char === "）" || char === ")") && depth > 0) depth--;
  }
  return depth > 0;
}

/**
 * 原文を含む一文（台詞は伏せる）。**原文は短い範囲**（5〜30字）なので、
 * 推し量りの語は原文の外（同じ文の前半）にあることが多い
 * （「無意識なのか、顔の古傷をなでている。」の原文が「顔の古傷をなでている。」）
 */
function sentenceAround(line: string, at: number, length: number): string {
  const masked = maskQuoted(line, " ");
  const isEnd = (char: string | undefined): boolean =>
    char !== undefined && /[。！？!?]/u.test(char);
  let start = at;
  while (start > 0 && !isEnd(masked[start - 1])) start--;
  let end = Math.min(masked.length, at + length);
  while (end < masked.length && !isEnd(masked[end - 1])) end++;
  return masked.slice(start, end);
}

/** 視点の説明に「わざとなら」の断りを添える（すでに断っていれば重ねない） */
function withIntentNote(explanation: string): string {
  if (!explanation || /わざと/u.test(explanation)) return explanation;
  return `${explanation}${VIEWPOINT_INTENT_NOTE}`;
}

export function mentionsForbiddenAspect(
  explanation: string,
  reason?: string
): boolean {
  const allowed = reason ? ALLOWED_BY_REASON[reason] : undefined;
  const target = allowed ? explanation.replace(allowed, "") : explanation;
  if (reason === "視点" && VIEWPOINT_FORBIDDEN.test(explanation)) return true;
  return FORBIDDEN_EXPLANATION.test(target);
}

/**
 * 漢字ひらきの説明へ、常用漢字表との照合結果を参考として添える
 * （作者の指定、2026-08-28）。
 *
 * **判定はAIにさせない。** 表を正確に覚えていないので、注記が当てに
 * ならなくなる。コードで照合し、表に無い字だけを挙げる。
 * **注記は参考であって指示ではない**——ひらくかどうかは作者の判断が優先
 * （その一文は種類の決まり文句 `explainProofreadReason` 側に置く）。
 */
export function withNonJouyouNote(
  explanation: string,
  original: string
): string {
  const outside = nonJouyouKanjiIn(original);
  if (outside.length === 0) return explanation;
  const listed = outside.map((char) => `「${char}」`).join("");
  return (
    `${explanation}（参考：${listed}は常用漢字表` +
    "（平成22年内閣告示第2号）に無い字です）"
  );
}

/**
 * 漢字ひらきの指摘が、**ひらく字の無い所を指している**か（推敲の比べ、2026-09-26）。
 *
 * さくらの gemma-4-31B-it は説明を「「事」が形式名詞として使われています」と
 * 使い回し、「事」の無い文にも同じ札を貼った。Kimi-K2.6 も「「暫く」は副詞で…」を
 * 「暫く」の無い文に貼った。修正案が空だと、作者には**どこの何をひらくのか分からない**。
 *
 * 1. 原文に漢字が1字も無ければ、ひらくものが無い
 * 2. 説明が「」『』で漢字を含む語を挙げていて、**そのどれも原文に無い**なら、
 *    別の所の話である。読みの添え書き（「所謂（いわゆる）」）と「〜」は除いて比べる
 *
 * 説明が語を挙げていなければ決めない（落とさない）。
 */
function pointsAtNoKanji(original: string, explanation: string): boolean {
  const han = /\p{Script=Han}/u;
  if (!han.test(original)) return true;
  const named = Array.from(explanation.matchAll(/[「『]([^」』]+)[」』]/gu), (m) =>
    m[1]
      .replace(/[（(][^）)]*[）)]/gu, "")
      .replace(/[〜～]/gu, "")
      .trim()
  ).filter((word) => han.test(word));
  if (named.length === 0) return false;
  return named.every((word) => !original.includes(word));
}

/**
 * 形式名詞として使われる字と、ひらいた形（作者の裁定、2026-09-26 午後）。
 *
 * 裁定が名指ししたのは「事→こと」で、同じ種類（前の語を受けて名詞の働きを
 * するだけの字）に限って並べた。「様（よう）」「内（うち）」「程（ほど）」は
 * 中身のある名詞（王様・家の内）としても前の語を受けるので、形だけでは
 * 見分けられず、入れていない。
 */
const FORMAL_NOUN_READINGS: Readonly<Record<string, readonly string[]>> = {
  事: ["こと"],
  時: ["とき"],
  物: ["もの"],
  所: ["ところ"],
  訳: ["わけ"],
  為: ["ため"],
  筈: ["はず"],
};

/**
 * 漢字ひらきの指摘が、**形式名詞をひらくだけ**のものか（作者の裁定、2026-09-26 午後）。
 *
 * 推敲では出さない。頼み方で止めても小さいモデルは守らないので、検算で落とす。
 *
 * **形式名詞の使い方か**は、前後の字で見る——前がかな（言う事・その時・彼の事）で、
 * 前後に漢字が続かない（事件・時計・物語・所謂・台所は熟語の一字）。
 * 原文は短い範囲で写るので、端の字は行の中の前後を見る。
 *
 * - 修正案があれば、**ひらいた漢字がすべて形式名詞の字**で、その読みが
 *   修正案にあるときだけ落とす。「出来る事」→「できること」のように別の語も
 *   一緒にひらく案は、そちらのひらきが正しいので残す
 * - 修正案が空なら、説明が「」で挙げた漢字の語がすべて形式名詞の字で、
 *   原文にその使い方があるときだけ落とす（語を挙げずに「形式名詞」と書いた説明も同じ）
 *
 * **知っていて落とす取りこぼし**：「食べ物」のように、かなに続く字で終わる
 * 複合語の「物」も形式名詞と同じ形に見える。ひらくかどうかは揃え方の話である
 * ことに変わりはないので、落としてよい側に倒した。
 */
export function opensFormalNoun(
  original: string,
  suggestion: string,
  explanation: string,
  lineText = ""
): boolean {
  const han = /[\p{Script=Han}々]/u;
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
  const offset = lineText.indexOf(original);
  const charAt = (index: number): string | undefined => {
    if (index >= 0 && index < original.length) return original[index];
    if (offset < 0) return undefined;
    return lineText[offset + index];
  };
  // 原文の中で、形式名詞として使われている字
  const formalChars = new Set<string>();
  for (let index = 0; index < original.length; index++) {
    const char = original[index];
    if (!(char in FORMAL_NOUN_READINGS)) continue;
    const before = charAt(index - 1);
    const after = charAt(index + 1);
    if (before === undefined || !kana.test(before)) continue;
    if (after !== undefined && han.test(after)) continue;
    formalChars.add(char);
  }
  if (formalChars.size === 0) return false;

  const count = (text: string, char: string): number =>
    Array.from(text).filter((c) => c === char).length;

  if (suggestion && !isPlaceholderText(suggestion, true)) {
    // ひらいた（修正案で数が減った）漢字
    const opened = new Set(
      Array.from(original).filter(
        (char) => han.test(char) && count(suggestion, char) < count(original, char)
      )
    );
    if (opened.size === 0) return false;
    return Array.from(opened).every(
      (char) =>
        formalChars.has(char) &&
        FORMAL_NOUN_READINGS[char].some((reading) => suggestion.includes(reading))
    );
  }

  const named = Array.from(explanation.matchAll(/[「『]([^」』]+)[」』]/gu), (m) =>
    m[1].replace(/[（(][^）)]*[）)]/gu, "").replace(/[〜～]/gu, "")
  )
    .map((word) => Array.from(word).filter((char) => han.test(char)))
    .filter((chars) => chars.length > 0);
  if (named.length === 0) return /形式名詞/u.test(explanation);
  return named.every((chars) => chars.every((char) => formalChars.has(char)));
}

export function parseProofreadResult(
  text: string
): { issues: unknown[] } | null {
  const attempts = [
    text,
    text.replace(/^[\s\S]*?```(?:json)?\s*/i, "").replace(/```[\s\S]*$/, ""),
    extractBraces(text),
  ];

  for (const candidate of attempts) {
    if (!candidate) continue;
    try {
      const parsed: unknown = JSON.parse(candidate.trim());
      if (isRecord(parsed) && Array.isArray(parsed.issues)) {
        return { issues: parsed.issues };
      }
    } catch {
      // 次の候補を試す
    }
  }
  return null;
}

export function validateProofreadIssues(
  raw: unknown,
  chunk: Chunk,
  /**
   * 作者が「直さない」と決めた語（`設定/keep_words.json`）。
   *
   * **推敲は原文まるごとを置き換える**ので、守る語が原文に含まれていたら
   * その指摘ごと出さない。言い換えれば必ず巻き込むためである。
   */
  keepWords: KeepWord[] = [],
  /**
   * 作品の語り手（`viewpointNarratorsOf`。作者の印のある話は話ごと）。決まらない作品・
   * 人物の資料が読めない作品では渡さない（今までどおり、一人称の語が
   * 数えられる場面でしか視点の札を出さない）
   */
  narrator: ViewpointNarrator | null = null,
  /**
   * 作品が文語調か。**文体メモと同じ判定**（`collectWorkStyle` の `archaic`）を
   * 作品全体の本文で取って渡す。チャンク1つでは短くて判定できないので、
   * ここで本文から数え直さない。渡さなければ今までどおり（口語として扱う）
   */
  archaicWork = false
): {
  accepted: AcceptedProofreadIssue[];
  rejected: RejectedProofreadIssue[];
} {
  const accepted: AcceptedProofreadIssue[] = [];
  const rejected: RejectedProofreadIssue[] = [];

  const list = isRecord(raw) && Array.isArray(raw.issues) ? raw.issues : [];
  const normalizedChunk = normalizeForComparison(chunk.text);
  // 行ごとに持つ。**原文がその行で一意かを見る**のに要る（P-10 1.8）
  const chunkLines = chunk.text.split("\n");
  const firstLine = chunk.startLine + 1;
  const lastLine = chunk.startLine + chunkLines.length;

  // **語尾の連続はチャンクごとに1回だけ数える。** 指摘の数だけ数え直しても
  // 答えは同じで、長いチャンクでは無駄が積み上がる
  let monotonyInChunk: MonotonousRun[] | undefined;
  const monotonousRuns = (): MonotonousRun[] =>
    (monotonyInChunk ??= findMonotonousRunsInChunk(chunk));
  // **同じ連続に何枚も出さない**（作者の報告、2026-09-05）。
  // 錨を付け替えると、AIが別々に出した指摘が同じ1か所を指すことがある
  const shownRuns = new Set<string>();

  const passed: AcceptedProofreadIssue[] = [];
  for (const item of list) {
    if (!isRecord(item)) {
      rejected.push({ raw: item, reason: "shape" });
      continue;
    }

    const original = asString(item.original);
    const suggestion = asString(item.suggestion);
    // **視点の話を別の札で返してきたら、視点の札へ付け替える**（1.10）。
    // 長文・同語反復の検算より前でないと、本物の指摘がそこで落ちる
    const declaredReason = relabelViewpoint(
      normalizeReason(asString(item.reason)),
      asString(item.explanation)
    );
    const declaredLine =
      typeof item.line === "number" ? Math.round(item.line) : NaN;

    // **修正案が無くてもよい。** 長すぎる文をどう割るか、繰り返しをどう
    // 変えるかは文体の書き換えになる。**それは作者が決めること**なので、
    // 「ここが読みにくい」と指す指摘にも意味がある（実データで、
    // 「一閃っ一閃っ一閃っ！」のように直しようのない指摘が返ってきた）
    if (!original || !Number.isFinite(declaredLine)) {
      rejected.push({ raw: item, reason: "shape" });
      continue;
    }
    // **申告の行を、原文が実際にある行へ直す**（設計書6.9.1、2026-10-10）。
    // 原文の照合（下の original_not_found）はチャンク全体で見るので、AIが
    // 行番号を言い間違えても通り、ずれた行のまま一覧へ出ていた。しかも
    // 長文・同語反復・台詞・視点・行の中の重複の検査は「その行」で見るので、
    // **直さないと別の行の文で検査する。** 矛盾検知（0.101.2）・誤字脱字と
    // 逸脱検知（0.101.3）と同じ部品で、検査より前に直す。
    // 番号は `withLineNumbers` と同じ通し番号（`chunk.startLine + index + 1`）
    // のままで、ファイルの行へ直すのは今までどおり `locateChunkLine` だけ。
    // 語尾単調も、どの連続に寄せるかをこの行で選ぶ（AIの行より原文の行の
    // ほうが確か。原文が見つからなければ申告のまま）
    const line = lineHoldingQuote(chunk.text, original, declaredLine, firstLine);
    // **文をまたぐ繰り返しを「冗長」で返してきたら、同語反復へ付け替える**（6.9.1）。
    // 近くの行を数えるので行が決まった後、同語反復の検算より前に置く
    const reason = relabelRedundancyAsRepetition(
      declaredReason,
      chunkLines,
      line - firstLine,
      original,
      asString(item.explanation)
    );
    if (!reason) {
      // 決めた7種類以外は、文体への干渉が紛れ込む口になる
      rejected.push({ raw: item, reason: "unknown_reason" });
      continue;
    }
    // **作者が名指しで守った語を含むなら、この指摘は出さない。**
    // 推敲は原文まるごとを書き換えるので、含まれていれば必ず巻き込む。
    // **札が正しいかを調べる前に外す。** 作者が「触るな」と言ったものを、
    // こちらの都合で分類し直す意味は無い
    if (isKeptWord(original, keepWords)) {
      rejected.push({ raw: item, reason: "kept_word" });
      continue;
    }
    // **文語調の作品では、漢字ひらきを札ごと出さない**（プロンプト設計書 P-10）。
    // 文語の文では「然し」「所謂」「恐らく」の漢字表記が正しい。頼み方
    // （プロンプトの禁止と文体メモ）では e4b も 26b も守らなかった
    // （2026-10-26 の測定）ので、検算で守らせる。
    // **ひらく語の一覧（`suggestsOpeningKanji`）で絞らない。** 一覧に載るのは
    // 当て字が中心で、測定で通った5語のうち載っていたのは「殆ど」だけだった。
    // 難読の漢字も、文語の文では漢字のままが正しいことに変わりはない
    if (reason === "漢字ひらき" && archaicWork) {
      rejected.push({ raw: item, reason: "archaic_work" });
      continue;
    }
    // **「長文」だけは数で決まるので、確かめられる。**
    // 当てはまる一文が無ければ、それは長文の指摘ではない。
    // **写した範囲を含む一文で数える**（2026-09-24。プロンプトは短い範囲を
    // 写すよう頼んでいるので、範囲の中だけで数えると本物が必ず落ちる）
    if (
      reason === "長文" &&
      !hasLongSentenceAround(chunkLines, line - firstLine, original)
    ) {
      rejected.push({ raw: item, reason: "not_long" });
      continue;
    }
    // 「同語反復」も数えられる。繰り返しが無ければ、それは別の指摘である。
    // 長文と同じく、**写した範囲の近く（同じ段落と前後の段落）まで見る**
    if (
      reason === "同語反復" &&
      !hasRepetitionNearby(
        chunkLines,
        line - firstLine,
        original,
        asString(item.explanation)
      )
    ) {
      rejected.push({ raw: item, reason: "not_repeated" });
      continue;
    }
    // **台詞の中の繰り返しは人物の話し方である。** 方言も、わざと崩した
    // 喋りも、強調の反復も、直したら人物が変わってしまう
    // **括弧を付けずに写した台詞の中身も台詞である**（推敲の比べ、2026-09-26）。
    // 原文だけでは地の文に見えるので、本文の行の中で括弧の内側かを確かめる
    const spokenLine = (): boolean =>
      isDialogueOnly(original) ||
      liesInDialogue(chunkLines, line - firstLine, original);
    if (reason === "同語反復" && spokenLine()) {
      rejected.push({ raw: item, reason: "dialogue_voice" });
      continue;
    }
    // **視点は地の文の話である**（1.10）。台詞で他人の気持ちを言い切るのは
    // その人物の思い込みであって、語りのずれではない
    if (reason === "視点" && spokenLine()) {
      rejected.push({ raw: item, reason: "not_narration" });
      continue;
    }
    // **指示の文を写しただけの説明は、誰の話かを言っていない**（1.10）
    if (reason === "視点" && echoesViewpointGuide(asString(item.explanation))) {
      rejected.push({ raw: item, reason: "guide_echo" });
      continue;
    }
    // **「語尾単調」も数えられる。** AIは「〜た。が5連続」と言うが、実際は
    // 並んでいないことがある（作者の報告、2026-09-04）。**言い値を作者へ
    // 届けない。** 4連続がチャンクのどこにも無ければ、それは語尾の指摘ではない
    if (reason === "語尾単調" && monotonousRuns().length === 0) {
      rejected.push({ raw: item, reason: "not_monotonous" });
      continue;
    }
    // **音読みで普通に読める熟語は、かなにしても読みやすくならない**
    // （作者の報告、2026-09-12）。「基礎学力」→「きそがくりょく」は
    // むしろ読めない。**本当にひらくべき語（出来る・所謂・然し）は
    // 音読みをつないだ形と一致しない**ので、ここで分けられる
    /*
      **ひらくよう勧めている語は、関門にかけない**（作者の裁定、2026-09-12）。
      当て字には音読みで一致するものがある——丁度・沢山・素敵・是非・
      大丈夫・折角。どれも常用漢字表に無い使い方なので、ひらくよう
      勧めたい語である。表記ゆれの側は**漢字とかなの両方が本文にある
      ときしか出ない**ので、漢字で通している箇所はここで落とすと
      どこからも届かなくなる（9巡目に測って分かった）。
    */
    if (
      reason === "漢字ひらき" &&
      !suggestsOpeningKanji(original) &&
      opensOnyomiCompound(original, suggestion)
    ) {
      rejected.push({ raw: item, reason: "onyomi_compound" });
      continue;
    }
    // **空にした理由を残す**（2026-10-01 の記録の不具合4）。黙って空にすると、
    // AIが書かなかったのか検算が外したのかが分からない。
    // **形式名詞の判定より前に決める**——捨てる修正案（後ろを落とした断片など）で
    // 形式名詞を判定すると、断片で消えた別の漢字を「一緒にひらいた」と読み違え、
    // 形式名詞の指摘が修正案だけ空になって通っていた（1.12 の 26b の測定）
    const clearedBy: SuggestionClearedReason | undefined =
      !suggestion || reason === "語尾単調" || reason === "視点"
        ? undefined
        : isPlaceholderText(suggestion, true)
          ? "placeholder"
          : dropsOriginalTail(original, suggestion)
            ? "drops_tail"
            : dropsTrailingMark(original, suggestion)
              ? "drops_trailing_mark"
              : isAmbiguousInLine(chunkLines[line - firstLine] ?? "", original)
                ? "ambiguous_in_line"
                : reason === "漢字ひらき" && introducesNewKanji(original, suggestion)
                  ? "new_kanji"
                  : reason === "漢字ひらき" &&
                      paraphrasesInsteadOfOpening(original, suggestion)
                    ? "paraphrase"
                    : reason === "冗長" &&
                        rewritesInsteadOfTrimming(original, suggestion)
                      ? "not_trimmed"
                      : undefined;
    // **形式名詞のひらき（事→こと）は推敲では出さない**（作者の裁定、2026-09-26 午後）。
    // 揃え方の話なので表記ゆれの機能に任せる。頼み方では止まらないので検算で落とす
    // 捨てる修正案は空として渡す（説明が挙げた漢字で判定する道に入る）。ただし
    // 原文がその行に2か所あるだけの案は、ひらき方としては正しいので判定に使う
    if (
      reason === "漢字ひらき" &&
      opensFormalNoun(
        original,
        clearedBy && clearedBy !== "ambiguous_in_line" ? "" : suggestion,
        asString(item.explanation),
        chunkLines[line - firstLine] ?? ""
      )
    ) {
      rejected.push({ raw: item, reason: "formal_noun" });
      continue;
    }
    // **札ではなく中身を見る。** 語彙や文体の話が、許した札を着て入ってくる。
    // ただし札そのものがリズム・表記の観点である場合は、その語だけ許す
    if (mentionsForbiddenAspect(asString(item.explanation), reason)) {
      rejected.push({ raw: item, reason: "forbidden_aspect" });
      continue;
    }
    // **語尾単調だけは、AIの錨を照合しない**（本体の判断、2026-09-05）。
    // この札の `line` と `original` は下で捨て、コードが数えた連続の
    // 先頭行と先頭の文へ差し替える。**捨てる値で指摘を落とすと、実在する
    // 連続の指摘がAIの言い間違いだけで消える。** 本文にあるかどうかは、
    // 連続そのものを本文から数えている時点で確かめ終えている
    const anchorFromAi = reason !== "語尾単調";
    // 範囲は**申告の行**で見る（誤字脱字の out_of_range と同じ）。チャンクの
    // 外を申告した答えを、原文が中にあるからと拾い直すことはしない
    if (anchorFromAi && (declaredLine < firstLine || declaredLine > lastLine)) {
      rejected.push({ raw: item, reason: "line_out_of_range" });
      continue;
    }
    // **原文が本文に実在するかを見る。** 言い換えた「原文」を返すことがあり、
    // そのまま適用すると本文のどこにも当たらない
    if (
      anchorFromAi &&
      !normalizedChunk.includes(normalizeForComparison(original))
    ) {
      rejected.push({ raw: item, reason: "original_not_found" });
      continue;
    }
    // **視点の札を絞る**（1.11）。一人称の場面で、語り手以外の人物の心を
    // 言い切っているか、段落の途中で視点が移るものだけ残す
    if (reason === "視点") {
      const dropped = viewpointRejection(
        chunk,
        chunkLines,
        line - firstLine,
        original,
        asString(item.explanation),
        narrator
      );
      if (dropped) {
        rejected.push({ raw: item, reason: dropped });
        continue;
      }
    }
    // **「空文字」という3文字を修正案として返してくる。**
    // プロンプトの「空文字にしてください」をそのまま書いたもので、
    // 押すと本文の一文がその3文字に置き換わる（2026-08-17、実データ）。
    // 中身が無いという意味なので、指摘としては残し、修正案だけ空にする
    // **語尾単調の修正案は、コードで必ず空にする。** どの文をどう散らすかは
    // 作者が決めること（プロンプトにも書いたが、守られない前提で切る）。
    // 原文は複数文で50字制限に収まらず途中で切れていることがあり、
    // そこへ修正案が付くと**切れた範囲がまるごと置き換わる**
    // **原文のうしろを落とした修正案は使わない**（設計書6.60）。
    // 推敲は原文まるごとを置き換えるので、直した断片だけを返されると
    // 残りが消える。指摘は残し、直し方は作者に委ねる
    // **漢字ひらきの修正案に、原文に無い漢字が入っていたらひらきではない**
    // （P-10 1.7。「丁度」→「当て字」のように、指示の語がそのまま返る）
    // **原文がその行に2か所以上あるなら、どこへ当てるのか決められない**
    // （P-10 1.8）。適用は行の中の最初の一致へ当たるので、AIが2つ目の
    // つもりで挙げていると**1つ目が黙って書き換わる。** ここも同じ扱いで、
    // 修正案だけ空にして「この行に直す語がある」は残す
    // **漢字ひらきの修正案が、ひらきではなく言い換えのことがある**
    // （P-10 1.8 の測定で gemma4:12b が「然し」→「でも」を返した）。
    // 押すと作者の文体がモデルの語彙で置き換わるので、ここも同じ扱いで
    // 修正案だけ空にする（作者の裁定、2026-09-17）
    // **視点の修正案も、コードで必ず空にする**（1.10）。わざと視点を移す
    // 書き方があり、直すかどうか・どう直すかは作者が決める
    // `clearedBy` は形式名詞の判定の手前で決めてある
    const usableSuggestion =
      reason === "語尾単調" || reason === "視点" || clearedBy ? "" : suggestion;
    // 原文と同じものを「修正案」として返してくる。押しても何も起きない。
    // **空は別物**（直し方を作者に委ねる指摘であって、間違いではない）
    if (
      usableSuggestion &&
      normalizeForComparison(original) ===
        normalizeForComparison(usableSuggestion)
    ) {
      rejected.push({ raw: item, reason: "no_change" });
      continue;
    }
    // **漢字ひらきの修正案が、原文の漢字を1字もひらいていない**（2026-10-01 の記録）。
    // 「痛いところ」→「痛いとこ」は言い換えとして修正案だけ空になり、指摘は
    // 「ひらがなにできます」のまま通っていた。AI自身の案が「ひらく字は無い」と
    // 言っているので指摘ごと落とす。**ひらいた字が1つでもあれば落とさない**
    // （「然し」→「でも」は「然し」をひらく指摘として正しい。作者の裁定、2026-09-17）
    if (
      reason === "漢字ひらき" &&
      suggestion &&
      clearedBy !== "placeholder" &&
      !opensAnyKanji(original, suggestion)
    ) {
      rejected.push({ raw: item, reason: "opens_no_kanji" });
      continue;
    }
    // **ひらく字の無い所に貼った漢字ひらきは出さない**（推敲の比べ、2026-09-26）。
    // 修正案が空のときだけ見る——修正案のある指摘は、上の関門が修正案そのものを
    // 確かめている。空の指摘まで落とすのではない（下の作者の裁定）
    if (
      reason === "漢字ひらき" &&
      !usableSuggestion &&
      pointsAtNoKanji(original, asString(item.explanation))
    ) {
      rejected.push({ raw: item, reason: "kanji_not_in_original" });
      continue;
    }
    /*
      **漢字ひらきで修正案が空でも、ここでは落とさない**（作者の裁定、2026-09-12）。

      一度「修正案が空で、常用漢字表に無い字も無いなら落とす」を入れたが、
      **取り下げた。** 作者の指摘「『然し』はひらいたほうが良い」で、
      その規則が正しい指摘まで落とすことが分かったためである。

      **理由は、こちらの照合が字種しか見ていないことにある。**
      常用漢字表（平成22年内閣告示第2号）は**字種と音訓の両方**を定めており、
      「然」に許された読みは**「ゼン」「ネン」だけ**である（作者の指摘、2026-09-12）。
      つまり「然し（しかし）」は**表外の読み＝表の範囲外の用法**であり、
      ひらくべき指摘として正しい。ところが `jouyouKanji.ts` が持っているのは
      **2,136字の字種だけ**で音訓が無いので、`nonJouyouKanjiIn` は
      「然」を「表にある字」としか答えられない。
      **「然し」と「障がい」を、いまの照合では見分けられない。**

      **本当の問題は、モデルが約束を守らないことである。** プロンプトは
      漢字ひらきについて「ひらがなに直した形を書いてください」と書いており
      （`prompts/proofread.ts`）、空で返るのはその不履行である。検算で
      間引くのではなく、**どのモデルなら守るのかを測って決める**
      （実機確認リスト F-98 の測定、MCP 経由）。

      なお「障がい」のように、作者が意図して選んだ表記を指摘してくる件は
      **`keepWords`（直さない語）で外すのが筋**である。検算が表記の
      良し悪しを判定しにいくと、作者の選択を機械が押し流す。
    */

    // **語尾単調だけは、錨も文言もコードの数えた実体へ差し替える**
    // （作者の報告、2026-09-05）。AIの `line` は連続と関係のない台詞行の
    // ことがあり、`explanation` の連続数は数え違えている。
    // 直したのは作者へ見せるものだけで、AIの出力そのものは変えていない
    const run =
      reason === "語尾単調"
        ? nearestMonotonousRun(monotonousRuns(), line)
        : undefined;
    if (run) {
      const key = `${run.startLine}|${run.ending}`;
      if (shownRuns.has(key)) {
        rejected.push({ raw: item, reason: "monotony_duplicate" });
        continue;
      }
      shownRuns.add(key);
    }
    // 連続の先頭の文を引用にする。`heads` は「…」で切ってあるので使えない
    // （引用は本文に実在する文字列でなければならない）
    const anchor = run?.first ?? "";
    const clearedNote =
      clearedBy && clearedBy !== "placeholder"
        ? SUGGESTION_CLEARED_NOTE[clearedBy]
        : "";

    passed.push({
      line: run ? run.startLine : line,
      original: anchor || original,
      // 推敲は原文まるごとを置き換える（誤字脱字のような部分置換ではない）
      target: anchor || original,
      suggestion: usableSuggestion,
      reason,
      // **語尾単調の説明文はここでは組まない**（設計書6.30.4）。行範囲が
      // 入るが、行はまだチャンクの通し番号である。実体だけを持ち回り、
      // ファイルの行が決まる `locateProofreadIssue` で組む
      explanation: run
        ? ""
        : (reason === "漢字ひらき"
            ? // 漢字ひらきには、常用漢字表との照合結果を参考として添える
              withNonJouyouNote(asString(item.explanation), original)
            : reason === "視点"
              ? // 視点には、いつも「わざとなら」の断りを添える（1.11）
                withIntentNote(asString(item.explanation))
              : asString(item.explanation)) + clearedNote,
      confidence: level(item.confidence),
      ...(run ? { monotony: run } : {}),
      ...(clearedBy ? { suggestionCleared: clearedBy } : {}),
      // 「空文字」のような書き写しも、AIが空のつもりで書いたもの（`placeholder`）
      ...((!suggestion || clearedBy === "placeholder") && FIX_EXPECTED_REASONS.has(reason)
        ? { suggestionMissing: true as const }
        : {}),
    });
  }

  // **件数を切る。** ここが無いと、全部の文に提案が付いた状態が作者へ届く
  const budget = issueBudget(chunk.text.length);
  const ordered = sortProofreadIssues(passed);
  accepted.push(...ordered.slice(0, budget));
  for (const extra of ordered.slice(budget)) {
    rejected.push({ raw: extra, reason: "over_budget" });
  }

  return { accepted, rejected };
}

/**
 * 指摘の行を、**チャンクの通し番号からファイルの行番号へ直す**
 * （設計書6.30.4）。
 *
 * まとめたチャンク（`mergeAdjacentChunks`）では `withLineNumbers` が振った
 * 番号がまとめた本文の通し番号になっている。ここを通さずに使うと、
 * 2話目以降の指摘が1話目のまったく違う行を指す。
 *
 * **語尾単調の説明文もここで組む。** 説明文には行範囲が入るので、
 * 行が確定する前に組むと、カードの見出し（ファイル行）と食い違ったまま
 * 凍る。**行の解決は `locateChunkLine` の1か所だけ**にする。
 *
 * 範囲の外を指していれば `undefined`（AIは平気で範囲外の行を返す）。
 */
export function locateProofreadIssue(
  chunk: Chunk,
  issue: AcceptedProofreadIssue
): (AcceptedProofreadIssue & { filePath: string }) | undefined {
  const at = locateChunkLine(chunk, issue.line);
  if (!at) return undefined;

  // 連続そのものは画面へ出す値ではないので、ここで落とす
  const { monotony, ...rest } = issue;
  if (!monotony) return { ...rest, line: at.line, filePath: at.filePath };

  // 連続は内訳ごとに数えてあるので、終わりも同じファイルに収まる。
  // それでも戻せなかったときは、始まりの行だけで言う（黙って捨てない）
  const end = locateChunkLine(chunk, monotony.endLine);
  const endLine = end && end.filePath === at.filePath ? end.line : at.line;
  return {
    ...rest,
    line: at.line,
    filePath: at.filePath,
    explanation: describeMonotonousRun({
      ...monotony,
      startLine: at.line,
      endLine,
    }),
  };
}

/**
 * 見せる順を決める。
 *
 * **確信度の高いものを先に。** 上限で切るとき、迷っている提案が残ると
 * 質の低いものだけが作者の手元に来る。
 */
export function sortProofreadIssues<
  T extends Pick<AcceptedProofreadIssue, "confidence" | "line">,
>(items: readonly T[]): T[] {
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return [...items].sort((left, right) => {
    if (left.confidence !== right.confidence) {
      return rank[left.confidence] - rank[right.confidence];
    }
    return left.line - right.line;
  });
}

/**
 * 理由を1つに決める。
 *
 * 矛盾検知と同じく、**選択肢をそのまま写して返してくる**ことがある
 * （実データで起きた。設計書6.10.1）。両方で受ける。
 */
export function normalizeReason(raw: string): ProofreadReason | undefined {
  const trimmed = raw.trim();
  if (REASON_SET.has(trimmed)) return trimmed as ProofreadReason;
  for (const candidate of PROOFREAD_REASONS) {
    if (trimmed.startsWith(candidate)) return candidate;
  }
  for (const candidate of PROOFREAD_REASONS) {
    if (trimmed.includes(candidate)) return candidate;
  }
  return undefined;
}

function level(raw: unknown): "high" | "medium" | "low" {
  const value = asString(raw);
  return LEVELS.has(value) ? (value as "high" | "medium" | "low") : "low";
}

function asString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractBraces(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

/**
 * 指摘の種類だけでは何が読みにくいのか分からないので、言葉を足す。
 *
 * **画面には「冗長」の一語しか出ていなかった。** どこが冗長なのかは
 * 差分を見れば分かることもあるが、「係り受け」「同語反復」は**何と何の
 * 関係の話なのかが言われないと分からない**（2026-08-22、作者の指摘）。
 *
 * AIの説明（`explanation`）が使えるならそちらを出し、空だったり
 * 種類の言葉をなぞっただけだったりしたときに、これを代わりに出す。
 * **「AIが説明を返さなかったから何も出ない」を作らない。**
 *
 * 7つの種類のどれでもなければ `undefined`（誤字脱字や表記ゆれの
 * `reason` はここへ来る。あちらは説明そのものが `reason` に入っている）。
 */
export function explainProofreadReason(reason: string): string | undefined {
  switch (reason) {
    case "冗長":
      return "同じ意味の言葉が重なっています";
    case "同語反復":
      return "近いところで同じ語が繰り返され、単調になっています";
    case "係り受け":
      return "どこに掛かるかが2通りに読めます";
    case "長文":
      return "一文が長く、意味を取りにくくなっています";
    case "漢字ひらき":
      // **判断は絶対ではない**（作者の指定、2026-08-28）。演出で漢字の
      // ままにする選択は正しい選択であり、注記も参考にすぎない
      return (
        "読みに詰まる漢字表記です。ひらがなにすると読みやすくなります" +
        "（ひらくかどうかは作者の判断が優先です）"
      );
    case "語尾単調":
      // **直し方は書かない。** どう散らすかは文体そのものなので、
      // 決めるのは作者である（修正案も空で返させている）
      return "同じ語尾が続いてリズムが単調です。どう散らすかは作者の判断です";
    case "視点":
      // **誤りとは言わない**（1.10）。わざと視点を移す書き方がある
      return (
        "語り手が知り得ないことが書かれているか、途中で視点が移って読めます" +
        VIEWPOINT_INTENT_NOTE
      );
    default:
      return undefined;
  }
}

/**
 * 「なぜ読みにくいか」の一文を決める（提案パネルの `detail`）。
 *
 * **AIの説明を優先し、使えなければ種類ごとの決まり文句へ落ちる。**
 * 「空文字」「なし」のような、指示の言葉がそのまま返ってくる形は
 * この作品で繰り返し起きている（`CLAUDE.md`）ので、種類の一語を
 * なぞっただけのものも使えないものとして扱う。
 *
 * **提案パネルと、外から指摘を置く道（MCP `novel.propose`）が同じものを通す**
 * ——写しを置くと、置いた指摘と検知した指摘で説明が食い違い、
 * 同じ指摘が2通りの文で並ぶ（2026-10-01 に `proposalPanel.ts` から移した）。
 */
export function proposalDetail(issue: {
  reason: string;
  explanation?: string;
}): string | undefined {
  const written = issue.explanation?.trim();
  if (written && written !== issue.reason && !PLACEHOLDER_EXPLANATION.test(written)) {
    return written;
  }
  return explainProofreadReason(issue.reason);
}

/** 中身の無い言い方。これが来たら説明として扱わない */
const PLACEHOLDER_EXPLANATION = /^(なし|無し|空文字|特になし|説明)$/;

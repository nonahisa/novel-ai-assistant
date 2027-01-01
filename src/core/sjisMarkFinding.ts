/*
  **`paths` ではなく `pathText` を読む**（`findingSource.ts` と同じ理由）。`paths` は `vscode` を
  読み込むので、ここを `core` の純粋な側に保てなくなる
*/
import * as path from "./pathText";
import { buildFinding } from "./findingSource";
import type { FindingLocationStatus } from "./findingLocation";
import { findingId, type Finding, type FindingView } from "../models/finding";
import { UTF8_CONVERT_HINT, UTF8_CONVERT_WHERE } from "./utf8ConvertHint";

/**
 * 保存の直前に「〓」にした字の説明を、校正・メモパネルの行にする（設計書5.4.2、0.148.3。
 * 作者の答え 2026-11-09「目印に置き換えた上で、メモ校正パネルに説明を残して、ポップアップもあげてください」）。
 *
 * ## 置き場は指摘（`.aiwriter/findings.jsonl`）
 *
 * 付箋は**本文の中**の行なので使えない（本文には書かない。実装ルール1）。編集者の提案は
 * 編集者との台帳で、こちらが書く場所ではない。指摘の置き場なら：
 *
 * - **［本文へ］で〓の行へ飛べ、［見送る］で作者が自分で消せる。** 修正案を持たせず、
 *   提案パネルへ戻す表（`findingSource.ts` の `RECORDED`）にも入れないので、［直す］や
 *   提案パネルの［適用］の道には乗らない
 * - 同期される・追記だけ、という置き場の約束にそのまま乗る
 *
 * ## ほかの指摘と違う扱い（0.148.3 の担当の気づき。〓1つに行1つ、〓が残る限り出す）
 *
 * ほかの指摘は「原文（前後の本文）が本文に残っているか」で生き死にが決まり、3日で隠れる。
 * 〓の行は**〓そのものが本文に残っているか**で決める——作者が直すべきなのは〓で、その隣の字ではない。
 *
 * - **番号は〓ごとに別にする**（保存の時刻とその保存の中での順から作る）。前後の字から作ると、
 *   前後4字が同じ別の〓（「♡♡」、同じ文が2か所）が同じ番号になり、置き場で1件に畳まれる
 * - **場所は本文の〓と1対1で突き合わせる**（`placeSjisMarkFindings`）。前後の字は「どの〓か」の
 *   手がかりにだけ使い、合わなくても〓が残っていれば行は消さない。〓が本文から無くなったら、
 *   割り当てる〓が足りなくなった行が出なくなる（解決）
 * - **日付では隠さない・消さない**（校正・メモパネルと「期限切れ指摘消去」。`isSjisMarkFinding`）
 */

/** 校正・メモパネルの札と絞り込みに出る分類名 */
export const SJIS_MARK_FINDING_LABEL = "Shift_JIS に無い字";

/**
 * 目印の字（`core/sjisFallback.ts` の `SJIS_UNENCODABLE_MARK` と同じ字）。あちらは `iconv` を
 * 読み込むので、ここでは写す（あちらがこのファイルの `sjisMarkPlaces` を使う向きにしてある）
 */
const MARK = "〓";

/** 前後に添える字数（字＝コードポイント） */
export const SJIS_MARK_CONTEXT_CHARS = 4;

/** 目印にした字（`core/sjisFallback.ts` の `SjisMark` と同じ形。`iconv` を読み込まないために写す型） */
export interface SjisMarkPlace {
  char: string;
  line: number;
  context: string;
}

/** 本文の中の〓が1つ、どこにあるか */
export interface SjisMarkOccurrence {
  /** 本文の位置（JavaScript の文字列の単位） */
  index: number;
  /** 1から数える行（改行は CRLF・CR・LF のどれでも1つに数える） */
  line: number;
  /** 同じ行の、〓の直前の字（最大4字） */
  before: string;
  /** 同じ行の、〓の直後の字（最大4字） */
  after: string;
  /** `before` + 〓 + `after`。記録した行の原文（`original`）と同じ形 */
  context: string;
}

/**
 * 本文の〓を全部、行と前後の字つきで拾う。
 *
 * **全文を1回だけ前から読む**（〓ごとに頭から数え直さない）。保存の直前の受け口
 * （持ち時間1.5秒）でも呼ぶ。300万字の合本に〓が200あると、〓ごとに頭から改行を数える形では
 * それだけで約100ミリ秒かかった（2026-11-14 の測定の差からの推定）
 */
export function sjisMarkPlaces(text: string): SjisMarkOccurrence[] {
  const found: SjisMarkOccurrence[] = [];
  let line = 1;
  /*
    行の番号と行の頭の位置は、改行を前から1つずつ見ながら持ち回す。〓ごとに lastIndexOf で行の頭まで
    戻る形は、LF だけの本文（CR が無いので \r の探しが先頭まで戻る）で〓の数だけ全文を読み直し、
    300万字・〓1,000個で約0.39秒かかった。〓は改行の字ではないので、CRLF が〓をまたいで切れることは無い
  */
  const breaks = /\r\n|\r|\n/g;
  let nextBreak: RegExpExecArray | null = breaks.exec(text);
  let lineStart = 0;
  for (let at = text.indexOf(MARK); at >= 0; at = text.indexOf(MARK, at + MARK.length)) {
    while (nextBreak !== null && nextBreak.index < at) {
      line += 1;
      lineStart = nextBreak.index + nextBreak[0].length;
      nextBreak = breaks.exec(text);
    }
    const rest = text.slice(at + MARK.length, at + MARK.length + SJIS_MARK_CONTEXT_CHARS * 2 + 2);
    const lineEnd = rest.search(/\r|\n/);
    const head = text.slice(Math.max(lineStart, at - SJIS_MARK_CONTEXT_CHARS * 2), at);
    const before = Array.from(head).slice(-SJIS_MARK_CONTEXT_CHARS).join("");
    const after = Array.from(lineEnd < 0 ? rest : rest.slice(0, lineEnd)).slice(0, SJIS_MARK_CONTEXT_CHARS).join("");
    found.push({ index: at, line, before, after, context: `${before}${MARK}${after}` });
  }
  return found;
}

/** 「Shift_JIS に無い字」の行か（日付で隠さない・消さない行） */
export function isSjisMarkFinding(finding: { label: string }): boolean {
  return finding.label === SJIS_MARK_FINDING_LABEL;
}

/**
 * 目印にした字を、指摘の形へ組む。**〓1つにつき1行**（番号も〓ごとに別）。
 *
 * @param savedText 置き換えたあとの本文（保存されたもの）。原文の場所はここから決め直す
 * @param recoveryPath 元の字を含む控えの場所。残せなかったら undefined
 * @param time 保存した時刻。番号の素にもする（同じ場所にあとでまた〓を置いても、別の〓として別の行になる。
 *   前に見送った行を勝手に未決へ戻さずに済む）
 */
export function buildSjisMarkFindings(
  workFolder: string,
  filePath: string,
  savedText: string,
  marks: readonly SjisMarkPlace[],
  recoveryPath: string | undefined,
  time: string
): Finding[] {
  const where = recoveryPath
    ? `元の字はバックアップ（${path.relative(workFolder, recoveryPath).split("\\").join("/")}）にあります。`
    : "元の字のバックアップは残せませんでした。";
  const findings: Finding[] = [];
  marks.forEach((mark, ordinal) => {
    const finding = buildFinding(
      workFolder,
      {
        filePath,
        line: mark.line,
        original: mark.context,
        target: MARK,
        suggestion: "",
        // 原稿の文字コード変換を案内する（作者の指示 2026-11-09）。パネルの行から命令は呼べないので、呼ぶ場所を書く
        message: `「${mark.char}」は Shift_JIS に無い字なので「〓」にしました。${where}${UTF8_CONVERT_HINT}${UTF8_CONVERT_WHERE}`,
        category: "other",
        label: SJIS_MARK_FINDING_LABEL,
      },
      savedText,
      time
    );
    // 前後が本文に見つからない（本文が空白だけの行など）ものは組まれない
    if (!finding) return;
    /*
      番号を〓ごとに別にする。中身から作る番号（`findingIdOf`）は前後の字で決まり、同じ前後の〓が
      同じ番号になる。〓の行は修正案を持たず、中身から番号を作り直す道（提案パネルへ戻す・［適用］）
      に乗らないので、ここで決めた番号を置き場の番号として使い続けてよい
    */
    findings.push({
      ...finding,
      id: findingId(finding.file, `${time}#${ordinal}`, MARK, "", finding.category, finding.label),
    });
  });
  return findings;
}

/**
 * 〓の行を、いまの本文の〓と1対1で突き合わせ、並べる行（未決のもの）を位置つきで返す。
 *
 * **見送った行も渡すこと**（日付も見ない）。見送った行も自分の〓を取っておく——外すと、見送った〓を
 * 別の行（その〓が直されて余った行）が拾い、作者が見送った〓の行がまた出てくる。
 *
 * 割り当ての順（新しい行から。同じ場所に、見送った古い行と新しい行があれば、新しい行が〓を取る）：
 * 1. 前後の字がそのまま合う〓（行の近いほう）
 * 2. 前か後ろの片方が合う〓（〓の隣の字を直した。空の側は手がかりにしない）
 * 3. 記録したときの前の行か後ろの行が、いまも〓の行の前後にある〓（〓の前後を両方書き直した）
 *
 * **手がかりが何も合わない〓は取らない。** 「残った〓のうち近いもの」まで許すと、〓を直して解決した
 * 行（日付で消さないので置き場に残り続ける）が、行の無い〓（作者が自分で打った〓、前の版で1行に
 * 畳まれた2つ目の〓）へ付き直し、直したはずの行が別の字の説明のまま出てくる。そのかわり、〓の前後の
 * 字も前後の行も全部書き直すと、〓が残っていても行は出なくなる（区別する手がかりが無い）。
 *
 * 割り当てる〓が無かった行は出さない（〓が本文から無くなった＝解決）。行の無い〓に行は作らない。
 *
 * @param texts ファイル（`Finding.file` と同じ表記）→ その全文。無いファイルの行は返さない（まだ見ていない）
 */
export function placeSjisMarkFindings<T extends FindingView>(
  rows: readonly T[],
  texts: ReadonlyMap<string, string>
): Array<T & { line: number; located: FindingLocationStatus }> {
  const byFile = new Map<string, Array<{ row: T; order: number }>>();
  rows.forEach((row, order) => {
    if (!isSjisMarkFinding(row) || !texts.has(row.file)) return;
    const list = byFile.get(row.file) ?? [];
    list.push({ row, order });
    byFile.set(row.file, list);
  });

  const placed: Array<T & { line: number; located: FindingLocationStatus }> = [];
  for (const [file, list] of byFile) {
    const occurrences = sjisMarkPlaces(texts.get(file) ?? "");
    const taken = new Set<number>();
    const assigned = new Map<number, SjisMarkOccurrence>();
    // 新しい行から（同じ時刻なら行の順、それも同じなら置き場の順）。並べ方を固定しないと、開くたびに割り当てが変わる
    const ordered = [...list].sort(
      (a, b) => compareTimeDesc(a.row.time, b.row.time) || a.row.hintLine - b.row.hintLine || a.order - b.order
    );
    /*
      **〓を手がかりごとの索引にまとめてから引く**（1.0.14、実装の残り #128）。前は行ごとに全部の〓を
      見て3段回していたので、行の数×〓の数に比例し、〓の行が 5,000 で約0.28秒・10,000 で約0.78秒
      かかった（パネルを開くたびと pending.list のたび）。手がかりはどれも「文字列が同じか」なので、
      その文字列で〓を引けば、候補はその索引の中だけになる。選び方（行のいちばん近いもの・同じ距離なら前）
      は変えない（`sjisMarkPlacementEquivalence.test.ts` が前の作りと比べて見張る）
    */
    const index = indexOccurrences(occurrences, neighborLinesOf(texts.get(file) ?? ""));
    const passes: Array<(row: T) => Array<readonly number[] | undefined>> = [
      (row) => [index.byContext.get(row.original)],
      (row) => oneSideKeysOf(row.original).map(({ side, key }) => (side === "before" ? index.byBefore : index.byAfter).get(key)),
      (row) => [
        row.before.trim().length > 0 ? index.byLineBefore.get(row.before) : undefined,
        row.after.trim().length > 0 ? index.byLineAfter.get(row.after) : undefined,
      ],
    ];
    for (const candidatesOf of passes) {
      for (const { row, order } of ordered) {
        if (assigned.has(order)) continue;
        const occurrence = nearestFree(occurrences, taken, row.hintLine, candidatesOf(row));
        if (!occurrence) continue;
        taken.add(occurrence.index);
        assigned.set(order, occurrence);
      }
    }
    for (const { row, order } of list) {
      const occurrence = assigned.get(order);
      // 見送った行は〓を取っておくだけで、並べない
      if (!occurrence || row.status !== "pending") continue;
      placed.push({ ...row, line: occurrence.line, located: occurrence.line === row.hintLine ? "found" : "moved" });
    }
  }
  return placed;
}

/** 新しいほうが前。読めない日時は後ろへ */
function compareTimeDesc(left: string, right: string): number {
  const a = Date.parse(left);
  const b = Date.parse(right);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : 1) : -1;
  return b - a;
}

/**
 * 記録した前後（`original`）を、いまの〓の前か後ろと比べる手がかりに割る（片方だけでも合えばよい）。
 * 記録した前後に〓が2つ以上あるとき（「あい〓〓うえ」）は、どの〓が目印だったか分からないので、
 * どの区切り方でも手がかりにする。空の側（行の頭・終わりの〓）は、どの行の頭とも合ってしまうので使わない
 */
function oneSideKeysOf(original: string): Array<{ side: "before" | "after"; key: string }> {
  const keys: Array<{ side: "before" | "after"; key: string }> = [];
  for (let at = original.indexOf(MARK); at >= 0; at = original.indexOf(MARK, at + MARK.length)) {
    const before = original.slice(0, at);
    const after = original.slice(at + MARK.length);
    if (before.length > 0) keys.push({ side: "before", key: before });
    if (after.length > 0) keys.push({ side: "after", key: after });
  }
  return keys;
}

/** 〓の手がかりごとの索引。中身は `occurrences` の中の位置（前から順） */
interface OccurrenceIndex {
  byContext: Map<string, number[]>;
  byBefore: Map<string, number[]>;
  byAfter: Map<string, number[]>;
  /** 〓の行の前の、中身のある1行 */
  byLineBefore: Map<string, number[]>;
  /** 〓の行の後ろの、中身のある1行 */
  byLineAfter: Map<string, number[]>;
}

function indexOccurrences(
  occurrences: readonly SjisMarkOccurrence[],
  neighbors: (line: number) => { before: string; after: string }
): OccurrenceIndex {
  const index: OccurrenceIndex = {
    byContext: new Map(),
    byBefore: new Map(),
    byAfter: new Map(),
    byLineBefore: new Map(),
    byLineAfter: new Map(),
  };
  const add = (map: Map<string, number[]>, key: string, position: number): void => {
    const list = map.get(key);
    if (list) list.push(position);
    else map.set(key, [position]);
  };
  // 同じ行の〓は前後の行も同じなので、行ごとに1回だけ引く
  let lastLine = -1;
  let lineNeighbors = { before: "", after: "" };
  occurrences.forEach((occurrence, position) => {
    add(index.byContext, occurrence.context, position);
    add(index.byBefore, occurrence.before, position);
    add(index.byAfter, occurrence.after, position);
    if (occurrence.line !== lastLine) {
      lastLine = occurrence.line;
      lineNeighbors = neighbors(occurrence.line);
    }
    add(index.byLineBefore, lineNeighbors.before, position);
    add(index.byLineAfter, lineNeighbors.after, position);
  });
  return index;
}

/**
 * 行の前・後ろの、中身のある1行を引く関数（`findingSource.ts` の `neighborOf` と同じ決め方。
 * 記録した `before`・`after` はあちらで作られる）。本文は1回だけ行に割る
 */
function neighborLinesOf(text: string): (line: number) => { before: string; after: string } {
  let lines: string[] | undefined;
  const nearest = (from: number, step: -1 | 1): string => {
    lines ??= text.split(/\r\n|\r|\n/u);
    for (let at = from - 1 + step; at >= 0 && at < lines.length; at += step) {
      if (lines[at].trim().length > 0) return lines[at];
    }
    return "";
  };
  return (line) => ({ before: nearest(line, -1), after: nearest(line, 1) });
}

/**
 * 候補（索引から引いた〓の位置。いくつかの索引にまたがり、重なってもよい）のうち、まだ取られておらず、
 * 行がいちばん近いもの（同じ距離なら本文の前のほう）
 */
function nearestFree(
  occurrences: readonly SjisMarkOccurrence[],
  taken: ReadonlySet<number>,
  hintLine: number,
  candidates: ReadonlyArray<readonly number[] | undefined>
): SjisMarkOccurrence | undefined {
  let best: number | undefined;
  let bestDistance = Infinity;
  for (const list of candidates) {
    if (!list) continue;
    for (const position of list) {
      const occurrence = occurrences[position];
      if (taken.has(occurrence.index)) continue;
      const distance = Math.abs(occurrence.line - hintLine);
      if (distance < bestDistance || (distance === bestDistance && best !== undefined && position < best)) {
        best = position;
        bestDistance = distance;
      }
    }
  }
  return best === undefined ? undefined : occurrences[best];
}

import type { IjiDokunCandidate } from "./ijiDokunScan";
import {
  IJI_DOKUN_SOURCE_LINE,
  ijiDokunGroupById,
  type IjiDokunMember,
} from "./ijiDokunTable";
import { IJI_DOKUN_KEEP } from "../prompts/ijiDokunJudge";

/**
 * 異字同訓の2段目（AI）の答えの検算と、指摘の組み立て（設計書6.9.4、実装ルール3）。
 *
 * **AI の答えは字1字と引用だけ**で、指摘の文（要点・出典）はここで表から組む。
 * 通すのは次の3つが揃ったものだけ：
 *
 * 1. 答えの字が、その問いの組に入っている
 * 2. 引用が、その問いの文にそのままあり、いまの語を含む
 * 3. いまの字と違う
 *
 * 「そのまま」は指摘にしないが、落とした数にも入れない（中身のある答えである）。
 *
 * VS Code API に依存しない。
 */

export interface AcceptedIjiDokun {
  candidate: IjiDokunCandidate;
  /** 答えの字（使い分け例が示すと AI が読んだもの） */
  member: IjiDokunMember;
  /** いまの字 */
  current: IjiDokunMember;
}

export type IjiDokunRejectionReason =
  | "invalid_shape"
  | "unknown_id"
  | "duplicate"
  | "not_in_group"
  | "same_as_current"
  | "ungrounded_quote";

export interface RejectedIjiDokun {
  id: unknown;
  reason: IjiDokunRejectionReason;
}

export interface IjiDokunValidation {
  accepted: AcceptedIjiDokun[];
  rejected: RejectedIjiDokun[];
  /** 「そのまま」と答えた数 */
  keptCount: number;
}

/** 答えの文から `answers` の配列を取り出す。読めなければ undefined */
export function parseIjiDokunAnswers(text: string): unknown[] | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const answers = (parsed as { answers?: unknown }).answers;
  return Array.isArray(answers) ? answers : undefined;
}

/**
 * @param candidates 送った問い。**答えの id は 1 始まりの並び**（`candidates[id - 1]`）
 */
export function validateIjiDokunAnswers(
  raw: readonly unknown[],
  candidates: readonly IjiDokunCandidate[]
): IjiDokunValidation {
  const accepted: AcceptedIjiDokun[] = [];
  const rejected: RejectedIjiDokun[] = [];
  let keptCount = 0;
  const answered = new Set<number>();

  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      rejected.push({ id: undefined, reason: "invalid_shape" });
      continue;
    }
    const { id, kanji, quote } = item as {
      id?: unknown;
      kanji?: unknown;
      quote?: unknown;
    };
    if (
      typeof id !== "number" ||
      !Number.isInteger(id) ||
      typeof kanji !== "string" ||
      typeof quote !== "string"
    ) {
      rejected.push({ id, reason: "invalid_shape" });
      continue;
    }
    const candidate = id >= 1 ? candidates[id - 1] : undefined;
    if (!candidate) {
      rejected.push({ id, reason: "unknown_id" });
      continue;
    }
    if (answered.has(id)) {
      rejected.push({ id, reason: "duplicate" });
      continue;
    }
    answered.add(id);

    const answer = kanji.trim();
    if (answer === IJI_DOKUN_KEEP) {
      keptCount++;
      continue;
    }
    const group = ijiDokunGroupById(candidate.groupId);
    const member = group?.members.find((m) => m.kanji === answer);
    const current = group?.members.find((m) => m.kanji === candidate.kanji);
    if (!group || !member || !current) {
      rejected.push({ id, reason: "not_in_group" });
      continue;
    }
    if (member.kanji === candidate.kanji) {
      rejected.push({ id, reason: "same_as_current" });
      continue;
    }
    // 引用が文にあり、いまの語を含む。**直した形の引用（「体重を量る」）は通さない**
    // ——本文に無い文を本文として扱うことになる
    const cited = quote.trim();
    if (!cited || !candidate.sentence.includes(cited) || !cited.includes(candidate.target)) {
      rejected.push({ id, reason: "ungrounded_quote" });
      continue;
    }
    accepted.push({ candidate, member, current });
  }

  return { accepted, rejected, keptCount };
}

/** 提案パネルの分類名・指摘の札 */
export const IJI_DOKUN_CATEGORY = "異字同訓";

/** 修正案：字だけを替える（送り仮名・活用はそのまま） */
function suggestionOf(accepted: AcceptedIjiDokun): string {
  return accepted.member.kanji + accepted.candidate.target.slice(accepted.candidate.kanji.length);
}

/** 要点と、無視してよい旨の1文。**誤りと言い切らない**（報告の前書き3「一つの参考」） */
function adviceLine(accepted: AcceptedIjiDokun): string {
  return (
    `使い分け例では、${accepted.member.point}は「${accepted.member.label}」。` +
    "意図した書き分けなら無視してください。"
  );
}

export interface IjiDokunFinding {
  line: number;
  original: string;
  /** 検知したときの行（同じ語が行に2つ以上あるときだけ） */
  lineAtDetection?: string;
  target: string;
  suggestion: string;
  reason: string;
  /** 要点と出典（作者の答え 2026-12-06「毎回、出典と URL を添える」） */
  explanation: string;
  /**
   * **「中」にする。** 提案パネルは「低」を既定で隠す。軽い印ではあるが、
   * 隠すと出典つきの提案そのものが見えなくなる
   */
  confidence: "medium";
  /**
   * どの組の、どの字への指摘か。提案パネルの［この字で通す］（設計書6.9.4）が、
   * 押されたときに控える組と字をここから取る。**ボタンはこれの有無で出す**
   * （分類名で分けると、材料の無い指摘にボタンだけが出る）
   */
  ijiDokun: { groupId: string; kanji: string };
}

export function ijiDokunFindingOf(accepted: AcceptedIjiDokun): IjiDokunFinding {
  return {
    ijiDokun: { groupId: accepted.candidate.groupId, kanji: accepted.candidate.kanji },
    line: accepted.candidate.line,
    original: accepted.candidate.original,
    ...(accepted.candidate.lineAtDetection === undefined
      ? {}
      : { lineAtDetection: accepted.candidate.lineAtDetection }),
    target: accepted.candidate.target,
    suggestion: suggestionOf(accepted),
    reason: IJI_DOKUN_CATEGORY,
    explanation: `${adviceLine(accepted)}\n${IJI_DOKUN_SOURCE_LINE}`,
    confidence: "medium",
  };
}

/**
 * 指摘の3行（見出し・要点・出典）。ログ・測定の要約・MCP の返り値に使う。
 *
 *   「体重を計る」→「量る」？
 *   使い分け例では、…は「量る」。意図した書き分けなら無視してください。
 *   出典：…
 */
export function describeIjiDokunFinding(accepted: AcceptedIjiDokun): string {
  return [
    `「${accepted.candidate.original}」→「${suggestionOf(accepted)}」？`,
    adviceLine(accepted),
    IJI_DOKUN_SOURCE_LINE,
  ].join("\n");
}

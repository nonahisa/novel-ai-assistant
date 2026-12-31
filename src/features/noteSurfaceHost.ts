/**
 * note の面（入口「原稿（note）」。設計書6.69）の、拡張機能の側の受け答え。
 *
 * 画面は本文と選択を渡して「この記法をどう入れるか」を訊き、返ってきた本文を
 * **自分の打った字と同じ道**（`postEdit` → 文書へ変わった所だけを当てる）で送る。
 * ここは答えるだけで、文書にもファイルにも書かない（脚本の面と同じ考え方。
 * `scriptSurfaceHost.ts`）。記法の決まりは `core/noteSurface.ts` にある。
 */

import {
  applyNoteFormat,
  isNoteFormatPair,
  isNoteFormatRequest,
  noteFormatRefusal,
  type NoteFormatPair,
  type NoteFormatRequest,
} from "../core/noteSurface";
import { insertNoteTitle } from "../core/noteTitle";

/** 画面から届く用件（note の面だけが送る） */
export interface NoteFormatIncoming {
  type: "noteFormat";
  seq: number;
  action: NoteFormatRequest;
  text: string;
  start: number;
  end: number;
  /** カーソルのある行の、太字・取り消し線の対（選ばずに押したときだけ添える） */
  pairs?: NoteFormatPair[];
}

/**
 * 題の欄に打った字を、本文の頭の `# 題` の行として足す頼み（本文に題の行が無いときだけ画面が送る。
 * 設計書6.69「書く面の題と扉絵の場所」）。答えは記法の頼みと同じ `noteFormatted` で返す
 */
export interface NoteTitleIncoming {
  type: "noteTitle";
  seq: number;
  text: string;
  title: string;
}

/** 題の欄の字の上限（それより長いものは画面の不具合とみなして答えない） */
const TITLE_MAX = 2_000;

/** 画面から届く本文の長さの上限（脚本の面と同じ） */
const TEXT_MAX = 2_000_000;

/** note の面の用件か（型の名前だけを見る。中身は `answerNoteFormat` が確かめる） */
export function isNoteSurfaceMessage(message: unknown): message is NoteFormatIncoming | NoteTitleIncoming {
  if (typeof message !== "object" || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return type === "noteFormat" || type === "noteTitle";
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** 添えられた対が無いか、どれも本文の字と合っているか */
function hasUsablePairs(message: NoteFormatIncoming): boolean {
  const pairs: unknown = message.pairs;
  if (pairs === undefined) return true;
  return Array.isArray(pairs) && pairs.every((pair) => isNoteFormatPair(pair, message.text));
}

/**
 * 記法の頼みに答える。**画面から届く値を信用しない**——形の合わないものには答えず、
 * 記録だけ残す（画面は答えが来なければ何も当てない）。
 */
export function answerNoteFormat(
  message: NoteFormatIncoming | NoteTitleIncoming,
  post: (reply: Record<string, unknown>) => void,
  log: (text: string) => void
): void {
  if (message.type === "noteTitle") {
    answerNoteTitle(message, post, log);
    return;
  }
  if (
    !isIndex(message.seq) ||
    typeof message.text !== "string" ||
    message.text.length > TEXT_MAX ||
    !isIndex(message.start) ||
    !isIndex(message.end) ||
    message.start > message.text.length ||
    message.end > message.text.length ||
    !isNoteFormatRequest(message.action) ||
    !hasUsablePairs(message)
  ) {
    log("原稿（note）：記法の頼みの形が合わないので答えませんでした");
    return;
  }
  const refusal = noteFormatRefusal(message.text, message.start, message.end, message.action);
  if (refusal !== undefined) {
    post({ type: "noteFormatted", seq: message.seq, note: refusal });
    return;
  }
  const done = applyNoteFormat(message.text, message.start, message.end, message.action, message.pairs);
  post({ type: "noteFormatted", seq: message.seq, ...done });
}

/**
 * 題の欄の頼みに答える。足すのは `# 題` の1行だけ（`core/noteTitle.ts` の `insertNoteTitle`）。
 * 足せないとき（合本・題が空）は本文を返さず、理由だけを返す（画面は何も当てない）
 */
function answerNoteTitle(
  message: NoteTitleIncoming,
  post: (reply: Record<string, unknown>) => void,
  log: (text: string) => void
): void {
  if (
    !isIndex(message.seq) ||
    typeof message.text !== "string" ||
    message.text.length > TEXT_MAX ||
    typeof message.title !== "string" ||
    message.title.length > TITLE_MAX
  ) {
    log("原稿（note）：題の欄の頼みの形が合わないので答えませんでした");
    return;
  }
  const done = insertNoteTitle(message.text, message.title);
  if (!done) {
    post({
      type: "noteFormatted",
      seq: message.seq,
      note: "題を入れられませんでした（題が空か、何話も入ったファイルです）",
    });
    return;
  }
  post({ type: "noteFormatted", seq: message.seq, ...done });
}

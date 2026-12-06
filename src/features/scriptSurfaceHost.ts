/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3）の、拡張機能の側の受け答え。
 *
 * 画面は本文を渡して「この行をどう替えるか」「場面をどう移すか」を訊き、返ってきた
 * 行・本文を**自分の打った字と同じ道**（`postEdit` → 文書へ変わった所だけを当てる。
 * `computeMinimalEdit`・`editQueue`）で送る。ここは答えるだけで、文書にもファイルにも
 * 書かない——書く道を2つに増やすと、取り消し・変換中の守り・届かなかった字の控えが
 * 片方にしか効かなくなる。
 *
 * 読み分け・切り替え・移しの決まりは `core/scriptSurface.ts`（純粋関数）にある。
 * 画面の台本へ写さない。
 */

import type { ScriptSwitchKind } from "../core/scriptReading";
import {
  caretAfterScriptSwitch,
  moveScriptScene,
  readScriptSurface,
  scriptRoleCandidates,
  scriptSwitchLine,
  scriptTabCycle,
} from "../core/scriptSurface";

/** 画面から届く用件（脚本の面だけが送る） */
export type ScriptSurfaceIncoming =
  | { type: "scriptRead"; seq: number; text: string }
  | { type: "scriptRoles"; seq: number; text: string; line: number }
  | {
      type: "scriptSwitch";
      seq: number;
      line: string;
      to: ScriptSwitchKind;
      role?: string;
      caret: number;
      tab?: boolean;
    }
  | { type: "scriptMove"; seq: number; text: string; from: number; to: number };

const SCRIPT_SURFACE_TYPES = new Set(["scriptRead", "scriptRoles", "scriptSwitch", "scriptMove"]);

/** 画面から届く本文の長さの上限（4万字の台本の数十倍。これを超えるものは受けない） */
const TEXT_MAX = 2_000_000;
/** 1行の長さの上限 */
const LINE_MAX = 20_000;

const SWITCH_KINDS: readonly ScriptSwitchKind[] = ["hashira", "togaki", "serifu", "cue"];

/** 脚本の面の用件か（型の名前だけを見る。中身は `answerScriptSurface` が確かめる） */
export function isScriptSurfaceMessage(message: unknown): message is ScriptSurfaceIncoming {
  return (
    typeof message === "object" &&
    message !== null &&
    SCRIPT_SURFACE_TYPES.has(String((message as { type?: unknown }).type))
  );
}

export interface ScriptSurfaceContext {
  /** 作品の設定資料の人物の呼び名（引けなければ空） */
  characterNames(): Promise<string[]>;
  /** 画面へ返す */
  post(message: Record<string, unknown>): void;
  /** 記録に残す（受けなかった理由など。本文は書かない） */
  log(text: string): void;
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * 画面の用件に答える。**画面から届く値を信用しない**——形の合わないものには答えず、
 * 記録だけ残す（画面は答えが来なければ何も当てない）。
 */
export async function answerScriptSurface(
  message: ScriptSurfaceIncoming,
  context: ScriptSurfaceContext
): Promise<void> {
  if (!isIndex(message.seq)) return;
  switch (message.type) {
    case "scriptRead": {
      if (!isText(message.text, TEXT_MAX)) {
        context.log("脚本の面：読み分けを頼まれた本文の形が合わないので答えませんでした");
        return;
      }
      const reading = readScriptSurface(message.text, await context.characterNames());
      context.post({ type: "scriptReading", seq: message.seq, ...reading });
      return;
    }
    case "scriptRoles": {
      if (!isText(message.text, TEXT_MAX) || !isIndex(message.line)) return;
      const found = scriptRoleCandidates(
        message.text,
        await context.characterNames(),
        message.line
      );
      context.post({ type: "scriptRoleList", seq: message.seq, ...found });
      return;
    }
    case "scriptSwitch": {
      if (
        !isText(message.line, LINE_MAX) ||
        !SWITCH_KINDS.includes(message.to) ||
        !isIndex(message.caret) ||
        (message.role !== undefined && !isText(message.role, 64))
      ) {
        context.log("脚本の面：行の種類の切り替えの頼みの形が合わないので答えませんでした");
        return;
      }
      if (message.tab === true) {
        // 空の行の頭の Tab：次の種類は、いまの行の印で決まる（画面が決めた to は使わない）
        const cycled = scriptTabCycle(message.line, message.role);
        if (!cycled) {
          context.post({ type: "scriptSwitched", seq: message.seq });
          return;
        }
        if (cycled.line === undefined) {
          context.post({ type: "scriptSwitched", seq: message.seq, to: cycled.to, needsRole: true });
          return;
        }
        context.post({
          type: "scriptSwitched",
          seq: message.seq,
          to: cycled.to,
          after: cycled.line,
          caret: caretAfterScriptSwitch(message.line, cycled.line, message.caret),
        });
        return;
      }
      const after = scriptSwitchLine(message.line, message.to, message.role);
      if (after === undefined) {
        context.post({
          type: "scriptSwitched",
          seq: message.seq,
          to: message.to,
          ...(message.to === "serifu" ? { needsRole: true } : {}),
        });
        return;
      }
      context.post({
        type: "scriptSwitched",
        seq: message.seq,
        to: message.to,
        after,
        caret: caretAfterScriptSwitch(message.line, after, message.caret),
      });
      return;
    }
    case "scriptMove": {
      if (!isText(message.text, TEXT_MAX) || !isIndex(message.from) || !isIndex(message.to)) {
        context.log("脚本の面：場面の移しの頼みの形が合わないので答えませんでした");
        return;
      }
      const moved = moveScriptScene(message.text, message.from, message.to);
      context.post(
        moved
          ? {
              type: "scriptMoved",
              seq: message.seq,
              text: moved.text,
              start: moved.start,
              lines: moved.movedLines,
            }
          : { type: "scriptMoved", seq: message.seq }
      );
      return;
    }
  }
}

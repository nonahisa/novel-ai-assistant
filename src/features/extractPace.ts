import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { cancelItem } from "../views/dialogs";

/**
 * 作品全体の設定一括抽出の送り方（作者の答え 2026-12-24。設計書6.17.2「速く／ていねいに」）。
 *
 * - `fast`：短い話を、入るだけまとめて1回で送る（これまでの形）
 * - `careful`：1話ずつ送る。同じ頼み方・同じモデルでも、まとめると拾い漏れが増えるため
 */
export type ExtractPace = "fast" | "careful";

export const EXTRACT_PACE_LABELS: Record<ExtractPace, string> = {
  fast: "速く",
  careful: "ていねいに",
};

/** 確認と記録に出す、選んだ送り方 */
export function describeExtractPace(pace: ExtractPace): string {
  return `${EXTRACT_PACE_LABELS[pace]}（${pace === "careful" ? "1話ずつ" : "まとめて"}）`;
}

/** 1つの送り方で、これから送る量 */
export interface ExtractPacePlan {
  /** まだ送っていない回数。0 なら、控えの答えだけで済む */
  pending: number;
  /** 「目安 4 分程度（…）」。出せなければ undefined */
  time: string | undefined;
}

/**
 * どちらで送るかを訊く。**そのつど訊く**（処理量の確認の「以降は訊かない」とは別）。
 * @returns 選ばずに閉じたら undefined
 */
export async function askExtractPace(
  work: WorkEntry,
  plans: Record<ExtractPace, ExtractPacePlan>,
  options: {
    /** 送る回数を出すか。クラウドのAIは、回数が料金と無料枠に効く */
    showCalls: boolean;
  }
): Promise<ExtractPace | undefined> {
  const describe = ({ pending, time }: ExtractPacePlan): string =>
    pending === 0
      ? "処理済み（AIは呼びません）"
      : [time ?? "目安は出せません", options.showCalls ? `${pending}回送信` : ""].filter(Boolean).join("・");
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: EXTRACT_PACE_LABELS.fast,
        description: describe(plans.fast),
        detail: "短い話は、数話ずつまとめて読みます",
        pace: "fast" as const,
      },
      {
        label: EXTRACT_PACE_LABELS.careful,
        description: describe(plans.careful),
        detail: "1話ずつ読みます。人物や場所の拾い漏れが減ります",
        pace: "careful" as const,
      },
      cancelItem(),
    ],
    { title: `設定資料の抽出：「${work.title}」`, placeHolder: "読み方", ignoreFocusOut: true }
  );
  return picked && "pace" in picked ? picked.pace : undefined;
}

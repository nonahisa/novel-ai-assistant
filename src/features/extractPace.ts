import type { WorkEntry } from "../models/types";
import { cancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";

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
  /** 前に送って、答えの控えがある回数 */
  done: number;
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
    /** 未保存の話があるか。保存すると中身が変わり、その話は済んでいても送り直す */
    unsaved: boolean;
  }
): Promise<ExtractPace | undefined> {
  const describe = (plan: ExtractPacePlan, other: ExtractPacePlan): string => {
    if (plan.pending === 0) {
      return options.unsaved ? "処理済み（未保存の話は、保存してから読み直します）" : "処理済み（AIは呼びません）";
    }
    return [
      plan.time ?? "目安は出せません",
      options.showCalls ? `${plan.pending}回送信` : "",
      // もう片方の読み方で済んでいる分は使えない（答えの控えは、送った塊ごと）
      other.done > plan.done ? "済んだ話も読み直します" : "",
    ]
      .filter(Boolean)
      .join("・");
  };
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: EXTRACT_PACE_LABELS.fast,
        description: describe(plans.fast, plans.careful),
        detail: "短い話は、数話ずつまとめて読みます",
        pace: "fast" as const,
      },
      {
        label: EXTRACT_PACE_LABELS.careful,
        description: describe(plans.careful, plans.fast),
        detail: "1話ずつ読みます。人物や場所の拾い漏れが減ります",
        pace: "careful" as const,
      },
      cancelItem(),
    ],
    { title: `設定資料の抽出：「${work.title}」`, placeHolder: "読み方", ignoreFocusOut: true }
  );
  return picked && "pace" in picked ? picked.pace : undefined;
}

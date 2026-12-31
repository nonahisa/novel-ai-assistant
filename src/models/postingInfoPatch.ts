import { POSTING_SITES, WORK_COMPLETIONS, type PostingSiteId, type WorkCompletion } from "./posting";

/** 作品情報の直しの形（設計書6.68.10）。画面から届く知らせと、外部AIの案が同じ形を使う */

/** サイトごとに直せる欄 */
export const WORK_INFO_FIELDS = ["workUrl", "workId", "genre", "tags"] as const;
export type WorkInfoField = (typeof WORK_INFO_FIELDS)[number];

export const WORK_INFO_FIELD_LABELS: Readonly<Record<WorkInfoField, string>> = {
  workUrl: "作品ページ",
  workId: "作品の番号",
  genre: "ジャンル",
  tags: "タグ",
};

/** 出していた（置いたときの）値と、新しい値。タグは空白で区切った字 */
export interface WorkInfoChange {
  from: string;
  to: string;
}
export type WorkInfoSitePatch = Partial<Record<WorkInfoField, WorkInfoChange>>;

const MAX_TEXT = 4000;

/** 形の合わないもの・変える欄の無いものは null */
export function readWorkInfoSitePatch(raw: unknown): WorkInfoSitePatch | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const patch: WorkInfoSitePatch = {};
  for (const field of WORK_INFO_FIELDS) {
    const change = value[field];
    if (change === undefined) continue;
    if (typeof change !== "object" || change === null) return null;
    const { from, to } = change as Record<string, unknown>;
    if (!isShortText(from) || !isShortText(to)) return null;
    patch[field] = { from, to };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function isShortText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT;
}

export function readPostingSiteId(value: unknown): PostingSiteId | undefined {
  return POSTING_SITES.find((info) => info.id === value)?.id;
}

/** undefined は「形が違う」。null は「決めない」 */
export function readCompletionOrNull(value: unknown): WorkCompletion | null | undefined {
  if (value === null) return null;
  return WORK_COMPLETIONS.find((one) => one === value);
}

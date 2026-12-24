import { isRecord } from "./isRecord";

/**
 * 2台で別々に書き換えた JSON を見比べるための部品（設計書5.5.18）。**純粋関数だけ。**
 *
 * 使うのは `settingsConflictRule.ts`（1件1ファイルの資料）と `keyedListMerge.ts`（1ファイルに
 * 一覧を持つ設定）。同じかどうかの見方が2つで違うと、片方が「同じ」とした中身をもう片方が書き直す。
 */

/** JSON のオブジェクトとして読む。読めなければ undefined（**直さない**。CLAUDE.md） */
export function parseRecord(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 時刻や日付を比べられる数にする。読めなければ undefined */
export function timeOf(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

/** 中身が同じか。**項目の並び順の違いを、値の違いと読まない** */
export function sameValue(left: unknown, right: unknown): boolean {
  return stableText(left) === stableText(right);
}

/** 項目名で並べ直したJSON。比較のためだけに使う */
export function stableText(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (!isRecord(inner)) return inner;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(inner).sort()) sorted[key] = inner[key];
    return sorted;
  });
}

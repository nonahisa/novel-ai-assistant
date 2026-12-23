/**
 * 走らなかった段の走らせ直しの印（設計書6.120.7）。
 *
 * 校正のまとめ実行・支援機能全工程実行で AI が使えずに走らなかった段を、
 * 走らせ直すときに命令の第2引数へ渡す。**走らせ直しも、ふだんと同じ命令を
 * `executeCommand` で呼ぶ**——関数を直に呼ぶと命令の包み（種類の関門・AI の
 * 関所・前提の関門・実行中の札・記録の書き先・終わりの知らせ）を通らず、
 * まとめ実行の最中にもう1本が重なって始まった。
 *
 * ## 外から来た値と取り違えない形
 *
 * 命令の第2引数には、ほかの入口からも値が届く。まとめ実行の段へ渡す
 * 「確認は済んでいる」の印（`{ suite: { confirmed: true } }`。前提の関門が
 * これを見て関門を飛ばす）、コマンドパレット・MCP からの任意の値である。
 * 原稿エディターのキーと詳細メニューの印は第1引数に `source` を持つ。
 * **この印はどれとも重ならない判別子（`kind`）だけで見分け、`suite` も
 * `source` も持たない。** 中の段の id は、その命令の段の一覧にあるものだけを通す。
 *
 * VS Code API に依存しない（試験で直に確かめるため）。
 */

import { isPathInside } from "./paths";

/** 印の判別子。ほかの印（`source`・`suite`）とは鍵の名前から違えてある */
export const SKIPPED_RERUN_KIND = "skippedAiRerun";

/** 命令の第2引数へ渡す形 */
export interface SkippedRerunArgs {
  readonly kind: typeof SKIPPED_RERUN_KIND;
  readonly ids: readonly string[];
  /** 校正のまとめ実行の「校正一括実行（この話）」から走らなかった分なら、その話の場所 */
  readonly episodeFile?: string;
}

/** 走らせ直しの印を作る（`extension.ts` が走らせ直しの3つの道で使う） */
export function skippedRerunArgs(
  ids: readonly string[],
  episodeFile?: string
): SkippedRerunArgs {
  return episodeFile === undefined
    ? { kind: SKIPPED_RERUN_KIND, ids: [...ids] }
    : { kind: SKIPPED_RERUN_KIND, ids: [...ids], episodeFile };
}

/**
 * 命令の第2引数の読み方。
 *
 * - `none`：走らせ直しの印ではない（ふだんの実行）
 * - `rerun`：走らせ直し。`ids` は段の一覧にあるものだけ（重なりを除き、来た順）
 * - `invalid`：印の形はしているが、走らせる段が読めない。**ふだんの実行へ落とさない**
 *   ——落とすと、走らなかった分だけのつもりが選ぶ画面から全部の段になる
 */
export type SkippedRerunRead<Id extends string> =
  | { readonly kind: "none" }
  | { readonly kind: "rerun"; readonly ids: readonly Id[]; readonly episodeFile?: string }
  | { readonly kind: "invalid" };

/**
 * 命令の第2引数から、走らせ直しの印を読む。
 *
 * @param allowedFor 走らせてよい段の id（まとめ実行は「この話」かどうかで一覧が違う）
 * @param workFolder 走らせる作品のフォルダー。印の話の場所がこの中に無ければ `invalid`
 *   （印は外からも作れる。作品の外の道を「この話」として校正の範囲へ渡さない）
 */
export function skippedRerunOf<Id extends string>(
  value: unknown,
  allowedFor: (episodeFile: string | undefined) => readonly Id[],
  workFolder: string
): SkippedRerunRead<Id> {
  if (typeof value !== "object" || value === null) return { kind: "none" };
  const candidate = value as { kind?: unknown; ids?: unknown; episodeFile?: unknown };
  if (candidate.kind !== SKIPPED_RERUN_KIND) return { kind: "none" };

  const episodeFile = candidate.episodeFile;
  if (episodeFile !== undefined && (typeof episodeFile !== "string" || episodeFile === "")) {
    return { kind: "invalid" };
  }
  if (episodeFile !== undefined && !isPathInside(workFolder, episodeFile)) {
    return { kind: "invalid" };
  }
  if (!Array.isArray(candidate.ids)) return { kind: "invalid" };

  const allowed = allowedFor(episodeFile);
  const ids: Id[] = [];
  for (const id of candidate.ids as readonly unknown[]) {
    if (typeof id !== "string") continue;
    const known = allowed.find((item) => item === id);
    if (known !== undefined && !ids.includes(known)) ids.push(known);
  }
  if (ids.length === 0) return { kind: "invalid" };
  return episodeFile === undefined
    ? { kind: "rerun", ids }
    : { kind: "rerun", ids, episodeFile };
}

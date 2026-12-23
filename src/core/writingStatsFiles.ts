import { WRITING_STATS_SCHEMA_VERSION, type DeviceWritingStats } from "../models/writingStats";
import { parseDeviceWritingStats } from "./writingStats";

/**
 * 執筆量の記録ファイルの読み方（設計書5.5.6・6.3）。**VS Code にも Node にも依存しない。**
 *
 * 記録は `.aiwriter/stats/<環境名>.json` に環境ごとに1つずつある。読み方を
 * `WritingStatsStore`（vscode のファイル操作）から切り出したのは、MCP の読む口
 * （`novel.read` の `kind: writingStats`。設計書6.87.24）が Node の `fs` で
 * **同じ読み方**をするため——写すと、壊れた記録の扱いや並び順が片方だけ変わる日が来る。
 *
 * ファイルを開くのは呼ぶ側。ここは「名前と中身の組」を受け取って、記録の並びにするだけ。
 */

/** 記録の置き場（`.aiwriter/` の下）。作品フォルダー内・同期対象 */
export const WRITING_STATS_DIR = "stats";

/** 記録のファイルとして読む名前か（`.json` だけ。ほかは黙って飛ばす） */
export function isWritingStatsFileName(name: string): boolean {
  return name.endsWith(".json");
}

/**
 * 記録のファイル1つを読む。**壊れていれば undefined**（例外を投げない）。
 *
 * 同期対象なので競合マーカーが混ざることがあり、ここで投げると統計が二度と開けなくなる。
 */
export function parseWritingStatsFile(text: string): DeviceWritingStats | undefined {
  try {
    return parseDeviceWritingStats(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * 先のバージョンが書いた、形の新しい記録か。`parseWritingStatsFile` は「壊れている」と同じ
 * undefined を返すが、こちらは壊れていないので、空で書き直してはいけない。
 */
export function isNewerWritingStatsFile(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const version = (value as Record<string, unknown>).schemaVersion;
  if (typeof version !== "string" && typeof version !== "number") return false;
  return Number.parseFloat(String(version)) > Number.parseFloat(WRITING_STATS_SCHEMA_VERSION);
}

/**
 * 全環境の記録を読む。**壊れた記録は黙って捨て、環境の名前の順に並べる**
 * （`WritingStatsStore.loadAll` と同じ）。
 */
export function collectWritingStats(
  files: Iterable<{ name: string; text: string }>
): DeviceWritingStats[] {
  const sets: DeviceWritingStats[] = [];
  for (const file of files) {
    if (!isWritingStatsFileName(file.name)) continue;
    const loaded = parseWritingStatsFile(file.text);
    if (loaded) sets.push(loaded);
  }
  return sets.sort((left, right) => left.deviceId.localeCompare(right.deviceId));
}

/**
 * 記録のファイルの変更が、**基準を置き直しただけ**か（日ごとの字数が変わっていない）。
 *
 * 字数が変わらない保存でも、基準（測った時刻）は書き直される（`writingStats.ts` の
 * `no_change`）。それを送っていない変更に数えると、保存しただけで「すべて同期」が
 * 記録と送信をする。**作者の決定（2026-12-05）でモバイル版の `isBaselineOnlyStatsChange`
 * （novel-ai-mobile の `writingStatsRecord.ts`）と同じ数え方にする。**
 *
 * - `before`：最後にそろえた版（HEAD）の中身。無ければ（初めての記録）日の記録が空なら基準だけ
 * - どちらかが読めない（壊れている）・端末が違うときは「基準だけ」と言わない（数える側に倒す）
 */
export function isBaselineOnlyStatsChange(before: string | undefined, after: string | undefined): boolean {
  if (after === undefined) return false;
  const next = parseWritingStatsFile(after);
  if (!next) return false;
  if (before === undefined) return next.days.length === 0;
  const prev = parseWritingStatsFile(before);
  if (!prev) return false;
  return prev.deviceId === next.deviceId && JSON.stringify(countedDays(prev.days)) === JSON.stringify(countedDays(next.days));
}

/**
 * 日の記録のうち、送る値打ちのある所だけ（比べるため）。保存の回数（`saves`）を外し、
 * ファイル別の内訳の増減も打った字も0の行を外し、そのうえで増減も打った字も0で
 * ほかに何も無い日を外す。**知らない項目は残す**（先の版が足した値の変わりは見落とさない）
 */
function countedDays(days: readonly DeviceWritingStats["days"][number][]): unknown[] {
  return days.flatMap((day) => {
    const { saves: _saves, files, ...rest } = day;
    const kept = files
      ? Object.fromEntries(Object.entries(files).filter(([, count]) => !(count.net === 0 && count.gross === 0)))
      : undefined;
    const out: Record<string, unknown> = { ...rest, ...(kept && Object.keys(kept).length > 0 ? { files: kept } : {}) };
    const onlyZero =
      Object.keys(out).every((key) => key === "date" || key === "net" || key === "gross") && out.net === 0 && out.gross === 0;
    return onlyZero ? [] : [out];
  });
}

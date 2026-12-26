import { formatJsonForFile, type JsonFileFormat } from "./jsonFileFormat";
import { mapLimit } from "./mapLimit";
import * as path from "./paths";

/**
 * 設定資料をまとめて保存する部品。人物（`characterStore.ts`）とほかの資料（`settingsStore.ts`）が同じものを使う。
 *
 * 1件ごとに「照らす → もう一度照らす → 置く」を通すので、1件ずつ待つと300件で数秒かかっていた（2026-12-26）。
 * **1件の中の順と確かめは変えず**、別々のファイルだけを並べて進める
 */

/** 同時に書く数。1件が一時ファイルの書き・読み直し・名前の変更で3〜5回待つので、読むとき（32）より少なくする */
const SAVE_TOGETHER = 8;

export interface SavedTogether<T> {
  saved: T[];
  failed: { item: T; error: unknown }[];
  /** 始めなかったもの */
  left: T[];
}

/**
 * 並べて保存する。**どれかが止まったら新しいものは始めず、始めたものは終わるまで待つ**
 * ——待たずに返すと、保存できたかどうかを言えないまま、裏で書き続ける。返す並びはどれも渡した順
 */
export async function saveTogether<T>(
  items: readonly T[],
  /** その件が書く・動かすファイル */
  filesOf: (item: T) => readonly string[],
  save: (item: T) => Promise<void>
): Promise<SavedTogether<T>> {
  let stopped = false;
  type End = { how: "saved" | "left" } | { how: "failed"; error: unknown };
  const ends = await mapLimit(items, haveSharedFile(items, filesOf) ? 1 : SAVE_TOGETHER, async (item): Promise<End> => {
    if (stopped) return { how: "left" };
    try {
      await save(item);
      return { how: "saved" };
    } catch (error) {
      stopped = true;
      return { how: "failed", error };
    }
  });
  const result: SavedTogether<T> = { saved: [], failed: [], left: [] };
  ends.forEach((end, index) => {
    if (end.how === "failed") result.failed.push({ item: items[index], error: end.error });
    else result[end.how].push(items[index]);
  });
  return result;
}

/** 同じファイルに触る2件があるか。並べると、後から来たほうが先の分を「外で書き換えられた」と読む */
function haveSharedFile<T>(items: readonly T[], filesOf: (item: T) => readonly string[]): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    for (const key of new Set(filesOf(item).map((file) => path.normalizeForComparison(file)))) {
      if (seen.has(key)) return true;
      seen.add(key);
    }
  }
  return false;
}

/**
 * 在るファイルが、もうその中身か（更新の時刻のほかは1字も違わないか）。同じなら書かなくてよい。
 *
 * **読んだ値どうしでなく、書くはずの字とファイルの字を比べる。** 値で比べると、知らない欄や書き方の違いを
 * 「同じ」と読み、書けば直るはずの形が残る
 */
export function holdsSameRecord(
  current: Uint8Array,
  record: { updatedAt: string },
  format: JsonFileFormat
): boolean {
  const text = new TextDecoder().decode(current);
  try {
    const { updatedAt } = JSON.parse(text) as { updatedAt?: string };
    return formatJsonForFile({ ...record, updatedAt }, format) === text;
  } catch {
    return false;
  }
}

/** 知らせに並べる名前の数。全部の名前はログに残す */
const NAMES_SHOWN = 5;

function listNames(names: readonly string[]): string {
  const rest = names.length - NAMES_SHOWN;
  return names.slice(0, NAMES_SHOWN).map((name) => `「${name}」`).join("") + (rest > 0 ? `ほか${rest}件` : "");
}

/** 途中で止まったときに、わけの文のあとへ足す文（届いていない物が先）。1件だけの保存なら、わけの文で足りるので空 */
export function describePartialSave(notSaved: readonly string[], saved: readonly string[]): string {
  if (notSaved.length + saved.length < 2) return "";
  return [
    ...(notSaved.length > 0 ? [` まだ保存していないもの：${listNames(notSaved)}。`] : []),
    ...(saved.length > 0 ? [` 保存できたもの：${listNames(saved)}。`] : []),
  ].join("");
}

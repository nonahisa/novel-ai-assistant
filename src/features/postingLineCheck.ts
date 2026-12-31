// ログの書き先：呼ぶ側が向ける（投稿キットが作品のログへ向けてから呼ぶ）
import { logFailure } from "../core/logger";
import type { PostingSiteId } from "../models/posting";
import type { HelperMemory } from "./postingHelperPreference";

/**
 * 「どの話まで投稿済みか」の線を、このバージョンで確かめた作品とサイトの覚え（設計書6.68.3 の7）。
 *
 * 1.37.2 までは、公開済みの最後の話でなく直しに来た話を選んで付けた線が、正しい線と同じ形で残っている。見分けられない
 * ので、まとめて付けた記録しか無いサイトでは1回だけ訊き、答えをここに覚える。
 *
 * 置き場は保管庫（`globalState`）。無くしても、もう1台でも、もう1回訊くだけで済む。
 */
export const LINE_CHECKED_KEY = "novelai.postingLineChecked.v1";

let memory: HelperMemory | undefined;
let held: readonly string[] = [];

/** 保管庫を渡す（`extension.ts` の起動時に1回）。引数なしは覚えを空に戻す（試験用） */
export function usePostingLineMemory(next?: HelperMemory): void {
  memory = next;
  held = [];
}

function read(): readonly string[] {
  const raw = memory ? memory.get<unknown>(LINE_CHECKED_KEY, []) : held;
  return Array.isArray(raw) ? raw.filter((one): one is string => typeof one === "string") : [];
}

const keyOf = (workId: string, site: PostingSiteId): string => JSON.stringify([workId, site]);

export function isLineChecked(workId: string, site: PostingSiteId): boolean {
  return read().includes(keyOf(workId, site));
}

/** 書けなくても投稿は止めない（次にもう1回訊くだけ） */
export async function rememberLineChecked(workId: string, sites: readonly PostingSiteId[]): Promise<void> {
  const now = read();
  const added = sites.map((site) => keyOf(workId, site)).filter((key) => !now.includes(key));
  if (added.length === 0) return;
  held = [...now, ...added];
  try {
    await memory?.update(LINE_CHECKED_KEY, held);
  } catch (error) {
    logFailure("投稿済みの線を確かめた覚え", { 内容: error instanceof Error ? error.message : String(error) });
  }
}

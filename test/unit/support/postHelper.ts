import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 投稿ヘルパー（別のリポジトリ `novel-post-helper`）の本物の部品を読む。**読むだけ。**
 *
 * 場所は環境変数 `NOVELAI_POST_HELPER_DIR`、無ければ親フォルダーをたどって探す。
 * 見つからない環境（CI など）では undefined を返し、呼ぶ側がその組だけ飛ばす。
 */
export function requirePostHelper<T>(file: string): T | undefined {
  const relative = path.join("common", file);
  const candidates = [process.env.NOVELAI_POST_HELPER_DIR ?? ""];
  let folder = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 12; depth++) {
    candidates.push(path.join(folder, "novel-post-helper"));
    folder = path.dirname(folder);
  }
  const found = candidates.find((candidate) => candidate !== "" && existsSync(path.join(candidate, relative)));
  if (!found) return undefined;
  return createRequire(import.meta.url)(path.join(found, relative)) as T;
}

export interface HelperEnvelopeApi {
  parseEnvelope(text: unknown):
    | { ok: true; envelope: Record<string, unknown> }
    | { ok: false; reason: string; detail?: string };
}

export interface HelperPublishAtMoment {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  time: number;
}

export interface HelperPublishAtApi {
  parsePublishAt(value: unknown): HelperPublishAtMoment | null;
  checkPublishAt(
    moment: HelperPublishAtMoment,
    now: Date,
    rule?: { stepMinutes?: number; maxDays?: number }
  ): { ok: true } | { ok: false; reason: string; stepMinutes?: number; lastDate?: string };
  labelOf(moment: HelperPublishAtMoment, now: Date): string;
}

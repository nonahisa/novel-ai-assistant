// ログの書き先：作品ごと（`useLogFile(work.folderPath)`）
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { AIError } from "../ai/types";
import { resolveOutputTokensForPlanning, resolveOutputTokensForSend } from "../ai/outputLimit";
import { checkNoteCoverDesign, noteCoverMood } from "../core/noteCover";
import {
  buildNoteCoverPrompt,
  NOTE_COVER_SCHEMA,
  NOTE_COVER_SYSTEM_PROMPT,
  NOTE_COVER_VERSION,
} from "../prompts/noteCover";
import { withCancellableProgress } from "../views/progress";
import { confirmPaidUsage, confirmProviderReachable } from "./aiConnectivity";
import { reportAIError } from "./reportAIError";
import { logFailure, logStep, responseExcerptForLog, useLogFile } from "../core/logger";
import type { NoteCoverAiOutcome } from "./noteCoverHost";

/**
 * 扉絵の配色を AI に頼む（P-56。設計書6.122）。
 *
 * **送るのは記事の題と雰囲気の語だけ**（本文は送らない）。題は拡張機能の側が原稿から決めたもの
 * （画面から届いた字は送らない——「本文は送らない」を画面しだいにしない）。
 *
 * - いま使っている AI（設定の割当）へ頼む。手元の Ollama などなら外へは出ない
 * - クラウドの AI のときは、ほかの機能と同じ「外へ送る」「料金」の確認を通す
 * - 答えは `checkNoteCoverDesign` が確かめ、だめなら既定の配色へ落とす（`source: "fallback"`）
 * - 失敗は種類ごとの次の一手を `reportAIError` が出す。答えが読めないときは既定の配色へ落とす
 *
 * @param fallbackIndex 落とすときの既定の配色の番号（画面でいま出している次のもの）
 */
export async function askNoteCoverDesign(
  registry: AIRegistry,
  work: WorkEntry,
  input: { title: string; mood: unknown; fallbackIndex: number }
): Promise<NoteCoverAiOutcome> {
  useLogFile(work.folderPath);
  const mood = noteCoverMood(input.mood);
  const actionLabel = "扉絵の配色";

  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return { kind: "cancelled" };
  if (!(await confirmProviderReachable(resolved.provider, actionLabel, resolved.model))) {
    return { kind: "cancelled" };
  }
  const ok = await confirmPaidUsage(resolved.provider, {
    actionLabel,
    remember: { id: "ai.paid.noteCover" },
    work,
    model: resolved.model,
    calls: 1,
    sends: mood ? "記事の題と雰囲気の語" : "記事の題",
    bodyNotSent: true,
    more: ["AI が決めるのは配色と図案と題字の置き場だけです。絵は描きません。"],
  });
  if (!ok) return { kind: "cancelled" };

  type Raw = { kind: "text"; text: string; truncated: boolean } | { kind: "cancelled" } | { kind: "error"; error: unknown };
  const raw: Raw = await withCancellableProgress("扉絵の配色を AI に頼んでいます", async (_progress, token) => {
    const controller = new AbortController();
    token.onCancellationRequested(() => controller.abort());
    logStep(
      `扉絵の配色を開始: ${work.title} / ${resolved.provider.displayName} / ${resolved.model} / v${NOTE_COVER_VERSION}`
    );
    try {
      const response = await resolved.provider.generate({
        systemPrompt: NOTE_COVER_SYSTEM_PROMPT,
        userPrompt: buildNoteCoverPrompt({ title: input.title, mood }),
        model: resolved.model,
        // 頼み直すたびに少し違う配色が出てよい（［AI に配色を頼む］を押し直す使い方）
        temperature: 0.7,
        maxOutputTokens: resolveOutputTokensForSend(resolved.provider.id, resolved.model, "note_cover"),
        plannedOutputTokens: resolveOutputTokensForPlanning(resolved.provider.id, resolved.model, "note_cover"),
        jsonSchema: NOTE_COVER_SCHEMA as unknown as object,
        disableThinking: true,
        meta: { feature: "note_cover", workFolder: work.folderPath },
        signal: controller.signal,
      });
      return { kind: "text", text: response.text, truncated: response.truncated === true };
    } catch (error) {
      if (error instanceof AIError && error.kind === "aborted") return { kind: "cancelled" };
      return { kind: "error", error };
    }
  });

  if (raw.kind === "cancelled") return { kind: "cancelled" };
  if (raw.kind === "error") {
    // 本文の記録と、種類ごとの次の一手は reportAIError が出す（ログにも残す）
    reportAIError(actionLabel, raw.error, resolved.provider.id);
    return { kind: "failed" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.text);
  } catch (error) {
    // 読めない答えは既定の配色へ落とす（理由と応答はログへ。黙って落とさない）
    logFailure("扉絵の配色の答えを読み取れませんでした", {
      理由: error instanceof Error ? error.message : String(error),
      切れた: raw.truncated ? "出力上限で切れました" : "いいえ",
      応答: responseExcerptForLog(raw.text),
    });
    parsed = undefined;
  }
  const checked = checkNoteCoverDesign(parsed, input.fallbackIndex);
  for (const note of checked.notes) logStep(`扉絵の配色の検算：${note}`);
  return { kind: "done", design: checked.design, source: checked.source };
}

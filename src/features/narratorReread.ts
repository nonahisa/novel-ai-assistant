import type { AIProvider } from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { CustomFieldStore } from "../core/customFieldStore";
import { missingNarratorExcerpts, type MissingNarrator } from "../core/missingNarrator";
import { enrichForeignNarratorOf, workNarratorContextOf } from "../core/sceneNarrators";
import { applyCharacterEdits, toRecordEdits } from "../core/settingsEdit";
import {
  checkEnrichProposals,
  describeEnrichTarget,
  parseEnrichResult,
} from "../core/settingsEnrichCheck";
import { KIND_LABELS } from "../core/settingsSummary";
import type { Character } from "../models/character";
import type { WorkEntry } from "../models/types";
import { SETTINGS_ASSISTANT_SYSTEM_PROMPT } from "../prompts/settingsChat";
import {
  buildEnrichPrompt,
  buildEnrichSchema,
  SETTINGS_ENRICH_TEMPERATURE,
} from "../prompts/settingsEnrich";
import { withAiTurnProgress } from "./aiTurn";

/**
 * コードが登録した「語り手（僕）」の設定だけを、AI に1回で読ませる（作者の答え
 * 2026-12-29。D0162 の②。設計書6.5.9）。
 *
 * 頼み方と検算は設定資料の「AIで再読込」（P-20）と同じ。**入れるのは空欄だけ**
 * ——この記録は作ったばかりで、作者の書いた値はまだ無い。
 * 読めなくても登録は残す（呼ぶ側が、手で「AIで再読込」できることを知らせる）。
 */
export async function rereadMissingNarrator(input: {
  work: WorkEntry;
  provider: AIProvider;
  model: string;
  record: Character;
  missing: MissingNarrator;
  /** 今回の結果を含む、作品の人物 */
  characters: readonly Character[];
}): Promise<{ record: Character; filled: number } | "cancelled" | "unreadable"> {
  const { work, provider, model, record, missing } = input;
  const characters = [...input.characters];
  const customFields = await new CustomFieldStore(work).loadFields();
  const excerpts = missingNarratorExcerpts(missing);
  if (excerpts.length === 0) return "unreadable";
  const context = workNarratorContextOf(
    missing.allSources.map((source) => source.text).join("\n"),
    characters
  );
  const userPrompt = buildEnrichPrompt({
    workTitle: work.title,
    kind: "character",
    target: {
      kindLabel: KIND_LABELS.character,
      name: record.name,
      currentSettings: describeEnrichTarget("character", record, {
        customFields,
        characters,
        people: characters,
      }),
    },
    excerpts,
    customFields,
    foreignNarrator: enrichForeignNarratorOf(
      record,
      excerpts,
      missing.allSources,
      context,
      characters
    ),
  });

  let cancelled = false;
  let text = "";
  await withAiTurnProgress(
    `「${record.name}」の設定を読んでいます`,
    {
      label: "設定資料の抽出",
      onCancelled: () => (cancelled = true),
    },
    async (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });
      try {
        const result = await provider.generate({
          systemPrompt: SETTINGS_ASSISTANT_SYSTEM_PROMPT,
          userPrompt,
          model,
          temperature: SETTINGS_ENRICH_TEMPERATURE,
          maxOutputTokens: resolveOutputTokensForSend(provider.id, model, "settings_enrich"),
          plannedOutputTokens: resolveOutputTokensForPlanning(
            provider.id,
            model,
            "settings_enrich"
          ),
          jsonSchema: buildEnrichSchema("character", customFields),
          disableThinking: true,
          signal: controller.signal,
          meta: { feature: "settings_enrich", workFolder: work.folderPath },
        });
        if (!result.truncated) text = result.text;
      } catch (error) {
        // 中止で投げたものは失敗と数えない。ほかは呼ぶ側が記録する
        if (!cancelled) throw error;
      }
    }
  );
  if (cancelled) return "cancelled";
  const parsed = parseEnrichResult(text);
  if (!parsed) return "unreadable";

  const { proposals } = checkEnrichProposals({
    kind: "character",
    record,
    customFields,
    parsed,
    excerptText: excerpts.map((excerpt) => excerpt.text).join("\n"),
    knownChapters: missing.knownChapters,
    sources: missing.allSources,
  });
  const edits: Record<string, string> = {};
  for (const { field, after, fillsBlank } of proposals) {
    if (fillsBlank) edits[field.custom ? `custom:${field.key}` : field.key] = after;
  }
  const filled = Object.keys(edits).length;
  return {
    record:
      filled > 0
        ? applyCharacterEdits(record, toRecordEdits(edits), {
            authorConfirmed: false,
            characters,
          })
        : record,
    filled,
  };
}

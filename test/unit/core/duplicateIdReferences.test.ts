import { readdirSync, readFileSync } from "node:fs";
import * as nodePath from "node:path";
import { describe, expect, test } from "vitest";

/**
 * 番号を持つ欄が型に増えたとき、番号の重なりの直し（`duplicateIds.ts` の `rulesFor`）へ
 * 足し忘れないための見張り。
 *
 * 足し忘れると、番号を替えた資料を指していた記録が、黙って別の人物を指したまま残る。
 * **ここで落ちたら**、その欄が資料（人物・能力・組織・場所・世界観・伏線）の番号を持つなら
 * `rulesFor` と `REFERENCES` へ、持たないなら `OTHERS` へ足す。
 */

/** 資料の番号を指す欄。`rulesFor` に入っている */
const REFERENCES = [
  "ability.ts:abilityId",
  "ability.ts:userIds",
  "character.ts:targetId",
  "ledgerProposal.ts:foreshadowId",
  "location.ts:targetId",
];

/** 資料の番号ではない欄 */
const OTHERS = [
  // 年表の時期・系統、投稿、指摘、予定、端末、AI の番号
  "finding.ts:findingId",
  "finding.ts:providerId",
  "jsonValidation.ts:timepointId",
  "ledgerProposal.ts:afterStepId",
  "ledgerProposal.ts:scheduleId",
  "ledgerProposal.ts:stepId",
  "posting.ts:siteEpisodeId",
  "posting.ts:workId",
  "proposal.ts:proposalId",
  "storyFact.ts:eventId",
  "timeline.ts:lineId",
  "timeline.ts:timepointId",
  "writingStats.ts:deviceId",
  // 実行のたびに組む照合の材料。ファイルには残らない
  "identity.ts:bodyId",
  "identity.ts:identityId",
  "identity.ts:personaId",
  // 異字同訓の表の番号（引数）
  "ijiDokunChoice.ts:groupId",
];

describe("番号を持つ欄の一覧", () => {
  test("models の「〜Id」の欄は、どちらかの一覧に入っている", () => {
    const folder = nodePath.resolve(__dirname, "../../../src/models");
    const found = new Set<string>();
    for (const name of readdirSync(folder).filter((entry) => entry.endsWith(".ts"))) {
      const text = readFileSync(nodePath.join(folder, name), "utf8");
      for (const match of text.matchAll(/\b(\w+Ids?)\??: (?:string|readonly string|ReadonlyArray)/g)) {
        found.add(`${name}:${match[1]}`);
      }
    }
    expect([...found].sort()).toEqual([...REFERENCES, ...OTHERS].sort());
  });
});

import { expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { applyCharacterUnify } from "../../../src/core/characterPairDecision";
import { undoPairDecision } from "../../../src/core/characterPairUndo";
import { CharacterStore } from "../../../src/core/characterStore";
import { emptyCharacter } from "../../../src/models/character";
import { memoryPendingStore } from "../support/memoryCharacterStore";
import { twoMachinesTemplate, useRealFilesAndScreen } from "../support/twoMachines";

useRealFilesAndScreen();
const template = twoMachinesTemplate("作品が置き場");

test("［戻す］の途中で残すほうのファイルが無くなったら、本物の置き場でも、無いと言って控えの場所を出す", { timeout: 60_000 }, async () => {
  const two = template.copy();
  fs.rmSync(nodePath.join(two.here.work, "設定/characters"), { recursive: true });
  const store = new CharacterStore(two.work);
  await store.saveAll([emptyCharacter("char_001", "太志"), emptyCharacter("char_002", "タイシ")]);
  const { characters } = await store.loadAll();
  const [keep, absorb] = ["char_001", "char_002"].map((id) => characters.find((one) => one.id === id)!);
  const pending = memoryPendingStore([]);
  const applied = await applyCharacterUnify(store, keep, absorb, characters, { pending });
  store.replaceWithRetired = async (id) => {
    fs.rmSync(store.snapshotOf(id)!.filePath);
    throw Object.assign(new Error("置けませんでした。"), { persistenceState: "ambiguous" });
  };
  const outcome = await undoPairDecision(store, pending, applied.undo!);
  const message = outcome.kind === "broken" ? outcome.message : "";
  expect(message).toContain("いまの場所にありません");
  expect(message).not.toContain("まとめたまま残っています");
  expect(fs.existsSync(message.split("\n").at(-1)!)).toBe(true);
});

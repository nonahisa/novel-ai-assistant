/**
 * 回復先（本文・人物の書き換え前の退避）のフォルダーの名前。
 *
 * **`vscode` に触らない所に置く。** 書く口（`atomicWrite.ts`）は vscode に頼るが、名前は
 * 編集部へ渡す写しから外す決まり（`editorShareRules.ts`）でも使い、モバイル版も同じ名前で
 * 外す。`atomicWrite.ts` はここから再エクスポートする（写しを作らない）。
 */
export const RECOVERY_DIRECTORY_NAME = ".novelai-recovery";

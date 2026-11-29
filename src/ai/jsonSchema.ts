/**
 * 旧い道（v1.4.1 まで）。中身は `core/jsonSchema.ts` へ移した。
 *
 * **消さない。** モバイル版が v1.4.1 の道（`src/ai/jsonSchema`）で import して
 * いても割れないように、名前をそのまま出し直すだけにしてある。
 * 新しく書く側は `core/jsonSchema` を読む。
 */
export * from "../core/jsonSchema";

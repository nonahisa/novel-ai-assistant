/**
 * 旧い道（v1.4.1 まで）。中身は `core/imageInput.ts` へ移した。
 *
 * **消さない。** モバイル版が v1.4.1 の道（`src/ai/imageInput`）で import して
 * いても割れないように、名前をそのまま出し直すだけにしてある。
 * 新しく書く側は `core/imageInput` を読む。
 */
export * from "../core/imageInput";

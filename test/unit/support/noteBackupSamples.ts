import { readFileSync } from "node:fs";
import * as path from "node:path";

/**
 * note のバックアップの封筒の見本（`novelai-note-backup`）。
 *
 * **写し元**：投稿ヘルパーのリポジトリ（novel-post-helper）の `docs/envelopes/novelai-note-backup/` の5つを、
 * 1バイトも変えずに写した（2026-12-24。ヘルパー bec6383）。ヘルパーの本物の組み立てから作られていて、名前・番号・
 * 本文は架空。形が変わったら写し直す（決まりはヘルパーの設計書「4.9の3」）。
 */
const FOLDER = path.resolve(__dirname, "../../fixtures/novelai-note-backup");

export type NoteBackupSampleName = "article" | "article-minimal" | "list" | "magazines" | "magazine-partial";

/** 見本の字（クリップボードに入っている形のまま） */
export function noteBackupSample(name: NoteBackupSampleName): string {
  return readFileSync(path.join(FOLDER, `${name}.json`), "utf8");
}

/** 見本の一部だけを変えた封筒。`undefined` を渡した欄は外す */
export function noteBackupVariant(name: NoteBackupSampleName, change: Record<string, unknown>): string {
  return JSON.stringify({ ...(JSON.parse(noteBackupSample(name)) as Record<string, unknown>), ...change });
}

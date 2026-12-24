import { parseAbility, parseAbilitySystem } from "../models/ability";
import { CHAPTERS_FILE, parseChapterSet } from "../models/chapter";
import { parseCharacter } from "../models/character";
import { parseCustomFieldSet } from "../models/customField";
import { parseForeshadow } from "../models/foreshadow";
import { parseLocation } from "../models/location";
import { parseOrganization } from "../models/organization";
import { parsePostingLedger, POSTING_FILE } from "../models/posting";
import { parseScheduleFile, SCHEDULE_FILE } from "../models/schedule";
import { parseSynopsisSet } from "../models/synopsis";
import { parseTimeline } from "../models/timeline";
import { parseWorldItem } from "../models/world";

/**
 * 設定資料を、製品がふだん読むのと同じ関数で読めるか（設計書5.5.18）。
 *
 * 2台の変更を欄ごとに合わせると、どちらの側も正しいのに、合わせた結果だけが読めない形になりうる
 * （年表で、片側が消した時期へもう片側が話を置いた形。無い時期を指すので、年表ごと読めなくなる）。
 * **読めない中身を置く前に見つけて、作者に訊く。** 読んだ答えは使わない（知らない欄が落ちる）。
 */

/** 1件1ファイルの資料。番号の頭で見分ける */
const RECORD_READERS: ReadonlyArray<readonly [string, (raw: unknown) => unknown]> = [
  ["char_", parseCharacter],
  ["abil_", parseAbility],
  ["loc_", parseLocation],
  ["org_", parseOrganization],
  ["world_", parseWorldItem],
  ["foreshadow_", parseForeshadow],
];

/** 1ファイルに一覧を持つ台帳。ファイル名で見分ける（設定フォルダーの直下にある） */
const LEDGER_READERS: ReadonlyMap<string, (raw: unknown) => unknown> = new Map<
  string,
  (raw: unknown) => unknown
>([
  ["timeline.json", parseTimeline],
  ["chapter_synopses.json", parseSynopsisSet],
  ["custom_fields.json", parseCustomFieldSet],
  ["ability_system.json", parseAbilitySystem],
  [CHAPTERS_FILE, parseChapterSet],
  [SCHEDULE_FILE, parseScheduleFile],
  [POSTING_FILE, parsePostingLedger],
]);

/** @returns 読み手が読めなければ false。読み手を知らない資料は true（確かめようが無い） */
export function isReadableSettings(
  filePath: string | undefined,
  value: Record<string, unknown>
): boolean {
  const id = value.id;
  const name = filePath?.split(String.fromCharCode(92)).join("/").split("/").pop() ?? "";
  const read =
    typeof id === "string"
      ? RECORD_READERS.find(([head]) => id.startsWith(head))?.[1]
      : LEDGER_READERS.get(name);
  if (!read) return true;
  try {
    read(value);
    return true;
  } catch {
    return false;
  }
}

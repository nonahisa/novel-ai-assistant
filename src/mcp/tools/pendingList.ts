import * as fs from "node:fs";
import * as nodePath from "node:path";
import { z } from "zod";
import { AIWRITER_DIR } from "../../models/types";
import { parseCharacter } from "../../models/character";
import {
  emptyCustomFieldSet,
  fieldsFor,
  parseCustomFieldSet,
  type CustomFieldSet,
} from "../../models/customField";
import type { FieldChange } from "../../core/characterDiff";
import {
  PENDING_DIR,
  pendingSourceLabel,
  type PendingUpdateSource,
} from "../../core/pendingUpdateFormat";
import {
  PENDING_KIND_SHORT_LABELS,
  PENDING_SETTINGS_DIR,
  PENDING_SETTINGS_KINDS,
  type PendingSettingsKind,
  type PendingSettingsRecord,
} from "../../core/pendingSettingsMerge";
import {
  STALE_REASON_LABELS,
  assembleCharacterReview,
  assembleSettingsReview,
  comparePendingCharacterUpdates,
  comparePendingSettingsUpdates,
  describeCharacterReviewItem,
  describeSettingsReviewItem,
  readPendingCharacterFile,
  readPendingSettingsFile,
  type PendingSettingsUpdate,
  type PendingUpdate,
  type StaleReason,
} from "../../core/pendingReview";
import type { SettingsKind } from "../../core/settingsSummary";
import {
  CUSTOM_FIELDS_FILE,
  FOLDER_INPUT,
  McpToolError,
  SETTINGS_SUBDIRS,
  readSettingsFile,
  readSettingsRecords,
} from "./shared";
import { PARSERS as RECORD_PARSERS, SUBDIRS as RECORD_SUBDIRS } from "./proposeRecord";
import { DEFAULT_FINDINGS_RETENTION_DAYS } from "../../core/findingPanelState";
import { findingList, type FindingListResult } from "./findingList";
import { listNarratorMovesFs, type NarratorMoveListResult } from "./narratorMoveFiles";
import { LEDGER_PROPOSE_KINDS, type LedgerProposeKind } from "./proposeLedger";
import {
  emptyPendingLedgerList,
  fitPendingLedgerList,
  readPendingLedgerFs,
  type PendingLedgerListResult,
} from "./pendingLedgerList";

/**
 * 承認待ちの更新案を読む（`pending.list`。0.85.1、作者の承認 2026-09-24）。
 *
 * 実機確認で「提案パネルに何が並ぶか」を確かめたいが、パネルはスクロール
 * しないと見えない（人物の案18件の下にある場所の案2件を探しきれなかった）。
 * そこで、**パネルと同じ組み立て**で並ぶものを外から読めるようにする。
 *
 * **組み立ては製品と同じ関数を通す**（`core/pendingReview.ts`）。どれを
 * 見せ、どれを古い案として片付けるか、差分に何が並ぶかを、ここで書き直さない
 * ——写すと、画面と外から読めるものが片方だけ直ってずれる。ここが持つのは
 * Node の `fs` でファイルを読むところだけ（製品は `vscode.workspace.fs`）。
 *
 * **読むだけ。** 承認・却下・片付け（古い案の削除）はしない。作者が
 * VS Code の「設定資料更新分反映」で決める。
 */

/** 返す件数の既定。一覧は会話の材料なので、必要なら絞って読み直してもらう */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

/** `source` の「出どころ無し」の呼び名。製品では抽出が積んだ案がこれ */
const EXTRACTION = "extraction";
type SourceName = typeof EXTRACTION | PendingUpdateSource;

export const PENDING_LIST_INPUT = {
  ...FOLDER_INPUT,
  kind: z
    .enum([
      "character",
      "ability",
      "organization",
      "location",
      "world",
      ...LEDGER_PROPOSE_KINDS,
      "finding",
    ])
    .optional()
    .describe(
      "種類で絞る（人物 character・能力 ability・組織 organization・場所 location・世界観 world・" +
        "外部AIが置いた台帳の案の章 chapter・伏線 foreshadow・予定の段 schedule・作品情報 postingInfo）。省略すると全部。" +
        "finding＝承認待ちの代わりに提案パネルの指摘（誤字脱字・推敲・矛盾など）を状態つきで返す（未処理・採用・却下・期限切れ・陳腐化。出どころとモデルごとの集計つき）"
    ),
  source: z
    .enum([EXTRACTION, "plot", "chat", "external", "fact"])
    .optional()
    .describe(
      "出どころで絞る（extraction＝抽出・plot＝プロットから・chat＝相談から・external＝外部AIから・" +
        "fact＝事実の照合から（矛盾検知が本文から読んだ場所の所要時間））。省略すると全部"
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(MAX_LIMIT)
    .optional()
    .describe(`返す件数の上限（既定 ${DEFAULT_LIMIT}）。数える件数（counts）は絞る前のまま`),
  ledgerOffset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "台帳の案（ledgerProposals）だけの続きの位置（既定 0）。返事が大きいと途中で切り、ledgerProposals.next に次の値を返す"
    ),
  retentionDays: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .optional()
    .describe(
      `kind: finding のとき、期限切れと見なす日数（既定 ${DEFAULT_FINDINGS_RETENTION_DAYS}。0 は無期限）。作者が設定を変えていれば同じ値を渡すと画面と揃う`
    ),
};

export interface PendingListInput {
  folder: string;
  kind?: SettingsKind | LedgerProposeKind | "finding";
  source?: SourceName;
  limit?: number;
  ledgerOffset?: number;
  retentionDays?: number;
}

/**
 * `pending.list` の入口（2026-10-01）。
 *
 * **`kind: "finding"` なら提案パネルの指摘を読む**（`findingList`）。
 * 道具を新しく1本足さずにここへ載せたのは、どちらも「提案パネルに何が
 * 並ぶか」を外から読む口だから（設定資料の更新案も提案パネルに並ぶ）。
 * 道具の一覧は外部AIが繋ぐたびに読むので、1本ずつ増やすとその分だけ重くなる。
 * **許可の鍵は分ける**（`FINDING_LIST_KEY`）——指摘は原稿の引用を渡す。
 */
export function pendingListTool(input: PendingListInput & { kind: "finding" }): FindingListResult;
export function pendingListTool(input: PendingListInput): PendingListResult | FindingListResult;
export function pendingListTool(input: PendingListInput): PendingListResult | FindingListResult {
  if (input.kind === "finding") {
    return findingList({
      folder: input.folder,
      source: input.source,
      limit: input.limit ?? DEFAULT_LIMIT,
      retentionDays: input.retentionDays,
    });
  }
  return pendingList(input);
}

/**
 * 1件の状態。
 *
 * - `pending`：提案パネルに並ぶ（作者が採るか見送るかを決める）
 * - `stale`：古い案。**パネルには並ばず**、「更新分反映」を押すと片付けられる
 * - `blocked`：台帳のファイルが読めないため、製品が組み立てを見合わせている。
 *   読めないファイルを直すまでパネルに並ばない（片付けもされない）
 */
export type PendingListStatus = "pending" | "stale" | "blocked";

export interface PendingListItem {
  /** 保留ファイル（作品フォルダーからの相対） */
  file: string;
  recordKind: SettingsKind;
  /** 種類の呼び名（人物・能力・組織・場所・世界観） */
  kindLabel: string;
  id: string;
  name: string;
  /** 新しく作る案か（人物だけ） */
  creation: boolean;
  source: SourceName;
  /** 出どころの呼び名（製品の画面と同じ言葉。抽出は「抽出」） */
  sourceLabel: string;
  /** 提案の理由。無ければ null */
  reason: string | null;
  status: PendingListStatus;
  /** 古い案の理由（`status: "stale"` のときだけ） */
  staleReason?: string;
  /** 提案パネルの出どころの欄と同じ一行（`status: "pending"` のときだけ） */
  panelLine?: string;
  /**
   * 変わる欄（前 → 後）。**提案パネルと同じ差分**で、いまの台帳と
   * 取り込んだあとを比べたもの。`pending` のときだけ入る
   */
  changes: Array<{ label: string; before: string; after: string }>;
  /** 作者が退けた関係に当たって、案から外される関係（人物だけ） */
  skippedRejectedRelations?: Array<{ name: string; relation: string }>;
  /**
   * 作者が誤りとして落とした値に当たって、案から外される値（人物だけ。
   * 落とす前に置かれた案で起きる。2026-09-26）
   */
  skippedRejectedValues?: Array<{ field: string; value: string }>;
}

export interface PendingListResult {
  /** 承認待ちのファイルの数（読めないものを含む。絞る前） */
  total: number;
  /** 状態ごとの件数（絞る前） */
  counts: Record<PendingListStatus | "unreadable", number>;
  /** 種類ごとの件数（読めた案だけ。絞る前） */
  byKind: Partial<Record<SettingsKind, number>>;
  /** 絞ったあとの件数 */
  matched: number;
  /** 上限で切ったか */
  truncated: boolean;
  /** 並びは提案パネルと同じ（人物 → 人物以外、それぞれID順）。古い案・見合わせは後ろ */
  items: PendingListItem[];
  /** 読めない案（壊れたJSON・知らない形）。**製品も直さず残す** */
  unreadable: Array<{ file: string; message: string }>;
  /** 台帳が読めず、その種類の案の組み立てを見合わせているもの */
  blocked: Array<{ recordKind: SettingsKind; ledgerFiles: string[] }>;
  /**
   * 語り手の取り違えの移す案（`.aiwriter/pending-moves/`。設計書6.5.12、0.102.12）。
   * 提案パネルでは人物の案・人物以外の案のあとに並ぶ。**形が人物の案と違う**
   * （「どの値を主人公からどの人物へ」だけを持ち、書き換え後の姿を持たない）ので、
   * `items` には混ぜず別に返す。件数は `total`・`counts` に入れない。
   * 人物以外の種類（`kind`）や出どころ（`source`）で絞ったときは空
   */
  narratorMoves: NarratorMoveListResult;
  /**
   * 外部AIが置いた台帳の案（章立て・伏線・予定の段。`.aiwriter/pending-ledger/`。
   * 設計書6.87.24）。提案パネルの分類「章・伏線・予定・作品情報の案」に並ぶもの。
   * **形が設定資料の案と違う**（前→後の差分でなく、置いたときの値と入れる値）ので
   * `items` に混ぜず別に返す。件数は `total`・`counts` に入れない（移す案と同じ）。
   * 出どころは外部AIだけなので、ほかの出どころ・設定資料の種類で絞ったときは空。
   * 返事が大きさの上限を超えそうなら途中で切り、`next.ledgerOffset` で続きを読ませる
   */
  ledgerProposals: PendingLedgerListResult;
  nextStep: string;
  note: string;
}

export function pendingList(input: PendingListInput): PendingListResult {
  const root = nodePath.resolve(input.folder);
  if (!fs.existsSync(root)) {
    throw new McpToolError(`作品フォルダーが見つかりません: ${input.folder}`);
  }
  const limit = input.limit ?? DEFAULT_LIMIT;

  const unreadable: Array<{ file: string; message: string }> = [];
  const blocked: Array<{ recordKind: SettingsKind; ledgerFiles: string[] }> = [];
  const customFields = readCustomFields(input.folder);

  const characterItems = listCharacters(input.folder, customFields, unreadable, blocked);
  const settingsItems = listSettings(input.folder, customFields, unreadable, blocked);

  // 提案パネルは人物 → 人物以外の順に並べる。古い案・見合わせは画面に無いので後ろへ
  const all = [...characterItems, ...settingsItems];
  const ordered = [
    ...all.filter((item) => item.status === "pending"),
    ...all.filter((item) => item.status !== "pending"),
  ];

  const counts: PendingListResult["counts"] = {
    pending: 0,
    stale: 0,
    blocked: 0,
    unreadable: unreadable.length,
  };
  const byKind: Partial<Record<SettingsKind, number>> = {};
  for (const item of ordered) {
    counts[item.status] += 1;
    byKind[item.recordKind] = (byKind[item.recordKind] ?? 0) + 1;
  }

  const matching = ordered.filter(
    (item) =>
      (!input.kind || item.recordKind === input.kind) &&
      (!input.source || item.source === input.source)
  );

  // 移す案は人物の案の一種。出どころの欄を持たない（積むのは抽出の終わり）ので、
  // 出どころで絞ったときは返さない
  const narratorMoves: NarratorMoveListResult =
    (!input.kind || input.kind === "character") && !input.source
      ? listNarratorMovesFs(input.folder)
      : { total: 0, items: [], unreadable: [], blockedBy: [] };

  /*
    台帳の案は外部AIだけが置く。種類を省いたときと台帳の種類で絞ったときだけ返し、
    外部AI以外の出どころで絞ったときは返さない（設定資料の種類で絞ったときも同じ）
  */
  const ledgerKind = (LEDGER_PROPOSE_KINDS as readonly string[]).includes(input.kind ?? "")
    ? (input.kind as LedgerProposeKind)
    : undefined;
  const wantsLedger = (!input.kind || ledgerKind !== undefined) && (!input.source || input.source === "external");

  const compose = (ledgerProposals: PendingLedgerListResult): PendingListResult =>
    composeResult(
      { ordered, unreadable, counts, byKind, matching, limit, blocked, narratorMoves },
      ledgerProposals
    );
  if (!wantsLedger) return compose(emptyPendingLedgerList());
  return fitPendingLedgerList(
    readPendingLedgerFs(input.folder),
    (kind) => !ledgerKind || kind === ledgerKind,
    input.ledgerOffset,
    compose
  );
}

/** 返事全体を組む（台帳の案の欄を大きさに合わせて詰め直すので、何度か呼ばれる） */
function composeResult(
  parts: {
    ordered: PendingListItem[];
    unreadable: Array<{ file: string; message: string }>;
    counts: PendingListResult["counts"];
    byKind: Partial<Record<SettingsKind, number>>;
    matching: PendingListItem[];
    limit: number;
    blocked: Array<{ recordKind: SettingsKind; ledgerFiles: string[] }>;
    narratorMoves: NarratorMoveListResult;
  },
  ledgerProposals: PendingLedgerListResult
): PendingListResult {
  const { ordered, unreadable, counts, byKind, matching, limit, blocked, narratorMoves } = parts;
  return {
    total: ordered.length + unreadable.length,
    counts,
    byKind,
    matched: matching.length,
    truncated: matching.length > limit,
    items: matching.slice(0, limit),
    unreadable,
    blocked,
    narratorMoves,
    ledgerProposals,
    nextStep:
      "採否は作者が VS Code のメニューの「資料管理 → 資料抽出 → 設定資料更新分反映」（または提案パネル）で決めます。",
    note:
      "読むだけです。承認・見送り・古い案の片付けはしていません。" +
      "組み立ては提案パネルと同じ関数を通しています（差分は、いまの台帳と取り込んだあとの比較）。" +
      "移す案（narratorMoves）は、移し先を選ぶ口が提案パネルにしか無いため、ここからは反映も見送りもできません。" +
      "台帳の案（ledgerProposals）は、作者が提案パネルの「章・伏線・予定・作品情報の案」で採るか見送ると消えます" +
      "（件数は total・counts に入れていません）。",
  };
}

/** 追加項目の定義。**読めなければ空として扱う**（製品の表示用の読み方と同じ） */
function readCustomFields(folder: string): CustomFieldSet {
  const raw = readSettingsFile(folder, CUSTOM_FIELDS_FILE);
  if (raw === undefined) return emptyCustomFieldSet();
  try {
    return parseCustomFieldSet(raw);
  } catch {
    return emptyCustomFieldSet();
  }
}

/**
 * 置き場の `.json` を読む。**壊れたものは `unreadable` へ積み、消さない**
 * （製品の `loadAll` と同じ。直さず、残りだけを扱う）。
 */
function readPendingDir<T>(
  folder: string,
  subdir: string,
  read: (parsed: unknown, filePath: string) => T,
  unreadable: Array<{ file: string; message: string }>
): T[] {
  const directory = nodePath.join(nodePath.resolve(folder), AIWRITER_DIR, subdir);
  let names: string[];
  try {
    names = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name);
  } catch {
    // 置き場が無い＝承認待ちが無い
    return [];
  }
  const found: T[] = [];
  for (const name of names) {
    const relative = `${AIWRITER_DIR}/${subdir}/${name}`;
    try {
      const parsed: unknown = JSON.parse(
        fs.readFileSync(nodePath.join(directory, name), "utf8")
      );
      // 保留ファイルの場所は作品フォルダーからの相対で持つ（返事にそのまま出す）
      found.push(read(parsed, relative));
    } catch (error) {
      unreadable.push({
        file: relative,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return found;
}

function sourceOf(source: PendingUpdateSource | undefined): SourceName {
  return source ?? EXTRACTION;
}

function sourceLabelOf(source: PendingUpdateSource | undefined): string {
  return pendingSourceLabel(source) || "抽出";
}

function changesOf(changes: FieldChange[]): PendingListItem["changes"] {
  // `entries`（1つずつ落とせる葉）は画面の操作のためのもので、読む側には要らない
  return changes.map((change) => ({
    label: change.label,
    before: change.before,
    after: change.after,
  }));
}

function listCharacters(
  folder: string,
  customFields: CustomFieldSet,
  unreadable: Array<{ file: string; message: string }>,
  blocked: Array<{ recordKind: SettingsKind; ledgerFiles: string[] }>
): PendingListItem[] {
  const updates = readPendingDir<PendingUpdate>(
    folder,
    PENDING_DIR,
    readPendingCharacterFile,
    unreadable
  ).sort(comparePendingCharacterUpdates);
  if (updates.length === 0) return [];

  const base = (update: PendingUpdate): Omit<PendingListItem, "status" | "changes"> => ({
    file: update.filePath,
    recordKind: "character",
    kindLabel: PENDING_KIND_SHORT_LABELS.character,
    id: update.character.id,
    name: update.character.name,
    creation: update.kind === "creation",
    source: sourceOf(update.source),
    sourceLabel: sourceLabelOf(update.source),
    reason: update.reason ?? null,
  });

  const ledger = readSettingsRecords(folder, SETTINGS_SUBDIRS.characters, parseCharacter);
  /*
    **読めない人物ファイルが1つでもあれば組み立てない**（製品と同じ）。差分の
    相手が欠けたまま並べると、更新のはずの案が「新しく作る」に見える。
    案そのものは `blocked` として並べ、どのファイルが読めないかを返す
  */
  if (ledger.unreadableFiles.length > 0) {
    blocked.push({
      recordKind: "character",
      ledgerFiles: ledger.unreadableFiles.map(
        (name) => `設定/${SETTINGS_SUBDIRS.characters}/${name}`
      ),
    });
    return updates.map((update) => ({ ...base(update), status: "blocked", changes: [] }));
  }

  const assembled = assembleCharacterReview(
    updates,
    ledger.records,
    fieldsFor(customFields, "character")
  );
  return [
    ...assembled.items.map((item): PendingListItem => ({
      ...base(item.update),
      status: "pending",
      panelLine: describeCharacterReviewItem(item),
      changes: changesOf(item.diff.changes),
      ...(item.skippedRejected.length > 0
        ? { skippedRejectedRelations: item.skippedRejected }
        : {}),
      ...(item.skippedRejectedValues.length > 0
        ? { skippedRejectedValues: item.skippedRejectedValues }
        : {}),
    })),
    ...assembled.stale.map((update): PendingListItem => ({
      ...base(update),
      status: "stale",
      staleReason: staleLabel(assembled.staleReasons.get(update.filePath)),
      changes: [],
    })),
  ];
}

function listSettings(
  folder: string,
  customFields: CustomFieldSet,
  unreadable: Array<{ file: string; message: string }>,
  blocked: Array<{ recordKind: SettingsKind; ledgerFiles: string[] }>
): PendingListItem[] {
  const updates = readPendingDir<PendingSettingsUpdate>(
    folder,
    PENDING_SETTINGS_DIR,
    readPendingSettingsFile,
    unreadable
  ).sort(comparePendingSettingsUpdates);
  if (updates.length === 0) return [];

  const base = (
    update: PendingSettingsUpdate
  ): Omit<PendingListItem, "status" | "changes"> => ({
    file: update.filePath,
    recordKind: update.recordKind,
    kindLabel: PENDING_KIND_SHORT_LABELS[update.recordKind],
    id: update.record.id,
    name: update.record.name,
    creation: false,
    source: sourceOf(update.source),
    sourceLabel: sourceLabelOf(update.source),
    reason: update.reason ?? null,
  });

  // 案のある種類の台帳だけを開く（製品と同じ）。読めないファイルがある種類は入れない
  const recordsByKind = new Map<PendingSettingsKind, PendingSettingsRecord[]>();
  const blockedKinds = new Set<PendingSettingsKind>();
  const kinds = PENDING_SETTINGS_KINDS.filter((kind) =>
    updates.some((update) => update.recordKind === kind)
  );
  for (const kind of kinds) {
    const ledger = readSettingsRecords(folder, RECORD_SUBDIRS[kind], RECORD_PARSERS[kind]);
    if (ledger.unreadableFiles.length > 0) {
      blockedKinds.add(kind);
      blocked.push({
        recordKind: kind,
        ledgerFiles: ledger.unreadableFiles.map(
          (name) => `設定/${RECORD_SUBDIRS[kind]}/${name}`
        ),
      });
      continue;
    }
    recordsByKind.set(kind, ledger.records);
  }

  const assembled = assembleSettingsReview(updates, recordsByKind, customFields);
  return [
    ...assembled.items.map((item): PendingListItem => ({
      ...base(item.update),
      status: "pending",
      panelLine: describeSettingsReviewItem(item),
      changes: changesOf(item.diff.changes),
    })),
    ...assembled.stale.map((update): PendingListItem => ({
      ...base(update),
      status: "stale",
      staleReason: staleLabel(assembled.staleReasons.get(update.filePath)),
      changes: [],
    })),
    ...updates
      .filter((update) => blockedKinds.has(update.recordKind))
      .map((update): PendingListItem => ({ ...base(update), status: "blocked", changes: [] })),
  ];
}

function staleLabel(reason: StaleReason | undefined): string {
  return reason ? STALE_REASON_LABELS[reason] : "古い案です";
}

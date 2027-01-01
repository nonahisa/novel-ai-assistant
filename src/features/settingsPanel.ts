import { readMemoMarkers } from "../core/memoMarkerStore";
import { introductionOf } from "../core/characterIntroduction";
import * as vscode from "vscode";
import { ownerReplaced, type OpenedRecord } from "../core/duplicateIds";
import {
  canRepairDuplicateIds,
  hasStoppedRepair,
  repairDuplicateIds,
  type SettledId,
} from "./duplicateIdRepair";
import { kindOfSettingsFile } from "../core/externalChanges";
import type { RecordLoadError } from "../core/recordLoadError";
import { listenForFocusWithoutPointer, showQuickPickKeepingFocus } from "../views/pickerFocus";
import { WorkEntry } from "../models/types";
import {
  isCharacterTextField,
  type Character,
  type CharacterIntroduction,
  type PersonalityFacet,
  type RejectedValue,
} from "../models/character";
import type { Ability, AbilitySystem } from "../models/ability";
import type { Location } from "../models/location";
import type { Organization } from "../models/organization";
import {
  WORLD_CATEGORIES,
  WORLD_CATEGORY_LABELS,
  type WorldItem,
} from "../models/world";
import type { AiNote, AiNoteSource } from "../models/aiNote";
import { CharacterStore } from "../core/characterStore";
import {
  distinctPairRefusal,
  planCharacterSeparation,
  type SeparationPlan,
} from "../core/characterSeparate";
import {
  clearWorldGroup,
  currentWorldGroupProposals,
  declineWorldGroups,
  EMPTY_WORLD_GROUP_DRAFT,
  takeWorldGroups,
  undoWorldGroupSteps,
  worldGroupHeadings,
  type WorldGroupChoice,
  type WorldGroupDraft,
  type WorldGroupProposal,
  type WorldGroupStep,
} from "../core/worldGrouping";
import { readWorldGroupDraft, writeWorldGroupDraft } from "../core/worldGroupDraftStore";
import {
  aliasLooksAddressedToOriginal,
  aliasUsageTowardOriginal,
} from "../core/separateAliasUsage";
import { normalizeName } from "../core/characterMerge";
import { describeGroupClues, findDuplicateGroups } from "../core/characterDuplicateGroups";
import {
  applyCharacterGroup,
  undoCharacterGroup,
  type GroupApplied,
  type GroupChoice,
} from "../core/characterGroupDecision";
import { duplicateLabels } from "./unifyCharacters";
import {
  applyCharacterDistinct,
  applyCharacterUnify,
  CharacterUnifyError,
  describeDecisionBlockedByLoadErrors,
  describePendingAfterUnify,
  describeUnifyFailure,
  type PendingCharacterWriter,
} from "../core/characterPairDecision";
import {
  type PairUndoTicket,
  type UndoCharacterStore,
} from "../core/characterPairUndo";
import type { PendingUpdate } from "../core/pendingReview";
import { PendingUpdateStore } from "../core/pendingUpdates";
import { PendingNarratorMoveStore } from "../core/pendingNarratorMoveStore";
import {
  AbilitySystemStore,
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import type { SettingsStore } from "../core/settingsStore";
import {
  applyAbilityEdits,
  applyCharacterEdits,
  applyLocationEdits,
  applyOrganizationEdits,
  applyWorldItemEdits,
  appendAiNote,
  describeLocationRelationEditHint,
  describeRelationEditHint,
  followAliasSwap,
  formatAliasReadingsForEdit,
  formatLocationRelationsForEdit,
  formatRelationsForEdit,
  removeAiNote,
  toRecordEdits,
  CUSTOM_FIELD_PREFIX,
  SettingsEditError,
  type EditOptions,
  type RecordEdits,
} from "../core/settingsEdit";
import { formatLooksForEdit, LooksEditError, parseLooksEdit, withLooks } from "../core/characterLooks";
import type { AIProvider } from "../ai/types";
import { characterDetailProposals } from "./fillCharacterDetails";
import { summarizePersonalities } from "./personalitySummaries";
import { incomingRelations } from "../core/relationGraph";
import { relationKeyOf } from "../core/relationHistory";
import {
  describeRejectedRelation,
  forgetRejectedRelation,
} from "../core/rejectedRelations";
import { KIND_LABELS, type SettingsKind } from "../core/settingsSummary";
import {
  describeChangeValues,
  describeConflictValues,
  describePersonalityFacets,
  foldSameChanges,
  formatChapters,
} from "../core/settingsMarkdown";
import {
  PERSONALITY_SEPARATOR,
  activeFacets,
  markPersonalityChange,
  restorePersonalityFacet,
} from "../core/personalityFacets";
import { personalityMaterial, standingPersonalitySummary } from "../core/personalitySummary";
import {
  applyPromotion,
  changeEntryKey,
  changesOfField,
  confirmHeldChanges,
  conflictValuesOf,
  dropChanges,
  dropConflictValue,
  heldChangesOfField,
  promoteConflictToChanges,
  sortChanges,
  undoRejectedValue,
} from "../core/recordChanges";
import { recordSpeechStyleChange } from "../core/speechStyle";
import type {
  RecordChange,
  RecordConflict,
} from "../models/jsonValidation";
import {
  addressLastChapter,
  buildAddressListView,
  buildCharacterAddressView,
  type AddressListView,
  type AddressScope,
} from "../core/addressPairsView";
import { normalizeChapterRange, type ChapterRange } from "../core/chapterRange";
import {
  buildAbilityListItems,
  buildCharacterListItems,
  buildLocationListItems,
  buildOrganizationListItems,
  buildWorldListItems,
  type SettingsListItem,
} from "../core/settingsList";
import {
  buildReadingList,
  buildReadingPage,
  checksOf,
  type ReadingPage,
  type ReadingRecords,
} from "../core/settingsReading";
import {
  collectMentionExcerpts,
  EXCERPT_MAX_CHARS,
  type ExcerptSource,
  type MentionExcerpt,
} from "../core/mentionExcerpts";
import {
  resolveOutputLimitForSend,
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
  truncatedOutputAdvice,
} from "../ai/outputLimit";
import { loadExcerptSources } from "../core/manuscriptSources";
import { formatNarratorChaptersForEdit, hasNarratorMark } from "../core/narratorMark";
import { showsNarratorField } from "../core/narratorFieldShown";
import {
  provisionalNarratorExcerpts,
  provisionalNarratorFirstPerson,
} from "../core/missingNarrator";
import {
  enrichForeignNarratorOf,
  workNarratorContextOf,
  type WorkNarratorContext,
} from "../core/sceneNarrators";
import {
  applyNarratorMoves,
  describeNarratorMove,
  findNarratorMovesFor,
  type NarratorMoveItem,
} from "../core/narratorMoves";
import { blankMemoLines } from "../core/sceneMemo";
import {
  AIRegistry,
  ensureConfigured,
  type AssignableFeature,
} from "../ai/registry";
import { confirmPaidUsage, confirmProviderReachable } from "./aiConnectivity";
import { prepareRetrieval, search, type RetrievalContext } from "./vectorSearch";
import { describeRetrievedItems } from "../core/retrievalCorpus";
// 誤った変化を落としたあと、編集部へ渡す資料（`設定/characters.md`）を
// 作り直すために呼ぶ。パネルの保存経路は資料を作り直さない
import { generateSettingsDocs } from "./generateSettingsDocs";
import {
  buildSearchQuery,
  buildSearchTermsPrompt,
  parseSearchTerms,
  SEARCH_TERMS_SCHEMA,
  SEARCH_TERMS_SYSTEM_PROMPT,
  SEARCH_TERMS_TEMPERATURE,
} from "../prompts/searchTerms";
import { AIError, recoveryForAIError } from "../ai/types";
import {
  buildSettingsChatPrompt,
  SETTINGS_ASSISTANT_SYSTEM_PROMPT,
  type ChatTurn,
} from "../prompts/settingsChat";
import {
  buildEnrichPrompt,
  buildEnrichSchema,
  enrichableFields,
  MISATTRIBUTED_KEY,
  SETTINGS_ENRICH_TEMPERATURE,
} from "../prompts/settingsEnrich";
/*
  再読込の検算と材料の語は core にある（2026-10-01）。MCP の `settingsEnrich` も
  同じものを通る——画面の中に書いたままだと、外から測るには写しを作るしかない。
  `searchTermsFor` は以前ここから輸出していたので、名前を変えずに出し直す
*/
import {
  checkEnrichProposals,
  describeEnrichTarget,
  misattributedAllowedFields,
  otherRecordNamesFor,
  parseEnrichResult,
  searchTermsFor,
} from "../core/settingsEnrichCheck";
export { searchTermsFor } from "../core/settingsEnrichCheck";
import {
  droppedTotal,
  insertMisattributedValue,
  parseMisattributedValues,
  planMisattributedRecord,
  resolveMisattributedDestination,
  type MisattributedDestination,
  type MisattributedValue,
} from "../core/misattributedValues";
import { CustomFieldStore } from "../core/customFieldStore";
import {
  emptyCustomFieldSet,
  fieldsFor,
  type CustomFieldDefinition,
  type CustomFieldSet,
} from "../models/customField";
import { PendingSettingsUpdateStore } from "../core/pendingSettingsUpdates";
import { describePendingUpdateCounts } from "../core/pendingSettingsMerge";
import { SUMMARY_MAX_CHARS } from "../core/summaryLimit";
import {
  characterCentrality,
  describeInvolvement,
  scoreChanges,
  type CharacterCentrality,
} from "../core/changeSignificance";
import {
  describeDwellings,
  formatDwellingsForEdit,
  splitDwellingChanges,
} from "../core/characterDwelling";
import { EXAMPLE_OTHER } from "../core/exampleNames";
import { buildSettingsPanelHtml } from "../views/settingsPanelHtml";
import { renderMarkdownLite } from "../core/markdownLite";
import { withCancellableProgress } from "../views/progress";
import { askText, cancelItem } from "../views/dialogs";
import { logFailure, logLine, logStep, useLogFile } from "../core/logger";
import { describeUpdatesDiscardedByMoveLog } from "../core/recordUpdateLog";
import { discardStaleCharacterUpdates } from "./narratorMovePending";
import {
  NARRATOR_MOVE_PREFIX,
  describeDiscardedUpdatesNotice,
  describeLeftUpdatesNotice,
  describeMoveOutcome,
  narratorMoveChoicesOf,
} from "../core/narratorMoveChoices";
import { knownChaptersOf } from "../core/chapterCitations";
import { scanWork } from "../core/scanner";
import { appendChatLog, summarizeMaterials } from "../core/chatLog";
import * as path from "../core/paths";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { parseSynopsisMarkdown, SYNOPSIS_FILE } from "../core/synopsisDoc";
import { SynopsisStore } from "../core/synopsisStore";
import { imeAliasSuggestionsFor, imeSuggestionFor } from "../core/imeReading";
import type { AliasReadings } from "../models/aliasReading";
import { loadImePrimaryReadings } from "./imeReadings";
import { createNonce } from "../core/webviewNonce";

/**
 * 設定資料パネル。
 *
 * 資料を読むだけでなく、その場で直せて、AIに掘り下げさせられるようにする。
 * JSONを直接開いて編集するより間違えにくく、
 * 「どの項目を触ってよいか」が画面から分かる。
 *
 * **AIが書いたものは作者が承認するまで保存しない。**
 * 掘り下げは本文の逐語照合ができない解釈であり、
 * 抽出結果と同じ扱いで自動保存すると、
 * どこまでが本文に書いてあることなのか分からなくなるため。
 */

/**
 * 読み込めなかった設定ファイルの知らせ。
 *
 * **壊れたJSONは勝手に直さない**（実装ルール2）。何が読めていないかだけ伝える。
 * `parseCharacter` は `id` の形（`char_数字`）まで見るので、作者が手で
 * 足したファイルの `id` が `char_991_だれそれ` のような形だと、ここへ回る。
 * **黙って消えているのではなく、この文で伝えている**——ただし
 * **パネルが読み直されなければ出ない**ので、外部変更の読み直しと対で意味を持つ
 * （2026-09-11、実機で「何のお知らせも出ない」と報告された）。
 *
 * **画面から切り離して試験できるように、文言はここだけが持つ。**
 */
export function describeSettingsLoadErrors(
  errors: ReadonlyArray<{ file: string }>
): string {
  if (errors.length === 0) return "";
  return (
    `読み込めない設定ファイルが ${errors.length} 件あります（` +
    `${errors.map((error) => error.file).join("、")}）。` +
    "その項目は一覧に出ていません。"
  );
}

/** パネルが扱う設定レコード。種別が増えるたびに union を書き足さないための別名 */
type SettingsRecord = Character | Ability | Organization | Location | WorldItem;

/** 種類 → 設定フォルダーの下の置き場（番号の重なりの印と突き合わせる） */
const DIRECTORY_OF: Readonly<Record<SettingsKind, string>> = {
  character: "characters",
  ability: "abilities",
  organization: "organizations",
  location: "locations",
  world: "world",
};

const openedKey = (kind: SettingsKind, id: string, name: string): string =>
  JSON.stringify([kind, id, name]);

/** 画面で開いた1件の控えと、それがどの資料のものか */
interface OpenedEntry extends OpenedRecord {
  readonly kind: SettingsKind;
  readonly id: string;
  /** 開いたときの名前。画面はこの名前で送ってくる（保存で改名しても、届くまでは古い名前） */
  readonly openedName: string;
  /** 画面へ知らせてある、いまの名前。同じ名前を何度も知らせない */
  told?: string;
}

/** 画面に出す、世界観のまとまりの案の1組（設計書6.5.14） */
interface WorldGroupView extends WorldGroupProposal {
  categoryLabel: string;
  /** もう同じ名前のまとまりがあり、そこへ足す案か */
  joins: boolean;
  items: { id: string; name: string; description: string }[];
}

/** 設定資料へ書く操作。画面を閉じたあとの失敗も、窓の外で伝える */
const WRITES_SETTINGS: ReadonlySet<PanelMessage["type"]> = new Set<PanelMessage["type"]>([
  "save", "applyProposal", "placeMisattributed", "approveNote", "deleteNote", "forgetRejectedRelation",
  "promoteConflict", "dropChanges", "dropConflictValue", "undoRejectedValue", "confirmChanges",
  "markPersonalityChange", "restorePersonalityFacet", "markSpeechStyleChange", "togglePersonalitySummary",
  "retire", "separate", "unifyPair", "distinctPair", "unifyGroup", "distinctGroup", "undoPairDecision",
  "takeWorldGroups", "clearWorldGroup", "undoWorldGroups",
]);

/** 番号の重なりを直した1件（画面へ送る形） */
type RenumberedItem = { kind: SettingsKind; name: string; oldId: string; newId: string };

/** 読む画面と編集の画面（設計書6.125）。同じタブの中で行き来する */
export type SettingsView = "read" | "edit";

/** 作品ごとに1枚だけ開く。同じ作品で何枚も開いても混乱するだけ */
const openPanels = new Map<string, SettingsPanel>();

export async function openSettingsPanel(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  registry: AIRegistry,
  options: { beside?: boolean } = {}
): Promise<SettingsPanel> {
  const existing = openPanels.get(work.id);
  if (existing) {
    existing.reveal(options.beside);
    return existing;
  }
  const panel = new SettingsPanel(context, work, registry, options.beside);
  openPanels.set(work.id, panel);
  await panel.initialize();
  return panel;
}

/** 開いていれば返す。本文のクリックに追従させるために使う */
export function findOpenSettingsPanel(
  workId: string
): SettingsPanel | undefined {
  return openPanels.get(workId);
}

/**
 * 設定資料パネルが1つでも開いているか。
 *
 * 本文のカーソルは打鍵のたびに動く。パネルが1つも無いときに、そのたびに
 * 用語を探すのは無駄なので、まずここで見切る（作者の報告、2026-09-23）
 */
export function hasOpenSettingsPanel(): boolean {
  return openPanels.size > 0;
}

/** 開いた（案を作った）あとに外でも変わっていた欄を、どうするか訊く文 */
interface StaleWords {
  question: string;
  accept: string;
  /** 書こうとしている内容の呼び名 */
  mine: string;
  refused: (labels: string) => string;
}
const SAVE_WORDS: StaleWords = {
  // 外の直しのほか、反映した案・名前の保存に伴う別名の入れ替わりでも変わる
  question: "書き始めたあとに、別の所での変更か案の反映などで変わっています。書いた内容で保存しますか？",
  accept: "書いた内容で保存",
  mine: "あなたが書いた内容",
  refused: (labels) =>
    `保存していません。入力した文字は残しています。${labels}のいまの内容を欄で見るには、［書きかけを捨てる］を押してください` +
    "（押したあとも、書きかけは戻せます）。",
};
const PROPOSAL_WORDS: StaleWords = {
  question: "提案を作ったあとに別の所で変わっています。提案の内容を反映しますか？",
  accept: "提案の内容を反映",
  mine: "提案の内容",
  refused: (labels) => `何も反映していません。提案は残しています。${labels}の選択を外すと、ほかの項目だけを反映できます。`,
};

interface StaleField {
  key: string;
  label: string;
  check: boolean;
  /** いまの記録の内容 */
  now: string;
  /** 書こうとしている内容 */
  mine: string;
}

/** 複数行の欄は、画面を通ると改行が LF にそろう */
function plainLines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** 別名の欄に出る字 */
function aliasText(record: SettingsRecord): string {
  return "aliases" in record ? record.aliases.join("、") : "";
}

/**
 * 作者が変えた欄のうち、開いたあとに外でも変わっていたもの。両方が同じ内容になっていれば入れない。
 * 開いたときの値が無い欄と、いまは出ていない欄（項目の定義を消したなど）は比べようがないので入れない
 */
function staleFields(
  edits: Record<string, string>,
  bases: Record<string, string>,
  fields: ReadonlyMap<string, DetailField>,
  /** 書いたあとに欄へ出る値 */
  after: ReadonlyMap<string, string>
): StaleField[] {
  const plain = (text: string): string => plainLines(text).trim();
  return Object.entries(edits).flatMap(([key, mine]) => {
    const field = fields.get(key);
    const base = bases[key];
    if (!field || base === undefined) return [];
    const now = plain(field.value);
    if ([base, mine, after.get(key) ?? mine].some((same) => plain(same) === now)) return [];
    // 選ぶ欄は、値でなく画面の呼び名で見せる
    const shown = (value: string): string => field.choices?.find((choice) => choice.value === value)?.label ?? value;
    return [{ key, label: field.label, check: field.check === true, now: shown(now), mine: shown(plain(mine)) }];
  });
}

/**
 * 開いたときの値のまま送られてきた欄を外す。画面は、前の［保存］で送った欄を、変えていなくても送ってくる。
 * 書くと、外から届いた直しを古い字へ戻す。残すのは、前の［保存］（`own`）がその値から別の字を書いた欄だけ——
 * 元の字へ戻して押した形で、外すと前の［保存］の字がファイルに残る
 */
function withoutUntouched(
  edits: Record<string, string>,
  bases: Record<string, string>,
  own: (key: string) => OwnSave | undefined
): Record<string, string> {
  const touched = (key: string): boolean => {
    if (bases[key] === undefined || plainLines(edits[key]) !== plainLines(bases[key])) return true;
    const before = own(key);
    return before !== undefined && before.bases.has(bases[key]) && before.now !== bases[key];
  };
  return Object.fromEntries(
    Object.entries(edits).filter(
      // 語り手の印は、範囲だけを変えたときにも、外で外れていたら訊けるように添えて来る
      ([key]) => touched(key) || (key === "narrates" && "narratesChapters" in edits && touched("narratesChapters"))
    )
  );
}

/** 確かめの窓に並べる、欄ごとの両方の内容。長い欄で窓が画面からはみ出さないように切る */
function describeStaleFields(entries: readonly StaleField[], words: StaleWords): string {
  const LIMIT = 200;
  const show = (entry: StaleField, text: string): string => {
    if (entry.check) return text === "1" ? "入" : "切";
    if (!text) return "（空欄）";
    const chars = [...text];
    return chars.length > LIMIT ? `${chars.slice(0, LIMIT).join("")}…（全${chars.length}字）` : text;
  };
  return entries
    .map(
      (entry) =>
        `■ ${entry.label}\nいまの内容：${show(entry, entry.now)}\n${words.mine}：${show(entry, entry.mine)}`
    )
    .concat(`［${words.accept}］を押すと、上の欄の「いまの内容」は消えます。`)
    .join("\n\n");
}

/** 欄の内容を書く頼み（［保存］・提案の反映） */
interface FieldWrite {
  kind: SettingsKind;
  id: string;
  edits: Record<string, string>;
  bases: Record<string, string>;
  openedName?: string;
  /** 欄ごとの「見ていた値」の番号（［保存］だけ） */
  seen?: Record<string, number>;
  /** 書けた字の続きを打った欄の、前に送った字（［保存］だけ） */
  sentBefore?: Record<string, string>;
}

/** この画面の［保存］が書いた欄の控え */
interface OwnSave {
  /** 画面が「見ていた値」として持ちえた値 */
  bases: Set<string>;
  now: string;
}

/** この画面の［保存］が、作者の打っていない別名を動かした控え。`from` は作者の見ていた字、`to` は書いた字 */
interface AliasSwap {
  from: string;
  to: string;
}

/** ［保存］で書けた欄。`sent` は送られてきた字（保存で形が整う欄は `now` と違う） */
type WrittenValues = Record<string, { seen: number; sent: string; now: string }>;

interface DetailField {
  /** 作者が足した項目は `custom:` を付けて区別する */
  key: string;
  label: string;
  value: string;
  multiline: boolean;
  /**
   * チェックボックスで見せる項目。
   * 値は入なら "1"、切なら空文字で受け渡す。
   */
  check?: boolean;
  /** 決まった値から選ぶ項目。画面では選択肢として出す */
  choices?: Array<{ value: string; label: string }>;
  /**
   * 入力の候補（設計書6.5.6）。**選択肢ではない。**
   *
   * 名前欄に別名を並べて、選んで入れ替えられるようにする。
   * `choices` と違い**手で書く道は残す**——まだ別名に無い名前へ
   * 変えられなくなると、打ち間違いの修正すらできない。
   */
  suggestions?: string[];
  /** 欄の下に添える短い説明。**次に何をすればよいか**を書く */
  hint?: string;
  /**
   * IMEで打った読みの提案（設計書6.42.2。**読みの欄だけが持つ**）。
   * 画面は「IMEでは『…』と打っています」と［この読みにする］を出す。
   * 同じ読みが入っていれば持たない
   */
  imeReading?: string;
  /**
   * IMEで別名を打った読みの提案（設計書6.42.2。**別名の読みの欄だけが持つ**）。
   * 画面は別名ごとに「IMEでは『姫君』を『ひめぎみ』と打っています」と
   * ［この読みにする］を出す
   */
  imeAliasReadings?: Array<{ alias: string; reading: string }>;
  /**
   * 退けた関係（作者の裁定、2026-09-23）。**関係欄だけが持つ。**
   *
   * 1件ずつ「退けた記録から外す」ボタンを添えて並べる。外すのは記録だけで、
   * 関係そのものは戻さない（戻すかどうかは作者が関係欄で決める）。
   */
  rejected?: Array<{ target: string; relation: string; note: string }>;
}

/** 世界観の分類。画面には日本語の見出しを出し、保存するのは英字のキー */
const WORLD_CATEGORY_CHOICES = WORLD_CATEGORIES.map((category) => ({
  value: category,
  label: WORLD_CATEGORY_LABELS[category],
}));

interface DetailView {
  kind: SettingsKind;
  id: string;
  name: string;
  autoGenerated: boolean;
  /** 「人物の印」を付けるときの手がかり（一人称・宿り）。登場話や所属する人物は読む画面が出す */
  readOnly: Array<{ label: string; value: string }>;
  /** 判断を待っている物の数。読む画面の「確認すること N件」と同じ数え方 */
  checks: number;
  fields: DetailField[];
  /**
   * 画面のいちばん下へ回す参考情報。
   *
   * 抽出根拠は「AIがどこを見てそう書いたか」の記録で、
   * 疑わしいときにだけ読むものである。名前の直下に置くと、
   * 毎回読む項目（登場話や編集欄）が押し下げられて読みにくい。
   */
  reference: Array<{
    label: string;
    value: string;
    /**
     * 編集の画面の「確認」での置き場（設計書6.125）。判断を待っている物・作中での変化・抽出で見えた面。
     * 無ければ「抽出の記録」。**画面に見出しの字から当てさせない**
     */
    group?: "check" | "change" | "facet";
    /** 1行へ畳んだときに見せる短い中身。無ければ畳まない */
    brief?: string;
    /**
     * その行に添える操作（設計書6.18）。3種類ある。
     * - `promoteConflict`：食い違いを「作中の変化」として確定させる
     * - `dropChanges`：記録された変化から、誤って入ったものを落とす
     * - `confirmChanges`：根拠が無いので本体へ入れていない変化（要確認）を、
     *   作者が正しいと認める（作者の裁定、2026-09-23）
     * - `markPersonalityChange`：積んだ性格の面のうち、作中で変わったものを
     *   作者が決める（2026-09-24 夜）
     * - `restorePersonalityFacet`：過去の面にしたものを、いまも成り立つ面へ戻す
     * - `markSpeechStyleChange`：「第N話から口調が変わった」を作者が記録する
     *   （2026-09-26 夕。J9）
     *
     * **どちらの操作かは画面側で判断させない。** `kind` をそのまま
     * メッセージの種別として送らせる（行の見出しから当てさせると、
     * 項目名に「変化」を含む作者の独自項目で取り違える）。
     */
    action?: {
      label: string;
      field: string;
      kind:
        | "promoteConflict"
        | "dropChanges"
        | "confirmChanges"
        | "markPersonalityChange"
        | "restorePersonalityFacet"
        | "togglePersonalitySummary"
        | "markSpeechStyleChange";
    };
    /**
     * 値ごとに添える操作（作者の裁定、2026-09-26 深夜）。2種類ある。
     *
     * - `dropConflictValue`：食い違いの値の1つを「こちらは誤り」として一度で
     *   落とす。値ごとに札を分けるのは、押した先で選ばせると2手に戻るため
     *   ——食い違いの値はふつう2〜3個で、変化の記録（何件も積もる）とは数が違う
     * - `undoRejectedValue`：「誤りとして落とした値」の印を1件外す（2026-09-26）。
     *   食い違いの記録も本体の値も戻さない
     */
    valueActions?: Array<{
      label: string;
      /** 札に収まらない長い値の全文（指を載せると出る） */
      title: string;
      field: string;
      value: string;
      kind: "dropConflictValue" | "undoRejectedValue";
    }>;
  }>;
  /**
   * 別人として切り出せる呼び名（設計書6.5.8）。**人物のときだけ入る。**
   *
   * 敬称を付けただけの呼び方（「アジャン様」）は出さない。
   * 分けても同じ人が2件になるだけで、作者の役に立たない。
   */
  separable?: string[];
  /** 呼び合いのうち、確かめたい組があるときの断り（設計書6.92）。組そのものは読む画面が出す */
  addressNote?: string;
  /** html は整形済み。画面側でそのまま挿入する */
  aiNotes: Array<AiNote & { html: string }>;
}


/**
 * 別人として切り出せる呼び名を選ぶ（設計書6.5.8）。
 *
 * **敬称を付けただけの呼び方は出さない。** 「アジャン様」は「アジャン」
 * 自身の呼び方であって、別人ではない。出すと、押した先で必ず断られる
 * ——**押せない札を並べない**（6.5.7の裏返し）。
 *
 * 既に別人だと決めた相手も出さない（分ける操作は済んでいる）。
 */
function separableAliases(character: Character): string[] {
  const own = normalizeName(character.name);
  const decided = new Set(
    (character.distinctFrom ?? []).map((entry) => normalizeName(entry.name))
  );
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of character.aliases) {
    const alias = raw.trim();
    if (!alias) continue;
    const key = normalizeName(alias);
    if (key === own || decided.has(key) || seen.has(key)) continue;
    seen.add(key);
    // 敬称違いは同じ人なので、代表を1つだけ出す（押すと一緒に移る）
    out.push(alias);
  }
  return out;
}
/** メモをそのまま渡さず、整形したHTMLを添える */
function withRenderedNotes(notes: AiNote[]): Array<AiNote & { html: string }> {
  return notes.map((note) => ({ ...note, html: renderMarkdownLite(note.text) }));
}


/**
 * 資料が書き換わったことを、外（拡張機能の本体）へ知らせる口。
 *
 * ## なぜ要るか
 *
 * **このパネルからの保存は、本文の用語ハイライトを引き直していなかった。**
 * `TermHighlighter.invalidate()` を呼ぶのはエディタで `.json` を保存した
 * ときだけで、パネルからの保存は通らない。名前を入れ替えても（6.5.6）、
 * 別人に分けても（6.5.8）、本文の色分けは古い人物を指したままになり、
 * 作者からは「効いていない」ように見える。
 *
 * `atomicWrite.ts` の `setWriteObserver` と同じ形にしてある。
 * パネルは vscode の画面部品を知っていればよく、
 * ハイライトや一覧の都合まで抱え込ませない。
 */
let changeObserver: ((work: WorkEntry) => void) | undefined;

export function setSettingsChangeObserver(
  observer: ((work: WorkEntry) => void) | undefined
): void {
  changeObserver = observer;
}

/**
 * 人物詳細の「相関図」を押されたときに呼ぶ口（設計書6.38.3）。
 *
 * 相関図パネルをここから直に読み込まない。相関図の側にも
 * 「設定資料を開く」があり、互いに読み合う輪になる。`changeObserver` と
 * 同じ形にして、繋ぐのは `extension.ts` の仕事にしてある。
 */
let relationGraphOpener:
  | ((work: WorkEntry, characterId: string) => Promise<void>)
  | undefined;

export function setRelationGraphOpener(
  opener:
    | ((work: WorkEntry, characterId: string) => Promise<void>)
    | undefined
): void {
  relationGraphOpener = opener;
}

export class SettingsPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly characterStore: CharacterStore;
  private readonly abilityStore: SettingsStore<Ability>;
  private readonly locationStore: SettingsStore<Location>;
  private readonly organizationStore: SettingsStore<Organization>;
  private readonly worldStore: SettingsStore<WorldItem>;
  private readonly systemStore: AbilitySystemStore;
  private readonly customFieldStore: CustomFieldStore;

  private characters: Character[] = [];
  private abilities: Ability[] = [];
  private locations: Location[] = [];
  private organizations: Organization[] = [];
  private worldItems: WorldItem[] = [];
  /**
   * IMEで打った名前の主な読み（設計書6.42.2）。読みの欄に提案を出すのに使う。
   * 控えが読めなければ空（提案が出ないだけで、パネルは止めない）
   */
  private imePrimary: ReadonlyMap<string, string> | undefined;
  private abilitySystem: AbilitySystem | undefined;
  /** 人物の追加項目。人物だけを見る処理（AIの再読込など）はこちらを使う */
  private customFields: CustomFieldDefinition[] = [];
  /** 全種類の追加項目の定義（2026-09-23〜、人物以外にも足せる） */
  private customFieldSet: CustomFieldSet = emptyCustomFieldSet();
  /** 「反映待ちの更新が N 件あります」。0件なら空で、画面は入口を隠す */
  private pendingUpdatesText = "";
  private loadErrors: RecordLoadError[] = [];
  /** 番号の重なりの直しが、途中で止まったままか（設計書5.5.5.1）。資料を読むたびに1回だけ見る */
  private repairStopped = false;
  /** いま番号が重なっているもの（`置き場/番号`）。資料を読むたびに作り直す */
  private duplicatedIds: ReadonlySet<string> | undefined;
  /** 開いた1件の控え（種類・番号・名前 → 控え）。いまの番号の持ち主と見比べる */
  private openedRecords: Map<string, OpenedEntry> | undefined;
  /**
   * この画面の［保存］が書いた欄（欄の「見ていた値」の番号 → 画面がそのあいだに持ちえた「見ていた値」と、
   * 最後に書いた値）。続けて押した［保存］は、前の保存で書く前の値を添えて届く。自分の書いた値を
   * 「別の所で変わった」と言わないため。**番号（`seen`）が同じ欄にだけ使う**——番号が替わった欄は別の値を
   * 見せているので、そこから打った字は、前の［保存］の字を見ないで書いたものかもしれない
   */
  private ownSaves: Map<number, OwnSave> | undefined;
  /** 別名の欄の「見ていた値」の番号ごとの、［保存］が動かした別名（新しい順。`followAliasSwap`） */
  private aliasSwaps: Map<number, AliasSwap[]> | undefined;
  /** 設定資料のファイルに触る番の、列のしっぽ（`inWriteTurn`） */
  private lastTurn: Promise<void> | undefined;
  /** 欄の内容を書く操作（［保存］・提案の反映）どうしの、列のしっぽ（`settleThenWrite`） */
  private lastFieldWrite: Promise<void> | undefined;

  /** 画面のタブが閉じられた。頼まれた書き込みは済ませるが、画面へは何も送れない */
  private closed = false;
  /** このパネルを開いてから直した番号の重なり。AIの答えを待つ間に直されたものを後から追う */
  private renumberings: RenumberedItem[][] | undefined;
  /**
   * 人物のうち読み込めなかったファイル。重複の候補（設計書6.5.4）を出すかを決める。
   * ほかの種類の壊れたファイルでは止めない（詳細メニューの「重複をまとめる」と同じ）
   */
  private characterLoadErrors: Array<{ file: string; message: string }> = [];
  /**
   * 候補の1組を書いている途中か。**続けて押された2回目は受けない**——
   * 1回目の退避と作り直しが終わる前に2回目が同じ人物を退避しにいくと、
   * 読み込んだときの控えと食い違って止まる（止まっても壊れはしないが、作者には失敗に見える）
   */
  private mergeBusy = false;
  /**
   * 帯の［戻す］が戻す、直近の1手（設計書6.5.4）。**1つだけ持つ**——次にまとめるか
   * 別人にすると入れ替わり、戻すか、戻せないと分かったら捨てる。時間では消えない
   * （校正・メモパネルの［済み］の［戻す］と同じ。6.40.4）
   */
  private mergeUndo: { tickets: PairUndoTicket[]; band: string } | undefined;
  /** 世界観のまとまりの案（設計書6.5.14）。資料を読むたびに読み直す */
  private worldGroupDraft: WorldGroupDraft = EMPTY_WORLD_GROUP_DRAFT;
  /** 世界観のまとまりの［戻す］が戻す、直近の1手。`mergeUndo` と同じく1つだけ持つ */
  private worldGroupUndo: { steps: WorldGroupStep[]; draft?: WorldGroupDraft; band: string } | undefined;

  /** 本文は重いので一度読んだら使い回す。パネルを閉じるまで有効 */
  private excerptSources: ExcerptSource[] | undefined;
  /**
   * 一人称の語りがある作品か（地の文の語り手の欄を出すか。2026-12-06）。
   * 本文を読むまでは undefined。開くたびに全話を読み直さないよう、1度決めたら持ち回す
   */
  private firstPersonWork: boolean | undefined;
  private firstPersonWorkLoading: Promise<void> | undefined;
  /** 検索の材料。パネルを開いている間は使い回す（毎回読み直すと重い） */
  private retrieval: RetrievalContext | undefined;
  /** 直近の相談で使った検索語。ログに残して、外した場面の原因を追えるようにする */
  private lastSearchTerms: string[] = [];
  /** 作品全体の資料（紹介文・キャッチコピー・各話あらすじ）。読むだけ */
  private workInfo: WorkInfoDoc = { blurb: "", catchphrase: "", episodes: [] };
  /**
   * 各話あらすじの本文（空のものは除く）。変化の関与度の「あらすじの半分以上に
   * 名前が出る +5」に使う（2026-10-17）。作品の情報を読むときに一緒に読んだ
   * ものを使い、別に読み直さない（読めなければ空で、その加点が付かないだけ）
   */
  private synopsisTexts: string[] = [];
  /**
   * いま開いている本文の話数（設計書6.92）。本文から開いていなければ null。
   *
   * **話数の求め方は増やさない。** `episodeParser.ts` がファイル名から
   * 読んだものを `extension.ts` が渡してくる。ここで数え直すと、
   * 合本や日付名の扱いが一覧・統計と食い違う。
   */
  private manuscriptChapter: number | null = null;
  /** 作者が呼び合いの絞りを外したか。話数が変わったら戻す */
  private showAllAddresses = false;
  /**
   * 呼び合いの一覧の話数の範囲（第M〜N話）。開いたときは第1話〜最終話
   * （作者の答え 2026-11-10 の④）。端は null で持ち、話が増えても追いつく
   */
  private addressRange: ChapterRange = { from: null, to: null };
  /** 選択中のレコードごとのやり取り。保存はしない */
  private readonly chatHistory = new Map<string, { name: string; turns: ChatTurn[] }>();
  /** 有料のAIについて確認を取り終えたモデル名。切り替えたら取り直す */
  private paidConfirmedFor: string | undefined;
  /**
   * 直近の再読込ではじいた記述（設計書6.31.2）。
   *
   * 画面には見出しと行き先だけを送り、書き込む中身はこちらで持つ。
   * 画面から返ってきた文字列をそのまま保存すると、
   * 照合を通したはずの値が別のものへ差し替わりうる。
   */
  private misattributed: MisattributedValue[] = [];
  /**
   * その再読込の対象種別。
   * 行き先を選べるのは人物だけ（belongsTo は人物の呼び名を前提にしており、
   * 場所の「地域」や能力の「代償」は人物レコードに置き場所が無い）。
   */
  private misattributedKind: SettingsKind | undefined;
  /**
   * 直近の再読込で出した、語り手の取り違えの移す案（2026-10-10、0.102.2。
   * 設計書6.5.12）。画面には見出しと移し先の候補だけを送り、何を動かすかは
   * こちらの控えで引く（画面から返った文字列で資料を動かさない）。
   * `recordId` はその案を出した人物
   */
  private narratorMoves: { recordId: string; name: string; items: NarratorMoveItem[] } | undefined;
  /** 「AIで再読込」で作った性格の要約。選ばれたら、材料の印と一緒に書く */
  private madeSummary: { recordId: string; made: CharacterIntroduction } | undefined;
  /** 画面が「ready」を返したか。開いた直後に送っても届かないため見張る */
  private ready = false;
  private readyWaiters: Array<() => void> = [];

  constructor(
    context: vscode.ExtensionContext,
    private readonly work: WorkEntry,
    private readonly registry: AIRegistry,
    beside = false
  ) {
    this.characterStore = new CharacterStore(work);
    this.abilityStore = createAbilityStore(work);
    this.locationStore = createLocationStore(work);
    this.organizationStore = createOrganizationStore(work);
    this.worldStore = createWorldStore(work);
    this.systemStore = new AbilitySystemStore(work);
    this.customFieldStore = new CustomFieldStore(work);

    this.panel = vscode.window.createWebviewPanel(
      "novelai.settings",
      `設定資料: ${work.title}`,
      // 本文の右側に並べる。本文を読みながら設定を見られるようにするため
      beside
        ? { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }
        : vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    context.subscriptions.push(this.panel);

    this.panel.onDidDispose(() => {
      this.closed = true;
      openPanels.delete(work.id);
    });
    // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
    listenForFocusWithoutPointer(this.panel.webview, "設定資料");
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message as PanelMessage);
    });
  }

  reveal(beside = false): void {
    // preserveFocus を立てるのは、本文を書きながら見るときに
    // カーソルが資料側へ飛ばないようにするため
    this.panel.reveal(
      beside ? vscode.ViewColumn.Beside : undefined,
      beside
    );
  }

  get workId(): string {
    return this.work.id;
  }

  /**
   * 外から特定の1件を選ばせる。本文中の用語をクリックしたときに使う。
   * 一覧の選択状態も合わせるため、画面側で種別タブごと切り替える。
   *
   * ## 見つからなければ、一度だけ読み直す（作者の報告、2026-08-28）
   *
   * 「用語ハイライト上を右クリックした場合で、すでに設定資料パネルが
   * 開いている場合は、該当項目の設定資料を表示してください」——**開きっぱなしの
   * パネルは、そのあと増えた資料を知らない。** `openSettingsPanel` は既に
   * 開いていれば `reveal` するだけで読み直さないので、開いたあとに抽出した
   * 人物を右クリックすると、ここで `find` が外れて**黙って何も起きなかった。**
   *
   * 用語ハイライトはディスクの資料から引いているので、**画面が古いほうが
   * 疑わしい。** 読み直してもう一度だけ探す。
   *
   * それでも無ければ、**黙って終わらない。** 押しても何も起きないと、
   * 作者からは壊れているようにしか見えない。
   *
   * @param options.collapseList 一覧を畳んで出す。**本文の用語から開いた
   *   ときだけ**（作者の依頼、2026-08-28）。本文の隣へ並べる資料なので、
   *   狭い幅を一覧に取られると肝心の中身が読めない
   * @param options.view どちらの画面で見せるか。作者が開くよう頼んだときは `read`。
   *   **省くと、いま見えている画面のまま**中身だけを替える（本文のカーソルを追うとき。
   *   編集の画面で書いている途中に、画面ごと替えない。設計書6.125）
   */
  async showRecord(
    kind: SettingsKind,
    id: string,
    options: { collapseList?: boolean; view?: SettingsView } = {}
  ): Promise<void> {
    let detail = this.detailOf(kind, id);
    if (!detail) {
      await this.refreshFromDisk();
      detail = this.detailOf(kind, id);
    }
    if (!detail) {
      // **記録の直前に書き先を向ける**（0.43.3 と同じ）。ほかの機能が
      // 別の作品へ向け直していることがあるので、覚えずに毎回向ける
      useLogFile(this.work.folderPath);
      logStep(
        `設定資料パネル：用語（${kind}/${id}）が資料に見つかりませんでした`
      );
      void vscode.window.showInformationMessage(
        "設定資料に見つかりませんでした。抽出し直すと直ることがあります。"
      );
      return;
    }

    // **開いた直後の画面へ送っても捨てられる**（スクリプトがまだ走っていない）。
    // 用語から開くときは、パネルもその場で作られていることがある
    await this.whenReady();
    // **送ったことを記録する**（作者の報告、2026-08-28「用語上で右クリック
    // したとき、パネルの説明は切り替わりません」）。ここまで来ていれば
    // 疑うのは画面側、来ていなければ経路の手前と、切り分けられる
    useLogFile(this.work.folderPath);
    logStep(
      `設定資料パネル：${this.work.title} の ${kind}/${id} を画面へ送りました`
    );
    this.post({
      type: "focus",
      kind,
      id,
      detail,
      ...(options.collapseList ? { collapseList: true } : {}),
      ...(options.view ? { view: options.view } : {}),
    });
  }

  /**
   * 相談パネルから、留意点つきで再読込を始める（設計書6.31.3）。
   *
   * **再読込そのものは `handleEnrich` を通す。** ここで組み立て直すと、
   * 片方だけ直したときに「画面のボタンからと相談からで結果が違う」
   * 食い違いが出る。この口がするのは、対象を開いて留意点を渡すことだけ。
   *
   * 名前の照合は呼び出し側（相談パネル）が済ませているが、開くまでの間に
   * 消えていることもあるので、ここでも実在を確かめる。
   */
  async reloadRecordFromChat(
    kind: SettingsKind,
    id: string,
    notes?: string
  ): Promise<void> {
    this.reveal();

    const detail = this.detailOf(kind, id);
    if (!detail) {
      this.post({
        type: "error",
        message:
          "読み直す設定が見つかりませんでした。資料が変わったようです。",
      });
      return;
    }

    // **画面が受け取れるようになるまで待つ。** 開いた直後は、送っても
    // 捨てられる（スクリプトがまだ走っていない）。待たないと、
    // 提案ができたころに画面が空のままになる
    await this.whenReady();
    // 留意点も一緒に送って、画面の入力欄へ映す。何を添えて読み直したのかが
    // 見えないと、出てきた提案の理由を作者が確かめられない
    // 提案は編集の画面に出る
    this.post({ type: "focus", kind, id, detail, notes, view: "edit" });

    try {
      await this.handleEnrich(kind, id, notes);
    } catch (error) {
      // handleMessage の外から呼ばれるので、後片付けはここで行う
      this.setBusy(false);
      this.post({ type: "error", message: describeError(error) });
    }
  }

  /**
   * 画面（WebView）が受け取れる状態になるまで待つ。
   *
   * 作ったばかりのパネルへ送ったメッセージは**届かずに捨てられる**。
   * 作者が押してから開く経路（相談パネルからの再読込）でだけ要る。
   *
   * 待ち切れなくても先へ進む。画面が既に動いていれば映るし、
   * ここで止まると作者は何も起きないまま待たされる。
   *
   * **既に `ready` を受け取っていれば、その場で解決する。** 一度きりの
   * 知らせを待ち続けると、開きっぱなしのパネルへは二度と送れなくなる。
   *
   * **待ち切れなかったことは黙って捨てない**（作者の報告、2026-08-28）。
   * 「押しても切り替わらない」を調べるとき、ここを通ったのかどうかが
   * 分からないと、画面側と拡張機能側のどちらを見ればよいか決められない。
   */
  private whenReady(timeoutMs = 5_000): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        useLogFile(this.work.folderPath);
        logStep(
          `設定資料パネル：画面の準備（ready）を${timeoutMs}ミリ秒待ちきれず、` +
            "そのまま送りました"
        );
        resolve();
      }, timeoutMs);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private markReady(): void {
    if (this.ready) return;
    this.ready = true;
    for (const resolve of this.readyWaiters) resolve();
    this.readyWaiters = [];
  }

  /**
   * ファイルを外から書き換えたあとに読み直す。
   *
   * **開いたままのパネルは、自分では気づかない。** 重複をまとめると
   * レコードが減るのに、画面には消えたはずの人物が残り続けていた
   * （実機で発覚、2026-08-15）。古い一覧から選ぶと「見つかりません」になる。
   *
   * **見ている場所は保つ。** 送るのは `init` で、画面側の `init` は
   * 一覧（`groups`）を入れ替えて描き直すだけである——選んでいる種類
   * （`activeKind`）・選択中の id（`selected`）・絞り込みの語・右側に
   * 出している詳細には触らない。読み直しのたびに人物タブが先頭へ戻ると、
   * 外の変更を映すたびに作者の手が止まる。
   * **保てないのは一覧のスクロール位置だけ**（行を作り直すため）。
   *
   * **書く操作と同じ列に並ぶ。** 書いている途中に読み直すと、置き場の照合の控えが入れ替わり、次の
   * ［保存］が「外で変更されています」と断られる。訊く窓は列の外で出すので、窓の答えは待たない。
   * 番の中（`inWriteTurn` に渡した処理）からは呼ばない（自分を待って止まる）
   */
  async refreshFromDisk(): Promise<void> {
    await this.inWriteTurn(() => this.loadAll());
  }

  /**
   * 原稿で打った読みで、空だった読みを裏で埋めたことを画面へ伝える（設計書6.42.2）。
   *
   * `refreshFromDisk` は詳細を描き直さないので、その項目を開いていると読みの欄が
   * 空のまま残り、作者がほかの欄を直して［保存］を押すと、埋めた読みを空で
   * 消してしまう。**読み直してから**呼ぶ（照合に使う控えを新しくしておく）
   */
  notifyReadingFilled(
    kind: SettingsKind,
    id: string,
    reading: string,
    /** 別名の読みを埋めたときの別名（設計書6.42.2）。無ければ名前の読み */
    alias?: string
  ): void {
    this.post({ type: "readingFilled", kind, id, reading, ...(alias ? { alias } : {}) });
  }

  /**
   * 番号の重なりを直したことを画面へ伝える（設計書5.5.5.1）。
   *
   * 画面は開いている1件を番号で覚えている。番号を替えた人物を開いたままにすると、
   * 次の［保存］が、元の番号を保った**別の人物**へ書き込んでしまう
   */
  followRenumbered(settled: readonly SettledId[]): void {
    const records = settled.flatMap(({ directory, name, oldId, newId }): RenumberedItem[] => {
      const kind = kindOfSettingsFile(`/${directory}/${oldId}.json`);
      return kind && kind !== "customFields" ? [{ kind, name, oldId, newId }] : [];
    });
    const from = (this.renumberings ??= []).length;
    this.renumberings.push(records);
    for (const entry of [...(this.openedRecords?.values() ?? [])]) {
      if (!records.some((record) => record.kind === entry.kind && record.oldId === entry.id)) continue;
      const newId = this.renumberedSince(from, entry.kind, entry.id, entry.openedName);
      if (!newId) continue;
      // 開いている1件の番号はここで合う。重なっていた印を残すと、このあとほかの機械で
      // 改名されただけのものまで「別の資料」と見て断ってしまう
      const names = new Map(entry.names);
      for (const record of records) if (record.kind === entry.kind) names.set(record.newId, record.name);
      this.openedRecords?.set(openedKey(entry.kind, newId, entry.openedName), {
        ...entry,
        id: newId,
        names,
        sawDuplicate: false,
      });
    }
    if (this.narratorMoves) {
      const { recordId, name } = this.narratorMoves;
      this.narratorMoves.recordId = this.renumberedSince(from, "character", recordId, name) ?? "";
    }
    this.post({ type: "renumbered", records });
  }

  /**
   * `from` 回目より後の直しで、この資料が何番になったか。直しに入っていなければ元の番号。
   * 同じ名前どうしで決められなければ undefined（どちらかへ当てずっぽうで書かない）
   */
  private renumberedSince(
    from: number,
    kind: SettingsKind,
    id: string,
    name: string
  ): string | undefined {
    let current = id;
    for (const records of (this.renumberings ?? []).slice(from)) {
      const same = records.filter((record) => record.kind === kind && record.oldId === current);
      if (same.length === 0) continue;
      const mine = same.filter((record) => record.name === name);
      if (mine.length !== 1) return undefined;
      current = mine[0].newId;
    }
    return current;
  }

  /**
   * AI の答えに添える番号。待つ間に番号が直されていれば、いまの番号。同じ名前どうしで決められない・持ち主が
   * 別の資料に替わっていれば空（画面は、いまの持ち主の欄に出さず、反映も止める。設計書5.5.5.1）
   */
  private answerId(from: number, kind: SettingsKind, id: string, name: string): string {
    const now = this.renumberedSince(from, kind, id, name);
    return now === undefined || this.replacedRecord(kind, now, name) ? "" : now;
  }

  async initialize(): Promise<void> {
    const nonce = createNonce();
    this.panel.webview.html = buildSettingsPanelHtml(
      nonce,
      this.panel.webview.cspSource
    );
    await this.refreshFromDisk();
  }

  /** 全部読む。**番の中から呼ぶ**（外からは `refreshFromDisk`） */
  private async loadAll(): Promise<void> {
    // **読んだ種類から、すぐ入れ替える。** 置き場は読んだ時点で照合の控えを新しくするので、全部を
    // 読み終えるまで古い記録を持っていると、そのあいだの［保存］が古い記録から組んで、照合も通る
    const loadedCharacters = await this.characterStore.loadAll();
    this.characters = loadedCharacters.characters;
    this.characterLoadErrors = loadedCharacters.errors;
    const loadedAbilities = await this.abilityStore.loadAll();
    this.abilities = loadedAbilities.records;
    const loadedLocations = await this.locationStore.loadAll();
    this.locations = loadedLocations.records;
    const loadedOrganizations = await this.organizationStore.loadAll();
    this.organizations = loadedOrganizations.records;
    const loadedWorld = await this.worldStore.loadAll();
    this.worldItems = loadedWorld.records;
    this.worldGroupDraft = await readWorldGroupDraft(this.work);
    this.loadErrors = [
      ...loadedCharacters.errors,
      ...loadedAbilities.errors,
      ...loadedLocations.errors,
      ...loadedOrganizations.errors,
      ...loadedWorld.errors,
    ];
    this.repairStopped = await hasStoppedRepair(this.work);
    this.duplicatedIds = new Set(
      this.loadErrors.flatMap(({ duplicate }) =>
        duplicate ? [`${duplicate.directory}/${duplicate.id}`] : []
      )
    );
    for (const [key, entry] of this.openedRecords ?? []) {
      if (this.isDuplicated(entry.kind, entry.id)) {
        if (!entry.sawDuplicate) this.openedRecords?.set(key, { ...entry, sawDuplicate: true });
      } else if (
        entry.sawDuplicate &&
        this.find(entry.kind, entry.id) &&
        !ownerReplaced(entry, entry.openedName, entry.id, this.recordsOf(entry.kind))
      ) {
        // 同期の途中で、改名の前と後のファイルが一瞬2つ見えただけだった
        this.openedRecords?.set(key, { ...entry, sawDuplicate: false });
      }
    }

    // 能力体系が壊れていても、人物と場所は読めるので画面は出す
    try {
      this.abilitySystem = await this.systemStore.load();
    } catch {
      this.abilitySystem = undefined;
    }

    // 項目の定義が読めなくても、既定の項目は編集できる。
    // 直し方は「一覧に項目を増やす」で伝えるので、ここでは黙って空にする
    this.customFieldSet = await this.customFieldStore.loadOrEmpty();
    this.customFields = fieldsFor(this.customFieldSet, "character");
    this.workInfo = await this.loadWorkInfo();
    this.synopsisTexts = this.workInfo.episodes.map((episode) => episode.synopsis);
    this.pendingUpdatesText = await this.countPendingUpdates();
    this.imePrimary = (await loadImePrimaryReadings(this.work)).primary;
    // 語り手の欄を出すかは本文で決める。**画面は待たせない**（作者の決まり 2026-12-05
    // 「確かめ中も先に出して、ほかの操作をできるように」）。判定が済んだら、開いている
    // 人物の欄へ後から足す（描き直さない——作者の書きかけを消さないため）。印のある
    // 人物がいれば判定を待たずに出る。本文を読むのはパネルにつき1回だけ
    // （読めなかったときは次の読み直しでもう一度試す）
    this.firstPersonWorkLoading ??= this.decideFirstPersonWork();

    this.post({
      type: "init",
      groups: this.groups(),
      workInfo: this.workInfoView(),
      notice: this.notice(),
    });
  }

  private notice(): string {
    return describeSettingsLoadErrors(this.loadErrors);
  }

  /**
   * 一人称の語りがある作品かを本文から決める（`showsNarratorField`。設計書6.5.9）。
   * 読めなければ「無い」として扱う——欄が出ないだけで、付いている印は
   * `narratorFieldShown` が別に見るので、作者の書いた値は見えなくならない
   */
  private async decideFirstPersonWork(): Promise<void> {
    try {
      const loaded = await loadExcerptSources(this.work);
      const memoMarkers = await readMemoMarkers(this.work);
      this.firstPersonWork = showsNarratorField(
        loaded.sources.map((source) => blankMemoLines(source.text, memoMarkers)),
        []
      );
      // 印のある作品では欄はもう出ている。一人称の作品と分かったときだけ、開いている
      // 人物の欄へ後から足す（画面は自分の開いている人物の分だけを使う）
      if (this.firstPersonWork && !hasNarratorMark(this.characters)) {
        await this.whenReady();
        this.post({
          type: "narratorFields",
          fields: Object.fromEntries(
            this.characters.map((character) => [character.id, narratorMarkFields(character)])
          ),
        });
      }
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("設定資料パネル：語り手の欄を出すかを決める本文を読めなかった（欄は印のある作品だけに出す）", {
        error: error instanceof Error ? error.message : String(error),
      });
      this.firstPersonWork = false;
      // 次の読み直しで試し直す（一度読めなかっただけで、このパネルでは出ないままにしない）
      this.firstPersonWorkLoading = undefined;
    }
  }

  /** 人物の画面に地の文の語り手の欄を出すか。印を付けた人物がいれば、本文の判定によらず出す */
  private narratorFieldShown(): boolean {
    return this.firstPersonWork === true || hasNarratorMark(this.characters);
  }

  /**
   * 画面へ送る作品情報。**呼び合いは送る直前に組む**（設計書6.92）。
   *
   * 呼び合いの材料は人物レコードで、ディスクから読んだ文書ではない。
   * `loadWorkInfo` の結果に混ぜて持つと、絞りを切り替えるたびに
   * 紹介文とあらすじまで読み直すことになる。
   */
  private workInfoView(): WorkInfoView {
    return {
      ...this.workInfo,
      // 範囲（第M〜N話）は作品ぜんたいの一覧だけに効かせる。人物詳細の節は
      // 話の絞りだけを持つ（`AddressScope.range` の注記）
      addresses: buildAddressListView(this.characters, {
        ...this.addressScope(),
        range: this.addressRange,
      }),
    };
  }

  private addressScope(): AddressScope {
    return {
      chapter: this.manuscriptChapter,
      showAll: this.showAllAddresses,
    };
  }

  /**
   * いま開いている本文の話数を伝える（設計書6.92。作者の依頼、2026-09-13）。
   *
   * **本文から資料を開いた経路だけが呼ぶ。** メニューから開いたときは
   * 話数が無く、これまでどおり全部出る。
   *
   * **話が変われば絞りを掛け直す。** 「全部を見る」を押したのは
   * その話を書いていたときの判断なので、別の話へ移ったら持ち越さない。
   * 同じ話のあいだは作者の選択を保つ（用語を押すたびに絞り直されると、
   * 全部を見る操作が効かないように見える）。
   */
  setChapterContext(chapter: number | null): void {
    if (chapter === this.manuscriptChapter) return;
    this.manuscriptChapter = chapter;
    this.showAllAddresses = false;
    // 一覧（作品情報タブ）も新しい話で組み直す。詳細はこの直後の
    // showRecord が送るので、ここでは送らない
    this.post({
      type: "init",
      groups: this.groups(),
      workInfo: this.workInfoView(),
      notice: this.notice(),
    });
  }

  /**
   * 作品全体の資料（紹介文・キャッチコピー・各話あらすじ）を集める。
   *
   * **設定資料集にも載せる**（作者の要望、2026-08-16）。人物や場所と並んで
   * 作品の資料なのに、`設定/synopsis.md` を自分で開くしか見る方法が無く、
   * 「閲覧がわかりにくい」と言われていた。
   *
   * **読むだけにする。** 紹介文は「作品紹介文」、あらすじは
   * 「各話あらすじ」が真実の在り処を持っている。ここで書き換えられると、
   * どちらが正しいのか分からなくなる。
   */
  private async loadWorkInfo(): Promise<WorkInfoDoc> {
    const info: WorkInfoDoc = { blurb: "", catchphrase: "", episodes: [] };

    try {
      const config = await readWorkConfig(this.work);
      const file = path.join(
        workPaths(this.work, config).settings,
        SYNOPSIS_FILE
      );
      const bytes = await vscode.workspace.fs.readFile(path.toUri(file));
      const doc = parseSynopsisMarkdown(new TextDecoder().decode(bytes));
      info.blurb = doc.blurb.trim();
      info.catchphrase = (doc.catchphrase ?? "").trim();
    } catch {
      // まだ作っていない作品では、この文書自体が無い
    }

    try {
      const set = await new SynopsisStore(this.work).load();
      info.episodes = set.episodes
        .filter((episode) => episode.synopsis.trim())
        .map((episode) => ({
          label:
            episode.chapter !== null
              ? `第${episode.chapter}話${episode.title ? ` ${episode.title}` : ""}`
              : episode.fileName,
          synopsis: episode.synopsis.trim(),
        }));
    } catch {
      // あらすじが読めなくても、紹介文だけは見せられる
    }

    return info;
  }

  private groups(): Record<SettingsKind, SettingsListItem[]> {
    return {
      character: buildCharacterListItems(this.characters),
      ability: buildAbilityListItems(this.abilities),
      organization: buildOrganizationListItems(
        this.organizations,
        this.characters
      ),
      location: buildLocationListItems(this.locations),
      world: buildWorldListItems(this.worldItems),
    };
  }

  private readingRecords(): ReadingRecords {
    return {
      characters: this.characters,
      abilities: this.abilities,
      organizations: this.organizations,
      locations: this.locations,
      worldItems: this.worldItems,
      customFields: this.customFieldSet,
    };
  }

  private find(
    kind: SettingsKind,
    id: string
  ): SettingsRecord | undefined {
    if (kind === "character") {
      return this.characters.find((item) => item.id === id);
    }
    if (kind === "ability") return this.abilities.find((item) => item.id === id);
    if (kind === "organization") {
      return this.organizations.find((item) => item.id === id);
    }
    if (kind === "world") return this.worldItems.find((item) => item.id === id);
    return this.locations.find((item) => item.id === id);
  }

  /**
   * 読みの欄。IMEで打った読みが入っている読みと違えば、提案を添える
   * （設計書6.42.2。作者の裁定、2026-10-24）。名前の読みだけを見る
   */
  private readingField(
    label: string,
    record: { name: string; autoGenerated: boolean; reading: string | null }
  ): DetailField {
    // まだ読み込んでいない（開いた直後）なら提案を出さない
    const suggestion = imeSuggestionFor(record, this.imePrimary ?? new Map());
    return {
      ...field("reading", label, record.reading),
      ...(suggestion ? { imeReading: suggestion } : {}),
    };
  }

  /**
   * 別名の読みの欄（設計書6.42.2）。別名の欄のすぐ下に置き、1行に1つ「別名=読み」。
   * IMEで別名を打った読みが入っている読みと違えば、別名ごとに提案を添える
   * （名前の読みの提案と同じ裁定。保存は作者が押す）
   */
  private aliasReadingsField(record: {
    name: string;
    aliases: string[];
    autoGenerated: boolean;
    aliasReadings?: AliasReadings;
  }): DetailField {
    const suggestions = imeAliasSuggestionsFor(record, this.imePrimary ?? new Map());
    return {
      ...field("aliasReadings", "別名の読み（1行に1つ「別名=読み」）", formatAliasReadingsForEdit(record), true),
      hint:
        "読み上げで別名をこの読みで読みます（効くのは漢字を含む2字以上の別名）。そうした別名を並べています。" +
        "読みを書いて「保存」を押してください（空のままなら読みなし）。",
      ...(suggestions.length > 0 ? { imeAliasReadings: suggestions } : {}),
    };
  }

  private detailOf(kind: SettingsKind, id: string): DetailView | undefined {
    const record = this.find(kind, id);
    if (!record) return undefined;
    this.rememberOpened(kind, record, record.name);
    return this.detailViewOf(kind, id, record);
  }

  /** いまの記録を画面の形にする。**控えは動かさない**（保存の前の見比べにも使う） */
  private detailViewOf(kind: SettingsKind, id: string, record: SettingsRecord): DetailView {
    if (kind === "character") {
      const character = record as Character;
      return {
        kind,
        id,
        name: character.name,
        autoGenerated: character.autoGenerated,
        readOnly: [
          { label: "一人称", value: character.firstPerson.default ?? "" },
          // 宿り（2026-10-18）。心の側にも体の側にも出す。体の側は記録を持たないので、
          // ここで見えないと、太志の記録を開いた作者しか宿りに気づけない
          ...describeDwellings(character, this.characters),
        ].filter((entry) => entry.value),
        checks: checksOf(this.readingRecords(), kind, id),
        reference: [
          // 性格の面（2026-09-24 夜）。どの話で見えた面かと、作中で変わった
          // ものを作者が決める口。変化の行より先に置く——面は毎回積まれる
          // ので、何が積まれたかを先に見られるようにする
          ...personalityFacetLines(character.personalityFacets ?? []),
          ...personalitySummaryLines(character),
          // 口調の面（2026-09-25）。どの話のどの台詞から読んだかを見せる
          ...speechStyleFacetLines(character.speechStyleFacets ?? []),
          // 「第N話から口調が変わった」を記録する口（J9）
          ...speechStyleChangeLines(character),
          ...referenceLines(
            character.conflicts,
            character.evidence,
            character.changes,
            character.appearedChapters,
            // 要確認（根拠が無いので本体へ入れていない変化）を見分けるのに、
            // いまの本体の値が要る
            (field) => (isCharacterTextField(field) ? character[field] : null),
            character.rejectedValues,
            characterCentrality(character, { synopses: this.synopsisTexts }),
            dwellingSplitOf(character, this.characters)
          ),
        ],
        fields: [
          nameField(character.name, character.aliases),
          // 紹介は文章なので、1行の入力欄では書いた内容が隠れる
          field(
            "summary",
            `紹介（${SUMMARY_MAX_CHARS}字以内）`,
            introductionOf(character),
            true
          ),
          field("gender", "性別", character.gender),
          field("affiliation", "所属", character.affiliation),
          this.readingField("読み", character),
          field("aliases", "別名（読点区切り）", character.aliases.join("、")),
          this.aliasReadingsField(character),
          field("role", "役割", character.role),
          field("personality", "性格", character.personality, true),
          // 口調（2026-09-25）。面が積まれても、欄には「／」でつないだ全体が出る
          field("speechStyle", "口調", character.speechStyle ?? null, true),
          field("appearance", "外見", character.appearance, true),
          field("looks", "1行に1つ。分かる所だけで構いません", formatLooksForEdit(character.physical), true),
          // 関係（作者の依頼「B3」、2026-09-22 未明）。**それまで画面に欄が無く**、
          // 抽出が入れた誤り（「ターナ=父の娘」）を直す手段がどこにも無かった。
          // 相手側の記録は説明に並べるだけで、こちらからは書き換えない
          {
            ...field(
              "relations",
              "関係（1行に1つ「相手=関係」）",
              formatRelationsForEdit(character.relations),
              true
            ),
            hint: describeRelationEditHint(
              character.name,
              incomingRelations(this.characters, id),
              character.relations,
              relationKeyOf(this.characters)
            ),
            // 退けた関係（2026-09-23）。消した・言葉を変えた関係を、次の抽出と
            // 外部AIの提案が足さないための記録。ここで見て、取り消せる
            rejected: character.rejectedRelations.map((entry) => ({
              target: entry.target,
              relation: entry.relation,
              note: describeRejectedRelation(entry),
            })),
          },
          // AIの判定を作者が直せるようにする。外れていると、その人物は
          // 一覧の下へ回り、用語ハイライトとIME辞書からも消えたままになる
          checkField(
            "isMob",
            "モブ・集団として扱う（一覧の下へまとめ、ハイライトと辞書から外す）",
            character.isMob
          ),
          // 地の文の語り手の印（作者の答え 2026-12-06。設計書6.5.9）。一人称の語りが
          // ある作品だけに出す
          ...(this.narratorFieldShown() ? narratorMarkFields(character) : []),
          // 主人公の印（作者の裁定、2026-10-17）。物語の中心が誰かは機械には
          // 決められないので、作者がここで付ける。AIは付け外ししない
          checkField(
            "isProtagonist",
            "主人公（中心人物）として扱う（作中での変化の関与度に +10）",
            character.isProtagonist === true
          ),
          // 宿り（作者の裁定、2026-10-18）。憑依・転生・入れ替わりで、この人物の心が
          // 別の人物の体にいるとき。主人公の印と同じく作者だけが書き、AIは書かない
          {
            ...field(
              "dwellings",
              "心と体が別の人物（憑依・転生・入れ替わりで、この人物の心が別の人物の体に入っているとき。1行に1つ「体の持ち主=第4話〜第16話：補足」）",
              formatDwellingsForEdit(character.dwellings),
              true
            ),
            hint:
              `例：「${EXAMPLE_OTHER.givenName}=第4話〜：第17話から${EXAMPLE_OTHER.givenName}の心も戻り、同居」。範囲と補足は省けます。` +
              "書くと、2人は「重複をまとめる」の候補に出なくなり、体の側の資料には" +
              "入っている心の過去として書かれた記述（「前世」「生前」を含む変化）が、本人の変化と分けて並びます。",
          },
          // 作者が足した項目は、既定の項目のあと・メモの前に並べる
          ...customFieldControls(character.customFields, this.customFields),
          field("authorNotes", "作者メモ", character.authorNotes, true),
          field("exportNote", "資料用の補足", character.exportNote, true),
        ],
        separable: separableAliases(character),
        addressNote: buildCharacterAddressView(this.characters, id, this.addressScope())?.needsCheckNote,
        aiNotes: withRenderedNotes(character.aiNotes),
      };
    }

    if (kind === "ability") {
      const ability = record as Ability;
      return {
        kind,
        id,
        name: ability.name,
        autoGenerated: ability.autoGenerated,
        readOnly: [],
        checks: checksOf(this.readingRecords(), kind, id),
        reference: referenceLines(ability.conflicts, ability.evidence),
        fields: [
          nameField(ability.name, ability.aliases),
          field(
            "summary",
            `紹介（${SUMMARY_MAX_CHARS}字以内）`,
            ability.summary,
            true
          ),
          this.readingField("読み", ability),
          field("aliases", "別名（読点区切り）", ability.aliases.join("、")),
          this.aliasReadingsField(ability),
          field("category", "分類", ability.category),
          field("description", "説明", ability.description, true),
          field("cost", "代償", ability.cost, true),
          field("limitation", "制約", ability.limitation, true),
          // 作者が足した項目（2026-09-23〜）。人物と同じく、既定の項目のあと・メモの前
          ...customFieldControls(
            ability.customFields,
            fieldsFor(this.customFieldSet, "ability")
          ),
          field("authorNotes", "作者メモ", ability.authorNotes, true),
          field("exportNote", "資料用の補足", ability.exportNote, true),
        ],
        aiNotes: withRenderedNotes(ability.aiNotes),
      };
    }

    if (kind === "organization") {
      const organization = record as Organization;
      return {
        kind,
        id,
        name: organization.name,
        autoGenerated: organization.autoGenerated,
        readOnly: [],
        checks: checksOf(this.readingRecords(), kind, id),
        reference: referenceLines(organization.conflicts, organization.evidence),
        fields: [
          nameField(organization.name, organization.aliases),
          field(
            "summary",
            `紹介（${SUMMARY_MAX_CHARS}字以内）`,
            organization.summary,
            true
          ),
          this.readingField("読み", organization),
          field(
            "aliases",
            "別名（読点区切り）",
            organization.aliases.join("、")
          ),
          this.aliasReadingsField(organization),
          field("category", "種別", organization.category),
          field("parent", "上位組織", organization.parent),
          field("description", "説明", organization.description, true),
          // 作者が足した項目（2026-09-23〜）。人物と同じく、既定の項目のあと・メモの前
          ...customFieldControls(
            organization.customFields,
            fieldsFor(this.customFieldSet, "organization")
          ),
          field("authorNotes", "作者メモ", organization.authorNotes, true),
          field("exportNote", "資料用の補足", organization.exportNote, true),
        ],
        aiNotes: withRenderedNotes(organization.aiNotes),
      };
    }

    if (kind === "world") {
      const item = record as WorldItem;
      return {
        kind,
        id,
        name: item.name,
        autoGenerated: item.autoGenerated,
        readOnly: [],
        checks: checksOf(this.readingRecords(), kind, id),
        reference: referenceLines(item.conflicts, item.evidence),
        fields: [
          nameField(item.name, item.aliases, "見出し（15字以内）"),
          // 分類は決まった7種。自由入力にすると綴りの揺れで
          // 資料の節が増え、読み込み時の検証でも落ちる
          choiceField("category", "分類", item.category, WORLD_CATEGORY_CHOICES),
          // 読みが要るのは「固有の用語」だけ。見出しは本文に出てこないので
          // 辞書に入れても変換の役に立たない。何のための欄かを見出しに書く
          this.readingField("読み（固有の用語のみ。IME辞書に使う）", item),
          field(
            "aliases",
            "別の言い方（読点区切り）",
            item.aliases.join("、")
          ),
          this.aliasReadingsField(item),
          field("group", "まとまり（一覧と資料での親の見出し）", item.group ?? ""),
          field("description", "内容", item.description, true),
          // 作者が足した項目（2026-09-23〜）。人物と同じく、既定の項目のあと・メモの前
          ...customFieldControls(
            item.customFields,
            fieldsFor(this.customFieldSet, "world")
          ),
          field("authorNotes", "作者メモ", item.authorNotes, true),
          field("exportNote", "資料用の補足", item.exportNote, true),
        ],
        aiNotes: withRenderedNotes(item.aiNotes),
      };
    }

    const location = record as Location;
    return {
      kind,
      id,
      name: location.name,
      autoGenerated: location.autoGenerated,
      readOnly: [],
      checks: checksOf(this.readingRecords(), kind, id),
      reference: referenceLines(location.conflicts, location.evidence),
      fields: [
        nameField(location.name, location.aliases),
        field(
            "summary",
            `紹介（${SUMMARY_MAX_CHARS}字以内）`,
            location.summary,
            true
          ),
        this.readingField("読み", location),
        field("aliases", "別名（読点区切り）", location.aliases.join("、")),
        this.aliasReadingsField(location),
        field("region", "地域", location.region),
        // 位置関係（設計書6.93.7）。地図の絵は描かない——方角と距離だけでは
        // 位置が決まらず、決めたふりの図は誤解を生む
        {
          ...field(
            "relations",
            "位置関係（1行に1つ）",
            formatLocationRelationsForEdit(location.relations ?? []),
            true
          ),
          hint: describeLocationRelationEditHint(),
        },
        field("description", "説明", location.description, true),
        // 作者が足した項目（2026-09-23〜）。人物と同じく、既定の項目のあと・メモの前
        ...customFieldControls(
          location.customFields,
          fieldsFor(this.customFieldSet, "location")
        ),
        field("authorNotes", "作者メモ", location.authorNotes, true),
        field("exportNote", "資料用の補足", location.exportNote, true),
      ],
      aiNotes: withRenderedNotes(location.aiNotes),
    };
  }

  /**
   * 画面で開いたままの1件の番号が、**いまは別の資料のもの**なら、その資料を返す（設計書5.5.5.1）。
   *
   * 番号の重なりの直しが途中で止まる・ほかのパソコンで直した結果が届くと、番号の持ち主が
   * 入れ替わる。画面は番号で覚えているので、気づかずに書くと乙の欄の字が甲に入る。
   *
   * 名前が同じなら同じ資料と見る（`openedName` は開いたときの名前で、作者がいま欄に
   * 打っている名前ではない。画面での改名はここに掛からない）。ほかの機械で改名されただけの
   * ものは通す。見分け方は `ownerReplaced`。
   */
  private replacedRecord(
    kind: SettingsKind,
    id: string,
    openedName: string
  ): SettingsRecord | undefined {
    const now = this.find(kind, id);
    if (!now || now.name === openedName) return undefined;
    // 重なっているあいだは、どちらのファイルが読めているかが一覧の順しだいで替わる
    if (this.isDuplicated(kind, id)) return now;
    const opened = this.openedRecords?.get(openedKey(kind, id, openedName));
    // 控えが無いのは、番号を直したあとに古い番号で届いた便だけ
    if (!opened) return now;
    return ownerReplaced(opened, openedName, id, this.recordsOf(kind)) ? now : undefined;
  }

  /** 開いた（または保存した）1件を控える。`openedName` は画面が送ってくる名前 */
  private rememberOpened(kind: SettingsKind, record: SettingsRecord, openedName: string): void {
    (this.openedRecords ??= new Map()).set(openedKey(kind, record.id, openedName), {
      kind,
      id: record.id,
      openedName,
      record,
      names: new Map(this.recordsOf(kind).map((item) => [item.id, item.name])),
      sawDuplicate: this.isDuplicated(kind, record.id),
    });
  }

  /** いま、同じ番号のファイルが2つ以上あるか */
  private isDuplicated(kind: SettingsKind, id: string): boolean {
    return this.duplicatedIds?.has(`${DIRECTORY_OF[kind]}/${id}`) === true;
  }

  /**
   * 持ち主が替わっていたときの断り。**名前が変わっただけのときと、別の資料になったときの
   * どちらでも正しい案内にする**（見分けられないので断っている）。選び直すと欄が描き直される
   * ので、先に写すよう書く。元の名前の資料がもう無ければ、それを選ぶようには言わない
   */
  private describeReplaced(kind: SettingsKind, id: string, openedName: string, nowName: string): string {
    if (this.isDuplicated(kind, id)) {
      // 元の資料もまだ在る。選び直しても、番号を直すまではどちらも保存できない
      return (
        `「${openedName}」と「${nowName}」が同じ番号になっているため、何も変えていません。入力した文字は残しています。` +
        "一覧の上の［番号の重なりの修正］で直してください。"
      );
    }
    const remains = this.recordsOf(kind).some((item) => item.id !== id && item.name === openedName);
    return (
      `開いていた「${openedName}」は、いまは「${nowName}」になっています。何も変えていません。` +
      (remains
        ? `入力した文字をコピーしてから、名前が変わっただけなら「${nowName}」を、別の資料なら「${openedName}」を、一覧で選び直してください。`
        : `入力した文字をコピーしてから、一覧で「${nowName}」を選び直し、同じ資料かを確認してください。`)
    );
  }

  private recordsOf(kind: SettingsKind): readonly SettingsRecord[] {
    if (kind === "character") return this.characters;
    if (kind === "ability") return this.abilities;
    if (kind === "organization") return this.organizations;
    if (kind === "world") return this.worldItems;
    return this.locations;
  }

  private async handleMessage(
    message: PanelMessage & { openedName?: string }
  ): Promise<void> {
    try {
      if (this.refuseIfReplaced(message)) return;
      switch (message.type) {
        case "ready":
          this.markReady();
          this.post({
            type: "init",
            groups: this.groups(),
            workInfo: this.workInfoView(),
            notice: this.notice(),
          });
          return;
        case "select":
          this.postDetail(message.kind, message.id);
          return;
        case "read":
          this.post({
            type: "reading",
            kind: message.kind,
            id: message.id,
            page: buildReadingPage(this.readingRecords(), message.kind, message.id, this.addressScope()),
          });
          return;
        case "save":
          await this.handleSave(message);
          return;
        case "enrich":
          await this.handleEnrich(message.kind, message.id, message.notes);
          return;
        case "placeMisattributed":
          await this.handlePlaceMisattributed(message);
          return;
        case "applyProposal":
          await this.handleApplyProposal(message);
          return;
        case "approveNote":
          await this.inRecordTurn(message, () => this.handleApproveNote(message));
          return;
        case "deleteNote":
          await this.inRecordTurn(message, () =>
            this.handleDeleteNote(message.kind, message.id, message.noteId)
          );
          return;
        case "forgetRejectedRelation":
          await this.inRecordTurn(message, () =>
            this.handleForgetRejectedRelation(message.id, message.target, message.relation)
          );
          return;
        case "chat":
          await this.handleChat(message.kind, message.id, message.question);
          return;
        case "promoteConflict":
          await this.inRecordTurn(message, () => this.handlePromoteConflict(message.id, message.field));
          return;
        case "dropChanges":
          await this.handleDropChanges(message.id, message.field);
          return;
        case "dropConflictValue":
          await this.handleDropConflictValue(
            message.id,
            message.field,
            message.value,
            message.openedName
          );
          return;
        case "undoRejectedValue":
          await this.inRecordTurn(message, () =>
            this.handleUndoRejectedValue(message.id, message.field, message.value)
          );
          return;
        case "confirmChanges":
          await this.inRecordTurn(message, () => this.handleConfirmChanges(message.id, message.field));
          return;
        case "markPersonalityChange":
          await this.handleMarkPersonalityChange(message.id);
          return;
        case "restorePersonalityFacet":
          await this.handleRestorePersonalityFacet(message.id);
          return;
        case "togglePersonalitySummary":
          await this.inRecordTurn(message, () => this.handleTogglePersonalitySummary(message.id));
          return;
        case "markSpeechStyleChange":
          await this.handleMarkSpeechStyleChange(message.id);
          return;
        case "retire":
          await this.handleRetire(message.kind, message.id, message.unsaved === true);
          return;
        case "separate":
          await this.handleSeparate(message.kind, message.id, message.alias);
          return;
        case "unifyPair":
          await this.handleUnifyPair(
            message.keepId,
            message.absorbId,
            message.selectedId
          );
          return;
        case "distinctPair":
          await this.handleDistinctPair(message.ids, message.selectedId);
          return;
        case "unifyGroup":
          await this.handleUnifyGroup(message, message.selectedId);
          return;
        case "distinctGroup":
          await this.handleDistinctGroup(message.ids, message.selectedId);
          return;
        case "undoPairDecision":
          await this.handleUndoPairDecision(message.selectedId);
          return;
        case "takeWorldGroups":
          await this.handleTakeWorldGroups(message.choices, message.selectedId);
          return;
        case "declineWorldGroups":
          await this.handleDeclineWorldGroups(message.targets);
          return;
        case "clearWorldGroup":
          await this.handleClearWorldGroup(message.category, message.heading, message.selectedId);
          return;
        case "undoWorldGroups":
          await this.handleUndoWorldGroups(message.selectedId);
          return;
        case "applyRuby":
          await this.handleApplyRuby();
          return;
        case "relationGraph":
          await this.handleRelationGraph(message.id);
          return;
        case "locationSketch":
          // 略図はコマンドで開く（パネルどうしが直に読み合うと輪になる）
          await vscode.commands.executeCommand(
            "novelai.openLocationSketch",
            { type: "work", work: this.work },
            message.id
          );
          return;
        case "addressScope":
          this.handleAddressScope(message);
          return;
        case "addressRange":
          this.handleAddressRange(message);
          return;
        case "openPendingUpdates":
          await this.handleOpenPendingUpdates();
          return;
        case "repairDuplicateIds":
          // 選ぶ窓を待たない。放っておかれても、パネルのほかの操作を止めない
          void repairDuplicateIds(this.work);
          return;
      }
    } catch (error) {
      if (WRITES_SETTINGS.has(message.type)) {
        // 書く操作は `busy` を立てない。下ろすと、並んで走っているAIの処理のほうのボタンが戻ってしまう
        this.postWriteError(describeError(error));
        return;
      }
      this.setBusy(false);
      this.post({ type: "error", message: describeError(error) });
    }
  }

  /** 番号の持ち主が、開いたときと替わっていれば断って true */
  private refuseIfReplaced(message: { kind?: SettingsKind; id?: string; openedName?: string }): boolean {
    if (message.openedName === undefined || !message.kind || !message.id) return false;
    const now = this.replacedRecord(message.kind, message.id, message.openedName);
    if (!now) return false;
    this.post({ type: "refused", message: this.describeReplaced(message.kind, message.id, message.openedName, now.name) });
    return true;
  }

  /** 1件を書く、窓を出さない操作。**待つ間に番号の持ち主が替わりうるので、番が来てからもう一度見る** */
  private async inRecordTurn(
    message: { kind?: SettingsKind; id?: string; openedName?: string },
    run: () => Promise<void>
  ): Promise<void> {
    await this.inWriteTurn(async () => {
      if (!this.refuseIfReplaced(message)) await run();
    });
  }

  /**
   * その人物を中心にした相関図を開く（設計書6.38.3）。
   *
   * 押しても何も起きないのがいちばん困るので、繋がっていなければ
   * そう言う（黙って終わらない）。
   */
  private async handleRelationGraph(id: string): Promise<void> {
    if (!relationGraphOpener) {
      void vscode.window.showInformationMessage(
        "人物相関図を開けませんでした。メニューの" +
          "「資料管理 → 資料閲覧 → 人物相関図」からお試しください。"
      );
      return;
    }
    await relationGraphOpener(this.work, id);
  }

  /**
   * 資料の読み仮名を、本文のルビとして振る（設計書6.12.5）。
   *
   * **変わるのは原稿のほうである。** 設定資料の画面から押すが、
   * 書き換わるのは本文なので、対象の話も入れ方も、押したあとに選ばせる。
   *
   * 種類をまたいで集める——人物だけでなく、能力や場所の名前にも
   * 読み仮名は入っている。
   */
  private async handleApplyRuby(): Promise<void> {
    const { applySettingsRuby, collectRubyTerms, pickRubyRecordKinds } =
      await import("./applySettingsRuby.js");
    // **どの種類の資料に振るかを先に選ばせる**（作者の裁定、2026-09-08）。
    // 場所「教室」にまで {教室|きょうしつ} が付いた。読みが要るのは
    // ほぼ人名なので、既定は人物だけにし、ほかは選べば入る
    /*
      **シリーズでつないだ作品の読み仮名も選べる**（設計書6.95.3）。

      既定では選ばれない。振るかどうかは作品ごとの判断で、別視点の作品に
      本編と同じルビを一律で振りたいとは限らないためである。
      つないでいなければ0語なので、これまでと同じ4つの並びに見える。
    */
    const { loadSeriesTerms } = await import("../core/seriesSettings.js");
    const seriesRecords = (await loadSeriesTerms(this.work)).map((term) => ({
      name: term.text,
      reading: term.reading,
    }));

    const chosen = await pickRubyRecordKinds([
      { kind: "character", label: "人物", records: this.characters },
      { kind: "ability", label: "能力", records: this.abilities },
      { kind: "location", label: "場所", records: this.locations },
      { kind: "organization", label: "組織", records: this.organizations },
      { kind: "series", label: "シリーズの作品", records: seriesRecords },
    ]);
    if (!chosen) return;
    const terms = collectRubyTerms(chosen);
    await applySettingsRuby(this.work, terms);
  }

  private postDetail(kind: SettingsKind, id: string): void {
    const detail = this.detailOf(kind, id);
    if (!detail) {
      this.post({ type: "error", message: "選択した設定が見つかりません。" });
      return;
    }
    this.post({ type: "detail", detail });
  }

  /**
   * 呼び合いの絞りを切り替える（設計書6.92）。
   *
   * **画面には何も判断させない。** 絞り込みも文言もこちら（`addressPairsView`）
   * が持ち、画面は受け取ったものを並べるだけにしてある。WebViewのスクリプトは
   * 単体テストから触れないので、判断をそちらへ置くと確かめる手段が無くなる。
   *
   * 開いている1件も一緒に送り直す。一覧だけ切り替わって人物詳細の節が
   * 前のままだと、同じ画面に別の絞りの結果が並ぶ。
   */
  private handleAddressScope(message: AddressScopeMessage): void {
    this.showAllAddresses = message.all;
    this.postAddresses(message);
  }

  /**
   * 呼び合いの一覧の話数のつまみ（作者の答え 2026-11-10）。
   * M＞N の入れ替えと端の寄せは `normalizeChapterRange` の1か所で決める
   */
  private handleAddressRange(message: AddressRangeMessage): void {
    this.addressRange = normalizeChapterRange(
      message.from,
      message.to,
      addressLastChapter(this.characters)
    );
    this.postAddresses(message);
  }

  private postAddresses(message: { kind?: SettingsKind; id?: string }): void {
    this.post({
      type: "addresses",
      workInfo: this.workInfoView(),
      detail:
        message.kind && message.id
          ? this.detailOf(message.kind, message.id)
          : undefined,
    });
  }

  /**
   * 食い違いを「作中の変化」として確定させる（設計書6.18）。
   *
   * **値はどちらも消えない。** 判断待ちの印が外れ、変化の記録へ移るだけである。
   * 項目そのものには、いちばん後ろの話に出てきた値を入れ直す
   * （残さないと資料の外見が第1話の姿のままになる）。
   *
   * `autoGenerated` は変えない。作者が触ったのは1項目の読み方であって、
   * レコード全体を引き取ったわけではない。以後の抽出でこの食い違いが
   * 立て直されないことは `characterMerge` 側で担保している。
   */
  private async handlePromoteConflict(
    id: string,
    field: string
  ): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }

    // **作者が押したので、作者が認めた変化として記録する**（2026-09-23）。
    // 根拠の無い値でも、以後の抽出で本体を動かせる変化になる
    const promotion = promoteConflictToChanges(character, field, {
      confirmedByAuthor: true,
    });
    if (!promotion) {
      // 別の窓で先に処理された場合など。読み直して今の状態を見せる
      await this.reloadAfterSave(
        "character",
        id,
        "その食い違いは、すでに記録されています。"
      );
      return;
    }

    await this.persist("character", applyPromotion(character, field, promotion));
    await this.reloadAfterSave(
      "character",
      id,
      `「${field}」を作中の変化として記録しました。`
    );
  }

  /**
   * 食い違いの値の1つを「誤り」として一度で落とす（作者の裁定、2026-09-26 深夜）。
   *
   * これまでは［作中の変化として記録］してから、変化の行の［誤りを落とす］で
   * 選び直す2手が要った（0.89.5 の F4 の担当の報告）。
   *
   * **落とすのは作者が押した値だけ**（CLAUDE.md 規則2）。確認の窓は出さない
   * ——押した札に値が書いてあり、落とした値は資料の「誤りとして落とした値」に
   * 残るので、取り違えても作者が見て欄を直せる。中身は `dropConflictValue`
   * （本体を入れ替えるのは、作者が本体の値を誤りとし、残りが1つのときだけ）。
   */
  private async handleDropConflictValue(
    id: string,
    field: string,
    value: string,
    openedName?: string
  ): Promise<void> {
    let done = "";
    await this.inRecordTurn({ kind: "character", id, openedName }, async () => {
      const character = this.characters.find((entry) => entry.id === id);
      if (!character) {
        this.postWriteError("選択した設定が見つかりません。");
        return;
      }

      const open = character.conflicts.find((entry) => entry.field === field);
      const left = open ? conflictValuesOf(open).filter((one) => one !== value) : [];
      const outcome = dropConflictValue(
        character,
        field,
        value,
        new Date().toISOString()
      );
      if (!outcome) {
        // 別の窓で先に処理された場合など。読み直して今の状態を見せる
        await this.reloadAfterSave(
          "character",
          id,
          `「${field}」の食い違いに、その値はもうありません。`
        );
        return;
      }

      await this.persist("character", outcome.character);
      const body = isCharacterTextField(field)
        ? outcome.character[field]
        : undefined;
      done =
        `「${field}」の「${value}」を誤りとして落としました（「誤りとして落とした値」に残してあります）。` +
        (outcome.bodyReplaced && body ? `欄は「${body}」にしました。` : "") +
        (outcome.bodyStillDropped
          ? "欄はまだ落とした値のままです。" +
            (outcome.resolved && left.length === 1
              ? `残った値は「${left[0]}」です。欄を直してください。`
              : "残った値を見て、欄を直してください。")
          : "") +
        (outcome.resolved ? "" : "ほかの値の食い違いは、まだ残っています。");
    });
    // 食い違いは `設定/characters.md`（編集部へ渡す資料）にも載っている。
    // パネルの保存経路は作り直さないので、変化を落とすときと同じく作り直す
    if (done) await this.remakeDocsThenReload(id, done);
  }

  /**
   * 人物の資料集を作り直してから、画面を読み直す。**作り直すのは番の外**——書けなかったときに、作者が
   * 知らせを閉じるのを待つので、番の中で呼ぶと［保存］も読み直しも止まる
   */
  private async remakeDocsThenReload(id: string, notice: string): Promise<void> {
    await generateSettingsDocs(this.work, {
      kinds: ["characters"],
      silent: true,
    });
    await this.inWriteTurn(() => this.reloadAfterSave("character", id, notice));
  }

  /**
   * 「誤りとして落とした値」の印を1件外す（作者の裁定、2026-09-26）。
   *
   * 外すのは「次の抽出や外部AIの提案が、この値をまた出してよい」と許すことで、
   * **食い違いの記録も本体の値も元へ戻さない**（`undoRejectedValue`）。落とした
   * ときに本体が入れ替わっていても、それは作者が決めた結果なので黙って巻き
   * 戻さない。確認の窓は出さない——外しても値は資料に入らず、次の抽出で
   * また出れば食い違いとして並ぶだけなので、取り違えても失うものが無い。
   *
   * 保存は人物の既存の経路（`persist` → `saveOrUpdate`。読み込み時のハッシュと
   * 照合し、外で書き換えられていれば止まる）。`autoGenerated` は変えない
   * （退けた関係を外すときと同じ。作者が触ったのは記録の1件である）。
   * 落とした値は資料集（`characters.md`）に載せていないので、作り直さない。
   */
  private async handleUndoRejectedValue(
    id: string,
    field: string,
    value: string
  ): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const updated = undoRejectedValue(character, field, value);
    if (!updated) {
      // 別の窓で先に外された場合など。読み直して今の状態を見せる
      await this.reloadAfterSave(
        "character",
        id,
        `「${field}」の「${value}」は、誤りとして落とした値にもうありません。`
      );
      return;
    }
    await this.persist("character", updated);
    await this.reloadAfterSave(
      "character",
      id,
      `「${field}」の「${value}」の誤りの印を外しました。` +
        "次の抽出でこの値がまた出れば、食い違いとして並びます。"
    );
  }

  /**
   * 記録された変化から、誤って入ったものを落とす（作者の裁定、2026-09-21）。
   *
   * 抽出は話者を取り違えることがある。実データでは、呼びかけられた側の
   * 名前を話し手と読み、女性の人物の第1話に「リーダー格の男性。」という
   * 変化が3項目ぶん残った。レコード本体は作者が直せても、**変化の記録を
   * 消す手段がどこにも無かった**——MCP（`novel.propose`）では `changes` が
   * 白名簿の外で、この画面にも落とす口が無かった。
   *
   * **落とすものは作者に選ばせる。** どれが取り違えかはAIには決められない
   * （設計書6.18と同じ立場）。行は1行に連結したまま、押した先で選ばせる。
   *
   * **レコード本体の項目は触らない。** 変化を落としたついでに書き換えると、
   * 作者がすでに直した値を押し流す（CLAUDE.md 規則2）。
   */
  private async handleDropChanges(id: string, field: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }

    const picks = changeDropPicks(changesOfField(character.changes, field));
    if (picks.length === 0) {
      // 別の窓で先に処理された場合など。読み直して今の状態を見せる
      await this.inWriteTurn(() =>
        this.reloadAfterSave("character", id, `「${field}」に、落とせる変化の記録はありません。`)
      );
      return;
    }

    const chosen = await showQuickPickKeepingFocus(picks, {
      // **まとめて選ばせる。** 1度の取り違えが同じ話に何件も残るので
      // （実データでは第1話に3項目）、1件ずつ確認を繰り返させない
      canPickMany: true,
      title: `「${field}」の変化から、誤って入ったものを落とす`,
      placeHolder:
        "落とす記録を選んでください（複数選べます）。選ばなかったものは残ります。",
      // 選んでいる途中でパネルへ目を移すと消える。選択が消えると
      // どれを落とすつもりだったか分からなくなる
      ignoreFocusOut: true,
    });
    // 何も選ばずに閉じたなら、何もしない（取り消しと同じ）
    if (!chosen || chosen.length === 0) return;
    let count = 0;
    await this.inWriteTurn(async () => {
      const current = this.characterAfterAsking(character);
      if (!current) return;
      const { changes, dropped } = dropChanges(
        current.changes,
        chosen.map((pick) => pick.key)
      );
      if (dropped === 0) {
        await this.reloadAfterSave(
          "character",
          id,
          "その記録は、すでに落とされています。"
        );
        return;
      }
      await this.persist("character", { ...current, changes });
      count = dropped;
    });

    // **設定JSONを書くだけでは、編集部へ渡す資料は直らない。**
    // `設定/characters.md` は「設定資料集を出力」で作られる生成物で、
    // パネルの保存経路は作り直していない。誤りが出るのはその資料なので、
    // ここだけは明示的に作り直す（人物のぶんだけでよい）
    if (count > 0) {
      await this.remakeDocsThenReload(id, `「${field}」の変化を${count}件落とし、設定資料集を作り直しました。`);
    }
  }

  /**
   * 要確認の変化を、作者が「正しい」と認める（作者の裁定、2026-09-23）。
   *
   * 根拠（本文の引用）の無い変化は、抽出が記録しても本体の値を動かさない。
   * 作者が画面で認めたら、その変化に印（`confirmed`）を立て、後ろの話の値なら
   * 本体へ入れる。**値はどれも消さない。** 誤りだったなら、隣の
   * 「誤りを落とす」で作者が落とす。
   *
   * `autoGenerated` は変えない（`handlePromoteConflict` と同じ理由）。
   */
  private async handleConfirmChanges(id: string, field: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }

    const outcome = confirmHeldChanges(character, field);
    if (outcome.confirmed === 0) {
      // 別の窓で先に処理された場合など。読み直して今の状態を見せる
      await this.reloadAfterSave(
        "character",
        id,
        `「${field}」に、要確認の変化はありません。`
      );
      return;
    }

    await this.persist("character", outcome.character);
    await this.reloadAfterSave(
      "character",
      id,
      `「${field}」の変化を${outcome.confirmed}件、正しいものとして認めました。`
    );
  }

  /**
   * 積んだ性格の面のうち、作中で変わったものを作者が決める（2026-09-24 夜）。
   *
   * 性格は既定では面として積む（`personalityFacets.ts`）。「臆病だったのが
   * 勇敢になった」のような本当の変化は本文からコードで見分けられないので、
   * ここで作者に選ばせる。変わる前の面は過去の面になって本体から外れ、
   * 両方が作者の認めた変化として記録される。**値はどれも消えない。**
   *
   * `autoGenerated` は変えない（`handlePromoteConflict` と同じ理由）。
   */
  private async handleMarkPersonalityChange(id: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const active = activeFacets(character.personalityFacets ?? []);
    if (active.length < 2) {
      // 別の窓で先に処理された場合など。読み直して今の状態を見せる
      await this.inWriteTurn(() =>
        this.reloadAfterSave("character", id, "性格の面が2つ以上ないため、変化にできる組がありません。")
      );
      return;
    }

    const before = await showQuickPickKeepingFocus(
      [...personalityFacetPicks(active), cancelItem()],
      {
        title: "性格：作中で変わる前の面を選ぶ（1/2）",
        placeHolder: "この面は過去の面になり、性格の欄から外れます（記録には残ります）",
        ignoreFocusOut: true,
      }
    );
    // 「取りやめる」や Esc なら何もしない
    if (!before || !("value" in before)) return;
    const after = await showQuickPickKeepingFocus(
      [
        ...personalityFacetPicks(
          active.filter((facet) => facet.value !== before.value)
        ),
        cancelItem(),
      ],
      {
        title: `性格：「${before.value}」から変わった先の面を選ぶ（2/2）`,
        placeHolder: "作中でこの面へ変わった、として記録します",
        ignoreFocusOut: true,
      }
    );
    if (!after || !("value" in after)) return;
    await this.inWriteTurn(async () => {
      const current = this.characterAfterAsking(character);
      if (!current) return;
      const outcome = markPersonalityChange(current, before.value, after.value);
      if (!outcome) {
        await this.reloadAfterSave(
          "character",
          id,
          "その面は、すでに変化として記録されています。"
        );
        return;
      }
      await this.persist("character", outcome.character);
      await this.reloadAfterSave(
        "character",
        id,
        `性格の「${before.value}」を、「${after.value}」へ作中で変わった面として記録しました。` +
          (outcome.bodyUpdated
            ? ""
            : "性格の欄は手で書き換えられていたので触っていません。必要なら欄を直してください。")
      );
    });
  }

  /** 性格の要約を、読む画面に使う・使わないを入れ替える（設計書6.5.10）。**番の中から呼ぶ** */
  private async handleTogglePersonalitySummary(id: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const { personalitySummaryUse, ...rest } = character;
    const using = personalitySummaryUse === "declined";
    await this.persist("character", using ? rest : { ...character, personalitySummaryUse: "declined" });
    await this.reloadAfterSave(
      "character",
      id,
      using ? "読む画面の性格を、要約に戻しました。" : "読む画面の性格を、話ごとの記録を並べた形に戻しました。"
    );
  }

  /**
   * 過去の面にした性格を、いまも成り立つ面へ戻す（押し間違いの取り消し）。
   *
   * **変化の記録は消さない。** 要らなければ「変化（personality）」の行の
   * 「誤りを落とす」で落とす（値を消す操作は1か所にしか置かない）。
   */
  private async handleRestorePersonalityFacet(id: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const past = (character.personalityFacets ?? []).filter(
      (facet) => facet.supersededBy
    );
    if (past.length === 0) {
      await this.inWriteTurn(() => this.reloadAfterSave("character", id, "過去の性格の面はありません。"));
      return;
    }
    const chosen = await showQuickPickKeepingFocus(
      [...personalityFacetPicks(past), cancelItem()],
      {
        title: "性格：いまも成り立つ面へ戻す",
        placeHolder: "戻した面は、性格の欄の末尾に追加されます",
        ignoreFocusOut: true,
      }
    );
    if (!chosen || !("value" in chosen)) return;
    await this.inWriteTurn(async () => {
      const current = this.characterAfterAsking(character);
      if (!current) return;
      const outcome = restorePersonalityFacet(current, chosen.value);
      if (!outcome) {
        await this.reloadAfterSave(
          "character",
          id,
          "その面は、すでに戻されています。"
        );
        return;
      }
      await this.persist("character", outcome.character);
      await this.reloadAfterSave(
        "character",
        id,
        `性格の「${chosen.value}」を、いまも成り立つ面へ戻しました。` +
          "変化の記録は残してあります（要らなければ「誤りを落とす」から落とせます）。"
      );
    });
  }

  /**
   * 「第N話から口調が変わった」を作者が記録する（作者の裁定、2026-09-26 夕。
   * 残課題 J9。設計書 6.5.11）。記録の形は `recordSpeechStyleChange`。
   *
   * 保存は `persist`（人物は `saveOrUpdate`＝退避してから作り直す）。
   */
  private async handleMarkSpeechStyleChange(id: string): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const chapterText = await askText({
      title: `${character.name}：口調が変わった話（1/2）`,
      prompt: "第何話から口調が変わりましたか（数字で）",
      placeHolder: "例：8",
      ignoreFocusOut: true,
      validateInput: (text) =>
        parseChapterNumber(text) === undefined
          ? "1以上の整数を入れてください"
          : undefined,
    });
    if (chapterText === undefined) return;
    const chapter = parseChapterNumber(chapterText);
    if (chapter === undefined) return;

    const value = await askText({
      title: `${character.name}：第${chapter}話からの口調（2/2）`,
      prompt:
        "変わった後の口調を書いてください（一人称・語尾・話し方など）。" +
        "前の口調は、そのまま記録に残ります",
      value: character.speechStyle ?? "",
      ignoreFocusOut: true,
      validateInput: (text) =>
        text.trim() ? undefined : "口調を入れてください",
    });
    if (value === undefined) return;
    await this.inWriteTurn(async () => {
      const current = this.characterAfterAsking(character);
      if (!current) return;
      const updated = recordSpeechStyleChange(current, chapter, value);
      if (!updated) {
        await this.reloadAfterSave(
          "character",
          id,
          `第${chapter}話には、別の口調の記録がすでにあります。` +
            "「変化（speechStyle）」の行の「誤りを落とす」で落としてから、もう一度記録してください。"
        );
        return;
      }
      await this.persist("character", updated);
      await this.reloadAfterSave(
        "character",
        id,
        `${character.name}の口調が第${chapter}話から「${value.trim()}」に変わったと記録しました。` +
          `矛盾検知は第${chapter}話から、この口調で台詞を照合します（前の口調との違いは指摘させません）。`
      );
    });
  }

  /**
   * 窓（選ぶ・打つ）の答えのあとに書く相手。**窓を出す前に読んだ記録を書かない**——出している間に
   * 同期などで届いた直しが、古い内容に戻ってしまう。番号の持ち主が替わっていれば知らせて undefined。
   * **番の中で呼び、書くまで番を離さない**（`unchangedAfterAsking` も同じ）
   */
  private characterAfterAsking(asked: Character): Character | undefined {
    const now = this.characters.find((entry) => entry.id === asked.id);
    if (now?.name === asked.name) return now;
    this.refuseAfterAsking(asked.name);
    return undefined;
  }

  /** 見せた内容について「はい」をもらう操作の、答えのあとの確かめ。変わっていれば知らせて false */
  private unchangedAfterAsking(kind: SettingsKind, asked: SettingsRecord): boolean {
    // 読み直すと同じ中身でも別の物になるので、中身で比べる
    if (JSON.stringify(this.find(kind, asked.id)) === JSON.stringify(asked)) return true;
    this.refuseAfterAsking(asked.name);
    return false;
  }

  private refuseAfterAsking(name: string): void {
    this.post({
      type: "refused",
      message:
        `何も変えていません。確認している間に「${name}」の資料が別の場所で変わりました。` +
          "一覧で選び直して、内容を見てから、もう一度お試しください。",
    });
  }

  /**
   * 設定資料のファイルに触る操作（読み直し・書き込み）を、届いた順に1つずつ済ませる。
   *
   * 書いている途中に次の［保存］や読み直しを始めると、置き場の照合の控えがまだ古く、自分の書いたファイルを
   * 「外で変更されています」と断る（2026-12-26。人物で続けて押すと2回目が断られた）。前の操作が
   * 断られても失敗しても、次は動かす。
   *
   * **守ること**：記録は番が来てから取り直して組む／作者の答えを待つ窓は番の外で出す（窓を閉じるまで
   * 読み直しも止まる）／番の中から、もう一度ここへ入らない（自分を待って止まる）
   */
  private async inWriteTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = (this.lastTurn ?? Promise.resolve()).then(run);
    // 失敗は頼んだ側が知らせる。列は止めない
    this.lastTurn = mine.then(
      () => undefined,
      () => undefined
    );
    return mine;
  }

  private async handleSave(message: SaveMessage & { openedName?: string }): Promise<void> {
    const { kind, id, openedName } = message;
    const bases = message.bases ?? {};
    await this.settleThenWrite({ ...message, bases }, SAVE_WORDS, async ({ record, edits }) => {
      let updated: SettingsRecord;
      try {
        // 読めない行・空の名前もここで止まる。同じ断り方で返す
        updated = this.applyEdits(kind, record, toRecordEdits(edits));
        await this.persist(kind, updated);
      } catch (error) {
        this.post({ type: "refused", message: describeError(error) });
        return;
      }
      // 画面へ届くまでに、もう一度［保存］が押されることがある。名前と中身を替えた保存だと
      // 開いたときの記録とは似ていないので、保存したものを控え直しておく（古い名前でも新しい名前でも届く）
      this.rememberOpened(kind, updated, openedName ?? record.name);
      this.rememberOpened(kind, updated, updated.name);
      // 先に、書けた値を届ける。打ち足した字は描き直しても引き継がれるが、組にする「見ていた値」が
      // 保存前のままだと、次の［保存］が自分の前の字のことで訊かれる
      const values = this.rememberOwnSave(kind, record, updated, edits, { ...message, bases });
      this.postWritten(kind, id, updated.name, values);
      await this.reloadAfterSave(kind, id, "保存しました。", { bySaveButton: true });
    });
  }

  /**
   * ［保存］で書いた欄を控え（`ownSaves`）、画面へ届ける形で返す。**この画面が書いた欄だけ**——外で変わった
   * 欄まで届けると、作者が見ていない値が「開いたときの値」になり、訊かずに上書きしてしまう
   */
  private rememberOwnSave(
    kind: SettingsKind,
    before: SettingsRecord,
    record: SettingsRecord,
    edits: Record<string, string>,
    { edits: sent, bases, seen = {} }: FieldWrite
  ): WrittenValues {
    const values: WrittenValues = {};
    for (const { key, value } of this.detailViewOf(kind, record.id, record).fields) {
      if (seen[key] === undefined) continue;
      if (key === "aliases") {
        const from = key in edits ? sent[key] : aliasText(before);
        // 並べ替えや区切りの違いだけなら、重ねる物は無い
        if (followAliasSwap(from, from, value) !== followAliasSwap(from, from, from)) {
          const swaps = (this.aliasSwaps ??= new Map()).get(seen[key]) ?? [];
          this.aliasSwaps.set(seen[key], [{ from, to: value }, ...swaps]);
        }
      }
      if (!(key in edits) || bases[key] === undefined) continue;
      const known = this.ownSaves?.get(seen[key])?.bases ?? new Set<string>();
      known.add(bases[key]).add(value);
      (this.ownSaves ??= new Map()).set(seen[key], { bases: known, now: value });
      values[key] = { seen: seen[key], sent: sent[key], now: value };
    }
    return values;
  }

  /** 書けたことと、書いたあとの名前を画面へ知らせる。画面は、これより前の名前では開いていないことになる */
  private postWritten(kind: SettingsKind, id: string, name: string, values: WrittenValues, was?: string): void {
    this.post({ type: "written", kind, id, name, values, ...(was === undefined ? {} : { was }) });
    for (const entry of this.openedRecords?.values() ?? []) {
      if (entry.kind === kind && entry.id === id && (was === undefined || entry.openedName === was)) entry.told = name;
    }
  }

  /**
   * 外で名前が変わった資料の詳細を送る前に、新しい名前を知らせる。画面は、名前が違えば番号の持ち主が
   * 替わったと見て、打ちかけの字を引き継がない（別の人物の欄に入れないため）。**同じ資料かは、書いてよいかと
   * 同じ見方（`replacedRecord`）で決める**ので、替わっているときは知らせない
   */
  private tellRenamed(kind: SettingsKind, id: string): void {
    const name = this.find(kind, id)?.name;
    if (name === undefined) return;
    for (const { openedName, told, ...entry } of [...(this.openedRecords?.values() ?? [])]) {
      if (entry.kind !== kind || entry.id !== id || openedName === name || told === name) continue;
      if (!this.replacedRecord(kind, id, openedName)) this.postWritten(kind, id, name, {}, openedName);
    }
  }

  /**
   * 書く欄を決めて書く（［保存］と、提案の反映）。画面は変えた欄だけを、開いたときの値（`bases`）を添えて送ってくる。
   *
   * 開いたあとに同じ欄が外（同期・別の窓・抽出）で変わっていたら、**両方の内容を見せて作者に訊く**。
   * 黙って書くと、受け取った直しが消える。**訊く窓は番の外で出す**——出している間も読み直しを通し、答えの
   * あとに番を取り直して見る。まだ見せていない内容になっていれば訊き直す。
   *
   * 窓の間に後ろの［保存］が先へ進むと、古い字があとから書かれる。欄を書く操作どうしは、別の列
   * （`lastFieldWrite`）で押した順を守る
   */
  private async settleThenWrite(
    target: FieldWrite,
    words: StaleWords,
    write: (settled: { record: SettingsRecord; edits: Record<string, string> }) => Promise<void>
  ): Promise<void> {
    const mine = (this.lastFieldWrite ?? Promise.resolve()).then(async () => {
      /** 作者が見たうえで「書いた内容で保存」と答えた、外の内容 */
      const agreed = new Map<string, string>();
      for (;;) {
        const asking = await this.inWriteTurn(async () => {
          const settled = this.settleFields(target, words, agreed);
          if (typeof settled === "object" && "conflicts" in settled) return settled;
          if (typeof settled === "string") this.post({ type: "refused", message: settled });
          else await write(settled);
          return undefined;
        });
        if (!asking) return;

        const { conflicts, name } = asking;
        const labels = conflicts.map((entry) => `「${entry.label}」`).join("");
        const answer = await vscode.window.showWarningMessage(
          `「${name}」の${labels}は、${words.question}`,
          { modal: true, detail: describeStaleFields(conflicts, words) },
          words.accept
        );
        if (answer !== words.accept) {
          this.post({ type: "refused", message: words.refused(labels) });
          return;
        }
        for (const entry of conflicts) agreed.set(entry.key, entry.now);
      }
    });
    this.lastFieldWrite = mine.catch(() => undefined);
    await mine;
  }

  /** いまの記録と見比べる。書けるならその記録と欄、訊くなら食い違った欄、断るならその文を返す */
  private settleFields(
    { kind, id, edits: sent, openedName, bases, seen, sentBefore }: FieldWrite,
    words: StaleWords,
    agreed: ReadonlyMap<string, string>
  ):
    | { record: SettingsRecord; edits: Record<string, string> }
    | { conflicts: StaleField[]; name: string }
    | string {
    const replaced = openedName === undefined ? undefined : this.replacedRecord(kind, id, openedName);
    if (replaced) return this.describeReplaced(kind, id, openedName ?? "", replaced.name);
    const record = this.find(kind, id);
    if (!record) return "選択した設定が見つかりません。";

    const fields = new Map(this.detailViewOf(kind, id, record).fields.map((field) => [field.key, field]));
    // 続けて押した［保存］では、前の［保存］が書いた値がもう入っている。書いたのは作者なので訊かない。
    // AIの案の反映では訊く（作者がいま書いた字を、案が消すことになる）
    const bySave = words === SAVE_WORDS;
    const own = (key: string): OwnSave | undefined => (bySave && seen ? this.ownSaves?.get(seen[key]) : undefined);
    const edits = bySave ? withoutUntouched(sent, bases, own) : sent;
    // 名前の保存が動かした別名は、作者がまだ見ていない。訊かずに、打った字へ重ねる
    const from = sentBefore?.aliases ?? bases.aliases;
    const swap =
      bySave && "aliases" in edits
        ? this.aliasSwaps?.get(seen?.aliases ?? -1)?.find((entry) => plainLines(entry.from) === plainLines(from))
        : undefined;
    if (swap) edits.aliases = followAliasSwap(edits.aliases, swap.from, swap.to);
    const conflicts = staleFields(edits, bases, fields, this.fieldValuesAfter(kind, id, record, edits)).filter(
      (entry) => {
        if (entry.key === "aliases" && swap?.to === fields.get(entry.key)?.value) return false;
        const written = own(entry.key);
        if (written?.bases.has(bases[entry.key]) && written.now === fields.get(entry.key)?.value) return false;
        return agreed.get(entry.key) !== entry.now;
      }
    );
    return conflicts.length > 0 ? { conflicts, name: record.name } : { record, edits };
  }

  /**
   * 書いたあとに欄へ出る値。別名の区切りや話数の書き方は保存で形が整うので、作者の打った字のままで
   * 比べると、いま保存した自分の内容を「別の所で変わった」と読む。読めない字なら空（保存の段で止まる）
   */
  private fieldValuesAfter(
    kind: SettingsKind,
    id: string,
    record: SettingsRecord,
    edits: Record<string, string>
  ): ReadonlyMap<string, string> {
    try {
      const after = this.applyEdits(kind, record, toRecordEdits(edits));
      return new Map(this.detailViewOf(kind, id, after).fields.map((field) => [field.key, field.value]));
    } catch {
      return new Map();
    }
  }

  private applyEdits(
    kind: SettingsKind,
    record: SettingsRecord,
    edits: RecordEdits,
    options?: EditOptions
  ): SettingsRecord {
    if (kind === "character") {
      // 顔ぶれを渡すのは、関係欄で消した関係を「退けた関係」として残すとき、
      // 相手を相関図と同じ規則で引き当てるため（`rejectedRelations.ts`）
      return applyCharacterEdits(record as Character, edits, {
        ...options,
        characters: this.characters,
      });
    }
    if (kind === "ability") {
      return applyAbilityEdits(record as Ability, edits, options);
    }
    if (kind === "organization") {
      return applyOrganizationEdits(record as Organization, edits, options);
    }
    if (kind === "world") {
      return applyWorldItemEdits(record as WorldItem, edits, options);
    }
    // 場所の一覧を渡すのは、位置関係欄に書いた相手を台帳のIDへ引き当てるため
    return applyLocationEdits(record as Location, edits, {
      ...options,
      locations: this.locations,
    });
  }

  /**
   * 1件を書く。**書けたら、手元の記録もその場で入れ替える。** 置き場の照合の控えは書いた時点で新しく
   * なるので、読み直しが終わるまで古い記録を持っていると、その間に届いた別の操作（掘り下げの追記など）が
   * 古い記録から組んで照合も通り、いま書いた字を前の内容に戻す（2026-12-26 に再現）
   */
  private async persist(kind: SettingsKind, record: SettingsRecord): Promise<void> {
    await this.writeRecord(kind, record);
    // 同じ番号の資料が2つあるときは、どちらを書いたかを番号だけでは決められない。読み直しに任せる
    // （まとめて入れ替えると、別の資料がこの内容に見える）
    const swap = <T extends { id: string }>(items: T[]): T[] =>
      items.filter((item) => item.id === record.id).length > 1
        ? items
        : items.map((item) => (item.id === record.id ? (record as unknown as T) : item));
    if (kind === "character") this.characters = swap(this.characters);
    else if (kind === "ability") this.abilities = swap(this.abilities);
    else if (kind === "organization") this.organizations = swap(this.organizations);
    else if (kind === "world") this.worldItems = swap(this.worldItems);
    else this.locations = swap(this.locations);
  }

  private async writeRecord(
    kind: SettingsKind,
    record: SettingsRecord
  ): Promise<void> {
    // 番号が重なっていると、置き場はどちらのファイルの控えも持たない。名前を変えた書き込みは新しい資料に
    // 見えて、3つ目のファイルができる。人物の置き場は同じ文で断るので、ほかの種類もそろえる
    if (kind !== "character" && this.isDuplicated(kind, record.id)) {
      throw new Error(`${KIND_LABELS[kind]}「${record.id}」の保存先はすでに存在します。`);
    }
    if (kind === "character") {
      // 既存ファイルは上書きできないため、退避してから作り直す必要がある。
      // save() を直接呼ぶと保存が必ず失敗する
      await this.characterStore.saveOrUpdate(record as Character);
      return;
    }
    if (kind === "ability") {
      await this.abilityStore.saveAll([record as Ability]);
      return;
    }
    if (kind === "organization") {
      await this.organizationStore.saveAll([record as Organization]);
      return;
    }
    if (kind === "world") {
      await this.worldStore.saveAll([record as WorldItem]);
      return;
    }
    await this.locationStore.saveAll([record as Location]);
  }

  /**
   * 保存後は読み直す。
   * ストアが持つハッシュと画面の内容がずれると、
   * 次の保存が「外部で変更された」と誤検出されるため。**番の中から呼ぶ**（`inWriteTurn`）
   */
  private async reloadAfterSave(
    kind: SettingsKind,
    id: string,
    notice: string,
    options: {
      /** ［保存］で書いた。押したあとに別の資料へ移っていたら、画面をこの資料へ戻さない */
      bySaveButton?: boolean;
      /** この操作で使い終わった、画面の物 */
      closes?: "draft" | "proposal";
    } = {}
  ): Promise<void> {
    await this.loadAll();
    // 本文の色分け・一覧・操作メニューの印を引き直す。
    // ここを呼ばないと、名前を変えても分けても画面が古いまま残る
    changeObserver?.(this.work);
    const detail = this.detailOf(kind, id);
    this.post({
      type: "saved",
      ...(options.bySaveButton ? { bySaveButton: true as const } : {}),
      ...(options.closes ? { closes: options.closes } : {}),
      detail,
      groups: this.groups(),
      workInfo: this.workInfoView(),
      notice,
    });
  }

  /**
   * 本文を読み直して、各項目に入れる値をAIに提案させる（設計書6.31.1）。
   *
   * 掘り下げ（文章のメモ）と違い、設定資料の項目そのものを埋めるためのもの。
   * **提案は保存しない。** 項目ごとに現在の値と並べて見せ、
   * 作者が選んだものだけを書き込む。
   *
   * 作者は「留意点」を添えられる（「他の登場人物〇〇の情報が混入しています」）。
   * 添えられたときは、この記録のものと確信できる記述だけで書き直させ、
   * 混入と判断された記述は `misattributed` として受け取って行き先を選ばせる。
   * **留意点が空なら、従来の「項目を充実させる」と同じ動きになる。**
   */
  private async handleEnrich(
    kind: SettingsKind,
    id: string,
    notes?: string
  ): Promise<void> {
    const record = this.find(kind, id);
    if (!record) {
      this.post({ type: "error", message: "選択した設定が見つかりません。" });
      return;
    }

    // 反映のときに、提案を作ったときの資料と番号の持ち主を見比べる
    this.rememberOpened(kind, record, record.name);
    const settledBefore = this.renumberings?.length ?? 0;

    // AIで再読込は設定資料の抽出と同じ仕事なので、割当も抽出に揃える
    const resolved = await ensureConfigured(this.registry, "extract");
    if (!resolved) return;

    const excerpts = await this.excerptsFor(kind, record);
    /*
      **対象が作品の語り手（主人公）なら、主人公でない語り手の場面を断る**
      （2026-10-10。設計書6.5.12）。語り手の決め方は抽出と同じ（全話を繋いだ本文）。
      人物以外・語り手が決まらない作品では、頼み方も提案も今までどおり
    */
    const narration =
      kind === "character" ? await this.narrationOf() : null;
    const prompt = buildEnrichPrompt({
      workTitle: this.work.title,
      kind,
      target: {
        kindLabel: KIND_LABELS[kind],
        name: record.name,
        // 留意点があれば変化の記録を外す（作者の裁定 2026-10-15 の6。MCP も同じ）
        currentSettings: this.describe(kind, record, notes),
      },
      excerpts,
      customFields: this.customFields,
      notes,
      foreignNarrator: narration
        ? enrichForeignNarratorOf(
            record as Character,
            excerpts,
            narration.sources,
            narration.context,
            this.characters
          )
        : null,
    });

    const text = await this.generate(
      "extract",
      prompt,
      `「${record.name}」を読み直しています`,
      buildEnrichSchema(kind, this.customFields)
    );
    if (text === undefined) return;

    const parsed = parseEnrichResult(text);
    if (!parsed) {
      this.post({
        type: "error",
        message:
          "AIの応答をJSONとして解析できませんでした。もう一度試してください。",
      });
      return;
    }

    // **検算は core の1か所**（`checkEnrichProposals`。MCP の `settingsEnrich` と共用）。
    // 無い話を根拠にした値（F5）と、口調の指示の写し（6.5.11）はそこで落ち、
    // 項目と数だけが返る
    const {
      proposals: checked,
      unknownCitations,
      speechEchoes,
      speechUnspokenFirstPersons,
      foreignChanges,
    } = checkEnrichProposals({
      kind,
      record,
      customFields: this.customFields,
      parsed,
      excerptText: excerpts.map((excerpt) => excerpt.text).join("\n"),
      knownChapters: await this.knownChapters(),
      // 名前の出ない話の変化を根拠にした案を見分ける（作者の裁定 2026-10-17。A27）
      sources: kind === "character" ? await this.sourcesForCheck(narration) : undefined,
    });
    const proposals: FieldProposal[] = checked.map(
      ({ field, before, after, fillsBlank }) => ({
        // 反映するときに、既定の項目と同じ経路で書き戻せるようにする
        key: field.custom ? `${CUSTOM_FIELD_PREFIX}${field.key}` : field.key,
        label: field.label,
        before,
        after,
        multiline: field.multiline === true,
        // 空欄を埋める提案だけを既定で選ぶ。
        // 作者が書いた内容の置き換えは、必ず自分で選んでもらう
        selected: fillsBlank,
      })
    );
    // **語り手の取り違えで入った疑いのある値を、別の人物へ移す案として並べる**
    // （作者の裁定 2026-10-10「殿下の資料へ移す案」。0.102.1 の一人称の言い分けの
    // 外す案もここへ含む）。自動では動かさない（作者のデータ。実装ルール2）——
    // 既定では選ばず、作者が選んだときだけ移す（移し先を選ばなければ外すだけ）
    const moves = narration
      ? findNarratorMovesFor(
          record as Character,
          narration.context,
          this.characters,
          narration.sources
        )
      : [];
    // 番号の持ち主は、AI を全部待ち終えてから決める（待つ間に番号の重なりが直されることがある）
    const extras =
      kind === "character"
        ? await this.characterExtras(record as Character, resolved, Boolean(notes?.trim()), narration?.sources)
        : undefined;
    // どの資料の物か決められなければ空にして、画面に反映だけを止めさせる（提案は読めるまま残す）
    const nowId = this.answerId(settledBefore, kind, id, record.name);
    this.narratorMoves =
      moves.length > 0 ? { recordId: nowId, name: record.name, items: moves } : undefined;
    proposals.push(...moves.map(narratorMoveProposal));
    proposals.push(...(extras?.proposals ?? []));
    this.madeSummary = extras?.made ? { recordId: nowId, made: extras.made } : undefined;

    const misattributed = this.buildMisattributed(
      kind,
      parsed[MISATTRIBUTED_KEY],
      excerpts
    );

    // 落とした提案は黙って消さない。画面には項目と話数だけ、値はログへ
    // （値をそのまま画面に出すと、無い話の記述を読ませることになる）
    let citationNotice = "";
    if (unknownCitations.length > 0) {
      useLogFile(this.work.folderPath);
      logFailure("再読込の提案のうち、作品に無い話を挙げていたもの", {
        項目: unknownCitations.map(
          (entry) => `${entry.label}：第${entry.chapters.join("・")}話`
        ),
        応答: text,
      });
      citationNotice = `（作品に無い話を挙げていた提案（${unknownCitations
        .map((entry) => `${entry.label}：第${entry.chapters.join("・")}話`)
        .join("、")}）は除きました）`;
    }
    if (speechEchoes > 0) {
      useLogFile(this.work.folderPath);
      logFailure("再読込の口調の提案のうち、指示の言葉の写しだったもの", {
        応答: text,
      });
    }
    const speechEchoNotice =
      speechEchoes > 0
        ? "（口調の提案は、指示の言葉をそのまま繰り返したものだったため除きました）"
        : "";
    // 口調の案の一人称が台詞に無かった（作者の裁定 2026-10-17。A22）。
    // 一人称は画面に出してよい（本文の語で、作者が確かめられる）
    if (speechUnspokenFirstPersons.length > 0) {
      useLogFile(this.work.folderPath);
      logFailure("再読込の口調の提案のうち、一人称が台詞に無かったもの", {
        一人称: speechUnspokenFirstPersons,
        応答: text,
      });
    }
    // 名前の出ない話の変化から持ち越した案（A27）。語句と話数は記録にある値なので
    // 画面に出してよい（作者が台帳で確かめられる）
    if (foreignChanges.length > 0) {
      useLogFile(this.work.folderPath);
      logFailure("再読込の提案のうち、名前の出ない話の変化の記録から持ち越したもの", {
        項目: foreignChanges.map(
          (item) => `${item.label}：「${item.phrases.join("」「")}」（第${item.chapters.join("・")}話）`
        ),
        応答: text,
      });
    }
    const foreignChangeNotice =
      foreignChanges.length > 0
        ? `（${foreignChanges
            .map((item) => item.label)
            .join("・")}の提案は、この人物の名前が出てこない話（第${[
            ...new Set(foreignChanges.flatMap((item) => item.chapters)),
          ]
            .sort((a, b) => a - b)
            .join("・")}話）の記録から持ち越した「${[
            ...new Set(foreignChanges.flatMap((item) => item.phrases)),
          ].join("」「")}」を含んでいたので除きました）`
        : "";
    const speechFirstPersonNotice =
      speechUnspokenFirstPersons.length > 0
        ? `（口調の提案は、一人称「${speechUnspokenFirstPersons.join(
            "」「"
          )}」がこの人物の場面の台詞に見当たらないので除きました）`
        : "";
    const suspectNotice =
      moves.length > 0
        ? `（ほかの語り手の場面だけの話から取り違えて入った疑いのある値 ${moves.length} 件を、別の人物へ移す案として並べました。既定では選んでいません）`
        : "";
    const notice = `${misattributed.droppedNotice}${citationNotice}${foreignChangeNotice}${speechEchoNotice}${speechFirstPersonNotice}${suspectNotice}${extras?.notice ?? ""}`;

    if (proposals.length === 0 && misattributed.items.length === 0) {
      this.post({
        type: "error",
        message:
          "本文から新しく書ける内容は見つかりませんでした。抜粋の範囲に手掛かりが無いようです。" +
          notice,
      });
      return;
    }

    // 行き先を選ぶときに、画面から送られてきた値ではなく
    // こちら側の控えを使う。AIの返した文字列が往復するほど、
    // どこで変わったのか分からなくなる
    this.misattributed = misattributed.items;
    this.misattributedKind = kind;

    this.post({
      type: "proposal",
      kind,
      id: nowId,
      name: record.name,
      proposals,
      model: resolved.model,
      misattributed: this.misattributedViews(kind, misattributed.items),
      // 行き先を選べるのは人物だけ。belongsTo は人物の呼び名を前提にしており、
      // 場所や能力の項目（region・cost など）は人物レコードに置き場所が無い
      placeable: kind === "character",
      notice,
    });
  }

  /**
   * 空いている読み・容姿の細目・性格の要約の案（作者の答え D0271・D0279「３つともAIの再読み込みだけで」）。
   * どれも別の頼み方なので、続けて1回ずつ訊く。**失敗しても、先にできた案は出す**
   */
  private async characterExtras(
    character: Character,
    ai: { provider: AIProvider; model: string },
    noted: boolean,
    loaded: ExcerptSource[] | undefined
  ): Promise<{ proposals: FieldProposal[]; made?: CharacterIntroduction; notice: string }> {
    const extras: FieldProposal[] = [];
    let notice = "";
    try {
      const sources = loaded ?? (await this.loadedExcerptSources());
      const { proposals: found, failed, cancelled } = await characterDetailProposals(this.work, ai, character, this.characters, sources);
      if (failed > 0) notice = DETAILS_FAILED_NOTICE;
      // 中止したら、次の要約も訊かない
      if (cancelled) return { proposals: extras, notice };
      const reading = found.find((one) => one.key === "reading");
      if (reading) {
        extras.push({
          key: "reading", label: "読み", before: character.reading ?? "", after: reading.value, multiline: false,
          selected: reading.backed, note: reading.from,
        });
      }
      const looks = found.flatMap((one) => (one.key === "reading" ? [] : [{ key: one.key, value: one.value, from: one.from, backed: one.backed }]));
      if (looks.length > 0) {
        extras.push({
          key: "looks", label: "容姿の細目",
          before: formatLooksForEdit(character.physical),
          after: formatLooksForEdit(withLooks(character, looks).physical),
          multiline: true,
          selected: looks.every((one) => one.backed),
          note: looks.map((one) => one.from).join("　"),
        });
      }
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("再読込：読み・容姿の案を作れなかった（ほかの案は出す）", { 詳細: error instanceof Error ? error.message : String(error) });
      notice = DETAILS_FAILED_NOTICE;
    }
    // 留意点のある回は作らない。混ざっていると言われた記録をまとめることになる。使わないと決めた人物も作らない
    if (noted || character.personalitySummaryUse === "declined" || !personalityMaterial(character)) {
      return { proposals: extras, notice };
    }
    // 前の要約が気に入らなくて押すことがあるので、記録が変わっていなくても作り直す
    const { personalitySummary: _before, ...bare } = character;
    const made = (await summarizePersonalities(this.work, ai.provider, ai.model, [bare])).get(character.id);
    const before = standingPersonalitySummary(character) ?? "";
    if (!made || made.text === before) return { proposals: extras, notice };
    extras.push({
      key: PERSONALITY_SUMMARY_KEY, label: "性格の要約", before, after: made.text, multiline: true, selected: before === "",
      note: "読む画面に出ます。性格の欄は変わりません",
    });
    return { proposals: extras, made, notice };
  }

  /**
   * 作品の語り手と、話ごとの本文（2026-10-10。設計書6.5.12）。語り手が
   * 決まらない作品では `context` が null（作者の印のある話だけを見る。6.5.9）。
   * 本文が読めないときは null（再読込は今までどおり進む）
   */
  private async narrationOf(): Promise<{
    context: WorkNarratorContext | null;
    sources: ExcerptSource[];
  } | null> {
    try {
      const sources = await this.loadedExcerptSources();
      const memoMarkers = await readMemoMarkers(this.work);
      const context = workNarratorContextOf(
        sources.map((source) => blankMemoLines(source.text, memoMarkers)).join("\n"),
        this.characters
      );
      return { context, sources };
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("再読込：語り手を決めるための本文を読めなかった（断り書きなしで続行）", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * 再読込の検算に渡す本文（話ごと）。語り手を決めたときに読んでいればそれを使う。
   * 読めなければ undefined——その検算だけを飛ばし、**提案そのものは止めない**
   */
  private async sourcesForCheck(
    narration: { sources: ExcerptSource[] } | null
  ): Promise<ExcerptSource[] | undefined> {
    if (narration) return narration.sources;
    try {
      return await this.loadedExcerptSources();
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("再読込：変化の記録を本文と照らすための本文を読めなかった（照らさずに続行）", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** 抜粋の出典（本文）。1度読んだら持ち回す（`evenlySampledExcerpts` と共用） */
  private async loadedExcerptSources(): Promise<ExcerptSource[]> {
    if (!this.excerptSources) {
      const loaded = await withCancellableProgress(
        "本文を読み込んでいます",
        async () => loadExcerptSources(this.work)
      );
      this.excerptSources = loaded.sources;
      if (loaded.conflicted.length > 0) {
        this.post({
          type: "error",
          message: `どちらの文を残すか決まっていないファイルは参照していません（${loaded.conflicted.join(
            "、"
          )}）。`,
        });
      }
    }
    return this.excerptSources;
  }

  /**
   * 作品の話数（F5 の照合に使う）。読めなければ空——空なら照合しない
   * （`unknownCitedChapters`）。**提案そのものは止めない。**
   *
   * 話数の求め方は増やさず、一覧・統計と同じ `scanWork` の読みを使う。
   */
  private async knownChapters(): Promise<Set<number>> {
    try {
      const scan = await scanWork(this.work);
      // 読めない話を「作品に無い話」と読むと、正しい提案まで落とす。下の失敗と同じく照合しない
      if (scan.unreadableFolders?.length) return new Set();
      return knownChaptersOf(scan.episodes);
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("再読込の話数の照合に使う話の一覧を読めなかった（照合せずに続行）", {
        error: error instanceof Error ? error.message : String(error),
      });
      return new Set();
    }
  }

  /**
   * はじいた記述を読む（設計書6.31.2）。
   *
   * **照合はここで済ませる。** 本文に無い引用や、設定資料に無い項目名を
   * 抱えたまま画面へ出すと、作者が押した先で初めて失敗することになる。
   * 落としたものは黙って消さず、件数を通知に添える。
   */
  private buildMisattributed(
    kind: SettingsKind,
    raw: unknown,
    excerpts: MentionExcerpt[]
  ): { items: MisattributedValue[]; droppedNotice: string } {
    // 行き先は人物レコードなので、人物が持たない項目は置けない
    // （表は core。MCP の `settingsEnrich` と共用）
    const allowed = misattributedAllowedFields(kind, this.customFields);

    const parsed = parseMisattributedValues(
      raw,
      excerpts.map((excerpt) => excerpt.text).join("\n"),
      allowed
    );

    const dropped = droppedTotal(parsed.dropped);
    if (dropped > 0) {
      // 画面には件数しか出さないので、内訳はログへ残す。
      // 残さないと、照合が厳しすぎるのかAIが外しているのか分からない
      useLogFile(this.work.folderPath);
      logFailure("再読込ではじいた記述のうち、採らなかったもの", {
        本文と照合できず: parsed.dropped.ungrounded,
        設定資料に無い項目: parsed.dropped.unknownField,
        中身の無い値: parsed.dropped.emptyValue,
        形が違う: parsed.dropped.malformed,
      });
    }

    return {
      items: parsed.entries,
      droppedNotice:
        dropped === 0
          ? ""
          : `（本文と照合できなかった${dropped}件は除きました。内訳はログを参照）`,
    };
  }

  /**
   * 画面へ出す形にする。**行き先の照合はここで行う**（AIには決めさせない）。
   *
   * 項目名は作者が見て分かる見出しに直す。`personality` とだけ出しても、
   * それが「性格」の欄だとは分からない。
   */
  private misattributedViews(
    kind: SettingsKind,
    entries: MisattributedValue[]
  ): MisattributedView[] {
    const labels = new Map(
      enrichableFields(kind, this.customFields).map((field) => [
        field.key,
        field.label,
      ])
    );
    return entries.map((entry, index) => ({
      index,
      belongsTo: entry.belongsTo,
      fieldLabel: labels.get(entry.field) ?? entry.field,
      value: entry.value,
      evidence: entry.evidence,
      destination: resolveMisattributedDestination(
        entry.belongsTo,
        this.characters
      ),
    }));
  }

  /**
   * はじいた記述の行き先を作者が選んだ（設計書6.31.2）。
   *
   * **押されるまで何も書かない。** ここが、はじいた情報が
   * 実際にファイルへ入る唯一の場所である。
   */
  private async handlePlaceMisattributed(
    message: PlaceMisattributedMessage
  ): Promise<void> {
    const entry = this.misattributed[message.index];
    if (!entry) {
      this.postWriteError("はじいた記述が見つかりません。もう一度読み直してください。");
      return;
    }
    // 画面側でもボタンを出していないが、古い画面から届くことがある。
    // 書き込む側で必ず確かめる（人物以外は行き先を決められない）
    if (this.misattributedKind !== "character") {
      this.postWriteError("はじいた情報の行き先を選べるのは、登場人物の再読込だけです。");
      return;
    }

    // どれを入れるかは押したときに決める。番を待つ間に次の提案が届くと、同じ番号が別の記述になる
    await this.inWriteTurn(() => this.placeMisattributed(message, entry));
  }

  private async placeMisattributed(message: PlaceMisattributedMessage, entry: MisattributedValue): Promise<void> {
    const destination = resolveMisattributedDestination(
      entry.belongsTo,
      this.characters
    );

    try {
      const notice =
        destination.kind === "existing"
          ? await this.insertIntoExisting(destination, entry)
          : await this.createFromMisattributed(destination.name, entry);

      await this.loadAll();
      // 一覧・本文の色分け・操作メニューの印を引き直す。
      // 新しい人物が増えたことが、他の画面にも伝わらないと分からない
      changeObserver?.(this.work);
      this.post({
        type: "misattributedPlaced",
        index: message.index,
        ok: true,
        message: notice,
        groups: this.groups(),
        // 行き先を引き直して送る。**新しく起こした人物へ、
        // 同じ相手の2件目が「新しいレコードを起こす」で入ると、
        // 同じ名前の記録が2つできる**
        misattributed: this.misattributedViews(
          "character",
          this.misattributed
        ),
      });
    } catch (error) {
      if (this.closed) this.tellNotWritten(describeError(error));
      this.post({
        type: "misattributedPlaced",
        index: message.index,
        ok: false,
        message: describeError(error),
        groups: this.groups(),
      });
    }
  }

  /** 既存の人物へ入れる。上書きはせず、食い違えば作者の判断待ちにする */
  private async insertIntoExisting(
    destination: MisattributedDestination & { kind: "existing" },
    entry: MisattributedValue
  ): Promise<string> {
    const target = this.characters.find(
      (character) => character.id === destination.id
    );
    if (!target) {
      throw new Error(
        `「${destination.name}」が見つかりません。別の窓で取り下げられたのかもしれません。`
      );
    }

    const result = insertMisattributedValue(target, entry);
    if (!result.changed) {
      return `「${destination.name}」には、同じ内容が既に入っていました。`;
    }

    await this.characterStore.saveOrUpdate(result.character);
    if (result.conflicted) {
      // 上書きしなかったことを、はっきり伝える。
      // 「入れた」とだけ出すと、作者は元の値が消えたと読む
      return (
        `「${destination.name}」には既に別の値があったため、上書きせず` +
        "「変化かもしれない」として残しました。参考の欄で選べます。"
      );
    }
    return `「${destination.name}」の空いていた項目へ入れました。`;
  }

  /** 行き先が見つからないときに、その値だけを持つ人物を起こす */
  private async createFromMisattributed(
    name: string,
    entry: MisattributedValue
  ): Promise<string> {
    const created = planMisattributedRecord(entry, this.characters);
    await this.characterStore.saveOrUpdate(created);
    return (
      `「${created.name}」を新しく作成しました。中身はこの1項目だけのため、` +
      "「設定資料を抽出」をもう一度実行すると本文から入ります。"
    );
  }

  /** 作者が選んだ項目だけを書き込む */
  private async handleApplyProposal(
    message: ApplyProposalMessage & { openedName?: string }
  ): Promise<void> {
    const { kind, id, openedName } = message;
    const { [PERSONALITY_SUMMARY_KEY]: _summary, ...fieldValues } = withoutNarratorMoves(message.values);
    // 案を作るのには時間がかかり、出したまま置くこともある。そのあいだに外で変わった項目は訊く
    await this.settleThenWrite(
      { kind, id, openedName, edits: fieldValues, bases: message.bases ?? {} },
      PROPOSAL_WORDS,
      ({ record }) => this.writeProposal(message, record, fieldValues)
    );
  }

  private async writeProposal(
    message: ApplyProposalMessage,
    record: SettingsRecord,
    fieldValues: Record<string, string>
  ): Promise<void> {
    const edits = toRecordEdits(fieldValues);

    /*
      **移す案（2026-10-10、0.102.2）**。控えはその案を出した人物のものだけ使う
      （別の人物を開き直したあとに古い画面から届いた鍵で、違う資料を動かさない）。
      移し先を先に、主人公をあとに保存する——主人公から外す分だけが先に
      着地して値が消える形にしない（失敗しても、二重に残るほうへ倒れる）
    */
    let source = record;
    let moveNotice = "";
    let movedDestinations: Character[] = [];
    const moveItems =
      message.kind === "character" && this.narratorMoves?.recordId === record.id
        ? this.narratorMoves.items
        : [];
    const choices = narratorMoveChoicesOf(message.values, moveItems);
    // 移し先も番号で覚えている。提案のあとに番号の持ち主が替わっていれば、別の人物へ移さない
    for (const { item, destinationId } of choices) {
      const wanted = item.destination.candidates.find((candidate) => candidate.id === destinationId);
      if (!wanted || this.characters.find((person) => person.id === wanted.id)?.name === wanted.name) continue;
      this.post({
        type: "refused",
        message:
          `移し先の「${wanted.name}」の番号か名前が、提案のあとに変わっています。何も反映していません。` +
            "もう一度［AIで再読込］を押してください。",
      });
      return;
    }
    if (choices.length > 0) {
      const outcome = applyNarratorMoves(
        record as Character,
        this.characters,
        choices,
        new Date().toISOString()
      );
      for (const destination of outcome.destinations) {
        await this.characterStore.saveOrUpdate(destination);
      }
      source = outcome.source;
      movedDestinations = outcome.destinations;
      moveNotice = describeMoveOutcome(outcome, this.characters);
    }

    // AIの提案を採用しただけなので、作者が確定させた記述としては扱わない。
    // 作者確定にすると、その人物は以後の抽出から締め出されてしまう
    const edited = this.applyEdits(message.kind, source, edits, {
      authorConfirmed: false,
    });
    // 性格の要約は欄ではないので、別に載せる。記録が変わっていれば、読む画面の側で使わない
    const summaryText = message.values[PERSONALITY_SUMMARY_KEY]?.trim();
    const made = this.madeSummary?.recordId === record.id ? this.madeSummary.made : undefined;
    const updated: SettingsRecord = {
      ...edited,
      // 容姿の細目は、AIの案を採る道の土台（`applyCharacterEdits`）が受け取らない。ここは作者が窓で見て選んだ分
      ...(message.kind === "character" && fieldValues.looks !== undefined ? { physical: looksFromProposal(fieldValues.looks) } : {}),
      ...(summaryText && made ? { personalitySummary: { ...made, text: summaryText } } : {}),
    };
    await this.persist(message.kind, updated);
    if (choices.length > 0) {
      this.narratorMoves = undefined;
      // **主人公と移し先の承認待ちの更新案を片づける**（0.102.4。設計書6.5.12）。
      // 更新案はレコード丸ごとの写しで、承認すると呼称・一人称の言い分け・
      // 登場話が移す前の値へ戻る（提案パネルの移す案と同じ理由・同じ関数）。
      // 主人公まで書けたあとに呼ぶ——途中で止まったら値は両方に残り、更新案も残る
      const discarded = await discardStaleCharacterUpdates(this.work, [
        updated as Character,
        ...movedDestinations,
      ]);
      if (discarded.length > 0) {
        // **記録の直前に書き先を向ける**（ほかの機能が別の作品へ向け直していることがある）
        useLogFile(this.work.folderPath);
        logLine(
          describeUpdatesDiscardedByMoveLog({ names: discarded, via: "設定資料パネル" })
        );
        moveNotice += describeDiscardedUpdatesNotice(discarded) ?? "";
      }
    }
    // 提案で名前が変わったときに、別の資料と取り違えて打ちかけの字を捨てさせない
    this.postWritten(message.kind, message.id, updated.name, {});
    const fieldCount = Object.keys(fieldValues).length + (summaryText && made ? 1 : 0);
    await this.reloadAfterSave(
      message.kind,
      message.id,
      (fieldCount > 0 ? `${fieldCount} 項目を反映しました。` : "") +
        moveNotice +
        (fieldCount > 0 ? "この内容は以後の抽出で更新されることがあります。" : ""),
      { closes: "proposal" }
    );
  }

  private async handleChat(
    kind: SettingsKind,
    id: string,
    question: string
  ): Promise<void> {
    const record = this.find(kind, id);
    if (!record) {
      this.post({ type: "error", message: "選択した設定が見つかりません。" });
      return;
    }

    // 答えをメモにするとき、相談した資料と番号の持ち主を見比べる
    this.rememberOpened(kind, record, record.name);
    const settledBefore = this.renumberings?.length ?? 0;

    const resolved = await ensureConfigured(this.registry, "chat");
    if (!resolved) return;

    const key = `${kind}:${id}`;
    // 番号の持ち主が替わっていたら、前の資料とのやり取りは続きではない
    const held = this.chatHistory.get(key);
    const history = held && !this.replacedRecord(kind, id, held.name) ? held.turns : [];
    // 質問を渡す。渡さないと、どの質問でも同じ場面が集まってしまう
    const excerpts = await this.excerptsFor(kind, record, question);
    const started = Date.now();

    const prompt = buildSettingsChatPrompt({
      workTitle: this.work.title,
      target: {
        kindLabel: KIND_LABELS[kind],
        name: record.name,
        currentSettings: this.describe(kind, record),
      },
      question,
      excerpts,
      history,
    });

    const text = await this.generate(
      "chat",
      prompt,
      `「${record.name}」について調べています`
    );
    if (text === undefined) return;

    appendChatLog(this.work, {
      panel: "設定資料パネル",
      provider: resolved.provider.displayName,
      model: resolved.model,
      paid: resolved.provider.isPaid,
      target: `${KIND_LABELS[kind]}: ${record.name}`,
      // 検索語はここでも作っている。何で引いたかが分からないと、
      // 外した場面が渡ったときに原因を追えない
      searchTerms: this.lastSearchTerms,
      materials: summarizeMaterials(excerpts),
      question,
      reply: text,
      elapsedMs: Date.now() - started,
    });

    this.chatHistory.set(key, {
      name: record.name,
      turns: [...history, { role: "author", text: question }, { role: "assistant", text }],
    });
    // AIはMarkdownで返してくる。記号のまま見せないよう整形して渡す
    this.post({
      type: "chatAnswer",
      kind,
      id: this.answerId(settledBefore, kind, id, record.name),
      name: record.name,
      text,
      html: renderMarkdownLite(text),
      question,
      model: resolved.model,
    });
  }

  private async handleApproveNote(message: ApproveNoteMessage): Promise<void> {
    const record = this.find(message.kind, message.id);
    if (!record) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }

    // 掘り下げメモは相談から出てきたものなので、どのAIが書いたかも相談の割当で見る
    const resolved = this.registry.resolve("chat");
    const updated = appendAiNote(record, {
      topic: message.topic,
      text: message.text,
      model: resolved?.model ?? "",
      source: message.source,
    });
    await this.persist(message.kind, updated as SettingsRecord);
    // 別の資料を開いている間にも追記できるので、どれに入ったかを名前で言う
    await this.reloadAfterSave(message.kind, message.id, `「${record.name}」に掘り下げを追記しました。`, {
      closes: "draft",
    });
  }

  private async handleDeleteNote(
    kind: SettingsKind,
    id: string,
    noteId: string
  ): Promise<void> {
    const record = this.find(kind, id);
    if (!record) return;
    const updated = removeAiNote(record, noteId);
    await this.persist(kind, updated as SettingsRecord);
    await this.reloadAfterSave(kind, id, "掘り下げを削除しました。");
  }

  /**
   * 退けた関係を、退けた記録から外す（作者の裁定、2026-09-23）。
   *
   * 外すのは「次の抽出や外部AIの提案が足してよい」と許すことで、
   * **関係そのものは戻さない**（戻すなら関係欄に書いて保存する——
   * そうしても記録から外れる）。記録は作者の操作でしか変えない欄なので、
   * `autoGenerated` は触らない（掘り下げメモの削除と同じ）。
   */
  private async handleForgetRejectedRelation(
    id: string,
    target: string,
    relation: string
  ): Promise<void> {
    const character = this.characters.find((entry) => entry.id === id);
    if (!character) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }
    const updated = forgetRejectedRelation(character, target, relation);
    if (updated === character) {
      // 別の窓で先に外された場合など。読み直して今の状態を見せる
      await this.reloadAfterSave(
        "character",
        id,
        `「${target}=${relation}」は、退けた記録にありません。`
      );
      return;
    }
    await this.persist("character", updated);
    await this.reloadAfterSave(
      "character",
      id,
      `「${target}=${relation}」を退けた記録から外しました。次の抽出では、本文にあれば足されます。`
    );
  }

  /**
   * レコードを取り下げる。
   *
   * AIの抽出は誤ったレコードを作る。実データに、名前が文字列の「null」に
   * なった組織ができていた（2026-08-16、作者が指摘）。それまでパネルには
   * 消す手段が無く、ファイルを直接消してくださいと案内するしかなかった。
   *
   * **消さずに退避する。** 消し間違いは取り返しがつかない。
   * 実体は `.novelai-recovery` に残り、拡張子を `.json` へ戻して
   * 設定フォルダへ置けば復活する。
   *
   * **作者が書いたレコードは、確認の文面を変える。** `autoGenerated: false`
   * は作者が手を入れたもので、AIが作った抜け殻とは重みが違う。
   */
  private async handleRetire(kind: SettingsKind, id: string, unsaved: boolean): Promise<void> {
    const record = this.find(kind, id);
    if (!record) {
      this.postWriteError("選択した設定が見つかりません。");
      return;
    }

    const label = KIND_LABELS[kind];
    const authored = record.autoGenerated === false;
    const answer = await vscode.window.showWarningMessage(
      `${label}「${record.name}」を取り下げますか？`,
      {
        modal: true,
        detail:
          (unsaved ? "この画面に、まだ保存していない文字があります。取り下げると、その文字は残りません。\n\n" : "") +
          (authored
            ? "この記録には作者の手が入っています（自動生成ではありません）。ファイルは消さず回復用の場所へ移しますが、一覧からは消えます。"
            : "ファイルは消さず、回復用の場所（.novelai-recovery）へ移します。あとから戻せます。"),
      },
      "取り下げる"
    );
    if (answer !== "取り下げる") return;
    await this.inWriteTurn(async () => {
      if (!this.unchangedAfterAsking(kind, record)) return;
      const recoveryPath = await this.retireFromStore(kind, id);

      await this.loadAll();
      changeObserver?.(this.work);
      this.post({
        type: "saved",
        // 消したものは開けない。詳細は空にして一覧へ戻す（別の資料へ移っていれば、画面はそのままにする）
        detail: undefined,
        retired: { kind, id },
        groups: this.groups(),
        workInfo: this.workInfoView(),
        notice: `「${record.name}」を取り下げました。実体は ${path.basename(
          recoveryPath
        )} として回復用の場所に残っています。`,
      });
    });
  }

  /**
   * 1つにまとめられた人物を、別人に分ける（設計書6.5.8）。
   *
   * 作者の指摘（2026-08-27）：「アジャンとアジャーノが同一人物として
   * 認識されている作品があります」。まとめる操作（`unifyCharacters`）は
   * あったが、逆向きが無かった。
   *
   * ## 書く順番を守る。**新しいほうが先**
   *
   * 逆にすると、途中で失敗したときに別名がどちらからも消える
   * ——用語ハイライトもIME辞書も、その呼び方を拾わなくなる。
   * この順なら失敗しても「別名が両方にある」だけで、**何も失われない。**
   */
  private async handleSeparate(
    kind: SettingsKind,
    id: string,
    alias: string
  ): Promise<void> {
    if (kind !== "character") return;
    const record = this.find(kind, id) as Character | undefined;
    if (!record) {
      this.postWriteError("選択した人物が見つかりません。");
      return;
    }

    let plan: SeparationPlan;
    try {
      plan = planCharacterSeparation(record, alias, this.characters);
    } catch (error) {
      this.postWriteError(error instanceof Error ? error.message : String(error));
      return;
    }

    const moved = plan.movedAliases.map((entry) => `「${entry}」`).join("");
    const addressNotice = await this.separateAddressNotice(alias, plan);
    // 確認は拡張機能側で出す。WebViewの confirm は使えない（6.5.5と同じ）
    const KEEP = "分ける（この記録はAIに書き換えさせない）";
    const PLAIN = "分ける";
    const answer = await vscode.window.showWarningMessage(
      `「${alias}」を、別の人物として分けますか？`,
      {
        modal: true,
        detail:
          addressNotice +
          `・「${alias}」という名前だけの人物ができます\n` +
          `・「${record.name}」の別名から ${moved} が外れます\n` +
          `・紹介・役割・性格・登場話・変化の記録は「${record.name}」に残ります（移しません）\n` +
          "・この2人は別人だと記録するため、次の抽出でまとめ直されません\n" +
          `・書き換える前に「${record.name}」のバックアップを作成します（設定/characters/.novelai-recovery に残ります。あとから戻せます）\n\n` +
          "新しい人物の中身は空です。「設定資料を抽出」をもう一度実行すると本文から入ります。" +
          // 分けると人物の顔ぶれが変わるので、処理済みの話も読み直す（characterExtractCastKey）。料金を約束しない
          "人物の顔ぶれが変わるため、次の抽出では全部の話をAIへ送り直します（送る量は実行前の確認に出ます）。",
      },
      KEEP,
      PLAIN
    );
    if (answer !== KEEP && answer !== PLAIN) return;
    await this.inWriteTurn(async () => {
      if (this.unchangedAfterAsking(kind, record)) await this.separateNow(record, alias, answer === KEEP);
    });
  }

  /** 分けると答えたあと。番の中で、いまの記録から組んで書く */
  private async separateNow(record: Character, alias: string, keep: boolean): Promise<void> {
    // **いまの顔ぶれで組み直す。** 窓の間に新しい人物が届くと、先に決めた番号がその人物のものになる
    let plan: SeparationPlan;
    try {
      plan = planCharacterSeparation(record, alias, this.characters);
    } catch (error) {
      this.postWriteError(describeError(error));
      return;
    }

    // 作者がその場で選ぶ。立てると、以後の抽出は登場話数しか足さなくなる
    const original = keep ? { ...plan.original, autoGenerated: false } : plan.original;

    try {
      // **新しいほうが先**（上の説明を参照）
      // 新しく作る口で書く。`saveOrUpdate` は、同じ番号の人物を知っていれば上書きする
      await this.characterStore.save(plan.created);
      await this.characterStore.saveOrUpdate(original);
    } catch (error) {
      // 新しい人物だけが書けていることがある。読み直さないと、押し直したときに同じ番号で作ろうとして断られ続ける
      // 読み直しに失敗しても、止まったことは必ず知らせる
      await this.loadAll().catch(() => undefined);
      this.postWriteError(`分けられませんでした: ${describeError(error)}`);
      return;
    }

    // 承認待ちの更新案は、レコード丸ごとの写しである。
    // 残すと、あとで反映したときに別名も別人の記録も巻き戻る。しかも
    // `characterDiff.ts` は distinctFrom を見ないので**差分に出ない**
    // ＝作者に見えないまま戻る。提案は再抽出で作り直せる
    await this.discardPendingFor(record.id);

    await this.reloadAfterSave(
      "character",
      record.id,
      `「${alias}」を別の人物として分けました。中身は空のため、` +
        "「設定資料を抽出」をもう一度実行すると本文から入ります。"
    );
  }

  /**
   * 分ける前の知らせ（作者の裁定 2026-11-06「分ける前に断る」。`core/separateAliasUsage.ts`）。
   * 本文での出方がすべて元の人物への呼びかけに見えたら、確認の窓の頭に1段足す。
   *
   * **本文が読めなければ何も足さない**（知らせのために分ける操作を止めない）。
   * 本文は抜粋と同じ口（`loadedExcerptSources`）で読む。シーンメモは抜かれ、
   * 未解決の競合のある話は外れる（外れたことはその口が帯で知らせる）。
   */
  private async separateAddressNotice(alias: string, plan: SeparationPlan): Promise<string> {
    let texts: string[];
    try {
      const sources = await this.loadedExcerptSources();
      texts = sources.map((source) => source.text);
    } catch (error) {
      useLogFile(this.work.folderPath);
      logLine(
        `別人に分ける前の本文の読み込みに失敗（知らせを出さずに続ける）: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return "";
    }
    const original = plan.original;
    const usage = aliasUsageTowardOriginal(alias, [original.name, ...original.aliases], texts);
    if (!aliasLooksAddressedToOriginal(usage)) return "";
    return (
      `この呼び名は「${original.name}」への呼びかけに見えます` +
      `（本文の「${alias}」${usage.total}か所が、どれも「${original.name}」に呼びかけているか、` +
      `「${original.name}」と同じ箇所に出ています）。` +
      "分けても、新しい人物の中身は本文から入らないかもしれません。別の人物なら、このまま分けてください。\n\n"
    );
  }

  /* ── 重複の候補を一覧から片づける（作者の依頼と裁定 2026-10-19 夜。設計書6.5.4） ──
   *
   * 「一回ごとにメニューが出るのはツライ」。詳細メニューの「重複をまとめる」は1組ごとに
   * 選ぶ画面を2回開き直し、警告の窓で訊く。ここでは登場人物タブの一覧の上に候補を並べ、
   * **押した1回で書く。確認の窓は出さない**（依頼の本旨）。そのかわり押した直後に、
   * 何をしたかと戻す道を帯で出す。
   *
   * 書くのは詳細メニューと同じ core（`characterPairDecision.ts`）。写しを作らない。
   */

  /** 画面へ送る候補。**読み込めない人物があれば出さない**（読めていない人物を見落とす） */
  private mergeCandidateViews(): MergeCandidateView[] {
    if (this.characterLoadErrors.length > 0) return [];
    return findDuplicateGroups(this.characters).map((group) => {
      const people = group.ids.flatMap((id) => this.characters.find((one) => one.id === id) ?? []);
      // 同名の組（「お母さん」と「お母さん」）は名前だけでは見分けが付かない（6.5.8）
      const labels = duplicateLabels(group.ids, this.characters);
      return {
        ids: group.ids,
        names: people.map((person) => person.name),
        labels,
        keepId: group.keepId,
        chapters: people.map((person) => describeAppearance(person.appearedChapters)),
        reasons: describeGroupClues(group, (id) => labels[group.ids.indexOf(id)]),
        distinctRefusal: people.length === 2 ? distinctPairRefusal(people[0], people[1]) : null,
      };
    });
  }

  /**
   * 候補はあるのに出せないときの断り（読み込めない人物のファイルがある）。
   * 出す候補が無ければ空。**黙って欄を消さない**——校正・メモパネルの知らせは
   * 件数を言っているので、来てみたら何も無いと壊れて見える
   */
  private mergeBlockedNotice(): string {
    if (this.characterLoadErrors.length === 0) return "";
    if (findDuplicateGroups(this.characters).length === 0) return "";
    return describeDecisionBlockedByLoadErrors(this.characterLoadErrors);
  }

  /**
   * 校正・メモパネルの［設定資料パネルで見る］から来たとき（設計書6.40.4）。
   * 登場人物タブの候補の欄を開いて見せる。開きっぱなしのパネルは、そのあと
   * 増えた候補を知らないので読み直してから送る
   */
  async showMergeCandidates(): Promise<void> {
    this.reveal();
    await this.refreshFromDisk();
    await this.whenReady();
    this.post({ type: "showMergeCandidates" });
  }

  /** 編集の画面を見せる。外で書き換わった資料を確かめるときに使う */
  async showEditing(): Promise<void> {
    await this.whenReady();
    this.post({ type: "showEditing" });
  }

  /** 「世界観まとめ」の知らせの［案を見る］から来たとき。開きっぱなしの画面は案を知らないので、読み直してから送る */
  async showWorldGroups(): Promise<void> {
    this.reveal();
    await this.refreshFromDisk();
    await this.whenReady();
    this.post({ type: "showWorldGroups" });
  }

  /** 画面に出すまとまりの案。資料が変わって意味の無くなった項目は、ここで外れる */
  private worldGroupViews(): WorldGroupView[] {
    const byId = new Map(this.worldItems.map((item) => [item.id, item]));
    return currentWorldGroupProposals(this.worldGroupDraft.proposals, this.worldItems).map((proposal) => ({
      ...proposal,
      categoryLabel: WORLD_CATEGORY_LABELS[proposal.category],
      joins: worldGroupHeadings(this.worldItems, proposal.category).includes(proposal.heading),
      items: proposal.ids.map((id) => ({
        id,
        name: byId.get(id)?.name ?? id,
        description: byId.get(id)?.description ?? "",
      })),
    }));
  }

  /** ［まとめる］。項目に付けるのはまとまりの名前だけで、「作者が直した」の印（autoGenerated）は変えない */
  private async handleTakeWorldGroups(choices: readonly WorldGroupChoice[], selectedId?: string): Promise<void> {
    await this.mergeOnce(async () => {
      const before = this.worldGroupDraft;
      const outcome = takeWorldGroups(this.worldItems, before, choices);
      if (outcome.changed.length === 0) {
        await this.postWorldGroups("その組はもう案にありません（資料が変わったようです）。一覧を読み直しました。", selectedId);
        return;
      }
      if (!(await this.writeWorldItems(outcome.changed, "まとめられませんでした"))) return;
      await this.keepWorldGroupDraft(outcome.draft);
      const band =
        outcome.headings.length === 1
          ? `${outcome.changed.length}件を「${outcome.headings[0]}」にまとめました。`
          : `${outcome.headings.length}組（${outcome.changed.length}件）をまとめました。`;
      this.worldGroupUndo = { steps: outcome.steps, draft: before, band };
      await this.postWorldGroups(band, selectedId);
    });
  }

  /** ［見送る］。資料には書かない */
  private async handleDeclineWorldGroups(targets: readonly { category: string; heading: string }[]): Promise<void> {
    await this.mergeOnce(async () => {
      const before = this.worldGroupDraft;
      const count = this.worldGroupViews().filter((view) =>
        targets.some((one) => one.category === view.category && one.heading === view.heading)
      ).length;
      await this.keepWorldGroupDraft(declineWorldGroups(before, targets));
      const band = count === 1 ? `「${targets[0].heading}」の案を見送りました。` : `${count}組の案を見送りました。`;
      this.worldGroupUndo = { steps: [], draft: before, band };
      await this.postWorldGroups(band);
    });
  }

  /** 一覧の見出しの［外す］。いつまとめたものでも外せる */
  private async handleClearWorldGroup(category: string, heading: string, selectedId?: string): Promise<void> {
    await this.mergeOnce(async () => {
      const { changed, steps } = clearWorldGroup(this.worldItems, category, heading);
      if (changed.length > 0 && !(await this.writeWorldItems(changed, "外せませんでした"))) return;
      const band = `「${heading}」のまとまりを外しました（${changed.length}件）。項目はそのまま残っています。`;
      this.worldGroupUndo = changed.length > 0 ? { steps, band } : undefined;
      await this.postWorldGroups(band, selectedId);
    });
  }

  private async handleUndoWorldGroups(selectedId?: string): Promise<void> {
    await this.mergeOnce(async () => {
      const held = this.worldGroupUndo;
      if (!held) {
        await this.postWorldGroups("戻せる操作がありません（パネルを開き直すと、前の操作は戻せなくなります）。", selectedId);
        return;
      }
      const changed = undoWorldGroupSteps(this.worldItems, held.steps);
      if (changed.length > 0 && !(await this.writeWorldItems(changed, "戻せませんでした"))) return;
      if (held.draft) await this.keepWorldGroupDraft(held.draft);
      this.worldGroupUndo = undefined;
      const left = held.steps.length - changed.length;
      await this.postWorldGroups(
        `戻しました。${left > 0 ? `そのあとで変わっていた${left}件は、そのままです。` : ""}`,
        selectedId
      );
    });
  }

  /** まとまりだけを変えた項目を書く。1件でも書けなければ、読み直して理由を出す */
  private async writeWorldItems(items: WorldItem[], failed: string): Promise<boolean> {
    try {
      const doubled = items.find((item) => this.isDuplicated("world", item.id));
      if (doubled) throw new Error(`「${doubled.name}」と同じ番号の資料がもう1つあります。先に番号の重なりを直してください。`);
      await this.worldStore.saveAll(items);
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      useLogFile(this.work.folderPath);
      logFailure("世界観のまとまりを書けなかった", { 詳細: detail });
      // 途中まで書けていることがある。画面を古いまま残さない
      await this.postWorldGroups("");
      this.postWriteError(`${failed}。${detail}`);
      return false;
    }
  }

  private async keepWorldGroupDraft(draft: WorldGroupDraft): Promise<void> {
    this.worldGroupDraft = draft;
    try {
      await writeWorldGroupDraft(this.work, draft);
    } catch (error) {
      // 資料は書けている。案はもう対象でない項目を除いて出すので、古い案が残っても二重にはまとまらない
      logFailure("世界観のまとまりの案を控えられなかった", { 詳細: error instanceof Error ? error.message : String(error) });
    }
  }

  private async postWorldGroups(band: string, selectedId?: string): Promise<void> {
    await this.loadAll();
    if (band) changeObserver?.(this.work);
    this.post({
      type: "worldGroupsResolved",
      groups: this.groups(),
      workInfo: this.workInfoView(),
      band,
      undoable: this.worldGroupUndo?.band === band,
      ...(selectedId ? { detail: this.detailOf("world", selectedId) } : {}),
    });
  }

  /** 押した組がいまも候補にあるか。古い画面から押されたら書かない */
  private stillCandidate(ids: readonly string[]): boolean {
    return findDuplicateGroups(this.characters).some((group) =>
      ids.every((id) => group.ids.includes(id))
    );
  }

  /** 書く前の確かめ。断るなら作者へ伝えて false */
  private async readyToDecide(...ids: string[]): Promise<boolean> {
    const blocked = describeDecisionBlockedByLoadErrors(this.characterLoadErrors);
    if (blocked) {
      this.postWriteError(blocked);
      return false;
    }
    if (!this.stillCandidate(ids)) {
      // 別の窓やメニューで先に片づけた。黙って何もしないと壊れて見える
      await this.postMergeResolved("", undefined, {
        notice: "その組はもう候補にありません（資料が変わったようです）。一覧を読み直しました。",
      });
      return false;
    }
    return true;
  }

  /**
   * 重複の候補を片づける操作を、番の中で1つだけ走らせる。**続けて押された2回目は並ばせずに捨てる**
   * （並ばせると、1回目が済んだあとに「もう候補にありません」と出て、［戻す］のある帯が入れ替わる）
   */
  private async mergeOnce(run: () => Promise<void>): Promise<void> {
    if (this.mergeBusy) return;
    this.mergeBusy = true;
    try {
      await this.inWriteTurn(run);
    } finally {
      this.mergeBusy = false;
    }
  }

  /**
   * ［「A」を残してまとめる］。`keepId` が残す名前の人物。
   *
   * @param selectedId 画面でいま開いている人物（パネルは選択を覚えていないので画面に渡させる）
   */
  private async handleUnifyPair(
    keepId: string,
    absorbId: string,
    selectedId?: string
  ): Promise<void> {
    await this.mergeOnce(async () => {
      if (!(await this.readyToDecide(keepId, absorbId))) return;
      const keep = this.characters.find((character) => character.id === keepId);
      const absorb = this.characters.find((character) => character.id === absorbId);
      if (!keep || !absorb) return;

      let applied: Awaited<ReturnType<typeof applyCharacterUnify>>;
      try {
        applied = await applyCharacterUnify(
          this.characterStore,
          keep,
          absorb,
          this.characters,
          // まとめる前の写しが反映待ちに残ると、反映でまとめが巻き戻る（6.5.4）
          { pending: this.pendingCharacterStore() }
        );
      } catch (error) {
        await this.reportMergeFailure(error, keep.name, absorb.name);
        return;
      }
      const { unified } = applied;
      const pendingNote = describePendingAfterUnify(applied.pending, keep.name, absorb.name);
      if (pendingNote) {
        useLogFile(this.work.folderPath);
        logLine(`人物のまとめ（設定資料パネル）: ${pendingNote}`);
      }

      // ［戻す］のあとに残る道（作者の依頼「戻す道は帯に書く」）。まとめた側の名前が
      // 別名に残り、「別の人物に分ける」の札に出るときだけ、その道を案内する
      const canSeparateBack = separableAliases(unified).some(
        (alias) => normalizeName(alias) === normalizeName(absorb.name)
      );
      const band =
        `「${absorb.name}」を「${keep.name}」にまとめました。` +
        "まとめた側の元のファイルは、回復用の場所（設定/characters/.novelai-recovery）に残っています。" +
        pendingNote +
        (canSeparateBack
          ? `［戻す］が消えたあとで別人だと分かったときは、「${keep.name}」を開いて「その他」の「別の人物に分ける」で` +
            `「${absorb.name}」を押すと、名前だけの人物として分け直せます（紹介などの中身は「${keep.name}」に残ります）。`
          : "");
      // 直近の1手を入れ替える（前の手はもう戻せない）
      this.mergeUndo = applied.undo ? { tickets: [applied.undo], band } : undefined;
      // 開いていた人物がまとめた2人のどちらかなら、残した人物の中身へ切り替える
      const touched = selectedId === keepId || selectedId === absorbId;
      await this.postMergeResolved(band, touched ? keepId : undefined, {
        openedId: touched ? selectedId : undefined,
        undoable: this.mergeUndo !== undefined,
      });
    });
  }

  /**
   * 3人以上のまとまりの［同じ人としてまとめる］（D0166）。印の付いた人を残す名前の1人へまとめ、
   * 印を外した人は、残した人とは別人だと覚える
   */
  private async handleUnifyGroup(choice: GroupChoice, selectedId?: string): Promise<void> {
    const everyone = [choice.keepId, ...choice.absorbIds, ...choice.otherIds];
    if (choice.absorbIds.length === 0 || new Set(everyone).size !== everyone.length) return;
    await this.mergeOnce(async () => {
      if (!(await this.readyToDecide(...everyone))) return;
      const applied = await this.applyGroup(choice);
      const away = selectedId !== undefined && !this.characters.some((one) => one.id === selectedId);
      await this.finishGroup(applied, everyone, away ? choice.keepId : selectedId, selectedId);
    });
  }

  /** まとまりの［全員別人］。どの2人も互いに別人だと覚える */
  private async handleDistinctGroup(ids: readonly string[], selectedId?: string): Promise<void> {
    if (ids.length < 2 || new Set(ids).size !== ids.length) return;
    await this.mergeOnce(async () => {
      if (!(await this.readyToDecide(...ids))) return;
      const steps: GroupApplied[] = [];
      for (let index = 0; index < ids.length - 1; index++) {
        steps.push(
          await this.applyGroup({ keepId: ids[index], absorbIds: [], otherIds: ids.slice(index + 1) })
        );
        if (steps[index].failure) break;
      }
      const names = ids.map((id) => this.characters.find((one) => one.id === id)?.name ?? id);
      const last = steps[steps.length - 1];
      await this.finishGroup(
        {
          ...last,
          distinct: last.failure ? [] : names,
          refusals: steps.flatMap((step) => step.refusals),
          strippedAliases: steps.flatMap((step) => step.strippedAliases),
          discardedPending: steps.reduce((sum, step) => sum + step.discardedPending, 0),
          // 札の無い手が1つでもあれば、途中だけ戻さない
          tickets: steps.every((step) => step.tickets.length > 0 || step.distinct.length === 0)
            ? steps.flatMap((step) => step.tickets)
            : [],
        },
        ids,
        selectedId,
        selectedId
      );
    });
  }

  private async applyGroup(choice: GroupChoice): Promise<GroupApplied> {
    const applied = await applyCharacterGroup(this.characterStore, choice, {
      // まとめる前の写しが反映待ちに残ると、反映でまとめが巻き戻る（6.5.4）
      pending: this.pendingCharacterStore(),
      discardPending: (id) => this.discardPendingFor(id),
    });
    await this.loadAll();
    return applied;
  }

  /** まとまりを片づけたあとの帯・［戻す］・断りの文 */
  private async finishGroup(
    applied: GroupApplied,
    ids: readonly string[],
    detailId: string | undefined,
    selectedId: string | undefined
  ): Promise<void> {
    const quoted = (names: readonly string[]) => names.map((name) => `「${name}」`).join("");
    const keepName = applied.unified?.name ?? "";
    const pendingNote =
      applied.pendings
        .map((entry) =>
          describePendingAfterUnify(entry.applied.pending, entry.keepName, entry.absorbName)
        )
        .join("") +
      (applied.discardedPending > 0
        ? `別人にした人の反映待ちの更新 ${applied.discardedPending}件は捨てました（反映すると別人の記録が巻き戻るため）。`
        : "");
    if (pendingNote) {
      useLogFile(this.work.folderPath);
      logLine(`重複のまとまりを片づけた（設定資料パネル）: ${pendingNote}`);
    }
    const band =
      (applied.merged.length > 0
        ? `${quoted(applied.merged)}を「${keepName}」にまとめました。` +
          "まとめた側の元のファイルは、回復用の場所（設定/characters/.novelai-recovery）に残っています。"
        : "") +
      (applied.distinct.length > 0
        ? applied.merged.length > 0
          ? `${quoted(applied.distinct)}は、「${keepName}」とは別人として記録しました。`
          : `${quoted(applied.distinct)}を、互いに別人として記録しました。`
        : "") +
      applied.strippedAliases
        .map((entry) => `「${entry.name}」の別名から ${quoted(entry.aliases)} を外しました。`)
        .join("") +
      applied.refusals.join("") +
      pendingNote;
    // 1つも書けていなければ、前の帯と札を残す
    if (applied.tickets.length > 0) this.mergeUndo = { tickets: applied.tickets, band };
    else if (band) this.mergeUndo = undefined;
    const touched = selectedId !== undefined && ids.includes(selectedId);
    await this.postMergeResolved(band, touched ? detailId : undefined, {
      openedId: touched ? selectedId : undefined,
      undoable: this.mergeUndo !== undefined,
    });
    if (applied.failure) {
      const { error, keepName: keep, absorbName } = applied.failure;
      await this.reportMergeFailure(error, keep, absorbName ?? "");
    }
  }

  /** ［別人］。2人の記録に互いを「別人」と書く（中身は動かさない） */
  private async handleDistinctPair(
    ids: [string, string],
    selectedId?: string
  ): Promise<void> {
    await this.mergeOnce(async () => {
      const [aId, bId] = ids;
      if (!(await this.readyToDecide(aId, bId))) return;
      const a = this.characters.find((character) => character.id === aId);
      const b = this.characters.find((character) => character.id === bId);
      if (!a || !b) return;
      const refusal = distinctPairRefusal(a, b);
      if (refusal) {
        this.postWriteError(refusal);
        return;
      }

      let applied: Awaited<ReturnType<typeof applyCharacterDistinct>>;
      try {
        applied = await applyCharacterDistinct(this.characterStore, a, b);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        useLogFile(this.work.folderPath);
        logFailure("重複の候補を別人にする処理の失敗", { 詳細: detail });
        // 片方だけ書けていても「別人だ」は効く（片側の記録で足りる）。読み直して見せる
        await this.loadAll();
        this.postWriteError(`別人として記録できませんでした。${detail}`);
        return;
      }

      // 承認待ちの更新案は人物まるごとの写し。残すと、反映したときに別人の記録が
      // 巻き戻り、しかも差分に出ない（「別の人物に分ける」と同じ理由。6.5.8）
      const discardedPending = [
        ...(await this.discardPendingFor(aId)),
        ...(await this.discardPendingFor(bId)),
      ];

      const strippedNote = applied.strippedAliases
        .map(
          (entry) =>
            `「${entry.name}」の別名から ${entry.aliases.map((alias) => `「${alias}」`).join("")} を外しました。`
        )
        .join("");
      const pendingNote =
        discardedPending.length > 0
          ? `2人の反映待ちの更新 ${discardedPending.length}件は捨てました（反映すると別人の記録が巻き戻るため）。`
          : "";
      if (pendingNote) {
        useLogFile(this.work.folderPath);
        logLine(`重複の候補を別人にした（設定資料パネル）: ${pendingNote}`);
      }
      const band =
        `「${a.name}」と「${b.name}」を別人として記録しました。次の抽出でもまとめ直されず、重複の候補にも出ません。` +
        strippedNote +
        pendingNote;
      // 直近の1手を入れ替える。片づけた反映待ちは［戻す］で積み直す
      this.mergeUndo = applied.undo
        ? { tickets: [{ ...applied.undo, pendingBefore: discardedPending }], band }
        : undefined;
      const touched = selectedId === aId || selectedId === bId;
      await this.postMergeResolved(band, touched ? selectedId : undefined, {
        openedId: touched ? selectedId : undefined,
        undoable: this.mergeUndo !== undefined,
      });
    });
  }

  /**
   * 書いたあとに読み直して送る。**詳細は、触った人物を開いていたときだけ入れ替える**——
   * 関係の無い人物の欄に書きかけがあったら、作り直すと消える。`openedId` は押したときに開いていた人物で、
   * 答えの前に別の人物へ移っていれば、画面は入れ替えない
   */
  private async postMergeResolved(
    band: string,
    detailId: string | undefined,
    options: { openedId?: string; notice?: string; undoable?: boolean } = {}
  ): Promise<void> {
    await this.loadAll();
    // 本文の色分け・作品の一覧・操作メニューの印・相関図を引き直す（保存と同じ口）
    if (band) changeObserver?.(this.work);
    this.post({
      type: "mergeResolved",
      groups: this.groups(),
      workInfo: this.workInfoView(),
      band,
      undoable: options.undoable ?? false,
      notice: options.notice ?? "",
      ...(options.openedId
        ? { selectedId: options.openedId, detail: detailId ? this.detailOf("character", detailId) : undefined }
        : {}),
    });
  }

  private async reportMergeFailure(
    error: unknown,
    keepName: string,
    absorbName: string
  ): Promise<void> {
    useLogFile(this.work.folderPath);
    // 途中まで書けていることがある（作り直しの前に退避が済んでいる）。画面を古いまま残さない
    await this.loadAll();
    if (!(error instanceof CharacterUnifyError)) {
      const detail = error instanceof Error ? error.message : String(error);
      logFailure("人物のまとめ処理の失敗", { 場面: "設定資料パネル", 詳細: detail });
      this.postWriteError(`まとめられませんでした。${detail}`);
      return;
    }
    const { message, modal } = describeUnifyFailure(error, keepName, absorbName);
    logFailure("人物のまとめ処理の失敗", {
      場面: "設定資料パネル",
      段: error.stage,
      詳細: error.detail,
    });
    this.postWriteError(message);
    // 作者が手で戻さないとファイルが正規の場所に無いときだけ、窓で止める（流れて消えると戻せない）
    if (modal) void vscode.window.showErrorMessage(message, { modal: true });
  }

  /**
   * 分けた人物の更新案を片づけ、片づけたものを返す（別人の［戻す］が積み直すため）。
   * 読めない・無いときは何もしない
   */
  private async discardPendingFor(characterId: string): Promise<PendingUpdate[]> {
    const discarded: PendingUpdate[] = [];
    try {
      const store = this.pendingCharacterStore();
      const { updates } = await store.loadAll();
      for (const update of updates) {
        // 新規案は id が仮（`char_000`）なので、id の一致で結ばない
        if (update.kind !== "creation" && update.character.id === characterId) {
          if (await store.discard(update.filePath)) discarded.push(update);
          else void vscode.window.showWarningMessage(describeLeftUpdatesNotice([update.character.name]));
        }
      }
    } catch {
      // 片づけに失敗しても、分けたこと自体は成立している。
      // ここで止めると作者は「失敗した」と読んで、もう一度押してしまう
    }
    return discarded;
  }

  /** 人物の反映待ちの置き場。単体テストが差し替えられるように1か所で作る */
  private pendingCharacterStore(): PendingCharacterWriter {
    return new PendingUpdateStore(this.work);
  }

  /**
   * 帯の［戻す］（設計書6.5.4）。直近の1手だけを戻す。
   *
   * 戻す前に、いまの記録がその手の直後のままかを確かめる（`core/characterPairUndo.ts`）。
   * 変わっていたら戻さず、理由を帯に出して札を捨てる。書く前に断られたとき
   * （未保存の変更など）は、直せばもう一度押せるので帯と札を残す（6.40.4 と同じ）
   */
  private async handleUndoPairDecision(selectedId?: string): Promise<void> {
    await this.mergeOnce(async () => {
      const held = this.mergeUndo;
      if (!held) {
        // パネルを開き直した・もう戻したあとに古い帯から押された
        await this.postMergeResolved("戻せる操作がありません（パネルを開き直すと、前の操作は戻せなくなります）。", undefined);
        return;
      }
      const { outcome, remaining } = await undoCharacterGroup(
        this.characterStore as UndoCharacterStore,
        this.pendingCharacterStore(),
        held.tickets
      );
      useLogFile(this.work.folderPath);
      if (outcome.kind === "blocked") {
        logFailure("重複の候補の［戻す］を見合わせた", { 詳細: outcome.message });
        // 帯と［戻す］はそのまま。直してもう一度押せる（もう戻した分の札は外す）
        this.mergeUndo = { ...held, tickets: remaining };
        await this.postMergeResolved(held.band, undefined, { undoable: true });
        this.postWriteError(outcome.message);
        return;
      }
      this.mergeUndo = undefined;
      if (outcome.kind === "broken") {
        logFailure("重複の候補の［戻す］が途中で止まった", { 詳細: outcome.message });
        await this.postMergeResolved(outcome.message, undefined);
        this.postWriteError(outcome.message);
        // 手で戻す先が書いてある。流れて消えると戻せない
        void vscode.window.showErrorMessage(outcome.message, { modal: true });
        return;
      }
      logLine(
        outcome.kind === "done"
          ? `重複の候補の［戻す］: ${outcome.band}`
          : `重複の候補の［戻す］を断った: ${outcome.band}`
      );
      const ids = held.tickets.flatMap((ticket) =>
        ticket.kind === "unify"
          ? [ticket.keep.id, ticket.absorb.id]
          : ticket.pair.map((entry) => entry.before.id)
      );
      // 戻した2人のどちらかを開いていたら、その人物の中身を読み直して出す
      const touched = outcome.kind === "done" && !!selectedId && ids.includes(selectedId);
      await this.postMergeResolved(outcome.band, touched ? selectedId : undefined, {
        openedId: touched ? selectedId : undefined,
      });
    });
  }

  private async retireFromStore(
    kind: SettingsKind,
    id: string
  ): Promise<string> {
    if (kind === "character") return this.characterStore.retire(id);
    if (kind === "ability") return this.abilityStore.retire(id);
    if (kind === "organization") return this.organizationStore.retire(id);
    if (kind === "world") return this.worldStore.retire(id);
    return this.locationStore.retire(id);
  }

  private describe(
    kind: SettingsKind,
    record: SettingsRecord,
    /** AIで再読込の留意点。相談（P-18）からは渡さない */
    notes?: string
  ): string {
    // 組み方は core の1か所（MCP の `settingsEnrich` と同じ【現在の設定】になる）
    return describeEnrichTarget(kind, record, {
      customFields: this.customFields,
      abilitySystem: this.abilitySystem,
      characters: this.characters,
      notes,
      synopses: this.synopsisTexts,
      // 宿り（2026-10-18）の行と、心の側の記述の仕分けに使う
      people: this.characters,
    });
  }

  /**
   * その設定について聞かれたことに近い場面を集める。
   *
   * **質問文を検索に使う。** 以前は名前が出てくる場面を集めて作品全体から
   * 均等に間引くだけで、質問はいっさい使っていなかった。実データ
   * （978回登場する人物）で測ると、名前を含む場面733件のうち渡していたのは
   * 30件（4.1%）で、しかもどの質問でも中身が同じだった。
   * 「答えの語が渡した12,000字に入っているか」で数えて1/5しか当たっていない。
   *
   * 質問で並べ替えると3/5、質問を検索語へ直してから意味検索と語句一致を
   * 半々で詰めると5/5になった。
   *
   * 質問が無い場面（項目の充実）では、埋めたい項目名を手掛かりにする。
   */
  private async excerptsFor(
    kind: SettingsKind,
    record: SettingsRecord,
    question?: string
  ): Promise<MentionExcerpt[]> {
    // 仮の名前の語り手は名前で引けない。一人称で語る話から集める
    const narrator =
      kind === "character" ? provisionalNarratorFirstPerson(record as Character) : null;
    if (narrator && !question?.trim()) {
      return provisionalNarratorExcerpts(narrator, await this.loadedExcerptSources());
    }
    const searched = await this.searchExcerpts(kind, record, question);
    if (searched) return searched;
    return this.evenlySampledExcerpts(kind, record);
  }

  /**
   * 質問に近い場面を検索で集める。
   *
   * 検索の材料が用意できないとき（本文が読めないなど）は undefined を返し、
   * 呼び出し側が従来のやり方へ落ちる。**相談そのものは止めない。**
   */
  private async searchExcerpts(
    kind: SettingsKind,
    record: SettingsRecord,
    question?: string
  ): Promise<MentionExcerpt[] | undefined> {
    const hint = question?.trim() || this.enrichHint(kind);
    if (!hint) return undefined;

    try {
      if (!this.retrieval) {
        this.retrieval = await withCancellableProgress(
          "本文を読み込んでいます",
          async () => prepareRetrieval(this.work)
        );
        if (this.retrieval.conflicted.length > 0) {
          this.post({
            type: "error",
            message: `どちらの文を残すか決まっていないファイルは参照していません（${this.retrieval.conflicted.join(
              "、"
            )}）。`,
          });
        }
      }

      const narrator =
        kind === "character" ? provisionalNarratorFirstPerson(record as Character) : null;
      const names = narrator ? [narrator] : searchTermsFor(kind, record, this.characters);
      const terms = await this.expandSearchTerms(hint, record.name);
      const query = buildSearchQuery(hint, terms, record.name);

      const found = await search(this.retrieval, query, {
        maxChars: EXCERPT_MAX_CHARS,
        // その設定が出てくる材料に限る。相談の対象が決まっているため
        mustInclude: names,
      });
      if (found.length === 0) return undefined;

      const labels = describeRetrievedItems(
        found.map((candidate) => candidate.item)
      );
      return found.map((candidate, index) => ({
        label: labels[index] ?? "",
        text: candidate.item.text,
      }));
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("設定資料パネルの検索に失敗（従来のやり方で続行）", {
        理由: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * 質問を検索語へ直す。
   *
   * 実データで、この段が無いと「妬ましさを感じる場面」が30位以内に
   * 入らなかった。「嫉妬」へ直せば1〜2位で出る。
   * **失敗しても質問文そのままで検索する**（今より悪くはならない）。
   */
  private async expandSearchTerms(
    question: string,
    focus: string
  ): Promise<string[]> {
    try {
      // 検索語づくりは相談1回に付随する下ごしらえなので、相談の割当に従う
      const resolved = this.registry.resolve("chat");
      if (!resolved) return [];
      const result = await resolved.provider.generate({
        systemPrompt: SEARCH_TERMS_SYSTEM_PROMPT,
        userPrompt: buildSearchTermsPrompt({
          question,
          focus,
          knownTerms: this.characters.map((character) => character.name),
        }),
        model: resolved.model,
        temperature: SEARCH_TERMS_TEMPERATURE,
        // **本体（設定の取り込み）と同じ2欄を渡す**（設計書6.77の第2段）。
        // 下ごしらえだけ設定値のままだと、相談1回のうち片方だけが
        // 実測に従うという、外から見えない食い違いになる
        maxOutputTokens: resolveOutputTokensForSend(
          resolved.provider.id,
          resolved.model,
          "search_terms"
        ),
        plannedOutputTokens: resolveOutputTokensForPlanning(
          resolved.provider.id,
          resolved.model,
          "search_terms"
        ),
        jsonSchema: SEARCH_TERMS_SCHEMA,
        disableThinking: true,
        // 相談1回につき、これがもう1回ぶんの呼び出しになる（P-22）。
        // 本体と分けて数えないと、相談の重さを見誤る
        meta: { feature: "search_terms", workFolder: this.work.folderPath },
      });
      this.lastSearchTerms = parseSearchTerms(result.text);
      return this.lastSearchTerms;
    } catch (error) {
      useLogFile(this.work.folderPath);
      logFailure("検索語の作成に失敗（質問文のまま検索）", {
        理由: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /** 項目の充実では質問が無いので、埋めたい項目名を手掛かりにする */
  private enrichHint(kind: SettingsKind): string {
    return enrichableFields(kind, this.customFields)
      .map((field) => field.label)
      .join(" ");
  }

  /** 従来のやり方。名前が出てくる場面を作品全体から均等に間引く */
  private async evenlySampledExcerpts(
    kind: SettingsKind,
    record: SettingsRecord
  ): Promise<MentionExcerpt[]> {
    const sources = await this.loadedExcerptSources();
    // フルネームで登録されていても、本文には片方しか出てこないことが多い。
    // 広げないと、その人物の場面がほとんど集まらない。
    // ほかの記録の名前の中の一致（「ルド王国」の「ルド」）は除く（2026-10-02）
    return collectMentionExcerpts(
      sources,
      searchTermsFor(kind, record, this.characters),
      {
        otherNames: otherRecordNamesFor(record, [
          ...this.characters,
          ...this.abilities,
          ...this.locations,
          ...this.organizations,
        ]),
      }
    );
  }

  /**
   * AIを1回呼ぶ。失敗したら理由と次の操作を画面に出す。
   *
   * **機能キーは呼び出し側が渡す。** この画面からは性質の違う2つが走る
   * （相談＝`chat`、AIで再読込＝`extract`）ので、どちらで呼ばれたかを
   * ここで推し量らない。
   */
  private async generate(
    feature: AssignableFeature,
    prompt: string,
    progressLabel: string,
    jsonSchema?: object
  ): Promise<string | undefined> {
    const resolved = await ensureConfigured(this.registry, feature);
    if (!resolved) return undefined;

    /*
      **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
      繋がらないと分かっているのに料金の話をしても意味がない。

      置くのは**この共通の口**である。相談（`chat`）も「AIで再読込」
      （`extract`）もここへ集まるので、1か所で両方を賄える。
      **`expandSearchTerms` には入れない**——検索語づくりは相談1回に
      付随する下ごしらえで、失敗しても質問文そのままで検索を続ける作りに
      なっており、独立した確認の対象にしていない（中止の配線と同じ扱い）。

      名前を機能で分けるのは、押したボタンと違うことを言わないため。
      「AIで再読込」を押したのに「設定資料の相談を開始できません」と
      出ては、何の話か分からない。

      モデル名を渡すのは、LM Studioをこの場から起こしたときの読み込みに
      要るため（`aiConnectivity.ts`）。
    */
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        feature === "extract" ? "設定資料の読み直し" : "設定資料の相談",
        resolved.model
      ))
    ) {
      return undefined;
    }

    // 有料のAIは呼ぶたびに課金される。**このパネルを開いている間に一度だけ
    // 確認を取る。** 相談も項目の充実も何度も押すものなので、毎回モーダルを
    // 挟むと使い物にならない。**プロバイダとモデルの両方**を覚えるのは、
    // AIを切り替えたときに確認をやり直すため（無料から有料へ黙って移らない）。
    // 機能ごとの割当を入れてからは、Ollama と LM Studio が同じモデル名を
    // 持てるので、モデル名だけでは切り替わりを見落とす
    const paidKey = `${resolved.provider.id}:${resolved.model}`;
    if (resolved.provider.isPaid && this.paidConfirmedFor !== paidKey) {
      const ok = await confirmPaidUsage(resolved.provider, {
        actionLabel: progressLabel,
        remember: { id: "ai.paid.settingsPanel" },
        model: resolved.model,
        // 量は組み上がった頼みの字数（指示・設定・本文の抜粋を含む）で示す
        sends:
          (feature === "chat"
            ? "選んだ項目の設定と問い、本文の関係する場面の抜粋"
            : "選んだ項目の設定と、本文の関係する場面の抜粋") +
          `（約${prompt.length.toLocaleString("ja-JP")}字）`,
        more: [
          // 人物の再読込は、空いている読み・容姿と性格の要約を続けて訊く（作者の答え D0279）
          ...(feature === "extract" ? ["人物の「AIで再読込」では、読み・容姿・性格の要約も合わせて、最大4回呼びます。"] : []),
          "この画面でAIを呼ぶたびに料金がかかります。",
          "（この確認はこの画面で一度だけです）",
        ],
      });
      if (!ok) return undefined;
      this.paidConfirmedFor = paidKey;
    }

    // **本文以外の量を見込まない**（設計書6.27.10）。以前は「本文の抜粋
    // ＋固定12,000字」で必要量を出していたが、固定費は指示・資料の改訂で
    // 育つので、見込みは必ず追い越される。組み上がったプロンプトの実測から
    // 決める道（`contextSizeForPrompt`）へ揃え、出力の見込みだけを渡す。
    //
    // **その見込みと、実際に送る上限は別物である**（設計書6.77の第2段）。
    // 以前はここが `resolveMaxOutputTokens()` をそのまま使っており、台帳に
    // 実測が付いても値は設定値のまま古びていた。決め方は `ai/outputLimit.ts`
    // の1か所だけが持つ
    //
    // **出どころごと受け取る。** 切り詰められたときの直し方は、上限が
    // 設定から来たのか実測から来たのかで変わる（`truncatedOutputAdvice`）。
    // 実測で頭打ちなのに「設定を大きくして」と言うと、作者は直らない操作を
    // 繰り返すことになる
    //
    // **記録の名前は、下の `meta` と同じ式で出す**（設計書6.77の第3段）。
    // 機能ごとの実測はその名前で引くので、こことあちらがずれると
    // 「記録している名前と、見込みを引く名前が違う」という、動くけれど
    // 一生学ばない状態になる
    const usageFeature = jsonSchema ? "settings_enrich" : "settings_chat";
    const outputLimit = resolveOutputLimitForSend(
      resolved.provider.id,
      resolved.model,
      usageFeature
    );
    const maxOutputTokens = outputLimit.tokens;
    const plannedOutputTokens = resolveOutputTokensForPlanning(
      resolved.provider.id,
      resolved.model,
      usageFeature
    );

    this.setBusy(true, progressLabel);
    try {
      const result = await withCancellableProgress(
        progressLabel,
        async (_progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => controller.abort());
          return resolved.provider.generate({
            systemPrompt: SETTINGS_ASSISTANT_SYSTEM_PROMPT,
            userPrompt: prompt,
            model: resolved.model,
            // 掘り下げは多少ふくらみがあってよい。抽出（0.2）より少し高くする。
            // 項目の提案は設定として書くので、控えめにする
            temperature: jsonSchema ? SETTINGS_ENRICH_TEMPERATURE : 0.5,

            maxOutputTokens,
            plannedOutputTokens,
            jsonSchema,
            disableThinking: true,
            signal: controller.signal,
            meta: {
              // スキーマの有無が、そのまま用途の違いになっている
              // （相談は自由文、項目の充実はJSON）。**上の `usageFeature` と
              // 同じもの**——見込みを引く名前と記録する名前は1つにする
              feature: usageFeature,
              workFolder: this.work.folderPath,
            },
          });
        }
      );

      if (result.truncated) {
        this.post({
          type: "error",
          // 文言は `ai/outputLimit.ts` が持つ（判定の置き場を2つにしない）。
          // ここで足すのは、この画面でできる絞り方だけ
          message: `${truncatedOutputAdvice(outputLimit, result)}観点を絞ると通ることがあります。`,
        });
        return undefined;
      }
      const text = result.text.trim();
      if (!text) {
        this.post({
          type: "error",
          message: "AIの応答が空でした。モデル設定を確認してください。",
        });
        return undefined;
      }
      return text;
    } catch (error) {
      this.post({
        type: "error",
        message: describeError(error, {
          provider: resolved.provider.displayName,
          model: resolved.model,
        }),
      });
      return undefined;
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean, label = ""): void {
    this.post({ type: "busy", busy, label });
  }


  /**
   * 書く操作の失敗を伝える。**画面を閉じたあとでも伝わる**——"error" は相談やAIの失敗にも使うので、
   * 閉じたあとの分を全部「書けませんでした」とは言えない。書く操作は、必ずこちらを使う
   */
  private postWriteError(message: string): void {
    if (this.closed) this.tellNotWritten(message);
    else this.post({ type: "error", message });
  }

  /** 画面を閉じたあとに書けなかったことを、窓の外の知らせで伝える */
  private tellNotWritten(reason: string): void {
    useLogFile(this.work.folderPath);
    logFailure("設定資料の画面を閉じたあとで、頼まれた書き込みができなかった", { 理由: reason });
    void vscode.window.showWarningMessage(
      `設定資料の画面を閉じる前に頼まれた内容を、「${this.work.title}」の設定資料に保存できませんでした。` +
        "設定資料を開いて、いまの内容を確認してください。"
    );
  }

  private post(message: OutgoingMessage): void {
    if (this.closed) {
      // 閉じた画面へは送れない（送ると投げて、待っている次の保存まで届かない）。書けなかったことだけは、
      // 画面の外で伝える
      if (message.type === "refused") this.tellNotWritten(message.message);
      return;
    }
    // 開いている1件を描き直す知らせは何通りもあるので、ここで1度に見る。一覧で選んだとき（"detail"）も、
    // 画面が前に開いたときの書きかけを名前で引くので、先に知らせる
    if ("detail" in message && message.detail) {
      this.tellRenamed(message.detail.kind, message.detail.id);
    }
    /*
      **一覧を描き直す知らせには、反映待ちの件数を必ず添える**（作者の依頼、
      2026-09-23 ⑥）。`init` と `saved` を送る場所は十か所近くあり、1つずつ
      足すと必ずどこかで書き忘れて、入口が古い件数のまま残る。
    */
    /*
      **重複の候補（設計書6.5.4）も同じ所で添える。** 保存・取り下げ・分ける・外の変更の
      読み直しのどれでも候補は増減するので、知らせごとに書くと必ずどこかで書き忘れる。
      候補はいまの人物から毎回組み直す（画面の側で1組ずつ消さない）
    */
    if (
      message.type === "init" ||
      message.type === "saved" ||
      message.type === "mergeResolved" ||
      message.type === "worldGroupsResolved"
    ) {
      void this.panel.webview.postMessage({
        ...message,
        pendingUpdates: this.pendingUpdatesText,
        mergeCandidates: this.mergeCandidateViews(),
        mergeBlocked: this.mergeBlockedNotice(),
        worldGroups: this.worldGroupViews(),
        // 番号の重なり（設計書5.5.5.1）。読み込みの失敗と同じ時に増減する
        duplicateIds: canRepairDuplicateIds(this.loadErrors),
        repairStopped: this.repairStopped,
        readingItems: buildReadingList(this.readingRecords()),
      });
      return;
    }
    void this.panel.webview.postMessage(message);
  }

  /**
   * 反映待ちの更新を数え直す（作者の依頼、2026-09-23 ⑥）。
   *
   * **読めなくても止めない。** 入口が出ないだけで、資料は読める。
   * 数え方は詳細メニューの印（`extension.ts` の pendingUpdates）と同じ
   * 置き場を見る——別の数え方をすると、印とパネルで件数が食い違う。
   */
  private async countPendingUpdates(): Promise<string> {
    const counts: Partial<Record<SettingsKind, number>> = {};
    try {
      counts.character =
        (await new PendingUpdateStore(this.work).count()) +
        // 移す案（設計書6.5.12、0.102.3）も人物の承認待ちとして数える（印と同じ）
        (await new PendingNarratorMoveStore(this.work).count());
    } catch {
      // 読めない作品は0件として扱う（印と同じ）
    }
    try {
      Object.assign(
        counts,
        await new PendingSettingsUpdateStore(this.work).countByKind()
      );
    } catch {
      // 同上
    }
    return describePendingUpdateCounts(counts);
  }

  /**
   * 反映待ちの更新を確かめる流れを開く（「更新分を反映」と同じコマンド）。
   *
   * **反映の流れを写さない。** 提案パネルへ出す組み立ても、採番も、
   * 保存の約束も `applyPendingUpdates.ts` だけが持つ。作品は、このパネルの
   * 作品をそのまま渡す（選び直させない）。
   */
  private async handleOpenPendingUpdates(): Promise<void> {
    await vscode.commands.executeCommand("novelai.applyPendingUpdates", {
      type: "work",
      work: this.work,
    });
  }
}

function field(
  key: keyof RecordEdits,
  label: string,
  value: string | null,
  multiline = false
): DetailField {
  return { key, label, value: value ?? "", multiline };
}

/**
 * 名前の欄。**別名を候補に出す**（設計書6.5.6）。
 *
 * 選んで保存すると、元の名前は別名へ移る（`swapNameWithAlias`）。
 * **元の名前は消えない**——消すと本文の照合から外れ、用語ハイライトも
 * IME辞書も、その呼び方を拾わなくなる。
 *
 * ## 別名が無くても、名前は変えられる
 *
 * 作者から「名前が変更できません」「ドロップダウンが出ない」と言われた
 * （2026-08-24、設計書6.5.7）。別名が1つも無い人物では候補が出ないため、
 * **欄そのものが編集できないように見えていた。** ここは元から手で書ける。
 * **候補の有無にかかわらず、次に何をすればよいかを欄の下に書く。**
 */
function nameField(
  value: string,
  aliases: readonly string[],
  label = "名前"
): DetailField {
  const suggestions = aliases
    .map((alias) => alias.trim())
    .filter((alias) => alias && alias !== value.trim());
  return {
    key: "name",
    label,
    value,
    multiline: false,
    suggestions,
    hint:
      suggestions.length > 0
        ? "直接書き換えられます。別名を選ぶと、いまの名前は別名へ移ります（消えません）。変更したら下の「保存」を押してください。"
        : "直接書き換えられます。変更したら下の「保存」を押してください。別名を登録すると、ここから選べるようになります。",
  };
}

/**
 * 地の文の語り手の印の欄（2026-12-06）。作者の見本は
 * 「□ 地の文の語り手（この人物の「僕」で語る話：すべて ／ 第＿話〜第＿話）」。
 * 範囲は空欄で「すべて」（`parseNarratorChaptersEdit`）
 */
function narratorMarkFields(character: Character): DetailField[] {
  const firstPerson = character.firstPerson.default?.trim();
  return [
    checkField("narrates", "地の文の語り手", character.narrates !== undefined),
    field(
      "narratesChapters",
      `この人物の${firstPerson ? `「${firstPerson}」` : "一人称"}で語る話（空欄はすべて。例：第3話〜第10話）`,
      formatNarratorChaptersForEdit(character.narrates)
    ),
  ];
}

/**
 * 入・切だけの項目。
 * 画面との受け渡しは他の項目と同じ文字列にそろえ、
 * 入を "1"、切を空文字で表す（保存の経路を分けない）。
 */
function checkField(
  key: keyof RecordEdits,
  label: string,
  on: boolean
): DetailField {
  return { key, label, value: on ? "1" : "", multiline: false, check: true };
}


/** 決まった値から選ぶ項目 */
function choiceField(
  key: keyof RecordEdits,
  label: string,
  value: string,
  choices: Array<{ value: string; label: string }>
): DetailField {
  return { key, label, value, multiline: false, choices };
}

/** 作者が足した項目の入力欄 */
/**
 * 作者が足した項目の入力欄。
 *
 * 人物以外（2026-09-23〜）は値が無ければ `customFields` 自体を持たないので、
 * 値の入れ物を直に受け取る（無ければ空として並べる）。
 */
function customFieldControls(
  values: Record<string, string> | undefined,
  definitions: CustomFieldDefinition[]
): DetailField[] {
  return definitions.map((definition) => ({
    key: `${CUSTOM_FIELD_PREFIX}${definition.key}`,
    label: definition.label,
    value: values?.[definition.key] ?? "",
    multiline: definition.multiline,
  }));
}

/** 宿り（2026-10-18）で、体の記録を本人の変化と心の側の記述に分ける。体でなければ undefined */
function dwellingSplitOf(
  character: Character,
  characters: readonly Character[]
): { own: RecordChange[]; moved: RecordChange[]; who: string } | undefined {
  const split = splitDwellingChanges(character, characters);
  if (split.dwellers.length === 0) return undefined;
  return {
    own: split.own,
    moved: split.dwelling,
    who: split.dwellers.map((dweller) => dweller.name).join("・"),
  };
}

/**
 * 画面のいちばん下へ回す参考情報。
 *
 * **食い違いも抽出根拠も、名前の直下から下げた。**
 * どちらも作者が毎回読むものではないのに量が多く、
 * 上に置くと編集欄が画面の外へ押し出される（実際に読みにくいと指摘があった）。
 * 消さずに残すのは、食い違いが作者の判断待ちであり、
 * 抽出根拠が「AIがどこを見てそう書いたか」を確かめる唯一の手掛かりだからである。
 *
 * 食い違いを先に置くのは、こちらだけが作者の操作を待っているため。
 *
 * 「食い違い」ではなく「変化かもしれない」と書くのは、
 * 小説では登場人物が作中で変わるからである。AIの取り違えと
 * 作中での変化を区別できるよう、値を話数と並べて出す。
 */
function referenceLines(
  conflicts: RecordConflict[],
  evidence: string | null,
  /**
   * 変化の記録。**今は人物だけが持つ。**
   * 渡されたときだけ「作中の変化」ボタンを出す（他の種別では押せても
   * 保存先が無い）。空配列と「持っていない」を区別するため省略可能にしてある。
   */
  changes?: RecordChange[],
  /**
   * 登場話。関与度の計算に使う（変化した後の姿が続いているか）。
   * 人物だけが変化を持つので、変化と一緒にしか渡らない
   */
  appearedChapters: readonly number[] = [],
  /**
   * 項目のいまの本体の値。**要確認の行を出すのに使う**（作者の裁定、
   * 2026-09-23）。根拠の無い変化のうち、本体より後の話のものが要確認である
   * （`heldChangesOfField`）。渡さなければ要確認の行は出さない
   */
  currentOf?: (field: string) => string | null | undefined,
  /** 作者が誤りとして落とした値（2026-09-26 深夜）。今は人物だけが持つ */
  rejectedValues?: readonly RejectedValue[],
  /**
   * 人物の側の関与度の加点（主人公の印・あらすじ。2026-10-17）。
   * AIへ渡す材料（`describeCharacter`）と同じ数字にするために渡す
   */
  centrality?: CharacterCentrality,
  /**
   * 宿り（2026-10-18。設計書6.5.13）で、体の記録を本人の変化と心の側の記述に
   * 分けたもの（`splitDwellingChanges`）。渡されたら、変化の行と関与度は本人の分
   * だけで出し、心の側の記述は別の行に並べる（記録は書き換えない）
   */
  dwelling?: { own: RecordChange[]; moved: RecordChange[]; who: string }
): DetailView["reference"] {
  const scored = dwelling ? dwelling.own : changes ?? [];
  const heldFields = changes && currentOf
    ? [...new Set(changes.map((change) => change.field))]
        .map((field) => ({
          field,
          held: heldChangesOfField(changes, field, currentOf(field)),
        }))
        .filter((entry) => entry.held.length > 0)
    : [];
  return [
    /*
      **要確認を、確定した変化より先に置く**（作者の裁定、2026-09-23）。
      根拠（本文の引用）が無いので本体の値は変えていない変化で、作者の判断を
      待っている。認めれば本体へ入る。誤りなら下の「変化」の行の
      「誤りを落とす」で落とす（値を消す操作は1か所にしか置かない）
    */
    ...heldFields.map(({ field, held }) => ({
      group: "check" as const,
      label: `要確認（${field}）`,
      value: `${describeChangeValues(held)} — 根拠（本文の引用）が無いため、本体の値は変えていません`,
      action: {
        label: "変化として認める",
        field,
        kind: "confirmChanges" as const,
      },
    })),
    // 確定した変化を、判断待ちより先に置く。事実として読んでよいものと
    // 疑いの残るものを混ぜない。
    //
    // **関与度を添える**（`changeSignificance.ts`）。AIへ渡す材料と同じ数字を
    // 同じ書き方で出す。紹介に何が書かれ、何が書かれなかったのかを
    // 作者がここで確かめられるようにするためである
    ...scoreChanges(scored, appearedChapters, centrality).map((significance) => ({
      group: "change" as const,
      brief: changesBrief(
        changesOfField(scored, significance.field),
        heldFields.find((entry) => entry.field === significance.field)?.held
      ),
      label: `変化（${significance.field}）`,
      value: `${describeChangeValues(
        changesOfField(scored, significance.field)
      )}［${describeInvolvement(significance)}］`,
      // **行は1行のまま、操作だけを足す**（作者の裁定、2026-09-21）。
      // 抽出は話者を取り違えることがあり、誤って入った変化を消す手段が
      // どこにも無かった。変化ごとに行を割ると見慣れた並びが崩れるので、
      // どれを落とすかは押した先で選ばせる
      ...(changes
        ? {
            action: {
              label: "誤りを落とす",
              field: significance.field,
              kind: "dropChanges" as const,
            },
          }
        : {}),
    })),
    /*
      宿った心の側の記述（2026-10-18）。この体の持ち主の変化ではないので、関与度は
      付けず、紹介の材料でも本人の変化と分けて渡す。誤りなら同じく落とせる
    */
    ...(dwelling
      ? [...new Set(dwelling.moved.map((entry) => entry.field))].map((field) => ({
          group: "change" as const,
          brief: changesBrief(changesOfField(dwelling.moved, field)),
          label: `入っている心（${dwelling.who}）の記述（${field}）`,
          value: describeChangeValues(changesOfField(dwelling.moved, field)),
          action: {
            label: "誤りを落とす",
            field,
            kind: "dropChanges" as const,
          },
        }))
      : []),
    ...conflicts.map((conflict) => ({
      group: "check" as const,
      label: `変化かもしれない（${conflict.field}）`,
      value: [describeConflictValues(conflict), conflict.note ?? ""]
        .filter((part) => part)
        .join(" — "),
      ...(changes
        ? {
            action: {
              label: "作中の変化として記録",
              field: conflict.field,
              kind: "promoteConflict" as const,
            },
            /*
              **「こちらは誤り」を値ごとに置く**（作者の裁定、2026-09-26 深夜）。
              これまでは［作中の変化として記録］→ 変化の行の［誤りを落とす］の
              2手で、しかも1手目で誤りの値が「作者が認めた変化」として本体に
              入りえた。値が1つしか無い（壊れた）食い違いには出さない——
              落とすと何も残らず、押しても断られるだけになる
            */
            ...conflictValueActions(conflict),
          }
        : {}),
    })),
    /*
      **落とした値を見せる**（黙って消したことにしない。2026-09-26 深夜）。
      値ごとに［誤りの印を外す］を添える（2026-09-26）。外すと次の抽出や
      外部AIの提案がその値をまた出せるようになるだけで、本体は変わらない。
      本体に入れたいなら、これまでどおり欄へ直接書く（落とした値の記録は、
      抽出がその値を入れないためのもので、作者の手入力は止めない）
    */
    ...rejectedValueLines(rejectedValues),
    { label: "抽出根拠", value: evidence ?? "" },
  ].filter((entry) => entry.value);
}

/** 畳んだ1行に出す、いちばん新しい値と件数。根拠の無い変化（要確認）は、いまの値としては見せない */
function changesBrief(changes: RecordChange[], held: readonly RecordChange[] = []): string {
  const settled = foldSameChanges(sortChanges(changes.filter((change) => !held.includes(change))));
  const last = settled[settled.length - 1];
  const count = `${foldSameChanges(sortChanges(changes)).length}件`;
  if (!last) return count;
  return `${last.chapters.length > 0 ? formatChapters(last.chapters) : "それ以前"}　${last.value}　${count}`;
}

/** 札に載せる値の長さ。紹介のような長い値は頭だけ見せ、全文は指を載せると出す */
const VALUE_ACTION_LABEL_CHARS = 12;

function conflictValueActions(
  conflict: RecordConflict
): { valueActions?: NonNullable<DetailView["reference"][number]["valueActions"]> } {
  const values = conflictValuesOf(conflict);
  if (values.length < 2) return {};
  return {
    valueActions: values.map((value) => {
      return {
        label: `「${shortValueLabel(value)}」は誤り（落とす）`,
        title: `「${value}」を誤りとして落とします。落とした値は記録に残り、次の抽出でも入りません`,
        field: conflict.field,
        value,
        kind: "dropConflictValue" as const,
      };
    }),
  };
}

/** 誤りとして落とした値を、項目ごとに1行へまとめる */
function rejectedValueLines(
  rejectedValues: readonly RejectedValue[] | undefined
): DetailView["reference"] {
  const byField = new Map<string, RejectedValue[]>();
  for (const entry of rejectedValues ?? []) {
    const list = byField.get(entry.field) ?? [];
    list.push(entry);
    byField.set(entry.field, list);
  }
  return [...byField.entries()].map(([field, entries]) => ({
    label: `誤りとして落とした値（${field}）`,
    value: entries
      .map(
        (entry) =>
          `${entry.value}（${
            entry.chapters.length > 0 ? formatChapters(entry.chapters) : "それ以前"
          }）`
      )
      .join("、"),
    /*
      **印を外す札を値ごとに置く**（作者の裁定、2026-09-26）。行は項目ごとに
      1行へまとめたままにし、札だけを値の数だけ並べる（食い違いの行と同じ形）。
      送る値は記録そのまま——札の文字（頭だけ見せた長い値）から切り出さない
    */
    valueActions: entries.map((entry) => ({
      label:
        entries.length > 1
          ? `「${shortValueLabel(entry.value)}」の誤りの印を外す`
          : "誤りの印を外す",
      title:
        `「${entry.value}」の誤りの印を外します。本体の値と食い違いの記録は戻しません。` +
        "次の抽出でこの値がまた出れば、食い違いとして並びます",
      field,
      value: entry.value,
      kind: "undoRejectedValue" as const,
    })),
  }));
}

/** 札に載せる値。長い値は頭だけ見せ、全文は指を載せると出す */
function shortValueLabel(value: string): string {
  const chars = [...value];
  return chars.length > VALUE_ACTION_LABEL_CHARS
    ? `${chars.slice(0, VALUE_ACTION_LABEL_CHARS).join("")}…`
    : value;
}

/**
 * 性格の面の行（作者の裁定、2026-09-24 夜。設計書6.5.10）。
 *
 * - 「性格の面」：いまも成り立つ面を、見えた話と並べる。面が2つ以上あれば
 *   「作中の変化にする」を添える（変わる前と後は押した先で選ばせる）
 * - 「過去の性格の面」：作者が「変わった」と決めた面。「面に戻す」を添える
 *
 * 面が1つだけで過去の面も無いときは出さない。本体の欄と同じことを
 * 2度並べるだけになる。
 */
/**
 * 話数の入力を読む。「８」「第8話」のような書き方も受ける（全角は NFKC で
 * 半角へ）。1以上の整数でなければ undefined。
 */
function parseChapterNumber(text: string): number | undefined {
  const digits = text
    .normalize("NFKC")
    .trim()
    .replace(/^第/u, "")
    .replace(/話$/u, "")
    .trim();
  if (!/^\d+$/u.test(digits)) return undefined;
  const chapter = Number(digits);
  return Number.isSafeInteger(chapter) && chapter >= 1 ? chapter : undefined;
}

/**
 * 「第N話から口調が変わった」を記録する行（作者の裁定、2026-09-26 夕。J9）。
 *
 * 性格の「作中の変化にする」は面どうしを結ぶが、口調は**変わった後の口調が
 * まだ面として読まれていない**ことが多い（変わった話を抽出していない等）。
 * だから面を選ばせず、何話からか・変わった後の口調を作者が書く。記録した
 * ものは「変化（speechStyle）」の行に出て、そこの「誤りを落とす」で落とせる。
 *
 * 口調の欄も面も空の人物には出さない（台詞の無い人物に毎回並ぶと読まれない）。
 * 欄を直せば口調が入り、行が出る。
 */
function speechStyleChangeLines(character: Character): DetailView["reference"] {
  const hasSpeech =
    Boolean(character.speechStyle?.trim()) ||
    (character.speechStyleFacets ?? []).length > 0;
  if (!hasSpeech) return [];
  return [
    {
      group: "change",
      label: "口調の変化",
      value:
        "作中で口調が変わった話を記録できます。記録した話からは、矛盾検知が記録した口調で台詞を照合します",
      action: {
        label: "第N話から変わったと記録する",
        field: "speechStyle",
        kind: "markSpeechStyleChange" as const,
      },
    },
  ];
}

/**
 * 口調の面（2026-09-25）。**見せるだけで、操作は付けない。**
 * 口調が変わったことは、面を結ばずに「口調の変化」の行から記録する（J9。
 * `speechStyleChangeLines`）。欄を直せば本体は変わる。
 *
 * 面が1つだけのときは出さない——欄と同じことを2度並べるだけになる。
 * 根拠の台詞を添えるのは、話者の取り違え（別人の台詞から読んだ口調）を
 * 作者が見抜けるようにするため。
 */
function speechStyleFacetLines(
  facets: readonly PersonalityFacet[]
): DetailView["reference"] {
  const active = activeFacets(facets);
  if (active.length < 2) return [];
  return [
    {
      group: "facet",
      brief: `${active.length}件`,
      label: "口調の面",
      value: active
        .map((facet) => {
          const chapters =
            facet.chapters.length > 0 ? `（${formatChapters(facet.chapters)}）` : "";
          const quote = facet.evidence ? `「${facet.evidence.replace(/^[「『]|[」』]$/gu, "")}」` : "";
          return `${facet.value}${chapters}${quote}`;
        })
        .join(PERSONALITY_SEPARATOR),
    },
  ];
}

function personalityFacetLines(
  facets: readonly PersonalityFacet[]
): DetailView["reference"] {
  const active = activeFacets(facets);
  const past = facets.filter((facet) => facet.supersededBy);
  const lines: DetailView["reference"] = [];
  if (active.length >= 2 || (active.length === 1 && past.length > 0)) {
    lines.push({
      group: "facet",
      brief: `${active.length}件`,
      label: "性格の面",
      value: describePersonalityFacets(active),
      ...(active.length >= 2
        ? {
            action: {
              label: "作中の変化にする",
              field: "personality",
              kind: "markPersonalityChange" as const,
            },
          }
        : {}),
    });
  }
  if (past.length > 0) {
    lines.push({
      group: "facet",
      brief: `${past.length}件`,
      label: "過去の性格の面",
      value: past
        .map(
          (facet) =>
            `${describePersonalityFacets([facet])}→ ${facet.supersededBy ?? ""}`
        )
        .join("、"),
      action: {
        label: "面に戻す",
        field: "personality",
        kind: "restorePersonalityFacet" as const,
      },
    });
  }
  return lines;
}

/** 性格の要約と、使う・使わないの入れ替え。いまの記録で使えない要約は出さない */
function personalitySummaryLines(character: Character): DetailView["reference"] {
  const text = standingPersonalitySummary(character);
  if (!text) return [];
  const declined = character.personalitySummaryUse === "declined";
  return [
    {
      group: "facet",
      brief: declined ? "使わない" : "使用中",
      label: "性格の要約",
      value: text,
      action: {
        label: declined ? "要約を使う" : "要約を使わない",
        field: "personality",
        kind: "togglePersonalitySummary" as const,
      },
    },
  ];
}

interface PersonalityFacetPick extends vscode.QuickPickItem {
  /** どの面か。表示の文字列ではなく面の値そのものを持つ */
  value: string;
}

/** 面の選択肢。見えた話と根拠を添える（取り違えを見抜く手掛かり） */
function personalityFacetPicks(
  facets: readonly PersonalityFacet[]
): PersonalityFacetPick[] {
  return facets.map((facet) => ({
    label: facet.value,
    description:
      facet.chapters.length > 0 ? formatChapters(facet.chapters) : "それ以前",
    detail: facet.evidence ? `根拠：${facet.evidence}` : undefined,
    value: facet.value,
  }));
}

interface ChangeDropPick extends vscode.QuickPickItem {
  /** どの記録を落とすか。文字列として分解せず、鍵のまま渡す */
  key: string;
}

/**
 * 「どれを落とすか」の選択肢を組み立てる。
 *
 * **画面の1行と同じものを並べる。** 行は「A（第1話）→ B（第7話）」と
 * 連結されているので、選ぶときも同じ順・同じ単位でないと、どれを押した
 * のか分からなくなる。同じ話の同じ値が二重に記録されていることがあり
 * （`describeChangeValues` はそれを畳んで見せている）、ここでも畳む。
 *
 * **抽出根拠を添える。** 取り違えに気づく手掛かりはそこにしかない
 * （実データでは、根拠が呼びかけの台詞だったので誤りと分かった）。
 */
function changeDropPicks(entries: RecordChange[]): ChangeDropPick[] {
  const picks = new Map<string, ChangeDropPick>();
  for (const change of entries) {
    const key = changeEntryKey(change);
    if (picks.has(key)) continue;
    picks.set(key, {
      label: change.value,
      description: [
        // 話数の無い記録は「気づく前からあった値」（表示側と同じ言い方）
        change.chapters.length > 0
          ? formatChapters(change.chapters)
          : "それ以前",
        // 作者が書いた記録は、落とす前に気づけるようにする。
        // 止めはしない——落とすと決めたのは作者自身である
        change.source === "author" ? "作者が記録" : "",
      ]
        .filter((part) => part)
        .join(" / "),
      detail: changeDropDetail(change),
      key,
    });
  }
  return [...picks.values()];
}

/**
 * 選択肢の2行目（根拠と補足）。C3、作者の裁定（2026-09-24 夜）。
 *
 * - **根拠が無ければ「根拠の記録なし」と書く。** 0.75.2 までに記録された
 *   変化は根拠がいつも空で（`characterMerge` が渡していなかった）、埋めずに
 *   残してある——後から埋めると、読んでいない本文を根拠として載せることになる。
 *   空のまま出すと、作者には「根拠が出ない不具合」にしか見えなかった
 *   （実機確認リスト A-16）
 * - **作者の補足（`note`）は根拠の代わりにしない。** 以前は根拠が無いと
 *   補足を同じ欄に出しており、作者の言葉を本文の引用と取り違えうる。分けて並べる
 */
function changeDropDetail(change: RecordChange): string {
  const quote = change.evidence?.trim();
  const note = change.note?.trim();
  return [
    quote ? `根拠：${quote}` : "根拠の記録なし",
    note ? `補足：${note}` : "",
  ]
    .filter((part) => part)
    .join(" / ");
}

function describeError(
  error: unknown,
  /** どのAIのどのモデルで起きたか。切り替え後に前のAIの失敗と取り違えないため */
  used?: { provider: string; model: string }
): string {
  if (error instanceof AIError) {
    // 画面には出さない技術的な内容をログへ残す
    logFailure("設定資料パネルでのAI呼び出しの失敗", {
      使用中のAI: used ? `${used.provider} / ${used.model}` : "不明",
      種別: error.kind,
      詳細: error.detail,
    });
    // 残高不足は原因がはっきりしているので、そのまま伝える。
    // 「AI処理に失敗しました」だけでは何をすればよいか分からない
    if (error.kind === "insufficient_credit") return error.message;
    return `AI処理に失敗しました。${recoveryForAIError(error)}（詳細はログを参照）`;
  }
  if (error instanceof SettingsEditError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * 語り手の取り違えで入った疑いのある値を、移す案の1行にする。
 * **既定では選ばない**——移すかは作者が決める。移し先は選び直せる
 * （名指しできた人が既定、名指しできなければ「外すだけ」が既定）
 */
export function narratorMoveProposal(item: NarratorMoveItem, index: number): FieldProposal {
  const text = describeNarratorMove(item);
  return {
    key: `${NARRATOR_MOVE_PREFIX}${index}`,
    label: text.label,
    before: text.before,
    after: item.destination.kind === "named" ? item.destination.id : "",
    multiline: false,
    selected: false,
    note: text.reason,
    destinations: [
      ...item.destination.candidates.map((candidate) => ({
        id: candidate.id,
        name: `「${candidate.name}」へ移す`,
      })),
      { id: "", name: "外すだけ（どこにも移さない）" },
    ],
  };
}

/** 「AIで再読込」の案のうち、性格の要約の鍵 */
const PERSONALITY_SUMMARY_KEY = "personalitySummary";

/** 窓で選ばれた容姿の細目。読めない行があれば、何行目かを添えて止める（欄の保存と同じ扱い） */
function looksFromProposal(text: string): Character["physical"] {
  try {
    return parseLooksEdit(text);
  } catch (error) {
    if (error instanceof LooksEditError) throw new SettingsEditError(error.message);
    throw error;
  }
}

const DETAILS_FAILED_NOTICE = "（読み・容姿は調べられませんでした。もう一度［AIで再読込］を押すと、調べ直します）";

/** 移す案の鍵を除いた、ふつうの項目の値 */
function withoutNarratorMoves(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => !key.startsWith(NARRATOR_MOVE_PREFIX))
  );
}


export interface FieldProposal {
  key: string;
  label: string;
  before: string;
  after: string;
  multiline: boolean;
  /** 既定で選ばれているか。空欄を埋める提案だけを既定にする */
  selected: boolean;
  /** 行に添える説明（移す案の、なぜ疑ったか） */
  note?: string;
  /**
   * 移し先の選択肢（移す案だけ）。あれば入力欄の代わりに選択を出し、
   * 選んだ id（空なら外すだけ）が値として返る
   */
  destinations?: Array<{ id: string; name: string }>;
}

/** 画面に出す、はじいた記述1件（設計書6.31.2） */
export interface MisattributedView {
  /** 拡張機能側が持つ控えの位置。書き込む中身はこちらで引く */
  index: number;
  belongsTo: string;
  /** 作者が見て分かる項目名（`personality` ではなく「性格」） */
  fieldLabel: string;
  value: string;
  evidence: string;
  /** 行き先。既存レコードに当たったか、新しく起こすか */
  destination: MisattributedDestination;
}

interface ApplyProposalMessage {
  type: "applyProposal";
  kind: SettingsKind;
  id: string;
  /** 作者が選んだ項目だけ */
  values: Record<string, string>;
  /** 選んだ項目の、案を作ったときの値 */
  bases?: Record<string, string>;
}

/**
 * 呼び合いの絞りの切り替え（設計書6.92）。
 *
 * 開いている1件を添えるのは、**パネルが選択を覚えていない**ためである。
 * 覚えさせる形にもできるが、選択の在り処を2つにすると
 * ずれたときに直す場所が増える（画面が知っているものを渡させる）。
 */
interface AddressScopeMessage {
  type: "addressScope";
  /** 話数での絞りを外すか */
  all: boolean;
  kind?: SettingsKind;
  id?: string;
}

/** 呼び合いの一覧の話数のつまみを放したとき（第M〜N話） */
interface AddressRangeMessage {
  type: "addressRange";
  from: number;
  to: number;
  kind?: SettingsKind;
  id?: string;
}

interface PlaceMisattributedMessage {
  type: "placeMisattributed";
  /** はじいた記述の位置。中身は拡張機能側の控えから引く */
  index: number;
}

interface SaveMessage {
  type: "save";
  kind: SettingsKind;
  id: string;
  /** 画面から来る生のキー。`custom:` 付きが混ざる。作者が変えた欄と、前の［保存］で送った欄だけ */
  edits: Record<string, string>;
  /** 送った欄の、作者が打ったときに見ていた値。いまの記録と違えば、外でも変わっている */
  bases?: Record<string, string>;
  /** 欄ごとの「見ていた値」の番号（`ownSaves`）。送らない欄の分も入る */
  seen?: Record<string, number>;
  /** 書けた字の続きを打った欄の、前に送った字。作者は、`bases`（書けた値）をまだ見ていない */
  sentBefore?: Record<string, string>;
}

type PanelMessage =
  | { type: "ready" }
  /** 留意点は自由記載。空のときは従来の「項目の充実」として動く */
  | { type: "enrich"; kind: SettingsKind; id: string; notes?: string }
  | ApplyProposalMessage
  | PlaceMisattributedMessage
  | AddressScopeMessage
  | AddressRangeMessage
  | { type: "select"; kind: SettingsKind; id: string }
  /** 読む画面に出す中身を頼む（設計書6.125） */
  | { type: "read"; kind: SettingsKind; id: string }
  | SaveMessage
  | ApproveNoteMessage
  | { type: "deleteNote"; kind: SettingsKind; id: string; noteId: string }
  /** 退けた関係を、退けた記録から外す（2026-09-23） */
  | {
      type: "forgetRejectedRelation";
      kind: SettingsKind;
      id: string;
      target: string;
      relation: string;
    }
  | { type: "chat"; kind: SettingsKind; id: string; question: string }
  /** `unsaved` は、開いている1件に保存していない字があるか */
  | { type: "retire"; kind: SettingsKind; id: string; unsaved?: boolean }
  /** 1つにまとめられた人物を、別人に分ける（設計書6.5.8） */
  | { type: "separate"; kind: SettingsKind; id: string; alias: string }
  /**
   * 重複の候補の1組を、`keepId` の名前を残してまとめる（設計書6.5.4）。
   * **id で送らせる**——同じ名前の組（「お母さん」が2件）は名前では特定できない
   */
  | { type: "unifyPair"; keepId: string; absorbId: string; selectedId?: string }
  /** 重複の候補の1組を、別人として覚える（設計書6.5.4） */
  | { type: "distinctPair"; ids: [string, string]; selectedId?: string }
  /** 3人以上のまとまりを、印の付いた人だけ1人にまとめる（設計書6.5.4） */
  | {
      type: "unifyGroup";
      keepId: string;
      absorbIds: string[];
      otherIds: string[];
      selectedId?: string;
    }
  /** まとまりの全員を、互いに別人として覚える */
  | { type: "distinctGroup"; ids: string[]; selectedId?: string }
  /** 帯の［戻す］。パネルが持つ直近の1手を戻す（設計書6.5.4） */
  | { type: "undoPairDecision"; selectedId?: string }
  /** 世界観のまとまり（設計書6.5.14）。`selectedId` は、開いている世界観の項目 */
  | { type: "takeWorldGroups"; choices: WorldGroupChoice[]; selectedId?: string }
  | { type: "declineWorldGroups"; targets: { category: string; heading: string }[] }
  | { type: "clearWorldGroup"; category: string; heading: string; selectedId?: string }
  | { type: "undoWorldGroups"; selectedId?: string }
  /** 資料の読み仮名を、本文のルビとして振る（設計書6.12.5） */
  | { type: "applyRuby" }
  /** 反映待ちの更新を確かめる（「更新分を反映」を開く。2026-09-23） */
  | { type: "openPendingUpdates" }
  /** 同じ番号の資料が2つあるのを直す（設計書5.5.5.1） */
  | { type: "repairDuplicateIds" }
  /** その人物を中心にした人物相関図を開く（設計書6.38.3） */
  | { type: "relationGraph"; kind: SettingsKind; id: string }
  | { type: "locationSketch"; kind: SettingsKind; id: string }
  | {
      type: "promoteConflict";
      kind: SettingsKind;
      id: string;
      /** どの項目の食い違いを変化として確定させるか */
      field: string;
    }
  /** 「誤りとして落とした値」の印を1件外す（作者の裁定、2026-09-26） */
  | {
      type: "undoRejectedValue";
      kind: SettingsKind;
      id: string;
      /** どの項目の記録か */
      field: string;
      /** 外す値（記録されていたまま。前後の空白も揃えない） */
      value: string;
    }
  /** 食い違いの値の1つを「誤り」として落とす（作者の裁定、2026-09-26 深夜） */
  | {
      type: "dropConflictValue";
      kind: SettingsKind;
      id: string;
      /** どの項目の食い違いか */
      field: string;
      /** 誤りと決めた値（食い違いに記録されていたまま） */
      value: string;
    }
  /** 記録された変化から、誤って入ったものを落とす（設計書6.18） */
  | {
      type: "dropChanges";
      kind: SettingsKind;
      id: string;
      /** どの項目の変化を見直すか。落とすものは押した先で選ばせる */
      field: string;
    }
  /** 根拠が無いので本体へ入れていない変化を、作者が認める（2026-09-23） */
  | {
      type: "confirmChanges";
      kind: SettingsKind;
      id: string;
      /** どの項目の要確認を認めるか */
      field: string;
    }
  /**
   * 性格の面のうち、作中で変わったものを作者が決める（2026-09-24 夜）。
   * どの面からどの面へかは、押した先で選ばせる（`field` は常に性格）
   */
  | {
      type: "markPersonalityChange";
      kind: SettingsKind;
      id: string;
      field: string;
    }
  /** 性格の要約を、読む画面に使う・使わない（設計書6.5.10） */
  | { type: "togglePersonalitySummary"; kind: SettingsKind; id: string; openedName?: string }
  /** 過去の面にした性格を、いまも成り立つ面へ戻す（押し間違いの取り消し） */
  | {
      type: "restorePersonalityFacet";
      kind: SettingsKind;
      id: string;
      field: string;
    }
  /**
   * 「第N話から口調が変わった」を作者が記録する（2026-09-26 夕。J9）。
   * 何話からか・変わった後の口調は、押した先で入れさせる（`field` は常に口調）
   */
  | {
      type: "markSpeechStyleChange";
      kind: SettingsKind;
      id: string;
      field: string;
    };

interface ApproveNoteMessage {
  type: "approveNote";
  kind: SettingsKind;
  id: string;
  topic: string;
  text: string;
  source: AiNoteSource;
}

/**
 * 作品全体の資料のうち、`設定/` の文書から読むもの。
 *
 * **呼び合いを混ぜない。** あちらの材料は人物レコードで、絞りを
 * 切り替えるたびに組み直す。文書の読み込みと寿命が違うので分けてある。
 */
interface WorkInfoDoc {
  blurb: string;
  catchphrase: string;
  episodes: Array<{ label: string; synopsis: string }>;
}

/**
 * 作品全体の資料。人物などのレコードとは違い、読むだけの区画。
 *
 * **呼び合いの一覧もここに置く**（設計書6.92）。誰が誰をどう呼ぶかは
 * 1件のレコードのものではなく作品ぜんたいにかかる資料で、しかも
 * 読むだけである——作品情報タブの性格とそのまま重なる。
 */
export interface WorkInfoView extends WorkInfoDoc {
  addresses: AddressListView;
}

type OutgoingMessage =
  | {
      type: "init";
      groups: Record<SettingsKind, SettingsListItem[]>;
      workInfo: WorkInfoView;
      notice: string;
    }
  | { type: "detail"; detail: DetailView }
  /** 読む画面の1件。資料に無ければ page が無い */
  | { type: "reading"; kind: SettingsKind; id: string; page?: ReadingPage }
  | { type: "showEditing" }
  /** 押した操作を断った。画面は知らせだけを出し、詳細を描き直さない（書きかけを消さない） */
  | { type: "refused"; message: string }
  /** ［保存］か提案の反映が書けた。画面は欄の字に触らず、「見ていた値」と名前だけを新しくする */
  | {
      type: "written";
      kind: SettingsKind;
      id: string;
      /** 書いたあとの名前。次の操作は、この名前を添えて来る */
      name: string;
      values: WrittenValues;
      /** 外で名前が変わった知らせだけ：前の名前。画面がこの名前で開いているときだけ効く */
      was?: string;
    }
  /** 番号の重なりを直した（設計書5.5.5.1）。番号を保ったものも入る */
  | {
      type: "renumbered";
      records: RenumberedItem[];
    }
  /**
   * 一人称の作品と分かったので、地の文の語り手の欄を後から足す（2026-12-06）。
   * 人物の id ごとの欄。画面は開いている人物の分だけを、描き直さずに足す
   */
  | { type: "narratorFields"; fields: Record<string, DetailField[]> }
  /**
   * 原稿で打った読みで、空だった読みを裏で埋めた（設計書6.42.2）。画面は、
   * その項目を開いていて読みの欄が空のままなら、欄だけを書き換える
   */
  | { type: "readingFilled"; kind: SettingsKind; id: string; reading: string; alias?: string }
  /**
   * 呼び合いの絞りを切り替えた結果（設計書6.92）。
   *
   * `init` では足りない。あちらは一覧とタブを描き直すだけで詳細に触らず、
   * 触るようにすると、外の変更を映すたびに開いている1件が作り直される。
   */
  | {
      type: "addresses";
      workInfo: WorkInfoView;
      /** 開いている1件。人物以外・未選択なら無い */
      detail: DetailView | undefined;
    }
  | {
      type: "focus";
      kind: SettingsKind;
      id: string;
      detail: DetailView;
      /**
       * 留意点の入力欄へ映す文章（設計書6.31.3）。
       * 相談から開いたときだけ入る。無ければ空にする
       */
      notes?: string;
      /** どちらの画面で見せるか。無ければ、いま見えている画面のまま */
      view?: SettingsView;
      /**
       * 一覧を畳んで出す（作者の依頼、2026-08-28）。
       *
       * **本文の用語から開いたときだけ付ける。** 本文の隣へ並べる資料なので、
       * 狭い幅を一覧に取られると肝心の中身が読めない。メニューなど
       * ほかの入口から開いたときは、これまでどおり一覧から選ぶ。
       */
      collapseList?: boolean;
    }
  | {
      type: "saved";
      /** ［保存］の答え。押したあとに作者が別の資料へ移っていたら、画面はそちらのままにする */
      bySaveButton?: true;
      /** 画面が片づける物。無ければ、下書きも提案も残す */
      closes?: "draft" | "proposal";
      detail: DetailView | undefined;
      /** 取り下げた資料。画面がこれを開いているときだけ、詳細を空にする */
      retired?: { kind: SettingsKind; id: string };
      groups: Record<SettingsKind, SettingsListItem[]>;
      workInfo: WorkInfoView;
      notice: string;
    }
  | {
      type: "proposal";
      kind: SettingsKind;
      /** どの資料の提案か決められなくなっていれば空（`answerId`） */
      id: string;
      /** 提案を作ったときの資料の名前 */
      name: string;
      proposals: FieldProposal[];
      model: string;
      /** はじいた記述。無ければ空配列 */
      misattributed: MisattributedView[];
      /** 行き先を選べるか（人物だけ）。false なら読むだけで出す */
      placeable: boolean;
      /** 照合で除いた件数の断り。無ければ空文字 */
      notice: string;
    }
  | {
      type: "misattributedPlaced";
      index: number;
      ok: boolean;
      message: string;
      /** 人物が増えることがあるので、一覧も一緒に送る */
      groups: Record<SettingsKind, SettingsListItem[]>;
      /** 行き先を引き直したもの。失敗したときは送らない */
      misattributed?: MisattributedView[];
    }
  | {
      type: "chatAnswer";
      /** 相談した資料。待つ間に別の資料へ移っても、答えのメモはこちらへ入れる。番号は空のことがある（`answerId`） */
      kind: SettingsKind;
      id: string;
      name: string;
      text: string;
      html: string;
      question: string;
      model: string;
    }
  | { type: "busy"; busy: boolean; label: string }
  | { type: "error"; message: string }
  /**
   * 重複の候補の1組を片づけた（設計書6.5.4）。`saved` を使わないのは、あちらが
   * 開いている詳細を必ず作り直すため——関係の無い人物の欄の書きかけが消える。
   * `detail` は、触った人物を開いていたときだけ入れる（無ければ詳細に触らない）
   */
  | {
      type: "mergeResolved";
      groups: Record<SettingsKind, SettingsListItem[]>;
      workInfo: WorkInfoView;
      /** パネルの中に出す帯。何をしたかと戻す道 */
      band: string;
      /** 帯に［戻す］を出すか（パネルが直近の1手を持っているとき） */
      undoable: boolean;
      /** 下の行に出す短い知らせ。無ければ空 */
      notice: string;
      detail?: DetailView | undefined;
      /** 押したときに開いていた人物。`detail` があるときは必ず入る */
      selectedId?: string;
    }
  /** 世界観のまとまりを付けた・外したあと */
  | {
      type: "worldGroupsResolved";
      groups: Record<SettingsKind, SettingsListItem[]>;
      workInfo: WorkInfoView;
      /** 空なら、出ている帯を下げる */
      band: string;
      undoable: boolean;
      detail?: DetailView | undefined;
    }
  /** 世界観タブのまとまりの案を開いて見せる（「世界観まとめ」の知らせから来たとき） */
  | { type: "showWorldGroups" }
  /** 登場人物タブの候補の欄を開いて見せる（校正・メモパネルから来たとき） */
  | { type: "showMergeCandidates" };

/** 「第3話から 12話」。1話だけなら「第3話」 */
function describeAppearance(chapters: readonly number[]): string {
  if (chapters.length === 0) return "";
  const first = `第${Math.min(...chapters)}話`;
  return chapters.length === 1 ? first : `${first}から ${chapters.length}話`;
}

/** 重複の候補の1まとまり（2人以上）。画面はこれを描くだけで、組み直さない */
interface MergeCandidateView {
  ids: string[];
  names: string[];
  /** ボタンと名前に出す字。同じ名前の組だけ id を添える */
  labels: string[];
  /** 残す名前の勧め */
  keepId: string;
  /** 登場する話。人を見分ける助けに、名前の横へ出す */
  chapters: string[];
  /** 何が一致したのか（`describeGroupClues`）。1行に1つ */
  reasons: string[];
  /** 別人にできない2人の組なら、その理由（［別人］の代わりに出す）。できるなら null */
  distinctRefusal: string | null;
}

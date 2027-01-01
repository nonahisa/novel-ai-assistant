import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { deriveReading } from "../core/reading";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import { createForeshadowStore } from "../core/foreshadowStore";
import type { SettingsStore, StorableRecord } from "../core/settingsStore";
import type { RecordLoadError } from "../core/recordLoadError";
import { SynopsisStore } from "../core/synopsisStore";
import { sha256Text } from "../core/hash";
import { readBytesIfExists } from "../core/ledgerRead";
import { plotPath, rewriteMarkdownFile, rewritePlotFile } from "../core/plotFile";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { SYNOPSIS_FILE, SYNOPSIS_LABEL } from "../core/synopsisDoc";
import {
  activeMapping,
  ambiguousRenames,
  applyMappingToRecord,
  applyMappingToText,
  buildRenameMapping,
  mappingMayChangeAgain,
  planTextReplacements,
  type RenameMappingEntry,
} from "../core/nameRename";
import type { TypoCheckIssue } from "./checkTypos";
import { askText, cancelItem } from "../views/dialogs";
import { suggestAction, whenNoticePicked } from "../views/notify";
import { logFailure, useLogFile } from "../core/logger";
import { findAction } from "../views/actionList";
import { verifiedState } from "../core/verifiedMemento";

/**
 * 名前の付け替え（設計書6.37.3）。
 *
 * **本文を書き換える経路を新しく作らない。** 表記ゆれ検知（`checkNotation.ts`）と
 * 同じく、置き換えの候補を `TypoCheckIssue` の形にして提案パネルへ渡す。
 * 1件ずつの「適用」＝個別確認変換、「まとめて適用」＝一括変換、
 * 「本文を見る」＝登場箇所へのジャンプで、**3つとも既存の口で足りる**
 * （CLAUDE.md 規則1・2）。
 *
 * 資料側（レコード・プロット・あらすじ・伏線）は、本文の適用が終わってから
 * 別のコマンドで1回にまとめて直す。本文と資料を同時に書き換えると、
 * 本文の適用に失敗した分だけ資料と食い違う。
 */

/** 付け替えの待ちを置く鍵。作品ごとに1つ */
const PENDING_RENAME_PREFIX = "novelai.pendingRename.";

export function pendingRenameKey(workId: string): string {
  return `${PENDING_RENAME_PREFIX}${workId}`;
}

/**
 * 本文へ出した指摘と、まだ当てていない資料の対応表。
 *
 * **本文と資料の間に時間が空く**（作者が提案パネルで1件ずつ確かめる）。
 * その間に対応表を持っておかないと、「資料にも反映」で作者にもう一度
 * 同じ入力をさせることになる。
 */
export interface PendingRename {
  characterId: string;
  oldName: string;
  newName: string;
  newReading: string | null;
  mapping: RenameMappingEntry[];
  /** いつ作ったか。古い待ちが残っていたときに作者へ伝える */
  createdAt: string;
  /**
   * もう直し終えた資料（`RenameRecordsResult.done` の控え）。**もう一度当てると字がまた
   * 変わりうる組（姓と名の入れ替えなど）のときだけ入る。** ほかの組は何度当てても同じなので控えない
   */
  done?: string[];
  /**
   * 書き始めた資料と、書く前の中身の指紋（`done` と同じ組のときだけ）。書いている途中で落ちると、書けたかが
   * 分からない。次の回に、指紋が違えば書けていた、同じなら書けていなかったとみる
   */
  writing?: Array<[key: string, before: string]>;
}

export function loadPendingRename(
  state: vscode.Memento,
  workId: string
): PendingRename | undefined {
  return state.get<PendingRename>(pendingRenameKey(workId));
}

export async function savePendingRename(
  state: vscode.Memento,
  workId: string,
  pending: PendingRename
): Promise<void> {
  await writePendingRename(state, workId, pending);
}

export async function clearPendingRename(
  state: vscode.Memento,
  workId: string
): Promise<void> {
  await writePendingRename(state, workId, undefined);
}

/**
 * 待ちを書く**唯一の口**（設計書5.7.8）。**確かめて書く**——workspaceState も
 * globalState と同じく鍵を1つの塊で持ち、送り返しで消えうる。消えると
 * 「資料にも反映」で作者に同じ入力をもう一度させることになる。
 */
async function writePendingRename(
  state: vscode.Memento,
  workId: string,
  pending: PendingRename | undefined
): Promise<void> {
  await verifiedState(state).update(pendingRenameKey(workId), pending);
}

export interface RenameCharacterOptions {
  /** 点検画面から呼ぶときの対象。省略すると選ばせる */
  characterId?: string;
  /** AIの候補から呼ぶときの新しい名前。入力欄の初期値になる */
  suggestedName?: string;
  /** 同、新しい読み */
  suggestedReading?: string;
}

export interface RenameCharacterResult {
  issues: TypoCheckIssue[];
  pending: PendingRename;
  /** 置き換えが見つかったファイルの数 */
  fileCount: number;
  /** 競合マーカーがあって見なかったファイル */
  conflicted: string[];
}

/**
 * 名前を付け替える指摘を作る（本文はまだ書き換えない）。
 *
 * @returns 取りやめられたら undefined
 */
export async function renameCharacter(
  work: WorkEntry,
  options: RenameCharacterOptions = {}
): Promise<RenameCharacterResult | undefined> {
  const store = new CharacterStore(work);
  const loaded = await store.loadAll();
  if (loaded.characters.length === 0) {
    vscode.window.showWarningMessage(
      "登場人物が登録されていません。先に設定資料を抽出してください。"
    );
    return undefined;
  }

  const character = options.characterId
    ? loaded.characters.find((entry) => entry.id === options.characterId)
    : await pickCharacter(loaded.characters);
  if (!character) return undefined;

  const newName = await askText({
    title: `「${character.name}」を何という名前にしますか`,
    value: options.suggestedName ?? character.name,
    prompt: "本文と資料の両方を、この名前へ付け替える候補を作ります。",
    validateInput: (value) =>
      value.trim() ? undefined : "名前を入れてください。",
  });
  if (newName === undefined) return undefined;
  const nextName = newName.trim();
  if (!nextName || nextName === character.name) {
    vscode.window.showInformationMessage("名前が変わっていません。");
    return undefined;
  }

  const readingInput = await askText({
    title: `「${nextName}」の読み`,
    // カタカナ名なら機械的に作れる。漢字なら空のまま出して作者に委ねる
    value: options.suggestedReading ?? deriveReading(nextName) ?? "",
    prompt: "空のままでも構いません（あとで設定資料パネルから入れられます）。",
  });
  if (readingInput === undefined) return undefined;
  const newReading = readingInput.trim() || null;

  const mapping = await confirmMapping(
    buildRenameMapping(character, nextName, newReading)
  );
  if (!mapping) return undefined;

  if (activeMapping(mapping).length === 0) {
    vscode.window.showInformationMessage(
      "置き換える対応が1つも選ばれていません。左端の四角を押して選んでください。"
    );
    return undefined;
  }

  const scanned = await collectIssues(work, character, mapping);
  if (!scanned) return undefined;

  const pending: PendingRename = {
    characterId: character.id,
    oldName: character.name,
    newName: nextName,
    newReading,
    mapping,
    createdAt: new Date().toISOString(),
  };

  const proceed = await confirmScope(scanned, character.name, nextName, mapping);
  if (!proceed) return undefined;

  return { ...scanned, pending };
}

/** 誰を付け替えるか。登場話数を添えて、取り違えを防ぐ */
async function pickCharacter(
  characters: Character[]
): Promise<Character | undefined> {
  const items = characters.map((character) => ({
    label: character.name,
    description: character.reading ?? "",
    detail: [
      character.summary ?? "",
      character.aliases.length > 0 ? `別名: ${character.aliases.join("、")}` : "",
    ]
      .filter(Boolean)
      .join(" / "),
    character,
  }));

  const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
    title: "名前を付け替える人物",
    placeHolder: "選んでも、まだ何も書き換わりません",
    ignoreFocusOut: true,
  });
  if (!picked || !("character" in picked)) return undefined;
  return picked.character;
}

/**
 * 対応表を作者に確かめてもらう（設計書6.37.3）。
 *
 * **別名は1件ずつ訊く。** 「マル」を「レオ」にするのか、そのまま残すのかは
 * 作者にしか決められない。空のままなら変えない。
 */
async function confirmMapping(
  initial: RenameMappingEntry[]
): Promise<RenameMappingEntry[] | undefined> {
  const filled: RenameMappingEntry[] = [];
  for (const entry of initial) {
    if (entry.kind !== "alias") {
      filled.push(entry);
      continue;
    }
    const answer = await askText({
      title: `別名「${entry.from}」はどうしますか`,
      value: "",
      prompt: "新しい呼び方を入れてください。空のままなら変えません。",
    });
    if (answer === undefined) return undefined;
    const to = answer.trim();
    filled.push({
      ...entry,
      to,
      // 作者が自分で入れたものなので、短くても既定で有効にする
      enabled: Boolean(to),
    });
  }

  const items = filled.map((entry) => ({
    label: entry.to ? `${entry.from} → ${entry.to}` : `${entry.from}（変えない）`,
    description: describeMappingKind(entry),
    detail: describeMappingDetail(entry),
    picked: entry.enabled,
    entry,
  }));

  const picked = await showQuickPickKeepingFocus(items, {
    title: "この対応で付け替えます",
    placeHolder:
      "外すものは四角を押して解除してください（自動では書き換えません）",
    canPickMany: true,
    ignoreFocusOut: true,
  });
  if (!picked) return undefined;

  const chosen = new Set(picked.map((item) => item.entry));
  return filled.map((entry) => ({ ...entry, enabled: chosen.has(entry) }));
}

function describeMappingKind(entry: RenameMappingEntry): string {
  if (entry.kind === "alias") return "別名";
  if (entry.kind === "reading") return "ルビの読み（既定では外しています）";
  if (entry.kind === "part") {
    return entry.from.length <= 2
      ? "姓または名（短いので既定では外しています）"
      : "姓または名";
  }
  return entry.from.length <= 2
    ? "フルネーム（短いので既定では外しています）"
    : "フルネーム";
}

/**
 * 選ぶ前に、何が起きるかを1行で見せる。
 *
 * **読みは何が起きるか分かりにくい。** 選ばないとルビの base だけが変わって
 * `｜源《さなだ》` が残り、選ぶと読みが普通名詞と重なったところまで
 * 書き換わる。どちらも押す前には見えないので、両方を書く。
 */
function describeMappingDetail(entry: RenameMappingEntry): string | undefined {
  if (!entry.to) {
    return "付け替え先が空のため、この呼び方は本文にも資料にも残ります";
  }
  if (entry.kind === "reading") {
    return (
      "ルビの読みも変えます（｜真田《さなだ》→｜源《げん》）。" +
      "選ばないと、ルビの読みだけ旧いままになります"
    );
  }
  return undefined;
}

/** 1話ぶんの置き換えの指摘（提案パネルへ渡す形）。試験がこの形をそのまま通せるよう外へ出してある */
export function renameIssuesOf(
  filePath: string,
  characterId: string,
  text: string,
  mapping: readonly RenameMappingEntry[]
): TypoCheckIssue[] {
  return planTextReplacements(text, mapping).map((item) => ({
    filePath,
    // 無視の記録が本文の編集で消えないよう、内容ハッシュではなく
    // 「どのファイルの誰の付け替えか」で固定する（`checkNotation` と同じ）
    chunkHash: `rename:${path.basename(filePath)}:${characterId}`,
    line: item.line,
    original: item.original,
    target: item.target,
    targetOffset: item.targetOffset,
    lineAtDetection: item.lineAtDetection,
    suggestion: item.suggestion,
    reason: item.reason,
    // 対応表は作者が確かめているので、迷いは無い。もう新しい名前かもしれない所だけは「低」にする
    // ——まとめて適用に入らず、1件ずつ確かめることになる
    confidence: item.unsure ? "low" : "high",
  }));
}

/** 本文を走査して、置き換えの指摘を組み立てる */
async function collectIssues(
  work: WorkEntry,
  character: Character,
  mapping: RenameMappingEntry[]
): Promise<Omit<RenameCharacterResult, "pending"> | undefined> {
  const scan = await scanWork(work, { announce: true });
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return undefined;
  }

  const issues: TypoCheckIssue[] = [];
  const conflicted: string[] = [];
  const files = new Set<string>();

  for (const episode of scan.episodes) {
    const file = await readTextFile(episode.filePath);
    // 競合マーカーのあるファイルはAI処理も置換も通さない（CLAUDE.md 規則1）
    if (file.hasConflictMarkers) {
      conflicted.push(episode.fileName);
      continue;
    }

    // **ファイル全体を走査する。** 見出しやサブタイトルにも名前は出るし、
    // 提案パネルは行番号をファイルの先頭から数えるので、ここを切ると狂う
    const found = renameIssuesOf(episode.filePath, character.id, file.text, mapping);
    if (found.length > 0) files.add(episode.filePath);
    issues.push(...found);
  }

  if (conflicted.length > 0) {
    const proceed = await suggestAction({
      message:
        `どちらの文を残すか決まっていない話が ${conflicted.length} 件あります（${conflicted
          .slice(0, 3)
          .join(", ")}${conflicted.length > 3 ? " ほか" : ""}）。` +
        "これらのファイルは対象から外れます。",
      runLabel: "除外して続行",
      laterLabel: "中止",
      kind: "warning",
      remember: { id: "conflict.skip.nameRename" },
    });
    if (proceed !== "run") return undefined;
  }

  return { issues, fileCount: files.size, conflicted };
}

/** 資料への反映のコマンド。知らせのボタンから呼ぶ */
const APPLY_RENAME_COMMAND = "novelai.applyRenameToRecords";

/**
 * 付け替えの候補を出し終えた知らせ（設計書6.37.3。0.76.7）。
 *
 * 前は「〜を実行してください」と言うだけで、作者はメニューを探し直す
 * 必要があった。**知らせに資料への反映のボタンを付ける。** 押さなければ
 * 何もしない。本文に当たりが無かったときも、資料だけ直す道として同じ
 * ボタンを出す。
 *
 * **返事を待たない**（`completionNoticeNoWait.test.ts`）。待つと、知らせを
 * 閉じるまで「名前を付け替える」の札を持ち続け、同じ操作が断られる。
 * 押すのは本文の適用を済ませてからになるので、知らせは通知センターに
 * 沈んだあとで押されることが多い。
 *
 * **ボタンの名前はメニューの項目から引く**（写すとメニュー名の付け替えで
 * 片方だけ古くなる）。作品は付け替えた作品を指して渡す——引数なしで
 * 呼ぶと、作品が複数あるときに訊き直してしまう。
 */
export function announceRenameProposals(
  work: WorkEntry,
  issueCount: number,
  /** 0件のとき、どの名前が本文に無かったのかを言うため（0.81.4） */
  oldName?: string
): void {
  const label = findAction(APPLY_RENAME_COMMAND)?.label ?? "資料にも反映";
  const notFound = oldName
    ? `本文に「${oldName}」は見つかりませんでした。`
    : "本文に置き換えるところはありませんでした。";
  const message =
    issueCount > 0
      ? `本文の置き換え ${issueCount}件を提案パネルに出しました。` +
        `適用が済んだら「${label}」を押してください。`
      : notFound + `「${label}」で資料だけ直せます。`;
  void vscode.window.showInformationMessage(message, label).then((answer) => {
    if (answer !== label) return;
    void vscode.commands.executeCommand(APPLY_RENAME_COMMAND, { type: "work", work });
  });
}

/** 置き換えを決め終えたときの問いのボタン（作者の判断 2026-11-01） */
const APPLY_TO_RECORDS = "資料に反映する";

/**
 * 提案パネルで、付け替えの本文の置き換えを最後の1件まで決め終えたときの問い
 * （作者の判断 2026-11-01）。
 *
 * 最初の知らせ（`announceRenameProposals`）は「適用が済んだら」と言うが、置き換えを
 * 1件ずつ決めているうちに通知センターへ沈み、資料への反映の入口が見つからなくなる。
 * **詳細メニューには戻さない**（2026-09-24 B10①）。決め終えたその時に訊く。
 *
 * 押したあとは資料への反映のコマンドへ渡す——何をどこまで直すかの確認は
 * そちらが出す（資料を書き換える前の確認を1か所に置く）。**返事を待たない**
 * （提案パネルの操作の途中から呼ばれるので、押されるまでパネルを止めない）。
 */
export function announceRenameSettled(
  work: WorkEntry,
  pending: { oldName: string; newName: string }
): void {
  whenNoticePicked(
    vscode.window.showInformationMessage(
      `「${pending.oldName}」→「${pending.newName}」の本文の置き換えを決め終えました。` +
        "設定資料・プロット・あらすじ・伏線の記録にも反映しますか。",
      APPLY_TO_RECORDS
    ),
    async (answer) => {
      if (answer !== APPLY_TO_RECORDS) return;
      await vscode.commands.executeCommand(APPLY_RENAME_COMMAND, { type: "work", work });
    },
    { label: "人物名変更の資料反映の問い", workFolder: work.folderPath }
  );
}

/**
 * 「N件、Mファイルで見つけました」の確認文（設計書6.37.3）。
 *
 * **ファイル数も、渡された指摘から数える。** 別々に持ち回ると、片方だけが
 * 古くなっても目で数えるまで気づけない（実機で数えていた確認である）。
 */
export function describeRenameScope(
  issues: ReadonlyArray<{ filePath: string }>,
  oldName: string,
  newName: string
): string {
  const files = new Set(issues.map((issue) => issue.filePath));

  return (
    `「${oldName}」→「${newName}」の置き換えを ${issues.length}件、` +
    `${files.size}ファイルで見つけました。`
  );
}

/** 確認の窓の下の文。1件ずつ確かめる所と、並べなかった所を黙らない */
export function describeRenameDetail(
  issues: ReadonlyArray<Pick<TypoCheckIssue, "confidence">>,
  mapping: readonly RenameMappingEntry[]
): string {
  const unsure = issues.filter((issue) => issue.confidence === "low").length;
  return [
    "提案パネルに並べます。ここではまだ本文は書き換わりません。",
    "1件ずつ「適用」するか、「まとめて適用」で一括にできます。",
    ...(unsure > 0
      ? [`確信度「低」の${unsure}件は、すでに新しい名前で書いてある箇所かもしれません。まとめて適用には入らないため、1件ずつ確認してください。`]
      : []),
    ...ambiguousRenames(mapping).map(
      ({ to }) => `「${to}」のあとに助詞・敬称・記号が続く所は、もう新しい名前とみなして並べていません。`
    ),
    "取り消しは Git の「復元」から行えます。",
  ].join("\n");
}

/**
 * 件数と対象ファイル数を見せてから進む（設計書6.37.3）。
 *
 * **取り消し方を必ず添える。** 何十話ぶんを書き換える操作なので、
 * 元へ戻せることが分かっていないと押せない。
 */
export async function confirmScope(
  scanned: Omit<RenameCharacterResult, "pending">,
  oldName: string,
  newName: string,
  mapping: readonly RenameMappingEntry[]
): Promise<boolean> {
  if (scanned.issues.length === 0) {
    // 本文が0件でも資料は直せる。待ちは残したいので、進んだことにする。
    // **ここでは知らせを出さない**（0.81.4）。前はここで「見つかりませんでした…
    // 実行してください」を出し、そのあと `announceRenameProposals` のボタン付きの
    // 知らせも出て、同じことを2回言っていた。資料へ進むボタンが意味を持つのは
    // 後者なので、そちらへまとめる
    return true;
  }

  const answer = await vscode.window.showWarningMessage(
    describeRenameScope(scanned.issues, oldName, newName),
    {
      modal: true,
      detail: describeRenameDetail(scanned.issues, mapping),
    },
    "提案パネルに出す"
  );
  return answer === "提案パネルに出す";
}

/** 資料へ反映した結果。何をどれだけ直したかを報告に使う */
export interface RenameRecordsResult {
  characterUpdated: boolean;
  /** 種別ごとの書き換えた件数 */
  settingsUpdated: number;
  plotUpdated: boolean;
  synopsisDocUpdated: boolean;
  chapterSynopsesUpdated: number;
  foreshadowsUpdated: number;
  /** 直せなかったもの。**黙って飲み込まない** */
  failures: string[];
  /** 直し終えた資料。もう一度当てると字がまた変わりうる組のときだけ持つ（`mappingMayChangeAgain`） */
  done?: Set<string>;
  /** 書き始めた資料と、書く前の中身の指紋（`PendingRename.writing`） */
  writing?: Map<string, string>;
  /** 前の回に直し終えていて、今回は触らなかった資料の数 */
  kept: number;
}

/** 直し終えた資料の控えの鍵。種別を入れる（手で番号を付けた資料どうしが重ならないように） */
const doneKey = (label: string, id = ""): string => JSON.stringify([label, id]);
const PLOT_KEY = doneKey("プロット");
const SYNOPSIS_KEY = doneKey(SYNOPSIS_FILE);
const CHAPTER_SYNOPSES_KEY = doneKey("各話あらすじ");

/**
 * この資料は前の回に直し終えたか。直し終えていれば数えて、触らせない
 *
 * @param before いまの中身
 */
function alreadyDone(result: RenameRecordsResult, key: string, before: string): boolean {
  const started = result.writing?.get(key);
  if (started !== undefined && started !== sha256Text(before)) result.done?.add(key);
  if (!result.done?.has(key)) return false;
  result.kept++;
  return true;
}

/** 待ちを預け直す口。1件書くごとに呼ぶ */
type KeepPending = (pending: PendingRename) => Promise<void>;

/** 1回の反映で持ち回る物 */
interface Keep {
  pending: PendingRename;
  result: RenameRecordsResult;
  save?: KeepPending;
}

/**
 * 1件を書く。**書く前に「これから書く」を預ける**——全部終わってから預けると、途中で落ちて押し直したときに、
 * 直した資料へもう一度当てて元の名前へ戻す（2026-12-25）。何度当ててもよい組では預けない
 */
async function writeOnce<T>(
  keep: Keep,
  items: ReadonlyArray<{ key: string; before: string }>,
  write: () => Promise<T>
): Promise<T> {
  const { pending, result } = keep;
  if (!result.done) return write();
  for (const { key, before } of items) result.writing?.set(key, sha256Text(before));
  await keep.save?.(pendingForRetry(pending, result));
  let answer: T;
  try {
    answer = await write();
  } catch (error) {
    // 書けていないと分かった。残すと、このあと作者が直した資料を「もう書けていた」と読んで飛ばす
    for (const { key } of items) result.writing?.delete(key);
    throw error;
  }
  for (const { key } of items) {
    result.done.add(key);
    result.writing?.delete(key);
  }
  return answer;
}

/**
 * 直せなかった資料が残ったときに、次の回へ持ち越す待ち。
 *
 * 直し終えたものを控えないと、姓と名を入れ替えた回にもう一度押したとき、直した資料が元の名前へ戻る
 */
export function pendingForRetry(pending: PendingRename, result: RenameRecordsResult): PendingRename {
  return result.done ? { ...pending, done: [...result.done], writing: [...(result.writing ?? [])] } : pending;
}

/**
 * 待っている付け替えを、資料の側にも当てる（設計書6.37.3）。
 *
 * **保存は各ストアの既存の口を通す。** 人物は `CharacterStore.saveOrUpdate`
 * （既存ファイルは上書きできないので、退避→新規作成を中で行う）。
 * 能力・場所・組織・世界観・伏線は `SettingsStore.saveAll`（読み込み時の
 * ハッシュと照合してから書く）。`atomicWriteFile` を直に呼ばない
 * （CLAUDE.md 規則2）。
 */
export async function applyRenameToRecords(
  work: WorkEntry,
  pending: PendingRename,
  /** 途中で落ちても押し直せるように、待ちを預け直す口（コマンドが渡す） */
  save?: KeepPending
): Promise<RenameRecordsResult> {
  // **この先の記録は、その作品のログファイルへ残す**（0.43.3 と同じ）。
  // 失敗をまとめる `messageOf` は作品を受け取らないので、入口で向ける
  useLogFile(work.folderPath);
  const result: RenameRecordsResult = {
    characterUpdated: false,
    settingsUpdated: 0,
    plotUpdated: false,
    synopsisDocUpdated: false,
    chapterSynopsesUpdated: 0,
    foreshadowsUpdated: 0,
    failures: [],
    kept: 0,
    ...(mappingMayChangeAgain(pending.mapping) ? { done: new Set(pending.done), writing: new Map(pending.writing) } : {}),
  };

  const keep: Keep = { pending, result, ...(save ? { save } : {}) };
  await applyToCharacters(work, keep);
  await applyToSettings(work, keep);
  await applyToPlot(work, keep);
  await applyToSynopsisDoc(work, keep);
  await applyToChapterSynopses(work, keep);
  await applyToForeshadows(work, keep);

  return result;
}

async function applyToCharacters(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  const { pending, result } = keep;
  const store = new CharacterStore(work);
  let loaded: Awaited<ReturnType<CharacterStore["loadAll"]>>;
  try {
    loaded = await store.loadAll();
  } catch (error) {
    noteUnreadableStore("人物", error, result);
    return;
  }
  noteUnreadableRecords("人物", loaded.errors, result);

  for (const character of loaded.characters) {
    if (alreadyDone(result, doneKey("人物", character.id), JSON.stringify(character))) continue;
    const self = character.id === pending.characterId;
    /*
      本人の名前がもう旧い名前でなければ、前の回に直し終えている（か、作者が別の名前へ変えた）。押し直しは
      読めなかった資料の残りを直すためなので、間に作者が書いた読み・足した別名・変え直した名前へは戻さない
      （2026-12-24。文の中の旧い名前だけを直す）
    */
    const renamed = self && character.name !== pending.oldName;
    const mapped = applyMappingToRecord(character, pending.mapping, {
      // **他人物が持つ「相手の名前」まで直す。** ここを残すと、付け替えた
      // はずの旧名が人物相関図に点線のノードとして現れる（設計書6.38.5）
      applyCharacterLinks: true,
      ...(self && !renamed
        ? {
            newName: pending.newName,
            newReading: pending.newReading,
            // 旧名を別名に残さない（残すと用語ハイライトが拾い続ける）
            dropAliases: [pending.oldName],
          }
        : {}),
    });
    const next = renamed
      ? {
          ...mapped,
          name: character.name,
          reading: character.reading,
          aliases: character.aliases,
          aliasReadings: character.aliasReadings,
        }
      : mapped;
    if (JSON.stringify(next) === JSON.stringify(character)) continue;

    try {
      // **`save()` を直接呼ばない。** 既存ファイルは上書きできないので、
      // 退避→新規作成の呼び分けはストアに任せる
      await writeOnce(keep, [{ key: doneKey("人物", character.id), before: JSON.stringify(character) }], () => store.saveOrUpdate(next));
      if (self) result.characterUpdated = true;
      else result.settingsUpdated++;
    } catch (error) {
      result.failures.push(`人物「${character.name}」：${messageOf(error)}`);
    }
  }
}

async function applyToSettings(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  // **1つずつ型を保ったまま渡す。** 4つを1つの配列にまとめると、
  // `saveAll` の引数が4つの型の交わりになって受け取れなくなる
  await applyToStore("能力", createAbilityStore(work), keep);
  await applyToStore("場所", createLocationStore(work), keep);
  await applyToStore("組織", createOrganizationStore(work), keep);
  await applyToStore("世界観", createWorldStore(work), keep);
}

/**
 * 読めなかった資料を「直せなかったもの」に数える（2026-12-24）。
 *
 * **数えないと「旧い名前は残っていません」と言い、対応表まで消す**——読めるようになっても
 * 残りを直す道が無い。理由の生の文はログへ（画面には場所だけを出す）。
 */
function noteUnreadableRecords(
  label: string,
  errors: readonly RecordLoadError[],
  result: RenameRecordsResult
): void {
  for (const entry of errors) {
    logFailure("名前の付け替え（資料を読めなかった）", { ファイル: entry.file, 内容: entry.message });
    result.failures.push(
      `${label}「${path.basename(entry.file)}」（${entry.duplicate ? "番号がほかと重なっています" : "読み込めません"}）`
    );
  }
}

/** フォルダーごと読めなかったとき。残りの種別は続ける */
function noteUnreadableStore(label: string, error: unknown, result: RenameRecordsResult): void {
  messageOf(error);
  result.failures.push(`${label}の資料ぜんぶ（フォルダーを読み込めません）`);
}

/** 1つの設定資料ストアへ当てる。書き換えのあったレコードだけを保存する */
async function applyToStore<T extends StorableRecord>(
  label: string,
  store: SettingsStore<T>,
  keep: Keep
): Promise<void> {
  const { result } = keep;
  let loaded: Awaited<ReturnType<typeof store.loadAll>>;
  try {
    loaded = await store.loadAll();
  } catch (error) {
    noteUnreadableStore(label, error, result);
    return;
  }
  noteUnreadableRecords(label, loaded.errors, result);
  try {
    await saveRenamed(label, store, loaded.records, keep, (count) => (result.settingsUpdated += count));
  } catch (error) {
    result.failures.push(`${label}の資料：${messageOf(error)}`);
  }
}

/** 読めた資料へ当て、変わったものだけを保存する */
async function saveRenamed<T extends StorableRecord>(
  label: string,
  store: SettingsStore<T>,
  records: readonly T[],
  keep: Keep,
  count: (saved: number) => void
): Promise<void> {
  const { pending, result } = keep;
  const changed = records
    .filter((record) => !alreadyDone(result, doneKey(label, record.id), JSON.stringify(record)))
    .map((record) => ({ record, next: applyMappingToRecord(record, pending.mapping) }))
    .filter((pair) => JSON.stringify(pair.next) !== JSON.stringify(pair.record));
  if (changed.length === 0) return;
  // 直し終えたものを控える組では1件ずつ書く。まとめて書いて途中で止まると、どこまで書けたかが分からない
  for (const group of result.done ? changed.map((pair) => [pair]) : [changed]) {
    const items = group.map(({ record }) => ({ key: doneKey(label, record.id), before: JSON.stringify(record) }));
    await writeOnce(keep, items, () => store.saveAll(group.map(({ next }) => next)));
    count(group.length);
  }
}

/** 文のファイルの、いまの中身（無ければ空） */
async function textBefore(target: string): Promise<string> {
  return new TextDecoder().decode((await readBytesIfExists(target)) ?? new Uint8Array());
}

async function applyToPlot(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  const { pending, result } = keep;
  try {
    const target = await plotPath(work);
    const before = await textBefore(target);
    if (alreadyDone(result, PLOT_KEY, before)) return;
    // **開いていれば文書へ当てて保存する**（`rewritePlotFile`。ディスクを消して作り直すと、
    // 開いたままのエディターで Ctrl+S が「ファイルのほうが新しい」で断られた。0.107.8）。
    // 無いプロットは作らない（空の中身から作るものは無い）
    const rewrite = (): Promise<boolean> =>
      rewritePlotFile(target, (current) => (current ? applyMappingToText(current, pending.mapping) : current));
    if (await writeOnce(keep, [{ key: PLOT_KEY, before }], rewrite)) result.plotUpdated = true;
  } catch (error) {
    result.failures.push(`プロット：${messageOf(error)}`);
  }
}

/**
 * 紹介文・あらすじの読み物（`設定/synopsis.md`）を直す。
 *
 * **書き込みは plot.md と同じ口**（`rewriteMarkdownFile`）。読み込み時のハッシュを照合し、
 * 開いていれば文書へ当てて保存し、未保存の変更があれば止める（失敗として返す）。
 * それまでの `writePlotText` は照合も未保存の確かめもせず「退避 → 消して作り直す」で書いたので、
 * 開いたまま書きかけていれば巻き込むか、Ctrl+S が「ファイルのほうが新しい」で断られた。
 */
async function applyToSynopsisDoc(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  const { pending, result } = keep;
  try {
    const config = await readWorkConfig(work);
    const target = path.join(workPaths(work, config).settings, SYNOPSIS_FILE);
    const before = await textBefore(target);
    if (alreadyDone(result, SYNOPSIS_KEY, before)) return;
    // まだ作られていなければ作らない（空の中身からは空を返す）
    const rewrite = (): Promise<boolean> =>
      rewriteMarkdownFile(
        target,
        (current) => (current ? applyMappingToText(current, pending.mapping) : current),
        SYNOPSIS_LABEL
      );
    if (await writeOnce(keep, [{ key: SYNOPSIS_KEY, before }], rewrite)) result.synopsisDocUpdated = true;
  } catch (error) {
    result.failures.push(`${SYNOPSIS_FILE}：${messageOf(error)}`);
  }
}

async function applyToChapterSynopses(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  const { pending, result } = keep;
  try {
    const store = new SynopsisStore(work);
    const set = await store.load();
    if (set.episodes.length === 0) return;
    const before = JSON.stringify(set.episodes);
    if (alreadyDone(result, CHAPTER_SYNOPSES_KEY, before)) return;

    let changed = 0;
    const episodes = set.episodes.map((episode) => {
      const next = applyMappingToRecord(episode, pending.mapping);
      if (JSON.stringify(next) !== JSON.stringify(episode)) changed++;
      return next;
    });
    if (changed === 0) return;

    await writeOnce(keep, [{ key: CHAPTER_SYNOPSES_KEY, before }], () => store.save({ ...set, episodes }));
    result.chapterSynopsesUpdated = changed;
  } catch (error) {
    result.failures.push(`各話あらすじ：${messageOf(error)}`);
  }
}

/**
 * 伏線台帳を直す。
 *
 * **引用（`plantedQuote`・`resolvedQuote`）も直す。** 本文と逐語で一致して
 * いなければ、回収の照合が当たらなくなる（設計書6.35.1）。
 */
async function applyToForeshadows(
  work: WorkEntry,
  keep: Keep
): Promise<void> {
  const { result } = keep;
  try {
    const store = createForeshadowStore(work);
    const loaded = await store.loadAll();
    noteUnreadableRecords("伏線", loaded.errors, result);
    await saveRenamed("伏線", store, loaded.records, keep, (count) => (result.foreshadowsUpdated += count));
  } catch (error) {
    result.failures.push(`伏線の記録：${messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  logFailure("名前の付け替え（資料）", { 内容: message });
  return message;
}

/**
 * 何をどれだけ直したかを、作者の言葉で伝える。
 *
 * **0件のときこそ理由が要る**（`describeNotationResult` と同じ考え方）。
 */
export function describeRenameRecordsResult(
  pending: PendingRename,
  result: RenameRecordsResult
): string {
  const parts: string[] = [];
  if (result.characterUpdated) {
    parts.push(`人物「${pending.oldName}」を「${pending.newName}」にしました`);
  }
  if (result.settingsUpdated > 0) {
    parts.push(`他の資料 ${result.settingsUpdated}件`);
  }
  if (result.plotUpdated) parts.push("プロット");
  if (result.synopsisDocUpdated) parts.push("紹介文・あらすじ");
  if (result.chapterSynopsesUpdated > 0) {
    parts.push(`各話あらすじ ${result.chapterSynopsesUpdated}件`);
  }
  if (result.foreshadowsUpdated > 0) {
    parts.push(`伏線 ${result.foreshadowsUpdated}件`);
  }

  // 残した所を黙らない。「旧い名前は残っていません」と言い切ると、作者は見直さない
  const left =
    (result.kept > 0 ? `前の回に直した${result.kept}件はそのままです。` : "") +
    ambiguousRenames(pending.mapping)
      .map(
        ({ from, to }) =>
          `「${to}」と書いてあった所は、新しい名前とみなして変えていません（「${from}」に「${to.slice(from.length, from.length + 1)}」が付いた所があれば、手で直してください）。`
      )
      .join("");
  if (result.failures.length === 0) {
    if (parts.length > 0) return `資料を直しました：${parts.join(" / ")}。${left}`;
    return left === ""
      ? "直すところがありませんでした（資料に旧い名前は残っていません）。"
      : `直すところがありませんでした。${left}`;
  }
  // **済んでいないことを先に言う。** 作者は最初の1文で成否を読む
  return (
    `名前の変更が完了していない資料が${result.failures.length}件あります：${result.failures.join(" / ")}。` +
    (parts.length > 0 ? `直した分：${parts.join(" / ")}。` : "") +
    left
  );
}

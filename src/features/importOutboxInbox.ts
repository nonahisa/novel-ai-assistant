import * as vscode from "vscode";
import * as path from "../core/paths";
import { SAVE_AND_SYNC_COMMAND, saveAndSyncLabel } from "../core/syncEntryNames";
import { reviewLockEditorLogin } from "./manuscriptReviewLock";
import type { WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import { UNREADABLE_FOLDER_NEXT, unreadableFolderStop } from "../core/unreadableFolders";
import { isNotFound } from "../core/fileRead";
import { atomicWriteFile } from "../core/atomicWrite";
import { readBytesIfExists, readLedgerBytes } from "../core/ledgerRead";
import { UTF8_CONVERT_HINT, UTF8_CONVERT_WHERE, asSentence } from "../core/utf8ConvertHint";
import {
  hasUnsavedChanges,
  writeTextFilePreservingFormat,
  type WriteTextFailureReason,
} from "../core/textFile";
import {
  importOutboxRecords,
  jsonLinesAddition,
  outboxRecordKey,
  type OutboxImportIo,
  type OutboxImportOutcome,
  type OutboxRecord,
} from "../core/outboxImport";
import {
  OUTBOX_INBOX_DIR,
  OUTBOX_INBOX_DONE,
  buildInboxResult,
  inboxResultName,
  type OutboxInboxResultFile,
  describeInboxImport,
  doneNameFor,
  parseInboxFile,
  pendingInboxNames,
} from "../core/outboxInbox";
import { logFailure, logLine, logStep, showLog, useLogFile } from "../core/logger";
import { findingsRetentionDays } from "./findingStore";
import { sessionLineEdits } from "../core/lineEditJournal";

/**
 * ［原稿箱取込］（設計書6.115「GitHub 経由」。作者の裁定 2026-10-04
 * 「取り込みボタンが欲しいです」）。
 *
 * 出先のページが GitHub の作品のリポジトリへ置いた受け取り箱
 * （`.aiwriter/inbox/*.json`）を読み、MCP の `outbox.import` と**同じ決まり**
 * （`core/outboxImport.ts`）で作品へ入れる。済んだ箱は `inbox/done/` へ移し、
 * 次の同期で GitHub へ送られる（`git add -A` が移動を記録する）。
 *
 * - **箱の中身はすべて持ち主の判断として扱う。** GitHub に書けるのは書く権限のある人
 *   だけで、編集部とは共有しない裁定（2026-10-03）
 * - 本文の書き戻しは `writeTextFilePreservingFormat`（実装ルール1。読み込み時のハッシュ照合・
 *   文字コードと改行の保持・回復先への退避）
 * - **壊れた箱は直さずに残す**（実装ルール2）。理由を知らせる
 * - 自動では取り込まない。同期で箱が届いたら知らせるだけで、押すのは作者
 */

/** 取り込みの結果（試験と、知らせの組み立てに使う） */
export interface InboxImportReport {
  /** 読んだ箱の名前 */
  boxes: string[];
  /** 読めなかった箱と理由（受け取り箱に残した）。`held`＝形が違うのではなく、いま読めなかっただけ */
  broken: Array<{ name: string; reason: string; held?: true }>;
  outcome: OutboxImportOutcome;
  /** `done/` へ移せなかった箱と理由 */
  unmoved: Array<{ name: string; reason: string }>;
  /**
   * パソコンの話を一時的に読み書きできず、受け取り箱に残した箱と理由（2026-12-24）。
   * 中の記録のうち入ったものは、次の取り込みで「入れ済み」になる（2度は入らない）
   */
  kept: Array<{ name: string; reason: string }>;
}

function inboxDir(work: WorkEntry): string {
  return path.join(work.folderPath, ...OUTBOX_INBOX_DIR.split("/"));
}

/** 取り込みを始める前に止めた。文は作者に見せられる形（済んでいないことから書いてある） */
class InboxStoppedError extends Error {}

/** 受け取り箱の中の、取り込み待ちの箱の名前。箱が無ければ空。**読めなければ投げる**（「無い」と言わないため） */
export async function listPendingInbox(work: WorkEntry): Promise<string[]> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(inboxDir(work)));
  } catch (error) {
    if (isNotFound(error)) return [];
    useLogFile(work.folderPath);
    logFailure("原稿箱の一覧を読めなかった", {
      作品: work.title,
      詳細: error instanceof Error ? error.message : String(error),
    });
    throw new InboxStoppedError(
      `取り込んでいません。「${work.title}」の原稿箱を読めず、届いているものがあるかどうかは分かりません。${UNREADABLE_FOLDER_NEXT}`
    );
  }
  return pendingInboxNames(
    entries.filter(([, type]) => type === vscode.FileType.File).map(([name]) => name)
  );
}

/**
 * 届いている記録の数（同期のあとの知らせに使う）。読めない箱は数えない。一覧を読めなければ 0
 * ——作者が押した操作ではないので知らせない（理由はログに残る。［原稿箱取込］を押せば言う）
 */
export async function countPendingInboxRecords(work: WorkEntry): Promise<number> {
  let total = 0;
  for (const name of await listPendingInbox(work).catch(() => [])) {
    try {
      const bytes = await vscode.workspace.fs.readFile(path.toUri(path.join(inboxDir(work), name)));
      const parsed = parseInboxFile(new TextDecoder().decode(bytes));
      if (parsed.ok) total += parsed.records.length;
    } catch {
      // 読めない箱は数えない（取り込みのときに理由を出す）
    }
  }
  return total;
}

/** 書き戻しの失敗を、作者に読める理由へ */
function describeWriteFailure(reason: WriteTextFailureReason, detail?: string): string {
  switch (reason) {
    case "modified_externally":
      return "パソコンの本文が変わっています（読んだあとに書き換えられました）。";
    case "unsaved_changes":
      return "VS Code で開いたまま保存していない変更があります。保存してから取り込み直してください。";
    case "conflict_markers":
      return "Gitの競合マーカーが残っているため、書きませんでした。先に解消してください。";
    case "encoding_error":
      // 文字コード変換の案内を添える（作者の指示 2026-11-09）
      return `この文字コード（Shift_JIS）で表せない文字が含まれているため、書きませんでした。${asSentence(detail)}${UTF8_CONVERT_HINT}${UTF8_CONVERT_WHERE}`;
    case "path_conflict":
      return `書き込めませんでした。${detail ?? ""}`.trim();
    case "editor_locked":
      return detail ?? "編集者が校閲中の話のため、書きませんでした。";
  }
}

/**
 * VS Code の読み書きで組んだ取り込みの口（`OutboxImportIo`）。
 * 本文の一覧は作品一覧と同じ走査（`scanWork`）から取る
 */
export function vscodeOutboxIo(work: WorkEntry): OutboxImportIo {
  const at = (relative: string) => path.join(work.folderPath, ...relative.split("/"));
  return {
    async readText(relative) {
      // 在るのに読めなければ投げて、本文に触る前に取り込みを止める。「無い」と読むと、入れ済みの記録をもう一度
      // 本文へ入れ、指摘への判断を「指摘が無い」と断って箱ごと片づける
      const bytes = await readLedgerBytes(at(relative));
      return bytes.byteLength > 0 ? new TextDecoder().decode(bytes) : undefined;
    },
    async listBodyFiles() {
      const scan = await scanWork(work);
      // 読めないフォルダーの話を「本文のファイルではありません」と断ると、箱ごと片づけられて
      // 出先で書いた本文が消える。投げて、本文にも箱にも触る前に止める（設計書5.4.1）
      const blocked = unreadableFolderStop("取り込んでいません", work, scan);
      if (blocked) throw new InboxStoppedError(blocked);
      return scan.episodes.map((episode) =>
        path.relative(work.folderPath, episode.filePath).split("\\").join("/")
      );
    },
    async readBytes(relative) {
      // ほかのアプリが一瞬つかんでいるだけなら、少し待って読み直す
      const bytes = await readBytesIfExists(at(relative));
      if (!bytes) throw new Error("ファイルが見つかりません");
      return bytes;
    },
    async writeBody(relative, newText, original) {
      const written = await writeTextFilePreservingFormat(at(relative), newText, original, original.hash);
      if (written.ok) return { ok: true };
      return {
        ok: false,
        changed: written.reason === "modified_externally",
        // 掴まれている・空きが足りない・打ちかけがある。中身を見て断ったのではないので、箱を残す
        temporary: written.reason === "path_conflict" || written.reason === "unsaved_changes",
        reason: describeWriteFailure(written.reason, written.detail),
      };
    },
    async appendJsonLines(relative, values) {
      if (values.length === 0) return;
      const target = at(relative);
      await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
      const uri = path.toUri(target);
      const existing = await readLedgerBytes(target);
      // 追記だけ（`FindingStore` と同じ形。前の行は書き換えない）
      const added = new TextEncoder().encode(jsonLinesAddition(existing, values));
      const merged = new Uint8Array(existing.byteLength + added.byteLength);
      merged.set(existing, 0);
      merged.set(added, existing.byteLength);
      await vscode.workspace.fs.writeFile(uri, merged);
    },
  };
}

/**
 * 受け取り箱を読んで取り込み、済んだ箱を `done/` へ移す（画面の知らせは出さない）。
 *
 * **全部の箱の記録を1回にまとめて渡す**——メモを先・採否をあとに入れる、同じ指摘は
 * いちばん新しい1件だけ、の決まりを箱をまたいで効かせるため。
 */
export async function runInboxImport(
  work: WorkEntry,
  options: { io?: OutboxImportIo; retentionDays?: number; now?: Date } = {}
): Promise<InboxImportReport> {
  const names = await listPendingInbox(work);
  const broken: InboxImportReport["broken"] = [];
  const readable: string[] = [];
  const records: OutboxRecord[] = [];
  /** 箱ごとの記録（結果のファイルを箱ごとに組むため） */
  const boxRecords = new Map<string, OutboxRecord[]>();
  for (const name of names) {
    let text: string;
    try {
      text = new TextDecoder().decode(
        await vscode.workspace.fs.readFile(path.toUri(path.join(inboxDir(work), name)))
      );
    } catch (error) {
      broken.push({
        name,
        reason: `読めませんでした（${error instanceof Error ? error.message : String(error)}）`,
        held: true,
      });
      continue;
    }
    const parsed = parseInboxFile(text);
    if (!parsed.ok) {
      broken.push({ name, reason: parsed.reason });
      continue;
    }
    readable.push(name);
    records.push(...parsed.records);
    boxRecords.set(name, parsed.records);
  }

  // 記録が1つも無ければ、本文の走査も置き場の読みもしない（空の箱は移すだけ）
  const outcome: OutboxImportOutcome =
    records.length === 0
      ? { results: [], importedCount: 0, alreadyCount: 0, refusedCount: 0 }
      : await importOutboxRecords(options.io ?? vscodeOutboxIo(work), {
          // 受け取り箱の中身は、すべて持ち主の判断（6.115）
          isOwner: () => true,
          records,
          // 校閲中の理由は GitHub の名前で出す（鍵の holder の git の名前は出さない）
          editorLogin: await reviewLockEditorLogin(work),
          retentionDays: options.retentionDays,
          now: options.now,
          // 取り込みで当てた分も、このあと校正・メモパネルが同じ行の残りを写し直せるように（6.96.5）
          lineEdits: {
            journal: sessionLineEdits,
            fileOf: (relative) => path.join(work.folderPath, relative),
          },
        });

  /*
    **一時的に読み書きできなかった話の記録を含む箱は、片づけない。** `done/` へ移すと、出先で書いた
    文が、原稿にも受け取り箱にも無い所へ行く。結果のファイルも、全部が決まってから置く
  */
  const waiting = new Map(
    outcome.results.filter((item) => item.retry).map((item) => [outboxRecordKey(item), item.reason])
  );
  const kept: InboxImportReport["kept"] = [];
  for (const name of readable) {
    const reasons = (boxRecords.get(name) ?? []).flatMap((record) => waiting.get(outboxRecordKey(record)) ?? []);
    if (reasons.length > 0) kept.push({ name, reason: [...new Set(reasons)].join(" ") });
  }
  const unmoved = await moveToDone(
    work,
    readable
      .filter((name) => !kept.some((box) => box.name === name))
      .map((name) => ({
        name,
        result: buildInboxResult(name, boxRecords.get(name) ?? [], outcome.results, options.now ?? new Date()),
      }))
  );
  return { boxes: readable, broken, outcome, unmoved, kept };
}

/**
 * 読めた箱を `inbox/done/` へ移し、隣に結果のファイル（`<箱の名前>.result.json`）を置く。
 * まだ入れていない記録のある箱（`kept`）は、ここへ渡さない。
 * **移し先に同じ名前があれば別の名前にする**（既存のファイルを上書きしない）。
 * 移せなくても取り込みは済んでいる——次に押したときは「入れ済み」で返るだけなので、
 * 理由を知らせて残す（結果のファイルは、移せた箱にだけ置く）
 *
 * 結果のファイルはページへ「断った理由」を返すためのもの（リーダーの裁定 2026-10-04）。
 * 次の同期で GitHub へ届き、ページが読んで、入らなかった記録を決め直せるようにする
 */
async function moveToDone(
  work: WorkEntry,
  boxes: ReadonlyArray<{ name: string; result: OutboxInboxResultFile }>
): Promise<Array<{ name: string; reason: string }>> {
  const unmoved: Array<{ name: string; reason: string }> = [];
  if (boxes.length === 0) return unmoved;
  const doneDir = path.join(inboxDir(work), OUTBOX_INBOX_DONE);
  try {
    await vscode.workspace.fs.createDirectory(path.toUri(doneDir));
  } catch (error) {
    // **取り込みはもう済んでいる。** ここで投げると「取り込めませんでした」と言ってしまう
    const reason = error instanceof Error ? error.message : String(error);
    return boxes.map(({ name }) => ({ name, reason }));
  }
  const taken = new Set<string>();
  try {
    for (const [name] of await vscode.workspace.fs.readDirectory(path.toUri(doneDir))) taken.add(name);
  } catch {
    // 空なら何も無い
  }
  for (const { name, result } of boxes) {
    const target = doneNameFor(name, taken);
    try {
      await vscode.workspace.fs.rename(
        path.toUri(path.join(inboxDir(work), name)),
        path.toUri(path.join(doneDir, target)),
        { overwrite: false }
      );
      taken.add(target);
    } catch (error) {
      unmoved.push({ name, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    // ページは「送った箱の名前 + .result.json」を読む。同じ名前があれば上書きせず別の名前に
    // （そのときページは結果を見つけられず、今までどおり「取り込み済み」と出すだけ）
    const resultName = doneNameFor(inboxResultName(name), taken);
    try {
      await atomicWriteFile(
        path.join(doneDir, resultName),
        new TextEncoder().encode(`${JSON.stringify(result, null, 2)}\n`),
        { mode: "create" }
      );
      taken.add(resultName);
    } catch (error) {
      logFailure("原稿箱の結果のファイルを置けなかった", {
        作品: work.title,
        箱: name,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return unmoved;
}

/**
 * 開いたまま保存していない話があるか。あれば、取り込みの前に作者に保存してもらう
 * （`writeTextFilePreservingFormat` は書きかけを壊さないよう断るが、断ったまま箱を
 * `done/` へ移すと、作者が保存したあとに入れ直せない）
 */
function dirtyBodyDocuments(work: WorkEntry): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter(
    (document) =>
      path.isPathInside(work.folderPath, path.fromUri(document.uri)) &&
      hasUnsavedChanges(path.fromUri(document.uri))
  );
}

/**
 * 取り込む前に GitHub から受け取った結果（作者の判断 2026-11-01）。
 *
 * - `received`：受け取った（取りに行ったうえで、受け取るものが無かったときも含む）
 * - `skipped`：受け取らなかった（GitHub と同期していない作品・ブラウザ版・分かれている・
 *   書きかけと食い違った）。理由を1文で持つ（受け取りの口〈`gitSync.receive`〉は知らせを
 *   出さないので、ここで1つに言う。2026-11-01）
 * - `failed`：取りに行ったが受け取れなかった（つながらない・早送りに失敗した）。**理由は
 *   当てない**（実装ルール5）。git の文は受け取りの口がログへだけ残し、知らせには
 *   `describeReceiveNote` の決まった1文を足す（2026-11-02。以前は `skipped` に畳まれて
 *   この1文が出なかった）
 */
export type InboxReceiveOutcome =
  | { kind: "received" }
  | {
      kind: "skipped";
      reason: string;
      /** 続けて押す所。あれば知らせに［保存・同期］のボタンを付ける（理由の文だけで行き止まりにしない） */
      next?: "saveAndSync";
    }
  | { kind: "failed" };

export interface ImportOutboxInboxDeps {
  /**
   * 取り込む前に GitHub から受け取る。**拡張機能の入口が渡す**（`extension.ts`）。
   *
   * ここで同期の係を直に読み込まないのは、同期が Node（git）を使うので
   * ブラウザ版の束へ持ち込めないため（実装ルール7）と、受け取りの手順を
   * 同期の係の1か所に置いたままにするため。渡さなければ受け取らない（以前の動き）
   */
  receive?: (work: WorkEntry) => Promise<InboxReceiveOutcome>;
}

/** 受け取りの結果を、知らせに添える1文にする（受け取れたときは何も足さない） */
function describeReceiveNote(outcome: InboxReceiveOutcome | undefined, imported: boolean): string {
  if (!outcome || outcome.kind === "received") return "";
  if (outcome.kind === "skipped") return outcome.reason;
  return imported
    ? "GitHub からは受け取れなかったため、手元に届いていた分だけを取り込みました。"
    : "GitHub からは受け取れなかったため、手元に届いている分だけを見ました。";
}

/** 受け取らなかったときのボタンが押されたら、「保存・同期」を開く */
function runReceiveNext(picked: string | undefined): void {
  if (picked === saveAndSyncLabel()) void vscode.commands.executeCommand(SAVE_AND_SYNC_COMMAND);
}

/** 受け取らなかったときに、続けて押す所のボタン（無ければ空） */
function receiveNextButtons(outcome: InboxReceiveOutcome | undefined): string[] {
  return outcome?.kind === "skipped" && outcome.next === "saveAndSync" ? [saveAndSyncLabel()] : [];
}

/** ［原稿箱取込］の本体（詳細メニュー・コマンドパレット・同期のあとの知らせから） */
export async function importOutboxInbox(
  work: WorkEntry,
  deps: ImportOutboxInboxDeps = {}
): Promise<void> {
  /*
    **先に GitHub から受け取る**（作者の判断 2026-11-01）。以前は届いた箱を読むだけで、
    同期していないと「GitHub と同期すると届きます」で終わり、作者は同期を探しに
    行ってからもう一度押していた。**受け取れなくても止めない**——手元に届いている
    箱は、受け取りの成否と関係なく取り込める
  */
  let received: InboxReceiveOutcome | undefined;
  if (deps.receive) {
    try {
      received = await deps.receive(work);
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("原稿箱の前の GitHub からの受け取りに失敗", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
      received = { kind: "failed" };
    }
  }

  let names: string[];
  try {
    names = await listPendingInbox(work);
  } catch (error) {
    void vscode.window.showWarningMessage(error instanceof Error ? error.message : String(error));
    return;
  }
  if (names.length === 0) {
    const note = describeReceiveNote(received, false);
    const shown = vscode.window.showInformationMessage(
      `「${work.title}」の原稿箱に、取り込み待ちのものはありません。` +
        (received?.kind === "received"
          ? // 受け取ったあとなので「同期すると届きます」は言わない（もう同期した）
            "GitHub の最新も受け取りました。出先のページで［パソコンへ送る］を押してから、もう一度押してください。"
          : note ||
            // 同期の入口は「保存・同期」1つ（作者の判断 2026-11-01）
            `出先のページで［パソコンへ送る］を押したあと、「${saveAndSyncLabel()}」を押すと届きます。`),
      ...receiveNextButtons(received)
    );
    void Promise.resolve(shown).then(runReceiveNext);
    return;
  }

  const dirty = dirtyBodyDocuments(work);
  if (dirty.length > 0) {
    const SAVE = "保存して取り込む";
    const answer = await vscode.window.showWarningMessage(
      `「${work.title}」に、保存していない変更があります（${dirty.length}件）。` +
        "取り込みは本文を書き換えるので、先に保存します。",
      { modal: true },
      SAVE
    );
    if (answer !== SAVE) return;
    for (const document of dirty) {
      if (!(await document.save())) {
        vscode.window.showWarningMessage("保存できなかった話があるため、取り込みを止めました。");
        return;
      }
    }
  }

  useLogFile(work.folderPath);
  let report: InboxImportReport;
  try {
    report = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "原稿箱を取り込んでいます…" },
      () => runInboxImport(work, { retentionDays: findingsRetentionDays() })
    );
  } catch (error) {
    logFailure("原稿箱の取り込みに失敗", {
      作品: work.title,
      詳細: error instanceof Error ? error.message : String(error),
    });
    const action = await vscode.window.showErrorMessage(
      // 始める前に止めた回は、わけと次の手をそのまま出す（ほかの失敗は英語の生の文なのでログだけ）
      error instanceof InboxStoppedError
        ? error.message
        : `「${work.title}」の原稿箱を取り込めませんでした。`,
      "ログを表示"
    );
    if (action === "ログを表示") showLog();
    return;
  }

  logInboxReport(work, report);
  const summary = describeInboxImport(
    report.outcome,
    report.broken.filter((box) => !box.held).length,
    report.outcome.results.filter((item) => item.retry).length,
    report.broken.filter((box) => box.held).length
  );
  const trouble =
    report.outcome.refusedCount > 0 || report.broken.length > 0 || report.unmoved.length > 0;
  const tail =
    (report.outcome.importedCount > 0 ? "提案パネル・校正メモパネルは、開き直すと反映されます。" : "") +
    describeReceiveNote(received, true);
  const next = receiveNextButtons(received);
  const shown = trouble
    ? vscode.window.showWarningMessage(`「${work.title}」：${summary}${tail}`, "理由を見る", ...next)
    : vscode.window.showInformationMessage(`「${work.title}」：${summary}${tail}`, ...next);
  // 押されるのを待たない（取り込みはもう終わっている）
  void Promise.resolve(shown).then((picked) => {
    if (picked === "理由を見る") showLog();
    else runReceiveNext(picked);
  });
}

/** 操作ログ（作品の `logs/`）に、1件ごとの結果を残す */
function logInboxReport(work: WorkEntry, report: InboxImportReport): void {
  logStep(
    `原稿箱の取り込み（${work.title}）：箱 ${report.boxes.length}つ／` +
      `入れた ${report.outcome.importedCount}件・入れ済み ${report.outcome.alreadyCount}件・` +
      `断った ${report.outcome.refusedCount}件`
  );
  for (const item of report.outcome.results) {
    if (item.retry) logLine(`  まだ入れていない（受け取り箱に残した）：${item.id}　${item.reason}`);
    else if (item.status === "refused") logLine(`  断った：${item.id}　${item.reason}`);
    else if (item.status === "imported") logLine(`  入れた：${item.id}　${item.reason}`);
  }
  for (const box of report.broken) {
    logFailure("原稿箱の箱を読めなかった（受け取り箱に残した）", { 作品: work.title, 箱: box.name, 理由: box.reason });
  }
  for (const box of report.unmoved) {
    logFailure("原稿箱の箱を done へ移せなかった", { 作品: work.title, 箱: box.name, 理由: box.reason });
  }
}

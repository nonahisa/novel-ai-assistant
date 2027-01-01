import { mentionsAutoWrittenPath } from "./autoWrittenPaths";
import { DRIVE_UPLOAD_LIMIT, describeDriveUploadLimit, driveNextAction, type DriveApiError, type DriveClient } from "./driveApi";
import { findTooLargeForDrive } from "./driveDestination";
import { isSendableSyncPath } from "./driveSyncPlan";
import {
  receiveFromDrive,
  sendToDrive,
  type DriveNotSent,
  type DriveReceiveResult,
  type DriveSyncLayout,
  type LocalWorkFiles,
  type LocalWorkWriter,
} from "./driveSyncEngine";
import type { DriveSyncRecord } from "./driveSyncRecord";
import { POSTINGS_MERGED } from "./postingLedgerMerge";

/**
 * 送り先が Google ドライブの作品の［保存・同期］1回（設計書5.10.5・5.10.9。段階3）。
 * 中身は「送る → 受け取る」。`vscode`・`node:` を読まない（`driveWorkSync.test.ts`）。
 *
 * - 送れる大きさを超えるファイルは、それだけを外して送り、名前を知らせる（`sendToDrive`。黙って外さない）
 * - 送りが止まったら受け取らない（ネットが切れた・鍵が切れた等は受け取りでも同じ）
 * - 控え（`record`）は送れたら送りの控え、受け取ったら受け取りの控え。**呼び手が保存する**
 *   （受け取りが途中で止まっても、そこまでの控えを保存する）
 * - 自動の受け取り（VS Code を開いたとき）は `receiveOnly`
 */
export type DriveWorkSyncResult =
  | { kind: "send_failed"; error: DriveApiError }
  | { kind: "own_manifest_unreadable"; reason: string }
  /** 競合マーカーの入ったファイルがある。何も送っていない（受け取りもしていない） */
  | { kind: "conflict_markers"; paths: string[] }
  | {
      kind: "done";
      /** 送った道（送らなかったときは空） */
      uploaded: string[];
      /** 大きすぎて外した道（送っていない） */
      tooLarge: string[];
      /** 送ろうとして送れなかった大きいファイル */
      notSent: DriveNotSent[];
      receive: DriveReceiveResult;
      /** いちばん新しい控え（保存する） */
      record: DriveSyncRecord;
      /** 送れて控えが進んだか（受け取りが失敗しても、送りの控えは保存する） */
      recordChanged: boolean;
      /** 投稿の記録を話の並びに合わせ終えていないので、送っていない */
      held?: true;
    };

export async function runDriveWorkSync(input: {
  client: DriveClient;
  layout: DriveSyncLayout;
  local: LocalWorkFiles;
  writer: LocalWorkWriter;
  record: DriveSyncRecord;
  ignoredPaths: readonly string[];
  now: Date;
  /** 手元のファイルの大きさ（道 → バイト）。送る前の確かめに使う */
  sizes: ReadonlyMap<string, number>;
  receiveOnly?: boolean;
  sizeLimit?: number;
  /** 控えをすぐ書く口（`receiveFromDrive`） */
  saveRecord?: (record: DriveSyncRecord) => Promise<void>;
}): Promise<DriveWorkSyncResult> {
  let record = input.record;
  let recordChanged = false;
  let uploaded: string[] = [];
  let tooLarge: string[] = [];
  let notSent: DriveNotSent[] = [];
  const receiveNow = (resumeOnly = false): Promise<DriveReceiveResult> =>
    receiveFromDrive({
      client: input.client,
      layout: input.layout,
      local: input.local,
      writer: input.writer,
      record,
      ignoredPaths: input.ignoredPaths,
      sizeLimit: input.sizeLimit,
      notSent: notSent.map((one) => one.path),
      saveRecord: input.saveRecord,
      resumeOnly,
    });
  // 前の回で投稿の記録だけ書けていなければ、先に続きを済ませる。送ってしまうと、別の話を指す記録がもう1台へ広がる
  let early: DriveReceiveResult | undefined;
  if (!input.receiveOnly && record.pendingPostings?.size) {
    early = await receiveNow();
    // もう1台がまだ届いていない・目録が読めないときは、記録の名前だけを手元で移す
    const resumed = early.kind === "received" || early.kind === "failed" ? early : await receiveNow(true);
    if (resumed.kind === "received") {
      record = resumed.record;
      recordChanged = true;
    }
    if (record.pendingPostings?.size) return { kind: "done", uploaded, tooLarge, notSent, receive: early, record, recordChanged, held: true };
    await input.saveRecord?.(record);
  }
  if (!input.receiveOnly) {
    const sizeLimit = input.sizeLimit ?? DRIVE_UPLOAD_LIMIT;
    const sent = await sendToDrive({
      client: input.client,
      layout: input.layout,
      local: input.local,
      writer: input.writer,
      record,
      ignoredPaths: input.ignoredPaths,
      now: input.now,
      sizeLimit,
      tooLarge: findTooLargeForDrive(input.sizes, sizeLimit, (entry) =>
        isSendableSyncPath(entry, { ownDeviceId: input.layout.deviceId, ignoredPaths: input.ignoredPaths })
      ),
    });
    if (sent.kind === "failed") return { kind: "send_failed", error: sent.error };
    if (sent.kind === "own_manifest_unreadable") return { kind: "own_manifest_unreadable", reason: sent.reason };
    if (sent.kind === "conflict_markers") return { kind: "conflict_markers", paths: sent.paths };
    record = sent.record;
    recordChanged = true;
    uploaded = sent.uploaded;
    tooLarge = sent.tooLarge;
    notSent = sent.notSent;
  }
  const receive = early ?? (await receiveNow());
  if (!early && receive.kind === "received") {
    record = receive.record;
    recordChanged = true;
  }
  return { kind: "done", uploaded, tooLarge, notSent, receive, record, recordChanged };
}

/** 知らせの1件（作品1つ分）。`problem` が先に並ぶ（届いていないことを先に書く。2026-11-03） */
export interface DriveSyncNotice {
  /** 作者が見る文。届いていないこと・作者がすることが先、済んだことはあと */
  text: string;
  /** 届いていない・止まった所があるか（警告で出す） */
  problem: boolean;
  /** 選ぶ食い違いがあるか（［残す文を選ぶ］を出す） */
  conflicts: number;
  /** 手元へ書いたか（数え直しが要る） */
  wrote: boolean;
}

/**
 * 作品1つの結果を、作者が読む文にする。**種別ごとに次の操作を1つ**（実装ルール5）。
 * 英語の生の文（API の本文）は出さない（ログへ）。
 */
export function describeDriveWorkSync(title: string, result: DriveWorkSyncResult): DriveSyncNotice {
  const outcome = describeSyncOutcome(title, result);
  const notice =
    result.kind === "done" && result.held
      ? {
          ...outcome,
          problem: true,
          text: `「${title}」：投稿の記録を話の並びに合わせ終えていないため、Google ドライブへはまだ送信していません。${outcome.text.slice(title.length + 2).replace(/^：/, "")}`,
        }
      : outcome;
  if (result.kind !== "done" || (result.tooLarge.length === 0 && result.notSent.length === 0)) return notice;
  // 送っていないファイルを先に書く（届いていないことが先。2026-11-03）
  const failed =
    result.notSent.length === 0
      ? ""
      : `Google ドライブへ送信できなかったファイルがあります（${result.notSent.length}件）：${result.notSent.map((one) => one.path).join("、")}。${driveNextAction(result.notSent[0].kind)}`;
  const held = result.tooLarge.length === 0 ? "" : `${describeDriveUploadLimit()} を超えるため、Google ドライブへ未送信のファイルがあります（${result.tooLarge.length}件）：${result.tooLarge.join("、")}。${describeDriveUploadLimit()} までに小さくすると、次の［保存・同期］で送信します。`;
  const rest = notice.text.startsWith(`「${title}」：`) ? notice.text.slice(title.length + 3) : notice.text;
  return { ...notice, problem: true, text: `「${title}」：${failed}${held}${rest}` };
}

function describeSyncOutcome(title: string, result: DriveWorkSyncResult): DriveSyncNotice {
  const quiet = { conflicts: 0, wrote: false };
  if (result.kind === "send_failed") {
    return {
      ...quiet,
      problem: true,
      text: `「${title}」は Google ドライブへ送信できませんでした。${driveNextAction(result.error.kind)}`,
    };
  }
  if (result.kind === "conflict_markers") {
    return {
      ...quiet,
      problem: true,
      text: `「${title}」は Google ドライブへ送信していません。競合マーカー（<<<<<<<）の残ったファイルがあります：${result.paths.join("、")}。マーカーを消して保存してから、もう一度［保存・同期］を押してください。`,
    };
  }
  if (result.kind === "own_manifest_unreadable") {
    return {
      ...quiet,
      problem: true,
      text: `「${title}」は Google ドライブへ送信していません。前回送信したファイル一覧を読み込めません（変更せずに中止しました）。ログを開いて、記録された内容を確認してください。`,
    };
  }
  // 執筆の記録は保存のたびに変わるので、件数に数えない（GitHub の側と同じ。`autoWrittenPaths.ts`）
  const counted = (paths: readonly string[]): number => paths.filter((one) => !mentionsAutoWrittenPath(one)).length;
  const sent = counted(result.uploaded);
  const sentText = sent > 0 ? `${sent}件を送信しました。` : "";
  const receive = result.receive;
  switch (receive.kind) {
    case "nothing_yet":
      return { ...quiet, problem: false, text: `「${title}」：${sentText}もう1台からはまだ何も届いていません。` };
    case "failed":
      return {
        ...quiet,
        problem: true,
        text: `「${title}」は Google ドライブから受信できませんでした。${driveNextAction(receive.error.kind)}${sentText ? `（${sentText}）` : ""}`,
      };
    case "unreadable":
      return {
        ...quiet,
        problem: true,
        text: `「${title}」はもう1台のファイル一覧を読み込めないため、受信していません（変更せずに中止しました）。ログを開いて、記録された内容を確認してください。${sentText}`,
      };
    case "not_arrived":
      return {
        ...quiet,
        problem: true,
        text: `「${title}」はもう1台からの受信がまだ完了していません。しばらく待ってから、もう一度［保存・同期］を押してください。${sentText}`,
      };
    case "received": {
      const problems: string[] = [];
      if (receive.conflicts.length > 0) {
        problems.push(`2台で同じ箇所を変更したファイルがあります（${receive.conflicts.length}件）。残す文を選んでください。`);
      }
      if (receive.failures.length > 0) {
        problems.push(
          `受信できなかったファイルがあります（${receive.failures.length}件）：${receive.failures.map((f) => f.path).join("、")}。保存してから、もう一度［保存・同期］を押してください。`
        );
      }
      if (receive.stoppedBy) {
        problems.push(`受信が途中で停止しました。${driveNextAction(receive.stoppedBy.kind)}`);
      }
      if (receive.waiting.length > 0) {
        problems.push("まだ受信が完了していない端末があります。しばらく待ってから、もう一度［保存・同期］を押してください。");
      }
      const notes: string[] = [];
      if (receive.remoteDeleted.length > 0) {
        notes.push(
          `もう1台で削除されたファイルがあります（このパソコンでは削除していません）：${receive.remoteDeleted.map((d) => d.path).join("、")}。`
        );
      }
      if (receive.settingsDecided.some((one) => one.reason === POSTINGS_MERGED)) notes.push(`${POSTINGS_MERGED}。`);
      const written = counted(receive.written);
      const merged = receive.merged.length;
      const done = [
        sentText,
        written > 0 ? `${written}件を受信しました。` : "",
        merged > 0 ? `${Math.max(...receive.merged.map((m) => m.devices.length))}台の直しを合わせました（${merged}件）。` : "",
      ].join("");
      const text = [...problems, ...notes, done || "変わったものはありませんでした。"].join("");
      return {
        problem: problems.length > 0,
        conflicts: receive.conflicts.length,
        // 執筆の記録だけが届いたときも、書いた量を数え直す
        wrote: receive.written.length > 0,
        text: `「${title}」：${text}`,
      };
    }
  }
}

import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import {
  atomicWriteFile,
  createManagedRecoveryPath,
  pruneManagedRecoveries,
} from "./atomicWrite";
import { hasUnsavedEdits } from "./documentDirty";
import {
  DUPLICATE_ID_FOLDERS,
  DUPLICATE_ID_SINGLE_FILES,
  mentionsId,
  parseRepairNote,
  type DuplicateIdFile,
  type DuplicateIdMember,
  type DuplicateIdPlan,
  type DuplicateIdRepairNote,
  type NotedGroup,
  type PlannedChange,
} from "./duplicateIds";
import { messageOf } from "./errorMessage";
import { isNotFound } from "./fileRead";
import { logStep } from "./logger";
import * as path from "./paths";
import { hashBytes } from "./textFile";
import { readWorkConfig, workPaths } from "./workRegistry";

/**
 * 番号の重なりの直しの、読み書きの側（設計書5.5.5.1）。決め方は `duplicateIds.ts`。
 *
 * ## なぜ `CharacterStore`・`SettingsStore` の保存の道を通さないのか
 *
 * 1. 重なった番号は、どちらのストアも保存先を決められず断る（控えを持たない・
 *    「同じIDのファイルが別に存在します」）
 * 2. あちらは記録を読み直して組み直すので、`updatedAt` や知らない欄の形が動く。
 *    この直しは「番号と、作者が選んだ参照だけを変える」ので、元のテキストの
 *    その文字列だけを差し替える
 *
 * 守りは同じものを自前で掛ける：未保存なら止める・読んだときのハッシュと照らす・
 * 書き換える前の中身を回復先（`.novelai-recovery`）に残す。
 *
 * ## 書く順番（どこで止まっても中身が消えない順）
 *
 * 1. 「どのファイルを何番にするか」の控えを置く（同期しない `.aiwriter/cache/`）
 * 2. 書き換えるファイルの写しを回復先へ置く
 * 3. 新しい番号のファイルを**新しく作り**、読み直して確かめる
 * 4. その番号を指す記録を書き換える（このときには指す先がもう在る）
 * 5. 古いファイルを回復先へ**移す**（消さない）。重なっていた資料は最後——ここまで
 *    済んで初めて重なりが消えるので、手前で落ちたら、もう一度押して続きができる
 * 6. 控えを消す
 *
 * 途中で失敗したら、書いた分を逆の順に戻す。戻すときも、いまの中身が自分の書いたもので
 * なければ触らない。新しく作ったファイルを消すのは、**自分で作れたと分かっていて、元の
 * ファイルがまだ在るとき**だけ（同期が同じ直しを届けていることがある）。
 *
 * 直している間に**元のファイルだけが消え、新しい番号のほうが在る**なら、戻さずに先へ進む。
 * 戻すと、その資料を指す記録が元の番号に戻り、番号を保った別の人物を指したまま残る。
 * 先へも進めなければ、済んだ分と控えを残して止まる。
 */

/** 控えの置き場。続きの見分けにだけ使い、ほかのパソコンへは送らない */
const NOTE_PATH = "aiwriter/cache/duplicate-id-repair.json";
/** 作者に見せる控えの場所 */
export const REPAIR_NOTE_PLACE = ".aiwriter/cache/duplicate-id-repair.json";

export interface DuplicateIdSnapshot {
  readonly files: readonly DuplicateIdFile[];
  /** `DuplicateIdFile.path` → 読んだときのバイト */
  readonly bytes: ReadonlyMap<string, Uint8Array>;
  /** 置き場の名前（`settings`・`aiwriter`）→ 実際のフォルダー */
  readonly roots: Readonly<Record<string, string>>;
  /** 途中で止まった直しの控え。無ければ undefined */
  readonly note: Uint8Array | undefined;
}

export class DuplicateIdRepairError extends Error {
  constructor(
    message: string,
    /** 何も変わっていない（始める前に止めた・元に戻せた）か */
    readonly unchanged: boolean,
    /** 作者に見てもらう場所。元に戻せなかったときに入る */
    readonly paths: readonly string[] = [],
    /** 控えが残っていて、もう一度押せば続きになるか */
    readonly resumable: boolean = !unchanged,
    /** 戻せなかったのではなく、済んだ分を**わざと戻さずに**止めたか */
    readonly keptProgress: boolean = false
  ) {
    super(message);
    this.name = "DuplicateIdRepairError";
  }
}

export async function readDuplicateIdSnapshot(work: WorkEntry): Promise<DuplicateIdSnapshot> {
  const paths = workPaths(work, await readWorkConfig(work));
  const roots = { settings: paths.settings, aiwriter: paths.aiwriter };
  const names: string[] = [];
  for (const folder of DUPLICATE_ID_FOLDERS) {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(path.toUri(locate(roots, folder)));
    } catch (error) {
      if (isNotFound(error)) continue;
      throw error;
    }
    for (const [name, type] of entries) {
      if (type === vscode.FileType.File && name.endsWith(".json")) names.push(`${folder}/${name}`);
    }
  }
  names.push(...DUPLICATE_ID_SINGLE_FILES);

  const files: DuplicateIdFile[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const name of names) {
    const content = await readIfExists(locate(roots, name));
    if (!content) continue;
    bytes.set(name, content);
    files.push({ path: name, text: decode(content) });
  }
  return { files, bytes, roots, note: await readIfExists(locate(roots, NOTE_PATH)) };
}

/** 控えの文。無ければ undefined */
export function repairNoteText(snapshot: DuplicateIdSnapshot): string | undefined {
  return snapshot.note && decode(snapshot.note);
}

/**
 * 控えだけを読む。画面に入口を出すかを決めるためのもので、**資料は読まない**（1ファイルだけ）。
 * 読めなければ undefined——入口が出ないだけで、資料の読み込みは止めない。
 */
export async function readRepairNote(work: WorkEntry): Promise<DuplicateIdRepairNote | undefined> {
  try {
    const bytes = await readIfExists(locate({ aiwriter: workPaths(work).aiwriter }, NOTE_PATH));
    return bytes && parseRepairNote(decode(bytes));
  } catch (error) {
    logStep(`番号の重なりの修正：控えを読めませんでした（${messageOf(error)}）`);
    return undefined;
  }
}

/** 要らなくなった控えを消す（重なりがもう無いのに残っていたとき） */
export async function clearRepairNote(snapshot: DuplicateIdSnapshot): Promise<void> {
  await putNoteBack(snapshot, undefined);
}

/**
 * 控えを `previous`（無ければ「控えが無い」）へ戻す。**失敗しても投げない**——残った控えは、
 * 次に押したときにファイルと突き合わせるので、直しを取り違えることは無い。
 */
async function putNoteBack(
  snapshot: DuplicateIdSnapshot,
  previous: Uint8Array | undefined
): Promise<void> {
  const file = locate(snapshot.roots, NOTE_PATH);
  try {
    if (previous) await atomicWriteFile(file, previous);
    else if (await readIfExists(file)) await vscode.workspace.fs.delete(path.toUri(file));
  } catch (error) {
    logStep(`番号の重なりの修正：控えを片づけられませんでした（${messageOf(error)}）`);
  }
}

/** 道の区切りは OS と場所しだいなので、名前の並びから組む */
function locate(roots: Readonly<Record<string, string>>, name: string): string {
  const [place, ...rest] = name.split("/");
  return path.join(roots[place], ...rest);
}

/** 作者に見比べてもらうための、資料1件の実際の場所と更新の時刻 */
export interface RecordOnDisk {
  readonly uri: vscode.Uri;
  readonly fileName: string;
  /** 分からなければ undefined */
  readonly updatedAt: Date | undefined;
}

/**
 * 重なった資料の場所と更新の時刻。**何も書かない。**
 *
 * 時刻は記録に書いてあるもの（`updatedAt`）を先に見る。ファイルの時刻は、同期で届いた
 * ものでは「取り込んだ時刻」になり、届いたほうがいつも新しく見える。
 */
export async function recordsOnDisk(
  snapshot: Pick<DuplicateIdSnapshot, "roots">,
  members: readonly DuplicateIdMember[]
): Promise<RecordOnDisk[]> {
  return Promise.all(
    members.map(async (member) => {
      const uri = path.toUri(locate(snapshot.roots, member.path));
      let time = member.updatedAt;
      if (time === null) {
        try {
          time = (await vscode.workspace.fs.stat(uri)).mtime;
        } catch {
          // 時刻が分からなくても、名前は見せられる。見比べるときに開けなければそこで分かる
        }
      }
      return {
        uri,
        fileName: member.fileName,
        updatedAt: time === null ? undefined : new Date(time),
      };
    })
  );
}

/** 作品の設定資料と作業用の記録のうち、作者がまだ保存していない JSON */
export function unsavedRecordPaths(snapshot: Pick<DuplicateIdSnapshot, "roots">): string[] {
  return vscode.workspace.textDocuments
    .filter((document) => {
      const filePath = path.fromUri(document.uri);
      return (
        path.extname(filePath).toLowerCase() === ".json" &&
        Object.values(snapshot.roots).some((root) => path.isPathInside(root, filePath)) &&
        hasUnsavedEdits(document)
      );
    })
    .map((document) => path.fromUri(document.uri));
}

/**
 * 計画のとおりに書く。**作者が選んでいる間に変わっていたら、何も書かずに止める。**
 *
 * @param device このパソコンの番号（控えに書く）
 * @param carried 前の控えのうち、今回は手を付けない組。直し終えても控えに残す
 * @returns 元のファイルを残した回復先
 */
export async function applyDuplicateIdPlan(
  work: WorkEntry,
  snapshot: DuplicateIdSnapshot,
  plan: DuplicateIdPlan,
  device: string,
  carried: readonly NotedGroup[] = []
): Promise<{ recoveryPaths: string[] }> {
  assertSaved(snapshot);
  await assertUnchanged(work, snapshot, plan);

  const at = (name: string): string => locate(snapshot.roots, name);
  const original = (name: string): Uint8Array => {
    const bytes = snapshot.bytes.get(name);
    if (!bytes) throw new Error(`「${name}」の読んだときの中身がありません。`);
    return bytes;
  };
  /** 書いたあとの、いまの中身のはずのもの。写しを書き換えてから確かめる道があるので分けて持つ */
  const written = new Map<string, Uint8Array>();
  const expected = (name: string): Uint8Array => written.get(name) ?? original(name);
  const undo: Undo[] = [];
  /** 自分が作ったのか、同時に届いたのかが決められないファイル。消さない */
  const uncertain: string[] = [];
  const recoveryPaths: string[] = [];
  /** 新しい番号のファイルが在ると確かめた資料。元だけが消えたら、もう戻れない */
  const placed: { source: string; target: string }[] = plan.changes.flatMap((change) =>
    change.kind === "retire" ? [{ source: at(change.from), target: at(change.copy) }] : []
  );
  const noteOf = (groups: readonly NotedGroup[]): Uint8Array => {
    const note: DuplicateIdRepairNote = { version: 1, device, groups };
    return encode(`${JSON.stringify(note, null, 2)}\n`);
  };
  /** 何も書けずに止まっても、続きを見分けるために控えを残すか */
  let keepNote = false;

  try {
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(at(NOTE_PATH))));
    await atomicWriteFile(at(NOTE_PATH), noteOf([...plan.note.groups, ...carried]));
  } catch (error) {
    // 控えが無いまま書き始めると、途中で閉じたときに続きを見分けられない
    await putNoteBack(snapshot, snapshot.note);
    throw new DuplicateIdRepairError(messageOf(error), true);
  }

  try {
    for (const change of plan.changes) {
      if (change.kind !== "rewrite") continue;
      const copy = await createManagedRecoveryPath(at(change.path));
      await vscode.workspace.fs.writeFile(path.toUri(copy), original(change.path));
      await assertContent(copy, original(change.path), "回復先の写し");
      recoveryPaths.push(copy);
    }

    // 資料を先に、それを指す案（承認待ち）をあとに置く。指す先の無い案を作らない
    const moves = plan.changes
      .filter((change): change is Extract<PlannedChange, { kind: "move" }> => change.kind === "move")
      .sort((left, right) => Number(isRecordPath(right.from)) - Number(isRecordPath(left.from)));
    for (const move of moves) {
      const bytes = encode(move.text);
      const target = at(move.to);
      const source = at(move.from);
      /** 同じ直しが同期で届き、元のファイルも消えている。新しいほうを自分の書いたものとして続ける */
      const alreadyMoved = async (): Promise<boolean> => {
        const arrived = await readIfExists(target);
        if (!arrived) return false;
        const identical = hashBytes(arrived) === hashBytes(bytes);
        const sourceGone = !(await readIfExists(source));
        if (identical && sourceGone) return true;
        // 元がこれから消えるかもしれない・もう消えている。控えを残せば、次に押したとき、
        // この資料を指す記録がどちらのことかを訊ける
        if (identical || sourceGone) keepNote = true;
        return false;
      };
      let arrived = await alreadyMoved();
      if (!arrived) {
        if (await readIfExists(target)) throw arrivedMeanwhile(target);
        try {
          await atomicWriteFile(target, bytes, { mode: "create" });
          undo.push({ kind: "created", target, written: bytes, source });
        } catch (error) {
          arrived = await alreadyMoved().catch(() => false);
          if (!arrived) {
            // 中身が同じでも自分のものとは限らない。同じ直しが同期で届くと、同じ中身になる
            if (await readIfExists(target).catch(() => bytes)) {
              uncertain.push(target);
              throw arrivedMeanwhile(target);
            }
            throw error;
          }
        }
      }
      placed.push({ source, target });
      written.set(move.to, bytes);
      await assertContent(target, bytes, "新しいファイル");
    }

    for (const change of plan.changes) {
      if (change.kind !== "rewrite") continue;
      const target = at(change.path);
      const bytes = encode(change.text);
      assertSaved(snapshot);
      const current = await readIfExists(target);
      if (current && hashBytes(current) === hashBytes(bytes)) {
        // 同じ付け替えが、同期でもう届いている
        written.set(change.path, bytes);
        continue;
      }
      await assertContent(target, original(change.path), "書き換えるファイル");
      undo.push({ kind: "rewritten", target, written: bytes, original: original(change.path) });
      await atomicWriteFile(target, bytes);
      written.set(change.path, bytes);
      await assertContent(target, bytes, "書き換えたファイル");
    }

    // **資料は最後に移す。** 資料を先に移してから落ちると、重なりは無くなって見えるのに、
    // 承認待ちの古い案が元の番号（別の人物）を指したまま残り、直す入口も出なくなる
    const retiring = plan.changes
      .filter((change): change is Exclude<PlannedChange, { kind: "rewrite" }> => change.kind !== "rewrite")
      .sort((left, right) => Number(isRecordPath(left.from)) - Number(isRecordPath(right.from)));
    for (const change of retiring) {
      const source = at(change.from);
      assertSaved(snapshot);
      if (change.kind === "retire") {
        // 前の直しで置いた写しが、いまも在ることを確かめてから移す
        // 写しの中の番号も、すぐ上で付け替えていることがある
        await assertContent(at(change.copy), expected(change.copy), "新しい番号の写し");
      }
      if (!(await readIfExists(source))) {
        // 同期が先に消した。新しいほうが在るなら、移し終えたのと同じ
        if (change.kind === "move") {
          await assertContent(at(change.to), expected(change.to), "新しいファイル");
        }
        continue;
      }
      await assertContent(source, original(change.from), "古いファイル");
      const recovery = await createManagedRecoveryPath(source);
      undo.push({ kind: "retired", target: source, original: original(change.from) });
      await vscode.workspace.fs.rename(path.toUri(source), path.toUri(recovery), {
        overwrite: false,
      });
      await assertContent(recovery, original(change.from), "回復先のファイル");
      recoveryPaths.push(recovery);
    }
  } catch (error) {
    if (await sourceVanished(placed, undo)) {
      const paths = [...undo.map((step) => step.target), ...recoveryPaths];
      throw new DuplicateIdRepairError(messageOf(error), false, paths, true, true);
    }
    const left = [...(await rollBack(undo)), ...uncertain];
    if (left.length === 0) {
      if (!keepNote) await putNoteBack(snapshot, snapshot.note);
      throw new DuplicateIdRepairError(messageOf(error), true, [], keepNote);
    }
    throw new DuplicateIdRepairError(messageOf(error), false, [...left, ...recoveryPaths]);
  }

  await putNoteBack(snapshot, carried.length > 0 ? noteOf(carried) : undefined);
  for (const change of plan.changes) {
    await pruneManagedRecoveries(at(change.kind === "rewrite" ? change.path : change.from));
  }
  return { recoveryPaths };
}

/**
 * 新しい番号のほうは在るのに、元のファイルが（自分が移したのではなく）消えているか。
 * **確かめられなければ「消えている」に倒す**——戻すより、済んだ分と控えを残すほうが後で直せる。
 */
async function sourceVanished(
  placed: readonly { source: string; target: string }[],
  undo: readonly Undo[]
): Promise<boolean> {
  for (const { source, target } of placed) {
    if (undo.some((step) => step.kind === "retired" && step.target === source)) continue;
    try {
      if (!(await readIfExists(source)) && (await readIfExists(target))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function arrivedMeanwhile(target: string): Error {
  return new Error(
    `「${path.basename(target)}」が、直している間にできていました。もう一度お試しください。`
  );
}

function isRecordPath(name: string): boolean {
  return name.startsWith("settings/");
}

/* ── 書く前の確かめ ───────────────────────────────── */

function assertSaved(snapshot: DuplicateIdSnapshot): void {
  const unsaved = unsavedRecordPaths(snapshot);
  if (unsaved.length === 0) return;
  throw new DuplicateIdRepairError(
    `保存していない設定ファイルがあります（${unsaved.map((file) => path.basename(file)).join("、")}）。保存してから、もう一度お試しください。`,
    true
  );
}

/**
 * 関わるファイルが、読んだときのままか。
 *
 * 見るのは「重なった番号か、これから付ける番号が書いてあるファイル」の全部。書き換える
 * ファイルだけを見ると、選んでいる間に同期で届いた**新しい参照**や、同じ番号を先に取った
 * 別の資料に気づけない。関わらないファイルの動きでは止めない。
 */
async function assertUnchanged(
  work: WorkEntry,
  snapshot: DuplicateIdSnapshot,
  plan: DuplicateIdPlan
): Promise<void> {
  const ids = plan.renumbered.flatMap((record) => [record.oldId, record.newId]);
  const involved = (from: DuplicateIdSnapshot): Map<string, string> => {
    const found = new Map<string, string>();
    for (const file of from.files) {
      const body = `${file.path}\n${file.text}`;
      if (!ids.some((id) => mentionsId(body, id))) continue;
      found.set(file.path, hashBytes(from.bytes.get(file.path) ?? new Uint8Array()));
    }
    return found;
  };
  const before = involved(snapshot);
  const latest = await readDuplicateIdSnapshot(work);
  const now = involved(latest);
  const changed = [...new Set([...before.keys(), ...now.keys()])].filter(
    (name) => before.get(name) !== now.get(name)
  );
  // 別の窓が、同じ作品の直しを始めている（または終えた）
  if (repairNoteText(latest) !== repairNoteText(snapshot)) changed.push(NOTE_PATH);
  if (changed.length === 0) return;
  throw new DuplicateIdRepairError(
    `選んでいる間にファイルが変わりました（${changed.map((name) => name.slice(name.lastIndexOf("/") + 1)).join("、")}）。もう一度お試しください。`,
    true
  );
}

async function assertContent(file: string, expected: Uint8Array, what: string): Promise<void> {
  const current = await readIfExists(file);
  if (current && hashBytes(current) === hashBytes(expected)) return;
  throw new Error(`${what}（${path.basename(file)}）の中身が、思っていたものと違います。`);
}

/* ── 元に戻す ─────────────────────────────────────── */

type Undo =
  | { kind: "created"; target: string; written: Uint8Array; source: string }
  | { kind: "rewritten"; target: string; written: Uint8Array; original: Uint8Array }
  | { kind: "retired"; target: string; original: Uint8Array };

/**
 * 書いた分を逆の順に戻す。戻せなかった場所を返す（全部戻せたら空）。
 *
 * **1つでも戻せなければ、そこで止める。** 先へ進むと、参照が新しい番号を指したままなのに
 * 新しい番号のファイルを消す、ということが起きる。
 */
async function rollBack(steps: readonly Undo[]): Promise<string[]> {
  for (let index = steps.length - 1; index >= 0; index--) {
    try {
      await undoOne(steps[index]);
    } catch {
      return steps.slice(0, index + 1).map((step) => step.target);
    }
  }
  return [];
}

async function undoOne(step: Undo): Promise<void> {
  const current = await readIfExists(step.target);
  const same = (bytes: Uint8Array): boolean =>
    current !== undefined && hashBytes(current) === hashBytes(bytes);
  if (step.kind === "created") {
    if (current === undefined) return;
    // 自分が置いたものだけを消す。あとから変わっていたら触らない——ここへ来た時点で、
    // 参照はもう元の番号へ戻し終えている
    if (!same(step.written)) return;
    // 元のファイルが無ければ、これがただ1つの残りである（直している間に同期が消した）
    if (!(await readIfExists(step.source))) throw new Error("元のファイルがありません");
    await vscode.workspace.fs.delete(path.toUri(step.target));
    return;
  }
  if (same(step.original)) return;
  if (current === undefined) {
    await atomicWriteFile(step.target, step.original, { mode: "create" });
  } else if (step.kind === "rewritten" && same(step.written)) {
    await atomicWriteFile(step.target, step.original);
  } else {
    throw new Error("書いたあとに変わっています");
  }
  await assertContent(step.target, step.original, "戻したファイル");
}

/* ── 読み書きの小道具 ─────────────────────────────── */

async function readIfExists(file: string): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(path.toUri(file));
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/**
 * BOM を残して読む（書き戻したときに消さない）。UTF-8 として読めない字があるファイルは、
 * 書き戻すと中身が変わるので、JSON として読めない形にして「壊れたファイル」の道へ回す
 */
function decode(bytes: Uint8Array): string {
  const loose = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return hashBytes(encode(loose)) === hashBytes(bytes) ? loose : `読めない文字があります\n${loose}`;
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

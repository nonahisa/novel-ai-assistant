import * as vscode from "vscode";
import { isEditorMode } from "../core/actorContext";
import {
  filesBlockingRepair,
  findDuplicateIds,
  findIdReferences,
  firstMadeMember,
  groupKey,
  likelySameRecord,
  memberByRecordedName,
  planDuplicateIdRepair,
  type DuplicateIdDecision,
  type DuplicateIdFile,
  type DuplicateIdGroup,
  type DuplicateIdMember,
  type DuplicateIdPlan,
  type IdReference,
} from "../core/duplicateIds";
import {
  applyDuplicateIdPlan,
  DuplicateIdRepairError,
  readDuplicateIdSnapshot,
  recordsOnDisk,
  unsavedRecordPaths,
  type DuplicateIdSnapshot,
} from "../core/duplicateIdStore";
import { messageOf } from "../core/errorMessage";
import { logFailure, logStep, useLogFile } from "../core/logger";
import * as path from "../core/paths";
import { hasDuplicateIdError, type DuplicateIdMark } from "../core/recordLoadError";
import { formatDayTime } from "../core/timestampedFileName";
import type { WorkEntry } from "../models/types";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { confirmRun, whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";

/**
 * 番号の重なりの修正（設計書5.5.5.1。作者の答え 2026-12-23「重なったときに直す」）。
 *
 * 2台で別々に足した資料が同じ番号になり、片方が一覧に出なくなったときの直し。
 * **どちらの人物を指す記録かは、作者だけが決める**（AI も名前の一致も決めない）。
 *
 * 同じ番号のファイルは、1人を2台で別々に改名したときにもできる。番号を分けると1人が2人に
 * なるので、**はじめに「同じか、別か」を訊き、同じと答えた資料には手を付けない。**
 * 1つにまとめる機能は持たない（どちらの記述を残すかは、作者が見比べて決める）。
 *
 * 答えは全部そろうまで手元に持ち、途中でやめたら何も書かずに終わる。
 */

/** 知らせと設定資料パネルに出すボタンの名前 */
export const DUPLICATE_ID_REPAIR_LABEL = "番号の重なりの修正";

const COMPARE_LABEL = "並べて表示";

/** `extension.ts` が起動時に入れる、この機能だけでは分からないこと */
export interface DuplicateIdRepairHost {
  /** 名前の付け替えの、資料への反映を待っている人物の番号（設計書6.38.5） */
  pendingRenameCharacterId(workId: string): string | undefined;
  /** 直したあとに、開いている画面と一覧を読み直す */
  afterRepair(work: WorkEntry, settled: readonly SettledId[]): Promise<void>;
}

/** 重なっていた資料1件の、直したあとの番号。番号を保ったものも入る（`newId` が `oldId` と同じ） */
export interface SettledId {
  directory: string;
  name: string;
  oldId: string;
  newId: string;
}

let host: DuplicateIdRepairHost | undefined;

export function setDuplicateIdRepairHost(next: DuplicateIdRepairHost | undefined): void {
  host = next;
}

/** その失敗に［番号の重なりの修正］を出せるか。設定資料を書き換えない編集者モードでは出さない */
export function canRepairDuplicateIds(
  errors: ReadonlyArray<{ duplicate?: DuplicateIdMark }>
): boolean {
  return hasDuplicateIdError(errors) && !isEditorMode();
}

/**
 * 設定資料の読み込みの失敗を知らせる口。**番号の重なりがあれば、直すボタンを添える。**
 *
 * 答えを待たずに戻る（`whenNoticePicked`）——待つと、作者が知らせを放っておいた間じゅう、
 * 押した操作が「動いている」ままになる。
 */
export function showLoadErrorNotice(
  work: WorkEntry,
  level: "warning" | "error",
  message: string,
  errors: ReadonlyArray<{ duplicate?: DuplicateIdMark }>,
  buttons: ReadonlyArray<{ label: string; act?: () => unknown }> = []
): void {
  const all = [
    ...(canRepairDuplicateIds(errors)
      ? [{ label: DUPLICATE_ID_REPAIR_LABEL, act: () => repairDuplicateIds(work) }]
      : []),
    ...buttons,
  ];
  const show =
    level === "error" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
  whenNoticePicked(
    show(message, ...all.map((button) => button.label)),
    (picked) => all.find((button) => button.label === picked)?.act?.(),
    { label: "設定資料の読み込み", workFolder: work.folderPath }
  );
}

/** 書いている最中の作品。**作者が選んでいる間は入れない**（窓を放っておくと押せなくなる） */
const writing = new Set<string>();

export async function repairDuplicateIds(work: WorkEntry): Promise<void> {
  useLogFile(work.folderPath);
  if (isEditorMode()) {
    void vscode.window.showWarningMessage("編集者モードでは、設定資料の番号を直せません。");
    return;
  }
  if (writing.has(work.folderPath)) {
    void vscode.window.showInformationMessage("番号の重なりを、いま直しています。");
    return;
  }
  try {
    await repair(work);
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("番号の重なりの修正", {
      作品: work.title,
      理由: messageOf(error),
      ...(error instanceof DuplicateIdRepairError ? { 場所: error.paths.join("、") } : {}),
    });
    void vscode.window.showErrorMessage(describeRepairFailure(error));
  }
}

async function repair(work: WorkEntry): Promise<void> {
  const snapshot = await readDuplicateIdSnapshot(work);
  const groups = findDuplicateIds(snapshot.files);
  if (groups.length === 0) {
    // 知らせのあとに、別の所で直っていた。古い画面だけが残るので読み直す
    await host?.afterRepair(work, []);
    void vscode.window.showInformationMessage("番号の重なりは、もうありません。");
    return;
  }

  const blocked = filesBlockingRepair(snapshot.files, groups);
  if (blocked.length > 0) {
    void vscode.window.showWarningMessage(
      `番号の重なりを直せません。読めないファイルに同じ番号が書いてあります（${blocked
        .map(baseName)
        .join("、")}）。先にそのファイルを直してください。`
    );
    return;
  }
  const unsaved = unsavedRecordPaths(snapshot);
  if (unsaved.length > 0) {
    void vscode.window.showWarningMessage(
      `保存していない設定ファイルがあります（${unsaved
        .map((file) => path.basename(file))
        .join("、")}）。保存してから、もう一度お試しください。`
    );
    return;
  }
  const renaming = host?.pendingRenameCharacterId(work.id);
  if (groups.some((group) => group.kind.directory === "characters" && group.id === renaming)) {
    // 付け替えの待ちは人物を番号で覚えている。番号が動くと、別の人物の名前が替わる
    void vscode.window.showWarningMessage(
      "この人物は名前の変更の途中です。先に「人物名変更の資料反映」を済ませてください。"
    );
    return;
  }

  const decisions: DuplicateIdDecision[] = [];
  /** 作者が「同じ」と答えた組。ファイルに手を付けない */
  const same: DuplicateIdGroup[] = [];
  let asked = 0;
  for (const [index, group] of groups.entries()) {
    const step = groups.length > 1 ? `（${index + 1}／${groups.length}）` : "";
    const answer = await askSameOrDifferent(snapshot.files, group, step);
    if (!answer) return cancelled(work);
    if (answer === "same") {
      // ここで全体を止めない。止めると、ほかの組がいつまでも直せない
      same.push(group);
      continue;
    }
    const keep = firstMadeMember(group) ?? (await askFirstMade(group, step));
    if (!keep) return cancelled(work);
    const references = findIdReferences(snapshot.files, group);
    asked += references.length;
    const answers = await askReferences(group, references, step);
    if (!answers) return cancelled(work);
    decisions.push({ group, keep: keep.path, references: answers });
  }

  if (decisions.length === 0) {
    logStep("番号の重なりの修正：同じ資料とのことなので、何も書いていません。");
    return showSameRecords(work, snapshot, same);
  }

  const plan = planDuplicateIdRepair(snapshot.files, decisions);
  const untouchable = new Set(same.flatMap((group) => group.members.map((member) => member.path)));
  if (
    plan.changes.some((change) =>
      untouchable.has(change.kind === "rewrite" ? change.path : change.from)
    )
  ) {
    // 同じと答えたファイルが、直すほうの番号を指している
    logStep("番号の重なりの修正：同じと答えたファイルも書き換わるので、何も書いていません。");
    void vscode.window.showWarningMessage(
      "番号の重なりは、まだ直していません。直すと、同じと答えたファイルも書き換わるためです。"
    );
    return showSameRecords(work, snapshot, same);
  }
  // 指す記録を選んだときだけ、書く前にまとめて見せる（何も選んでいなければ、確かめるものが無い）
  if (asked > 0 && !(await confirmRun(describePlan(plan), "修正", { kind: "warning", work }))) {
    return cancelled(work);
  }

  if (writing.has(work.folderPath)) return;
  writing.add(work.folderPath);
  try {
    useLogFile(work.folderPath);
    for (const record of plan.renumbered) {
      logStep(`番号の重なりの修正：「${record.name}」 ${record.oldId} → ${record.newId}`);
    }
    const { recoveryPaths } = await applyDuplicateIdPlan(work, snapshot, plan);
    logStep(`番号の重なりの修正：元のファイルの控え ${recoveryPaths.join("、")}`);
  } finally {
    writing.delete(work.folderPath);
  }

  const newIds = new Map(plan.renumbered.map((record) => [record.from, record.newId]));
  await host?.afterRepair(
    work,
    decisions.flatMap(({ group }) =>
      group.members.map((member) => ({
        directory: group.kind.directory,
        name: member.name,
        oldId: group.id,
        newId: newIds.get(member.path) ?? group.id,
      }))
    )
  );
  void vscode.window.showInformationMessage(describeDone(plan));
  await showSameRecords(work, snapshot, same);
  // 直している間に、同期で別の重なりが届いていることがある。同じと答えた組では催促しない
  const answeredSame = new Set(same.map(groupKey));
  const rest = findDuplicateIds((await readDuplicateIdSnapshot(work)).files).filter(
    (group) => !answeredSame.has(groupKey(group))
  );
  if (rest.length > 0) {
    whenNoticePicked(
      vscode.window.showWarningMessage(
        `番号の重なりが、ほかに${rest.length}件あります。`,
        DUPLICATE_ID_REPAIR_LABEL
      ),
      (picked) => (picked === DUPLICATE_ID_REPAIR_LABEL ? repairDuplicateIds(work) : undefined),
      { label: "番号の重なりの修正", workFolder: work.folderPath }
    );
  }
}

function cancelled(work: WorkEntry): void {
  useLogFile(work.folderPath);
  logStep("番号の重なりの修正：途中でやめたので、何も書いていません。");
}

/* ── 同じ資料だったとき ─────────────────────────────── */

/**
 * 「同じ」と答えたファイルの名前と更新の時刻を見せ、並べて開けるようにする。**何も書かない。**
 *
 * 要らないほうを消すようには書かない。知らせを読んだ時に片方がもう無ければ、残っている
 * ただ1つの資料を消させてしまう。どちらが新しい・正しいとも言わない。
 */
async function showSameRecords(
  work: WorkEntry,
  snapshot: DuplicateIdSnapshot,
  groups: readonly DuplicateIdGroup[]
): Promise<void> {
  for (const group of groups) {
    const records = await recordsOnDisk(snapshot, group.members);
    const names = records
      .map(
        ({ fileName, updatedAt }) =>
          `${fileName}（${updatedAt ? `${formatDayTime(updatedAt)} 更新` : "更新の時刻は不明"}）`
      )
      .join("、");
    const { label } = group.kind;
    whenNoticePicked(
      vscode.window.showInformationMessage(
        `${records.length > 2 ? `同じ${label}が入っている` : `同じ${label}の`}` +
          `${records.length}つのファイルは、変えていません。${names}。` +
          `一覧に出るのは1つだけです。別の${label}だったときは、もう一度［${DUPLICATE_ID_REPAIR_LABEL}］を押してください。`,
        COMPARE_LABEL
      ),
      async (picked) => {
        if (picked !== COMPARE_LABEL) return;
        // 3つ以上なら、1つ目とほかを1組ずつ。並べる窓は2つまでしか持てない
        const [first, ...others] = records;
        for (const other of others) {
          await vscode.commands.executeCommand(
            "vscode.diff",
            first.uri,
            other.uri,
            `${first.fileName} ↔ ${other.fileName}`,
            { preview: false }
          );
        }
      },
      { label: DUPLICATE_ID_REPAIR_LABEL, workFolder: work.folderPath }
    );
  }
}

/* ── 作者に訊く ───────────────────────────────────── */

/**
 * 同じ資料か、別の資料か。取りやめたら undefined。
 *
 * 3件以上のときは「どれも別か」を訊く。一部だけが同じなら、全部に手を付けない
 * （どれとどれが同じかまで訊いて一部だけ分ける道は、まとめる機能が無いうちは作らない）。
 */
async function askSameOrDifferent(
  files: readonly DuplicateIdFile[],
  group: DuplicateIdGroup,
  step: string
): Promise<"same" | "different" | undefined> {
  const members = group.members.filter((member) => member.copiedAs === null);
  // 前の直しが途中で止まり、写しは置き終えている。別と答えてあるので、続きをするだけ
  if (members.length === 1) return "different";
  const { label } = group.kind;
  const many = members.length > 2;
  const choices = [
    {
      label: many ? `どれも別の${label}` : `別の${label}`,
      detail: "番号を分けて、ファイルを書き換えます",
      answer: "different" as const,
    },
    { label: many ? `同じ${label}が入っている` : `同じ${label}`, answer: "same" as const },
  ];
  // 似ていれば「同じ」を先頭に置く。**選んではおかない**（決めるのは作者）
  if (likelySameRecord(files, { ...group, members })) choices.reverse();
  const names = members
    .map(
      (member) =>
        `「${member.name}」${member.firstChapter === null ? "" : `（第${member.firstChapter}話から）`}`
    )
    .join("・");
  const picked = await showQuickPickKeepingFocus([...choices, cancelItem()], {
    title: many
      ? `この${members.length}件は、どれも別の${label}ですか${step}`
      : `この2件は、同じ${label}ですか${step}`,
    placeHolder: `${names}。いまは1件だけが一覧に出ています`,
    ignoreFocusOut: true,
  });
  return picked && "answer" in picked && !isCancelItem(picked) ? picked.answer : undefined;
}

/** 先に作ったほうを選んでもらう。作った時刻が残っていない資料（人物など）で要る */
async function askFirstMade(
  group: DuplicateIdGroup,
  step: string
): Promise<DuplicateIdMember | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...group.members
        .filter((member) => member.copiedAs === null)
        .map((member) => ({
          label: member.name,
          description:
            member.firstChapter === null ? "登場する話は不明" : `第${member.firstChapter}話から`,
          detail: [member.summary, member.fileName].filter(Boolean).join("　"),
          member,
        })),
      cancelItem(),
    ],
    {
      title: `先に作った${group.kind.label}はどれですか${step}`,
      placeHolder: `番号 ${group.id} を残すほうを選びます。ほかには空いた番号を付けます`,
      ignoreFocusOut: true,
    }
  );
  return picked && "member" in picked && !isCancelItem(picked) ? picked.member : undefined;
}

/** 同じ種類・同じ名前の記録のまとまり。話ごとの台詞は何十件にもなるので、まとめて選べるようにする */
interface ReferenceBundle {
  label: string;
  recordedName: string;
  references: IdReference[];
}

function bundlesOf(references: readonly IdReference[]): ReferenceBundle[] {
  const bundles = new Map<string, ReferenceBundle>();
  for (const reference of references) {
    const key = JSON.stringify([reference.label, reference.recordedName]);
    const bundle = bundles.get(key) ?? {
      label: reference.label,
      recordedName: reference.recordedName,
      references: [],
    };
    bundle.references.push(reference);
    bundles.set(key, bundle);
  }
  return [...bundles.values()];
}

/** その番号を指す記録が、それぞれどちらのことか。取りやめたら undefined */
async function askReferences(
  group: DuplicateIdGroup,
  references: readonly IdReference[],
  step: string
): Promise<Map<string, string> | undefined> {
  const answers = new Map<string, string>();
  if (references.length === 0) return answers;
  const bundles = bundlesOf(references);

  if (bundles.length > 1) {
    const byName = references.map((reference) => memberByRecordedName(group, reference));
    if (byName.every((member) => member !== undefined)) {
      const picked = await askByNameOrEach(group, references, byName, step);
      if (!picked) return undefined;
      if (picked === "byName") {
        references.forEach((reference, index) => {
          const member = byName[index];
          if (member) answers.set(reference.key, member.path);
        });
        return answers;
      }
    }
  }

  for (const [index, bundle] of bundles.entries()) {
    const count = `${step}（記録 ${index + 1}／${bundles.length}）`;
    const picked = await askMember(group, bundle.references, count);
    if (!picked) return undefined;
    if (picked !== "each") {
      for (const reference of bundle.references) answers.set(reference.key, picked.path);
      continue;
    }
    for (const [at, reference] of bundle.references.entries()) {
      const one = await askMember(group, [reference], `${count}（${at + 1}／${bundle.references.length}）`);
      if (!one || one === "each") return undefined;
      answers.set(reference.key, one.path);
    }
  }
  return answers;
}

async function askByNameOrEach(
  group: DuplicateIdGroup,
  references: readonly IdReference[],
  byName: ReadonlyArray<DuplicateIdMember | undefined>,
  step: string
): Promise<"byName" | "each" | undefined> {
  const counts = group.members
    .map((member) => ({ member, count: byName.filter((item) => item === member).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `「${entry.member.name}」${entry.count}件`)
    .join("・");
  const picked = await showQuickPickKeepingFocus(
    [
      { label: "記録に書いてある名前のとおりに分ける", detail: counts, answer: "byName" as const },
      { label: "記録ごとに選ぶ", answer: "each" as const },
      cancelItem(),
    ],
    {
      title: `番号 ${group.id} を指す記録が${references.length}件あります${step}`,
      ignoreFocusOut: true,
    }
  );
  return picked && "answer" in picked && !isCancelItem(picked) ? picked.answer : undefined;
}

async function askMember(
  group: DuplicateIdGroup,
  references: readonly IdReference[],
  step: string
): Promise<DuplicateIdMember | "each" | undefined> {
  const [first] = references;
  const hinted = memberByRecordedName(group, first);
  // 記録の名前と合うほうを上に置く。**選んではおかない**（決めるのは作者）
  const members = [...group.members].sort(
    (left, right) => Number(right === hinted) - Number(left === hinted)
  );
  const owners = [...new Set(references.map((reference) => reference.owner).filter(Boolean))];
  const where =
    owners.length > 3 ? `${owners.slice(0, 3).join("、")} ほか` : owners.join("、");
  const picked = await showQuickPickKeepingFocus(
    [
      ...members.map((member) => ({
        label: member.name,
        description: member === hinted ? "記録の名前と同じ" : "",
        detail: member.fileName,
        answer: member as DuplicateIdMember | "each",
      })),
      ...(references.length > 1
        ? [{ label: "1件ずつ選ぶ", answer: "each" as DuplicateIdMember | "each" }]
        : []),
      cancelItem(),
    ],
    {
      title:
        `「${first.label}」${references.length > 1 ? `${references.length}件` : ""}は、` +
        `どちらのことですか${step}`,
      placeHolder: [
        where ? `記録のある所：${where}` : "",
        first.recordedName ? `書いてある名前：${first.recordedName}` : "",
      ]
        .filter(Boolean)
        .join("　"),
      ignoreFocusOut: true,
    }
  );
  return picked && "answer" in picked && !isCancelItem(picked) ? picked.answer : undefined;
}

/* ── 文言 ─────────────────────────────────────────── */

function describePlan(plan: DuplicateIdPlan): string {
  return [
    "番号の重なりを直しますか",
    ...plan.renumbered.map((record) => `「${record.name}」：${record.oldId} → ${record.newId}`),
    `新しい番号へ付け替える記録：${plan.movedReferences}件`,
  ].join("\n");
}

function describeDone(plan: DuplicateIdPlan): string {
  const names = plan.renumbered.map((record) => `「${record.name}」は ${record.newId}`).join("、");
  const moved =
    plan.movedReferences > 0 ? `指していた記録${plan.movedReferences}件も付け替えました。` : "";
  // 番号を付け直したことが届く前にほかのパソコンでも直すと、違う番号が付いてまた重なる
  return (
    `番号の重なりを直しました。${names} になりました。${moved}` +
    "ほかのパソコンでも使っている作品なら、ほかで直す前に、続けて保存・同期をしてください。"
  );
}

export function describeRepairFailure(error: unknown): string {
  if (error instanceof DuplicateIdRepairError && !error.unchanged) {
    return (
      "番号の重なりの修正が途中で止まり、一部を元に戻せませんでした。元の中身は消えていません。" +
      `もう一度［${DUPLICATE_ID_REPAIR_LABEL}］を押すと続きができます。` +
      `確かめる場所：${error.paths.map((file) => path.basename(file)).join("、")}。${error.message}`
    );
  }
  return `番号の重なりを直せませんでした。何も変えていません。${messageOf(error)}`;
}

function baseName(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1);
}

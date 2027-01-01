import * as vscode from "vscode";
import * as paths from "../core/paths";
import { fromUri, toUri } from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import { isEditorMode } from "../core/actorContext";
import { hasUnsavedEdits } from "../core/documentDirty";
import { editorLockOf } from "../core/fileLockStore";
import { useLogFile, workLog } from "../core/logger";
import { cachedMemoMarkersForPath } from "../core/memoMarkerStore";
import {
  NOTE_TITLE_KEPT_KEY,
  FILE_MOVED_REASON,
  FILE_UNSEEN_REASON,
  SAVE_REFUSED_REASON,
  SAVE_STUCK_REASON,
  isNoteTitleKept,
  keepNoteTitle,
  noteTitleModeOf,
  parseNoteTitleKept,
  planNoteTitleRename,
  runNoteTitleSwap,
  sameNameReason,
  type FilePresence,
  type NoteTitleMode,
  type NoteTitlePlan,
  type NoteTitleSaveOutcome,
  type NoteTitleSwapResult,
} from "../core/noteTitleFileName";
import { RunningSaves, ownWriteOf, trackOwnWrite } from "../core/runningSaves";
import { readTextFile } from "../core/textFile";
import { notifyDone, whenNoticePicked } from "../views/notify";
import { applyEpisodeRename } from "./episodeCopy";
import { manuscriptRenameFaces, type ManuscriptRenameFaces } from "./manuscriptEditor";
import { renameCountOf, tellTwoFiles, timeOf, watchOldName } from "./oldNameWatch";
import { settleManuscriptsOf } from "./presave";

/**
 * 原稿（note）の記事の題（頭の `# 題`）を、保存のあとに訊いてファイル名へ反映する
 * （作者の頼みと答え 2026-12-20。設計書6.69「記事の題をファイル名へ」）。
 *
 * - 呼ばれるのは、note の面で**作者が自分で保存したとき**だけ（`ManuscriptEditorDeps.noteSavedByAuthor`）。
 *   自動保存・同期の前・検知の前の保存では呼ばれない
 * - 名前の決まりと順番は `core/noteTitleFileName.ts`、改名は `applyEpisodeRename`（写しを作らない）
 * - **知らせは待たない**（`whenNoticePicked`）。押されるまで作者は書き続けられる
 */

/** 設定の名前（package.json の `novelai.noteEditor.titleToFileName`） */
export const NOTE_TITLE_SETTING = "noteEditor.titleToFileName";

const RENAME_LABEL = "変える";
const AUTO_LABEL = "次回からは自動で変える";
const KEEP_LABEL = "今の名前のまま";
const ACTION_LABEL = "ファイル名の変更";

/** 手が止まったと見るまでの長さ。打っている最中に面を替えない */
const IDLE_MS = 800;
/** 手が止まるのを待つ上限。過ぎたら今回は変えない（次の保存でまた来る） */
const IDLE_WAIT_MS = 60_000;
const IDLE_POLL_MS = 100;
/**
 * 最後に保存が動いてから、名前を変え始めるまでの静かな間。
 *
 * VS Code は保存の参加者を処理中だと `document.save()` を合流させず、始まりの知らせも遅れて届きうる。
 * 拡張機能への問い合わせの上限 1.75秒より長く空けて、見えていない保存が書き終わるのを待つ
 */
const SAVE_QUIET_MS = 2000;
/** 保存が終わるのを待つ上限。書けずに終わった保存は、終わりの知らせを出さない */
const SAVE_STUCK_MS = 10_000;
/** 画面を止めておく上限。画面は15秒で自分から止めるのをやめるので、それより十分短くする */
const HELD_MAX_MS = 6000;
/**
 * 1回の変更で、こちらから書く保存の上限。過ぎたら、作者かほかの道の保存を待つ
 * （書き続けている間に、頼まれていない保存をくり返さない）
 */
const OWN_WRITES_MAX = 2;
/** ファイルを見られないのを待つ上限。過ぎたら断る（見られないまま保存も改名も頼まない） */
const UNSEEN_LIMIT_MS = 10_000;
/** ファイルが動いてから、製品の中の改名だったと分かるまでの猶予 */
const RENAME_TOLD_MS = 200;
/** 改名が返ってこないのを待つ上限。過ぎたら、その原稿を「変えている最中」から外す */
const RENAME_LIMIT_MS = 30_000;

/** 見ている間に起きたこと（handle が、もう一度見るかを決める） */
type LookResult = "asked" | "refused" | "other" | NoteTitleSwapResult["kind"];

export interface NoteTitleRenameDeps {
  workOf(filePath: string): WorkEntry | undefined;
  episodesOf(work: WorkEntry): Promise<readonly EpisodeFile[]>;
  /** ［今の名前のまま］の控え（作業場ごと。`verifiedState` で包んだもの） */
  state: {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  /** 名前が変わったあと、作品一覧を読み直す */
  refresh(workId: string): void;
}

export class NoteTitleRenamer {
  /**
   * 確かめている・変えている最中のファイル。重ねて変えない。間に作者がもう一度保存したら、
   * そのときの本文を `again` に置き、終わってから見直す（捨てると、直した題が反映されない）
   */
  private readonly busy = new Map<string, { again?: string }>();
  /** 訊いている問い（ファイルごとに1つ）。題か設定が変わったら無効にして、訊き直す */
  private readonly asking = new Map<string, { id: number; title: string }>();
  private askSeq = 0;
  /** もう出した「変えられない」理由（この起動中。同じ題の間は繰り返さない） */
  private readonly refusedShown = new Set<string>();
  private readonly saves = new RunningSaves();

  constructor(private readonly deps: NoteTitleRenameDeps) {}

  /** VS Code が保存を始めた（誰の保存でも。`onWillSaveTextDocument`） */
  saveStarted(document: vscode.TextDocument): void {
    this.saves.started(keyOf(fromUri(document.uri)), Date.now());
  }

  /** VS Code が書き終えた（`onDidSaveTextDocument`） */
  saveFinished(document: vscode.TextDocument): void {
    this.saves.finished(keyOf(fromUri(document.uri)), Date.now());
  }

  /** 文書を閉じた（`onDidCloseTextDocument`） */
  documentClosed(document: vscode.TextDocument): void {
    this.saves.closed(keyOf(fromUri(document.uri)), Date.now());
  }

  /** 作者が note の面で保存した。待たせずに続きを走らせる */
  savedByAuthor(document: vscode.TextDocument): void {
    const filePath = fromUri(document.uri);
    // 変えている最中でも、時刻は必ず進める（走っている変更が、この保存を待つ）
    this.saves.asked(keyOf(filePath), Date.now());
    void this.handle(filePath, document.getText()).catch((error: unknown) => {
      const work = this.deps.workOf(filePath);
      if (work) logRename(work, `確かめる途中で失敗しました：${messageOf(error)}`);
    });
  }

  private async handle(filePath: string, text: string): Promise<void> {
    const running = this.busy.get(keyOf(filePath));
    if (running) {
      running.again = text;
      return;
    }
    await this.exclusive(filePath, () => this.look(filePath, text));
  }

  private async exclusive(filePath: string, run: () => Promise<LookResult>): Promise<void> {
    const key = keyOf(filePath);
    const state: { again?: string } = {};
    this.busy.set(key, state);
    let result: LookResult;
    try {
      result = await run();
    } finally {
      this.busy.delete(key);
    }
    // 名前が変わったあとは、古い名前での保存の頼みに用が無い
    if (state.again !== undefined && result !== "renamed") await this.handle(filePath, state.again);
  }

  /** @param forceAsk 設定が自動でも訊く（見せた題と違ったので、変えずに訊き直すとき） */
  private async look(filePath: string, text: string, forceAsk = false): Promise<LookResult> {
    const setting = readMode(toUri(filePath));
    const mode = forceAsk ? "ask" : setting;
    const key = keyOf(filePath);
    // 編集者は作者の原稿の名前を変えない
    const plan: NoteTitlePlan =
      mode === "off" || isEditorMode() ? { kind: "none" } : planOf(filePath, text);
    const shown = this.asking.get(key);
    if (shown) {
      // 同じ題のままなら重ねて出さない
      if (plan.kind === "rename" && plan.title === shown.title && mode === "ask") return "asked";
      this.asking.delete(key);
    }
    if (plan.kind === "none") return "other";
    const work = this.deps.workOf(filePath);
    if (!work) return "other";
    // 断った題は、自動に切り替えたあとも変えない（作者がその名前を選んでいる）
    if (isNoteTitleKept(this.readKept(), key, plan.title)) return "other";
    if (mode === "ask" && !forceAsk) {
      /*
        題を直しながら続けて保存している間は訊かない（保存のたびに知らせが積もる）。静かになってから、
        最後に保存した題で1回だけ訊く。後の保存があれば、exclusive がそちらで見直す
      */
      await this.waitQuiet(filePath);
      if (this.busy.get(key)?.again !== undefined) return "other";
      // 保存のあとに題を打ちかけている。次の保存で見る
      const now = planOf(filePath, await textNow(filePath));
      if (now.kind === "none" || now.title !== plan.title) return "other";
    }
    if (!(await this.findEpisode(work, filePath)) || (await isLocked(work, filePath))) return "other";
    // 開いたままの文書は、大小だけを変える前の名前を持ち続ける。ディスクの字の並びで決める
    const real = planOf(await actualPath(filePath), text);
    if (real.kind === "none") return "other";
    const refusal =
      real.kind === "refused"
        ? real.reason
        : (await sameNameExists(filePath, real.fileName))
          ? sameNameReason(real.fileName)
          : await encodingRefusal(filePath);
    if (real.kind === "refused" || refusal) {
      this.tellRefused(filePath, real.title, refusal ?? "");
      return "refused";
    }
    // 待つ間に打ちかけた題では変えない（作者が保存した題のときだけ）
    if (mode === "auto") return (await this.change(work, filePath, real.title, true)).kind;
    this.ask(work, filePath, real);
    return "asked";
  }

  /** 保存が静かになるまで待つ（長くても1分） */
  private async waitQuiet(filePath: string): Promise<void> {
    const deadline = Date.now() + IDLE_WAIT_MS;
    while (!this.quiet(filePath) && Date.now() < deadline) await sleep(IDLE_POLL_MS);
  }

  private ask(
    work: WorkEntry,
    filePath: string,
    plan: Extract<NoteTitlePlan, { kind: "rename" }>
  ): void {
    const key = keyOf(filePath);
    const id = ++this.askSeq;
    this.asking.set(key, { id, title: plan.title });
    const shown = vscode.window.showInformationMessage(
      `記事の題に合わせて、ファイル名を変えますか？「${paths.basename(filePath)}」→「${plan.fileName}」`,
      RENAME_LABEL,
      AUTO_LABEL,
      KEEP_LABEL
    );
    whenNoticePicked(
      shown,
      async (picked) => {
        // 同じ題の保存を確かめている途中なら、済むのを待つ（押したものを捨てない）
        while (picked !== undefined && this.asking.get(key)?.id === id && this.busy.has(key)) {
          await sleep(IDLE_POLL_MS);
        }
        const current = this.asking.get(key);
        if (current?.id !== id) {
          if (picked === undefined) return;
          useLogFile(work.folderPath);
          notifyDone(
            current
              ? "この知らせは古くなったため、何も変えていません。新しい知らせで選んでください。"
              : "この知らせは古くなったため、何も変えていません。"
          );
          return;
        }
        this.asking.delete(key);
        // 閉じただけなら控えない（次の保存でまた訊く）
        if (picked === undefined) return;
        if (picked === KEEP_LABEL) {
          await this.keep(key, plan.title);
          return;
        }
        await this.exclusive(filePath, async () => {
          // 見られないだけなら、変えるほうの待ち直しに任せる
          if ((await presenceOf(filePath)) !== "gone") return this.changeAsShown(work, filePath, plan.title, picked);
          useLogFile(work.folderPath);
          notifyDone("もう名前が変わっています。この知らせでは何も変えていません。");
          return "other";
        });
      },
      { label: "記事の題をファイル名へ", workFolder: work.folderPath }
    );
  }

  /** 押されたとき。見せた題のままなら変え、違えば変えずに、いまの題で訊き直す */
  private async changeAsShown(
    work: WorkEntry,
    filePath: string,
    title: string,
    picked: string
  ): Promise<LookResult> {
    const result = await this.change(work, filePath, title, false);
    if (picked === AUTO_LABEL) await setAuto();
    if (result.kind === "busy") {
      void vscode.window.showWarningMessage(
        "書いている途中のため、ファイル名を変えませんでした。保存すると、もう一度確認します。"
      );
    }
    if (result.kind !== "none") return result.kind;
    const next = await this.look(filePath, await textNow(filePath), true);
    if (next === "other") {
      useLogFile(work.folderPath);
      notifyDone("記事の題が変わったため、ファイル名はそのままです。");
    }
    return next;
  }

  /**
   * 手が止まり、保存も静かになるのを待って、名前を変える。長く待つのは、画面を止める前だけ。
   *
   * @param title 作者に見せた題か、作者が保存した題。いまの題が違えば変えない
   * @param auto 自動の道か（待つ間に自動の設定が切られたら、やめる）
   */
  private async change(
    work: WorkEntry,
    filePath: string,
    title: string,
    auto: boolean
  ): Promise<NoteTitleSwapResult> {
    const deadline = Date.now() + IDLE_WAIT_MS;
    const key = keyOf(filePath);
    const renamesBefore = renameCountOf(filePath);
    const finish = async (result: NoteTitleSwapResult): Promise<NoteTitleSwapResult> => {
      if (result.kind === "failed" && result.reason === FILE_MOVED_REASON) {
        // ファイルが動いてから、製品の改名がそれを伝えるまでの少しの間を待つ
        await sleep(RENAME_TOLD_MS);
        // 作者が F2 などで自分で変えた。知らせることは無い
        if (renameCountOf(filePath) !== renamesBefore) return { kind: "failed" };
      }
      if (result.kind === "refused") this.tellRefused(filePath, result.title, result.reason);
      if (result.kind === "failed" && result.reason) {
        void vscode.window.showWarningMessage(
          `${result.reason}、「${paths.basename(filePath)}」の名前を変えませんでした。` +
            (result.reason === FILE_MOVED_REASON ? "" : "保存できると、もう一度確認します。")
        );
      }
      return result;
    };
    const allowed = (): boolean =>
      this.deps.workOf(filePath)?.id === work.id &&
      !isEditorMode() &&
      (!auto || readMode(toUri(filePath)) === "auto");
    const own: RenameJob["own"] = { writes: 0 };
    /*
      話の一覧は、ここで1回だけ引いて持ち回る。保存のたびに控えが捨てられ、話数の多い作品では走査が
      手休めより長い。保存のあとに引き直すと、待つ間に続きを打たれて、いつまでも名前が変わらない
    */
    const episodes = await this.deps.episodesOf(work);
    const episode = episodes.find((one) => paths.isSamePath(one.filePath, filePath));
    if (!episode) return finish({ kind: "failed", reason: FILE_MOVED_REASON });
    for (;;) {
      if ((this.saves.runningFor(key, Date.now()) ?? 0) > SAVE_STUCK_MS) {
        return finish({ kind: "failed", reason: SAVE_STUCK_REASON });
      }
      if (!allowed()) return { kind: "failed" };
      // こちらの保存の回数を使い切ったら、ほかの道で保存されるまで画面を止めにいかない
      const mayWrite = own.writes < OWN_WRITES_MAX || !hasUnsaved(filePath);
      if (this.ready(filePath) && mayWrite) {
        const result = await this.saveThenSwap({ work, filePath, title, allowed, own, episodes, episode });
        // 変換中・待つ間に字や保存が入った。もう一度待つ
        if (result.kind !== "busy") return finish(result);
      }
      if (Date.now() >= deadline) {
        logRename(work, `書いている途中のため、「${paths.basename(filePath)}」の名前は変えませんでした。`);
        return { kind: "busy" };
      }
      await sleep(IDLE_POLL_MS);
    }
  }

  /** 手が止まり、保存も静かか */
  private ready(filePath: string): boolean {
    return manuscriptRenameFaces(filePath).idleMs() >= IDLE_MS && this.quiet(filePath);
  }

  /** 保存が走っておらず、最後の（こちらから頼んだもののほかの）保存から十分に間が空いているか */
  quiet(filePath: string): boolean {
    return (
      // 返ってこない自分の保存が残っていれば、書き終わりがあとから来うる
      ownWriteOf(keyOf(filePath)) === undefined &&
      this.saves.quietFor(keyOf(filePath), Date.now()) >= SAVE_QUIET_MS &&
      // 画面の保存の頼みは、保存が済む前に届く。済むのを待つと、走っている本体の保存を見落とす
      manuscriptRenameFaces(filePath).saveIdleMs() >= SAVE_QUIET_MS
    );
  }

  /**
   * 画面を止める前に、未保存の字を書いておく。**止めてからは書かない**——書き終わるまで打鍵を
   * 受け取れず、作者の打った字が入らない。書いている間に続きを打たれたら、次の手休めを待つ
   */
  private async saveThenSwap(job: RenameJob): Promise<NoteTitleSwapResult> {
    const { work, filePath } = job;
    const presence = await presenceOf(filePath);
    if (presence === "gone") return { kind: "failed", reason: FILE_MOVED_REASON };
    if (presence === "unseen") {
      job.own.unseenSince ??= Date.now();
      return Date.now() - job.own.unseenSince >= UNSEEN_LIMIT_MS
        ? { kind: "failed", reason: FILE_UNSEEN_REASON }
        : { kind: "busy" };
    }
    job.own.unseenSince = undefined;
    const unsavedPlan = hasUnsaved(filePath) ? planOf(filePath, await textNow(filePath)) : undefined;
    if (unsavedPlan) {
      // 題が変わっているなら変えない。頼まれていない保存もしない
      if (unsavedPlan.kind === "none" || unsavedPlan.title !== job.title) return { kind: "none" };
      // 変換中なら止められず、いま書いても変えられない。書く前に確かめて、保存の回数を無駄にしない
      const probe = manuscriptRenameFaces(filePath);
      const free = await probe.hold();
      probe.release();
      if (!free) return { kind: "busy" };
      const before = await textNow(filePath);
      const names = await namesBeside(filePath);
      const written = (await readTextFile(filePath)).text;
      const saved = await this.saveOpenDocuments(job, SAVE_STUCK_MS);
      // 書いている途中で外の名前が変わると、書き終わりが古い名前のファイルを作り直す。直前の確かめでは防げない
      const twin = await movedWhileWriting(filePath, names, written);
      if (twin !== undefined) {
        await tellTwoFiles(work, filePath, twin);
        return { kind: "failed" };
      }
      if (saved === "gone") return { kind: "failed", reason: FILE_MOVED_REASON };
      if (saved === "timeout") return { kind: "failed", reason: SAVE_STUCK_REASON };
      if (saved === "unseen") return { kind: "busy" };
      if (saved === "refused") {
        return (await textNow(filePath)) === before && this.quiet(filePath)
          ? { kind: "failed", reason: SAVE_REFUSED_REASON }
          : { kind: "busy" };
      }
      // 書いている間に続きを打っていれば、止めない（手休めの長さは、書く前に見てある）
      if (hasUnsaved(filePath) || !this.quiet(filePath)) return { kind: "busy" };
    }
    return this.swap(job, manuscriptRenameFaces(filePath));
  }

  /**
   * 開いている文書に保存を頼んで待つ。**未保存でなくても頼む**——VS Code は、同じ版の保存が走っていれば
   * 未変更でもそれに合流するので、走っている書き込みを待てる（待てない間合いは RunningSaves が見る）。
   *
   * **頼む直前に、ファイルがまだディスクにあるかを必ず見る**——VS Code は無くなったファイルへも保存でき、
   * 外で名前が変わったあとに頼むと、古い名前のファイルを作り直して話を2つに割る
   */
  private async saveOpenDocuments(job: RenameJob, limitMs: number): Promise<NoteTitleSaveOutcome> {
    const run = async (): Promise<NoteTitleSaveOutcome> => {
      for (const document of openDocumentsOf(job.filePath)) {
        const presence = await presenceOf(job.filePath);
        if (presence !== "there") return presence;
        const writes = hasUnsavedEdits(document);
        if (writes) job.own.writes += 1;
        const settled = this.saves.own(keyOf(job.filePath), writes);
        try {
          const saving = Promise.resolve(document.save());
          if (writes) trackOwnWrite(keyOf(job.filePath), saving);
          if (!(await saving) && !document.isClosed) return "refused";
        } catch {
          // 待つ間に閉じた文書は、保存するものが無い
          if (!document.isClosed) return "refused";
        } finally {
          settled(Date.now());
        }
      }
      return "saved";
    };
    return within(run(), limitMs, "timeout" as const);
  }

  private async swap(
    job: RenameJob,
    faces: ManuscriptRenameFaces
  ): Promise<NoteTitleSwapResult> {
    const { work, filePath, title, allowed, episodes, episode } = job;
    if (await isLocked(work, filePath)) return { kind: "failed" };
    const refusal = await encodingRefusal(filePath);
    if (refusal) return { kind: "refused", title, reason: refusal };
    const realPath = await actualPath(filePath);
    const folder = paths.dirname(filePath);
    const oldName = paths.basename(realPath);
    const caseOnly = (fileName: string): boolean =>
      paths.isSamePath(paths.join(folder, fileName), filePath);
    // 「エンコード付きで再度開く」で選んだ文字コードは、新しい名前へは引き継がれない
    const encoding = encodingOf(filePath);
    const heldFrom = Date.now();
    const heldLeft = (): number => HELD_MAX_MS - (Date.now() - heldFrom);
    let reopened: Promise<void> | undefined;
    const result = await runNoteTitleSwap(
      {
        hold: () => faces.hold(),
        settle: () => settleManuscriptsOf(work, ACTION_LABEL),
        hasUnsaved: () => hasUnsaved(filePath),
        // 止めている間は書かない。未保存が残っていたら、画面を戻して出直す
        save: async () =>
          hasUnsaved(filePath)
            ? "timeout"
            : this.saveOpenDocuments(job, Math.max(0, heldLeft())),
        allowed,
        present: () => presenceOf(filePath),
        quiet: () => heldLeft() > 0 && this.quiet(filePath),
        block: () => faces.block(),
        text: () => textNow(filePath),
        plan: (text) => planOf(realPath, text),
        exists: (fileName) => sameNameExists(filePath, fileName),
        rename: async (fileName) => {
          // 大小だけの違いでは面を開き直さない（控えると、次に開いたときに古い場所を当てる）
          if (!caseOnly(fileName)) faces.prepare(paths.join(folder, fileName));
          const renaming = applyEpisodeRename(
            work,
            episode,
            fileName,
            "記事の題をファイル名に反映した",
            `${oldName} → ${fileName}`,
            {
              episodes,
              doneText: `「${oldName}」を「${fileName}」に変えました。`,
              onRenamed: (target) => {
                reopened = afterRenamed(work, filePath, target, faces, encoding);
              },
            }
          );
          const done = await within(renaming, RENAME_LIMIT_MS, "timeout" as const);
          if (done !== "timeout") return done;
          // 名前はもう変わっていて、記録の付け替えが長いだけなら、変わったとして進む
          if (reopened) return true;
          // あとから済んだら、作品一覧を新しい名前にする
          void renaming.then(
            (late) => late && this.deps.refresh(work.id),
            (error: unknown) => logRename(work, `名前の変更が、あとから失敗しました：${messageOf(error)}`)
          );
          logRename(work, `「${oldName}」の名前の変更が返ってきません（${RENAME_LIMIT_MS / 1000}秒）。待つのをやめました。`);
          void vscode.window.showWarningMessage(
            `「${oldName}」の名前の変更が終わりません。作品一覧で、名前が変わっているかを確認してください。`
          );
          return false;
        },
        finish: (renamed) => {
          if (!renamed && !reopened) faces.release();
        },
      },
      title
    );
    await reopened;
    if (result.kind === "renamed") {
      this.asking.delete(keyOf(filePath));
      this.deps.refresh(work.id);
    }
    return result;
  }

  private async findEpisode(work: WorkEntry, filePath: string): Promise<EpisodeFile | undefined> {
    return (await this.deps.episodesOf(work)).find((one) => paths.isSamePath(one.filePath, filePath));
  }

  private tellRefused(filePath: string, title: string, reason: string): void {
    const shownKey = JSON.stringify([keyOf(filePath), title]);
    if (this.refusedShown.has(shownKey)) return;
    this.refusedShown.add(shownKey);
    void vscode.window.showWarningMessage(
      `「${paths.basename(filePath)}」の名前は、記事の題に合わせて変えられません。${reason}`
    );
  }

  private readKept(): ReturnType<typeof parseNoteTitleKept> {
    return parseNoteTitleKept(this.deps.state.get(NOTE_TITLE_KEPT_KEY));
  }

  /** 断った題を控える。**書く口はここ1か所**（`mementoWrites.test.ts` が数える。設計書5.7.8） */
  private async keep(file: string, title: string): Promise<void> {
    await this.deps.state.update(NOTE_TITLE_KEPT_KEY, keepNoteTitle(this.readKept(), file, title));
  }
}

/** 名前を変える1回ぶんの頼み */
interface RenameJob {
  work: WorkEntry;
  filePath: string;
  /** 作者に見せた題か、作者が保存した題 */
  title: string;
  /** 変えてよい条件が、待つ間に変わっていないか */
  allowed: () => boolean;
  /** こちらから書いた保存の回数と、ファイルを見られなくなった時刻 */
  own: { writes: number; unseenSince?: number };
  /** 変え始めるときに引いた話の一覧と、その中のこの話 */
  episodes: readonly EpisodeFile[];
  episode: EpisodeFile;
}

function readMode(uri: vscode.Uri): NoteTitleMode {
  return noteTitleModeOf(vscode.workspace.getConfiguration("novelai", uri).get(NOTE_TITLE_SETTING));
}

async function setAuto(): Promise<void> {
  await vscode.workspace
    .getConfiguration("novelai")
    .update(NOTE_TITLE_SETTING, "auto", vscode.ConfigurationTarget.Global);
}

function planOf(filePath: string, text: string): NoteTitlePlan {
  return planNoteTitleRename({ filePath, text, memoMarkers: cachedMemoMarkersForPath(filePath) });
}

function keyOf(filePath: string): string {
  return paths.pathKeyForComparison(filePath);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** いまの本文。原稿を閉じていれば、ディスクの本文 */
export async function textNow(filePath: string): Promise<string> {
  return openDocumentsOf(filePath)[0]?.getText() ?? (await readTextFile(filePath)).text;
}

/** 上限まで待つ。過ぎたら `late` を返す（待っていたものは止まらない） */
async function within<T, L>(work: Promise<T>, limitMs: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<L>((resolve) => {
    timer = setTimeout(() => resolve(late), limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export function hasUnsaved(filePath: string): boolean {
  return openDocumentsOf(filePath).some(hasUnsavedEdits);
}

/** ディスクにあるか。見られなかったときを「無い」にしない（場所が変わったと誤って知らせる） */
export async function presenceOf(filePath: string): Promise<FilePresence> {
  const time = await timeOf(filePath);
  return time === "unknown" ? "unseen" : time === undefined ? "gone" : "there";
}

/** ディスクにある、実際の字の並びの場所（Windows は大小の違う名前でも同じファイルを開ける） */
async function actualPath(filePath: string): Promise<string> {
  const folder = paths.dirname(filePath);
  const names = await namesBeside(filePath);
  if (names.includes(paths.basename(filePath))) return filePath;
  const found = names.find((name) => paths.isSamePath(paths.join(folder, name), filePath));
  return found === undefined ? filePath : paths.join(folder, found);
}

/** 同じフォルダーにある名前（読めなければ空） */
async function namesBeside(filePath: string): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(toUri(paths.dirname(filePath)));
    return entries.map(([name]) => name);
  } catch {
    return [];
  }
}

/** こちらが書いている間に、書く前と同じ中身の別の名前のファイルが現れたか（外で名前が変わった跡） */
async function movedWhileWriting(
  filePath: string,
  before: readonly string[],
  written: string
): Promise<string | undefined> {
  if (before.length === 0 || (await presenceOf(filePath)) !== "there") return undefined;
  for (const name of await namesBeside(filePath)) {
    if (before.includes(name) || paths.extname(name) !== paths.extname(filePath)) continue;
    const found = paths.join(paths.dirname(filePath), name);
    try {
      if ((await readTextFile(found)).text === written) return found;
    } catch {
      // 読めないものは、同じ話とは言えない
    }
  }
  return undefined;
}

/** 文字コードを引き継いで開き直せない原稿なら、変えない理由 */
export async function encodingRefusal(filePath: string): Promise<string | undefined> {
  if (encodingOf(filePath) !== undefined || openDocumentsOf(filePath).length === 0) return undefined;
  // 古い VS Code は文字コードを教えず、指定して開く口も無い。化けて開いたものを保存させない
  return (await readTextFile(filePath)).encoding === "shift_jis"
    ? "Shift_JIS の原稿は、この VS Code では文字コードを保って開き直せません。"
    : undefined;
}

/** 開いている文書の文字コード（VS Code の名前）。閉じている・古い VS Code なら undefined */
export function encodingOf(filePath: string): string | undefined {
  const value = (openDocumentsOf(filePath)[0] as { encoding?: unknown } | undefined)?.encoding;
  return typeof value === "string" ? value : undefined;
}

export function openDocumentsOf(filePath: string): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter((document) =>
    paths.isSamePath(fromUri(document.uri), filePath)
  );
}

/** 編集者が校閲中の話か。鍵が読めないときは、名前を変えない側へ倒す */
async function isLocked(work: WorkEntry, filePath: string): Promise<boolean> {
  try {
    return (await editorLockOf(work, filePath)) !== undefined;
  } catch {
    return true;
  }
}

export async function sameNameExists(filePath: string, fileName: string): Promise<boolean> {
  const target = paths.join(paths.dirname(filePath), fileName);
  // 英字の大小だけが違う名前は、Windows では自分自身が見つかる
  if (paths.isSamePath(target, filePath)) return false;
  try {
    await vscode.workspace.fs.stat(toUri(target));
    return true;
  } catch {
    return false;
  }
}

/**
 * 名前が変わった直後：書いていた所で開き直し、古い名前が残っていないかを見る。
 * `viewType` を渡すと、前と違う入口で開く（［note の画面で書く］。features/noteFaceSwitch.ts）
 */
export async function afterRenamed(
  work: WorkEntry,
  from: string,
  to: string,
  faces: ManuscriptRenameFaces,
  encoding: string | undefined,
  viewType?: string
): Promise<void> {
  // 英字の大小だけの違いは同じファイル。面も保存先もそのままなので、打てるように戻すだけでよい
  if (paths.isSamePath(from, to)) {
    faces.release();
    return;
  }
  await keepEncoding(work, to, encoding);
  try {
    await faces.moved(to, viewType);
  } catch (error) {
    logRename(work, `名前を変えたあと、原稿を開き直せませんでした：${messageOf(error)}`);
  }
  // 数秒かけて見るので待たない
  void watchOldName(work, from, to);
}

/**
 * 新しい名前の原稿を、前と同じ文字コードで開いておく（面はこの文書を使う）。
 *
 * 何もしないと、設定の文字コードで開く。Shift_JIS の原稿を作者が「エンコード付きで再度開く」で開いて
 * いたときは化けて出て、そのまま保存すると化けた字が原稿になる
 */
async function keepEncoding(work: WorkEntry, to: string, encoding: string | undefined): Promise<void> {
  if (encoding === undefined) return;
  try {
    const document = await vscode.workspace.openTextDocument(toUri(to), { encoding });
    if ((document as { encoding?: unknown }).encoding === encoding) return;
    logRename(work, `文字コード（${encoding}）を保って開き直せませんでした。`);
  } catch (error) {
    logRename(work, `文字コード（${encoding}）を保って開き直せませんでした：${messageOf(error)}`);
  }
  void vscode.window.showWarningMessage(
    `「${paths.basename(to)}」を、前と同じ文字コードで開き直せませんでした。文字化けしていたら、保存せずに閉じてください。`
  );
}

function logRename(work: WorkEntry, text: string): void {
  workLog(work.folderPath).line(`記事の題をファイル名へ：${text}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ログの書き先：呼ぶ側が向ける（投稿キットが作品のログへ向けてから呼ぶ）
import * as vscode from "vscode";
import { logFailure } from "../core/logger";
import type { MemoMarkers } from "../core/memoMarkers";
import { postingCopyTargetFor } from "../core/postingCopyTargets";
import { convertForPosting } from "../core/postingConvert";
import { POSTING_NOTE_MAX_CHARS, postingNoteLength } from "../core/postingEnvelope";
import { readInsertAtInput, suggestInsertAt, type InsertAtSuggestion } from "../core/postingInsertAt";
import {
  formatPublishAt,
  initialPublishAtText,
  publishAtInputText,
  publishAtLabel,
  publishAtProblem,
  readPublishAtInput,
  serialForPosting,
  supportsPublishAt,
  type PublishAtMoment,
} from "../core/postingPublishAt";
import type { scanWork } from "../core/scanner";
import { ScheduleStore } from "../core/scheduleStore";
import { readTextFile } from "../core/textFile";
import { unreadableFolderStop } from "../core/unreadableFolders";
import {
  postingSiteInfo,
  type PostingEpisodeTarget,
  type PostingLedger,
  type PostingSiteId,
} from "../models/posting";
import type { Schedule } from "../models/schedule";
import type { WorkEntry } from "../models/types";
import { askText } from "../views/dialogs";
import { editNarouNotes } from "./narouNotesPanel";
import {
  handedPublishAt,
  NO_NAROU_NOTES,
  readNarouNotes,
  rememberedPublishTime,
  rememberHandedPublishAt,
  writeNarouNotes,
  type NarouNotes,
} from "./postingPublishMemory";

/** 案内から決め直せるもの */
export type PostingExtraAnswer = "publishAt" | "insertAt" | "narouNotes";

export interface PostingExtraRow extends vscode.QuickPickItem {
  answer: PostingExtraAnswer;
}

/** 封筒へ足す欄（`buildPostingEnvelope` へそのまま渡す） */
export interface PostingExtraFields {
  publishAt?: string;
  insertAt?: number;
  preface?: string;
  postscript?: string;
}

const RESERVED_INSERT_NOTE = "掲載済みの話の間には、予約では入れられません。";

/**
 * 1話を出すあいだの、公開日時・割り込みの番号・前書きと後書き（設計書6.79.10）。
 *
 * サイトをまたいで持つ（2つ目からのサイトへ同じ日時を引き継ぐため）。**封筒をコピーする直前に
 * `confirm` を通す**——予定のある作品で、日時の無い封筒を黙って渡さないため。
 *
 * 新しい話の投稿だけが使う。出し直しと note は通らない（日時の欄が無い）。
 */
export class PostingExtras {
  /** 決めた日時（null は「付けない」）。次のサイトへ引き継ぐ */
  private shared: PublishAtMoment | null | undefined;
  /** そのサイトだけの答え（決まりに合わず、そのサイトで日時を外したときなど） */
  private readonly decided = new Map<PostingSiteId, PublishAtMoment | null>();
  /** 封筒に入れて渡した日時 */
  private readonly handed = new Map<PostingSiteId, PublishAtMoment>();
  private insertAt: number | null | undefined;
  private suggestion: InsertAtSuggestion | undefined;
  private notes: NarouNotes | undefined;
  private schedules: Promise<readonly Schedule[]> | undefined;

  constructor(
    private readonly input: {
      work: WorkEntry;
      target: PostingEpisodeTarget;
      label: string;
      /** 予定日を引く話数。無い話（プロローグなど）は null */
      chapter: number | null;
      memoMarkers: MemoMarkers;
      scan: () => ReturnType<typeof scanWork>;
    }
  ) {}

  supports(site: PostingSiteId): boolean {
    return supportsPublishAt(site);
  }

  /**
   * そのサイトへ渡す前の確かめ。訊くのは、予定があるのに日時が決まっていない・決めた日時が
   * そのサイトの決まりに合わない（過ぎたものも）・割り込みの番号の案がある、のとき。
   *
   * @returns 取りやめたら偽（呼ぶ側はコピーしない）
   */
  async confirm(site: PostingSiteId, ledger: PostingLedger): Promise<boolean> {
    for (;;) {
      if (!(await this.settlePublishAt(site))) return false;
      if (site === "narou" && !(await this.settleInsertAt(ledger))) return false;
      // 番号を訊いているあいだに日時が過ぎることがある
      if (this.problemOf(site) === undefined) return true;
    }
  }

  private publishAtFor(site: PostingSiteId): PublishAtMoment | null | undefined {
    return this.decided.has(site) ? this.decided.get(site) : this.shared;
  }

  private problemOf(site: PostingSiteId): string | undefined {
    const moment = this.publishAtFor(site);
    return moment ? publishAtProblem(site, moment, new Date()) : undefined;
  }

  private async settlePublishAt(site: PostingSiteId): Promise<boolean> {
    const current = this.publishAtFor(site);
    if (current === null) return true;
    if (current) {
      const problem = this.problemOf(site);
      if (problem === undefined) return true;
      const answer = await this.askPublishAt(site, publishAtInputText(current), problem);
      if (answer === undefined) return false;
      this.decided.set(site, answer);
      // このサイトでだけ日時を外したなら、ほかのサイトへは元の日時を引き継ぐ
      if (answer) this.shared = answer;
      return true;
    }
    const initial = await this.initialText(site);
    // 予定の無い作品では訊かない（要る人は案内の「公開日時」から決める）
    if (initial === undefined) return true;
    const answer = await this.askPublishAt(site, initial);
    if (answer === undefined) return false;
    this.shared = answer;
    return true;
  }

  /** 予定から出した初めの値。使える予定が無ければ undefined */
  private async initialText(site: PostingSiteId): Promise<string | undefined> {
    const { work, chapter, target } = this.input;
    const serial = serialForPosting(await (this.schedules ??= this.loadSchedules()), site, chapter);
    if (!serial) return undefined;
    return initialPublishAtText({
      serial,
      chapter,
      now: new Date(),
      handed: handedPublishAt(work.id, site, target),
      rememberedTime: rememberedPublishTime(work.id),
    });
  }

  private async loadSchedules(): Promise<readonly Schedule[]> {
    try {
      return (await new ScheduleStore(this.input.work).load()).schedules;
    } catch (error) {
      // 投稿は止めないが、日時を訊かずに進むことは必ず言う（日時なしで渡るとすぐ公開される）
      const detail = error instanceof Error ? error.message : String(error);
      logFailure("投稿キットの予定の読み込み", { 作品: this.input.work.title, 内容: detail });
      void vscode.window.showWarningMessage(
        `公開日時は付きません。予定を読み込めなかったためです。付けるときは案内の「公開日時」から入力してください。${detail}`
      );
      return [];
    }
  }

  /** @returns 入れた日時。空なら null、取りやめたら undefined */
  private async askPublishAt(
    site: PostingSiteId,
    initial: string,
    reason?: string
  ): Promise<PublishAtMoment | null | undefined> {
    let value = initial;
    let why = reason;
    for (;;) {
      const problemOf = (text: string): string | undefined => {
        const read = readPublishAtInput(text);
        if (read.kind === "problem") return read.problem;
        return read.kind === "moment" ? publishAtProblem(site, read.moment, new Date()) : undefined;
      };
      const text = await askText({
        title: `${this.input.label} の公開日時（${postingSiteInfo(site).label}）`,
        prompt: `${why ? `${why}。` : ""}日本時間で入力します。空にすると、日時を付けずに渡します。`,
        placeHolder: "2026-12-29 18:00",
        value,
        // 時刻だけを打つ回は、日付を選んだ状態にしない（打つと消える）
        ...(value.endsWith(" ") ? { valueSelection: [value.length, value.length] as [number, number] } : {}),
        validateInput: problemOf,
      });
      if (text === undefined) return undefined;
      const read = readPublishAtInput(text);
      if (read.kind === "empty") return null;
      // 窓を開いているあいだに過ぎることがあるので、受けたあとにも確かめる
      const problem = problemOf(text);
      if (read.kind === "moment" && problem === undefined) return read.moment;
      value = text;
      why = problem;
    }
  }

  private async settleInsertAt(ledger: PostingLedger): Promise<boolean> {
    if (this.insertAt !== undefined) return true;
    const suggestion = await this.suggest(ledger);
    if (suggestion.kind !== "suggested") return true;
    return this.askInsertAt(suggestion);
  }

  private async suggest(ledger: PostingLedger): Promise<InsertAtSuggestion> {
    if (this.suggestion) return this.suggestion;
    const { work, target } = this.input;
    let found: InsertAtSuggestion;
    try {
      const scan = await this.input.scan();
      const blocked = unreadableFolderStop("割り込みの番号を数えていません", work, scan);
      found = blocked
        ? { kind: "unknown", reason: "読み込めないフォルダーがあります" }
        : await suggestInsertAt({
            ledger,
            site: "narou",
            target,
            episodes: scan.episodes,
            workFolder: work.folderPath,
            readText: async (episode) => (await readTextFile(episode.filePath)).text,
          });
    } catch (error) {
      logFailure("割り込みの番号の数え上げ", {
        作品: work.title,
        内容: error instanceof Error ? error.message : String(error),
      });
      found = { kind: "unknown", reason: "話の一覧を読み込めませんでした" };
    }
    this.suggestion = found;
    return found;
  }

  /** @returns 取りやめたら偽 */
  private async askInsertAt(suggestion: InsertAtSuggestion | undefined): Promise<boolean> {
    const suggested = suggestion?.kind === "suggested" ? suggestion : undefined;
    const current = this.insertAt === undefined ? suggested?.number : this.insertAt;
    const text = await askText({
      title: `${this.input.label} の割り込みの番号（小説家になろう）`,
      prompt:
        (suggested
          ? `後ろの話が投稿済みのため、間に入れる番号です。投稿の記録から数えたため、${suggested.number} が合っているか、なろうの画面で確認してください。`
          : "この番号の話として入ります。") +
        (suggested && suggested.uncounted > 0
          ? `前後の分からない話が${suggested.uncounted}話あり、数に入れていません。`
          : "") +
        (this.publishAtFor("narou") ? RESERVED_INSERT_NOTE : "") +
        "空にすると、最新話として入ります。",
      value: current ? String(current) : "",
      validateInput: (value) => {
        const read = readInsertAtInput(value);
        return read.kind === "problem" ? read.problem : undefined;
      },
    });
    if (text === undefined) return false;
    const read = readInsertAtInput(text);
    if (read.kind === "problem") return false;
    this.insertAt = read.kind === "number" ? read.value : null;
    return true;
  }

  private narouNotes(): NarouNotes {
    return (this.notes ??= readNarouNotes(this.input.work.id, this.input.target));
  }

  /**
   * 封筒へ足す欄。`problem` は付けられなかったものの知らせ。
   * 前書き・後書きは**本文と同じ変換を通したあとの字数**で見る（ルビの書き方で字数が変わる）
   */
  fields(site: PostingSiteId): { fields: PostingExtraFields; problem?: string } {
    const moment = this.publishAtFor(site);
    const fields: PostingExtraFields = moment ? { publishAt: formatPublishAt(moment) } : {};
    if (site !== "narou") return { fields };
    if (this.insertAt) fields.insertAt = this.insertAt;
    const problems: string[] = [];
    const notes = this.narouNotes();
    for (const [name, label] of [["preface", "前書き"], ["postscript", "後書き"]] as const) {
      const { text } = convertForPosting(notes[name], postingCopyTargetFor(site), {
        trimEdges: true,
        memoMarkers: this.input.memoMarkers,
      });
      const length = postingNoteLength(text);
      if (length > POSTING_NOTE_MAX_CHARS) {
        problems.push(
          `${label}は長すぎるため付けていません（${length.toLocaleString("ja-JP")}字。なろうの上限は${POSTING_NOTE_MAX_CHARS.toLocaleString("ja-JP")}字）。`
        );
      } else if (text.trim()) fields[name] = text;
    }
    return { fields, ...(problems.length > 0 ? { problem: problems.join("") } : {}) };
  }

  /** 封筒をコピーした。渡した日時を覚える（次の話の初めの値と、投稿のあとの知らせに使う） */
  async copied(site: PostingSiteId): Promise<void> {
    const moment = this.publishAtFor(site) ?? undefined;
    if (moment) this.handed.set(site, moment);
    else this.handed.delete(site);
    await rememberHandedPublishAt(this.input.work.id, site, this.input.target, moment, new Date());
  }

  /** 日時を渡していないことになった（本文だけをコピーし直した・古い封筒を消した） */
  async withdrawn(site: PostingSiteId): Promise<void> {
    if (!this.handed.delete(site)) return;
    await rememberHandedPublishAt(this.input.work.id, site, this.input.target, undefined, new Date());
  }

  /** 「投稿しました」を記録した。なろうなら下書きを片づける */
  async posted(site: PostingSiteId): Promise<void> {
    if (site !== "narou") return;
    try {
      await writeNarouNotes(this.input.work.id, this.input.target, NO_NAROU_NOTES);
    } catch (error) {
      logFailure("前書き・後書きの下書きの片づけ", {
        話: this.input.label,
        内容: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 先の日時を渡したサイトと、その日時（まだ読めない話） */
  waiting(sites: readonly PostingSiteId[]): string[] {
    const now = new Date();
    return sites.flatMap((site) => {
      const moment = this.handed.get(site);
      return moment && moment.time > now.getTime()
        ? [`${postingSiteInfo(site).label}は${publishAtLabel(moment, now)}`]
        : [];
    });
  }

  /** 案内の項目。前書き・後書きは下のほうに置く（作者の答え 2026-12-27）ので分けて返す */
  rows(site: PostingSiteId): { main: PostingExtraRow[]; low: PostingExtraRow[] } {
    const moment = this.publishAtFor(site);
    const main: PostingExtraRow[] = [
      {
        label: "$(calendar) 公開日時",
        description: moment ? publishAtLabel(moment, new Date()) : "なし",
        // 案内の文は窓の幅で切れるので、すぐ公開されることはここにも置く
        ...(moment ? { detail: "次の画面でもう一度ヘルパーを押すと入力されます。そのまま投稿するとすぐ公開されます" } : {}),
        answer: "publishAt",
      },
    ];
    if (site !== "narou") return { main, low: [] };
    main.push({
      label: "$(list-ordered) 割り込みの番号",
      description: this.insertAt ? String(this.insertAt) : "なし",
      ...(this.suggestion?.kind === "unknown" ? { detail: `数えられませんでした：${this.suggestion.reason}` } : {}),
      answer: "insertAt",
    });
    const notes = this.narouNotes();
    const lengths = [["前書き", notes.preface], ["後書き", notes.postscript]]
      .filter(([, text]) => text !== "")
      .map(([name, text]) => `${name}${postingNoteLength(text).toLocaleString("ja-JP")}字`);
    return {
      main,
      low: [{ label: "$(note) 前書き・後書き", description: lengths.join("・") || "なし", answer: "narouNotes" }],
    };
  }

  /** 案内の頭に置く注意（渡したものに合わせる）。無ければ空文字 */
  hint(site: PostingSiteId): string {
    const moment = this.publishAtFor(site);
    const insertAt = site === "narou" && this.insertAt ? this.insertAt : undefined;
    return (
      (moment
        ? `公開日時（${publishAtLabel(moment, new Date())}）は、次の画面でもう一度ヘルパーを押すと入力されます。そのまま投稿するとすぐ公開されます。`
        : "") +
      (insertAt ? `割り込みの番号は ${insertAt} です。${moment ? RESERVED_INSERT_NOTE : ""}` : "") +
      (moment || insertAt ? "ヘルパー 1.5.0 以上で入ります。" : site === "narou" ? "なろうへはヘルパー 1.5.0 以上で入ります。" : "")
    );
  }

  /** 日時を付けて渡しているか（案内の「公開したら」を「予約したら」に替える） */
  reserves(site: PostingSiteId): boolean {
    return Boolean(this.publishAtFor(site));
  }

  /**
   * 案内の項目から決め直す。
   * @returns 決め直したら真（呼ぶ側が封筒をコピーし直す）
   */
  async change(site: PostingSiteId, what: PostingExtraAnswer, ledger: PostingLedger): Promise<boolean> {
    if (what === "publishAt") {
      const current = this.publishAtFor(site);
      const initial = current ? publishAtInputText(current) : await this.initialText(site);
      const answer = await this.askPublishAt(site, initial ?? "", current ? this.problemOf(site) : undefined);
      if (answer === undefined) return false;
      this.shared = answer;
      this.decided.delete(site);
      return true;
    }
    if (what === "insertAt") return this.askInsertAt(await this.suggest(ledger));
    const { work, target, label } = this.input;
    const before = this.narouNotes();
    this.notes = await editNarouNotes({ workId: work.id, target, label, notes: before });
    return this.notes.preface !== before.preface || this.notes.postscript !== before.postscript;
  }
}

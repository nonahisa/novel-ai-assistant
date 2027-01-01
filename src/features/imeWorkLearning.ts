// ログの書き先：呼ぶ側が向ける——原稿の同期の途中と終わりに呼ばれ、同期が関わる作品のログへ向けてある
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { isEditorMode } from "../core/actorContext";
import { EDITOR_SHARE_MANIFEST_PATH } from "../core/editorShareRules";
import { bytesOfOutput, fetchRemote, LEDGER_MAX_OUTPUT, runGit, type GitCommandRunner } from "../core/git";
import { githubComRepoRef, type GithubRepoRef } from "../core/githubRepoRef";
import { checkLearningRepo, learningWorkUid, readWorkLearning } from "../core/imeWorkLearning";
import {
  isLearningIgnored,
  listLearningFiles,
  publishLearning,
  readRemoteUrls,
  readUpstream,
  type LearningEdit,
  type LearningPublish,
} from "../core/imeWorkLearningCommit";
import { LEARNING_DIRECTORY, LEARNING_REMOVAL_SUBJECT, LEARNING_SUBJECT, learningPathOf } from "../core/imeWorkLearningPaths";
import { logFailure, logStep } from "../core/logger";
import * as path from "../core/paths";
import { buildSyncTarget } from "../core/syncTarget";
import type { WorkLearningEngine } from "./imeWorkLearningEngine";
import {
  askLearningRemoval,
  askLearningSync,
  showLearningStatus,
  tellLearningRemoved,
  type LearningStatus,
} from "./imeWorkLearningWindows";
import type { WorkLearningHooks } from "./workLearningHooks";

/**
 * **学習した文字変換の同期**（設計書5.5.23。受付 T0057・D0112〜D0115・D0325・D0329〜D0333）。
 *
 * パソコンの Rittoku IME が作品ごとに学習した変換を、**自分だけが見られる非公開の GitHub の作品に限り**運ぶ。
 * 中身を合わせるのは IME のエンジンで、ここは運ぶだけ。Google ドライブで運ぶ道（`imeLearningSync.ts`）とは別。
 *
 * - **入り切りはこのパソコンごと**（はじめは切）。切の間は、書かない・読まない・GitHub に公開範囲を訊かない
 *   （例外は2つ。もう記録の在る作品が公開・共有に変わったかと、まだ訊いていない間に、訊いてよい作品があるか）
 * - **エンジンが対応していない間は、何も出さず、何もしない**
 * - 送るのは原稿の送信が通ったあと。**原稿の送信が無ければ送らない**（学習だけの記録を作らない。書いていた時刻が細かく残るため）
 * - どこで失敗しても、原稿の同期の結果は変えない
 */

/** 入り切り（`on`・`off`。無ければ、まだ訊いていない）。Settings Sync には載せない */
const SWITCH_KEY = "novelai.imeWorkLearning.switch";
/** 公開・共有に変わった置き場で［残す］を選んだときの状態（置き場の根 → `public`・`shared`） */
const KEPT_KEY = "novelai.imeWorkLearning.kept";
/** 1つのファイルの上限。GitHub は 50MB を超えると警告する（上限は 100MB） */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

interface State {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface WorkLearningDeps {
  engine: WorkLearningEngine;
  state: State;
  /** git でそろえる作品（送り先が Google ドライブの作品は入れない） */
  works: () => readonly WorkEntry[];
  /** GitHub の鍵。`ask` が真のときだけサインインの窓を出してよい */
  token: (ask: boolean) => Promise<string | undefined>;
  run?: GitCommandRunner;
  // ここから下は試験の差し替え口
  check?: typeof checkLearningRepo;
  repoOf?: (root: string) => Promise<GithubRepoRef | undefined>;
  windows?: {
    ask: typeof askLearningSync;
    show: typeof showLearningStatus;
    remove: typeof askLearningRemoval;
    removed: typeof tellLearningRemoved;
  };
}

/** 置き場の中の作品（`prefix` は書庫の中の作品の `作品/`） */
interface Place {
  work: WorkEntry;
  root: string;
  prefix: string;
}

const readText = async (file: string): Promise<string | undefined> => {
  try {
    return new TextDecoder("utf-8").decode(await vscode.workspace.fs.readFile(path.toUri(file)));
  } catch {
    return undefined;
  }
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ImeWorkLearning implements WorkLearningHooks {
  private readonly run: GitCommandRunner;
  private readonly windows: NonNullable<WorkLearningDeps["windows"]>;
  /** 渡し終えた中身（同じ起動の間、同じものをエンジンへ渡し直さない） */
  private readonly seen = new Set<string>();
  /** エンジンと git を1つずつ順に使う */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WorkLearningDeps) {
    this.run = deps.run ?? runGit;
    this.windows = deps.windows ?? {
      ask: askLearningSync,
      show: showLearningStatus,
      remove: askLearningRemoval,
      removed: tellLearningRemoved,
    };
  }

  /** メニューに出してよいか */
  available(): Promise<boolean> {
    return this.deps.engine.canSync();
  }

  /** GitHub の道で運んでいるか（ドライブの道と二重に運ばないために見る。D0112：はじめは GitHub） */
  async active(): Promise<boolean> {
    return this.on() && (await this.available());
  }

  /** メニューから開いた */
  async open(work: WorkEntry): Promise<void> {
    if (!this.on()) {
      if (!(await this.windows.ask())) return;
      await this.turnOn();
    }
    for (;;) {
      const place = await this.placeOf(work);
      const status = place ? await this.statusOf(place) : "local";
      const answer = await this.windows.show(work.title, status, place !== undefined && (await this.recordedIn(place.root, [place])).length > 0);
      if (answer === "sign_in") {
        if (await this.deps.token(true)) continue;
        return;
      }
      if (answer === "stop") {
        await this.write("off");
        if (place && (await this.recordedIn(place.root, [place])).length > 0 && (await this.windows.remove([work.title], "stopped"))) {
          await this.remove(place.root, [place]);
        }
      } else if (answer === "remove" && place && (await this.windows.remove([work.title], "asked"))) {
        // 消せなかったら入のまま（切にすると、消すボタンのある窓を開けなくなる）
        if (await this.remove(place.root, [place])) await this.write("off");
      }
      return;
    }
  }

  async afterPush(root: string): Promise<void> {
    if (!this.on() || isEditorMode() || !(await this.available())) return;
    await this.inOrder(() => this.send(root));
  }

  /**
   * 作者が押した同期のあと。**記録の在る作品が、公開・共有に変わっていたら知らせる**（新しく記録するのは、送る側が止めている）。
   * 切にしたあとで公開することもあるので、入り切りは見ない。［残す］は、状態が変わるまで覚える。
   *
   * まだ訊いていなければ、自分だけが見られる非公開の作品があるときに1度だけ訊く。**打っている途中に窓を出さない**よう、
   * 話を開いたときではなく、同期を押して手の空いたここで訊く
   */
  async afterSync(roots: readonly string[]): Promise<void> {
    if (isEditorMode() || !(await this.available())) return;
    let mayAsk = this.deps.state.get(SWITCH_KEY) === undefined;
    for (const root of new Set(roots)) {
      const places = await this.placesIn(root);
      if (places.length === 0) continue;
      const files = await this.recordedIn(root, places);
      const recorded = places.filter((place) => files.some((file) => this.belongs(file.path, place)));
      if (recorded.length === 0 && !mayAsk) continue;
      const ready = (await Promise.all(places.map((place) => this.uidOf(place)))).some(Boolean);
      // 番号のある作品が無ければ訊けないので、GitHub にも訊かない
      if (recorded.length === 0 && !ready) continue;
      const status = await this.statusOf(recorded[0] ?? places[0]);
      if (recorded.length > 0) await this.noticeExposed(root, recorded, status);
      if (!mayAsk || !ready || (status !== "private" && status !== "no_uid")) continue;
      mayAsk = false;
      if (await this.windows.ask()) await this.turnOn();
      else await this.write("off");
    }
    await this.receiveAll();
  }

  /** ほかの端末の分を、いまの記録から読んでエンジンに足す。入のときだけ。起動したとき・同期で何かが届いたときに呼ぶ */
  async receiveAll(): Promise<void> {
    if (!this.on() || isEditorMode() || !(await this.available())) return;
    await this.inOrder(async () => {
      const done = new Set<string>();
      for (const work of this.deps.works()) {
        const place = await this.placeOf(work);
        if (!place || done.has(place.root)) continue;
        done.add(place.root);
        await this.receive(place.root);
      }
    });
  }

  private async send(root: string): Promise<void> {
    const places = await this.placesIn(root);
    const edits: LearningEdit[] = [];
    let existing: Awaited<ReturnType<typeof listLearningFiles>> | undefined;
    for (const place of places) {
      const uid = await this.uidOf(place);
      // 編集者へ渡した写しは、名前を替えたリポジトリでも中の印で分かる
      if (!uid || (await readText(path.join(place.work.folderPath, EDITOR_SHARE_MANIFEST_PATH))) !== undefined) continue;
      try {
        const { device, text, lines } = await this.deps.engine.exportWork(uid);
        const at = learningPathOf(place.prefix, device);
        if (!at) throw new Error("端末の番号の形が違います");
        existing ??= await listLearningFiles(root, "@{upstream}", this.run);
        // 学習がまだ無ければ、空の記録を増やさない。前に送った記録が在れば、消去のあとの中身に合わせる
        if (lines === 0 && !existing.some((file) => file.path === at)) continue;
        if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) throw new Error("記録が大きすぎます");
        if (await isLearningIgnored(root, at, this.run)) continue;
        edits.push({ path: at, text });
      } catch (error) {
        // 1つの作品で失敗しても、ほかの作品の分は送る
        logFailure("学習した文字変換の同期（送信の準備）", { 作品: place.work.title, 詳細: messageOf(error) });
      }
    }
    if (edits.length === 0) return;
    let state: LearningStatus = "local";
    const result = await this.publish(root, edits, LEARNING_SUBJECT, async () => {
      state = await this.repoStatus(root);
      return state === "private";
    });
    if (result.kind === "pushed") logStep(`学習した文字変換を記録した（${edits.length}作品）`);
    else if (result.kind === "refused") logStep(`学習した文字変換は記録しなかった（${state}）`);
    else if (result.kind === "failed") logFailure("学習した文字変換の同期（送信）", { 詳細: result.detail });
  }

  private async receive(root: string): Promise<void> {
    const places = await this.placesIn(root);
    const files = await listLearningFiles(root, "HEAD", this.run).catch(() => []);
    for (const place of places) {
      const mine = files.filter((file) => this.belongs(file.path, place));
      const uid = mine.length > 0 ? await this.uidOf(place) : undefined;
      if (!uid) continue;
      for (const { oid, device, path: at } of mine) {
        const key = JSON.stringify([uid, oid]);
        if (this.seen.has(key)) continue;
        try {
          // 作業の木でなく記録の中身を読む（取り込みの途中・改行の自動変換で変わった中身を渡さない）
          const shown = await this.run(["cat-file", "blob", oid], root, 30_000, { asBytes: true, maxOutput: LEDGER_MAX_OUTPUT });
          if (shown.code !== 0) throw new Error(shown.stderr.trim());
          const copy = readWorkLearning(bytesOfOutput(shown.stdout));
          // 読めない中身は、変わるまで試し直さない（同期のたびに同じ失敗を残さない）。エンジンの失敗は、次の回に試し直す
          if (typeof copy === "string" || copy.device !== device) this.seen.add(key);
          if (typeof copy === "string") throw new Error(copy);
          if (copy.device !== device) throw new Error("ファイルの名前と端末の番号が違います");
          await this.deps.engine.importWork(uid, device, copy.text);
          this.seen.add(key);
        } catch (error) {
          // 1つ読めなくても、ほかの端末の分は足す
          logFailure("学習した文字変換の同期（読み込み）", { ファイル: at, 詳細: messageOf(error) });
        }
      }
    }
  }

  private async noticeExposed(root: string, recorded: readonly Place[], status: LearningStatus): Promise<void> {
    const kept = this.deps.state.get<Record<string, string>>(KEPT_KEY) ?? {};
    const before = kept[root];
    const keep = async (value: string | undefined): Promise<void> => {
      if (value === before) return;
      const next = { ...kept };
      if (value === undefined) delete next[root];
      else next[root] = value;
      await this.deps.state.update(KEPT_KEY, next);
    };
    if (status === "private" || status === "no_uid") await keep(undefined);
    if ((status !== "public" && status !== "shared") || before === status) return;
    if (await this.windows.remove(recorded.map(({ work }) => work.title), status)) await this.remove(root, recorded);
    else await keep(status);
  }

  /** 作品の GitHub から、全部の端末の記録を消す。**原稿は、変わっていても送らない** */
  private async remove(root: string, places: readonly Place[]): Promise<boolean> {
    const result = await this.inOrder(async (): Promise<LearningPublish> => {
      const fetched = await fetchRemote(root, this.run);
      if (!fetched.ok) return { kind: "failed", detail: fetched.detail ?? "GitHub から受信できませんでした" };
      const files = await listLearningFiles(root, "@{upstream}", this.run);
      const edits = files.filter((file) => places.some((place) => this.belongs(file.path, place))).map((file) => ({ path: file.path, text: undefined }));
      return this.publish(root, edits, LEARNING_REMOVAL_SUBJECT);
    }).catch((error: unknown): LearningPublish => ({ kind: "failed", detail: messageOf(error) }));
    if (result.kind === "failed") logFailure("学習した文字変換の記録の削除", { 詳細: result.detail });
    const done = result.kind === "pushed" || result.kind === "unchanged";
    this.windows.removed(done);
    return done;
  }

  private publish(root: string, edits: readonly LearningEdit[], message: string, allow?: () => Promise<boolean>): Promise<LearningPublish> {
    return publishLearning(root, edits, this.run, {
      message,
      ...(allow ? { allow } : {}),
      removeFile: async (file) => {
        await vscode.workspace.fs.delete(path.toUri(file), { useTrash: false });
      },
    });
  }

  private async turnOn(): Promise<void> {
    await this.write("on");
    await this.receiveAll();
  }

  private on(): boolean {
    return this.deps.state.get(SWITCH_KEY) === "on";
  }

  /** 覚えられなければ投げる（入にしたつもりで切のまま、切にしたつもりで入のままにしない） */
  private async write(value: "on" | "off"): Promise<void> {
    await this.deps.state.update(SWITCH_KEY, value);
  }

  private async statusOf(place: Place): Promise<LearningStatus> {
    if ((await readText(path.join(place.work.folderPath, EDITOR_SHARE_MANIFEST_PATH))) !== undefined) return "editor_copy";
    const repo = await this.repoStatus(place.root);
    return repo === "private" && !(await this.uidOf(place)) ? "no_uid" : repo;
  }

  private async repoStatus(root: string): Promise<LearningStatus> {
    const ref = await (this.deps.repoOf ?? ((at) => this.repoOf(at)))(root);
    if (!ref) return "local";
    const token = await this.deps.token(false);
    if (!token) return "sign_in";
    return (this.deps.check ?? checkLearningRepo)(token, ref);
  }

  /** 送り先の GitHub。読む側と送る側の URL が1つの github.com のリポジトリを指しているときだけ */
  private async repoOf(root: string): Promise<GithubRepoRef | undefined> {
    const upstream = await readUpstream(root, this.run);
    if (!upstream) return undefined;
    const refs = (await readRemoteUrls(root, upstream.remote, this.run)).map(githubComRepoRef);
    const [first] = refs;
    return first && refs.every((ref) => ref?.owner === first.owner && ref.repo === first.repo) ? first : undefined;
  }

  /** 前に同期した GitHub の側に在る記録 */
  private async recordedIn(root: string, places: readonly Place[]): Promise<{ path: string }[]> {
    const files = await listLearningFiles(root, "@{upstream}", this.run).catch(() => []);
    return files.filter((file) => places.some((place) => this.belongs(file.path, place)));
  }

  private belongs(file: string, place: Place): boolean {
    const folder = `${place.prefix}${LEARNING_DIRECTORY}`;
    return file.startsWith(folder) && !file.slice(folder.length).includes("/");
  }

  private async uidOf(place: Place): Promise<string | undefined> {
    return learningWorkUid((await readText(path.join(place.work.folderPath, ".aiwriter", "config.json"))) ?? "");
  }

  private async placeOf(work: WorkEntry): Promise<Place | undefined> {
    const located = await this.run(["rev-parse", "--show-toplevel", "--show-prefix"], work.folderPath, 15_000);
    const [root = "", prefix = ""] = located.stdout.split(/\r?\n/);
    return located.code === 0 && root ? { work, root, prefix } : undefined;
  }

  private async placesIn(root: string): Promise<Place[]> {
    const places = await Promise.all(buildSyncTarget(root, this.deps.works()).works.map((work) => this.placeOf(work)));
    // 作品のフォルダーの中に別のリポジトリが在る形は、この置き場の分ではない
    return places.filter((place): place is Place => place !== undefined && path.isSameFolder(place.root, root)).map((place) => ({ ...place, root }));
  }

  private inOrder<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

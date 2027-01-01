// ログの書き先：作品が定まらない——札は機械に1枚で、どの作品の話でもないので
// いま向いているログ（無ければ保管庫）へ書く（窓の札と同じ扱い）
import * as vscode from "vscode";
import * as path from "../core/paths";
import {
  AiQueueAbortError,
  acquireCall,
  acquireRun,
  activeCallCount,
  currentRunLabel,
  currentRunScope,
  pendingCallCount,
  runScopeAvailable,
  setRunScopeCarrier,
} from "../core/aiSequence";
import {
  setLocalAiGate,
  type LocalAiGate,
  type LocalAiGateRequest,
  type LocalAiHold,
} from "../core/localAiGate";
import {
  LOCAL_AI_INTERRUPT_FILE,
  LOCAL_AI_LAST_SEND_FILE,
  LOCAL_AI_LEASE_DIRECTORY,
  LOCAL_AI_LEASE_FILE,
  LOCAL_AI_RUN_LEASE_FILE,
  holderPhrase,
  leaseWaitingMessage,
  type LeaseRecord,
} from "../core/localAiLease";
import { CrossProcessTurn } from "../core/localAiCrossTurn";
import {
  LOAD_WAIT_RECHECK_MS,
  LoadCheckSchedule,
  externalLoadMessage,
  probeExternalLoad,
  readOllamaPsWith,
  type ExternalLoadJudgement,
} from "../core/gpuLoad";
import {
  loadedPeers,
  ollamaReading,
  peerLoadSummary,
  peerLoadWarning,
  peerWaitMessage,
  peersToWatch,
  readJsonWith,
  readLmStudioLoaded,
  readStrataLoaded,
  settleStrataReading,
  strataEngineRunning,
  type LoadedPeer,
  type PeerAiId,
  type PeerLoad,
  type PeerReading,
} from "../core/localAiPeerLoad";
import { canRunProcesses, isWindowsHost, randomUuid } from "../core/runtime";
import { logLine } from "../core/logger";
import { localFetch } from "../ai/fetchTimeouts";
import { strataAuthHeaders, strataEndpoint } from "../ai/strataProvider";
import { lmstudioEndpoint } from "../ai/lmstudioProvider";
import { isLoopbackEndpoint } from "../core/loopbackHost";
import { globalStorageRoot } from "./globalStoragePath";
import {
  isLocalLmStudioEndpoint,
  isLocalOllamaEndpoint,
  ollamaEndpoint,
} from "./aiConnectivity";
import { withCancellableProgress } from "../views/progress";
import { currentRunControl, type RunControl } from "./localAiRunControl";

/**
 * 手元のAI（Ollama・LM Studio）の重複起動を見張る（設計書6.76.1・6.76.2）。
 * 作者の依頼（2026-09-25）「重複起動が疑われるときは、負荷の原因が管理下に
 * あるときはキューを管理し、管理下にない場合は警告を出す」。
 *
 * 1. **管理下（別の窓・開発ホスト・MCP サーバー）**：保管庫の札
 *    （`core/localAiCrossTurn.ts`。一括処理のまとまりと1回の送信の2段）で
 *    順番を取る。**一括処理どうしは窓をまたいで待ち、相談などの単発は別の窓の
 *    一括処理のチャンクの合間に入る**（同じ窓の中と同じ扱い。6.76 の決めごと13）。
 *    待っているあいだは「別の窓の「〜」の完了を待っています…」と出し、中止できる
 * 2. **管理外（ほかのアプリ）**：札を新しく取ったとき（と、持ち続けているあいだは
 *    5分ごと）に GPU の負荷を見て、高ければ［待つ］［このまま送る］［やめる］を問う
 * 3. **もう一方の手元AI（Ollama と Strata）**：2 と同じ間合いで、**先に**相手がモデルを
 *    載せているかを口へ聞き、載せていれば同じ3つを問う（6.76.2 の11番。作者の指示
 *    2026-12-18「ollamaとstrataが同時に使われないよう札の管理を拡大させてください」）
 *
 * **ブラウザ版では動かさない**（手元のAIを使わない。`canRunProcesses()`）。
 * Node の部品（`core/localAiLeaseNode.ts`）は**動的 import**で持ってくる
 * （CLAUDE.md 規則7）。
 *
 * **失敗しても本来の処理を止めない。** 札が扱えない・nvidia-smi が無い・遅い
 * ときは、今までどおり送る（ログには残す）。
 */

/** 進捗の報告先。`views/progress` が渡してくる形と同じ */
type ProgressReporter = vscode.Progress<{ message?: string; increment?: number }>;

/** 待たずに取るとき（`tryHold`）、相手の分からない札にかける長さの上限（ミリ秒） */
const TRY_HOLD_TIMEOUT_MS = 3_000;

/** 札を持たずに来た単発の呼び出しの名乗り（相談・紹介文など） */
const SINGLE_CALL_LABEL = "AIへの単発の問い合わせ";

/**
 * 自前で出す待ちの表示の題（作者の裁定「題を短くする」、2026-10-23）。
 *
 * 待ちの文（「別の窓（…）の「…」の完了を待っています…」）は本文として出すので、
 * 題には同じ文を使わない。ステータスバーは「題: 本文」と並べるため、同じ文を
 * 渡すと2回並んで読みにくかった。一括処理の進捗へ出すときは題を使わない
 */
const WAIT_DISPLAY_TITLE = "手元のAIの順番待ち";

/**
 * 待っているあいだの表示。一括処理の中なら**その進捗**へ、そうでなければ
 * 中止ボタン付きの進捗を自前で出す。
 */
interface WaitDisplay {
  readonly report: (message: string) => void;
  readonly close: () => void;
}

function openWaitDisplay(
  title: string,
  abort: () => void,
  control: RunControl | undefined,
  hasSignal: boolean
): WaitDisplay {
  // **一括処理の中止ボタンが待ちへ届くときだけ**、その進捗へ出す。届かない
  // （合図を渡してこない呼び出し）なら自前で出す——止められない待ちを作らない
  if (control && hasSignal) {
    return { report: control.report, close: () => undefined };
  }
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let reporter: ProgressReporter | undefined;
  let pending: string | undefined;
  void withCancellableProgress(title, async (progress, token) => {
    reporter = progress;
    if (pending) progress.report({ message: pending });
    token.onCancellationRequested(abort);
    await done;
  });
  return {
    report: (message) => {
      if (reporter) reporter.report({ message });
      else pending = message;
    },
    close: () => finish(),
  };
}

/** 中止の合図を2つ束ねる（呼び出し元の合図と、こちらの表示の中止ボタン） */
function combinedAbort(signal: AbortSignal | undefined): AbortController {
  const controller = new AbortController();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", () => controller.abort(), { once: true });
  return controller;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AiQueueAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AiQueueAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

type NodeParts = typeof import("../core/localAiLeaseNode.js");

/**
 * この送信は一括処理の1チャンクか、単発か。
 *
 * 一括処理の本体は `features/aiTurn.ts` が印（`withinRunScope`）を持たせて
 * 走らせるので、印があれば一括処理である。**印の仕組みが入っていない**
 * （Node の部品を読み込む前の一瞬）ときは、0.86.13 までと同じく
 * 「このプロセスで一括処理が札を持っているか」で見分ける（相談も一括処理に
 * 見えて、別の窓の一括処理を待つ——今までと同じで、悪くはならない）。
 */
function runOfThisCall(): string | undefined {
  if (runScopeAvailable()) return currentRunScope();
  return currentRunLabel();
}

class ExtensionLocalAiGate implements LocalAiGate {
  private leaseLoading: Promise<CrossProcessTurn | undefined> | undefined;
  private node: NodeParts | undefined;
  private readonly schedule = new LoadCheckSchedule();
  /** nvidia-smi が入っていない機械。**以後は呼ばない** */
  private nvidiaSmiMissing = false;
  /** 同じ理由のログを繰り返さない（札が壊れているとチャンクごとに出てしまう） */
  private readonly loggedReasons = new Set<string>();

  constructor(
    private readonly storageRoot: string,
    private readonly windowName: string | undefined
  ) {}

  private logOnce(message: string): void {
    if (this.loggedReasons.has(message)) return;
    this.loggedReasons.add(message);
    logLine(message);
  }

  lease(): Promise<CrossProcessTurn | undefined> {
    this.leaseLoading ??= (async () => {
      try {
        const node = await import("../core/localAiLeaseNode.js");
        this.node = node;
        // 一括処理の本体に印を持たせる仕組み（`aiTurn.ts` が使う）
        setRunScopeCarrier(node.createRunScopeCarrier());
        const directory = path.join(this.storageRoot, LOCAL_AI_LEASE_DIRECTORY);
        const log = (message: string): void => logLine(message);
        return new CrossProcessTurn(
          {
            send: node.nodeLeaseEnvironment(path.join(directory, LOCAL_AI_LEASE_FILE), log),
            run: node.nodeLeaseEnvironment(path.join(directory, LOCAL_AI_RUN_LEASE_FILE), log),
            interrupt: node.nodeLeaseEnvironment(
              path.join(directory, LOCAL_AI_INTERRUPT_FILE),
              log
            ),
            lastSend: node.nodeLeaseFileOps(path.join(directory, LOCAL_AI_LAST_SEND_FILE)),
          },
          {
            pid: node.currentPid(),
            host: "extension",
            token: randomUuid(),
            ...(this.windowName ? { windowName: this.windowName } : {}),
          },
          {
            // **一括処理の札（6.76）を持っている間は、まとまりの札を離さない**
            // （別の窓の一括処理と交互に流さない）。送信の札は合間ごとに離す
            keepRunWhile: () => currentRunLabel() !== undefined,
            onIdle: () => this.schedule.leaseDropped(),
          }
        );
      } catch (error) {
        logLine(
          "手元のAIの順番待ち（ほかの窓との札）を用意できませんでした。今までどおり送ります：" +
            (error instanceof Error ? error.message : String(error))
        );
        return undefined;
      }
    })();
    return this.leaseLoading;
  }

  async enter(request: LocalAiGateRequest): Promise<() => void> {
    const lease = await this.lease();
    if (!lease) return () => undefined;

    const run = runOfThisCall();
    const kind = run !== undefined ? "run" : "single";
    const label = run ?? SINGLE_CALL_LABEL;
    // **単発は一括処理の進捗へ出さない。** 一括処理の最中に押した相談の待ちを
    // 一括処理の進捗へ出すと、GPU の警告の［やめる］で一括処理まで止めてしまう
    const control = kind === "run" ? currentRunControl() : undefined;
    const abort = combinedAbort(request.signal);
    let display: WaitDisplay | undefined;
    const onWait = (holder: LeaseRecord): void => {
      const message = leaseWaitingMessage(holder);
      display ??= openWaitDisplay(
        WAIT_DISPLAY_TITLE,
        () => abort.abort(),
        control,
        request.signal !== undefined
      );
      display.report(message);
      logLine(
        `${message}（こちらは「${label}」、${request.providerId} の ${request.model}。` +
          `相手はプロセス ${holder.pid}、${holder.startedAt} から）`
      );
    };

    let entry;
    try {
      entry = await lease.enter(label, { kind, signal: abort.signal, onWait });
    } finally {
      display?.close();
    }

    if (entry.kind === "unavailable") {
      this.logOnce(
        `手元のAIの順番待ち（ほかの窓との札）を使えないので、そのまま送ります：${entry.reason}`
      );
      return entry.release;
    }
    if (entry.waitedFor) {
      logLine(
        `${holderPhrase(entry.waitedFor)}の完了を${Math.round(entry.waitedMs / 1000)}秒待って、` +
          `「${label}」を送ります。`
      );
      // 一括処理の進捗には待ち文言が残っているので、進み始めたことを出す
      if (control && request.signal) control.report("順番が来ました。続けます…");
    }

    try {
      await this.checkExternalLoad(request, entry.fresh, abort, control);
    } catch (error) {
      entry.release();
      throw error;
    }
    return entry.release;
  }

  async tryHold(label: string): Promise<LocalAiHold> {
    const lease = await this.lease();
    if (!lease) return { kind: "unavailable", reason: "順番待ちの記録を用意できませんでした" };

    /*
      **この窓を先に見る。** 札はプロセスに1枚で、同じ窓が持っていれば素通りするため、
      札だけでは自分の窓の処理中が分からない。ここから2つの `acquire` を呼ぶまでは
      `await` を挟まない——空いているのを見たあとで割り込まれないように
    */
    const running = currentRunLabel();
    if (running !== undefined) return { kind: "busy", who: `この窓の「${running}」` };
    if (activeCallCount() > 0 || pendingCallCount() > 0 || lease.holdsSend() || lease.holdsRun()) {
      return { kind: "busy", who: "この窓のAIの処理" };
    }
    const taking = [acquireRun(label), acquireCall()];
    const leaves = await Promise.all(taking);
    const leaveWindow = (): void => {
      for (const leave of leaves) leave();
      this.runEnded();
    };

    const abort = new AbortController();
    let holder: LeaseRecord | undefined;
    const timer = setTimeout(() => abort.abort(), TRY_HOLD_TIMEOUT_MS);
    try {
      // 一括処理として入る。単発の形だと、別の窓の一括処理の合間に入ってしまう
      const entry = await lease.enter(label, {
        kind: "run",
        signal: abort.signal,
        onWait: (record) => {
          holder ??= record;
          abort.abort();
        },
      });
      if (entry.kind === "unavailable") {
        leaveWindow();
        return { kind: "unavailable", reason: entry.reason };
      }
      return {
        kind: "held",
        release: () => {
          entry.release();
          leaveWindow();
        },
      };
    } catch (error) {
      leaveWindow();
      if (error instanceof AiQueueAbortError) {
        return { kind: "busy", who: holder ? holderPhrase(holder) : "別の窓か外部AIの処理" };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  runEnded(): void {
    void this.leaseLoading?.then((lease) => lease?.runEnded());
  }

  async dispose(): Promise<void> {
    const lease = await this.leaseLoading;
    await lease?.dispose();
  }

  private async sendsToThisMachine(providerId: string): Promise<boolean> {
    try {
      if (providerId === "ollama") return await isLocalOllamaEndpoint();
      if (providerId === "lmstudio") return await isLocalLmStudioEndpoint();
      // Strata はこちらから起動しないので、起動の道具（Node 専用）を読まずに宛先だけで決める
      if (providerId === "strata") return isLoopbackEndpoint(strataEndpoint());
    } catch {
      // 分からなければ見ない（空振りの警告を出さない側へ倒す）
    }
    return false;
  }

  /** 負荷を測る。**失敗したら undefined**（今までどおり送る） */
  private async probe(
    providerId: string
  ): Promise<ExternalLoadJudgement | undefined> {
    const node = this.node;
    if (!node) return undefined;
    const lease = await this.leaseLoading;
    try {
      const result = await probeExternalLoad(providerId, {
        // **直前に管理下の誰かが送り終えたばかりなら、使用率の名残で騒がない**
        // （別の窓・MCP・この窓。台帳が読めなければ今までどおり）
        ...(lease ? { lastManagedSendEndedMs: () => lease.lastSendEndedMs() } : {}),
        runNvidiaSmi: async () => {
          if (this.nvidiaSmiMissing) return undefined;
          const smi = await node.runNvidiaSmi();
          if (smi.kind === "ok") return smi.stdout;
          if (smi.kind === "missing") this.nvidiaSmiMissing = true;
          else this.logOnce(`nvidia-smi を読めませんでした：${smi.reason}`);
          return undefined;
        },
        // Ollama の読み込みは、Ollama へ送るときも LM Studio へ送るときも見る
        // （どちらのときも「ほかのアプリ」の側に数えるか決めるのに要る）
        readOllamaPs: () =>
          readOllamaPsWith((signal) =>
            localFetch(`${ollamaEndpoint().replace(/\/+$/, "")}/api/ps`, { signal }, 2000)
          ),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      return result;
    } catch (error) {
      this.logOnce(
        `GPU の負荷を確かめられませんでした：${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  /**
   * 管理外の負荷を見て、高ければ作者に問う（設計書6.76.2）。
   *
   * **札を持ってから見る。** 札が取れた＝管理下の誰も送っていない、なので、
   * そのとき GPU が忙しいなら原因は管理の外にある。ただし**管理下の誰かが
   * 送り終えた直後は、使用率に生成の名残が出る**ので、その数秒は使用率の線を
   * 見ない（台帳 `last-send.json` の時刻で見分ける。`MANAGED_SEND_SETTLE_MS`）。
   */
  private async checkExternalLoad(
    request: LocalAiGateRequest,
    fresh: boolean,
    abort: AbortController,
    control: RunControl | undefined
  ): Promise<void> {
    const now = Date.now();
    if (!this.schedule.due(now, fresh)) return;
    this.schedule.checked(now);

    // **宛先がこの機械でなければ、この機械の GPU を見ても意味が無い**
    // （別の機械の Ollama を使っている作者もいる）
    if (!(await this.sendsToThisMachine(request.providerId))) return;

    /*
      **もう一方の手元AIを先に見て、窓を出したらこの回は GPU の窓へ進まない**（同じ回に
      2つ重ねない）。相手が載せていれば GPU のメモリの線もたいてい越えるが、相手の名前と
      空け方を言えるほうが作者は次の一手を取りやすい
    */
    if (await this.checkPeerLoad(request, abort, control)) return;

    const judgement = await this.probe(request.providerId);
    if (!judgement) return;
    logLine(`手元のAIへ送る前の負荷：${judgement.summary}`);
    if (!judgement.external) return;

    const choice = await vscode.window.showWarningMessage(
      "手元のAIへ送信する前に確認してください。",
      {
        modal: true,
        detail:
          `${externalLoadMessage(judgement)}\n\n` +
          "このまま送信すると、遅くなったり、メモリが足りずにモデルを読み込めなかったりします。",
      },
      "待つ",
      "このまま送る",
      "やめる"
    );
    logLine(`GPU の負荷の警告：「${choice ?? "閉じた"}」が選ばれました。`);

    if (choice === "このまま送る") {
      this.schedule.snooze(Date.now());
      return;
    }
    if (choice === "待つ") {
      await this.waitForLoadToDrop(request, abort, control);
      return;
    }
    // ［やめる］と、閉じた（Esc）とき。**一括処理なら、その処理の中止ボタンと
    // 同じ道で止める**——機能側は token の中止だけを「作者が止めた」と読む
    control?.cancel();
    throw new AiQueueAbortError("GPU の負荷が高いため、送信を中止しました。");
  }

  /**
   * もう一方の手元AIがモデルを載せていないかを見て、載せていれば作者に問う
   * （設計書6.76.2 の11番）。**窓を出したら true**（この回は GPU の窓を出さない）。
   *
   * 読めない相手（動いていない・断られた・Strata でないサーバーが答えた）は
   * 「載せていない」とみなして窓を出さない。ログには1行残す（どれも読めなかった回は同じ文を一度だけ）。
   */
  private async checkPeerLoad(
    request: LocalAiGateRequest,
    abort: AbortController,
    control: RunControl | undefined
  ): Promise<boolean> {
    const loads = await this.readPeerLoads(request.providerId);
    if (loads.length === 0) return false;
    // **相手がどれも読めなかった（入れていない・起動していない）回は、同じ文を一度だけ書く。**
    // Strata を入れていない作者のログに、実行のたびに「読めませんでした」が積もらないように
    const line = `手元のAIへ送る前の相手：${peerLoadSummary(loads)}`;
    if (loads.every((load) => load.reading.kind !== "loaded" && load.reading.kind !== "idle")) this.logOnce(line);
    else logLine(line);
    const loaded = loadedPeers(loads);
    if (loaded.length === 0) return false;

    const warning = peerLoadWarning(request.providerId, loaded);
    const choice = await vscode.window.showWarningMessage(
      warning.message,
      { modal: true, detail: warning.detail },
      "待つ",
      "このまま送る",
      "やめる"
    );
    logLine(`もう一方の手元のAIの警告：「${choice ?? "閉じた"}」が選ばれました。`);

    if (choice === "このまま送る") {
      // GPU の窓と同じ間合いで黙る（その実行のあいだと、少なくとも10分）
      this.schedule.snooze(Date.now());
      return true;
    }
    if (choice === "待つ") {
      await this.waitForPeerToUnload(request, abort, control, loaded);
      return true;
    }
    // ［やめる］と、閉じた（Esc）とき。GPU の窓と同じく、一括処理ならその中止の道で止める
    control?.cancel();
    throw new AiQueueAbortError(
      "もう一方の手元のAIがモデルを読み込んでいるため、送信を中止しました。"
    );
  }

  /** 宛先から見た相手を、この機械にいるものだけ読む。**投げない**（失敗は「読めない」に直す） */
  private async readPeerLoads(providerId: string): Promise<PeerLoad[]> {
    try {
      const endpoints: Record<PeerAiId, string> = {
        ollama: ollamaEndpoint(),
        lmstudio: lmstudioEndpoint(),
        strata: strataEndpoint(),
      };
      const loads: PeerLoad[] = [];
      for (const peer of peersToWatch(providerId, endpoints)) {
        // **別の機械の相手が載せていても、この機械の GPU は埋まらない**
        if (!(await this.sendsToThisMachine(peer))) continue;
        loads.push({ peer, reading: await this.readPeer(peer, endpoints[peer]) });
      }
      return loads;
    } catch (error) {
      logLine(
        "もう一方の手元のAIを確かめられませんでした。今までどおり送ります：" +
          (error instanceof Error ? error.message : String(error))
      );
      return [];
    }
  }

  private async readPeer(peer: PeerAiId, endpoint: string): Promise<PeerReading> {
    try {
      const base = endpoint.replace(/\/+$/, "");
      if (peer === "ollama") {
        return ollamaReading(
          await readOllamaPsWith((signal) => localFetch(`${base}/api/ps`, { signal }, 2000))
        );
      }
      if (peer === "strata") {
        // **鍵の見出しは Strata にだけ付ける**（ほかの相手へ Strata の鍵を送らない。6.123）
        const headers = await strataAuthHeaders();
        const read = await readJsonWith((signal) =>
          localFetch(`${base}/models`, { signal, headers }, 2000)
        );
        if (!read.ok) return { kind: "unreadable", reason: read.reason };
        const reading = readStrataLoaded(read.json);
        // **一覧が loaded と答えたときだけ、エンジンが居るかを確かめる**（自動で下ろしたあとも
        // loaded と答え続けるため。`settleStrataReading`）
        return reading.kind === "loaded"
          ? settleStrataReading(reading, await this.strataEngineRunning())
          : reading;
      }
      // LM Studio の自前の口（設定は `…/v1` の口なので、末尾の /v1 を落とす）
      const read = await readJsonWith((signal) =>
        localFetch(`${base.replace(/\/v1$/i, "")}/api/v0/models`, { signal }, 2000)
      );
      return read.ok ? readLmStudioLoaded(read.json) : { kind: "unreadable", reason: read.reason };
    } catch (error) {
      return {
        kind: "unreadable",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Strata のエンジンが動いているか。**分からなければ undefined**（一覧の答えをそのまま使う）。
   * Windows 以外は、プロセスの名前と下ろしたあとの様子を確かめていないので見ない
   */
  private async strataEngineRunning(): Promise<boolean | undefined> {
    if (!this.node || !isWindowsHost()) return undefined;
    const list = await this.node.listStrataEngine();
    const running = list.kind === "ok" ? strataEngineRunning(list.stdout) : undefined;
    if (running === undefined) {
      const reason = list.kind === "ok" ? "プロセスの一覧が空でした" : list.reason;
      this.logOnce(
        `Strata のエンジンが動いているかを確かめられませんでした（${reason}）。モデルの一覧の答えだけで見ます。`
      );
    }
    return running;
  }

  /**
   * ［待つ］：相手が下ろすまで間を置いて見直す（GPU の負荷の［待つ］と同じ間合い）。
   * Strata は、作者がアプリで解除するか、使わずにいて自動で下ろすまで続く（中止はできる）。
   */
  private async waitForPeerToUnload(
    request: LocalAiGateRequest,
    abort: AbortController,
    control: RunControl | undefined,
    initial: readonly LoadedPeer[]
  ): Promise<void> {
    const display = openWaitDisplay(
      "もう一方の手元のAIが空くのを待っています",
      () => abort.abort(),
      control,
      request.signal !== undefined
    );
    const started = Date.now();
    let loaded = initial;
    try {
      while (loaded.length > 0) {
        display.report(peerWaitMessage(loaded));
        await sleepAbortable(LOAD_WAIT_RECHECK_MS, abort.signal);
        const loads = await this.readPeerLoads(request.providerId);
        loaded = loadedPeers(loads);
        if (loaded.length === 0) {
          logLine(
            `もう一方の手元のAIが空いたので送ります（${Math.round((Date.now() - started) / 1000)}秒待ちました）` +
              (loads.length > 0 ? `：${peerLoadSummary(loads)}` : "")
          );
        }
      }
    } finally {
      display.close();
    }
  }

  private async waitForLoadToDrop(
    request: LocalAiGateRequest,
    abort: AbortController,
    control: RunControl | undefined
  ): Promise<void> {
    const display = openWaitDisplay(
      "GPU の負荷が下がるのを待っています",
      () => abort.abort(),
      control,
      request.signal !== undefined
    );
    const started = Date.now();
    try {
      for (;;) {
        display.report("ほかのアプリの GPU の負荷が下がるのを待っています…");
        await sleepAbortable(LOAD_WAIT_RECHECK_MS, abort.signal);
        const judgement = await this.probe(request.providerId);
        // 測れなくなったら待つ理由も無い（今までどおり送る）
        if (!judgement || !judgement.external) {
          logLine(
            `GPU の負荷が下がったので送ります（${Math.round((Date.now() - started) / 1000)}秒待ちました）` +
              (judgement ? `：${judgement.summary}` : "")
          );
          return;
        }
      }
    } finally {
      display.close();
    }
  }
}

/**
 * 起動時に一度だけ呼ぶ。戻り値を `context.subscriptions` へ入れる
 * （閉じるときに札を消す。消せなくても、プロセスが居なくなれば相手が奪える）。
 */
export function startLocalAiGate(
  context: vscode.ExtensionContext
): vscode.Disposable | undefined {
  if (!canRunProcesses()) return undefined;
  const gate = new ExtensionLocalAiGate(
    globalStorageRoot(context),
    vscode.workspace.name ?? undefined
  );
  setLocalAiGate(gate);
  // **先に読み込んでおく。** 一括処理か単発かを見分ける印の仕組みは Node の部品に
  // あり、最初の送信まで待つと、起動直後に始めた一括処理が印を持たずに走る
  void gate.lease();
  return {
    dispose: () => {
      setLocalAiGate(undefined);
      setRunScopeCarrier(undefined);
      void gate.dispose().catch(() => undefined);
    },
  };
}

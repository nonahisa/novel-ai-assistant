// ログの書き先：呼ぶ側が向ける——実行前の確認は、AI機能が作品のログへ向けたあとに呼ばれる
import * as vscode from "vscode";
import type {
  AIProvider,
  ConnectionTestResult,
} from "../ai/types";
import { lmstudioEndpoint } from "../ai/lmstudioProvider";
import { strataEndpoint } from "../ai/strataProvider";
import { prepareLmStudioModel } from "../ai/registry";
import { canRunProcesses } from "../core/runtime";
import { paidUsageNotice } from "../core/paidUsageNotice";
import { confirmAiOf } from "../core/confirmMemory";
import {
  AI_RETRY_BUTTON,
  AI_SETTINGS_BUTTON,
  aiUnavailableButtons,
  aiUnavailableMessage,
  grayReasonOfFailure,
} from "../core/aiReachability";
import { logStep } from "../core/logger";
import { quietAiSinkFor } from "../core/suiteAiSignals";
import { withProgress } from "../views/progress";
import { confirmRun, notifyDone, type ConfirmWork } from "../views/notify";
import {
  confirmLocalAiHost,
  isLocalAiHostApproved,
  type LocalAiTarget,
} from "./localAiHostApproval";

/**
 * AIへの疎通確認と、手元で動くAI（Ollama・LM Studio）の起動導線。
 *
 * 設定資料の抽出・誤字脱字検知など、AIを繰り返し呼ぶ機能で共通に使う。
 * 抽出機能側にあったものをそのまま切り出しただけで、中身は変えていない。
 *
 * **`ai/ollamaLauncher.ts` と `ai/lmstudioLauncher.ts` は動的importで
 * 持ってくる。** どちらも `node:child_process` を静的importしている
 * Node専用のファイルで、このファイル自体はどのAIプロバイダでも通る道
 * （`extractCharacters.ts` 経由でブラウザ版にも必要）なので、静的import
 * すると巻き込んでしまう（設計書5.8.5）。呼ぶのはOllama・LM Studioを
 * 選んでいるときだけなので、ブラウザでは実際には呼ばれない。
 */

/**
 * AIを呼び始める前に疎通を確認する。
 *
 * Ollamaが起動していない・ネットワークが切れている場合、
 * 確認せずに走らせると全チャンクが同じ理由で失敗するだけなので、
 * 開始前に止めて作者に理由と対処を伝える。
 */
export async function confirmProviderReachable(
  provider: Pick<AIProvider, "id" | "testConnection"> &
    Partial<Pick<AIProvider, "displayName">>,
  /** 確認できないときに出す文言に埋め込む、実行しようとしている処理名 */
  actionLabel: string,
  /**
   * これから使うモデル。**LM Studioをこの場から起こしたときに要る。**
   *
   * サーバーが止まっている状態では `ensureConfigured` の読み込みが素通りする
   * （読み込み状況を聞けないため）。起こしたあとに誰も読み込まないと、
   * LM Studioが自分の既定（短い文脈）で載せ、**入力が黙って切り捨てられる**。
   * 分からないときは省いてよい（そのときは読み込みをJITに任せる）。
   */
  model?: string
): Promise<boolean> {
  // **手元のAIの宛先が PC の外なら、接続の確認より先に訊く**（2026-11-21）。
  // 確認の要求も外のホストへ出るので、断られたら何も送らない
  if (!(await confirmLocalAiDestination(provider.id))) return false;

  // testConnection を持たないプロバイダは確認をスキップする（実行自体は妨げない）
  if (typeof provider.testConnection !== "function") return true;

  for (;;) {
    let result: ConnectionTestResult;
    try {
      result = await withProgress("AIに接続できるか確認しています…", () =>
        provider.testConnection()
      );
    } catch (error) {
      // testConnection 自体が落ちた場合も「接続できない」として扱う
      result = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    // **通じているときは、ここでは読み込まない。**
    // AI機能の入口（`ai/registry.ts` の `ensureConfigured`）が必ず先に通り、
    // そこで済んでいる。読み込みが要るのは**この画面から起こしたとき**だけ
    // で、その場合は下の「LM Studioを起動」の枝で行う
    if (result.ok) return true;

    /*
      **文とボタンは、灰色の項目を押したときと同じ**（設計書6.120。作者の決め
      2026-11-30）。理由は種別（`kind`）と「未設定」の印だけから決め、分からない
      失敗は「届かない」として扱う（今までどおり再試行できる）。
      2行目にはプロバイダの言い分を残す（何が起きたかの手がかり。ログにも残す）
    */
    const reason = grayReasonOfFailure(result) ?? "unreachable";
    logStep(
      `AIの届き具合：${actionLabel}の前の確認で届きませんでした` +
        `（種別：${result.kind ?? (result.notConfigured ? "未設定" : "不明")}）\n${result.message}`
    );
    /*
      **校正のまとめ実行の段なら、知らせを出して待たずに、まとめ実行へ理由を渡す**
      （設計書6.120.7）。理由は上の種別から決めたもの（文から当てない）。言い分は
      上でログへ残してある
    */
    const quiet = quietAiSinkFor({ providerId: provider.id });
    if (quiet) {
      quiet({ reason, aiName: provider.displayName, during: false });
      return false;
    }
    // 手元で動くAIなら、この場から起動できる。別マシンを指しているときと
    // ブラウザ版では、押しても必ず失敗するので選択肢自体を出さない
    const startLabel =
      reason === "unreachable" ? await localStartLabel(provider.id) : undefined;

    const action = await vscode.window.showWarningMessage(
      `${aiUnavailableMessage(actionLabel, provider.displayName, reason)}\n${result.message}`,
      ...aiUnavailableButtons(reason, startLabel)
    );

    if (action === "Ollamaを起動") {
      const started = await startOllamaWithProgress();
      if (!started) continue; // 失敗理由は起動側で通知済み。再度この警告へ戻る
      continue; // 起動できたので疎通を確認し直す
    }
    if (action === "LM Studioを起動") {
      const started = await startLmStudioWithProgress();
      if (!started) continue; // 失敗理由は起動側で通知済み。再度この警告へ戻る

      /*
        **起こした直後に、モデルを読み込む。**

        `ensureConfigured` は既に通っているが、そのときサーバーは止まって
        いた——読み込み状況を聞けないので `unknown_model` で素通りしている。
        ここで読み込まないと、このあとの生成でLM StudioがJITで載せ、
        **LM Studio側の既定（短い文脈）**になる。設定 `contextWindow` には
        前回保存した長い値（131072など）が残っているので、その長さで
        チャンクを切ったまま送り、**入力が黙って切り捨てられる。**

        `registry` の覚え（30秒）はここでは効かない。覚えているのは
        「読み込み済みと確かめた」ことだけで、起動前に見たのは
        「聞けなかった」だからである。
      */
      if (model) await prepareLmStudioModel(model, undefined, actionLabel);
      continue; // 起動できたので疎通を確認し直す
    }
    if (action === AI_RETRY_BUTTON) continue;
    if (action === AI_SETTINGS_BUTTON) {
      // AI がまだ無いときの［AIの設定］と同じ行き先（AI の選び方の窓。`novelai.setupAI`）
      await vscode.commands.executeCommand("novelai.setupAI");
    }
    return false;
  }
}

/**
 * この場から起動できるなら、そのボタンの文言。できなければ undefined。
 *
 * **サービス名を決め打ちしない。** 使っているのがLM Studioなのに
 * 「Ollamaを起動」と出ては、押しても何も起きない
 * （Geminiを使っているのに「Claudeの…」と出た不具合と同じ形）。
 */
export async function localStartLabel(
  providerId: string
): Promise<string | undefined> {
  if (providerId === "ollama") {
    return (await isLocalOllamaEndpoint()) ? "Ollamaを起動" : undefined;
  }
  if (providerId === "lmstudio") {
    return (await isLocalLmStudioEndpoint()) ? "LM Studioを起動" : undefined;
  }
  return undefined;
}

/**
 * 手元のAI（Ollama・LM Studio・Strata）の宛先が PC の外なら、初回だけ確かめる
 * （`features/localAiHostApproval.ts`。設計書6.78の17）。ほかのプロバイダは素通り。
 *
 * 疎通確認も料金の確認も通らずに本文を送る入口（提案パネルの再チェック）が直に呼ぶので外へ出す
 */
export async function confirmLocalAiDestination(providerId: string): Promise<boolean> {
  const target = localAiTargetOf(providerId);
  return target ? confirmLocalAiHost(target) : true;
}

/**
 * 訊かずに、送ってよいと分かっているか（この PC の中か、前に［送る］と答えたホスト）。
 * **作者が頼んでいない処理**（独り言）が使う——頼まれていないのに真ん中の窓は出せないので、
 * 分からなければ送らずに黙る。ほかのプロバイダは true
 */
export function localAiDestinationKnownSafe(providerId: string): boolean {
  const target = localAiTargetOf(providerId);
  return target ? isLocalAiHostApproved(target) : true;
}

function localAiTargetOf(providerId: string): LocalAiTarget | undefined {
  if (providerId === "ollama") {
    return {
      displayName: "Ollama",
      settingKey: "novelai.ollama.endpoint",
      endpoint: ollamaEndpoint(),
    };
  }
  if (providerId === "lmstudio") {
    return {
      displayName: "LM Studio",
      settingKey: "novelai.lmstudio.endpoint",
      endpoint: lmstudioEndpoint(),
    };
  }
  // Strata も手元のAI。宛先が PC の外なら、Ollama・LM Studio と同じく初回に訊く（設計書6.78の17）
  if (providerId === "strata") {
    return {
      displayName: "Strata",
      settingKey: "novelai.strata.endpoint",
      endpoint: strataEndpoint(),
    };
  }
  return undefined;
}

export function ollamaEndpoint(): string {
  return vscode.workspace
    .getConfiguration("novelai")
    .get<string>("ollama.endpoint", "http://localhost:11434");
}

export async function isLocalOllamaEndpoint(): Promise<boolean> {
  const { isLocalEndpoint } = await import("../ai/ollamaLauncher.js");
  return isLocalEndpoint(ollamaEndpoint());
}

export async function isLocalLmStudioEndpoint(): Promise<boolean> {
  // ブラウザ版では外部プロセスを起こせない。Node専用のファイルを
  // 読み込む前に確かめる（読み込んだ時点で落ちるため）
  if (!canRunProcesses()) return false;
  const { isLocalEndpoint } = await import("../ai/lmstudioLauncher.js");
  return isLocalEndpoint(lmstudioEndpoint());
}

/** LM Studioのサーバーを起動し、応答するまで進捗を出しながら待つ */
export async function startLmStudioWithProgress(): Promise<boolean> {
  const { describeStartFailure, startLmStudioServer } = await import(
    "../ai/lmstudioLauncher.js"
  );
  const outcome = await withProgress(
    "LM Studioのサーバーを起動しています…",
    () =>
      startLmStudioServer({
        endpoint: lmstudioEndpoint(),
        cliPath: vscode.workspace
          .getConfiguration("novelai")
          .get<string>("lmstudio.cliPath", ""),
      })
  );

  if (outcome.ok) {
    notifyDone("LM Studioのサーバーを起動しました。");
    return true;
  }

  // コマンドが見つからないときは、場所を指定できる場所まで連れて行く。
  // 「設定で指定してください」と言うだけでは、どこにあるのか分からない
  if (outcome.reason === "not_installed") {
    const action = await vscode.window.showWarningMessage(
      describeStartFailure(outcome),
      "設定を開く",
      "閉じる"
    );
    if (action === "設定を開く") {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "novelai.lmstudio.cliPath"
      );
    }
    return false;
  }

  await vscode.window.showWarningMessage(describeStartFailure(outcome));
  return false;
}

/** Ollamaを起動し、応答するまで進捗を出しながら待つ */
export async function startOllamaWithProgress(): Promise<boolean> {
  const { describeStartFailure, startOllama } = await import(
    "../ai/ollamaLauncher.js"
  );
  const outcome = await withProgress("Ollamaを起動しています…", () =>
    startOllama({
      endpoint: ollamaEndpoint(),
      executablePath: vscode.workspace
        .getConfiguration("novelai")
        .get<string>("ollama.executablePath", ""),
    })
  );

  if (outcome.ok) {
    notifyDone("Ollamaを起動しました。");
    return true;
  }

  // 実行ファイルが見つからない場合は、その場で選んでもらえるようにする
  if (outcome.reason === "not_installed") {
    const action = await vscode.window.showWarningMessage(
      describeStartFailure(outcome),
      "実行ファイルを選択",
      "閉じる"
    );
    if (action === "実行ファイルを選択") {
      await vscode.commands.executeCommand("novelai.selectOllamaExecutable");
    }
    return false;
  }

  await vscode.window.showWarningMessage(describeStartFailure(outcome));
  return false;
}

/**
 * 有料のAIを使う前に、料金がかかることを知らせて確認を取る。
 *
 * **無料（Ollama）のときは何も出さない。** 毎回確認を挟むと、
 * ローカルで気軽に試す使い方が成り立たなくなる。
 *
 * 抽出（`extractCharacters`）や誤字脱字検知（`checkTypos`）は、
 * 処理するチャンク数からトークン量を見積もった独自の案内を出している。
 * こちらは**見積もりの材料が無い操作**（相談・プロット逆算など、
 * 1回で終わるもの）のための共通の確認である。
 *
 * @returns 実行してよければ true
 */
export async function confirmPaidUsage(
  provider: AIProvider,
  options: {
    /** 何をするか。「作品紹介文の生成」など */
    actionLabel: string;
    model: string;
    /** AIを何回呼ぶか。分かるときだけ添える（窓の3行目に入る） */
    calls?: number;
    /**
     * 送るもの。**短い名詞で**（窓の2行目「送るもの：…」に入る）。
     * 本文を送る機能は字数を入れる——作者が量を見て決めるため
     */
    sends: string;
    /** 本文を送らない機能は true（2行目に「（本文は送りません）」が付く） */
    bodyNotSent?: boolean;
    /**
     * 機能ごとの補足（「この確認はこの画面で一度だけです」「本文は書き換えません」）。
     * **窓の本文には出さず、［詳しく］へ入る**
     */
    more?: readonly string[];
    /**
     * 「以降は訊かない」を出すときの覚え書きの id
     * （`core/confirmMemory.ts`。渡さなければ訊き方は今までどおり）
     */
    remember?: { id: string };
    /**
     * どの作品に対する実行か。**作品そのもの**を渡す（`confirmRun` の `work`）。
     * 確認の文の1行目に題名が出て、推し量った作品なら「以降は訊かない」を
     * 覚えていても訊く
     */
    work?: ConfirmWork;
  }
): Promise<boolean> {
  // 料金の確認だけを通る機能（提案の画面・AIチューニング）もあるので、ここでも見る。
  // 一度「送る」と答えたホストは覚えているので、疎通確認のあとで2度は訊かない
  if (!(await confirmLocalAiDestination(provider.id))) return false;
  if (!provider.isPaid) return true;

  // **行の中身は `core/paidUsageNotice.ts` の1か所**（外から頼まれた実行の
  // 確認、設計書6.87.22 も同じ行を出す。写すと片方だけ言い回しがずれる）
  // 窓の本文は3行（どこへ・何を・いくら）。モデル名と料金の細かい断りは［詳しく］へ
  const notice = paidUsageNotice(provider.displayName, options.model, {
    sends: options.sends,
    bodyNotSent: options.bodyNotSent,
    calls: options.calls,
    more: options.more,
  });

  // **訊き方は `confirmRun` に寄せる。** 「以降は訊かない」の出し方を
  // 2か所に書くと、片方だけ直したときに振る舞いが割れる
  return confirmRun(`${options.actionLabel}を実行しますか`, "実行", {
    detail: notice.lines.join("\n"),
    more: notice.more,
    // **送る先のAIを覚え書きに添える**——別の有料AIへ替えたら、覚えていても訊き直す
    // （判断は `views/notify.ts`。ここで足すので、`ai.paid.*` の呼び出し側は id だけでよい）
    remember: options.remember
      ? { id: options.remember.id, ai: confirmAiOf(provider, options.model) }
      : undefined,
    work: options.work,
  });
}

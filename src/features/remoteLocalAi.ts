import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { localFetch } from "../ai/fetchTimeouts";
import { endpointHostKey } from "../core/loopbackHost";
import {
  LOCAL_AI_ENDPOINT_SETTING,
  LOCAL_AI_KIND_LABELS,
  NO_REMOTE_REGISTERED,
  checkRemoteLocalAi,
  endpointForRegistered,
  parseTailscaleAddress,
  registeredAddressOf,
  remoteCheckText,
  remoteLocalAiLabel,
  replacementNotice,
  type LocalAiKind,
  type RemoteCheckFetch,
  type RemoteLocalAiCheck,
} from "../core/remoteLocalAi";
import { strataApiKeyAskPrompt } from "../core/strataChat";
import { getStrataApiKey, setStrataApiKey, strataAuthHeaders } from "../ai/strataProvider";
import { validateApiKeyFormat } from "../ai/types";
import { forgetLocalAiHost, rememberLocalAiHost } from "./localAiHostApproval";
import { withProgress } from "../views/progress";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";

/**
 * ［パソコンの登録］［接続の確認］［登録の解除］（別のパソコンの Ollama・LM Studio を Tailscale で使う。
 * 決まりは `core/remoteLocalAi.ts`、設計書6.78の18）。
 *
 * **登録は宛先の設定そのものを書き換える**（作者の答え「代わりに使う」）。送る道（provider）は
 * 何も変えずに、設定の値だけで送り先が替わる——頼みの組み立てと答えの読み取りは、この PC の
 * Ollama・LM Studio と同じ `core/ollamaChat`・`core/lmstudioChat` を通る（`num_ctx` などの決まりも同じ）。
 *
 * 画面と設定と通信は引数で受ける（単体テストから本物の通信へ出さないため）。
 */

const KINDS: readonly LocalAiKind[] = ["ollama", "lmstudio", "strata"];

export interface RemoteLocalAiDeps {
  /** その種類の宛先の設定（いま効いている値） */
  readEndpoint(kind: LocalAiKind): string | undefined;
  /** 書く。`undefined` で設定を消す（既定＝この PC へ戻る） */
  writeEndpoint(kind: LocalAiKind, value: string | undefined): Promise<void>;
  fetcher: RemoteCheckFetch;
  pickKind(kinds: readonly LocalAiKind[], title: string): Promise<LocalAiKind | undefined>;
  /** 住所を入れてもらう。`validate` が文を返すあいだは確定できない */
  inputAddress(validate: (value: string) => string | undefined): Promise<string | undefined>;
  /** 真ん中の確認の窓。`button` が押されたら true */
  confirm(message: string, detail: string, button: string): Promise<boolean>;
  info(message: string): void;
  error(message: string): void;
  progress<T>(title: string, task: () => Promise<T>): Promise<T>;
  rememberHost(endpoint: string): Promise<void>;
  forgetHost(endpoint: string): Promise<void>;
  /**
   * その種類へ付ける鍵の見出し（Strata だけ。`strataAuthHeaders`）。無ければ見出しを付けない。
   * 2026-12-18、作者の頼み「StrataのAPIキーの欄を足してください」
   */
  authHeaders?(kind: LocalAiKind): Promise<Record<string, string> | undefined>;
  /** 鍵で断られたときに鍵を訊いて保管庫へ置く。置いたら true（取りやめたら false） */
  askApiKey?(kind: LocalAiKind): Promise<boolean>;
}

/**
 * 一覧を訊く。**Strata に鍵で断られたら、その場で鍵を訊いて1回だけ確かめ直す**
 * （AIの設定の「断られたときだけ訊く」と同じ。取りやめたら断られた結果のまま）
 */
async function checkWithKey(deps: RemoteLocalAiDeps, kind: LocalAiKind, url: string): Promise<RemoteLocalAiCheck> {
  const once = async () =>
    deps.progress("接続を確認しています…", async () =>
      checkRemoteLocalAi(kind, url, deps.fetcher, await deps.authHeaders?.(kind))
    );
  const first = await once();
  if (first.kind !== "keyRejected" || !deps.askApiKey) return first;
  if (!(await deps.askApiKey(kind))) return first;
  return once();
}

const REGISTER = "登録";

/** ［パソコンの登録］。登録したら true */
export async function registerRemoteLocalAi(deps: RemoteLocalAiDeps): Promise<boolean> {
  const kind = await deps.pickKind(KINDS, "パソコンの登録");
  if (!kind) return false;

  const typed = await deps.inputAddress((value) => {
    const parsed = parseTailscaleAddress(value);
    return parsed.ok ? undefined : parsed.reason;
  });
  if (typed === undefined || typed.trim().length === 0) return false;
  const parsed = parseTailscaleAddress(typed);
  if (!parsed.ok) {
    deps.error(parsed.reason);
    return false;
  }

  // **確かめてから登録する。** つながらない住所を登録すると、次に機能を走らせたときに
  // 全部の話で同じ理由の失敗を見ることになる
  const check = await checkWithKey(deps, kind, parsed.url);
  if (check.kind !== "ok") {
    deps.error(remoteCheckText(check));
    return false;
  }

  const current = deps.readEndpoint(kind);
  const replaced = replacementNotice(kind, current, parsed.url);
  const label = remoteLocalAiLabel(kind, parsed.url);
  const ok = await deps.confirm(
    `${label} を登録しますか？`,
    [
      remoteCheckText(check),
      ...(replaced ? [replaced] : []),
      // 外へ送る断りは残す（実装スタイル「画面の説明」の例外）
      `${LOCAL_AI_KIND_LABELS[kind]}を使う機能の本文は、このパソコンの代わりに、登録したパソコンへ送信します。`,
    ].join("\n"),
    REGISTER
  );
  if (!ok) return false;

  const endpoint = endpointForRegistered(kind, parsed.url);
  await deps.writeEndpoint(kind, endpoint);
  // **登録の窓で送り先を見て答えている**ので、最初の送信でもう一度訊かない
  await deps.rememberHost(endpoint);
  if (current && replaced) await forgetUnusedHost(deps, current, kind, endpoint);
  deps.info(`${label} を登録しました。`);
  return true;
}

/** ［接続の確認］。登録した宛先へモデルの一覧を訊くだけ（本文は送らない） */
export async function checkRegisteredRemoteLocalAi(deps: RemoteLocalAiDeps): Promise<void> {
  const picked = await pickRegistered(deps, "接続の確認");
  if (!picked) return;
  const check = await checkWithKey(deps, picked.kind, picked.url);
  const text = `${remoteLocalAiLabel(picked.kind, picked.url)}：${remoteCheckText(check)}`;
  if (check.kind === "ok") deps.info(text);
  else deps.error(text);
}

/** ［登録の解除］。その種類の宛先の設定を消して、この PC へ戻す。解除したら true */
export async function unregisterRemoteLocalAi(deps: RemoteLocalAiDeps): Promise<boolean> {
  const picked = await pickRegistered(deps, "登録の解除");
  if (!picked) return false;
  const endpoint = deps.readEndpoint(picked.kind) ?? endpointForRegistered(picked.kind, picked.url);
  await deps.writeEndpoint(picked.kind, undefined);
  await forgetUnusedHost(deps, endpoint, picked.kind);
  deps.info(
    `${remoteLocalAiLabel(picked.kind, picked.url)} の登録を解除しました。` +
      `${LOCAL_AI_KIND_LABELS[picked.kind]}はこのパソコンのものを使います。`
  );
  return true;
}

/** 登録のある種類を選ぶ。1つならそれ、無ければ「ありません」を出して undefined */
async function pickRegistered(
  deps: RemoteLocalAiDeps,
  title: string
): Promise<{ kind: LocalAiKind; url: string } | undefined> {
  const registered = KINDS.flatMap((kind) => {
    const url = registeredAddressOf(kind, deps.readEndpoint(kind));
    return url ? [{ kind, url }] : [];
  });
  if (registered.length === 0) {
    deps.info(NO_REMOTE_REGISTERED);
    return undefined;
  }
  if (registered.length === 1) return registered[0];
  const kind = await deps.pickKind(
    registered.map((entry) => entry.kind),
    title
  );
  return registered.find((entry) => entry.kind === kind);
}

/**
 * 覚えたホストを外す。**もう一方の種類が同じホスト＋口を使っていれば残す**
 * （同じパソコンで Ollama と LM Studio を `tailscale serve` の別の口に出していても、
 * 口が同じなら1つの鍵なので、片方の解除でもう片方が訊き直されないように）
 */
async function forgetUnusedHost(
  deps: RemoteLocalAiDeps,
  endpoint: string,
  kind: LocalAiKind,
  keep?: string
): Promise<void> {
  const key = endpointHostKey(endpoint);
  if (keep && endpointHostKey(keep) === key) return;
  const other = KINDS.find((entry) => entry !== kind);
  const otherEndpoint = other ? deps.readEndpoint(other) : undefined;
  if (otherEndpoint && endpointHostKey(otherEndpoint) === key) return;
  await deps.forgetHost(endpoint);
}

/** 製品で使う形（設定・窓・手元の AI へ投げる口） */
export function vscodeRemoteLocalAiDeps(): RemoteLocalAiDeps {
  const config = () => vscode.workspace.getConfiguration("novelai");
  return {
    readEndpoint: (kind) => config().get<string>(LOCAL_AI_ENDPOINT_SETTING[kind]),
    // 宛先の設定は `machine` スコープ（作品フォルダーからは書けない）なので、利用者の設定へ書く
    writeEndpoint: async (kind, value) => {
      await config().update(LOCAL_AI_ENDPOINT_SETTING[kind], value, vscode.ConfigurationTarget.Global);
    },
    // 手元の AI と同じ口（VS Code の差し替えた fetch を通さない。`fetchTimeouts.ts`）
    fetcher: localFetch,
    pickKind: async (kinds, title) => {
      const picked = await showQuickPickKeepingFocus(
        [
          ...kinds.map((aiKind) => ({ label: LOCAL_AI_KIND_LABELS[aiKind], aiKind })),
          cancelItem(),
        ],
        { title }
      );
      return picked && !isCancelItem(picked) && "aiKind" in picked ? picked.aiKind : undefined;
    },
    inputAddress: (validate) =>
      askText({
        title: "パソコンの登録",
        prompt: "Tailscale の住所",
        placeHolder: "https://mypc.tail1234.ts.net",
        validateInput: (value) => (value.trim().length === 0 ? undefined : validate(value)),
      }),
    confirm: async (message, detail, button) =>
      (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button,
    info: (message) => void vscode.window.showInformationMessage(message),
    error: (message) => void vscode.window.showErrorMessage(message),
    progress: (title, task) => Promise.resolve(withProgress(title, () => task())),
    rememberHost: rememberLocalAiHost,
    forgetHost: forgetLocalAiHost,
    // Strata の鍵は AIの設定と同じ保管庫・同じ見出し（`ai/strataProvider.ts`）
    authHeaders: async (kind) => (kind === "strata" ? strataAuthHeaders() : undefined),
    askApiKey: async (kind) => {
      if (kind !== "strata") return false;
      const key = await askText({
        title: "Strata の APIキー",
        prompt: strataApiKeyAskPrompt((await getStrataApiKey()) !== undefined),
        placeHolder: "Strata の APIキー",
        password: true,
        ignoreFocusOut: true,
        validateInput: validateApiKeyFormat,
      });
      if (!key) return false;
      await setStrataApiKey(key);
      return true;
    },
  };
}

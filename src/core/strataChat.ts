import {
  isLmStudioEmbeddingModel,
  llamaServerModels,
  parseOpenAiModelEntries,
  summarizeLmStudioModel,
  type LmStudioModelSummary,
} from "./lmstudioChat";
import { STRATA_PORT_NOT_FOUND_NOTE } from "./strataPortDiscovery";

/**
 * Strata（手元の推論エンジン）の口の読み方と、出し直しの決まり
 * （vscode に頼らない部品。設計書6.123）。
 *
 * 作者の頼み（2026-12-17）「統合をstrata対応してください」。Strata は GPU と CPU で
 * 分担して大きな MoE モデルを一般の PC で動かすエンジンで、起動すると
 * **OpenAI 互換の口**（既定 `http://127.0.0.1:8080/v1`、鍵は "none"）が立つ。
 *
 * ## 口の細部は決め打ちしない
 *
 * 分かっているのは「OpenAI 互換の口が立つ」ことだけで、`/v1/models` の形、
 * JSON スキーマで出力を縛れるか、文脈長の指定のしかた、道具（tools）に
 * 応じるかは、手元の資料に無い（この PC に Strata は無く、確かめていない）。そこで:
 *
 * - **文脈長は、口が教えてくれたときだけ使う。** llama.cpp の server と同じ形
 *   （`/v1/models` の `meta.n_ctx`・`/props` のスロットあたりの長さ）で返れば、
 *   LM Studio の欄と同じ読み方（`llamaServerModels`）で拾う。返らなければ
 *   呼ぶ側が作者の設定（`novelai.strata.contextWindow`）か安全側の既定へ落とす。
 *   **学習時の最大（`n_ctx_train`）は使わない**——実際に読み込んだ長さより大きく
 *   見積もると、入力が黙って切り捨てられる
 * - **文脈長を送る欄は無い**（Ollama の `num_ctx` に当たるものが OpenAI 互換の口には無い）。
 *   長さは Strata を起こすときに決まるので、送る量はこちらの見積もり（上の長さ）で抑える
 * - **任意の指定は、断られたら1つずつ外して出し直す**（`nextStrataFieldToDrop`）。
 *   どれが駄目かを文から当てにいかない（実装ルール5）。覚えない（毎回、全部を付けて送る）
 *
 * 通信・設定・ログは呼ぶ側（`ai/strataProvider.ts`）が持つ。
 */

/** Strata の既定の接続先（記事の既定。設定 `novelai.strata.endpoint` と揃える） */
export const STRATA_DEFAULT_ENDPOINT = "http://127.0.0.1:8080/v1";

/**
 * 断られたときに外してよい指定。**外す順に並べてある。**
 *
 * 形式の強制（`response_format`）を最後にしたのは、いちばん答えの形に効くから。
 * 思考を切る指定2つ（llama.cpp の server が読む `chat_template_kwargs` と、
 * `reasoning_effort`）と温度は、無くても答えそのものは返る。
 */
export const STRATA_OPTIONAL_FIELDS = [
  "reasoning_effort",
  "chat_template_kwargs",
  "temperature",
  "response_format",
] as const;

export type StrataOptionalField = (typeof STRATA_OPTIONAL_FIELDS)[number];

/**
 * 断られた要求から、次に外す指定。外せるものが残っていなければ undefined。
 *
 * - サーバーが名指しした欄（`named`）がまだ本文にあれば、それを外す
 * - 名指しが無ければ、`STRATA_OPTIONAL_FIELDS` の順で、本文に残っている最初の1つ
 *
 * **名指しの見分けは呼ぶ側**（`isUnsupportedParameter`。LM Studio と同じ判定）。
 * ここではエラー文を読まない——名指しが無くても順に外して試すので、
 * 文の書き方に左右されない。
 */
export function nextStrataFieldToDrop(
  body: Readonly<Record<string, unknown>>,
  named?: StrataOptionalField
): StrataOptionalField | undefined {
  if (named !== undefined && body[named] !== undefined) return named;
  return STRATA_OPTIONAL_FIELDS.find((field) => body[field] !== undefined);
}

/**
 * `/v1/models` と（読めれば）`/props` の答えから、選べるモデルの一覧を作る。
 * **埋め込み用のモデルは選ばせない。** 名前の順に並べる。
 *
 * 長さ・大きさは llama.cpp の server と同じ形で返ったときだけ入る。入らなければ
 * `loadedContextLength` が undefined のまま（呼ぶ側が設定値へ落とす）。
 */
export function readStrataModels(
  modelsJson: unknown,
  propsJson: unknown
): LmStudioModelSummary[] {
  const native = llamaServerModels(modelsJson, propsJson);
  return parseOpenAiModelEntries(modelsJson)
    .filter((entry) => !isLmStudioEmbeddingModel(entry.id, native?.get(entry.id)))
    .map((entry) => summarizeLmStudioModel(entry.id, native?.get(entry.id)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * つながらなかったときの知らせ（次の一手を1つ）。
 *
 * **理由はエラー文から当てない**（実装ルール5）。呼ぶ側は失敗の種別が
 * 「つながらない」（`not_running`）のときだけこれを使い、ほかの種別では
 * Strata の言い分をそのまま添える。
 *
 * - この PC の中を指しているなら、Strata のアプリを起こしてモデルを読み込んでもらう。
 *   作者はアプリ版を使う（2026-12-18）ので、ターミナル版の起こし方（`strata launch`）は短く添えるだけ
 *   （前は START-HERE.bat を案内していたが、アプリ版には無い）
 * - ほかのパソコンを指しているなら、そちらで Strata が動いているかと宛先を確かめてもらう
 *
 * @param searchedLogs 起動の記録から今の口を探したが見つからなかった（`ai/strataPortRecovery.ts`）。
 *   探したことを言っておかないと、作者が港を調べて書き直しにいく
 */
export function strataNotRunningMessage(
  endpoint: string,
  onThisMachine: boolean,
  searchedLogs = false
): string {
  if (!onThisMachine) {
    return `Strata に接続できませんでした（${endpoint}）。接続先のパソコンで Strata が動いているかと、接続先の設定を確認してください。`;
  }
  return (
    `Strata が動いていません（${endpoint}）。` +
    (searchedLogs ? STRATA_PORT_NOT_FOUND_NOTE : "") +
    "Strata のアプリを起動して、モデルを読み込んでから、もう一度お試しください。" +
    "（ターミナル版なら strata launch で起動します）"
  );
}

/**
 * 遅い・失敗したときに添える、メモリの案内（次の一手を1つ）。
 *
 * Strata は GPU と CPU に分けて大きな MoE を載せるので、VRAM も RAM も大きく使う
 * （作者の PC は VRAM 8GB で、12GiB 向けのモデルを試す予定。2026-12-17）。
 * 遅い・答えが返らない原因がメモリだと**決めつけない**（実装ルール5）ので、
 * 「〜と動くことがあります」と言い、効きそうな一手を1つだけ出す:
 *
 * - ほかの手元AIが動いていれば、それを閉じる（同じメモリを取り合っている。いちばん効く）
 * - 動いていなければ、小さいモデルを選ぶ（サーバー側のエラーのときだけ。時間切れには
 *   「タイムアウトを延ばす」の一手がもう付くので、呼ぶ側が重ねない）
 *
 * @param othersRunning いま答える、ほかの手元AIの名前（`runningOtherLocalAis`）
 */
export function strataMemoryHint(othersRunning: readonly string[]): string {
  if (othersRunning.length > 0) {
    const names = othersRunning.join("・");
    return (
      `${names}も動いています。Strata はメモリを大きく使うため、` +
      `使わないほうの${names}を閉じてメモリを空けると動くことがあります。`
    );
  }
  return "Strata はメモリを大きく使います。メモリが足りないときは、小さいモデルを選ぶと動くことがあります。";
}

/**
 * メモリの案内を添える失敗か。**種別と状態番号だけで決める**（文は読まない）。
 *
 * 時間切れ・書き続けて締め切りを越えた・サーバー側のエラー（5xx）。
 * つながらない・中止・要求の形を断られた（4xx）には添えない——メモリと関係が薄く、
 * 添えると本当に効く一手（起動する・指定を直す）が埋もれる。
 */
export function strataFailureNeedsMemoryHint(kind: string, status: number | undefined): boolean {
  if (kind === "timeout" || kind === "output_deadline") return true;
  return kind === "bad_response" && status !== undefined && status >= 500;
}

/*
  ## APIキー（任意。作者の頼み 2026-12-18「StrataのAPIキーの欄を足してください」）

  アプリ版の Strata は「アプリを接続」の画面で APIキーを作れる。作ると口は
  `Authorization: Bearer <キー>` を求め、違えば 401 を返す。作らなければキー無しで答える。
  そこで**キーは任意**にし、無いときはこれまでどおり "none" を送る（記事の使い方と同じ）。
*/

/** キーを作る場所（入力の窓と知らせに添える） */
export const STRATA_API_KEY_WHERE =
  "キーは Strata のアプリの「アプリを接続」の画面で「APIキーを作成」を押すと作れます。";

/**
 * Strata へ付ける鍵の見出し。**見出しの組み立てはここ1つ**（一覧・生成・ほかの手元AIの
 * 確かめ・［パソコンの登録］が同じものを使う）。キーが無ければ "none"
 */
export function strataAuthorization(key: string | undefined): Record<string, string> {
  const trimmed = key?.trim();
  return { Authorization: `Bearer ${trimmed ? trimmed : "none"}` };
}

/** 鍵で断られた状態番号か（401・403）。**状態番号だけで決める**（文は読まない。実装ルール5） */
export function isStrataKeyRejection(status: number | undefined): boolean {
  return status === 401 || status === 403;
}

/**
 * 鍵で断られたときの知らせの頭。**キーの値は入れない。**
 * 次の一手（「APIキーを確認して再登録」）は種別から付く（`recoveryForAIError`）ので、ここは何が起きたかだけ
 */
export function strataKeyRejectedMessage(hasKey: boolean, status: number): string {
  return hasKey
    ? `Strata が、入れてある APIキーを受け付けませんでした（HTTP ${status}）。`
    : `Strata に APIキーが設定されています（HTTP ${status}）。この拡張機能には、まだ Strata の APIキーが入っていません。`;
}

/** 断られたときに出す入力の窓の説明 */
export function strataApiKeyAskPrompt(hadKey: boolean): string {
  return (
    (hadKey
      ? "Strata が、入れてある APIキーを受け付けませんでした。Strata のアプリの APIキーを入力し直してください。"
      : "Strata に APIキーが設定されています。Strata のアプリの APIキーを入力してください。") + STRATA_API_KEY_WHERE
  );
}

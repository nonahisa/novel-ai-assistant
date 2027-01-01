import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { OllamaEmbeddingProvider, DEFAULT_EMBEDDING_MODEL } from "../ai/ollamaEmbedding";
import { embeddingModelName, isVectorSearchEnabled } from "./vectorSearch";
import { pullOllamaModel, shortenProgress } from "../core/packageInstall";
import { withCancellableProgress } from "../views/progress";
import { cancelItem } from "../views/dialogs";
import { notifyDone, whenNoticePicked } from "../views/notify";
import { findAction } from "../core/actionTree";

/**
 * 意味検索（ベクトルDB）のセットアップ案内。
 *
 * ## 何を案内するか
 *
 * 1. これは何で、入れると何が変わるか
 * 2. **入れなくても検索は良くなること**（語句一致だけでも動く）
 * 3. かかるもの（1.2GBの取得・作品ごとの索引づくり・数MBの置き場所）
 * 4. 取得の実行と、設定の切り替え
 *
 * ## 決め打ちしない
 *
 * モデル名は設定から読む。新しい埋め込みモデルは次々出るので、
 * 案内文にも「既定は bge-m3」と書くだけにして、
 * 作者が変えたらそちらを案内する。
 */

/**
 * 索引づくりへ進むボタン（作者の判断 2026-11-01）。
 *
 * **名前は命令の題（詳細メニューの木の名前）にそろえる**（作者の判断 2026-11-02）。
 * 動作の言葉（「索引を作る」）にしていたが、パレットや設定の説明で同じ操作を
 * 探すときに名前が違って見つけにくい。木から引けないときの控えの名前も同じ字
 */
const BUILD_INDEX_COMMAND = "novelai.buildVectorIndex";
const buildIndexLabel = (): string =>
  findAction(BUILD_INDEX_COMMAND)?.label ?? "検索索引作成／更新";

/**
 * 意味検索を使えるようにしたあとの知らせ。**押せる道を付ける**（作者の判断 2026-11-01）。
 *
 * 以前は「作品を選んで『検索用の索引を作る』を実行してください」と言うだけで、
 * その名前の操作はどこにも無かった（命令の題は別の名前で、詳細メニューからも
 * 外してある。設計書6.56.3）。ボタンの名前は命令の題にそろえる（2026-11-02。上の `buildIndexLabel`）。
 * 作品は索引づくりの側が訊く。**返事を待たない**（押さずに置いてもよい次の一手）
 */
export function announceVectorSearchReady(head: string): void {
  whenNoticePicked(
    vscode.window.showInformationMessage(
      `${head}相談で使うには、作品ごとに検索索引が必要です。`,
      buildIndexLabel()
    ),
    async (picked) => {
      if (picked !== buildIndexLabel()) return;
      await vscode.commands.executeCommand(BUILD_INDEX_COMMAND);
    },
    { label: "意味検索の準備のあとの索引づくり" }
  );
}

interface Step {
  label: string;
  detail: string;
  run: () => Promise<void>;
}

export async function setupVectorSearch(): Promise<void> {
  const model = embeddingModelName();
  const provider = new OllamaEmbeddingProvider();
  const check = await provider.check();
  const enabled = isVectorSearchEnabled();

  const state = check.ok
    ? `いま：使える状態です（モデル ${model}）`
    : `いま：まだ使えません（${check.error.message}）`;
  const switchState = enabled ? "設定：入" : "設定：切";

  const steps: Step[] = [];

  if (!check.ok) {
    steps.push({
      label: `1. 埋め込みモデル「${model}」を取り寄せる`,
      detail:
        model === DEFAULT_EMBEDDING_MODEL
          ? "約1.2GB。日本語を含む多言語向けのモデルです"
          : "設定で指定されているモデルです",
      run: async () => {
        // **終わりを待って、そのまま入にする。** ターミナルへ流すと
        // 終了を拡張機能が知れず、作者に実行し直しを頼むことになる
        const outcome = await withCancellableProgress(
          `${model} を取得しています（約1.2GB）`,
          async (progress, token) =>
            pullOllamaModel(model, {
              onLine: (line) => {
                if (token.isCancellationRequested) return;
                progress.report({ message: shortenProgress(line) });
              },
            })
        );
        if (outcome.kind === "failed") {
          vscode.window.showErrorMessage(`取得に失敗しました。${outcome.detail}`);
          return;
        }
        await vscode.workspace
          .getConfiguration("novelai")
          .update("vectorSearch.enabled", true, vscode.ConfigurationTarget.Global);
        announceVectorSearchReady("意味検索を使えるようにしました。");
      },
    });
  }

  steps.push({
    label: enabled ? "設定を切にする（語句一致だけで動かす）" : "設定を入にする",
    detail: enabled
      ? "性能の低いパソコンでは、切にしたほうが軽く動きます"
      : "作品ごとに索引を作れるようになります",
    run: async () => {
      await vscode.workspace
        .getConfiguration("novelai")
        .update(
          "vectorSearch.enabled",
          !enabled,
          vscode.ConfigurationTarget.Global
        );
      if (enabled) {
        notifyDone("意味検索を切りました。相談では語句一致で場面を探します。");
      } else {
        announceVectorSearchReady("意味検索を入にしました。");
      }
    },
  });

  steps.push({
    // 命令の題と同じ名前（作者の判断 2026-11-02）
    label: buildIndexLabel(),
    detail: "変わっていない場面は作り直しません",
    run: async () => {
      await vscode.commands.executeCommand("novelai.buildVectorIndex");
    },
  });

  const picked = await showQuickPickKeepingFocus(
    [
      ...steps.map((step) => ({
        label: step.label,
        detail: step.detail,
        step,
      })),
      cancelItem(),
    ],
    {
      title: "相談で使う「意味検索」の準備",
      placeHolder: `${state} ／ ${switchState}`,
      ignoreFocusOut: true,
    }
  );

  if (picked && "step" in picked) await picked.step.run();
}

/**
 * 何ができるようになるかの説明文。
 *
 * **入れなくても良くなることを先に書く。** 「入れないと使えない」と
 * 誤解させると、非力な機械の作者が諦めてしまう。
 */
export const VECTOR_SEARCH_OVERVIEW = `相談のときに「質問に近い場面」を本文・設定資料・あらすじから探して渡します。

- ***インストールしなくても、質問を使って探すようになります**（語句一致）。追加のものは不要です
- ***インストールすると**、言い換えで質問したときにも見つかりやすくなります
  （例：「妬ましさを感じる場面」→「嫉妬」の場面を見つける）

インストールする場合に必要なもの
- 埋め込みモデルの取得（既定の bge-m3 で約1.2GB。一度だけ）
- 作品ごとの索引づくり（実測：78.5万字・219話で約39秒）
- 容量（同じ作品で約10MB。\`.aiwriter/cache/\` に保存するためGitHubには送信しません）

索引づくりは手元のOllamaで行うため**料金はかかりません**。`;

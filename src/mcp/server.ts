import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SERVER_NAME, SERVER_VERSION } from "./version";
import { mcpGlobalStorage, withStorageNote } from "./globalStorage";
import {
  checkBundleStaleness,
  rememberBundleAtStartup,
  staleBundleLine,
  withStaleNote,
  type BundleStaleness,
} from "./staleness";
import {
  McpToolError,
  describeError,
  mcpToolErrorDetail,
} from "./tools/shared";
import { VALIDATE_NOTE } from "./tools/run";
import {
  recordExternalAccess,
  setExternalClientName,
} from "./tools/accessLog";
import { assertExternalAccessAllowed } from "./tools/permission";
import { EditorModeBlockedError, assertEditorModeAllows } from "./tools/editorGuard";
import {
  localAiSessionKind,
  withLocalAiNotes,
  withLocalAiSession,
} from "./localAiTurn";
import {
  FEATURE_LABELS,
  FEATURE_NAMES,
  type FeatureName,
} from "../core/mcpFeatures";
import { setSamplingHost } from "./tools/sampling";
import { WORK_SCAN_INPUT, workScan } from "./tools/workScan";
import {
  NOVEL_DETECT_INPUT,
  NOVEL_MATERIAL_INPUT,
  NOVEL_PROMPT_INPUT,
  NOVEL_RUN_INPUT,
  NOVEL_VALIDATE_INPUT,
  novelDetect,
  novelMaterial,
  novelPrompt,
  novelRun,
  novelValidate,
  type FeatureCallInput,
} from "./tools/features";
import {
  OLLAMA_GENERATE_INPUT,
  OLLAMA_MODELS_INPUT,
  ollamaGenerate,
  ollamaModels,
  type OllamaGenerateInput,
  type OllamaModelsInput,
} from "./tools/ollama";
import { SETTINGS_PROPOSE_INPUT, novelPropose } from "./tools/propose";
import {
  EXTRACT_COMMIT_INPUT,
  extractCommit,
  type ExtractCommitInput,
} from "./tools/extractCommit";
import {
  SYNOPSIS_COMMIT_INPUT,
  synopsisCommit,
  type SynopsisCommitInput,
} from "./tools/synopsisCommit";
import {
  PENDING_LIST_INPUT,
  pendingListTool,
  type PendingListInput,
} from "./tools/pendingList";
import {
  NOVEL_NOTICE_INPUT,
  novelNotice,
  type NoticeInput,
} from "./tools/notice";
import {
  GUIDE_SPOTLIGHT_INPUT,
  guideSpotlight,
  type SpotlightRequestInput,
} from "./tools/spotlight";
import { mcpMachineName, windowsList } from "./tools/windows";
import {
  OUTBOX_IMPORT_INPUT,
  OUTBOX_PACK_INPUT,
  outboxImport,
  outboxPack,
  type OutboxImportInput,
} from "./tools/outbox";
import {
  NOTICES_RECENT_INPUT,
  noticesRecent,
  type NoticesRecentInput,
} from "./tools/notices";
import { worksList } from "./tools/works";
import { NOVEL_SEARCH_INPUT, novelSearch, type NovelSearchInput } from "./tools/search";
import { NOVEL_READ_INPUT, novelRead, type NovelReadInput } from "./tools/read";
import { aiSettings } from "./tools/aiSettings";
import {
  SETUP_REQUEST_INPUT,
  setupRequest,
  type SetupRequestInput,
} from "./tools/setupRequest";
import {
  RUN_REQUEST_INPUT,
  RUN_RESULT_INPUT,
  runRequest,
  runResult,
  type RunRequestInput,
  type RunResultInput,
} from "./tools/runRequest";
import { COVER_INK_INPUT, coverInk, type CoverInkInput } from "./tools/coverInk";
import {
  SCHEDULE_MILESTONES_INPUT,
  scheduleMilestones,
} from "./tools/scheduleMilestones";
import {
  SETUP_PROMPT_DESCRIPTION,
  SETUP_PROMPT_NAME,
  SETUP_PROMPT_TITLE,
  buildSetupGuide,
} from "./prompts/setupGuide";
import { registerSkills } from "./skills";
/*
  **スキルの本文は束へ埋め込む**（esbuild の text loader）。製品では束を保管庫へ写してから
  起こすので、束からの相対で docs を読む道は届かない。正は docs の雛形1つで、写しを持たない
*/
import NOVEL_ASSIST_BODY from "../../docs/skills/novel-assist.md";

/**
 * Claude Code から、製品のプロンプトと検算をツールとして呼ぶ（設計書6.87.8）。
 *
 * **ここは転送層だけ。** 判断は `tools/*.ts` にあり、単体テストは
 * そちらを直に呼ぶ（`test/unit/mcp/mcpTools.test.ts`）。混ぜると、
 * ツールの中身を確かめるのに stdio を立てなければならなくなる。
 *
 * **道具は28本**（2026-10-16 に読む口 `novel.read`（設計書6.87.24）、0.107 の次の版で `cover.ink`、0.99.19 で `novel.search`、0.72.0 で `novel.notice`、0.75.6 で `guide.spotlight`、
 * 0.75.x で `windows.list`、0.82.1 で `setup.request`、0.83.x で `schedule.milestones`、
 * 0.85.0 で `notices.recent` と `works.list`、0.85.1 で `pending.list`、
 * 0.88 の次の版で `run.request` と `run.result`（設計書6.87.22）、
 * 0.94.7 の次の版で `ai.settings`、0.95.4 の次の版で `novel.extract.commit`、
 * 0.95.5 の次の版で `novel.synopsis.commit`、0.97.11 で `outbox.pack` と `outbox.import`
 * （出先の原稿箱、設計書6.115）を足した。0.66.7 の時点では10本）。
 * ほかに**プロンプトが1つ**（`setup`。Claude Code では `/` から選べる。6.87.18）。
 * 56本あったものを
 * `feature` を引数に取る形へ束ねた——**AI は繋いだ瞬間にこの一覧を読む**ので、
 * 一覧そのものが会話のたびに払う費用だった（44,882字）。
 * 何をするかは `feature`、どこまで原稿が出るかは `runner` が決める。
 *
 * **`vscode` を1つでも静的に import すると、この束は読み込んだ瞬間に落ちる。**
 * `test/unit/cross/mcpReach.test.ts` が、この入口から辿って届かないことを見張る。
 *
 * **読む・測る・提案するだけ**（6.87.7）。原稿も設定資料も書き換えない。
 * **例外は `novel.extract.commit` と `novel.synopsis.commit` の保存だけ**
 * （作者の裁定、2026-10-02）——新しい資料のファイル・まだ無い話のあらすじを
 * 作るだけで、既にある資料・あらすじは書き換えない。
 * **3つ目の例外は `outbox.import`**（設計書6.115）——作者が出先で書いたメモと、
 * 作者自身の採否だけを、製品と同じ部品で本文と提案の置き場へ入れる。
 */

const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

/*
  **起動したときの束の姿を控える**（設計書6.87.15 の柱2の1）。ここで一度
  控えておかないと、あとから「この束は作り直されたか」を問えない。
  `main()` ではなくここで呼ぶのは、**繋ぐ前の状態を控えたい**からである。
*/
rememberBundleAtStartup();

/** 結果をそのまま JSON で返す。失敗は作者に読める日本語で */
function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(error: unknown, staleness?: BundleStaleness): CallToolResult {
  // **握りつぶさない。** 予期しない失敗でも、何が起きたかは必ず返す
  const base =
    error instanceof McpToolError ? error.message : describeError(error);
  /*
    失敗の返事には `note` を足す先が無いので、断り書きは本文の末尾へ付ける。
    **古い束のまま直したはずの不具合を踏んでいる**ことがあり、そのときは
    失敗の理由より先に、束を繋ぎ直すことのほうが効く。
  */
  const message = staleness?.stale
    ? `${base}\n${staleBundleLine(staleness.reason)}`
    : base;
  /*
    **機械の読める中身は、文章のあとに別の text で返す**（2026-10-01、
    不具合17。前提の断りの nextStep）。文章の先頭は変えないので、
    1つ目の text だけを読む呼び出し元は今までどおり動く
  */
  const detail = mcpToolErrorDetail(error);
  return {
    content: [
      { type: "text", text: message },
      ...(detail ? [{ type: "text" as const, text: detail }] : []),
    ],
    isError: true,
  };
}

/**
 * 札に書く名乗り。`feature` のある道具は機能名（「誤字脱字の検知」）、
 * ほかは道具の名前。**VS Code の窓の側では「外部AI（MCP）の「〜」」と出る。**
 */
function sessionLabel(name: string, args: unknown): string {
  const feature =
    typeof args === "object" && args !== null
      ? (args as { feature?: unknown }).feature
      : undefined;
  if (typeof feature === "string" && (FEATURE_NAMES as readonly string[]).includes(feature)) {
    return FEATURE_LABELS[feature as FeatureName];
  }
  return name;
}

/**
 * ツールの中身を1か所で包む。
 *
 * 包む用は3つある。
 *
 * 0. **許可を確かめる**（設計書6.87.10）。**既定は拒否**で、作者が意思確認を
 *    していない作品は1文字も読ませない。道具が動く前に断る
 * 1. **失敗の返し方を揃える**
 * 1.5 **束が古ければ、返事に1行足す**（設計書6.87.15 の柱2の1）。
 *    道具ごとに書かないのは、記録や許可と同じ理由である
 * 2. **外から触られたことを1行残す**（設計書6.87.9）。道具ごとに書くと
 *    新しい道具を足した人が忘れ、**忘れたことは作者には見えない**。
 *    名前をここへ渡しているのはそのためで、渡し忘れは
 *    `test/unit/mcp/mcpAccessLog.test.ts` が止める
 *
 * **成功しても失敗しても残す。** 失敗した試みも、試みには違いない。
 */
function tool<Args>(
  name: string,
  handler: (args: Args) => unknown | Promise<unknown>
): (args: Args, extra?: { signal?: AbortSignal }) => Promise<CallToolResult> {
  return async (args: Args, extra?: { signal?: AbortSignal }) => {
    /*
      **最初に、編集用の写しでは書く道具を断る**（設計書6.87.25・5.6.5。作者の指示
      2026-10-31「MCPサーバの穴ふさぎは実行してください」）。画面の編集者モードと同じく
      許すものを並べる（`core/mcpEditorPolicy.ts`）。作者の作品では何もしない。

      **許可より先に確かめる。** 後にすると、どのみち断る道具なのに許可のノック（6.87.14）が
      出て、編集部に意味の無い許可をさせてしまう。ここが読むのは作品フォルダーの
      印のファイルが在るかどうかだけで、原稿も資料も読まないので、読む前に許可は要らない。

      許可の断りとは記録を分ける——`denied` で残すと、ノックの画面が「許可すれば通る」と
      案内してしまう。失敗として理由ごと、原稿は出ていない（`refused`）として残す
    */
    try {
      assertEditorModeAllows(args, name);
    } catch (error) {
      recordExternalAccess({
        tool: name,
        args,
        ok: false,
        refused: error instanceof EditorModeBlockedError,
        failure: error instanceof McpToolError ? error.message : describeError(error),
      });
      return fail(error, checkBundleStaleness());
    }

    /*
      **次に許可を確かめる**（設計書6.87.10・6.87.14。作者の指示、2026-09-15／16）。
      既定は拒否で、作者が意思確認をしていない作品は1文字も読ませない。
      **許可は接続元ごと・機能ごと**なので、道具の名前と `feature` を渡す
      ——ほかの機能を許していても、この機能は別に許可が要る（0.66.7）。
      **道具が動く前に断る**ので、断られた呼び出しではファイルを開かない。
    */
    try {
      assertExternalAccessAllowed(args, name);
    } catch (error) {
      // **ノックされたことを残す。** 許可した回より、作者が知りたいこと
      recordExternalAccess({ tool: name, args, ok: false, denied: true });
      return fail(error, checkBundleStaleness());
    }

    try {
      /*
        **手元の Ollama へ送るなら、ほかの窓と順番を取る**（設計書6.76.1）。
        チャンクを回す `novel.run` は一括処理として、最初に送るときに
        まとまりの札を取って返るまで持つ。それ以外（1回だけ送るもの）は
        単発として、別の窓の一括処理の合間に入る（`localAiSessionKind`）。
        送らない道具では何も起きない。待ったこと・管理外の負荷の疑い・
        札が無いことは、結果に1行添える（止めない）
      */
      const { value, notes } = await withLocalAiSession(
        sessionLabel(name, args),
        extra?.signal,
        async () => await handler(args),
        localAiSessionKind(name, args)
      );
      // 返り値も渡す（件数を記録へ残す道具がある。中身は写さない）
      recordExternalAccess({ tool: name, args, ok: true, result: value });
      /*
        **保管庫を見つけられず束の親へ落ちたときは、どこを読んだかを添える**
        （2026-10-05。別の機械で `dist/.aiwriter` を読んで登録簿が空だった）
      */
      return ok(
        withStorageNote(
          withStaleNote(withLocalAiNotes(value, notes), checkBundleStaleness()),
          mcpGlobalStorage()
        )
      );
    } catch (error) {
      const result = fail(error, checkBundleStaleness());
      recordExternalAccess({
        tool: name,
        args,
        ok: false,
        failure:
          error instanceof McpToolError ? error.message : describeError(error),
      });
      return result;
    }
  };
}

server.registerTool(
  "mcp.version",
  {
    title: "MCPサーバーのバージョン",
    description:
      "このMCPサーバーのバージョンと、動いている機械の名前（machineName）を返します。" +
      "拡張機能のバージョンとずれていたら、作り直し（npm run build）が要ります。" +
      "窓ごとの拡張機能のバージョンは windows.list で見ます。",
  },
  tool("mcp.version", () => ({
    version: SERVER_VERSION,
    name: SERVER_NAME,
    /*
      **どの機械のサーバーか**（0.83.x、作者の依頼「B2」）。2台で作業すると、
      クライアント（Claude Code）がどちらの機械に繋がっているかを返事から
      読めない。`windows.list` の `machineName` と同じ関数で均す。
      ユーザー名や家のフォルダーの場所は返さない。
    */
    machineName: mcpMachineName(),
    /*
      **呼んでいる相手が何をできるかを返す**（0.64.9）。

      使い道は2つ。①記録（6.87.9）に残る名乗りと突き合わせられる
      ②**`sampling` を名乗るかが分かる**——サーバーからクライアントへ
      「これを考えてほしい」と頼めるかどうかは、**実際に繋いで訊くまで
      分からない**（対応は実装ごとに違う）。外の状態を文書だけで判断しない
      （CLAUDE.md の「繰り返し起きた失敗」4）。

      **名乗りは自己申告**なので、身元の証明ではない。
    */
    client: server.server.getClientVersion() ?? null,
    clientCapabilities: server.server.getClientCapabilities() ?? null,
    /*
      **走っている束が古くないか**（設計書6.87.15 の柱2の1）。`version` は
      束に焼き込まれた写しなので、それ自体では古さが分からない——
      リポジトリの `package.json` と束の更新時刻を突き合わせて初めて分かる。
    */
    bundle: checkBundleStaleness(),
    /*
      **どの保管庫を読んでいるか**（2026-10-05）。source は env（環境変数）・
      bundle（束が保管庫にある）・default（VS Code の既定の保管庫）・
      bundleFallback（見つからず束の親。登録簿や設定が空に見える）
    */
    storage: mcpGlobalStorage() ?? null,
    /*
      **名前が変わったことを、ここで伝える**（0.66.7、設計書6.87.15 の柱1）。
      旧名と新名を並べて持つ（二重管理）ことはしないので、**古い名前で
      呼んだ相手が「そんな道具は無い」だけを受け取る**ことのないようにする。
    */
    renamed:
      "0.66.7 で、呼び出す機能をまとめました（56個 → 10個）。" +
      "typo.run のような名前は無くなり、novel.prompt / novel.validate / novel.run / " +
      "novel.detect / novel.material に feature（typo・proofread など）を渡す形です。" +
      "作者が置いた古い名前の許可は、そのまま効きます。",
  }))
);

server.registerTool(
  "windows.list",
  {
    title: "開いている VS Code の窓と、そのバージョン",
    description:
      "この機械で拡張機能が動いている窓の一覧を返します（拡張機能のバージョン・VS Code のバージョン・" +
      "窓の名前・開いている作品・相談パネルで選んでいる作品（chatWork。id と題）・" +
      "機械の名前・開発ホストか・開いているフォルダー・最後に打ち直した時刻）。" +
      "**読むだけで、作品の中身は読みません。** mcp.version はこのサーバーのバージョンです。",
  },
  /*
    **引数を渡さない。** `folder` を取らないので許可の対象外（`mcp.version` と
    同じ）で、`now` を外から差し込めるのは試験のためだけである。
  */
  tool("windows.list", () => windowsList())
);

server.registerTool(
  "notices.recent",
  {
    title: "拡張機能が出した知らせ（直近）",
    description:
      "この機械で拡張機能が出した知らせ（右下の通知・画面中央の確認）を新しい順に返します" +
      "（文・種類・ボタンの名前・押されたボタン・時刻・どの窓か）。" +
      "since（ISO時刻）・limit・contains（文字の部分一致）・pid（windows.list の窓）で絞れます。" +
      "**読むだけで、作品の中身は読みません。** 文は先頭200字まで（full: true で全文）、記録は7日ぶん。",
    inputSchema: NOTICES_RECENT_INPUT,
  },
  /*
    **`folder` を取らない**ので許可の対象外（`windows.list` と同じ）。
    返すのは知らせの文だけで、作品フォルダーを1つも開かない。
  */
  tool("notices.recent", (args: NoticesRecentInput) => noticesRecent(args))
);

server.registerTool(
  "works.list",
  {
    title: "作品の登録簿（写し）",
    description:
      "拡張機能に登録されている作品の一覧を返します（作品ID・作品名・場所・登録日・書庫に入っているか・" +
      "二重登録）。登録簿は VS Code の中にあるので、拡張機能が書いた写しを読みます（writtenAt が写しの時刻）。" +
      "**読むだけで、作品の中身は読まず、登録簿も書き換えません。**",
  },
  /*
    **引数を渡さない**（`windows.list` と同じ）。作品フォルダーを1つも開かない。
  */
  tool("works.list", () => worksList())
);

server.registerTool(
  "ai.settings",
  {
    title: "AIの設定（割り当てとチューニングの記録）",
    description:
      "いま既定のAI、機能ごとのAIの割り当て（機能→プロバイダ・モデル。拡張機能が書いた写しで、writtenAt が写しの時刻）と、" +
      "AIチューニングの記録（モデルごとの読める長さ・1000字あたりの秒数・誤字脱字の精度の目安・測った日・古い結果の印）を返します。" +
      "**読むだけで、鍵は返さず、作品の中身も読みません。**",
  },
  /*
    **引数を渡さない**（`works.list` と同じ）。作品フォルダーを1つも開かず、
    割り当ても記録も書き換えない。
  */
  tool("ai.settings", () => aiSettings())
);

server.registerTool(
  "novel.scan",
  {
    title: "作品フォルダーを走査する",
    description:
      "本文（`本文/` が無ければ直下）の .txt / .md を読み、話数・サブタイトル・字数を返します。" +
      "合本（1ファイルに複数話）は話ごとに分けます。**読むだけ**です。" +
      "ここで返る相対パスを filePath に使います。" +
      /*
        **前提はここで返す**（設計書6.94、0.67.3）。道具を増やすと一覧が
        太り、繋ぐたびの費用になる。走査はどのみち最初に呼ばれる
      */
      "設定資料・各話あらすじ・プロット・単話プロットが揃っているかも返します" +
      "（prerequisites）。" +
      // 単話プロットの機能は options.plotPath を求めるのに、場所を知る手立てが
      // 無かった（2026-10-01）。説明は1文だけ——一覧は繋ぐたびに読まれる
      "単話プロットの場所は episodePlots（options.plotPath に使う）。",
    inputSchema: WORK_SCAN_INPUT,
  },
  tool("novel.scan", workScan)
);

server.registerTool(
  "novel.prompt",
  {
    title: "機能ごとのプロンプトを組む",
    description:
      "製品と同じ手順でプロンプトを組んで返します（本文が呼び出し元へ渡ります）。" +
      `応答は novel.validate へ、同じ feature で戻してください。${VALIDATE_NOTE}`,
    inputSchema: NOVEL_PROMPT_INPUT,
  },
  tool("novel.prompt", (args: FeatureCallInput) => novelPrompt(args))
);

server.registerTool(
  "novel.validate",
  {
    title: "AIの応答を検算する",
    description:
      "AIの応答を製品の検算（原文が本文に実在するか・字数・指示の言葉がそのまま返っていないか・" +
      "作者が「直さない」と決めた語を巻き込んでいないかなど、機能ごと）に通します。" +
      `落としたものは理由とともに返します。${VALIDATE_NOTE}`,
    inputSchema: NOVEL_VALIDATE_INPUT,
  },
  tool("novel.validate", (args: FeatureCallInput) => novelValidate(args))
);

server.registerTool(
  "novel.run",
  {
    title: "機能を通す（プロンプト → 応答 → 検算）",
    /*
      **行き先の説明は `runner` の欄に1つだけ**（ここへ写すと同じ文が二重に載る）。
      ここには、どの行き先にも共通することだけを書く。
    */
    description:
      "その機能を、指定した行き先（runner）で通します。ollama なら**検算済みの結果だけ**を" +
      "返します（model が要ります）。claude は応答を novel.validate へ戻してください。" +
      "原稿も台帳も書き換えません。" +
      /*
        **前提の一覧はここへ書かない**（novel.scan が返す）。feature ごとに
        書くと同じ表が一覧に載り、繋ぐたびに読まれる
      */
      "前提（設定資料など）の要る feature は、足りなければ実行せずに断ります。",
    inputSchema: NOVEL_RUN_INPUT,
  },
  tool("novel.run", (args: FeatureCallInput) => novelRun(args))
);

server.registerTool(
  "novel.detect",
  {
    title: "AIを使わずに探す",
    description:
      "コードだけで探します（AIは使いません）。notation＝2通り以上で出ている語を探す" +
      "（返した組の1件を options.group に渡すと、揃え先をAIに問えます）。" +
      "name＝名前を読みと表記の規則で突き合わせ、紛らわしい組を返します。" +
      "contradiction＝設定資料の場所の位置関係（含む・方角・距離）の食い違いを、本文の行つきで返します。",
    inputSchema: NOVEL_DETECT_INPUT,
  },
  tool("novel.detect", (args: FeatureCallInput) => novelDetect(args))
);

server.registerTool(
  "novel.material",
  {
    title: "AIへ渡す材料を組む",
    description:
      "contradiction＝本文に出てくる人物・場所・世界観だけを、" +
      "**その話の時点で分かっていることに巻き戻して**返します" +
      "（先の話で判明した値は、矛盾として挙がってしまうため）。",
    inputSchema: NOVEL_MATERIAL_INPUT,
  },
  tool("novel.material", (args: FeatureCallInput) => novelMaterial(args))
);

server.registerTool(
  "novel.notice",
  {
    title: "実行前に出る断りを、走らせずに読む",
    description:
      "そのモデルで矛盾検知／プロット逸脱検知を押したときに、" +
      "**実行前の確認画面とログへ出る断り**を返します（設計書6.10.8・6.28）。" +
      "断りはモデルの大きさで変わる（20B以上は「確信が持てない箇所も挙げます」、" +
      "20B未満は「指摘しません」）ので、画面を押さずに確かめる口です。" +
      "**AIは呼ばず、本文も設定資料も読みません。**",
    inputSchema: NOVEL_NOTICE_INPUT,
  },
  tool("novel.notice", (args: NoticeInput) => novelNotice(args))
);

server.registerTool(
  "guide.spotlight",
  {
    title: "画面のメニュー項目を光らせる",
    description:
      "作者の VS Code のサイドバーで、その操作の項目を**2回点滅**させます" +
      "（分類を開いて光らせます。編集者モードでは上に並ぶ手順を先に探し、いまの並びに無い操作は「操作を探す」の欄に出します）。" +
      "**押すのは作者です——この機能は操作を実行しません。** " +
      "原稿も設定資料も台帳も1文字も触りません。" +
      "command（コマンドID）か label（表示名）のどちらかを渡してください。" +
      "VS Code が閉じていれば、次に開いたときに光ります。" +
      "返事の menuPath に、左の端のアイコンからその項目までの場所の図が入ります（作者へそのまま見せられます）。",
    inputSchema: GUIDE_SPOTLIGHT_INPUT,
  },
  tool("guide.spotlight", (args: SpotlightRequestInput) => guideSpotlight(args))
);

server.registerTool(
  "novel.propose",
  {
    title: "設定資料の更新案・指摘・章立て・伏線・予定・作品情報の案を、作者の判断待ちへ置く",
    description:
      /*
        **指摘の道（kind: finding、2026-10-01）は1文だけ足す。** 引数の意味は
        入力の形の側に書いてあり、ここへ写すと一覧に同じ文が二重に載る
      */
      "kind: finding なら、誤字脱字・推敲・矛盾の指摘を**こちらで検算し直し、通ったものだけ**を提案パネルへ置きます（当てるのは作者）。" +
      "kind: chapter・foreshadow・schedule・postingInfo なら、章立て・伏線・予定の段・作品情報の案を `.aiwriter/pending-ledger/` へ置き、" +
      "作者が提案パネルで採ったときだけ台帳へ入ります（台帳は書き換えません）。" +
      "設定資料の**更新案を承認待ちへ置きます**（人物は `.aiwriter/pending-characters/`、" +
      "能力・組織・場所・世界観は `.aiwriter/pending-settings/`）。" +
      "**台帳（設定/ の下）は書き換えません。** 作者が VS Code の「設定資料更新分反映」で採ったときに、" +
      "製品のマージが走ります。recordKind を省くと人物です。" +
      "人物は、name が台帳に居れば更新案、居なければ新規案になります（別名では引き当てません）。" +
      "人物以外は台帳にある記録の更新案だけで、受け付けない欄は置かずに skipped で返します。" +
      "**同じ記録に作者がまだ判断していない案があれば断ります**（作者が見る前の案が消えるため）。" +
      "**reason は省略できません**——作者が採否を決める材料です。",
    inputSchema: SETTINGS_PROPOSE_INPUT,
  },
  tool("novel.propose", novelPropose)
);

/*
  **6.87.7「MCP は資料を書き換えない」の例外は、この道具の保存だけ**
  （作者の裁定、2026-10-02「何もない状態からであれば承認は不要」）。
  新しいファイルを作るだけで、既存のファイルは1バイトも変えない
  （既存の記録への変更は承認待ちへ置く）。中身は `tools/extractCommit.ts`
*/
server.registerTool(
  "novel.extract.commit",
  {
    title: "外部AIの設定資料の抽出を、資料へ保存する",
    description:
      "拡張機能の［設定資料を抽出］と同じ保存をします。" +
      "novel.validate（feature: settings、stash: true）や novel.run（settings、runner: sampling）で貯めた答えを、" +
      "製品と同じ検算とマージに通し、**新しい記録（人物・能力・場所・組織・世界観）は 設定/ へ保存、" +
      "既存の記録への変更は承認待ち**（.aiwriter/pending-characters/・pending-settings/）へ置きます。" +
      "主人公の資料に語り手の取り違えの疑いがあれば、移す案も承認待ち（pending-moves/）へ積みます（narratorMoves）。" +
      "既存のファイルは書き換えず、同じ名前が既にあれば断って refused で返します。" +
      "読めない設定ファイルがあれば何も書かずに止めます。dryRun: true で、書かずに内訳と、" +
      "新しい人物のまとめ直しの材料（materials。names・offset・limit で絞れる）を返します。" +
      "novel.validate（settingsEnrich、options.fromExtract、stash: true）で貯めたまとめがあれば、" +
      "新しい人物の本体の欄（性格・外見など）へ入れて保存します（面と話ごとの値は残します。既存の記録には当てません）。",
    inputSchema: EXTRACT_COMMIT_INPUT,
  },
  tool("novel.extract.commit", (args: ExtractCommitInput) => extractCommit(args))
);

/*
  **6.87.7 の例外の2つ目**（作者の裁定、2026-10-02「何もない状態からであれば
  承認は不要」）。各話あらすじは**まだ無い話だけ**を足し（既にある話は変えない）、
  作品紹介文は `設定/synopsis.md` が**無いときだけ**作る。中身は `tools/synopsisCommit.ts`
*/
server.registerTool(
  "novel.synopsis.commit",
  {
    title: "外部AIの各話あらすじ・作品紹介文を、資料へ保存する",
    description:
      "拡張機能の［各話あらすじ］［作品紹介文］と同じ形で保存します。" +
      "novel.validate（feature: synopsis／blurb、stash: true）で貯めた答えを使います。" +
      "kind: episodes は 設定/chapter_synopses.json へ**まだあらすじの無い話だけ**を足し、" +
      "既にある話は変えずに refused で返します（ファイルを書き直すときは元を退避します）。" +
      "kind: blurb は 設定/synopsis.md が**無いときだけ**作り、あれば断ります。" +
      "本文が変わった貯めは捨てて discarded で返し、読めないファイルがあれば何も書かずに止めます。" +
      "dryRun: true で、書かずに内訳だけを返します。",
    inputSchema: SYNOPSIS_COMMIT_INPUT,
  },
  tool("novel.synopsis.commit", (args: SynopsisCommitInput) => synopsisCommit(args))
);

server.registerTool(
  "pending.list",
  {
    title: "承認待ちの更新案を読む",
    description:
      "作者の承認を待っている設定資料の更新案（人物・能力・組織・場所・世界観）を、" +
      "**提案パネルと同じ組み立てで**1件ずつ返します（種類・名前・出どころ・理由・" +
      "変わる欄の前と後・古い案か・読めない案か）。" +
      "status が pending のものがパネルに並び、stale は「設定資料更新分反映」で片付けられる古い案です。" +
      "**読むだけで、承認も見送りも片付けもしません。** kind・source で絞り、limit で件数を決めます。" +
      "kind: finding で提案パネルの指摘（作者が採ったか・退けたか）を読みます（許可は別の鍵 pending.list.finding）。" +
      "語り手の取り違えの移す案は narratorMoves で返します（移し先は作者が提案パネルで選びます）。" +
      "novel.propose で置いた章立て・伏線・予定の段・作品情報の案は ledgerProposals で返します" +
      "（種類・置いた時刻・置いたときの値・指す台帳。作者が採るか見送ると消えます。kind: chapter・foreshadow・schedule・postingInfo で絞り、" +
      "大きいときは ledgerProposals.next の ledgerOffset で続きを読みます）。",
    inputSchema: PENDING_LIST_INPUT,
  },
  tool("pending.list", (args: PendingListInput) => pendingListTool(args))
);

server.registerTool(
  "outbox.pack",
  {
    title: "出先の原稿箱へ送る中身を組む",
    description:
      "出先の原稿箱（スマホ・タブレットで開く claude.ai のページ）へ送る中身を返します：作品の題、" +
      "話ごとのファイル・題・本文のハッシュ、提案パネルに並んでいる校正の指摘（原文の一文・修正案と、" +
      "context に前後の数行・範囲の指摘の範囲の行。1指摘あたり2,000字まで）。" +
      "**読むだけで、AIは呼ばず、本文の全体は返しません。** 書き先は nextStep、" +
      "ページの雛形の場所は templatePath（出先の原稿エディターのページは editorTemplatePath）にあります。",
    inputSchema: OUTBOX_PACK_INPUT,
  },
  tool("outbox.pack", (args: { folder: string; retentionDays?: number }) => outboxPack(args))
);

/*
  **6.87.7「MCP は原稿を書き換えない」の例外の3つ目**（出先の原稿箱、設計書6.115）。
  作者が出先で書いたメモと、作者自身の採否だけを入れる。判断はコードが持ち
  （`tools/outbox.ts`）、本文の書き方は製品と同じ部品を通す
*/
server.registerTool(
  "outbox.import",
  {
    title: "出先の原稿箱の記録を作品へ入れる",
    description:
      "出先の原稿箱の保管庫の records/<書き手のid>/items/ の記録（id と、パスから読んだ書き手 writer 付き）と、" +
      "持ち主の id（works/owner）を受け、1件ずつ入れて結果を返します。" +
      "メモは話の末尾（指摘に付けたメモはその行の上）へ // の行として入れ、送ったときと本文が違えば断ります。" +
      "採否（直す・済み・採らない）は持ち主の記録だけを、提案パネルと同じ判断として記録します。" +
      "本文の全体（body。原稿エディターのページ）は持ち主の記録だけを、読んだときの本文（baseBlobSha）と" +
      "いまの本文が同じときだけ、文字コードと改行を保って置き換えます。" +
      "入れた記録は覚えていて、2度目は already で返します。",
    inputSchema: OUTBOX_IMPORT_INPUT,
  },
  tool("outbox.import", (args: OutboxImportInput) => outboxImport(args))
);

server.registerTool(
  "ollama.generate",
  {
    title: "手元のOllamaへ投げる",
    description:
      "num_ctx を必ず明示して（省略すると入力が黙って切り捨てられます）、" +
      "スキーマで形式を強制し、思考モードを切って投げます。" +
      "localhost 以外の宛先には allowRemote: true が要ります（本文が機械の外へ出ます）。",
    inputSchema: OLLAMA_GENERATE_INPUT,
  },
  tool("ollama.generate", (args: OllamaGenerateInput) => ollamaGenerate(args))
);

server.registerTool(
  "ollama.models",
  {
    title: "手元の Ollama のモデル一覧",
    description:
      "`runner: \"ollama\"` の `model` を選ぶために使います。" +
      "手元の Ollama に入っているモデルと、読める長さ（contextLength）・" +
      "対応機能（capabilities）・同梱の実測（bundled）を返します。" +
      "**一覧を読むだけで、作者の原稿は1文字も送りません。**",
    inputSchema: OLLAMA_MODELS_INPUT,
  },
  tool("ollama.models", (args: OllamaModelsInput) => ollamaModels(args))
);

server.registerTool(
  "setup.request",
  {
    title: "拡張機能の画面に、セットアップの確認を出させる",
    description:
      "統合小説執筆環境の初期設定の1段（Ollama導入・AI設定・ベクトル検索準備・作品の作成／登録・" +
      "作家タイプ診断・外部AIの許可）を、作者の VS Code に頼みます。" +
      "**作者の画面に「Claude Code からの依頼です」という確認が出るだけで、押すのは作者です。** " +
      "ファイルは1つも作らず読みません。1段ずつ頼み、作者の返事を待ってから次へ進んでください。" +
      "手順はプロンプト setup にあります。",
    inputSchema: SETUP_REQUEST_INPUT,
  },
  tool("setup.request", (args: SetupRequestInput) => setupRequest(args))
);

server.registerTool(
  "run.request",
  {
    title: "作者のAI設定で走らせてもらう（作者の確認つき）",
    description:
      "作者が VS Code で設定したAI（機能別AI割当のとおり。クラウドのAIも含む）で、" +
      "製品の機能を**検算まで通して**走らせるよう頼みます。鍵はこちらへ出ません。" +
      "**作者の画面に毎回確認が出て、押すのは作者です。** 待たずに requestId を返すので、" +
      "結果は run.result で読んでください。読み取りと生成だけで、原稿・設定資料・提案パネルは変わりません。" +
      "feature: vectorIndex は手元の Ollama で検索用の索引（novel.search が引く）を作る・更新します" +
      "（scope: all で登録済みの全作品を順に。作者は途中で止められ、結果は作品ごとの件数・時間・失敗の理由）。",
    inputSchema: RUN_REQUEST_INPUT,
  },
  /*
    **作品を指すので、転送層が許可を確かめる**（鍵は `run.request`。設計書6.87.22）。
    この道具自身は札を置いて URI を開くだけで、作品のファイルを1つも開かない。
  */
  tool("run.request", (args: RunRequestInput) => runRequest(args))
);

server.registerTool(
  "run.result",
  {
    title: "run.request の結果を読む",
    description:
      "run.request が返した requestId で、状態（waiting＝拡張機能がまだ受け取っていない・" +
      "confirming＝作者の確認待ち・running＝実行中・done・failed・declined＝作者が断った・" +
      "refused＝拡張機能が断った・expired＝期限切れ）を返します。done なら検算済みの結果" +
      "（使ったAI・モデル・プロンプトのバージョン・検算で落とした件数を含む）も返します。" +
      "**作者の確認を急かさず、間を置いて呼んでください。**",
    inputSchema: RUN_RESULT_INPUT,
  },
  /*
    **読むときも許可を通す**（結果には原稿の抜粋が入る）。鍵は `run.request` と同じ
    （`permissionKeyOf`）——頼めるのに読めない、という半端な許可を作らない。
  */
  tool("run.result", (args: RunResultInput) => runResult(args))
);

server.registerTool(
  "cover.ink",
  {
    title: "焼いた表紙の題名の墨を測る（字が立っているか）",
    description:
      "run.request の feature: coverBake で作者の VS Code に焼いてもらった表紙（設定/書籍/表紙_合成済み.png）を読み、" +
      "題名の色の墨の外接矩形・字ごとの矩形と縦横比（aspect＝幅÷高さ）を返します。" +
      "run.result の findings にある titleBlock を region に、title を text に渡すと、題名の範囲だけを字ごとに割り、" +
      "「一」「_」が題名にあれば立っているか（verdict: upright／rotated）まで言います（立っていれば横長）。" +
      "ほかの字だけの題名では判定せず数字だけ返します。**読むだけ**で、AIを呼ばず、本文も画像も返しません。" +
      "許可は run.request と同じ鍵です。",
    inputSchema: COVER_INK_INPUT,
  },
  /*
    **作品を指すので、転送層が許可を確かめる**（鍵は `run.request`。`SHARED_KEY_TOOLS`）。
    焼く依頼と組で使う道具なので、鍵を分けて作者に2回許させない
  */
  tool("cover.ink", (args: CoverInkInput) => coverInk(args))
);

server.registerTool(
  "novel.search",
  {
    title: "質問に近い場面を探す（検索用の索引か語句の一致で）",
    description:
      "作品の本文から、質問に近い場面を返します（ファイル・話・行・抜粋200字まで・近さ・索引の作成日時）。" +
      "拡張機能が作った検索用の索引（ベクトル）があれば、索引を作ったのと同じ手元の Ollama・同じモデルで" +
      "質問を埋め込んで引きます（method: vector）。索引が無い・モデルが今の設定と違う・本文に追いついていない" +
      "ときは語句の一致で探し、理由を reason に入れます（method: wordMatch）。索引は run.request の " +
      "feature: vectorIndex で作れます。**読むだけ**で、本文の全文は返しません。",
    inputSchema: NOVEL_SEARCH_INPUT,
  },
  /*
    **作品を指すので、転送層が許可を確かめる**（鍵は道具の名前。6.87.14）。
    MCP の相談（feature=chat）が意味検索を使わない方針とはぶつからない——
    こちらは作者が「索引を引く」と明示して呼ぶ道具で、どちらで探したかを必ず返す
  */
  tool("novel.search", (args: NovelSearchInput) => novelSearch(args))
);

server.registerTool(
  "novel.read",
  {
    title: "作品の資料を読む（設定資料・再開の1枚・伏線・年表・相関図・略図・執筆量・投稿用の本文・予定・相談ログ等）",
    description:
      "画面を開かずに、作品の資料の中身を返します。kind で選びます：settings＝設定資料（term で語から引くと記録の全体）／" +
      "resume＝拡張機能の［執筆再開］と同じ1枚／foreshadows＝伏線の台帳と一覧／" +
      "chronicle＝年表（話ごとのあらすじ・登場・出来事・時期。大きいと分けて返すので next.offset で続きを読む。fromEpisode・toEpisode・term で絞れる）／" +
      "relations＝人物相関図の中身／locations＝場所の略図の中身／" +
      "writingStats＝執筆量（日・週・月・年、続いた日数、環境ごと）と作品の目標・応募先の進み／" +
      "posting＝投稿サイトの入力欄へ貼る形にした1話の本文と題（site・file が要る。大きいと行で分けて返すので next.offset で続きを読む）／" +
      "schedule＝予定（スケジュールと段の id・名前・日数・期日・状態。novel.propose kind: schedule で段を指すときの id）／" +
      "worksInfo＝投稿先の作品情報（作品ページ・番号・ジャンル・タグ・状態・最後の投稿日・空いている欄。直す案は novel.propose kind: postingInfo）／" +
      "chatLog＝相談ログ／log＝動作のログ／editHistory＝編集履歴（新しいものが先。**全部の機能の許可では読めず**、作者が名指しで許したときだけ）。" +
      "**読むだけ**で、AIを呼ばず、何も書き換えず、投稿もしません。" +
      "本文の全文を返すのは posting だけです（再開の1枚には最新話の末尾が入ります）。",
    inputSchema: NOVEL_READ_INPUT,
  },
  /*
    **作品を指すので、転送層が許可を確かめる**（鍵は道具の名前 `novel.read`。6.87.14）。
    作者の裁定（2026-10-16 の2）どおり `"*"` に含まれる。相談ログ・ログ・編集履歴だけは
    名指しの鍵（`novel.read.chatLog` など。同6）で、`permissionKeyOf` が分ける
  */
  tool("novel.read", (args: NovelReadInput) => novelRead(args))
);

server.registerTool(
  "schedule.milestones",
  {
    title: "全作品の大きなマイルストーン（締切・発売日・連載開始）",
    description:
      "スケジュールの締切・発売日・連載開始日と、作者が段に手で入れた期日を、" +
      "終日の予定として返します（uid・日付・タイトル）。**読むだけ**で、カレンダーへ書くのは呼び出し元です。" +
      "uid は日付が変わっても同じなので、同じ uid の予定を書き換えてください（拡張機能の .ics 書き出しと同じ）。" +
      "作品ごとに許可を確かめ、**許可の無い作品は出しません**（denied に並べます）。" +
      "folders には作品フォルダーか書庫のフォルダーを渡します。",
    inputSchema: SCHEDULE_MILESTONES_INPUT,
  },
  /*
    **`folder` を取らない**ので、転送層の許可の確かめは素通りする。
    代わりに道具の中で**作品ごとに**確かめ、記録も作品ごとに残す（設計書6.111.15）。
  */
  tool("schedule.milestones", (args: { folders: string[] }) => scheduleMilestones(args))
);

/*
  **道具の使い方の手順書をスキルとして配る**（拡張 io.modelcontextprotocol/skills）。
  道具ではないので許可（6.87.14）の対象ではない。作品に触れず、同梱の文を返すだけ。
  宣言は繋ぐ前でないと足せないので、main() より前に呼ぶ
*/
registerSkills(server, NOVEL_ASSIST_BODY);

/*
  **セットアップの手順書**（設計書6.87.18）。Claude Code のチャットで `/` を
  打つと `/novel-ai-assistant:setup (MCP)` と並ぶ。引数は取らない——
  聞き取りは会話で行うので、打つときに何かを覚えている必要が無い。
  道具ではないので許可（6.87.14）の対象ではない。作品に触れず、文を返すだけ。
*/
server.registerPrompt(
  SETUP_PROMPT_NAME,
  { title: SETUP_PROMPT_TITLE, description: SETUP_PROMPT_DESCRIPTION },
  () => ({
    messages: [
      { role: "user", content: { type: "text", text: buildSetupGuide() } },
    ],
  })
);

async function main(): Promise<void> {
  /*
    **呼んだ相手の名乗りを控える**（設計書6.87.9）。記録に「誰が」が
    無いと、作者は Claude Code からの操作と、繋いだ覚えのない何かからの
    操作を見分けられない。**名乗りは自己申告**なので身元の証明ではないが、
    見分けが付かないよりはよい。
  */
  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    if (client?.name) setExternalClientName(client.name);
  };

  /*
    **呼び出し元に考えてもらう道**（設計書6.87.12）を使えるようにする。
    ここから渡すのは、`tools/sampling.ts` から `server.ts` を参照すると
    読み込みが循環するためである。**対応しているかは向こうの宣言次第**なので、
    渡すだけで使えるとは限らない（使う側が毎回確かめる）。
  */
  setSamplingHost(server.server);

  // stdio。VS Code が起動していなくても動く（設計書6.87.8 の3）
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  // **標準出力はプロトコルが使う。** 失敗は標準エラーへ出す
  process.stderr.write(`MCPサーバーを起動できませんでした: ${describeError(error)}\n`);
  process.exit(1);
});

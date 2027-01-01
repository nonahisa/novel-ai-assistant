/**
 * ブラウザ版（vscode.dev / github.dev）では使えない操作（設計書5.8.5）。
 *
 * **メニューからは隠す**（作者の裁定、2026-10-31「ブラウザー版も隠す」）。
 * コマンドパレット・右クリック・ビューの見出しは package.json の
 * `when` に `!novelai.processesBlocked` を、自前で並べる画面（メニュー・
 * AIへ渡す機能の一覧）は `isItemVisibleInRuntime` で外す。
 * どちらも `processCommandsUsableHere()` の1か所で分ける。
 *
 * **理由を出す処理（`describeProcessesBlocked`）は残す。** キー割り当て・
 * 知らせのボタン・ほかの拡張機能から命令が直に呼ばれたときの受け皿で、
 * 隠しても呼ばれる道は消えないため。
 *
 * ここに挙げるのは、外部プロセス（git・Ollama・パッケージ導入）を
 * 起動する操作。ブラウザには「外部プロセスを起動する」という概念自体が
 * 無いので、`canRunProcesses()` が偽のときは常に使えない
 * （編集者モードのように、条件次第で使えるようになる類のものではない）。
 *
 * VS Code APIに依存しない。
 */

import { canRunProcesses } from "./runtime";
import { keysForHost } from "./keyLabels";

/**
 * 外部プロセスが要る、**操作メニューに載っている**コマンド。
 *
 * `extension.ts` では `novelai.gitPull` / `novelai.gitPush` も
 * `canRunProcesses()` を確かめているが、この2つは操作メニューに項目が無い
 * （作品一覧の右クリックの「GitHubと同期」〈`novelai.gitSync`〉の中の
 * QuickPickからしか選べない。ブラウザ版の `gitSync` はソース管理へ案内するので、
 * その先へは進めない）。
 * **ここに挙げるのは、操作メニューで実在するIDだけ**にする。挙げても
 * 対応する項目が無ければ、下のテスト（`processAvailability.test.ts`）が
 * 「実在しないIDを禁じている」と気づけずに黙って素通りしてしまう。
 */
const REQUIRES_PROCESSES = new Set<string>([
  "novelai.gitRestore",
  "novelai.setupGithub",
  "novelai.setupOllama",
  // LM Studioも手元で動くAIで、導入（winget）も起動の確認も外部プロセスが要る
  "novelai.setupLmStudio",
  "novelai.runFullSetup",
  "novelai.setupVectorSearch",
  "novelai.selectOllamaExecutable",
  /*
    別のパソコンの手元のAIの登録（設計書6.78の18）。外部プロセスは起こさないが、
    **ブラウザ版では手元のAI（Ollama・LM Studio）を選べない**（5.8）ので、登録しても使う道が無い
  */
  "novelai.registerRemoteAi",
  "novelai.checkRemoteAi",
  "novelai.unregisterRemoteAi",
  // 手元のAIのモデルを下ろす（設計書6.76.5）。ブラウザ版からは手元のAIへ届かない
  "novelai.unloadLocalModels",
  // 誤字の学習用データ（設計書6.8.22）。1行ずつ足して書く口が、ブラウザ版に無い
  "novelai.manageTypoLearning",
  "novelai.shareWithEditor",
  // 「編集部の提案を見る」（旧「編集部提案取込」）はここに入れない。受け取りは git を
  // 使うが、手元にある未決を並べるところはブラウザ版でも動く（作者の判断 2026-11-01）
  "novelai.joinAsEditor",
  "novelai.finishReviewAndReturn",
  "novelai.revokeEditorAccess",
  // 消す API はブラウザでも呼べるが、送り先を編集用フォルダーの origin から読む（git）ので並べる
  "novelai.deleteEditingRepository",
  /*
    **「保存・同期」はここに入れない**（作者の判断 2026-11-01）。同期の入口を1つに
    まとめたので、ブラウザ版でソース管理へ案内していた「同期」（`novelai.gitSync`）の
    役目もここが持つ。gitコマンドは打てないが、保存して確定する道は在る（設計書5.8.9）。
    「全作品同期」「分岐合流」「競合解決」は詳細メニューから外したので、下の
    `WEB_BLOCKED_PALETTE_ONLY` へ移した
  */
  // **PDF出力は、組んだHTMLを手元のブラウザへ渡して印刷させる。**
  // 外部プロセスこそ起動しないが、`openExternal` に渡せるのは手元の
  // ファイル（`file:`）だけで、ブラウザ版の作品は `vscode-vfs://github/…`
  // にある。ブラウザからブラウザへファイルを渡す道が無い以上、
  // 判定は `canRunProcesses()` と同じところで分かれる
  "novelai.exportPdf",
  // **Claude Code の CLI を起動して登録する**（設計書6.87.18）。MCP サーバーも
  // この機械で起動するもので、ブラウザ版には起こす先が無い
  "novelai.connectClaudeCode",
  // **Google ドライブで2台をそろえる**（設計書5.10.2）。ログインは手元の 127.0.0.1 で待ち受ける
  // （ブラウザには待ち受けが無い）うえ、ブラウザ版の作品は GitHub そのもの
  "novelai.switchSyncDestination",
  // 手元の Rittoku IME のエンジンと git を使う（設計書5.5.23）
  "novelai.imeWorkLearning",
  "novelai.importWorkFromDrive",
  "novelai.googleDriveSetup",
  "novelai.googleDriveLogout",
]);

/**
 * **`novelai.gitSync`（同期）・`novelai.saveAndSync`（保存・同期）はここに入れない。** ブラウザでは押せて、
 * VS Code のソース管理へ案内する（設計書5.8.9）。gitコマンドは打てないが、
 * **保存する道そのものは在る**ので、行き止まりにしない。
 *
 * **`novelai.addWorkFromGithub`（GitHubから作品を追加）も入れない**
 * （設計書5.8.12）。0.15.2までは塞いで「アドレス欄を書き換えてください」と
 * 案内していたが、それは**いま開いているものを閉じる**遠回りだった。
 * `git clone` の代わりにGitHubの中身を直に読む仕組みを指せば、開き直さずに
 * 登録できる。**やることが同じなら、道具が違っても塞がない。**
 */

/**
 * いまの環境で、外部プロセスの要る操作を出してよいか（設計書5.8.16）。
 *
 * **出す・隠すの判定はここ1か所。** package.json の `when`（下の印）・
 * メニュー・AIへ渡す機能の一覧（`featureGuide`）が
 * すべてこれを見る。`isWeb`（画面がブラウザか）では分けない——Codespaces
 * など、画面はブラウザでも拡張機能が Node で動く所では動くので出す
 * （作者の裁定、2026-10-31「動くものは出す」）。
 */
export function processCommandsUsableHere(): boolean {
  return canRunProcesses();
}

/**
 * package.json の `when` で使う印。**隠す側の印**にしてある（立っていなければ出す）。
 * `activate` の最初のほうで `setContext` するが、立てる前の一瞬に手元の人の
 * メニューが消えて見えないよう、立っていないときは「出す」に倒す。
 */
export const PROCESSES_BLOCKED_CONTEXT = "novelai.processesBlocked";

/** そのコマンドは、いまの実行環境（Node／ブラウザ）で使えるか */
export function isCommandAvailableInRuntime(
  command: string,
  canRunProcesses: boolean
): boolean {
  return canRunProcesses || !REQUIRES_PROCESSES.has(command);
}

/** ブラウザ版で使えないときの説明 */
export const PROCESSES_BLOCKED_HINT =
  "ブラウザ版では使えません（外部プロセスを起動できないため）";

export function describeProcessesBlocked(command: string): string {
  // **細かく決めたものを先に見る。** 下の `startsWith("novelai.setup")` は
  // 範囲が広く、`novelai.setupGithub` まで飲み込む（実際に飲み込んでいた）
  //
  // **すでに vscode.dev に居る人へ「github.dev を開いてください」と言わない。**
  // 操作ごとに、その場から取れる手を示す
  if (command === "novelai.setupGithub") {
    return (
      "ブラウザ版では、この設定は不要です。" +
      "GitHubのリポジトリを開いている時点で、接続されています。" +
      "保存は「作品管理」→「GitHub作品管理」→「保存・同期」からご覧ください。"
    );
  }
  // **案内文にサービス名を決め打ちしない。** 下の `startsWith("novelai.setup")`
  // は「Ollamaの導入」と言い切るので、LM Studioの案内に混ざると別のものを指す
  // （Geminiを使っているのに「Claudeの…」と出た不具合と同じ形）
  if (command === "novelai.setupLmStudio") {
    return (
      "ブラウザ版のVS Codeでは、LM Studioのようなパソコンの中で動くAIは使えません" +
      "（外部プロセスを起動できないためです）。" +
      "クラウドのAI（Gemini・OpenAI・さくらのAI Engine・Claude）をお使いください。"
    );
  }
  if (
    command === "novelai.registerRemoteAi" ||
    command === "novelai.checkRemoteAi" ||
    command === "novelai.unregisterRemoteAi"
  ) {
    return (
      "ブラウザ版のVS Codeでは、Ollama・LM Studioのようなパソコンの中で動くAIを使えないため、" +
      "別のパソコンも登録できません。" +
      "クラウドのAI（Gemini・OpenAI・さくらのAI Engine・Claude）をお使いください。"
    );
  }
  if (command === "novelai.manageTypoLearning") {
    return "ブラウザ版のVS Codeでは、誤字の学習用データを貯められません。パソコンのVS Codeからお使いください。";
  }
  if (command === "novelai.unloadLocalModels") {
    return (
      "ブラウザ版のVS Codeからは、Ollama・LM Studioのようなパソコンの中で動くAIに接続できないため、" +
      "モデルを解放できません。パソコンのVS Codeからお使いください。"
    );
  }
  if (command.startsWith("novelai.setup") || command === "novelai.runFullSetup") {
    return (
      "ブラウザ版のVS Codeでは、Ollamaの導入や外部プロセスの起動ができません。" +
      "クラウドのAI（Gemini・OpenAI・さくらのAI Engine・Claude）をお使いください。"
    );
  }
  // 「保存・同期」はブラウザ版でも塞がない（ソース管理へ案内する。`extension.ts`）ので、
  // ここには説明を持たない（2026-11-01）
  if (command === "novelai.gitRestore") {
    return (
      "ブラウザ版では、以前の状態に戻せません（gitコマンドを起動できないためです）。" +
      "GitHubのサイトでファイルの履歴を開くと、過去の内容を見てコピーできます。"
    );
  }
  if (command === "novelai.resolveConflicts") {
    return (
      "ブラウザ版では、残す文を選ぶ画面が使えません（gitコマンドを起動できないためです）。" +
      "パソコンのVS Codeで選んでください。"
    );
  }
  if (command === "novelai.exportPdf") {
    return (
      "ブラウザ版では、印刷用のファイルをブラウザへ渡せません" +
      "（作品がパソコンの中にないためです）。" +
      "パソコンのVS Codeで開いてからお使いください。"
    );
  }
  if (command === "novelai.fetchOwnWorkBackup") {
    return (
      "ブラウザ版では、バックアップが届くのを待てません" +
      "（このパソコンのダウンロードのフォルダーを確認できないためです）。" +
      keysForHost("サイトからダウンロードしたバックアップを、枠の右クリックの［ファイル取込］で選んでください。")
    );
  }
  if (command === "novelai.connectClaudeCode") {
    return (
      "ブラウザ版では、Claude Code と接続できません" +
      "（このパソコンで Claude Code のコマンドと MCP サーバーを起動する必要があるためです）。" +
      "パソコンのVS Codeからお使いください。"
    );
  }
  if (
    command === "novelai.shareWithEditor" ||
    command === "novelai.joinAsEditor" ||
    command === "novelai.finishReviewAndReturn" ||
    command === "novelai.revokeEditorAccess" ||
    command === "novelai.deleteEditingRepository"
  ) {
    return (
      "編集者とのやり取りはgitコマンドを使うため、ブラウザ版では使えません。" +
      "パソコンのVS Codeをお使いください。"
    );
  }
  return PROCESSES_BLOCKED_HINT;
}

/** 一覧を外から見たいとき（テストと画面の説明で使う） */
export function processRequiredCommands(): string[] {
  return [...REQUIRES_PROCESSES].sort();
}

/**
 * 操作メニューに項目は無いが、ブラウザ版では理由を出して止めている命令。
 *
 * `REQUIRES_PROCESSES` に入れないのは、あちらが「操作メニューに実在する
 * ID だけ」を持つ決まりだから（上の説明）。コマンドパレットには出るので、
 * package.json で隠す対象には入れる。
 */
const WEB_BLOCKED_PALETTE_ONLY: readonly string[] = [
  "novelai.gitPull",
  "novelai.gitPush",
  /*
    詳細メニューから外した同期の命令（作者の判断 2026-11-01。入口は「保存・同期」1つ）。
    命令は知らせのボタン・作品一覧の見出しから呼ばれるので残してある。どれも
    gitコマンドを直に打つ（記録・取り込み・送信を順に行う／分岐を合わせる／残す文を
    選ぶ）ので、ソース管理へ案内して代わりにさせる形にはできない
  */
  "novelai.syncAllWorks",
  "novelai.resolveDivergence",
  "novelai.resolveConflicts",
  /*
    「未登録の自分の作品」の［バックアップ作成］（作者の指示 2026-11-01）。作品一覧の
    右クリックにだけある。外部プロセスは起こさないが、**届くのを待つにはこの機械の
    ダウンロードのフォルダーを見る**（Node の fs）——ブラウザ版には見る先が無い。
    ブラウザ版では［ファイル取込］だけを出す
  */
  "novelai.fetchOwnWorkBackup",
  /*
    「ほかの機械の作品」（設計書5.5.11.1）。行はブラウザ版では出さない（origin を読む
    git が無い）。取り寄せは git clone で、外すのも同じ一覧の操作なので、揃えて隠す
  */
  "novelai.cloneSyncedWork",
  "novelai.forgetSyncedWork",
];

/**
 * ブラウザ版のメニュー（package.json の `contributes.menus`）から隠す命令。
 *
 * **一覧はここだけに持つ。** package.json の `!novelai.processesBlocked` を見張るテスト
 * （`browserHiddenMenus.test.ts`）もここから取るので、命令を足して
 * package.json を直し忘れると落ちる。
 */
export function browserHiddenCommands(): string[] {
  return [...new Set([...REQUIRES_PROCESSES, ...WEB_BLOCKED_PALETTE_ONLY])].sort();
}

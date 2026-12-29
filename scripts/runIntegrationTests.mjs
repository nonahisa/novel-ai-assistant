import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";
import {
  restoreProtocolHandler,
  snapshotProtocolHandler,
} from "./protocolHandlerGuard.mjs";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const temporaryRoot = await mkdtemp(
  path.join(tmpdir(), "novel-ai-assistant-vscode-test-")
);

/*
  使い捨ての利用者設定で、オリジナルIME への知らせを切る（設計書6.13.7）。この PC に
  IME の置き場（%LOCALAPPDATA%\novel-ime）があると、試験の窓が作者のいまの作品を書き替え、
  試験の作品の config.json に番号を足す
*/
await mkdir(path.join(temporaryRoot, "user-data", "User"), { recursive: true });
await writeFile(
  path.join(temporaryRoot, "user-data", "User", "settings.json"),
  JSON.stringify({ "novelai.ime.notifyCurrentWork": false }, null, 2),
  "utf8"
);

/**
 * VS Codeの統合ターミナルから実行すると、親から `ELECTRON_RUN_AS_NODE=1` を
 * 引き継いでしまう。これが付いていると、テスト用に起動した `Code.exe` が
 * Electronではなく**Nodeとして立ち上がり**、`--disable-extensions` などを
 * Nodeのオプションとして解釈して `bad option:` で落ちる。
 *
 * 作者はVS Codeのターミナルから `npm run test:integration` を実行するので、
 * ここで外しておかないと統合テストが常に失敗する（実際に踏んだ）。
 * 他のVSCODE_* も、親のウィンドウへ繋ぎに行かせないために落とす。
 */
/**
 * どの版の VS Code で回すか。**既定は対応の下限の 1.90.0**（package.json の engines）。
 *
 * 新しい版でも回す（`npm run test:integration:latest` ＝ `--vscode=stable`）。
 * 1.90 には無い仕組みがあるため——新しい VS Code は拡張機能の中の
 * `globalThis.fetch` を差し替え、渡した待ち時間を捨てる（設計書6.63）。
 * 1.90 だけで回すと、差し替えに負ける形でも偽って通る。
 *
 * 引数 `--vscode=<版>` を環境変数 `VSCODE_TEST_VERSION` より優先する
 * （npm の script は Windows の cmd でも動かすので、`VAR=x cmd` の形が使えない）。
 * 取り寄せた VS Code は `.vscode-test/` に版ごとに溜まる（.gitignore 済み）。
 */
const versionArg = process.argv
  .slice(2)
  .find((arg) => arg.startsWith("--vscode="))
  ?.slice("--vscode=".length);
// 消す前に控える。VSCODE_TEST_VERSION も下の削除に巻き込まれるため
const requestedVersion = versionArg || process.env.VSCODE_TEST_VERSION || "1.90.0";
console.log(`統合テストを VS Code ${requestedVersion} で回します`);

// `extensionTestsEnv` は process.env へ**上書きマージ**されるだけで、
// 変数を消すことはできない。起動する側の環境から直接落とす。
for (const name of Object.keys(process.env)) {
  if (name === "ELECTRON_RUN_AS_NODE" || name.startsWith("VSCODE_")) {
    delete process.env[name];
  }
}

/*
  試験用の VS Code は起動するたびに自分を vscode:// の受け手として登録し、
  終わっても戻さない。外部AIの依頼が作者の知らない試験版の窓へ届いてしまう
  （2026-10-17）。起こす前に控え、終わったら（失敗しても）戻す。
  Ctrl+C で止めたときは finally を通らないので、そこでも戻してから抜ける
*/
const protocolSnapshot = snapshotProtocolHandler();
process.once("SIGINT", () => {
  restoreProtocolHandler(protocolSnapshot);
  process.exit(130);
});

try {
  await runTests({
    extensionDevelopmentPath: repositoryRoot,
    extensionTestsPath: path.join(repositoryRoot, "out", "src", "test", "run.js"),
    version: requestedVersion,
    // 保管庫（globalStorage）の場所を試験に教える。拡張機能の外からは
    // `context.globalStorageUri` が見えないので、使い捨ての user-data の場所を渡す
    // （知らせの記録・登録簿の写しが本当に書かれたかを確かめるため）
    extensionTestsEnv: {
      NOVELAI_TEST_USER_DATA: path.join(temporaryRoot, "user-data"),
    },
    launchArgs: [
      "--disable-extensions",
      "--disable-workspace-trust",
      "--user-data-dir",
      path.join(temporaryRoot, "user-data"),
      "--extensions-dir",
      path.join(temporaryRoot, "extensions"),
    ],
  });
} finally {
  restoreProtocolHandler(protocolSnapshot);
  // 閉じた直後の VS Code が記録（.dmp など）をまだ持っていることがある。片づけだけの失敗では、検査を落とさない
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch((error) => {
    console.warn(`一時フォルダーを片づけられませんでした（検査の結果には関わりません）：${temporaryRoot}\n${error}`);
  });
}

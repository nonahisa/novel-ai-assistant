/**
 * 画面の自動テストを起こす（設計書6.113）。
 *
 *   node scripts/e2e.mjs                                   # 全件（先に npm run build）
 *   node scripts/e2e.mjs test/e2e/<ファイル>.test.ts        # 1ファイルだけ
 *
 * Windows では、作者の画面とは別の、見えないデスクトップで起こす（sideDesktop.ps1）。試験用の VS Code は起きた瞬間に
 * 焦点を取り、作者の打ちかけの字が切れる。窓を画面の外へ動かす仕掛けは窓ができたあとに効くので、その瞬間に間に合わない。
 *
 * 窓を見ながら直すとき（NOVELAI_E2E_SHOW=1）と、Windows でない機械では、今いる画面で起こす。
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));
const args = [vitest, "run", "--config", "vitest.e2e.config.mts", ...process.argv.slice(2)];

const env = { ...process.env };
// 残っていると、VS Code が窓を出さずに Node として動く
delete env.ELECTRON_RUN_AS_NODE;

const aside = process.platform === "win32" && env.NOVELAI_E2E_SHOW !== "1";
const quote = (text) => `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
const result = aside
  ? spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("sideDesktop.ps1", import.meta.url))],
      // コマンドは環境変数で渡す（引数で渡すと、PowerShell が引用符を外して道の空白で切れる）
      { cwd: root, stdio: "inherit", env: { ...env, NOVELAI_SIDE_COMMAND: [process.execPath, ...args].map(quote).join(" ") } }
    )
  : spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", env });

if (result.error) throw result.error;
process.exit(result.status ?? 1);

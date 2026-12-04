import { existsSync } from "node:fs";
import path from "node:path";

/**
 * 試験の VS Code から **gh の鍵が届かない** 環境（`LaunchOptions.env` に渡す）。
 *
 * なぜ要るか：製品は VS Code の GitHub のサインインが無いとき、手元の機械なら `gh auth token` の鍵を
 * 借りる（`githubRepoPicker.ts` の `silentToken`・`shareWithEditor.ts` の `acquireGithubToken`）。
 * 母艦の PC の gh はログインしてあるので、そのまま起こすと試験の VS Code が作者の本物の GitHub へ出ていく
 * （作者のリポジトリの一覧を引く・非公開のリポジトリを作る側の窓へ進む）。
 *
 * - **PATH から gh のあるフォルダーだけを外す。** PATH を空にすると git も見えなくなり、
 *   「Gitが見つかりませんでした」で手前に止まる（見たい道まで進まない）
 * - gh が PATH に無くても効く鍵の環境変数（`GH_TOKEN` など）は空にする
 * - gh と git が同じフォルダーにある機械では、gh だけを外せないので落とす（黙って本物へ出ていかない）
 */
export function envWithoutGh(): Record<string, string> {
  const windows = process.platform === "win32";
  const ghName = windows ? "gh.exe" : "gh";
  const gitName = windows ? "git.exe" : "git";
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  const kept = pathValue
    .split(path.delimiter)
    .filter((dir) => dir.length > 0 && !existsSync(path.join(dir, ghName)));
  if (!kept.some((dir) => existsSync(path.join(dir, gitName)))) {
    throw new Error(
      "gh のあるフォルダーを PATH から外すと git も見えなくなります（gh と git が同じフォルダーにある）。この機械では、gh の鍵を切り離した試験を起こせません"
    );
  }
  return {
    PATH: kept.join(path.delimiter),
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
    GH_ENTERPRISE_TOKEN: "",
  };
}

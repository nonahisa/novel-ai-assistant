import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";

/**
 * フォルダーの**一覧だけ**を読めなくする（中のファイルは名指しなら在ると分かる）。「読めない」を「消した」と
 * みなす形を、本物のディスクで起こすため（2026-12-24）。
 *
 * Windows は権限（icacls）、ほかは権限の印（chmod）で拒む。**管理者（root）で動く CI では拒めない**ので、
 * 実際に一覧が投げるかを見て、起こせなければ false を返す（呼ぶ側は飛ばす）。
 * 必ず `restore` を呼んでから、フォルダーを消すこと。
 */
export function denyListing(folder: string): { denied: boolean; restore: () => void } {
  const user = os.userInfo().username;
  const restore = (): void => {
    if (process.platform === "win32") execFileSync("icacls", [folder, "/remove:d", user], { stdio: "pipe" });
    else fs.chmodSync(folder, 0o755);
  };
  try {
    if (process.platform === "win32") execFileSync("icacls", [folder, "/deny", `${user}:(RD)`], { stdio: "pipe" });
    // 一覧（r）だけを落とし、通り抜け（x）は残す
    else fs.chmodSync(folder, 0o311);
  } catch {
    return { denied: false, restore: () => undefined };
  }
  try {
    fs.readdirSync(folder);
    return { denied: false, restore };
  } catch {
    return { denied: true, restore };
  }
}

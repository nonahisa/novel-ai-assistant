/**
 * Windows で、作者の画面の上で画面のテストを始めさせない（vitest の globalSetup。設計書6.113）。
 *
 * 試験用の VS Code は起きた瞬間に焦点を取り、作者の打ちかけの字を切る。`scripts/e2e.mjs` は見えない別の
 * デスクトップで起こすが、`vitest` を直に呼ぶとそこを通らない。**自分が今どのデスクトップにいるかを
 * Windows に訊き**、違えば1件も起こさずに止める（起こした側の申告では、起こし損ねに気づけない）。
 *
 * 窓を見ながら直すとき（NOVELAI_E2E_SHOW=1）だけ通す。
 */
import { execFileSync } from "node:child_process";

/** `scripts/sideDesktop.ps1` が作るデスクトップの名前 */
const SIDE_DESKTOP = "novelai-e2e";

const ASK_DESKTOP = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace E2E -Name Desk -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint thread);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool GetUserObjectInformationW(IntPtr handle, int index, System.Text.StringBuilder text, int size, out int needed);
'@
$text = New-Object System.Text.StringBuilder 256
$needed = 0
if (-not [E2E.Desk]::GetUserObjectInformationW([E2E.Desk]::GetThreadDesktop([E2E.Desk]::GetCurrentThreadId()), 2, $text, 512, [ref]$needed)) { throw 'GetUserObjectInformation' }
$text.ToString()
`;

export default function setup(): void {
  if (process.platform !== "win32" || process.env.NOVELAI_E2E_SHOW === "1") return;
  const encoded = Buffer.from(ASK_DESKTOP, "utf16le").toString("base64");
  const name = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (name === SIDE_DESKTOP) return;
  throw new Error(
    `画面のテストを始めません：今いるデスクトップは「${name}」で、作者の画面の焦点を取ります。` +
      "npm run test:e2e か、node scripts/e2e.mjs test/e2e/<ファイル>.test.ts で起こしてください"
  );
}

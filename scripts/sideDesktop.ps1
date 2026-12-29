<#
  環境変数 NOVELAI_SIDE_COMMAND のコマンドを、作者の画面とは別の、見えないデスクトップで動かし、終わりの番号を返す。
  そこで開いた窓は、作者の画面の焦点を取れない。クリップボードは別にならない（作者と共用のまま）。
  scripts/e2e.mjs から呼ぶ。
#>
$ErrorActionPreference = 'Stop'
$command = $env:NOVELAI_SIDE_COMMAND
if (-not $command) { throw 'NOVELAI_SIDE_COMMAND がありません' }
Remove-Item Env:NOVELAI_SIDE_COMMAND

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class SideDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved; public string desktop; public string title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, reserved2; public IntPtr reserved3, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct JobLimits {
    public long perProcessTime, perJobTime; public uint flags; public UIntPtr minSet, maxSet; public uint activeProcesses;
    public UIntPtr affinity; public uint priority, scheduling;
    public ulong io1, io2, io3, io4, io5, io6; public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
    bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo startup, out ProcessInfo info);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);

  static IntPtr Std(int which) {
    IntPtr handle = GetStdHandle(which);
    SetHandleInformation(handle, 1, 1);
    return handle;
  }

  public static int Run(string command, string dir) {
    const string name = "novelai-e2e";
    IntPtr desktop = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();

    // この台本が途中で止められたら、試験と VS Code も一緒に終わらせる（見えない所に残ると、誰も気づけない）
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    JobLimits limits = new JobLimits { flags = 0x2000 };
    if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits)))) throw new Win32Exception();

    StartupInfo startup = new StartupInfo {
      desktop = "winsta0\\" + name, flags = 0x100, input = Std(-10), output = Std(-11), error = Std(-12)
    };
    startup.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInfo info;
    // 止めたまま作り（4）、上の束ねに入れてから動かす。黒い窓は出さない（0x08000000）
    if (!CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, dir, ref startup, out info))
      throw new Win32Exception();
    if (!AssignProcessToJobObject(job, info.process)) {
      Win32Exception error = new Win32Exception();
      TerminateProcess(info.process, 1);
      throw error;
    }
    ResumeThread(info.thread);
    WaitForSingleObject(info.process, 0xFFFFFFFF);
    int code;
    GetExitCodeProcess(info.process, out code);
    CloseDesktop(desktop);
    return code;
  }
}
'@

exit [SideDesktop]::Run($command, (Get-Location).Path)

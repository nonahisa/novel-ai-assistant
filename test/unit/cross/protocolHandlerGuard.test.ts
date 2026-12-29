import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  VSCODE_PROTOCOL_COMMAND_KEY,
  restoreProtocolHandler,
  snapshotProtocolHandler,
  withProtocolHandlerGuard,
} from "../../../scripts/protocolHandlerGuard.mjs";

/*
  試験用の VS Code が `vscode://` の受け手を書き換えたまま残す件（2026-10-17）。

  作者の機械で、`HKCU\Software\Classes\vscode\shell\open\command` が配布前の検査で
  起こした `.vscode-test` の 1.138.0 に書き換わっていた。入っている VS Code は
  取り返さないので、外部AIの run.request が作者の知らない試験版の窓を起こし、
  確認の窓が作者に見えなかった。

  試験の前に控え、終わったら（失敗しても）戻す。レジストリには本物で触らず、
  `reg` の呼び出しを差し替えて順番と引数を確かめる。
*/

interface Call {
  command: string;
  args: string[];
}

const BEFORE =
  "\r\nHKEY_CURRENT_USER\\Software\\Classes\\vscode\\shell\\open\\command\r\n" +
  '    (既定)    REG_SZ    "C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" --open-url -- "%1"\r\n';
const AFTER_TEST =
  "\r\nHKEY_CURRENT_USER\\Software\\Classes\\vscode\\shell\\open\\command\r\n" +
  '    (既定)    REG_SZ    "C:\\repo\\.vscode-test\\vscode-win32-x64-archive-1.90.0\\Code.exe" --open-url -- "%1"\r\n';

/** reg の作り物。query は queryOutputs を順に返す */
function fakeReg(options: { queryOutputs: Array<string | undefined>; exportStatus?: number; importStatus?: number }) {
  const calls: Call[] = [];
  const outputs = [...options.queryOutputs];
  const run = (command: string, args: string[]) => {
    calls.push({ command, args });
    const verb = args[0];
    if (verb === "query") {
      const out = outputs.length > 1 ? outputs.shift() : outputs[0];
      return out === undefined
        ? { status: 1, stdout: "", stderr: "指定されたレジストリ キーまたは値が見つかりません" }
        : { status: 0, stdout: out, stderr: "" };
    }
    if (verb === "export") return { status: options.exportStatus ?? 0, stdout: "", stderr: "" };
    if (verb === "import") return { status: options.importStatus ?? 0, stdout: "", stderr: "" };
    return { status: 1, stdout: "", stderr: "想定外" };
  };
  const logs: string[] = [];
  return { calls, run, log: (line: string) => logs.push(line), logs };
}

describe("試験用の VS Code が書き換えた vscode:// の受け手を戻す", () => {
  it("Windows 以外では何もしない（reg を呼ばない）", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE] });
    const result = await withProtocolHandlerGuard(async () => "走った", {
      platform: "linux",
      run: reg.run,
      log: reg.log,
    });
    expect(result).toBe("走った");
    expect(reg.calls).toEqual([]);
  });

  it("控えを取ってから試験を走らせ、書き換わっていたら控えから戻す", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, AFTER_TEST, BEFORE] });
    const order: string[] = [];
    const wrapped = (command: string, args: string[]) => {
      order.push(`reg ${args[0]}`);
      return reg.run(command, args);
    };
    await withProtocolHandlerGuard(
      async () => {
        order.push("試験");
      },
      { platform: "win32", run: wrapped, log: reg.log }
    );
    expect(order).toEqual(["reg query", "reg export", "試験", "reg query", "reg import", "reg query"]);
    // 鍵は vscode の受け手だけ（vscode-insiders には触らない）
    for (const call of reg.calls) {
      expect(call.command).toBe("reg");
      if (call.args[0] !== "import") expect(call.args[1]).toBe(VSCODE_PROTOCOL_COMMAND_KEY);
    }
    expect(VSCODE_PROTOCOL_COMMAND_KEY).toBe("HKCU\\Software\\Classes\\vscode\\shell\\open\\command");
    // 書き出した控えのファイルを、そのまま読み込み直す
    const exported = reg.calls.find((call) => call.args[0] === "export");
    const imported = reg.calls.find((call) => call.args[0] === "import");
    expect(imported?.args[1]).toBe(exported?.args[2]);
    expect(reg.logs.join("\n")).toContain("戻しました");
  });

  it("試験が失敗しても戻す（失敗はそのまま投げ直す）", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, AFTER_TEST, BEFORE] });
    await expect(
      withProtocolHandlerGuard(
        async () => {
          throw new Error("試験が落ちた");
        },
        { platform: "win32", run: reg.run, log: reg.log }
      )
    ).rejects.toThrow("試験が落ちた");
    expect(reg.calls.map((call) => call.args[0])).toContain("import");
  });

  it("書き換わっていなければ読み込み直さない", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, BEFORE] });
    await withProtocolHandlerGuard(async () => undefined, { platform: "win32", run: reg.run, log: reg.log });
    expect(reg.calls.map((call) => call.args[0])).toEqual(["query", "export", "query"]);
  });

  it("控えが取れなかった（キーが無い）ときは戻さない——値を勝手に作らない", async () => {
    const reg = fakeReg({ queryOutputs: [undefined, AFTER_TEST] });
    await withProtocolHandlerGuard(async () => undefined, { platform: "win32", run: reg.run, log: reg.log });
    expect(reg.calls.map((call) => call.args[0])).toEqual(["query"]);
    expect(reg.logs.join("\n")).toContain("控え");
  });

  it("書き出しに失敗したときも戻さない", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, AFTER_TEST], exportStatus: 1 });
    await withProtocolHandlerGuard(async () => undefined, { platform: "win32", run: reg.run, log: reg.log });
    expect(reg.calls.map((call) => call.args[0])).toEqual(["query", "export"]);
  });

  it("戻すのは1回だけ（Ctrl+C の後始末と finally が重なっても）", () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, AFTER_TEST, BEFORE] });
    const snapshot = snapshotProtocolHandler({ platform: "win32", run: reg.run, log: reg.log });
    expect(snapshot).toBeDefined();
    restoreProtocolHandler(snapshot, { run: reg.run, log: reg.log });
    restoreProtocolHandler(snapshot, { run: reg.run, log: reg.log });
    expect(reg.calls.filter((call) => call.args[0] === "import")).toHaveLength(1);
  });

  it("読み込み直しに失敗したら、そう書く（試験の結果は変えない）", async () => {
    const reg = fakeReg({ queryOutputs: [BEFORE, AFTER_TEST], importStatus: 1 });
    const result = await withProtocolHandlerGuard(async () => "通った", {
      platform: "win32",
      run: reg.run,
      log: reg.log,
    });
    expect(result).toBe("通った");
    expect(reg.logs.join("\n")).toContain("戻せませんでした");
  });
});

/*
  試験の途中で機械が止まると、受け手は試験用のまま残る。次の試験がそれを「前の値」として控えて戻していたので、
  何度試験をしても直らなかった（一時フォルダーに残っていた控え14個のうち12個が試験用。2026-12-26）。
*/
describe("始める前から、受け手が試験用のまま残っている", () => {
  const GOOD = '"C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" --open-url -- "%1"';
  const LEFT = '"C:\\repo\\.vscode-test\\vscode-win32-x64-archive-1.90.0\\Code.exe" --open-url -- "%1"';
  let tempDir = "";
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-guard-test-"));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** `reg export` が書く形（UTF-16・BOM つき） */
  const regText = (value: string, key = "HKEY_CURRENT_USER\\Software\\Classes\\vscode\\shell\\open\\command"): string =>
    `\uFEFFWindows Registry Editor Version 5.00\r\n\r\n[${key}]\r\n@="${value.replace(/[\\"]/g, (one) => `\\${one}`)}"\r\n\r\n`;
  const put = (name: string, text: string, minutesAgo: number): string => {
    const file = path.join(tempDir, name);
    fs.writeFileSync(file, text, "utf16le");
    const at = new Date(Date.now() - minutesAgo * 60_000);
    fs.utimesSync(file, at, at);
    return file;
  };
  /** 値を1つ持つ、作り物のレジストリ。書き出しと読み込みは、一時フォルダーのファイルで本当に行う */
  function registry(value: string) {
    const calls: string[] = [];
    const logs: string[] = [];
    const state = { value, importWorks: true };
    const run = (_command: string, args: string[]) => {
      calls.push(args[0]);
      if (args[0] === "query") return { status: 0, stdout: `    (既定)    REG_SZ    ${state.value}\r\n`, stderr: "" };
      if (args[0] === "export") fs.writeFileSync(args[2], regText(state.value), "utf16le");
      if (args[0] === "import") {
        if (!state.importWorks) return { status: 1, stdout: "", stderr: "アクセスが拒否されました" };
        const line = fs.readFileSync(args[1], "utf16le").split("\r\n").find((one) => one.startsWith("@="));
        state.value = JSON.parse((line ?? "").slice(2)) as string;
      }
      return { status: 0, stdout: "", stderr: "" };
    };
    const guard = (task: () => void) =>
      withProtocolHandlerGuard(async () => task(), { platform: "win32", run, log: (line) => logs.push(line), tempDir, exists: (file) => !file.includes("Gone") });
    return { state, calls, logs, guard };
  }

  it("前の試験で控えた、試験用でない値へ戻してから始める。終わりも、その値に戻る", async () => {
    const reg = registry(GOOD);
    await reg.guard(() => (reg.state.value = LEFT));
    expect(reg.state.value).toBe(GOOD);
    // 次の試験の途中で機械が止まった
    reg.state.value = LEFT;
    let atStart = "";
    await reg.guard(() => {
      atStart = reg.state.value;
      reg.state.value = LEFT;
    });
    expect(atStart).toBe(GOOD);
    expect(reg.state.value).toBe(GOOD);
    expect(reg.logs.join("\n")).toContain("試験用の VS Code を指したまま残っていました");
    // 何度止まっても戻せる
    reg.state.value = LEFT;
    await reg.guard(() => undefined);
    expect(reg.state.value).toBe(GOOD);
  });

  it("残っている控えのうち、試験用でない、いちばん新しい物を使う。試験用の控え・別のキーの控えは読み込まない", async () => {
    put("novelai-vscode-protocol-1-1.reg", regText(GOOD.replace("Local", "Old")), 60);
    put("novelai-vscode-protocol-2-2.reg", regText(GOOD), 50);
    put("novelai-vscode-protocol-3-3.reg", regText(LEFT), 10);
    put("novelai-vscode-protocol-4-4.reg", regText(GOOD, "HKEY_CURRENT_USER\\Software\\Classes\\ほか"), 5);
    put("novelai-vscode-protocol-5-5.reg", "", 1);
    // もう無い exe・空の値・ほかの exe・既定の値のほかにも値がある控え
    put("novelai-vscode-protocol-6-6.reg", regText(GOOD.replace("Local", "Gone")), 1);
    put("novelai-vscode-protocol-7-7.reg", regText(""), 1);
    put("novelai-vscode-protocol-8-8.reg", regText(GOOD.replace("Code.exe", "Other.exe")), 1);
    put("novelai-vscode-protocol-9-9.reg", regText(GOOD.replace("Local", "Two")).replace("\r\n\r\n[", "\r\n\r\n[").replace(/\r\n\r\n$/, '\r\n"ほか"="値"\r\n\r\n'), 1);
    put("ほかの控え.reg", regText(GOOD.replace("Local", "Other")), 1);
    const reg = registry(LEFT);
    await reg.guard(() => undefined);
    expect(reg.state.value).toBe(GOOD);
  });

  it("戻せる控えが無ければ、値を作らず、試験用の値を控えにもしない", async () => {
    put("novelai-vscode-protocol-3-3.reg", regText(LEFT), 10);
    const reg = registry(LEFT);
    await reg.guard(() => undefined);
    expect(reg.calls).toEqual(["query"]);
    expect(reg.state.value).toBe(LEFT);
    expect(reg.logs.join("\n")).toContain("試験用でない控えが無い");
    expect(fs.readdirSync(tempDir)).toEqual(["novelai-vscode-protocol-3-3.reg"]);
  });

  it("控えを読み込めなければ、そう書いて試験は続ける。控えは消さない", async () => {
    const kept = put("novelai-vscode-protocol-2-2.reg", regText(GOOD), 50);
    const reg = registry(LEFT);
    reg.state.importWorks = false;
    let ran = false;
    await reg.guard(() => (ran = true));
    expect(ran).toBe(true);
    expect(reg.calls).toEqual(["query", "import", "query"]);
    expect(reg.logs.join("\n")).toContain(kept);
    expect(fs.existsSync(kept)).toBe(true);
  });
});

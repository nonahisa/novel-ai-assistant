import { beforeEach, describe, expect, test, vi } from "vitest";
import { FileSystemError, workspace } from "../support/vscodeStub";

const failure = vi.hoisted(() => vi.fn());
vi.mock("../../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workLog: () => ({ failure }),
}));

const { createReadableLog } = await import("../../../src/core/readableLog");

/** 作者が読む記録（相談・送信量）の書き足し。1件の失敗が、あとの記録を止めないこと */
describe("読める記録の書き足し", () => {
  const files = new Map<string, Uint8Array>();
  let refuse = false;
  const entry = (text: string) => ({ target: "C:/作品/.aiwriter/logs/chat.md", workFolder: "C:/作品", header: "見出し\n", text });
  const written = (): string => new TextDecoder().decode([...files.values()][0]);

  beforeEach(() => {
    files.clear();
    refuse = false;
    failure.mockReset();
    Object.assign(workspace.fs, {
      createDirectory: async () => undefined,
      readFile: async (uri: { fsPath: string }) => {
        const found = files.get(uri.fsPath);
        if (!found) throw new FileSystemError(uri.fsPath, "FileNotFound");
        return found;
      },
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        if (refuse) throw new Error("ほかのアプリが使用中です");
        files.set(uri.fsPath, bytes);
      },
    });
  });

  test("書けなかった1件は、次の1件と一緒に書く", async () => {
    const log = createReadableLog({ label: "相談の記録", maxBytes: 10_000 });
    refuse = true;
    log.append(entry("一\n"));
    await log.settled();
    refuse = false;
    log.append(entry("二\n"));
    await log.settled();
    expect(written()).toBe("見出し\n一\n二\n");
  });

  test("書けなかったことの控えまで失敗しても、あとの記録は止まらない", async () => {
    failure.mockImplementation(() => {
      throw new Error("ログの置き場を作れない");
    });
    const log = createReadableLog({ label: "相談の記録", maxBytes: 10_000 });
    refuse = true;
    log.append(entry("一\n"));
    await expect(log.settled()).resolves.toBeUndefined();
    refuse = false;
    log.append(entry("二\n"));
    await log.settled();
    expect(written()).toBe("見出し\n一\n二\n");
  });
});

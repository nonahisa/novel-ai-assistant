import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { startLocalAiGate } from "../../../src/features/localAiGate";
import { localAiGate, setLocalAiGate, type LocalAiGate } from "../../../src/core/localAiGate";
import {
  acquireCall,
  acquireRun,
  activeCallCount,
  currentRunLabel,
  resetAiSequence,
} from "../../../src/core/aiSequence";
import { LOCAL_AI_LEASE_DIRECTORY, serializeLease } from "../../../src/core/localAiLease";
import { removeTempFolder } from "../support/tempFolder";

/** 待たずに順番を取る口（モデルを下ろす操作。設計書6.76.5）。札は本物のファイルで見る */
let storage: string;
let handle: { dispose(): unknown } | undefined;

beforeEach(() => {
  resetAiSequence();
  storage = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-gate-hold-"));
  handle = startLocalAiGate({ globalStorageUri: vscode.Uri.file(storage) } as never);
});
afterEach(() => {
  handle?.dispose();
  resetAiSequence();
  removeTempFolder(storage);
});

const file = (name: string) => path.join(storage, LOCAL_AI_LEASE_DIRECTORY, name);

function otherWindowHolds(name: "run.json" | "lease.json"): void {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(
    file(name),
    serializeLease({
      version: 1,
      token: "other",
      // 生きているプロセスとして見せる
      pid: process.pid,
      host: "extension",
      label: "誤字脱字検知",
      windowName: "別の作品",
      startedAt: new Date().toISOString(),
    })
  );
}

describe("待たずに順番を取る", () => {
  test("空いていれば取れ、持っているあいだこの窓の送信も一括処理も通さない。返すと元に戻る", async () => {
    const hold = await localAiGate()!.tryHold!("解放");
    expect(hold.kind).toBe("held");
    expect(fs.existsSync(file("run.json"))).toBe(true);
    expect(fs.existsSync(file("lease.json"))).toBe(true);
    expect(currentRunLabel()).toBe("解放");
    expect(activeCallCount()).toBe(1);

    if (hold.kind === "held") hold.release();
    expect(currentRunLabel()).toBeUndefined();
    expect(activeCallCount()).toBe(0);
    await vi.waitFor(() => {
      expect(fs.existsSync(file("run.json"))).toBe(false);
      expect(fs.existsSync(file("lease.json"))).toBe(false);
    });
  });

  // 一括処理のチャンクの合間（run.json だけ）でも、下ろさない
  test.each(["run.json", "lease.json"] as const)("別の窓が %s を持っていれば、待たずに相手の名前を返す", async (name) => {
    otherWindowHolds(name);
    const hold = await localAiGate()!.tryHold!("解放");
    expect(hold).toEqual({ kind: "busy", who: "別の窓（別の作品）の「誤字脱字検知」" });
    // この窓の順番を握ったままにしない
    expect(currentRunLabel()).toBeUndefined();
    expect(activeCallCount()).toBe(0);
    expect(JSON.parse(fs.readFileSync(file(name), "utf8")).token).toBe("other");
  });

  test("この窓の一括処理・単発の送信の最中なら取らない", async () => {
    const leaveRun = await acquireRun("矛盾検知");
    expect(await localAiGate()!.tryHold!("解放")).toEqual({ kind: "busy", who: "この窓の「矛盾検知」" });
    leaveRun();

    const leaveCall = await acquireCall();
    expect(await localAiGate()!.tryHold!("解放")).toEqual({ kind: "busy", who: "この窓のAIの処理" });
    leaveCall();

    const hold = await localAiGate()!.tryHold!("解放");
    expect(hold.kind).toBe("held");
    if (hold.kind === "held") hold.release();
  });
});

describe("製品のつなぎ：門とほかのプログラムのロックを続けて取る", () => {
  const release = vi.fn();
  afterEach(() => {
    vi.doUnmock("../../../src/core/sharedAiLockNode");
    vi.resetModules();
    release.mockClear();
  });

  async function holdWith(shared: unknown) {
    vi.resetModules();
    vi.doMock("../../../src/core/sharedAiLockNode", () => ({ tryTakeSharedAiLock: async () => shared }));
    const gate = await import("../../../src/core/localAiGate");
    gate.setLocalAiGate({
      enter: async () => () => undefined,
      runEnded: () => undefined,
      tryHold: async () => ({ kind: "held", release }),
    } satisfies LocalAiGate);
    const { vscodeUnloadDeps } = await import("../../../src/features/unloadLocalModels");
    return vscodeUnloadDeps().hold("解放");
  }

  test("ほかのプログラムが持っていれば、名乗りを言って、先に取った順番を返す", async () => {
    expect(await holdWith({ kind: "busy", owner: "測りの台本" })).toEqual({
      kind: "busy",
      who: "手元のAIを使うほかのプログラム（測りの台本）",
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("両方取れたら、返すときに両方返す", async () => {
    const releaseShared = vi.fn(async () => undefined);
    const hold = await holdWith({ kind: "held", release: releaseShared });
    expect(hold.kind).toBe("held");
    if (hold.kind === "held") await hold.release();
    expect(release).toHaveBeenCalledTimes(1);
    expect(releaseShared).toHaveBeenCalledTimes(1);
    setLocalAiGate(undefined);
  });
});

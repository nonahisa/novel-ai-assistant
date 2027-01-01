import * as vscode from "vscode";
import { atomicWriteFile } from "../core/atomicWrite";
import { readWorkLearning, supportsWorkLearning } from "../core/imeWorkLearning";
import * as path from "../core/paths";
import { randomHex } from "../core/runtime";
import { findImeEngine, runImeEngine } from "./imeLearningSync";

/** 学習した文字変換を出し入れするエンジンの口。試験は作り物を渡す */
export interface WorkLearningEngine {
  /** 作品ごとの書き出しと受け取りができるエンジンか。できない間は、画面に何も出さない */
  canSync(): Promise<boolean>;
  /** このパソコンで学習した、作品1つの分 */
  exportWork(workUid: string): Promise<{ device: string; text: string; lines: number }>;
  /** ほかの端末の分を足す（もう在る分・自分の分は、エンジンが飛ばす） */
  importWork(workUid: string, device: string, text: string): Promise<void>;
}

export interface EngineProcess {
  /** エンジンの場所と、入れ替わったら変わる印。無ければ undefined */
  find(): Promise<{ exe: string; stamp: string } | undefined>;
  run(exe: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** Rittoku IME のエンジン（`rittoku-ime-core`） */
export const imeEngineProcess: EngineProcess = {
  async find() {
    const exe = await findImeEngine();
    if (!exe) return undefined;
    const stat = await vscode.workspace.fs.stat(path.toUri(exe));
    return { exe, stamp: `${exe}:${stat.mtime}:${stat.size}` };
  },
  run: runImeEngine,
};

/** 一時のフォルダーを作って使い、終わったら消す */
async function withTemp<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = path.join((await import("node:os")).tmpdir(), `novelai-ime-work-${randomHex(6)}`);
  await vscode.workspace.fs.createDirectory(path.toUri(dir));
  try {
    return await use(dir);
  } finally {
    try {
      await vscode.workspace.fs.delete(path.toUri(dir), { recursive: true, useTrash: false });
    } catch {
      // 一時の所は OS が片づける
    }
  }
}

export function createWorkLearningEngine(process: EngineProcess = imeEngineProcess): WorkLearningEngine {
  let known: { stamp: string; ok: boolean } | undefined;
  const ready = async (): Promise<string> => {
    const found = await process.find();
    if (!found) throw new Error("Rittoku IME のエンジンが見つかりません");
    return found.exe;
  };
  return {
    async canSync() {
      const found = await process.find().catch(() => undefined);
      if (!found) return false;
      // IME を入れ替えたら訊き直す
      if (known?.stamp !== found.stamp) {
        // **知らない命令を渡すだけ**（使い方の文が返る）。`supportsWorkLearning` の説明
        const usage = await process.run(found.exe, ["help"]).catch(() => undefined);
        if (!usage || `${usage.stdout}${usage.stderr}`.trim() === "") return false;
        known = { stamp: found.stamp, ok: supportsWorkLearning(`${usage.stdout}\n${usage.stderr}`) };
      }
      return known.ok;
    },
    async exportWork(workUid) {
      const exe = await ready();
      return withTemp(async (dir) => {
        const out = path.join(dir, "out.jsonl");
        const run = await process.run(exe, ["sync-out", "--work", workUid, "--file", out]);
        if (run.code !== 0) throw new Error(`sync-out --work が終了コード ${run.code}`);
        const copy = readWorkLearning(await vscode.workspace.fs.readFile(path.toUri(out)));
        if (typeof copy === "string") throw new Error(copy);
        return copy;
      });
    },
    async importWork(workUid, device, text) {
      const exe = await ready();
      await withTemp(async (dir) => {
        const file = path.join(dir, `in-${device}.jsonl`);
        await atomicWriteFile(file, new TextEncoder().encode(text), { mode: "create" });
        const run = await process.run(exe, ["sync-in", "--work", workUid, file]);
        if (run.code !== 0) throw new Error(`sync-in --work が終了コード ${run.code}`);
      });
    },
  };
}

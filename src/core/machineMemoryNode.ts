import * as os from "node:os";
import { parseNvidiaSmi } from "./gpuLoad";
import { runNvidiaSmi } from "./localAiLeaseNode";
import { gpuTotalBytesOf, type MachineMemory } from "./modelMemoryFit";

/**
 * この機械の RAM と GPU のメモリを読む（設計書6.76.4。**Node 専用**）。
 *
 * **必ず `canRunProcesses()` で確かめてから動的 import する**（CLAUDE.md 規則7）。
 * `node:os` と `nvidia-smi` を使うので、静的に引くとブラウザ版が起動した瞬間に落ちる。
 *
 * GPU は既存の `nvidia-smi` の読み（`gpuLoad.ts`）を使う。入っていない・失敗した・
 * 読めないときは GPU を undefined にして、RAM だけで見る。
 */
export async function readMachineMemory(): Promise<MachineMemory> {
  const smi = await runNvidiaSmi();
  const gpuTotalBytes =
    smi.kind === "ok" ? gpuTotalBytesOf(parseNvidiaSmi(smi.stdout)) : undefined;
  return {
    ramFreeBytes: os.freemem(),
    ramTotalBytes: os.totalmem(),
    ...(gpuTotalBytes !== undefined ? { gpuTotalBytes } : {}),
  };
}

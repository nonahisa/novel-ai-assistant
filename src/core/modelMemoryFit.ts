import type { GpuSample } from "./gpuLoad";

/**
 * 機械のメモリを超える手元のモデルを、選ぶ窓で前もって知らせる（設計書6.76.4）。
 *
 * 元は 2026-11-06 の Mac の観察：8GB の Mac で gemma4:e2b（`/api/tags` の大きさ
 * 7.5GB）が「model requires 6.9 GiB but only 4.8 GiB are available」で載らなかった。
 * 製品は載せたあとの失敗を正しく返すが、**選ぶ時点では何も言わなかった。**
 *
 * ## 見込みの式
 *
 * 　モデルの大きさ（`/api/tags` の size、バイト） ＞ RAM の全体 ＋ GPU のメモリの全体
 *
 * - **倍率も読む長さの分も足さない。** 上の Ollama の文の 6.9GiB は、7.5×10⁹ バイトを
 *   GiB に直した数（約7.0）とほぼ同じで、既定の長さでは Ollama 自身の見積もりも
 *   ファイルの大きさとほぼ同じだった。選ぶ窓では実際に送る `num_ctx` が分からず
 *   （`contextWindow` は申告の 131,072 などで、それで見積もると全部の行に注意が付く）、
 *   足す根拠のある数が無い。足りない分は「見込み」の言い方で吸う
 * - **GPU は全体を見る（使用量を引かない）。** 前にこちらが載せたモデルが残って
 *   いるだけで使用量が増え、空振りの注意になる（`gpuLoad.ts` の実測の記録）
 * - **RAM も全体で見る（空きで見ない）。** 空きで比べると、いま載っているモデル自身の行に
 *   注意が付き、macOS ではキャッシュを除いた小さい空きで知らせが多すぎる。作者が頼んだのは
 *   「機械のメモリを超えるモデル」なので、全体を超える＝本当に載らないものだけを知らせる
 *   （2026-12-06 の決定）。そのため元の Mac の件（全体 8GB・7.5GB のモデル）は拾わない
 *
 * **VS Code にも Node にも頼らない。** 機械の数は呼ぶ側（`machineMemoryNode.ts`）が読む。
 */

/** 比べる機械の数（バイト）。**読めなかった GPU は undefined**（RAM だけで見る） */
export interface MachineMemory {
  readonly ramTotalBytes: number;
  readonly gpuTotalBytes?: number;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/**
 * モデルが機械のメモリを超えそうか。**分からないときは false**（注意を出さない側へ倒す
 * ——当て推量の注意で、作者が使えるモデルを避けるほうが困る）。
 */
export function modelExceedsMachineMemory(
  modelBytes: number | undefined,
  machine: MachineMemory
): boolean {
  if (!positive(modelBytes)) return false;
  if (!positive(machine.ramTotalBytes)) return false;
  const gpu = positive(machine.gpuTotalBytes) ? machine.gpuTotalBytes : 0;
  return modelBytes > machine.ramTotalBytes + gpu;
}

/**
 * GPU のメモリの全体（バイト）。複数枚なら足す（Ollama は分けて載せられる）。
 * 読めた GPU が無ければ undefined。
 */
export function gpuTotalBytesOf(samples: readonly GpuSample[]): number | undefined {
  if (samples.length === 0) return undefined;
  return samples.reduce((sum, one) => sum + one.memoryTotalMiB * MIB, 0);
}

/**
 * GB の書き方。**1024 で割る**——nvidia-smi の 8,188MiB を「8GB」と読ませたいため
 * （1000 で割ると 8.6GB になり、作者が知っている「8GB の GPU」と食い違う）。
 * 10未満は小数1桁（.0 は落とす）、10以上は整数。
 */
export function formatMemoryGb(bytes: number): string {
  const gb = bytes / GIB;
  if (gb >= 10) return `${Math.round(gb)}GB`;
  const rounded = Math.round(gb * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}GB`;
}

/**
 * 選ぶ窓の行の説明へ添える1行。超えないとき・機械の数が無いとき
 * （ブラウザ版・別のパソコンの Ollama）は undefined。
 *
 * **比べた数（全体）を名乗る。断定しない・モデルを勧めない**（作者が選べばそのまま使える）。
 */
export function machineMemoryNoteFor(
  modelBytes: number | undefined,
  machine: MachineMemory | undefined
): string | undefined {
  if (!machine || !modelExceedsMachineMemory(modelBytes, machine)) return undefined;
  const parts = [`RAM ${formatMemoryGb(machine.ramTotalBytes)}`];
  if (positive(machine.gpuTotalBytes)) parts.push(`GPU ${formatMemoryGb(machine.gpuTotalBytes)}`);
  return (
    `$(warning) このパソコンのメモリ（${parts.join("・")}）より大きいモデルです。` +
    "読み込めないか、とても遅くなることがあります"
  );
}

/**
 * 注意を説明の**頭に**置く。説明（QuickPick の detail）は1行で「…」に切れるので、
 * 後ろへ足すと読めない（`imageNoteFor` と同じ並べ方）。
 */
export function withMemoryNote(
  note: string | undefined,
  detail: string | undefined
): string | undefined {
  if (!note) return detail;
  return detail ? `${note}　${detail}` : note;
}

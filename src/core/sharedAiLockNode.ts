import { promises as fs } from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { messageOf } from "./errorMessage";

/**
 * この機械のほかのプログラムと、手元のAIを使う順番を取るロック（設計書6.76.5）。
 *
 * 製品の順番待ち（`localAiLease.ts`）は、この拡張機能の窓と MCP サーバーしか見ない。
 * Rittoku IME の先読みや測りの台本は、一時フォルダーの `novelai-ollama.lock` という
 * **フォルダー**を作って順番を取る（作れたら自分の物。中の `owner.txt` に名乗りを書く）。
 * モデルを下ろすと、相手の途中の仕事を壊すので、下ろす操作だけはこちらも取る。
 *
 * Node 専用。**静的 import しない**（実装ルール7）。
 */

/** これより古いロックは、置き去りとみなす（ほかのプログラムと同じ決まり） */
export const SHARED_LOCK_STALE_MS = 90 * 60_000;

const OWNER_FILE = "owner.txt";

export function sharedAiLockPath(): string {
  return nodePath.join(os.tmpdir(), "novelai-ollama.lock");
}

export type SharedLockEntry =
  | { readonly kind: "held"; readonly release: () => Promise<void> }
  | { readonly kind: "busy"; readonly owner?: string }
  | { readonly kind: "unavailable"; readonly reason: string };

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** 名乗りの全文。無い・読めないときは undefined */
async function readOwner(directory: string): Promise<string | undefined> {
  try {
    const text = await fs.readFile(nodePath.join(directory, OWNER_FILE), "utf8");
    return text.trim() === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/** 画面に出せる1行にする。ほかの文字コードで書かれて化けた物は出さない */
function ownerLine(text: string | undefined): string | undefined {
  const line = text
    ?.split(/\r?\n/)
    .map((part) => part.replace(/\p{Cc}|\uFEFF/gu, "").trim())
    .find((part) => part !== "");
  if (!line || line.includes(String.fromCharCode(0xfffd))) return undefined;
  const chars = [...line];
  return chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : line;
}

/** 待たずに取る。持たれていれば `busy` */
export async function tryTakeSharedAiLock(
  owner: string,
  directory: string = sharedAiLockPath(),
  now: number = Date.now()
): Promise<SharedLockEntry> {
  try {
    await fs.mkdir(directory);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") return { kind: "unavailable", reason: messageOf(error) };
    const text = await readOwner(directory);
    let age: number;
    try {
      age = now - (await fs.stat(directory)).mtimeMs;
    } catch {
      // 見ているあいだに返された。取り直さず、使われていたことにする（押し直せば取れる）
      return { kind: "busy" };
    }
    /*
      置き去りのロックでは止めない。ただし**相手の物なので消さない**。
      Strata のロックは、モデルを下ろすまで何時間でも持つ決まりなので、古くても持ち主が居るとみなす
    */
    if (age >= SHARED_LOCK_STALE_MS && !/strata/i.test(text ?? "")) {
      return { kind: "held", release: async () => undefined };
    }
    const line = ownerLine(text);
    return { kind: "busy", ...(line ? { owner: line } : {}) };
  }

  const text = `${owner}\nプロセス ${process.pid}\n${new Date(now).toISOString()}\n`;
  const ownerPath = nodePath.join(directory, OWNER_FILE);
  // 名乗りを書けなくても、フォルダーを作れた時点でロックは取れている
  await fs.writeFile(ownerPath, text, "utf8").catch(() => undefined);
  return {
    kind: "held",
    release: async () => {
      // 置き去りとみなされて、ほかのプログラムが取り直していたら触らない
      const current = await readOwner(directory);
      if (current !== undefined && current !== text) return;
      await fs.unlink(ownerPath).catch(() => undefined);
      // 中に知らない物があれば残る（`rmdir` は空のときだけ消す）
      await fs.rmdir(directory);
    },
  };
}

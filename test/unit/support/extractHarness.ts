import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import * as os from "node:os";
import { vi } from "vitest";
import { FileSystemError, FileType, window, workspace } from "./vscodeStub";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { removeTempFolderAsync } from "./tempFolder";

/**
 * 設定資料の抽出を、**本物の台帳・本物の塊の切り方・本物の一時フォルダー**で
 * 入口から1回通すための前準備。
 *
 * `extractCharactersFlow.test.ts` は塊の切り方も台帳も作り物なので、
 * 「どの話の本文を送ったか」「承認待ちに何が残ったか」を見られない。
 * 偽物にするのは AI だけで、返す答えは試験が決める。
 *
 * **AI の登録簿（`ai/registry.ts` の `ensureConfigured`）は、使う試験の側で差し替える**
 * （`vi.mock` は書いたファイルにしか効かない）：
 *
 *   vi.mock("../../../src/ai/registry", () => ({
 *     ensureConfigured: async () => harness.resolved(),
 *   }));
 */

/** 本物のファイルシステムを `workspace.fs` に見せる */
export function nodeBackedFs(): typeof workspace.fs {
  const asMissing = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") {
        throw new FileSystemError("missing", "FileNotFound");
      }
      throw error;
    }
  };
  return {
    createDirectory: async (uri: { fsPath: string }) => {
      await fsp.mkdir(uri.fsPath, { recursive: true });
    },
    stat: (uri: { fsPath: string }) =>
      asMissing(async () => {
        const stat = await fsp.stat(uri.fsPath);
        return {
          type: stat.isDirectory() ? FileType.Directory : FileType.File,
          size: stat.size,
          ctime: stat.ctimeMs,
          mtime: stat.mtimeMs,
        };
      }),
    readFile: (uri: { fsPath: string }) =>
      asMissing(async () => new Uint8Array(await fsp.readFile(uri.fsPath))),
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      await fsp.mkdir(nodePath.dirname(uri.fsPath), { recursive: true });
      await fsp.writeFile(uri.fsPath, bytes);
    },
    readDirectory: (uri: { fsPath: string }) =>
      asMissing(async () =>
        (await fsp.readdir(uri.fsPath, { withFileTypes: true })).map((entry) => [
          entry.name,
          entry.isDirectory() ? FileType.Directory : FileType.File,
        ])
      ),
    rename: async (
      from: { fsPath: string },
      to: { fsPath: string },
      options?: { overwrite?: boolean }
    ) => {
      if (!options?.overwrite) {
        const exists = await fsp.stat(to.fsPath).then(
          () => true,
          () => false
        );
        if (exists) throw new FileSystemError("exists", "FileExists");
      }
      await fsp.rename(from.fsPath, to.fsPath);
    },
    delete: (uri: { fsPath: string }) => asMissing(() => fsp.rm(uri.fsPath, { recursive: true })),
  } as unknown as typeof workspace.fs;
}

/** AI へ送った1回分 */
export interface SentPrompt {
  systemPrompt: string;
  userPrompt: string;
}

export interface ExtractHarness {
  /** 作品のフォルダー（一時フォルダー） */
  readonly root: string;
  readonly work: WorkEntry;
  /** AI へ送ったもの（古い順） */
  readonly sent: SentPrompt[];
  /** 送った文から答えを作る。試験が差し替える */
  answer: (userPrompt: string) => unknown;
  /** 設定（`novelai.…` の残りの名前）。無い鍵は既定値 */
  readonly settings: Record<string, unknown>;
  /** 画面に出た知らせ（種類と文） */
  readonly notices: Array<{ kind: "info" | "warning" | "error"; message: string }>;
  /** 進み具合の題 */
  readonly progressTitles: string[];
  registry(): AIRegistry;
  /** `ensureConfigured` が返すもの */
  resolved(): unknown;
  put(relative: string, text: string): Promise<string>;
  read(relative: string): Promise<string | undefined>;
  readJson<T>(relative: string): Promise<T | undefined>;
  /** 下にあるファイルの相対の道（`/` 区切り） */
  list(relative: string): Promise<string[]>;
  dispose(): Promise<void>;
}

/**
 * 前準備を1つ作る。`workspace`・`window` の代役も差し替えるので、試験ごとに作り直し、
 * 終わりに `dispose()` を呼ぶ。
 */
export async function createExtractHarness(): Promise<ExtractHarness> {
  const base = await fsp.mkdtemp(nodePath.join(os.tmpdir(), "novelai-extract-"));
  const root = nodePath.join(base, "氷の街");
  await fsp.mkdir(nodePath.join(root, "本文"), { recursive: true });

  const sent: SentPrompt[] = [];
  const settings: Record<string, unknown> = {};
  const notices: ExtractHarness["notices"] = [];
  const progressTitles: string[] = [];

  workspace.fs = nodeBackedFs();
  workspace.textDocuments = [];
  workspace.getConfiguration = (() => ({
    get: (key: string, defaultValue?: unknown) => (key in settings ? settings[key] : defaultValue),
    inspect: () => undefined,
  })) as unknown as typeof workspace.getConfiguration;
  Object.assign(window, {
    showInformationMessage: vi.fn(async (message: string) => {
      notices.push({ kind: "info", message });
      return undefined;
    }),
    showWarningMessage: vi.fn(async (message: string) => {
      notices.push({ kind: "warning", message });
      return undefined;
    }),
    showErrorMessage: vi.fn(async (message: string) => {
      notices.push({ kind: "error", message });
      return undefined;
    }),
    withProgress: vi.fn(async (options: { title?: string }, task: (...args: unknown[]) => unknown) => {
      progressTitles.push(String(options.title ?? ""));
      return task(
        { report: vi.fn() },
        { isCancellationRequested: false, onCancellationRequested: vi.fn() }
      );
    }),
  });

  const harness: ExtractHarness = {
    root,
    work: {
      id: "work_extract",
      title: "氷の街",
      folderPath: root,
      registeredAt: "2026-12-23T00:00:00.000Z",
    },
    sent,
    answer: () => ({ characters: [] }),
    settings,
    notices,
    progressTitles,
    registry: () =>
      ({
        resolveModelInfo: vi.fn(async () => ({ contextWindow: 131072 })),
      }) as unknown as AIRegistry,
    resolved: () => ({
      provider: {
        id: "ollama",
        displayName: "Ollama",
        isPaid: false,
        testConnection: async () => ({ ok: true, message: "接続しました", modelCount: 1 }),
        generate: async (input: SentPrompt) => {
          sent.push({ systemPrompt: input.systemPrompt, userPrompt: input.userPrompt });
          return {
            text: JSON.stringify(harness.answer(input.userPrompt)),
            truncated: false,
            elapsedMs: 1,
          };
        },
      },
      model: "test-model",
    }),
    async put(relative, text) {
      const target = nodePath.join(root, relative);
      await fsp.mkdir(nodePath.dirname(target), { recursive: true });
      await fsp.writeFile(target, text, "utf8");
      return target;
    },
    async read(relative) {
      try {
        return await fsp.readFile(nodePath.join(root, relative), "utf8");
      } catch {
        return undefined;
      }
    },
    async readJson<T>(relative: string) {
      const text = await harness.read(relative);
      return text === undefined ? undefined : (JSON.parse(text) as T);
    },
    async list(relative) {
      const start = nodePath.join(root, relative);
      const walk = async (dir: string): Promise<string[]> => {
        const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
        const found = await Promise.all(
          entries.map((entry) => {
            const full = nodePath.join(dir, entry.name);
            return entry.isDirectory() ? walk(full) : Promise.resolve([full]);
          })
        );
        return found.flat();
      };
      return (await walk(start))
        .map((full) => nodePath.relative(root, full).replace(/\\/g, "/"))
        .sort();
    },
    async dispose() {
      // 遅い PC では、書き終わったばかりのファイルがまだ離れていないことがある
      await removeTempFolderAsync(base);
    },
  };
  return harness;
}

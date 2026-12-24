import * as nodeFs from "node:fs/promises";
import { FileSystemError, FileType, type workspace } from "./vscodeStub";

/**
 * `workspace.fs` を**本物のディスク**につなぐ代役（2026-12-24）。
 *
 * 「読めない」「間で外から書かれる」「掴まれている」は、記憶の中の作り物だと起き方が
 * 甘くなる（消してから作り直す間に、その場所から無くなる形が見えない）。ここは
 *
 * - 上書きの移動を VS Code 本体と同じ「消す → 名前を変える」の2手にする
 *   （`FileService.doMoveCopy`。`atomicWriteReplaceGap.test.ts` で確かめた形）
 * - 口ごとに割り込み（`hooks`）を差し込める。投げれば、その操作が失敗する
 *
 * 1手の入れ替え（Node の `rename`）を通すには、試験の側で
 * `setOneStepReplaceForTests(undefined)` を呼ぶ（`setup.ts` が全試験の前に止めている）。
 */
export interface RealDiskHooks {
  readFile?: (file: string) => void | Promise<void>;
  stat?: (file: string) => void | Promise<void>;
  writeFile?: (file: string, bytes: Uint8Array) => void | Promise<void>;
  rename?: (from: string, to: string) => void | Promise<void>;
  delete?: (file: string) => void | Promise<void>;
  createDirectory?: (folder: string) => void | Promise<void>;
}

/** ほかのアプリ（同期・ウイルス対策など）が掴んでいるときの失敗。「無い」とは違う */
export function heldByOtherApp(file: string): FileSystemError {
  return new FileSystemError(`EBUSY: resource busy or locked, '${file}'`, "NoPermissions");
}

export function realDiskFs(hooks: RealDiskHooks): typeof workspace.fs {
  /** Node の「無い」を、VS Code の「無い」へ言い換える。ほかはそのまま */
  const asVscode = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw new FileSystemError("missing", "FileNotFound");
      if (code === "EEXIST") throw new FileSystemError("exists", "FileExists");
      throw error;
    }
  };
  type U = { fsPath: string };
  const exists = (file: string) => nodeFs.stat(file).then(() => true, () => false);
  return {
    createDirectory: async (uri: U) => {
      await hooks.createDirectory?.(uri.fsPath);
      await nodeFs.mkdir(uri.fsPath, { recursive: true });
    },
    readFile: async (uri: U) => {
      await hooks.readFile?.(uri.fsPath);
      return asVscode(async () => new Uint8Array(await nodeFs.readFile(uri.fsPath)));
    },
    stat: async (uri: U) => {
      await hooks.stat?.(uri.fsPath);
      return asVscode(async () => {
        const info = await nodeFs.stat(uri.fsPath);
        return {
          type: info.isDirectory() ? FileType.Directory : FileType.File,
          ctime: info.ctimeMs,
          mtime: info.mtimeMs,
          size: info.size,
        };
      });
    },
    writeFile: async (uri: U, bytes: Uint8Array) => {
      await hooks.writeFile?.(uri.fsPath, bytes);
      await asVscode(() => nodeFs.writeFile(uri.fsPath, bytes));
    },
    rename: async (from: U, to: U, options?: { overwrite?: boolean }) => {
      await hooks.rename?.(from.fsPath, to.fsPath);
      if (await exists(to.fsPath)) {
        if (!options?.overwrite) throw new FileSystemError("exists", "FileExists");
        await nodeFs.unlink(to.fsPath);
      }
      await asVscode(() => nodeFs.rename(from.fsPath, to.fsPath));
    },
    delete: async (uri: U) => {
      await hooks.delete?.(uri.fsPath);
      await asVscode(() => nodeFs.unlink(uri.fsPath));
    },
    readDirectory: async (uri: U) =>
      asVscode(async () =>
        (await nodeFs.readdir(uri.fsPath, { withFileTypes: true })).map(
          (entry) =>
            [entry.name, entry.isDirectory() ? FileType.Directory : FileType.File] as [string, FileType]
        )
      ),
  } as unknown as typeof workspace.fs;
}

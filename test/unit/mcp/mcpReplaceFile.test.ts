import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decodeBytes } from "../../../src/core/textDecode";

/**
 * MCP（外部AI）が、在るファイルを書き直すところ（設計書5.4）。**本物のディスクで見る。**
 *
 * 以前は、元を消してから同じ場所へ直に書いていた。空きが足りない・途中で落ちると、話が
 * その場所から無くなった。拡張機能の側（`core/textFile.ts`）は 1.31.1 で直り、写しだけが残っていた。
 */
const disk = vi.hoisted(() => ({
  beforeWrite: undefined as undefined | ((path: string) => void),
  beforeRename: undefined as undefined | ((from: string, to: string) => void),
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      disk.beforeWrite?.(String(args[0]));
      return actual.writeFileSync(...args);
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      disk.beforeRename?.(String(args[0]), String(args[1]));
      return actual.renameSync(...args);
    },
  };
});
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const { writeBodyPreservingFormat } = await import("../../../src/mcp/tools/bodyWrite");
const { replaceFileKeepingRecovery } = await import("../../../src/mcp/tools/replaceFile");
const { hashBytes } = await import("../../../src/core/hash");

const BEFORE = "灯は言った。\r\n二行目。\r\n";
const AFTER = "灯は叫んだ。\n二行目。\n";
let folder: string;
let file: string;

beforeEach(() => {
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-mcp-write-"));
  file = nodePath.join(folder, "001.txt");
  fs.writeFileSync(file, BEFORE);
});
afterEach(() => {
  disk.beforeWrite = undefined;
  disk.beforeRename = undefined;
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const write = (text = AFTER) => {
  const original = decodeBytes(fs.readFileSync(file));
  return writeBodyPreservingFormat(file, text, original, original.hash);
};
const body = (): string => fs.readFileSync(file, "utf8");
const recoveries = (): string[] => {
  const kept = nodePath.join(folder, ".novelai-recovery");
  return fs.existsSync(kept) ? fs.readdirSync(kept).map((name) => fs.readFileSync(nodePath.join(kept, name), "utf8")) : [];
};
/** 一時ファイルの置き忘れが無い */
const expectTidy = (): void =>
  expect(fs.readdirSync(folder).filter((name) => name !== ".novelai-recovery")).toEqual(["001.txt"]);
const fail = (code: string): never => {
  throw Object.assign(new Error(`${code}: 作り物の失敗`), { code });
};

describe("外部AIからの本文の書き戻し", () => {
  test("改行を保って置き換え、前の本文は控えに残す", () => {
    const result = write();
    expect(result.ok).toBe(true);
    expect(body()).toBe("灯は叫んだ。\r\n二行目。\r\n");
    expect(recoveries()).toEqual([BEFORE]);
    expectTidy();
  });

  test("新しい中身を書けない（空きが足りない）ときも、原稿はその場所に元のまま在る", () => {
    disk.beforeWrite = (path) => {
      if (!path.includes(".novelai-recovery")) fail("ENOSPC");
    };
    expect(write()).toMatchObject({ ok: false, reason: "path_conflict" });
    expect(body()).toBe(BEFORE);
    expectTidy();
  });

  test("途中まで書けた形（空きが途中で尽きる）でも、書きかけを原稿の場所に置かない", () => {
    disk.beforeWrite = (path) => {
      if (path.includes(".novelai-recovery")) return;
      fs.writeFileSync(path, "灯は");
      fail("ENOSPC");
    };
    expect(write()).toMatchObject({ ok: false });
    expect(body()).toBe(BEFORE);
    expectTidy();
  });

  test("控えを写している間に、外（同期・エディター）で原稿が書き換わったら、上書きしない", () => {
    const outside = "外で書いた本文。\r\n";
    disk.beforeWrite = (path) => {
      if (path.includes(".novelai-recovery")) fs.writeFileSync(file, outside);
    };
    expect(write()).toMatchObject({ ok: false, reason: "modified_externally" });
    expect(body()).toBe(outside);
    expectTidy();
  });

  test("ほかのアプリが掴んでいて置き換えられなければ、消さずに止める。控えも増やさない", () => {
    disk.beforeRename = (_from, to) => {
      if (to === file) fail("EPERM");
    };
    const result = write();
    expect(result).toMatchObject({ ok: false, reason: "path_conflict" });
    expect(body()).toBe(BEFORE);
    expect(recoveries()).toEqual([]);
    expectTidy();
  });

  test("掴まれているのが一瞬なら、待って置き換える", () => {
    let blocked = 2;
    disk.beforeRename = (_from, to) => {
      if (to === file && blocked-- > 0) fail("EPERM");
    };
    expect(write().ok).toBe(true);
    expect(body()).toBe("灯は叫んだ。\r\n二行目。\r\n");
  });

  test("いちばん新しい控えと同じ中身なら、控えを増やさない", () => {
    expect(write().ok).toBe(true);
    fs.writeFileSync(file, BEFORE);
    expect(write().ok).toBe(true);
    expect(recoveries()).toEqual([BEFORE]);
  });

  test("読み取り専用の話にも書ける（拡張機能と同じ）", () => {
    fs.chmodSync(file, 0o444);
    expect(write().ok).toBe(true);
    expect(body()).toBe("灯は叫んだ。\r\n二行目。\r\n");
    expectTidy();
  });

  test("本文の控えは5世代に整える。設定資料の控えは、溜まっていた前の版を消さない", () => {
    const put = (text: string, prune: boolean): void => {
      const now = fs.readFileSync(file);
      const placed = replaceFileKeepingRecovery(file, new TextEncoder().encode(text), hashBytes(now), {
        pruneOldRecoveries: prune,
      });
      expect(placed.ok).toBe(true);
    };
    for (let index = 0; index < 8; index += 1) put(`版${index}\n`, false);
    expect(recoveries()).toHaveLength(8);
    put("本文の書き方\n", true);
    expect(recoveries()).toHaveLength(5);
  });
});

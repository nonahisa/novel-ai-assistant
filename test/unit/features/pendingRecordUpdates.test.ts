import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  applyPendingCharacterUpdates,
  recordUpdateViewItems,
  reviewPendingCharacterUpdates,
} from "../../../src/features/applyPendingUpdates";
import { emptyCharacter, type Character } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { FileSystemError, FileType, Uri, window, workspace } from "../support/vscodeStub";
import { discardStaleCharacterUpdates } from "../../../src/features/narratorMovePending";
import { PendingSettingsUpdateStore } from "../../../src/core/pendingSettingsUpdates";
import { emptyLocation } from "../../../src/models/location";
import { absPath } from "../support/osPath";

/**
 * 提案パネルを開いただけでは、溜まっている承認待ちが出なかった
 * （実機、2026-09-11）。ツリーの印は「未反映の更新 37件」と言うのに、
 * パネルは「誤字脱字 0件／まだ検知結果がありません」と出ていた。
 *
 * 原因は、承認待ちを読んで表示用に組み立てる処理が
 * 「更新分を反映」の中にしか無かったこと。切り出して、開いたときにも
 * 同じものを通すようにした。**ここでは切り出した側だけを確かめる。**
 */

const work: WorkEntry = {
  id: "work_test",
  title: "作品",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-08-06T00:00:00.000Z",
};

const characterDir = Uri.file(
  path.join(work.folderPath, "設定", "characters")
).fsPath;
const pendingDir = Uri.file(
  path.join(work.folderPath, ".aiwriter", "pending-characters")
).fsPath;

const disk = new Map<string, Uint8Array>();

function put(dir: string, name: string, body: unknown): void {
  disk.set(
    Uri.file(path.join(dir, name)).fsPath,
    new TextEncoder().encode(`${JSON.stringify(body, null, 2)}\n`)
  );
}

/** 連番の人物。`char_001` から数えて `count` 人 */
function seedCharacters(count: number): Character[] {
  const characters: Character[] = [];
  for (let index = 1; index <= count; index++) {
    const id = `char_${String(index).padStart(3, "0")}`;
    const character: Character = {
      ...emptyCharacter(id, `人物${index}`),
      summary: "もとの紹介",
      updatedAt: "2026-08-06T00:00:00.000Z",
    };
    characters.push(character);
    put(characterDir, `${id}_人物${index}.json`, character);
  }
  return characters;
}

beforeEach(() => {
  disk.clear();
  workspace.textDocuments = [];
  workspace.fs = {
    createDirectory: async () => {},
    readFile: async (uri: { fsPath: string }) => {
      const bytes = disk.get(uri.fsPath);
      if (!bytes) throw new FileSystemError("missing", "FileNotFound");
      return bytes;
    },
    readDirectory: async (uri: { fsPath: string }) => {
      const entries = [...disk.keys()].filter(
        (filePath) => path.dirname(filePath) === uri.fsPath
      );
      if (entries.length === 0 && uri.fsPath !== characterDir) {
        throw new FileSystemError("missing", "FileNotFound");
      }
      return entries.map(
        (filePath) =>
          [path.basename(filePath), FileType.File] as [string, FileType]
      );
    },
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      disk.set(uri.fsPath, bytes);
    },
    rename: async () => {},
    delete: async (uri: { fsPath: string }) => {
      disk.delete(uri.fsPath);
    },
  };
});

describe("溜まっている承認待ちの組み立て", () => {
  test("16件の更新案から16件の項目を組む", async () => {
    const characters = seedCharacters(16);
    for (const character of characters) {
      put(pendingDir, `${character.id}.json`, {
        ...character,
        summary: `${character.name}の新しい紹介`,
      });
    }

    const review = await reviewPendingCharacterUpdates(work);

    expect(review.totalPending).toBe(16);
    expect(review.items).toHaveLength(16);
    expect(review.stale).toEqual([]);
    expect(review.pendingErrors).toEqual([]);
    expect(review.characterErrors).toEqual([]);

    const view = recordUpdateViewItems(review);
    expect(view).toHaveLength(16);
    // 画面は人物ごとにまとまる。id は保留ファイルのパス（反映するときの鍵）
    expect(view.map((entry) => entry.name)).toEqual(
      characters.map((character) => character.name)
    );
    expect(view.every((entry) => entry.status === "pending")).toBe(true);
    expect(view.every((entry) => entry.changes.length > 0)).toBe(true);
    expect(new Set(view.map((entry) => entry.id)).size).toBe(16);
  });

  test("読むだけで、承認待ちのファイルは片付けない", async () => {
    seedCharacters(2);
    // 対象の居ない更新案（まとめた・削除した人物のもの）
    put(pendingDir, "char_900.json", {
      ...emptyCharacter("char_900", "居ない人"),
      summary: "新しい紹介",
    });
    const before = [...disk.keys()].length;

    const review = await reviewPendingCharacterUpdates(work);

    expect(review.items).toEqual([]);
    expect(review.stale).toHaveLength(1);
    // **開いただけでファイルを消さない。** 片付けるかは呼び出し側が決める
    expect([...disk.keys()]).toHaveLength(before);
  });

  test("承認待ちが無ければ、人物設定も読まない（開いたときの空振りを軽くする）", async () => {
    seedCharacters(3);
    const review = await reviewPendingCharacterUpdates(work);

    expect(review.totalPending).toBe(0);
    expect(review.items).toEqual([]);
    // 差分の相手を読んでいないので、顔ぶれも空のまま
    expect(review.known).toEqual([]);
  });

  test("人物設定が読めないときは組み立てない（差分の相手が欠ける）", async () => {
    seedCharacters(1);
    put(characterDir, "char_991_外から足した人.json", {
      id: "char_991_外から足した人",
      name: "外から足した人",
    });
    put(pendingDir, "char_001.json", {
      ...emptyCharacter("char_001", "人物1"),
      summary: "新しい紹介",
    });

    const review = await reviewPendingCharacterUpdates(work);

    expect(review.characterErrors).toHaveLength(1);
    expect(review.items).toEqual([]);
  });

  test("差分の無い更新案は、確認に出さず片付け候補にする", async () => {
    const characters = seedCharacters(2);
    // 中身が同じ＝反映しても何も変わらない
    put(pendingDir, "char_001.json", characters[0]);
    put(pendingDir, "char_002.json", {
      ...characters[1],
      summary: "変わった紹介",
    });

    const review = await reviewPendingCharacterUpdates(work);

    expect(review.items).toHaveLength(1);
    expect(review.stale).toHaveLength(1);
    expect(recordUpdateViewItems(review)).toHaveLength(1);
  });
});

describe("出どころの印（まとめて承認。設計書6.87.18）", () => {
  test("外部AIの案には origin: external が付き、ほかには付かない", async () => {
    const characters = seedCharacters(2);
    // 外部AIが novel.propose で置いた形（包みに source と reason）
    put(pendingDir, "char_001.json", {
      source: "external",
      reason: "第3話で所属が明かされる",
      character: { ...characters[0], summary: "外部AIの紹介" },
    });
    put(pendingDir, "char_002.json", {
      ...characters[1],
      summary: "抽出の紹介",
    });

    const view = recordUpdateViewItems(await reviewPendingCharacterUpdates(work));
    const byName = new Map(view.map((entry) => [entry.name, entry]));

    expect(byName.get("人物1")?.origin).toBe("external");
    expect(byName.get("人物2")?.origin).toBeUndefined();
  });
});

/** 片づけていないのに「片付けました」、見合わせたのに「更新はありませんでした」と言わない（2026-12-24 の点検） */
describe("「更新分を反映」の終わりの知らせ", () => {
  let told: string[];
  const pendingSettingsDir = Uri.file(path.join(work.folderPath, ".aiwriter", "pending-settings")).fsPath;
  const locationDir = Uri.file(path.join(work.folderPath, "設定", "locations")).fsPath;
  const said = (): string => told.join("\n");
  /** パネルの代わり。並んだ案と、見送りの口を受け取る */
  const panel = {
    dismiss: undefined as ((id: string) => Promise<{ ok: boolean; reason?: string }>) | undefined,
    ids: [] as string[],
    showRecordUpdates(_work: unknown, items: Array<{ id: string }>, _apply: unknown, dismiss: never) {
      this.ids = items.map((item) => item.id);
      this.dismiss = dismiss;
    },
  };

  beforeEach(() => {
    told = [];
    const record = async (message: string): Promise<undefined> => {
      told.push(message);
      return undefined;
    };
    Object.assign(window, { showInformationMessage: record, showWarningMessage: record, showErrorMessage: record });
    workspace.fs.rename = async (from: { fsPath: string }, to: { fsPath: string }) => {
      const bytes = disk.get(from.fsPath);
      if (bytes) disk.set(to.fsPath, bytes);
      disk.delete(from.fsPath);
    };
  });
  const refuseDelete = (): void => {
    workspace.fs.delete = async () => {
      throw new FileSystemError("つかまれています", "Unavailable");
    };
  };

  test("古い案を消せなければ、「片付けました」と言わない", async () => {
    seedCharacters(1);
    put(pendingDir, "char_900.json", { ...emptyCharacter("char_900", "居ない人"), summary: "新しい紹介" });
    refuseDelete();
    await applyPendingCharacterUpdates(work, panel as never);
    expect(said()).not.toContain("古い更新案は片付けました");
    expect(said()).toContain("古い更新案が1件残っています");
  });

  test("読めない場所の資料があって見合わせたのに、「反映が必要な更新はありませんでした」と言わない", async () => {
    await new PendingSettingsUpdateStore(work).stage("location", [{ ...emptyLocation("loc_001", "氷の橋"), summary: "新しい紹介" }]);
    expect([...disk.keys()].some((file) => file.startsWith(pendingSettingsDir))).toBe(true);
    disk.set(path.join(locationDir, "loc_001_氷の橋.json"), new TextEncoder().encode("{ 壊れている"));
    await applyPendingCharacterUpdates(work, panel as never);
    expect(said()).toContain("更新は見合わせました");
    expect(said()).toContain("読み込めた分には、反映が必要な更新はありませんでした。読み込めなかった分の更新案は残しています。");
    expect(said()).not.toContain("片付けました");
  });

  test("読めない更新案だけなら、「反映待ちの更新はありません」と言い切らない", async () => {
    disk.set(path.join(pendingDir, "char_001.json"), new TextEncoder().encode("{ 壊れている"));
    await applyPendingCharacterUpdates(work, panel as never);
    expect(told[0]).toContain("読み込めない更新案が 1 件");
    expect(told[1]).toContain("読み込めた分には");
  });

  test("見送った案を消せなければ、見送れていないと言う", async () => {
    seedCharacters(1);
    put(pendingDir, "char_001.json", { ...emptyCharacter("char_001", "人物1"), summary: "新しい紹介" });
    await applyPendingCharacterUpdates(work, panel as never);
    refuseDelete();
    const result = await panel.dismiss?.(panel.ids[0]);
    expect(result?.ok).toBe(false);
    expect(result?.reason).toContain("見送りにできませんでした");
  });

  test("移したあとの古い更新案を消せなければ、片づけた人に数えず、反映しないように言う", async () => {
    const [person] = seedCharacters(1);
    put(pendingDir, "char_001.json", { ...person, summary: "新しい紹介" });
    refuseDelete();
    expect(await discardStaleCharacterUpdates(work, [person])).toEqual([]);
    expect(said()).toContain("「人物1」");
    expect(said()).toContain("反映せずに見送ってください");
  });
});

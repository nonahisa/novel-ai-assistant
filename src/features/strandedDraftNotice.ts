// ログの書き先：呼ぶ側が向ける（同期・点検・復元が、置き場のログへ向けてから呼ぶ）
import * as vscode from "vscode";
import { isEditorMode } from "../core/actorContext";
import type { GitCommandRunner } from "../core/git";
import { logFailure, logStep } from "../core/logger";
import { readRepoTop } from "../core/recordGuard";
import { listAutostashes, parkStrandedAutostash, storiesLeftInStash } from "../core/strandedAutostash";
import { whenNoticePicked } from "../views/notify";
import type { RejectionStore } from "./pushRejectionMemory";

/** 知らせに並べる話の数 */
const SHOWN = 3;
const SHOW_DRAFTS = "退避の文を見る";

/** 調べ終えた退避の番号の覚え。起動し直しても残す（同じ退避を何度も知らせない・開くたびに中身を調べ直さない） */
class LeftDraftMemory {
  static readonly STORAGE_KEY = "novelai.checkedAutostashes";
  /** 覚えておく数。退避は増えないので、これを超えることはまず無い */
  private static readonly LIMIT = 200;
  private checked: string[] = [];
  private store: RejectionStore | undefined;

  /** 保管庫につなぐ（activate で1回）。形の合わない値は捨てる（もう一度知らせるだけ） */
  attach(store: RejectionStore): void {
    this.store = store;
    const saved: unknown = store.get<unknown>(LeftDraftMemory.STORAGE_KEY, []);
    if (Array.isArray(saved)) this.checked = saved.filter((one): one is string => typeof one === "string");
  }

  has(id: string): boolean {
    return this.checked.includes(id);
  }

  add(id: string): void {
    this.checked = [...this.checked, id].slice(-LeftDraftMemory.LIMIT);
    void Promise.resolve(this.store?.update(LeftDraftMemory.STORAGE_KEY, this.checked)).catch((error: unknown) =>
      logStep(`調べ終えた退避の覚えを保管庫へ写せなかった（${error instanceof Error ? error.message : String(error)}）`)
    );
  }
}
export const leftDraftMemory = new LeftDraftMemory();

/**
 * 取り残された書きかけ（`.git/MERGE_AUTOSTASH`）があれば、退避の一覧へ移す。
 *
 * **git に記録・取り込みを頼む前に必ず呼ぶ。** 残したまま進むと、git が古い書きかけを原稿へ当て直す。
 */
export async function parkStrandedDraft(
  cwd: string,
  run: GitCommandRunner,
  options: { /** 編集者へ渡す写し。中身は作品から作り直せるので、知らせない */ quiet?: boolean } = {}
): Promise<void> {
  if (!(await parkStrandedAutostash(cwd, run))) return;
  logStep("前の取り込みが途中で止まり、原稿に戻せなかった書きかけを、git の退避（スタッシュ）の一覧へ移した");
  if (!options.quiet) await noticeLeftDrafts(cwd, run);
}

/**
 * 製品の取り込みが作った退避に、今の本文に無い文が残っていれば、**退避ごとに1度だけ**知らせる
 * （作品を開いたときの点検と、［保存・同期］のあと）。
 *
 * 調べるのは読むだけの命令で、ふだんは一覧を1回訊くだけ。勝手に原稿へ戻さず、退避も消さない。
 * 知らせの答えは待たない（同期の旗の中から呼ばれる）。失敗しても同期・点検は止めない
 */
export async function noticeLeftDrafts(cwd: string, run: GitCommandRunner): Promise<void> {
  if (isEditorMode()) return;
  try {
    await checkLeftDrafts(cwd, run);
  } catch (error) {
    logFailure("退避に残った書きかけを調べられなかった", {
      置き場: cwd,
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
}

async function checkLeftDrafts(cwd: string, run: GitCommandRunner): Promise<void> {
  const fresh = ((await listAutostashes(cwd, run)) ?? []).filter((id) => !leftDraftMemory.has(id));
  if (fresh.length === 0) return;
  const root = await readRepoTop(cwd, run);
  const stories = new Set<string>();
  for (const id of fresh) {
    const left = await storiesLeftInStash(cwd, root, id, run);
    // 調べられなかった退避は覚えない。次の機会にもう一度調べる
    if (!left) continue;
    for (const story of left) stories.add(story);
    leftDraftMemory.add(id);
  }
  if (stories.size === 0) return;
  logStep(`git の退避に、いまの本文に無い書きかけが残っている（${[...stories].join("、")}）`);
  const names = [...stories]
    .slice(0, SHOWN)
    .map((one) => one.slice(one.lastIndexOf("/") + 1).replace(/\.(txt|md)$/i, ""));
  whenNoticePicked(
    vscode.window.showWarningMessage(
      "前の同期のとき、原稿に戻っていない書きかけがありました" +
        `（${names.join("、")}${stories.size > SHOWN ? ` ほか${stories.size - SHOWN}話` : ""}）。` +
        "消えていません。git の退避（スタッシュ）に残っていて、いまの原稿は変えていません。",
      SHOW_DRAFTS
    ),
    async (picked) => {
      if (picked !== SHOW_DRAFTS) return;
      // git を動かす部品まで読むので、起動時に読まれないよう押されてから読み込む（ブラウザ版はここへ来ない）
      const { chooseLeftDraft } = await import("./strandedDraftCompare.js");
      await chooseLeftDraft(cwd, run);
    },
    { label: "原稿に戻っていない書きかけの案内" }
  );
}

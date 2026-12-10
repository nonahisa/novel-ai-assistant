import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
import { KeepWordStore } from "../core/keepWordStore";
import { AllowedFactContradictionStore } from "../core/allowedFactContradictionStore";
import {
  allowedFactContradictionReach,
  allowedFactContradictionSides,
  allowedFactContradictionTitle,
  type AllowedFactContradiction,
} from "../models/allowedFactContradiction";
import { validateKeepWord, type KeepWord } from "../models/keepWord";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";

/**
 * 「直さない語」を見る・足す・消す。
 *
 * 普段は指摘を見たその場で「今後直さない」を押すのが自然なので、
 * **この画面は見直しのためにある。** 前に守った語が多すぎて本物の誤字が
 * 出なくなっていないか、作者が確かめられるようにする。
 *
 * **事実の照合で［これは意図的］とした食い違いも、同じ一覧の下に並べて外せる**
 * （設計書6.88.8）。どちらも「作者が今後出さないと決めたもの」なので、見直す場所を
 * 2つに分けない。足すのは指摘の行のボタンだけ（指紋は機械が作るので、手では足せない）。
 */
export async function manageKeepWords(work: WorkEntry): Promise<void> {
  const store = new KeepWordStore(work);
  const allowedStore = new AllowedFactContradictionStore(work);
  let allowedFailureShown = false;

  for (;;) {
    // 片方のファイルが壊れていても、語の見直しまでは止めない（理由は1回だけ出す）
    let allowed: AllowedFactContradiction[] = [];
    try {
      allowed = (await allowedStore.load()).entries;
    } catch (error) {
      if (!allowedFailureShown) {
        allowedFailureShown = true;
        void vscode.window.showErrorMessage(
          error instanceof Error ? error.message : String(error)
        );
      }
    }
    let words: KeepWord[];
    try {
      words = (await store.load()).words;
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : String(error)
      );
      return;
    }

    const picked = await showQuickPickKeepingFocus(
      [
        {
          label: "$(add) 語を足す",
          description: "方言・口癖・独自の言い回しなど",
          action: "add" as const,
        },
        ...words.map((entry) => ({
          label: `$(circle-slash) ${entry.word}`,
          description: entry.addedAt ? `${entry.addedAt} に登録` : "",
          detail: entry.note || undefined,
          action: "remove" as const,
          word: entry.word,
        })),
        ...(allowed.length > 0
          ? [
              {
                label: "意図的とした食い違い（事実の照合）",
                kind: vscode.QuickPickItemKind.Separator,
              },
            ]
          : []),
        ...allowed.map((entry) => ({
          label: `$(git-compare) ${allowedFactContradictionTitle(entry)}`,
          description: [
            allowedFactContradictionReach(entry),
            entry.decidedAt ? `${entry.decidedAt.slice(0, 10)} に登録` : "",
          ]
            .filter(Boolean)
            .join("・"),
          detail: allowedFactContradictionSides(entry),
          action: "disallow" as const,
          entry,
        })),
        cancelItem("閉じる"),
      ],
      {
        title:
          `${work.title}：指摘対象外の語（${words.length}件）` +
          (allowed.length > 0 ? `・意図的とした食い違い（${allowed.length}件）` : ""),
        placeHolder:
          words.length === 0 && allowed.length === 0
            ? "まだ1件もありません。方言や口癖を足すと、誤字脱字と推敲で指摘されなくなります"
            : allowed.length > 0
              ? "外したいものを選ぶか、語を足してください"
              : "消したい語を選ぶか、足してください",
        ignoreFocusOut: true,
      }
    );

    if (!picked || isCancelItem(picked)) return;

    if ("action" in picked && picked.action === "add") {
      await addWord(store);
      continue;
    }

    if ("entry" in picked && picked.entry) {
      await removeAllowed(allowedStore, picked.entry);
      continue;
    }

    if ("word" in picked && picked.word) {
      const yes = await vscode.window.showWarningMessage(
        `「${picked.word}」を一覧から消しますか。` +
          "以後、この語も誤字脱字・推敲の指摘の対象になります。",
        { modal: true },
        "消す"
      );
      if (yes === "消す") {
        try {
          await store.remove(picked.word);
        } catch (error) {
          // 投げたままだと本体の「命令が失敗しました」の窓に埋もれる。こちらで組んだ
          // 知らせ（保存していないこと・次にすること）をそのまま出し、一覧へ戻る
          void vscode.window.showErrorMessage(
            error instanceof Error ? error.message : String(error)
          );
        }
      }
    }
  }
}

async function removeAllowed(
  store: AllowedFactContradictionStore,
  entry: AllowedFactContradiction
): Promise<void> {
  const yes = await vscode.window.showWarningMessage(
    `「${allowedFactContradictionTitle(entry)}」の食い違いを一覧から外しますか。` +
      "以後の矛盾検知（事実の照合）で、また指摘の対象になります。",
    { modal: true },
    "外す"
  );
  if (yes !== "外す") return;
  try {
    await store.remove(entry.key);
  } catch (error) {
    void vscode.window.showErrorMessage(
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function addWord(store: KeepWordStore): Promise<void> {
  const word = await askText({
    title: "指摘対象外の語を足す",
    prompt: "本文に出てくる形で書いてください（例：はよ、せやかて、あらへん）",
    placeHolder: "守りたい語",
    validateInput: (value) => validateKeepWord(value) ?? undefined,
  });
  if (!word) return;

  const note = await askText({
    title: `「${word.trim()}」を直さない理由`,
    prompt: "後から見直すときの手がかりです。空のままでも構いません",
    placeHolder: "例：関西弁、この人物の口癖",
  });

  try {
    const added = await store.add(word, note ?? "");
    void vscode.window.showInformationMessage(
      added
        ? `「${word.trim()}」を今後直しません。`
        : `「${word.trim()}」は既に登録されています。`
    );
  } catch (error) {
    void vscode.window.showErrorMessage(
      error instanceof Error ? error.message : String(error)
    );
  }
}

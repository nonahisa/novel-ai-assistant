/**
 * 作品一覧が書庫ごとに分かれて出る（画面の自動テスト、設計書6.97.7・6.113）。
 *
 * 見張ること：
 * - 書庫が2つ（作品を2つずつ並べたフォルダーが2つ）と、1作品だけで置いた作品があるとき、書庫の段が
 *   2つ出て、単独の作品は段の外に並ぶ。並びは最近更新した順で、書庫と単独の作品が混ざる（6.97.8）。
 *   書庫の時刻は中のいちばん新しい作品の時刻、時刻が同じものは名前の順
 * - 書庫が1つしかないときは、書庫の段が出ない（初めての人に「書庫」を見せない）
 *
 * 作品は登録のキー（`novelai.addWork`）で足す。登録簿の外の見分けは `.git` の有無と
 * 「1つ上のフォルダーに作品が2つ以上」だけなので、git は使わない。
 *
 * **書くだけで走らせていない**（作者が母艦を使っているあいだは回さない決まり）。
 */
import { existsSync } from "node:fs";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { SIDEBAR_LAUNCH, collapseSidebarPane, treeRowLabels, waitTreeSettled } from "./support/sidebar";
import { foldMenu } from "./support/menuRows";
import { E2E_WORK_TITLE, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const SHOW_SIDEBAR_PRESS = "Control+Alt+Shift+KeyJ";

/** 足す作品。`parent` は作品の1つ上のフォルダー名（一時フォルダーの根から見て） */
interface ExtraWork {
  title: string;
  /** 書庫の名前（1つ上のフォルダー）。`"@main"` は起こした作品と同じ書庫 */
  parent: string;
  key: string;
  press: string;
  /**
   * 本文を最後に変えた時刻（1.6.0 から、作品一覧は最近更新した順に並ぶ。設計書6.97.8）。
   * 書いた順の時刻に任せると並びが偶然に頼るので、決め打ちする。省けば書いたときのまま
   */
  editedAt?: Date;
}

const EPISODE = "001_はじまり.txt";

/*
  時刻：起こした作品（いちばん新しい）＞ Solo作品 ＞ Zeta1＝Zeta2 ＞ Same隣。
  並びは「書庫（起こした作品・Same隣）／Solo作品／Z書庫（Zeta1・Zeta2）」になるはず。
  書庫の時刻は中のいちばん新しい作品で決まるので、Same隣が古くても書庫は先頭に来る。
  単独の作品が2つの書庫のあいだに入るので、混ぜて並べることも確かめられる
*/
const MAIN_EDITED_AT = new Date("2026-12-04T09:00:00");
const TWO_LIBRARIES: ExtraWork[] = [
  { title: "Same隣", parent: "@main", key: "ctrl+alt+shift+b", press: "Control+Alt+Shift+KeyB", editedAt: new Date("2026-12-01T09:00:00") },
  { title: "Zeta1", parent: "Z書庫", key: "ctrl+alt+shift+c", press: "Control+Alt+Shift+KeyC", editedAt: new Date("2026-12-02T09:00:00") },
  { title: "Zeta2", parent: "Z書庫", key: "ctrl+alt+shift+d", press: "Control+Alt+Shift+KeyD", editedAt: new Date("2026-12-02T09:00:00") },
  { title: "Solo作品", parent: "単独の置き場", key: "ctrl+alt+shift+e", press: "Control+Alt+Shift+KeyE", editedAt: new Date("2026-12-03T09:00:00") },
];

const ONE_LIBRARY: ExtraWork[] = [
  { title: "Same隣", parent: "@main", key: "ctrl+alt+shift+b", press: "Control+Alt+Shift+KeyB" },
  { title: "Solo作品", parent: "単独の置き場", key: "ctrl+alt+shift+e", press: "Control+Alt+Shift+KeyE" },
];

function folderOf(workFolder: string, extra: ExtraWork): string {
  const library = path.dirname(workFolder);
  const parent = extra.parent === "@main" ? library : path.join(path.dirname(library), extra.parent);
  return path.join(parent, extra.title);
}

function launchFor(extras: readonly ExtraWork[], mainEditedAt?: Date): LaunchOptions {
  const bindings: Record<string, unknown>[] = extras.map((extra) => ({
    key: extra.key,
    command: "novelai.addWork",
    args: { folderPath: "", title: extra.title },
  }));
  return {
    settings: { ...SIDEBAR_LAUNCH.settings },
    keybindings: [...SIDEBAR_LAUNCH.keybindings, ...bindings],
    prepareWork: async ({ workFolder, manuscriptFolder }) => {
      // 起こした作品の話は、この準備の前に書かれている
      if (mainEditedAt) await utimes(path.join(manuscriptFolder, EPISODE), mainEditedAt, mainEditedAt);
      for (const [index, extra] of extras.entries()) {
        const folder = folderOf(workFolder, extra);
        await mkdir(path.join(folder, "本文"), { recursive: true });
        const episode = path.join(folder, "本文", EPISODE);
        await writeFile(episode, "　本文。\n", "utf8");
        if (extra.editedAt) await utimes(episode, extra.editedAt, extra.editedAt);
        // keybindings.json はこの準備のあとに書かれるので、場所はここで引数へ入れる
        bindings[index].args = { folderPath: folder, title: extra.title };
      }
    },
  };
}

/** 作品を登録する（作品の印ができるまで押し直す。同じ場所の二重の登録は製品が断る） */
async function register(session: E2ESession, extra: ExtraWork): Promise<void> {
  const config = path.join(folderOf(session.workFolder, extra), ".aiwriter", "config.json");
  const until = Date.now() + 60_000;
  for (;;) {
    await pressWorkbenchKey(session.page, extra.press);
    const done = await waitUntil(() => existsSync(config), `${config} ができる`, 5_000)
      .then(() => true)
      .catch(() => false);
    if (done) return;
    if (Date.now() > until) throw new Error(`「${extra.title}」を登録できません`);
  }
}

async function openList(session: E2ESession, extras: readonly ExtraWork[]): Promise<string[]> {
  const { page } = session;
  await pressWorkbenchKey(page, SHOW_SIDEBAR_PRESS);
  for (const extra of extras) await register(session, extra);
  await waitTreeSettled(page);
  return treeRowLabels(page);
}

/** 行の名前の並びの中での位置（題で始まる行。見つからなければ -1） */
function indexOfHead(labels: readonly string[], head: string): number {
  return labels.findIndex((label) => label.startsWith(head));
}

/**
 * 書庫の段（名前だけの行）の位置。**段の行の名前は後ろに空白が付く**（説明の欄が空のため。
 * 2026-10-19 に母艦で「書庫  」と読めた）ので、空白を落として比べる
 */
function indexOfLibrary(labels: readonly string[], name: string): number {
  return labels.findIndex((label) => label.trim() === name);
}

test("書庫が2つと単独の作品があると、書庫の段が2つ出て、最近更新した順に書庫と単独の作品が混ざって並ぶ", async () => {
  await withVsCode(
    "書庫の段が2つ",
    [{ name: EPISODE, text: "　本文。\n" }],
    async (session) => {
      /*
        **木は見えている行しか描かない**ので、ほかの区画を畳み、作品一覧の7行が全部見えるようにする
        （2026-12-04、1.6.0 の配布前の全件で、起こした作品の行が枠の下に隠れて -1 になった）
      */
      await pressWorkbenchKey(session.page, SHOW_SIDEBAR_PRESS);
      await foldMenu(session.page, "steps", "others");
      await foldMenu(session.page, "detail", "others");
      await collapseSidebarPane(session.page, "AIに相談");
      const labels = await openList(session, TWO_LIBRARIES);
      const rows = labels.join(" / ");
      const mainLibrary = path.basename(path.dirname(session.workFolder));
      const order = [
        indexOfLibrary(labels, mainLibrary),
        indexOfHead(labels, E2E_WORK_TITLE),
        indexOfHead(labels, "Same隣"),
        indexOfHead(labels, "Solo作品"),
        indexOfLibrary(labels, "Z書庫"),
        indexOfHead(labels, "Zeta1"),
        indexOfHead(labels, "Zeta2"),
      ];
      expect(order.every((index) => index >= 0), `7行がすべて出ていること（行：${rows}）`).toBe(true);
      expect(
        order.every((index, i) => i === 0 || order[i - 1] < index),
        `書庫「${mainLibrary}」（起こした作品・Same隣）／Solo作品／Z書庫（Zeta1・Zeta2）の順（行：${rows}）`
      ).toBe(true);
    },
    launchFor(TWO_LIBRARIES, MAIN_EDITED_AT)
  );
});

test("書庫が1つしかないときは、書庫の段が出ない", async () => {
  await withVsCode(
    "書庫の段は出ない",
    [{ name: EPISODE, text: "　本文。\n" }],
    async (session) => {
      const labels = await openList(session, ONE_LIBRARY);
      const mainLibrary = path.basename(path.dirname(session.workFolder));
      expect(indexOfLibrary(labels, mainLibrary), `書庫の段が出ていないこと（行：${labels.join(" / ")}）`).toBe(-1);
      expect(indexOfHead(labels, E2E_WORK_TITLE)).toBeGreaterThanOrEqual(0);
      expect(indexOfHead(labels, "Same隣")).toBeGreaterThanOrEqual(0);
      expect(indexOfHead(labels, "Solo作品")).toBeGreaterThanOrEqual(0);
    },
    launchFor(ONE_LIBRARY)
  );
});

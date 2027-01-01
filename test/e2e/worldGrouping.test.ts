/**
 * 世界観の項目を題材ごとにまとめる（画面の自動テスト。設計書6.5.14・6.113。作者の答え 2026-12-29、D0176②）。
 *
 * 見張るのは次のとおり。AI は偽の Ollama。
 * - 「世界観まとめ」を押すと案ができ、選ぶまで設定資料のファイルは1字も変わらない
 * - 設定資料パネルで1件の印を外し、見出しを書き直して［まとめる］と、残した項目にだけ名前が付く
 * - 帯の［戻す］で元のファイルの中身に戻り、案も戻る
 * - 案はパネルを閉じて開き直しても残る
 * - 一覧の見出しを押すと開き、［外す］で外れる。項目の中身は変わらない
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { emptyWorldItem, worldItemFileName, type WorldItem } from "../../src/models/world";
import { DEFAULT_SETTINGS_DIR } from "../../src/models/types";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import { runCommand } from "./support/quickInput";
import { settingsListRows, settingsPanelFrame } from "./support/settingsFixture";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activeTabNames, pickQuickPickRow, pressNoticeButton, pressWorkbenchKey, quickPickRows } from "./support/workbenchDom";

const NAMES = ["塩不足", "爵位の順", "塩の値段", "爵位の継承", "宿の鍵"];
const world = (): WorldItem[] =>
  NAMES.map((name, index) => ({
    ...emptyWorldItem(`world_00${index + 1}`, name, "society"),
    description: `${name}の説明。`,
    appearedChapters: [index + 1],
    updatedAt: "2026-12-01T00:00:00.000Z",
  }));

let fake: FakeOllama | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

/** 世界観の記録（更新の時刻を除く） */
async function records(session: E2ESession): Promise<Record<string, Record<string, unknown>>> {
  const folder = path.join(session.workFolder, DEFAULT_SETTINGS_DIR, "world");
  const out: Record<string, Record<string, unknown>> = {};
  for (const name of (await readdir(folder)).filter((one) => one.endsWith(".json"))) {
    const { updatedAt: _at, ...rest } = JSON.parse(await readFile(path.join(folder, name), "utf8")) as Record<string, unknown>;
    out[rest.name as string] = rest;
  }
  return out;
}

async function groupsOf(session: E2ESession): Promise<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(await records(session).catch(() => ({}) as Record<string, Record<string, unknown>>)).map(([name, record]) => [name, record.group])
  );
}

async function panel(session: E2ESession): Promise<Frame> {
  let frame: Frame | undefined;
  await waitUntil(async () => (frame = await settingsPanelFrame(session)) !== undefined, "設定資料パネルが開く", 30_000);
  return frame!;
}

const cards = (frame: Frame): Promise<string[]> =>
  frame.evaluate(() =>
    Array.from(document.querySelectorAll("#world-groups .world-card")).map((card) => card.getAttribute("data-group") ?? "")
  );
const press = (frame: Frame, selector: string, label: string): Promise<void> =>
  frame.locator(selector).getByRole("button", { name: label, exact: true }).click();

test("世界観まとめ：案を見て選んだ項目にだけ見出しが付き、［戻す］と［外す］で元の中身に戻る", async () => {
  fake = await startFakeOllama(({ structured, user }) =>
    structured && user.includes("世界観の項目")
      ? JSON.stringify({ groups: [{ heading: "塩の話", items: [1, 3, 5] }, { heading: "爵位", items: [2, 4] }, { heading: "その他", items: [5] }] })
      : "はい"
  );
  await withVsCode(
    "世界観まとめ",
    [{ name: "001_町.md", text: "塩が足りない町だった。\n" }],
    async (session) => {
      const { page } = session;
      const before = await records(session);
      expect(Object.keys(before)).toHaveLength(5);

      await runCommand(page, "世界観まとめ");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return (await quickPickRows(page)).some((row) => row.label === "実行");
        },
        "処理量の確認の窓が出る",
        60_000
      );
      expect((await quickPickRows(page)).map((row) => row.label).join("\n")).toContain("本文は送りません");
      await pickQuickPickRow(page, "実行");
      await waitUntil(async () => fake!.requests.length > 0, "AI に訊く", 60_000).catch((error: unknown) => {
        throw new Error(`${String(error)}（${describeFakeRequests(fake!.requests)}）`);
      });
      await pressNoticeButton(page, "案を見る", 60_000);

      let frame = await panel(session);
      await waitUntil(async () => (await cards(frame)).length === 2, "まとまりの案が2組並ぶ（寄せ集めの「その他」は出ない）", 20_000);
      expect(await cards(frame)).toEqual(["society|塩の話", "society|爵位"]);
      expect(await records(session), "選ぶまで、設定資料は変わらない").toEqual(before);

      // 合わない「宿の鍵」を外し、見出しを書き直してまとめる
      const salt = '.world-card[data-group="society|塩の話"]';
      await frame.locator(salt).getByLabel("宿の鍵 を入れる").uncheck();
      await frame.locator(`${salt} input.world-name`).fill("塩の事情");
      await press(frame, salt, "まとめる");
      await waitUntil(async () => (await groupsOf(session))["塩の値段"] === "塩の事情", "残した項目に見出しが付く", 20_000);
      expect(await groupsOf(session)).toEqual({ 塩不足: "塩の事情", 塩の値段: "塩の事情" });
      const { group: _group, ...rest } = (await records(session))["塩不足"];
      expect(rest, "見出しのほかは変わらない").toEqual(before["塩不足"]);
      await waitUntil(async () => (await cards(frame)).length === 1, "まとめた組が案から消える", 15_000);

      // ［戻す］：ファイルも案も、押す前に戻る
      await press(frame, ".world-band", "戻す");
      await waitUntil(async () => (await cards(frame)).length === 2, "［戻す］で案が戻る", 15_000);
      expect(await records(session)).toEqual(before);

      // 案は、パネルを閉じて開き直しても残る
      await waitUntil(async () => (await activeTabNames(page)).some((name) => name.includes("設定資料")), "設定資料のタブが前にある", 10_000);
      await pressWorkbenchKey(page, "ControlOrMeta+KeyW");
      await waitUntil(async () => (await settingsPanelFrame(session)) === undefined, "パネルが閉じる", 15_000);
      const asked = fake!.requests.length;
      await runCommand(page, "世界観まとめ");
      frame = await panel(session);
      // 遅いノートPCで、項目を選んでいないのに見出しが畳まれなかった（2027-01-01。原因は未確定）。押した物と届いた知らせを控える
      await frame.evaluate(() => {
        const log: string[] = [];
        (window as unknown as { __log: string[] }).__log = log;
        window.addEventListener("click", (event) => log.push(`押した ${(event.target as HTMLElement).tagName}「${(event.target as HTMLElement).innerText?.slice(0, 20)}」`), true);
        window.addEventListener("message", (event) => {
          const data = event.data as { type?: string; kind?: string; id?: string };
          log.push(`届いた ${[data?.type, data?.kind, data?.id].filter(Boolean).join("/")}`);
        });
      });
      await waitUntil(async () => (await cards(frame)).length === 2, "開き直しても案が2組ある", 20_000);
      expect(fake!.requests.length, "案が残っていれば、AI に訊き直さない").toBe(asked);

      await press(frame, "#world-groups", "すべてまとめる");
      await waitUntil(async () => (await frame.locator("#world-groups").count()) === 0, "案の欄が消える", 20_000);
      expect(await groupsOf(session)).toEqual({ 塩不足: "塩の話", 塩の値段: "塩の話", 宿の鍵: "塩の話", 爵位の順: "爵位", 爵位の継承: "爵位" });

      // 一覧は見出し2つに畳まれ、押すと開く
      await frame.locator("#tidy-close").click();
      const headings = frame.locator("#list .world-heading");
      const seen = await frame.evaluate(() =>
        [
          `選ばれている項目：${Array.from(document.querySelectorAll("#list .item.selected"), (one) => (one as HTMLElement).innerText).join("・") || "なし"}`,
          ...(window as unknown as { __log: string[] }).__log,
        ].join("\n")
      );
      expect(await headings.allInnerTexts(), seen).toEqual(["▶ 塩の話（3件・社会構造）", "▶ 爵位（2件・社会構造）"]);
      expect(await settingsListRows(frame)).toEqual([]);
      await headings.nth(1).click();
      await waitUntil(async () => (await settingsListRows(frame)).length === 2, "見出しを押すと中の項目が出る", 10_000);

      // ［外す］：項目は残り、元の中身に戻る
      for (const index of [0, 1]) {
        await frame.locator("#list .world-group").first().getByRole("button", { name: "外す" }).click();
        await waitUntil(async () => (await headings.count()) === 1 - index, "外した見出しが消える", 15_000);
      }
      expect(await records(session)).toEqual(before);
    },
    fakeOllamaLaunch(fake, {
      prepareWork: async ({ workFolder }) => {
        const folder = path.join(workFolder, DEFAULT_SETTINGS_DIR, "world");
        await mkdir(folder, { recursive: true });
        for (const item of world()) await writeFile(path.join(folder, worldItemFileName(item)), `${JSON.stringify(item, null, 2)}\n`, "utf8");
      },
    })
  );
}, 420_000);

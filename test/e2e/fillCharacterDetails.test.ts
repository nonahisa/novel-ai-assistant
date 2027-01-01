/**
 * 人物の空いている読みと容姿の細目を本文から埋める（画面の自動テスト。設計書6.126、P-16・P-17）。
 *
 * 見張るのは次のとおり。AI は偽の Ollama。
 * - 選ぶまで、設定資料のファイルは1字も変わらない
 * - 本文に無い引用を添えた答えは、案に並ばない。根拠のある容姿は初めから選ばれ、AI の推定だけの読みは選ばれていない
 * - 印のある分だけが入り、設定資料パネルの「容姿の細目」に出る。作者が書いてある所は変わらない
 * - もう一度押しても、訊き直さず、外した案も勧めない
 */
import path from "node:path";
import type { Frame } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { characterFileName, emptyCharacter, type Character } from "../../src/models/character";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import { readJsonWhenPresent } from "./support/fileSettle";
import { runCommand } from "./support/quickInput";
import { defaultCharactersFolder, settingsPanelFrame, writeCharactersTo } from "./support/settingsFixture";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  acceptQuickPick,
  notificationTexts,
  pickQuickPickRow,
  pressNoticeButton,
  quickPickRows,
  toggleQuickPickRow,
  waitForQuickPick,
} from "./support/workbenchDom";

const GIRL: Character = { ...emptyCharacter("char_001", "灯子"), appearedChapters: [1], summary: "灯台守の娘。" };
/** 読みは作者が書いてある */
const WRIGHT: Character = { ...emptyCharacter("char_002", "律平"), reading: "りつへい", appearedChapters: [1], summary: "船大工。" };

const LOOKS: Record<string, Record<string, { value: string; evidence: string }>> = {
  灯子: {
    hair: { value: "黒髪", evidence: "灯子は黒髪を一つに結んでいた" },
    clothing: { value: "青い羽織", evidence: "灯子は青い羽織を着ていた" },
    // 本文に無い
    eyes: { value: "緑の瞳", evidence: "灯子の緑の瞳が光った" },
  },
  律平: { height: { value: "長身", evidence: "律平は長身の男だった" } },
};

let fake: FakeOllama | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

const recordOf = (session: E2ESession, one: Character): Promise<Character> =>
  readJsonWhenPresent<Character>(path.join(session.workFolder, "設定", "characters", characterFileName(one)), 10_000);

test("読み・容姿の補完：根拠のある案だけが並び、選んだ分だけが設定資料に入り、もう一度押しても訊き直さない", async () => {
  fake = await startFakeOllama(({ structured, user }) => {
    if (!structured) return "はい";
    if (user.includes("それぞれの読みを")) return JSON.stringify({ readings: [{ number: 1, reading: "とうこ" }] });
    const name = Object.keys(LOOKS).find((one) => user.includes(`登場人物「${one}」の外見`));
    const none = { age: null, height: null, build: null, hair: null, eyes: null, skin: null, distinctive: null, clothing: null };
    return JSON.stringify(name ? { ...none, ...LOOKS[name] } : {});
  });
  await withVsCode(
    "読み・容姿の補完",
    [{ name: "001_港.md", text: "　灯子は黒髪を一つに結んでいた。\n\n　灯子は青い羽織を着ていた。\n\n　律平は長身の男だった。\n" }],
    async (session) => {
      const { page } = session;
      const before = [await recordOf(session, GIRL), await recordOf(session, WRIGHT)];

      await runCommand(page, "読み・容姿の補完");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return (await quickPickRows(page)).some((row) => row.label === "実行");
        },
        "処理量の確認の窓が出る",
        60_000
      );
      expect((await quickPickRows(page)).map((row) => row.label).join("\n")).toContain("AI に3回問い合わせます");
      await pickQuickPickRow(page, "実行");
      await pressNoticeButton(page, "案を見て選ぶ", 90_000).catch((error: unknown) => {
        throw new Error(`${String(error)}（${describeFakeRequests(fake!.requests)}）`);
      });

      const rows = await waitForQuickPick(page, "設定資料に入れる読み・容姿");
      expect(rows.map(({ label, checked }) => ({ label, checked }))).toEqual([
        { label: "灯子　読み：とうこ", checked: false },
        { label: "灯子　髪：黒髪", checked: true },
        { label: "灯子　服装：青い羽織", checked: true },
        { label: "律平　身長：長身", checked: true },
      ]);
      expect([await recordOf(session, GIRL), await recordOf(session, WRIGHT)], "選ぶまで、設定資料は変わらない").toEqual(before);

      await toggleQuickPickRow(page, "灯子　読み：とうこ");
      await toggleQuickPickRow(page, "灯子　服装：青い羽織");
      await acceptQuickPick(page);
      await waitUntil(
        async () => (await recordOf(session, GIRL)).physical?.hair === "黒髪" && (await recordOf(session, WRIGHT)).physical?.height === "長身",
        "選んだ容姿がファイルに入る",
        20_000
      );
      const girl = await recordOf(session, GIRL);
      expect(girl.reading, "印を付けた読みは入る").toBe("とうこ");
      expect(girl.physical?.clothing ?? "", "外した案は入らない").toBe("");
      expect(girl.physical?.eyes ?? "", "本文に無い引用の案は入らない").toBe("");
      expect(girl.summary).toBe(GIRL.summary);
      expect((await recordOf(session, WRIGHT)).reading, "書いてある読みは変わらない").toBe("りつへい");

      // もう一度押す：訊き直さず、外した案も出さない
      const asked = fake!.requests.length;
      await runCommand(page, "読み・容姿の補完");
      await waitUntil(async () => (await notificationTexts(page)).some((text) => text.includes("新しい案はありません")), "新しい案が無いと伝える", 20_000);
      expect(fake!.requests.length, "AI に訊き直さない").toBe(asked);

      // 設定資料パネルの「容姿の細目」に出る
      await runCommand(page, "設定資料集閲覧");
      let panel: Frame | undefined;
      await waitUntil(async () => (panel = await settingsPanelFrame(session)) !== undefined, "設定資料パネルが開く", 30_000);
      const frame = panel!;
      await frame.locator("#list .item", { hasText: "灯子" }).first().click();
      let shown = "";
      await waitUntil(
        async () => (shown = await frame.locator('#detail [data-field="looks"]').inputValue({ timeout: 2_000 }).catch(() => "")).includes("髪：黒髪"),
        "容姿の細目の欄に、入れた髪が出る",
        15_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（いま「${shown}」）`);
      });
    },
    fakeOllamaLaunch(fake, {
      prepareWork: async ({ workFolder }) => {
        await writeCharactersTo(defaultCharactersFolder(workFolder), [GIRL, WRIGHT]);
      },
    })
  );
}, 420_000);

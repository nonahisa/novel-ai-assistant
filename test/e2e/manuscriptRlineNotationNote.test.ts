/**
 * 右の線の欄（「変換中の線」＝右）で傍点・ルビを頼むと、「選んでから」ではなく、選べる表示への行き方が出る
 * （作者の実機確認、2026-12-29。設計書6.25.2）。この欄は範囲を選べないので、選べと言うと行き止まりになる。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

type Page = {
  HARNESS: { sent: Array<{ type: string }> };
  HARNESS_SAY(message: unknown): Promise<void>;
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
};
const TEXT = "前の字と{{今日}}の字。\n次の行です。";

async function openRline(): Promise<Harness> {
  const h = (await open(TEXT, { vertical: true })) as unknown as Harness;
  await h.view.evaluate(() => (window as unknown as Page).composeOff());
  await h.view.evaluate((text) => (window as unknown as Page).HARNESS_UPDATE(text, { compositionLine: "right" }), TEXT);
  await h.page.waitForTimeout(120);
  await h.view.evaluate(() => document.getElementById("rline")?.focus());
  await h.page.keyboard.press("ControlOrMeta+Home");
  expect(await h.view.evaluate(() => document.body.classList.contains("rline")), "右の線の欄が出ている").toBe(true);
  return h;
}

const asked = (h: Harness): Promise<string[]> =>
  h.view.evaluate(() =>
    (window as unknown as Page).HARNESS.sent.map((m) => m.type).filter((type) => type === "ruby" || type === "emphasis")
  );

for (const [kind, end] of [["emphasis", "傍点を付けられます"], ["ruby", "ルビを振れます"]] as const) {
  test(`キー（${kind}）：横書きへの行き方が出て、頼みは出ない`, async () => {
    const h = await openRline();
    await h.view.evaluate((k) => (window as unknown as Page).HARNESS_SAY({ type: "askNotation", kind: k }), kind);
    expect(await h.note()).toBe(`この表示では文字を選べません。上の［表示］の［横書きにする］を押してから選ぶと、${end}`);
    expect(await asked(h)).toEqual([]);
    await h.page.close();
  });
}

test("上の列の［傍点］でも、同じ行き方が出る", async () => {
  const h = await openRline();
  await h.view.evaluate(() => document.getElementById("emph")?.click());
  await h.page.waitForTimeout(80);
  expect(await h.note()).toContain("［横書きにする］を押してから選ぶと、傍点を付けられます");
  expect(await asked(h)).toEqual([]);
  expect(h.errors).toEqual([]);
  await h.page.close();
});

test("左の線（組んで書く面）では、今までどおり選ぶよう案内する", async () => {
  const h = (await open(TEXT, { vertical: true })) as unknown as Harness;
  await h.view.evaluate(() => (window as unknown as Page).HARNESS_SAY({ type: "askNotation", kind: "emphasis" }));
  expect(await h.note()).toBe("傍点を付ける文字を選んでから押してください");
  await h.page.close();
});

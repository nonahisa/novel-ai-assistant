/**
 * 元に戻すで「少し前に自分が送った本文」と同じ形へ戻っても、画面が戻る（設計書6.25.8）。
 *
 * 画面は、送った本文の控えと同じ本文が届くと「自分の返事」とみて捨てる。本体は120ミリ秒ぶんの変更を1つに
 * まとめて返すので、貼り付けてすぐ Ctrl+Z を押すと、貼り付けの返事が来ないまま、切り取った直後の本文だけが届く。
 * これを返事と取り違え、画面だけが貼り付けたあとの形に残っていた（1.35.2 の配布の検査で
 * `manuscriptSaveCutPasteKeys` が落ちた。前からときどき落ちていた）。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const START = "一行目の文。\n二行目の文。\n";
type Page = {
  HARNESS: { doc: string; hold: boolean; logs: string[] };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeRound(): string;
};

const FACES = [
  { name: "組んで書く面", compose: true, more: {} },
  { name: "打つ面", compose: false, more: {} },
  { name: "右の線の欄", compose: false, more: { compositionLine: "right" } },
] as const;

async function start(face: (typeof FACES)[number]): Promise<Harness> {
  const h = (await open(START, { compose: true, vertical: face.name === "右の線の欄" })) as unknown as Harness;
  if (!face.compose) await h.view.evaluate(() => (window as unknown as { composeOff(): void }).composeOff());
  await h.view.evaluate(([text, more]) => (window as unknown as Page).HARNESS_UPDATE(text as string, more as Record<string, unknown>), [START, face.more] as const);
  await h.page.waitForTimeout(120);
  const right = await h.view.evaluate(() => document.activeElement?.id ?? "");
  if (face.name !== "右の線の欄") {
    await h.view.evaluate((compose) => {
      if (compose) {
        document.getElementById("compose")?.focus();
        (window as unknown as { composeSelect(a: number, b: number): void }).composeSelect(0, 0);
        return;
      }
      const write = document.getElementById("write") as HTMLTextAreaElement;
      write.focus();
      write.setSelectionRange(0, 0);
    }, face.compose);
  } else {
    await h.view.evaluate(() => document.getElementById("rline")?.focus());
    expect(await h.view.evaluate(() => document.activeElement?.id), `右の線の欄に入れていない（${right}）`).toBe("rline");
    await h.page.keyboard.press("ControlOrMeta+Home");
  }
  return h;
}

/** 1字打って、いま送られた本文を返す */
async function typed(h: Harness, key: string): Promise<string> {
  await h.page.keyboard.press(key);
  return h.doc();
}

for (const face of FACES) {
  test(`${face.name}：2回変えて返事が来る前に1つ戻すと、画面も戻る。続けて打っても、取り消した字は戻らない`, async () => {
    const h = await start(face);
    await h.view.evaluate(() => void ((window as unknown as Page).HARNESS.hold = true));
    const first = await typed(h, "a");
    expect(first).toBe(`a${START}`);
    expect(await typed(h, "b")).toBe(`ab${START}`);
    // 元に戻す：b が消えた本文だけが届く（b の返事は、まとめられて来ない）
    await h.view.evaluate((text) => (window as unknown as Page).HARNESS_UPDATE(text, { undoCaret: 1 }), first);
    expect(await typed(h, "c")).toBe(`ac${START}`);
    expect(h.errors).toEqual([]);
    await h.page.close();
  });

  test(`${face.name}：先に送った字の返事が、次の字の返事より遅れて届いても、次の字は消えない`, async () => {
    const h = await start(face);
    await h.view.evaluate(() => void ((window as unknown as Page).HARNESS.hold = true));
    const first = await typed(h, "a");
    const second = await typed(h, "b");
    // 1つ目の字までを入れた本文（便1まで）が、あとから届く
    await h.view.evaluate((text) => (window as unknown as Page).HARNESS_UPDATE(text, { handledSeq: 1 }), first);
    await h.view.evaluate((text) => (window as unknown as Page).HARNESS_UPDATE(text), second);
    expect(await typed(h, "c")).toBe(`abc${START}`);
    await h.page.close();
  });
}

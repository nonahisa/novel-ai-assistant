/**
 * 打った字が消える・別の所へ入る不具合を、画面の種類（ふつう・note・脚本）×縦横×3つの面の全部で見る。
 * 面を1つずつ直してきて、ほかの面に残っていたことがあるため（受付 T0086・T0087・T0091・T0092）。
 * **VS Code は起こさない**（画面を出さない Edge。変換は CDP で模す）。
 */
import { afterAll, describe, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);
type Face = "compose" | "write" | "rline";
type Win = {
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
  composeSelect(start: number, end: number): void;
};
const KINDS: [string, Record<string, boolean>][] = [["ふつう", {}], ["note", { note: true }], ["脚本", { script: true }]];
// 右の線の欄は縦書きだけ
const FACES: [Face, boolean][] = [["compose", true], ["write", true], ["rline", true], ["compose", false], ["write", false]];

const update = (h: Harness, text: string, face: Face, kind: Record<string, boolean>): Promise<void> =>
  h.view.evaluate(([t, more]) => (window as unknown as Win).HARNESS_UPDATE(t, more), [
    text,
    { compositionLine: face === "rline" ? "right" : "left", noteLike: kind.note === true },
  ] as const);

async function openFace(text: string, face: Face, vertical: boolean, kind: Record<string, boolean>): Promise<Harness> {
  const h = (await open(text, { vertical, rebase: true, ...kind })) as unknown as Harness;
  if (face !== "compose") await h.view.evaluate(() => (window as unknown as Win).composeOff());
  await update(h, text, face, kind);
  await h.page.waitForTimeout(150);
  const shown = await h.view.evaluate(() => ["rline", "compose"].find((name) => document.body.classList.contains(name)) ?? "write");
  expect(shown, "見たい面が出ている").toBe(face);
  return h;
}
async function select(h: Harness, face: Face, start: number, end: number): Promise<void> {
  await h.view.evaluate(([id, a, b]) => {
    const box = document.getElementById(id) as HTMLTextAreaElement;
    box.focus();
    if (id === "compose") (window as unknown as Win).composeSelect(a, b);
    if (id === "write") box.setSelectionRange(a, b);
  }, [face, start, end] as const);
  if (face === "rline") {
    await h.page.keyboard.press("ControlOrMeta+Home");
    for (let i = 0; i < start; i++) await h.page.keyboard.press("ArrowDown");
    for (let i = start; i < end; i++) await h.page.keyboard.press("Shift+ArrowDown");
  }
  await h.page.waitForTimeout(60);
}

describe.each(KINDS)("%s の画面", (_, kind) => {
  describe.each(FACES)("%s 縦書き=%s", (face, vertical) => {
    const TEXT = "一行目の字。\n二行目の字。\n三行目。";
    const AT = TEXT.indexOf("の字", 8);
    const run = async (text: string, act: (h: Harness) => Promise<void>): Promise<string> => {
      const h = await openFace(text, face, vertical, kind);
      try {
        await act(h);
        await h.page.waitForTimeout(200);
        const doc = await h.doc();
        expect(h.errors).toEqual([]);
        return doc;
      } finally {
        await h.page.close();
      }
    };

    test("飾りの字で終わる行の終わりで改行しても、次の行に打てる", async () => {
      for (const end of ["……", "――", "12"]) {
        const text = `一行目。\n二行目${end}\n三行目。`;
        const doc = await run(text, async (h) => {
          const at = text.indexOf("\n三");
          await select(h, face, face === "rline" ? 0 : at, face === "rline" ? 0 : at);
          // 右の線の欄は縦中横を1字として進むので、字数でなく行の終わりへ移る
          if (face === "rline") for (const key of ["ArrowLeft", "End"]) await h.page.keyboard.press(key);
          await h.page.keyboard.press("Enter");
          await h.page.waitForTimeout(120);
          await h.page.keyboard.insertText("あ");
        });
        expect(doc, end).toBe(`一行目。\n二行目${end}\nあ\n三行目。`);
      }
    });

    test("行をまたいで選んだ所へ変換して打っても、途中の字が残らない", async () => {
      const doc = await run(TEXT, async (h) => {
        await select(h, face, 3, 9);
        await h.ime("書く");
      });
      expect(doc).toBe(TEXT.slice(0, 3) + "書く" + TEXT.slice(9));
    });

    test("外から上に行が増えても、打っていた行に入る", async () => {
      const grown = `足した行。\n\n${TEXT}`;
      const doc = await run(TEXT, async (h) => {
        await select(h, face, AT, AT);
        await update(h, grown, face, kind);
        await h.page.waitForTimeout(200);
        await h.page.keyboard.insertText("あ");
      });
      expect(doc).toBe(grown.replace("二行目の字", "二行目あの字"));
    });

    test("変換の途中に外で変わった行も、打った字も残る", async () => {
      const grown = `${TEXT}\n外の行。`;
      const doc = await run(TEXT, async (h) => {
        await select(h, face, AT, AT);
        await h.cdp.send("Input.imeSetComposition", { text: "かく", selectionStart: 2, selectionEnd: 2 });
        await h.page.waitForTimeout(80);
        await update(h, grown, face, kind);
        await h.page.waitForTimeout(150);
        await h.cdp.send("Input.insertText", { text: "書く" });
        await h.page.waitForTimeout(300);
        await h.page.keyboard.insertText("い");
      });
      expect(doc).toBe(grown.replace("二行目の字", "二行目書くいの字"));
    });
  });
});

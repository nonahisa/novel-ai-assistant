/**
 * 組んで書く面で、矢印キーでも傍点の語の中へ1字ずつ入れる（作者の実機確認、2026-12-29。設計書6.25.9）。
 *
 * マウスで語の中を押せば中で打てるのに、矢印では語をまるごと飛び越えていた（1.35.2 でも同じ）。
 * ルビは読み仮名の中へ字が入ると親文字か読みかを決められないので、今までどおり1単位で飛び越える。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

/** 台の口のうち、共通の型に無いもの */
type Opened = Harness & { caret(needle: string, after?: boolean): Promise<boolean> };
type Side = "進む" | "戻る";

/** カーソルが1行目の見えている字の何字目にいるか（読み仮名は数えない）。傍点・ルビの中なら「中」を付ける */
const caretOf = (h: Harness): Promise<string> =>
  h.view.evaluate(() => {
    const selection = getSelection();
    const line = document.querySelector("#compose p.line");
    if (!selection?.focusNode || !line) return "無";
    const range = document.createRange();
    range.setStart(line, 0);
    range.setEnd(selection.focusNode, selection.focusOffset);
    const before = range.cloneContents();
    before.querySelectorAll("rt, rp").forEach((element) => element.remove());
    const node = selection.focusNode;
    const element = node instanceof Element ? node : node.parentElement;
    return `${before.textContent?.length ?? 0}${element?.closest(".emphasis, ruby") ? "中" : ""}`;
  });

async function openAt(text: string, vertical: boolean, needle: string, after: boolean): Promise<Opened> {
  const h = (await open(text, { vertical })) as unknown as Opened;
  await h.caret(needle, after);
  await h.page.waitForTimeout(80);
  return h;
}

function arrow(vertical: boolean, side: Side): string {
  if (vertical) return side === "進む" ? "ArrowDown" : "ArrowUp";
  return side === "進む" ? "ArrowRight" : "ArrowLeft";
}

const KEY_CODES: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

/**
 * 矢印を、編集の命令を付けずに送る。
 * Mac の Playwright は `keyboard.press` に命令（moveDown など）を付けるので、縦書きの ↓ が次の行へ飛ぶ。
 * 本物の打鍵では1字ずつ動く（2027-01-01 に Mac の打鍵で確かめた）
 */
async function press(h: Harness, key: string, shift = false): Promise<void> {
  const cdp = await h.page.context().newCDPSession(h.page);
  const sent = { key, code: key, windowsVirtualKeyCode: KEY_CODES[key], modifiers: shift ? 8 : 0 };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...sent });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...sent });
  await cdp.detach();
}

async function walk(h: Harness, key: string, times: number): Promise<string[]> {
  const seen = [await caretOf(h)];
  for (let i = 0; i < times; i++) {
    await press(h, key);
    await h.page.waitForTimeout(40);
    seen.push(await caretOf(h));
  }
  return seen;
}

for (const vertical of [false, true]) {
  const face = vertical ? "縦書き" : "横書き";

  test(`${face}：矢印で、傍点の語の中を1字ずつ通る`, async () => {
    const text = "あい{{傍点四字}}うえ\n次の行です。";
    let h = await openAt(text, vertical, "あ", false);
    expect(await walk(h, arrow(vertical, "進む"), 8)).toEqual(["0", "1", "2", "3中", "4中", "5中", "6", "7", "8"]);
    await h.page.close();
    h = await openAt(text, vertical, "うえ", true);
    expect(await walk(h, arrow(vertical, "戻る"), 8)).toEqual(["8", "7", "6", "5中", "4中", "3中", "2", "1", "0"]);
    // 通っただけでは、原稿は変わらない
    expect(await h.doc()).toBe(text);
    expect(h.errors).toEqual([]);
    await h.page.close();
  });

  test(`${face}：矢印で入った所で打つ・消す・変換すると、傍点の中に入る`, async () => {
    const text = "あい{{傍点四字}}うえ\n次の行です。";
    let h = await openAt(text, vertical, "あい", true);
    await press(h, arrow(vertical, "進む"));
    // 押してすぐ打っても、行の頭へ行かない
    await h.page.keyboard.insertText("か");
    await h.page.keyboard.insertText("き");
    expect(await h.doc()).toBe("あい{{傍かき点四字}}うえ\n次の行です。");
    await h.page.keyboard.press("Backspace");
    expect(await h.doc()).toBe("あい{{傍か点四字}}うえ\n次の行です。");
    await h.page.close();

    h = await openAt(text, vertical, "うえ", false);
    await press(h, arrow(vertical, "戻る"));
    await h.page.waitForTimeout(80);
    await h.ime("書く");
    expect(await h.doc()).toBe("あい{{傍点四書く字}}うえ\n次の行です。");
    expect(h.errors).toEqual([]);
    await h.page.close();
  });

  test(`${face}：語の境目で打った字は傍点の外、1字だけの傍点とルビは今までどおり飛び越える`, async () => {
    let h = await openAt("あい{{傍点}}うえ", vertical, "あ", true);
    await press(h, arrow(vertical, "進む"));
    await h.page.keyboard.insertText("か");
    expect(await h.doc()).toBe("あいか{{傍点}}うえ");
    await h.page.close();

    h = await openAt("あ{{点}}い{看過|かんか}う", vertical, "あ", false);
    expect(await walk(h, arrow(vertical, "進む"), 5)).toEqual(["0", "1", "2", "3", "5", "6"]);
    await h.page.close();
  });

  test(`${face}：続いた2つの傍点・行の頭と終わりの傍点・2つ組の字でも、1字ずつ通る`, async () => {
    let h = await openAt("あ{{傍点}}{{二語}}い", vertical, "あ", true);
    expect(await walk(h, arrow(vertical, "進む"), 5)).toEqual(["1", "2中", "3", "4中", "5", "6"]);
    await h.page.close();

    h = await openAt("前\n{{傍点}}", vertical, "前", true);
    await press(h, arrow(vertical, "進む"));
    await press(h, arrow(vertical, "進む"));
    await h.page.keyboard.insertText("か");
    expect(await h.doc()).toBe("前\n{{傍か点}}");
    await h.page.close();

    h = await openAt("あ{{𠮷野家}}い", vertical, "あ", true);
    await press(h, arrow(vertical, "進む"));
    await h.page.keyboard.insertText("か");
    expect(await h.doc()).toBe("あ{{𠮷か野家}}い");
    expect(h.errors).toEqual([]);
    await h.page.close();
  });

  test(`${face}：Shift を押しながらの矢印は、今までどおり語をまるごと選ぶ`, async () => {
    const h = await openAt("あい{{傍点四字}}うえ", vertical, "あい", true);
    await press(h, arrow(vertical, "進む"), true);
    await h.page.waitForTimeout(80);
    await h.page.keyboard.insertText("か");
    expect(await h.doc()).toBe("あいかうえ");
    await h.page.close();
  });
}

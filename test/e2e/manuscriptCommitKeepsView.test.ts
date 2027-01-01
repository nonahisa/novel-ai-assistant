/**
 * 変換を確定した瞬間に画面がずれない（受付 T0094。作者の報告 2027-01-01「今打ち直ししていたら画面が飛びました」。
 * 設計書6.25.2）。右の線の欄は自分でカーソルを見える所へ送るので、端に近いだけの列まで寄せると、確定でまとめて動く。
 * 逆に、カーソルが画面の外に残らないことと、読み返している間に外で変わっても飛ばないことも見る。
 *
 * **VS Code は起こさない**（画面を出さない Edge。変換は CDP で模す）。
 */
import { afterAll, describe, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);
type Face = "compose" | "write" | "rline";
type Win = { HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>; composeOff(): void };
type Kind = Record<string, boolean>;
const KINDS: [string, Kind][] = [["ふつう", {}], ["note", { note: true }], ["脚本", { script: true }]];
// 右の線の欄は縦書きだけ
const FACES: [Face, boolean][] = [["rline", true], ["compose", true], ["write", true], ["compose", false], ["write", false]];
const LONG = "もう少し長くして、折り返す列も作ります。この行はとても長いので次の列まで続いて、まだ終わりません。".repeat(2);
const TEXT = Array.from({ length: 90 }, (_, i) =>
  i % 3 === 2 ? "" : `　${i + 1}行目の試しの文です。ここに字が並んでいます。${i % 4 ? "" : LONG}`
).join("\n");

const update = (h: Harness, text: string, face: Face, kind: Kind): Promise<void> =>
  h.view.evaluate(([t, more]) => (window as unknown as Win).HARNESS_UPDATE(t, more), [
    text,
    { compositionLine: face === "rline" ? "right" : "left", noteLike: kind.note === true },
  ] as const);

async function openFace(face: Face, vertical: boolean, kind: Kind = {}): Promise<Harness> {
  const h = (await open(TEXT, { vertical, rebase: true, ...kind })) as unknown as Harness;
  await h.page.setViewportSize({ width: 900, height: 640 });
  if (face !== "compose") await h.view.evaluate(() => (window as unknown as Win).composeOff());
  await update(h, TEXT, face, kind);
  await h.page.waitForTimeout(150);
  return h;
}
const scrolled = (h: Harness, face: Face): Promise<number> =>
  h.view.evaluate((id) => {
    const box = document.getElementById(id) as HTMLElement;
    return Math.round(Math.abs(box.scrollLeft) + box.scrollTop);
  }, face);
const scrollTo = async (h: Harness, face: Face, part: number): Promise<void> => {
  await h.view.evaluate(([id, p]) => {
    const box = document.getElementById(id as string) as HTMLElement;
    const upright = getComputedStyle(box).writingMode === "vertical-rl";
    if (upright) box.scrollLeft = -(box.scrollWidth - box.clientWidth) * (p as number);
    else box.scrollTop = (box.scrollHeight - box.clientHeight) * (p as number);
  }, [face, part] as const);
  await h.page.waitForTimeout(80);
};
/** 流れの向きの端から from 画素の所（負なら反対の端から）を押し、引いて選ぶ（drag=0 なら押すだけ） */
async function pick(h: Harness, face: Face, vertical: boolean, from: number, drag = 50): Promise<void> {
  const [x, y] = await h.view.evaluate(([id, upright, d]) => {
    const r = (document.getElementById(id as string) as HTMLElement).getBoundingClientRect();
    const at = d as number;
    return upright ? [at > 0 ? r.left + at : r.right + at, r.top + 150] : [r.left + 150, at > 0 ? r.top + at : r.bottom + at];
  }, [face, vertical, from] as const);
  await h.page.mouse.move(x, y);
  await h.page.mouse.down();
  if (drag) await h.page.mouse.move(vertical ? x : x + drag, vertical ? y + drag : y, { steps: 3 });
  await h.page.mouse.up();
  await h.page.waitForTimeout(80);
}
async function compose(h: Harness, steps: string[]): Promise<void> {
  for (const text of steps) {
    await h.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await h.page.waitForTimeout(25);
  }
}
/** 右の線の欄のカーソルの箱が、欄の中にまるごと見えているか */
const caretInside = (h: Harness): Promise<boolean> =>
  h.view.evaluate(() => {
    const pane = (document.getElementById("rline") as HTMLElement).getBoundingClientRect();
    const r = (document.querySelector("#rline .rl-caret") as HTMLElement).getBoundingClientRect();
    return r.left >= pane.left - 1 && r.right <= pane.right + 1 && r.top >= pane.top - 1 && r.bottom <= pane.bottom + 1;
  });

describe.each(KINDS)("%s の画面", (_, kind) => {
  test.each(FACES)("端の列で選んで打ち直し、確定しても動かない：%s 縦書き=%s", async (face, vertical) => {
    const h = await openFace(face, vertical, kind);
    const moved: string[] = [];
    for (const part of [0.3, 0.7]) {
      for (const from of [6, 14, 22, 30, 44, 300, -6, -14, -22, -30, -44]) {
        await update(h, TEXT, face, kind);
        await h.page.waitForTimeout(80);
        await scrollTo(h, face, part);
        await pick(h, face, vertical, from);
        // note の題名の欄に当たったら、本文ではないので飛ばす
        if ((await h.view.evaluate(() => document.activeElement?.id)) !== face) continue;
        const before = await scrolled(h, face);
        await compose(h, ["d", "だ", "だん", "団長"]);
        const composing = await scrolled(h, face);
        await h.cdp.send("Input.insertText", { text: "団長" });
        await h.page.waitForTimeout(200);
        const after = await scrolled(h, face);
        expect(await h.doc(), "打ち直せている").not.toBe(TEXT);
        // 打つ面・組んで書く面は、打ち始めにブラウザが寄せることがある。確定では動かない
        const from2 = face === "rline" ? before : composing;
        if (Math.abs(after - from2) > 1) moved.push(`${part}/${from}px：${before}→${composing}→${after}`);
      }
    }
    expect(moved).toEqual([]);
    expect(h.errors).toEqual([]);
    await h.page.close();
  }, 120_000);
});

// 作者がもう一度起こした打ち方（2027-01-01）。漢字の変換だけでなく、かな・句点の確定でも動いていた
test.each(KINDS)("端の列で、変換・かな・句点と続けて確定しても動かない：%s", async (_, kind) => {
  const h = await openFace("rline", true, kind);
  const moved: string[] = [];
  for (const from of [6, 14, 30, -6, -14, -30]) {
    await update(h, TEXT, "rline", kind);
    await h.page.waitForTimeout(80);
    await scrollTo(h, "rline", 0.3);
    await pick(h, "rline", true, from);
    const seen = [await scrolled(h, "rline")];
    for (const [kana, word] of [["れい", "礼"], ["を", "を"], ["する", "する"], ["。", "。"]]) {
      await compose(h, [kana, word]);
      seen.push(await scrolled(h, "rline"));
      await h.cdp.send("Input.insertText", { text: word });
      await h.page.waitForTimeout(120);
      seen.push(await scrolled(h, "rline"));
    }
    expect(await h.doc()).toContain("礼をする。");
    if (new Set(seen).size > 1) moved.push(`${from}px：${seen.join("→")}`);
  }
  expect(moved).toEqual([]);
  expect(h.errors).toEqual([]);
  await h.page.close();
}, 120_000);

test.each(KINDS)("変換中に次の列へ出たら、その時点で見せる。確定ではもう動かない：%s", async (_, kind) => {
  const h = await openFace("rline", true, kind);
  await scrollTo(h, "rline", 0.3);
  await pick(h, "rline", true, 20, 0);
  const start = await scrolled(h, "rline");
  await h.view.evaluate(() => {
    const proto = (window as unknown as { EditContext: { prototype: { updateSelectionBounds(r: DOMRect): void } } }).EditContext.prototype;
    const real = proto.updateSelectionBounds;
    proto.updateSelectionBounds = function (r) {
      (window as unknown as { TOLD: number }).TOLD = r.left;
      real.call(this, r);
    };
  });
  const lost: number[] = [];
  for (let n = 1; n <= 50; n++) {
    await compose(h, ["字".repeat(n)]);
    if (n > 1 && !(await caretInside(h))) lost.push(n);
  }
  const composing = await scrolled(h, "rline");
  expect(composing, "次の列まで流れた").toBeGreaterThan(start + 20);
  // 候補の窓を出す場所は、流したあとのカーソルの所
  const off = await h.view.evaluate(() =>
    (window as unknown as { TOLD: number }).TOLD - (document.querySelector("#rline .rl-caret") as HTMLElement).getBoundingClientRect().left
  );
  expect(Math.abs(off)).toBeLessThan(1);
  await h.cdp.send("Input.insertText", { text: "字".repeat(50) });
  await h.page.waitForTimeout(200);
  expect(await scrolled(h, "rline")).toBe(composing);
  // 最初の列は端に半分隠れていることがある。列が替わったあとは、いつもまるごと見える
  expect(lost.filter((n) => n > 34)).toEqual([]);
  expect(h.errors).toEqual([]);
  await h.page.close();
}, 120_000);

describe("右の線の欄：カーソルが画面の外に残らない", () => {
  test("矢印で列を送り続けても、いつも見える", async () => {
    const h = await openFace("rline", true);
    await pick(h, "rline", true, 300, 0);
    for (const [key, times] of [["ArrowLeft", 45], ["ArrowRight", 70], ["ArrowDown", 60]] as const) {
      const lost: number[] = [];
      for (let i = 0; i < times; i++) {
        await h.page.keyboard.press(key);
        if (!(await caretInside(h))) lost.push(i);
      }
      expect(lost, key).toEqual([]);
    }
    expect(h.errors).toEqual([]);
    await h.page.close();
  }, 120_000);

  test("改行・打って折り返す・長い変換で次の列へ出ても、見える", async () => {
    const h = await openFace("rline", true);
    await scrollTo(h, "rline", 0.3);
    await pick(h, "rline", true, 30, 0);
    const lost: string[] = [];
    const look = async (what: string): Promise<void> => {
      await h.page.waitForTimeout(40);
      if (!(await caretInside(h))) lost.push(what);
    };
    for (let i = 0; i < 6; i++) {
      await h.page.keyboard.press("Enter");
      await look(`改行${i}`);
    }
    for (let i = 0; i < 12; i++) {
      await h.page.keyboard.insertText("折り返すまで打つ字。");
      await look(`打つ${i}`);
    }
    await compose(h, ["変換", "変換".repeat(60)]);
    await h.cdp.send("Input.insertText", { text: "変換".repeat(60) });
    await look("長い変換");
    expect(lost).toEqual([]);
    expect(h.errors).toEqual([]);
    await h.page.close();
  }, 120_000);

  test("画面の外へ流してから打つと、打った所が見える", async () => {
    const h = await openFace("rline", true);
    await pick(h, "rline", true, 300, 0);
    await scrollTo(h, "rline", 1);
    expect(await caretInside(h)).toBe(false);
    await h.page.keyboard.insertText("あ");
    await h.page.waitForTimeout(80);
    expect(await caretInside(h)).toBe(true);
    await h.page.close();
  });
});

test.each(FACES)("読み返している間に外で本文が変わっても、カーソルの所へ飛ばない：%s 縦書き=%s", async (face, vertical) => {
  const h = await openFace(face, vertical);
  await pick(h, face, vertical, vertical ? -100 : 100, 0);
  await h.page.keyboard.insertText("あ");
  await h.page.waitForTimeout(250);
  await scrollTo(h, face, 0.6);
  const before = await scrolled(h, face);
  const grown = (await h.doc()).replace("71行目", "七十一行目");
  await update(h, grown, face, {});
  await h.page.waitForTimeout(250);
  expect(Math.abs((await scrolled(h, face)) - before)).toBeLessThan(2);
  // 続けて打てば、打った所が見える所へ戻る
  await h.page.keyboard.insertText("い");
  await h.page.waitForTimeout(150);
  expect(await h.doc()).toContain("あい");
  if (face === "rline") expect(await caretInside(h)).toBe(true);
  await h.page.close();
});

test.each(KINDS)("字数の桁が増えても、上の帯の段が増えて原稿の高さが変わらない：%s", async (_, kind) => {
  const h = await openFace("rline", true, kind);
  const changed: string[] = [];
  for (const sync of [false, true]) {
    await say(h, { type: "syncTarget", has: sync });
    for (let width = 400; width <= 780; width += 4) {
      await h.page.setViewportSize({ width, height: 640 });
      const heights: number[] = [];
      for (const [file, today, cheer] of [[998, 5, ""], [9998, 99, ""], [9998, 100, ""], [9999, 1000, ""], [10001, 1000, ""], [10001, 9999, "届きました"]] as const) {
        await say(h, { type: "count", value: file, measure: "" });
        await say(h, { type: "counts", workTotal: 200000, fileAtBase: file, today, cheer });
        heights.push(await h.view.evaluate(() => (document.getElementById("surface") as HTMLElement).clientHeight));
      }
      if (new Set(heights).size > 1) changed.push(`同期先${sync} 幅${width}：${heights.join("→")}`);
    }
  }
  expect(changed).toEqual([]);
  await h.page.close();
}, 120_000);

/**
 * 先に取る幅が、狭い列で窓の外へ出ない（Mac の実機の試験、2027-01-01）。VS Code は画面の左右に
 * 20px の余白を足すので、窓の端で切れた列では帯の中が 161px しか無く、字数・［›］・保存の右端が切れていた
 */
test("窓の端で切れた狭い列でも、上の帯のボタンが見える幅に収まる", async () => {
  const h = await open("本文。\n", {});
  try {
    await h.page.setViewportSize({ width: 220, height: 800 });
    const over = await h.page.evaluate(() => {
      document.body.style.padding = "0 20px";
      const bar = document.getElementById("bar") as HTMLElement;
      const out: string[] = [];
      for (let visible = 197; visible <= 220; visible += 1) {
        bar.style.maxWidth = visible - 20 + "px";
        bar.querySelectorAll("button").forEach((b) => {
          const right = b.getBoundingClientRect().right;
          if (right > visible + 1) out.push(`見える幅${visible} ${b.id} 右端${Math.round(right)}`);
        });
      }
      return out;
    });
    expect(over).toEqual([]);
  } finally {
    await h.browser.close();
  }
});

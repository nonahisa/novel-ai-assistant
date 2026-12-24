/**
 * 縦書きの原稿を、マウスのホイールで送る（画面の自動テスト。設計書6.25.4・6.113）。
 *
 * 作者の報告（2026-12-24）「統合縦書きでマウスのローラー動かしてもスクロールしなかった」。
 * 設定「変換中の線」が右だと本文は右傍線の入力欄（#rline）に出るが、ホイールの縦回転を
 * 横の送りへ写す受け口が、打つ面と組んで書く面にしか付いていなかった。
 *
 * 何を見張るか（本文の上で本物のホイールの合図を送り、出ている面の `scrollLeft` が動くか）：
 * - **面ごと**：設定が左の組んで書く面・打つ面、設定が右の右傍線の入力欄
 * - **場面ごと**：縦書きで開いた直後・縦横を切り替えて戻したあと・［次の話 →］で話を替えたあと
 * - **本文の外の余白**：上下左右の端の余白の上で回しても動くか
 * - 横書きの面では、今までどおり縦に送られ、横には動かない
 *
 * 打つ面（#write）へ移るボタンは今は無い（組んで書く面が標準）。前の話から見た目を持って来た
 * ときと同じ知らせ（applyAppearance）で移す——話を替えると、その見た目のまま次の話が開く。
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, frameLayer, manuscriptFrames, openEpisode, waitFrameSettled } from "./support/manuscriptFrame";
import { OPEN_VERTICAL_PRESS, VERTICAL_LAUNCH } from "./support/verticalFace";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const FIRST = "001_ホイール.md";
const SECOND = "002_次の話.md";
const FIRST_MARK = "一話の頭の行。";
const SECOND_MARK = "二話の頭の行。";
/** 縦書きでも横書きでも、窓に収まらない長さ */
const longText = (mark: string): string =>
  `　${mark}\n${Array.from({ length: 90 }, (_, index) => `　${index + 2}行目、濡れた舗道に足音が返る。`).join("\n")}\n`;

type Face = "rline" | "compose" | "write";
interface FaceState {
  face: Face | null;
  vertical: boolean;
  text: string;
  scrollLeft: number;
  scrollTop: number;
  /** 横・縦に、どれだけ溢れているか（溢れていなければ、動かなくて当たり前） */
  overflowX: number;
  overflowY: number;
}

/** いま出ている面の様子。組んで書く面は、右傍線の入力欄にいる間は空になるので、出ている面から読む */
async function faceState(frame: Frame): Promise<FaceState> {
  return frame.evaluate(() => {
    const shown = (["rline", "compose", "write"] as const).find((id) => {
      const el = document.getElementById(id);
      return !!el && getComputedStyle(el).display !== "none";
    });
    const el = shown ? document.getElementById(shown) : null;
    const write = document.getElementById("write") as HTMLTextAreaElement | null;
    return {
      face: shown ?? null,
      vertical: !!el && getComputedStyle(el).writingMode.startsWith("vertical"),
      text: shown === "write" ? (write?.value ?? "") : (el?.textContent ?? ""),
      scrollLeft: el?.scrollLeft ?? 0,
      scrollTop: el?.scrollTop ?? 0,
      overflowX: el ? el.scrollWidth - el.clientWidth : 0,
      overflowY: el ? el.scrollHeight - el.clientHeight : 0,
    };
  });
}

/** 前に出ていて、`mark` を `face` の面に、その向きで描いた画面を待って返す */
async function frameWith(page: Page, mark: string, face: Face, vertical: boolean, label: string): Promise<Frame> {
  let found: Frame | undefined;
  let last = "";
  await waitUntil(
    async () => {
      const states: string[] = [];
      for (const frame of await manuscriptFrames(page)) {
        const state = await faceState(frame).catch(() => undefined);
        if (!state) continue;
        const inFront = (await frameLayer(page, frame).catch(() => undefined))?.inFront === true;
        states.push(`${state.face} 縦=${state.vertical} 前=${inFront} 「${state.text.trim().slice(0, 10)}」`);
        if (state.face === face && state.vertical === vertical && state.text.includes(mark) && inFront) {
          found = frame;
          return true;
        }
      }
      last = states.join(" ／ ");
      return false;
    },
    label,
    30_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（いまの面：${last || "無い"}）`);
  });
  if (!found) throw new Error(`${label}：面が見つかりません`);
  await waitFrameSettled(page, found, label);
  return found;
}

/**
 * 本文の面の中の場所。端は字の無い余白（縦書きは上下28px・左右24px）の内側。下は横の送りの
 * つまみ（スクロールバー）に乗らない高さにする。面は #surface いっぱいに張ってあり、行番号の列は無い
 */
const SPOTS = {
  "本文の真ん中": (box: Box) => [box.x + box.width / 2, box.y + box.height / 2],
  "右の余白": (box: Box) => [box.x + box.width - 10, box.y + box.height / 2],
  "左の余白": (box: Box) => [box.x + 6, box.y + box.height / 2],
  "上の余白": (box: Box) => [box.x + box.width / 2, box.y + 6],
  "下の余白": (box: Box) => [box.x + box.width / 2, box.y + box.height - 26],
} as const;
type Box = { x: number; y: number; width: number; height: number };

/** その場所でホイールを手前へ回して読み進み、奥へ回して戻るのを見る */
async function expectWheelMoves(
  page: Page,
  frame: Frame,
  face: Face,
  scene: string,
  spots: ReadonlyArray<keyof typeof SPOTS> = ["本文の真ん中"]
): Promise<void> {
  const failures: string[] = [];
  for (const spot of spots) {
    const box = await frame.locator(`#${face}`).boundingBox();
    if (!box) throw new Error(`${scene}：面の場所が読めない`);
    const [x, y] = SPOTS[spot](box);
    await page.mouse.move(x, y);
    const before = await faceState(frame);
    // 溢れていなければ、動かないのが正しい。試験の見本の誤りとして先に落とす
    expect(before.overflowX, `${scene}：見本の本文が面に収まってしまっている`).toBeGreaterThan(200);
    for (const [turn, delta] of [["手前へ", 240], ["奥へ", -240]] as const) {
      const from = (await faceState(frame)).scrollLeft;
      await page.mouse.wheel(0, delta);
      // 縦書きの巻き始めは右端（0）で、読み進むほど負へ進む
      const moved = await waitUntil(
        async () => ((await faceState(frame)).scrollLeft - from) * -Math.sign(delta) > 20,
        `${turn}回して動く`,
        3_000
      ).then(
        () => true,
        () => false
      );
      const now = (await faceState(frame)).scrollLeft;
      if (!moved) failures.push(`${scene}・${spot}・${turn}：scrollLeft ${from} → ${now}`);
    }
  }
  expect(failures, failures.join("\n")).toEqual([]);
}

const ALL_SPOTS = Object.keys(SPOTS) as Array<keyof typeof SPOTS>;

test.each([
  { setting: "left", face: "compose" as const, name: "設定が左：組んで書く面" },
  { setting: "right", face: "rline" as const, name: "設定が右：右傍線の入力欄" },
])(
  "縦書きの本文の上でホイールを回すと横へ送られる（$name）",
  async ({ setting, face }) => {
    await withVsCode(
      `縦書きのホイール（${setting}）`,
      [
        { name: FIRST, text: longText(FIRST_MARK) },
        { name: SECOND, text: longText(SECOND_MARK) },
      ],
      async ({ page }) => {
        await openEpisode(page, FIRST, FIRST_MARK);
        // 横書きの面は、今までどおり縦に送られ、横には動かない
        const flat = await frameWith(page, FIRST_MARK, "compose", false, "横書きで開く");
        const flatBox = await flat.locator("#compose").boundingBox();
        if (!flatBox) throw new Error("横書きの面の場所が読めない");
        await page.mouse.move(flatBox.x + flatBox.width / 2, flatBox.y + flatBox.height / 2);
        await page.mouse.wheel(0, 240);
        await waitUntil(async () => (await faceState(flat)).scrollTop > 20, "横書きは縦に送られる", 5_000);
        expect((await faceState(flat)).scrollLeft, "横書きで横に動いた").toBe(0);

        await pressWorkbenchKey(page, OPEN_VERTICAL_PRESS);
        let frame = await frameWith(page, FIRST_MARK, face, true, "縦書きで開く");
        await expectWheelMoves(page, frame, face, "開いた直後", ALL_SPOTS);

        await clickToolButton(frame, "dir");
        await waitUntil(async () => (await faceState(frame)).vertical === false, "横書きに切り替わる");
        await clickToolButton(frame, "dir");
        frame = await frameWith(page, FIRST_MARK, face, true, "縦書きへ戻る");
        await expectWheelMoves(page, frame, face, "縦横を切り替えて戻したあと");

        await frame.locator("#next").click();
        frame = await frameWith(page, SECOND_MARK, face, true, "次の話が縦書きで開く");
        await expectWheelMoves(page, frame, face, "話を替えたあと");
      },
      { ...VERTICAL_LAUNCH, settings: { "novelai.compositionLine": setting } }
    );
  },
  240_000
);

test("縦書きの本文の上でホイールを回すと横へ送られる（設定が左：打つ面）", async () => {
  await withVsCode(
    "縦書きのホイール（打つ面）",
    [
      { name: FIRST, text: longText(FIRST_MARK) },
      { name: SECOND, text: longText(SECOND_MARK) },
    ],
    async ({ page }) => {
      await openEpisode(page, FIRST, FIRST_MARK);
      const first = await frameWith(page, FIRST_MARK, "compose", false, "横書きで開く");
      await first.evaluate(() => {
        const appearance = { vertical: true, size: 16, compose: false };
        window.dispatchEvent(new MessageEvent("message", { data: { type: "applyAppearance", appearance } }));
      });
      let frame = await frameWith(page, FIRST_MARK, "write", true, "縦書きの打つ面になる");
      await expectWheelMoves(page, frame, "write", "打つ面に替えた直後", ALL_SPOTS);

      await clickToolButton(frame, "dir");
      await waitUntil(async () => (await faceState(frame)).vertical === false, "横書きに切り替わる");
      await clickToolButton(frame, "dir");
      frame = await frameWith(page, FIRST_MARK, "write", true, "縦書きへ戻る");
      await expectWheelMoves(page, frame, "write", "縦横を切り替えて戻したあと");

      await frame.locator("#next").click();
      frame = await frameWith(page, SECOND_MARK, "write", true, "次の話が縦書きの打つ面で開く");
      await expectWheelMoves(page, frame, "write", "話を替えたあと");
    },
    { settings: { "novelai.compositionLine": "left" } }
  );
}, 240_000);

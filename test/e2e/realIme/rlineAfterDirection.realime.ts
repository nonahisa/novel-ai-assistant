/**
 * 本物の IME：横書きで開いて縦書きへ切り替えたあと、右傍線の入力欄（設定「変換中の線」＝右）へ
 * 打った字と Ctrl+V が入る（設計書6.25.2）。
 *
 * 作者の手の確かめ（2026-12-05）で「打つ字も入らなかった」と出た。Playwright のキー（CDP）では入るので、
 * OS のキー（SendInput）と IME を通して確かめる。**窓の前面は切り替える前に取っておく**——窓の焦点が
 * 外れて戻ると VS Code が入力の道を付け直し、症状が消える（2026-12-05 の貼り付けの切り分け）。
 *
 * **流すのは作者がこの PC を使っていないときだけ**。門は `NOVELAI_REAL_IME=1`。AI は呼ばない。
 * OS のクリップボードを使うので、走らせたあと前の中身へ戻す。
 */
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "../support/manuscriptFrame";
import { waitUntil } from "../support/wait";
import { REAL_IME_ENABLED, runRealImeTest } from "./support/imeBridge";

const EPISODE = "001_右傍線と向き.txt";
const MARKER = "朝の駅は静かだった。";
const BODY = `　${MARKER}\n　改札を抜けて、白い息を吐いた。\n`;
const PASTE = "【貼】";

async function faceText(frame: Frame): Promise<{ face: string; text: string; state: string }> {
  return frame.evaluate(() => {
    const body = document.body.classList;
    const face = body.contains("rline") ? "rline" : body.contains("compose") ? "compose" : "write";
    const el = document.getElementById(face);
    const text =
      face === "write" ? (el as HTMLTextAreaElement | null)?.value ?? "" : (el?.textContent ?? "").replace(/​/g, "");
    const rline = document.getElementById("rline") as (HTMLElement & { editContext?: unknown }) | null;
    return {
      face,
      text,
      state: JSON.stringify({
        body: document.body.className,
        active: document.activeElement?.id || document.activeElement?.tagName,
        hasFocus: document.hasFocus(),
        editContext: !!rline?.editContext,
        note: document.getElementById("note")?.textContent ?? "",
      }),
    };
  });
}

test.skipIf(!REAL_IME_ENABLED)(
  "本物の IME：横書きで打ったあと縦書きへ切り替え、右傍線の入力欄へ打った字と Ctrl+V が入る",
  async (ctx) => {
    await runRealImeTest(
      ctx,
      "右傍線 切り替えのあと",
      [{ name: EPISODE, text: BODY }],
      async (session, ime) => {
        const { app, page } = session;
        const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText()).catch(() => "");
        try {
          await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), PASTE);
          const frame = await openEpisode(page, EPISODE, MARKER);
          // 1. 横書き（組んで書く面）で打つ。ここで窓の前面を取る（このあとは前面を取り直さない）
          await ime.type(frame, ["romaji:a", "wait:300", "key:ENTER", "wait:500"]);
          await waitUntil(async () => (await faceText(frame)).text.includes("あ"), "横書きで打った「あ」が入る");

          // 2. 縦書きへ切り替える（作者：［表示］→［縦書きにする］）
          await clickToolButton(frame, "dir");
          await waitUntil(async () => (await faceText(frame)).face === "rline", "縦書きで右傍線の入力欄になる");
          // 作者：本文を1回押す
          const box = await frame.locator("#rline").boundingBox();
          if (box) await page.mouse.click(box.x + box.width - 40, box.y + 60);
          await page.waitForTimeout(500);
          const before = await faceText(frame);

          // 3. 本物の IME で打つ
          await ime.type(frame, ["romaji:i", "wait:300", "key:ENTER", "wait:800"], { focus: "#rline" });
          const typed = await waitUntil(async () => (await faceText(frame)).text.includes("い"), "右傍線の入力欄に「い」が入る", 5_000)
            .then(() => true)
            .catch(() => false);
          const afterType = await faceText(frame);

          // 4. OS の Ctrl+V
          await ime.type(frame, ["ctrl:v", "wait:1500"], { focus: "#rline" });
          const pasted = await waitUntil(async () => (await faceText(frame)).text.includes(PASTE), "右傍線の入力欄に貼った字が入る", 5_000)
            .then(() => true)
            .catch(() => false);
          const afterPaste = await faceText(frame);

          const log = [
            `押したあと：${before.state}`,
            `打ったあと：入った=${typed} ${afterType.state} 字=${JSON.stringify(afterType.text.slice(0, 30))}`,
            `貼ったあと：入った=${pasted} ${afterPaste.state} 字=${JSON.stringify(afterPaste.text.slice(0, 30))}`,
          ].join("\n");
          console.error(`[右傍線と向き]\n${log}`);
          expect([typed, pasted], log).toEqual([true, true]);
        } finally {
          await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), clipboardBefore).catch(() => undefined);
        }
      },
      { settings: { "novelai.compositionLine": "right" } }
    );
  },
  300_000
);

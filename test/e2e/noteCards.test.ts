/**
 * 原稿（note）の書く面のカード（作者の決定 2026-12-15。設計書6.69「書く面のカード」）。
 *
 * 見張ること：
 * - URL だけの行の下にカードが出る（字は URL のまま見える）。文の中の URL には出ない
 * - 前の行・カードの行の尻（カードの所を押す）・次の行で打った字が正しい所へ入り、保存した
 *   ファイルの URL は1字も変わらない
 * - Enter で割った次の行にカードが残らない
 * - カードの前後の行で日本語入力の変換をしても、カードが消えたり動いたりしない（変換は CDP で模す。
 *   本物の変換と、本物の note の記事から取った題名・絵は、作者の手で見る。取り方は `noteCardFetch.test.ts`・
 *   `noteCardHost.test.ts`、着せ方は `noteComposeFace.test.ts`）
 *
 * **外のサイトへは出ない。** 見本の URL は家の中の名前（localhost）で、設定を入れて起こしても
 * 問い合わせずに URL の形のカードになる（断る決まりは core/publicUrl.ts）。
 */
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { placeCaretAfter } from "./support/manuscriptFrame";
import { composeInto, noteLaunch, openNoteEpisode, saveNoteUntil } from "./support/noteSurface";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_取材メモ.md";
const URL_LINE = "https://card.localhost/article/1";
const ORIGINAL = ["## 駅前", "まえの行", URL_LINE, "つぎの行", `文の中の ${URL_LINE} は字のまま`, ""].join("\n");

test("書く面の URL の行の下にカードが出て、前後に打った字は正しい所へ入り、URL の字は変わらない", async () => {
  await withVsCode(
    "note の書く面のカード",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "つぎの行");
      const card = frame.locator("#compose p.nl-card");
      await waitUntil(
        async () => (await card.count()) === 1 && (await card.getAttribute("data-nl-card-site")) === "card.localhost",
        "URL だけの行がカードになる",
        15_000
      );
      expect(await card.textContent(), "字は URL のまま").toBe(URL_LINE);
      const shown = await card.evaluate((row) => {
        const title = getComputedStyle(row, "::after");
        return { title: title.content, height: row.getBoundingClientRect().height, below: parseFloat(getComputedStyle(row).paddingBottom) };
      });
      expect(shown.title).toContain("リンクのカード");
      expect(shown.below, "カードの場所が空いていません").toBeGreaterThan(80);

      await placeCaretAfter(frame, "まえの行");
      await page.keyboard.type("ア");
      // カードの所（行の箱の下の方）を押すと、その行の尻
      await card.click({ position: { x: 40, y: shown.height - 40 } });
      await page.keyboard.press("Enter");
      await page.keyboard.type("イ");
      await waitUntil(async () => (await card.count()) === 1, "割った次の行にカードが残らない", 10_000);
      await placeCaretAfter(frame, "つぎの行");
      await page.keyboard.type("ウ");
      const want = ORIGINAL.replace("まえの行", "まえの行ア").replace(`${URL_LINE}\nつぎの行`, `${URL_LINE}\nイ\nつぎの行ウ`);
      await saveNoteUntil(session, EPISODE, want, "カードの前後に打った字がファイルへ入る");
    },
    noteLaunch({ "novelai.noteEditor.fetchCardInfo": true })
  );
}, 180_000);

/** 描くたびに、カードの数・上の端・高さ・題名の字を控え始める。同じ様子が続く間は重ねない */
async function watchCard(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const target = window as Window & { __e2eCard?: { stop: boolean; looks: number; seen: string[] } };
    if (target.__e2eCard) target.__e2eCard.stop = true;
    const watch = { stop: false, looks: 0, seen: [] as string[] };
    target.__e2eCard = watch;
    const look = (): void => {
      if (watch.stop) return;
      watch.looks += 1;
      const rows = Array.from(document.querySelectorAll("#compose p.nl-card"));
      const now = JSON.stringify(
        rows.map((row) => {
          const box = row.getBoundingClientRect();
          return [Math.round(box.top), Math.round(box.height), getComputedStyle(row, "::after").content];
        })
      );
      if (watch.seen[watch.seen.length - 1] !== now) watch.seen.push(now);
      requestAnimationFrame(look);
    };
    look();
  });
}

/** 控えた様子と、見た回数（描く合図が止まっていて1回しか見ていないのを、変わらなかったと読み違えない） */
const cardSeen = (frame: Frame): Promise<{ looks: number; seen: string[] }> =>
  frame.evaluate(() => (window as Window & { __e2eCard?: { looks: number; seen: string[] } }).__e2eCard ?? { looks: 0, seen: [] });

test("カードの前後の行で日本語入力の変換をしても、カードは消えず、場所も大きさも動かず、URL の字も変わらない", async () => {
  await withVsCode(
    "note のカードの前後の変換",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNoteEpisode(session, EPISODE, "つぎの行");
      await waitUntil(async () => (await frame.locator("#compose p.nl-card").count()) === 1, "URL だけの行がカードになる", 15_000);
      const cdp = await session.app.context().newCDPSession(page);
      try {
        for (const line of ["まえの行", "つぎの行"]) {
          await placeCaretAfter(frame, line);
          await watchCard(frame);
          await composeInto(cdp, "雨が");
          await composeInto(cdp, "降る");
          await waitUntil(async () => ((await frame.locator("#compose").textContent()) ?? "").includes(`${line}雨が降る`), `「${line}」の尻に確定した字が入る`, 10_000);
          const { looks, seen } = await cardSeen(frame);
          expect(looks, "変換の間、描くたびに見ていた回数").toBeGreaterThan(5);
          expect(seen, `「${line}」で変換している間のカードの様子（数・上の端・高さ・題名）が変わらない`).toHaveLength(1);
          expect(JSON.parse(seen[0]), "カードは1つ").toHaveLength(1);
        }
      } finally {
        await cdp.detach().catch(() => undefined);
      }
      const want = ORIGINAL.replace("まえの行", "まえの行雨が降る").replace("つぎの行", "つぎの行雨が降る");
      await saveNoteUntil(session, EPISODE, want, "前後の行に確定した字だけが足され、URL は変わらない");
    },
    noteLaunch({ "novelai.noteEditor.fetchCardInfo": true })
  );
}, 180_000);

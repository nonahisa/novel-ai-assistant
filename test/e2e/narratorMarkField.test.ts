/**
 * 設定資料パネルの「地の文の語り手」の印（画面の自動テスト、設計書6.5.9・6.10.6・6.113）。
 *
 * 1.10.0 で入った欄（作者の答え 2026-12-06）。画面で一度も動かしていなかったので、
 * 本物の画面で次を見張る。
 *
 * - 一人称で語られる作品（2場面以上で地の文が一人称。`core/narratorFieldShown.ts` の
 *   `MIN_FIRST_PERSON_SCENES`）では、人物の読み取り専用の「一人称」の行の**すぐ下**に
 *   「地の文の語り手」のチェックと「この人物の「僕」で語る話」の欄が出る
 *   （判定は本文を読んでから届くので、後から足される道も含めて待つ）
 * - 印を付けて範囲「第1話〜第2話」を入れて保存すると、人物の JSON の `narrates` に
 *   `{ fromChapter: 1, untilChapter: 2 }` で書かれる（**ファイル → 画面の順**で確かめる）。
 *   印を付けなかった人物のファイルには `narrates` が入らない
 * - 三人称だけの作品（台詞の中の「僕」は数えない）では、欄が出ない（`holdsFor` で見続ける）
 *
 * 判定の線（場面の数・一人称の割合）と範囲の読み方は単体テストが見ている
 * （`core/narratorFieldShown.test.ts`・`core/narratorMark.test.ts` など）。
 * ここで見るのは**本物の画面で欄が出て、押して保存した値がファイルへ届く道筋**。
 * 人物は製品が読む形で置く。**AI は呼ばない。**
 */
import path from "node:path";
import { readFile } from "node:fs/promises";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { characterFileName, emptyCharacter, type Character } from "../../src/models/character";
import { readJsonWhenPresent } from "./support/fileSettle";
import { charactersFolder, defaultCharactersFolder, openSettingsFold, settingsPanelFrame, writeCharactersTo } from "./support/settingsFixture";
import { withVsCode, type E2ESession, type FixtureEpisode, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";

const OPEN_SETTINGS_KEY = "ctrl+alt+shift+f1";
const OPEN_SETTINGS_PRESS = "Control+Alt+Shift+F1";

const NARRATOR_NAME = "水城湊";
const OTHER_NAME = "白瀬灯";
const CHECK_LABEL = "地の文の語り手";
/** 範囲の欄の見出しの頭（`features/settingsPanel.ts` の `narratorMarkFields`） */
const RANGE_LABEL_HEAD = "この人物の「僕」で語る話";
/** 範囲の欄に入れる値。製品が読み戻して書く形（`formatNarratorChaptersForEdit`）と同じにする */
const RANGE_TEXT = "第1話〜第2話";

/** 「僕」で語る人物（語り手の印を付ける側）と、「私」の脇役 */
function people(): Character[] {
  return [
    {
      ...emptyCharacter("char_001", NARRATOR_NAME),
      firstPerson: { default: "僕", variants: [] },
      appearedChapters: [1, 2],
    },
    {
      ...emptyCharacter("char_002", OTHER_NAME),
      firstPerson: { default: "私", variants: [] },
      appearedChapters: [1, 2],
    },
  ];
}

/*
  一人称の作品：2話それぞれの地の文に「僕」が3回ずつ（場面ごとの線は2回・6割。
  話の境で場面が分かれるので、2話で2場面になる）。台詞の「私」は数えられない
*/
const FIRST_PERSON_EPISODES: FixtureEpisode[] = [
  {
    name: "001_駅.md",
    text:
      "僕は駅の階段を上った。\n" +
      "朝の風が冷たくて、僕はマフラーを巻き直した。\n" +
      "「おはよう。私、少し早く来ちゃった」と白瀬灯が言った。\n" +
      "僕は小さくうなずいて、改札を抜けた。\n",
  },
  {
    name: "002_図書室.md",
    text:
      "放課後、僕は図書室の窓際に座った。\n" +
      "白瀬灯が向かいの席で本を開いた。\n" +
      "「これ、私が先に借りてたの」\n" +
      "僕は返す言葉を探しながら、僕の手元の本を閉じた。\n",
  },
];

/*
  三人称だけの作品：地の文に一人称が無い。台詞の中にだけ「僕」がある
  （台詞は数えないので、欄は出ないはず）
*/
const THIRD_PERSON_EPISODES: FixtureEpisode[] = [
  {
    name: "001_駅.md",
    text:
      "水城湊は駅の階段を上った。\n" +
      "朝の風が冷たくて、湊はマフラーを巻き直した。\n" +
      "「僕は今日、早く来すぎたかもしれない」と湊はつぶやいた。\n" +
      "白瀬灯が改札の向こうで手を振った。\n",
  },
  {
    name: "002_図書室.md",
    text:
      "放課後、湊は図書室の窓際に座った。\n" +
      "白瀬灯が向かいの席で本を開いた。\n" +
      "「僕が借りようと思ってた本だ」と湊は言った。\n" +
      "灯は笑って、本を湊の前へ滑らせた。\n",
  },
];

const launchOptions: LaunchOptions = {
  keybindings: [{ key: OPEN_SETTINGS_KEY, command: "novelai.openSettingsPanel" }],
  prepareWork: async ({ workFolder }) => {
    await writeCharactersTo(defaultCharactersFolder(workFolder), people());
  },
};

async function recordFile(session: E2ESession, person: Character): Promise<string> {
  return path.join(await charactersFolder(session), characterFileName(person));
}

async function readRecord(session: E2ESession, person: Character): Promise<Character> {
  // 書き戻しは「退避 → 新規作成」なので、一瞬ファイルが無いときがある（`support/fileSettle.ts`）
  return readJsonWhenPresent<Character>(await recordFile(session, person), 10_000);
}

async function openPanel(session: E2ESession): Promise<Frame> {
  await session.page.keyboard.press(OPEN_SETTINGS_PRESS);
  let panel: Frame | undefined;
  await waitUntil(async () => (panel = await settingsPanelFrame(session)) !== undefined, "設定資料パネルが開く", 30_000);
  const frame = panel as Frame;
  await waitUntil(async () => (await frame.locator("#list .item").count()) >= 2, "人物が2人並ぶ", 15_000);
  return frame;
}

/** 一覧で人物を選び、その人物の詳細（読み取り専用の「一人称」の行）が出るまで待つ */
async function selectPerson(frame: Frame, name: string): Promise<void> {
  await frame.locator("#list .item", { hasText: name }).first().click();
  await waitUntil(
    async () =>
      frame.evaluate((wanted) => {
        const title = document.querySelector("#detail h2");
        const hasFirstPerson = Array.from(document.querySelectorAll("#detail .readonly .k")).some(
          (key) => (key.textContent ?? "").trim() === "一人称"
        );
        return (title?.textContent ?? "").startsWith(wanted) && hasFirstPerson;
      }, name),
    `「${name}」の詳細（一人称の行）が出る`,
    15_000
  );
}

/** 「一人称」の行と同じ畳み（人物の印）に、語り手の欄がどう入っているか */
interface SlotView {
  /** 一人称の行がある */
  found: boolean;
  checkLabel: string | null;
  checked: boolean | null;
  rangeLabel: string | null;
  rangeValue: string | null;
}

async function firstPersonSlot(frame: Frame): Promise<SlotView> {
  return frame.evaluate((labels) => {
    const line = Array.from(document.querySelectorAll("#detail .readonly")).find(
      (row) => (row.querySelector(".k")?.textContent ?? "").trim() === "一人称"
    );
    const group = line?.parentElement ?? null;
    if (!group) return { found: false, checkLabel: null, checked: null, rangeLabel: null, rangeValue: null };
    const fieldOf = (head: string) =>
      Array.from(group.querySelectorAll(".field")).find((one) => (one.querySelector("label")?.textContent ?? "").trim().startsWith(head));
    const check = fieldOf(labels.check);
    const range = fieldOf(labels.range);
    const box = check?.querySelector("input[type=checkbox]") as HTMLInputElement | null | undefined;
    const input = range?.querySelector("input, textarea") as HTMLInputElement | null | undefined;
    return {
      found: true,
      checkLabel: check?.querySelector("label")?.textContent?.trim() ?? null,
      checked: box ? box.checked : null,
      rangeLabel: range?.querySelector("label")?.textContent?.trim() ?? null,
      rangeValue: input ? input.value : null,
    };
  }, { check: CHECK_LABEL, range: RANGE_LABEL_HEAD });
}

/** 詳細のどこかに語り手の欄（チェックか範囲）があるか */
async function narratorFieldAnywhere(frame: Frame): Promise<boolean> {
  // 範囲の欄の見出しは人物の一人称で変わる（「僕」「私」）ので、共通の「で語る話」で探す
  return frame.evaluate(
    (checkLabel) =>
      Array.from(document.querySelectorAll("#detail .field label")).some((label) => {
        const text = (label.textContent ?? "").trim();
        return text === checkLabel || text.includes("で語る話");
      }),
    CHECK_LABEL
  );
}

async function panelStatus(frame: Frame): Promise<string> {
  return ((await frame.locator("#status").textContent().catch(() => "")) ?? "").trim();
}

test("一人称の作品では「一人称」と同じ所に「地の文の語り手」の欄が出て、印と範囲を保存すると人物のファイルに narrates が製品の形で入る", async () => {
  const [narrator, other] = people();
  await withVsCode(
    "地の文の語り手の印",
    FIRST_PERSON_EPISODES,
    async (session) => {
      const frame = await openPanel(session);
      await selectPerson(frame, NARRATOR_NAME);

      // 1. 欄が「一人称」の行のすぐ下に出る（本文の判定が済んでから後から足される道もあるので待つ）
      await waitUntil(
        async () => {
          const slot = await firstPersonSlot(frame);
          return slot.checkLabel === CHECK_LABEL && (slot.rangeLabel ?? "").startsWith(RANGE_LABEL_HEAD);
        },
        "「一人称」と同じ所に「地の文の語り手」の欄が出る",
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（一人称の行の次：${JSON.stringify(await firstPersonSlot(frame))}／パネルの知らせ：${await panelStatus(frame)}）`
        );
      });
      const before = await firstPersonSlot(frame);
      expect(before.checked, "印を付ける前からチェックが入っています").toBe(false);
      expect(before.rangeValue, "範囲の欄は空欄（すべての話）で始まるはず").toBe("");

      // 2. 印を付け、範囲を入れて保存する
      await openSettingsFold(frame, "人物の印");
      const check = frame.locator("#detail .field.check", { hasText: CHECK_LABEL }).first();
      await check.locator("input[type=checkbox]").check();
      const range = frame.locator("#detail .field", { hasText: RANGE_LABEL_HEAD }).first();
      await range.locator("input, textarea").first().fill(RANGE_TEXT);
      await frame.locator("#detail .saverow button.action", { hasText: "保存" }).click();

      // ファイルが先：narrates が { fromChapter: 1, untilChapter: 2 } で入る
      const narratorFile = await recordFile(session, narrator);
      await waitUntil(
        async () => (await readRecord(session, narrator)).narrates !== undefined,
        "人物のファイルに narrates が入る",
        20_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（いまのファイル：${await readFile(narratorFile, "utf8").catch(() => "読めない")}／パネルの知らせ：${await panelStatus(frame)}）`
        );
      });
      const saved = await readRecord(session, narrator);
      expect(saved.narrates, "印の範囲が製品の形で書かれていません").toEqual({ fromChapter: 1, untilChapter: 2 });
      expect(saved.firstPerson.default, "一人称が変わりました").toBe("僕");
      // 印を付けなかった人物には入らない
      const untouched = await readRecord(session, other);
      expect(untouched.narrates, `印を付けていない「${OTHER_NAME}」に narrates が入りました`).toBeUndefined();

      // 画面はそのあと：描き直された詳細でも、一人称のすぐ下にチェックが入り範囲が残る
      await waitUntil(
        async () => {
          const slot = await firstPersonSlot(frame);
          return slot.checked === true && slot.rangeValue === RANGE_TEXT;
        },
        "保存のあと、語り手の欄にチェックと範囲が残る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（一人称の行の次：${JSON.stringify(await firstPersonSlot(frame))}）`);
      });

      // もう一人の人物を開いても欄は出る（印のある作品なので）。チェックは入っていない
      await selectPerson(frame, OTHER_NAME);
      await waitUntil(
        async () => (await firstPersonSlot(frame)).checkLabel === CHECK_LABEL,
        `「${OTHER_NAME}」にも語り手の欄が出る`,
        15_000
      );
      const otherSlot = await firstPersonSlot(frame);
      expect(otherSlot.checked, `「${OTHER_NAME}」にチェックが入っています`).toBe(false);
      expect(otherSlot.rangeLabel ?? "", "範囲の欄の見出しがその人物の一人称になっていません").toContain("「私」");
    },
    launchOptions
  );
}, 180_000);

test("三人称だけの作品では「地の文の語り手」の欄が出ない（台詞の中の「僕」は数えない）", async () => {
  await withVsCode(
    "三人称の作品に語り手の欄が出ない",
    THIRD_PERSON_EPISODES,
    async (session) => {
      const frame = await openPanel(session);
      await selectPerson(frame, NARRATOR_NAME);

      // 本文の判定は後から届くので、一瞬見るだけでなく見続ける
      await holdsFor(async () => !(await narratorFieldAnywhere(frame)), "三人称の作品で語り手の欄が出ない状態", 6_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（一人称の行の次：${JSON.stringify(await firstPersonSlot(frame))}）`);
        }
      );

      // 判定が済んだあとに組み直した詳細でも出ない（別の人物へ移って戻る）
      await selectPerson(frame, OTHER_NAME);
      await selectPerson(frame, NARRATOR_NAME);
      await holdsFor(async () => !(await narratorFieldAnywhere(frame)), "選び直したあとも語り手の欄が出ない状態", 3_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（一人称の行の次：${JSON.stringify(await firstPersonSlot(frame))}）`);
        }
      );

      // ファイルにも印は無いまま
      for (const person of people()) {
        expect((await readRecord(session, person)).narrates, `「${person.name}」に narrates が入りました`).toBeUndefined();
      }
    },
    launchOptions
  );
}, 180_000);

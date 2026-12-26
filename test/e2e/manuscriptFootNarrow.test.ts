/**
 * 原稿エディターを狭くしたとき、上の1行・字数の内訳の文が右で切れずに折り返す
 * （画面の自動テスト、設計書6.25・6.11.7・6.113・6.124.4）。1.35.0 までは下の段（ボタンの段と
 * 字数の段）にあり、そこで見つかった切れ方を、移した先で見張る。
 *
 * 実機確認リスト 4544 行の写真（2026-10-09）：窓を狭くすると、真ん中の列の下に
 * 「作品 93字／このファイル 93字／この…」と出て、右で切れていた。提案パネルと同じ原因
 * （VS Code の編集の列の最小幅 220px のせいで、列の右端が窓の外へ出る）。作者の裁定
 * （2026-10-09）：**狭いときは折り返して全部読めるようにする。広いときの見た目は変えない。**
 *
 * 確かめること：
 * - 狭い窓で、上の1行のボタン・開いた字数の内訳のどれも、見える幅の右へはみ出さない
 * - 広い窓では、何も詰めない（上の1行と内訳の置き場の最大幅が空のまま）
 *
 * **AI は呼ばない。** 見本の話だけを使う。
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { footText, frameLayer, openEpisode } from "./support/manuscriptFrame";
import {
  OPEN_PROPOSALS_LAUNCH,
  OPEN_PROPOSALS_PRESS,
  proposalPanelFrame,
  writeSampleFinding,
} from "./support/sampleFinding";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  activateTab,
  clearNotifications,
  editorGroupTabs,
  pressWorkbenchKey,
  tabNamesInclude,
  webviewLayers,
} from "./support/workbenchDom";

const EPISODE = "001_駅.txt";
const SECOND = "002_つづき.txt";
const TEXT =["　終電を逃した駅のホームに、雨の音だけが残っていた。", "　ホームの時計が、零時を指していた。", ""].join("\n");

interface Measure {
  /** 原稿エディターの列が窓の中で実際に見えている幅（本体の側で測る） */
  width: number;
  /** 面自身が思っている幅（WebView の中の幅） */
  frameWidth: number;
  /** 見える幅の右へはみ出した要素 */
  overflowing: string[];
  /** 上の1行・内訳の置き場・知らせの置き場に詰めた最大幅（空なら詰めていない） */
  maxWidths: string[];
}

/**
 * 原稿エディターの面が窓の中で見えている幅を、**その面が重なっている列**で測る。
 *
 * 以前は焦点のある列（`.editor-group-container.active`）を測っていた。ノートPC（1.141.0、
 * 2026-10-11）で「見える幅 220px／面の幅 220px」と落ちた——220px は列の最小幅で、どこかの列が
 * 窓の外へ押し出されていたのに、測った列は窓に収まっていた。焦点が左の列へ移った瞬間に
 * 測ると、第2話の列でない列を測る（1.141.0 では焦点の列が揺れる。`checkOpensMemoPanel` と同じ）。
 * WebView の iframe は列の DOM の中に無いので、iframe の場所から列を引き当てる（`webviewLayer`）
 */
async function measure(page: Page, frame: Frame): Promise<Measure> {
  const width = (await frameLayer(page, frame)).visibleWidth;
  const inside = await frame.evaluate((visible) => {
    const overflowing: string[] = [];
    document.querySelectorAll("#bar button, #countsPanel, #countsPanel *").forEach((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) return;
      if (box.right > visible + 1) {
        overflowing.push(`${element.tagName.toLowerCase()}#${element.id}「${(element.textContent ?? "").slice(0, 12)}」右端${Math.round(box.right)}`);
      }
    });
    return {
      frameWidth: document.documentElement.clientWidth,
      overflowing,
      maxWidths: ["bar", "overlayTop", "notices"].map((id) => (document.getElementById(id) as HTMLElement).style.maxWidth),
    };
  }, width);
  return { width, ...inside };
}

test("狭い窓で、原稿エディターの上の1行と字数の内訳は右で切れずに折り返す", async () => {
  await withVsCode(
    "上の1行・狭い",
    [
      { name: EPISODE, text: TEXT },
      { name: SECOND, text: "二話目の本文。\n" },
    ],
    async (session) => {
      const { page } = session;
      // 写真と同じ並びにする：1話目を開いてから提案パネルを右の列へ開き、2話目をその右の列で開く
      // （右の列が窓の外へ出て切られる。1列だけでは列が窓に収まるので切れない）
      await writeSampleFinding(session.workFolder, {
        episode: EPISODE,
        text: TEXT,
        original: "零時を指していた。",
        target: "零時",
        suggestion: "零時半",
        message: "見本",
      });
      await openEpisode(page, EPISODE, "零時を指していた");
      await clearNotifications(page);
      // 原稿エディター（WebView）を開いた直後は焦点が iframe の中にあり、素のキーは本体へ届かない
      // ことがある（ノートPC、2026-10-10 にこの件が時間切れで落ちた。ほかの件と同じ押し方にそろえる）
      await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
      await waitUntil(async () => (await proposalPanelFrame(page)) !== undefined, "提案パネルが開く", 15_000);
      /*
        2話目は**提案パネルの列**（右の列）に開きたい。クイックオープンは焦点のある列へ開くので、
        開く前にパネルのタブを押してその列へ焦点を置く（パネルは焦点を取って開くが、1.141.0 では
        焦点の列が揺れ、左の列へ開くと写真と違う並び〔右の列が切れない形〕になる）
      */
      await activateTab(page, "提案");
      const frame = await openEpisode(page, SECOND, "二話目の本文");
      // 前提の崩れを黙って測らない：2話目が提案パネルと同じ、いちばん右の列にあること
      const groups = await editorGroupTabs(page);
      const secondColumn = groups.findIndex((tabs) => tabNamesInclude(tabs, SECOND));
      const panelColumn = groups.findIndex((tabs) => tabNamesInclude(tabs, "提案"));
      expect(
        secondColumn === panelColumn && secondColumn === groups.length - 1,
        `2話目が提案パネルのある右の列に開いていません（列とタブ：${JSON.stringify(groups)}）`
      ).toBe(true);
      await waitUntil(async () => (await footText(frame, "counts")).includes("このファイル"), "内訳に字数が出る", 15_000);

      await frame.locator("#countsButton").click();
      let last: Measure | undefined;
      await waitUntil(
        async () => {
          last = await measure(page, frame);
          return last.width > 0 && last.overflowing.length === 0;
        },
        "上の1行と内訳が、窓の中で見えている幅に収まる",
        10_000
      ).catch(() => undefined);
      const result = last as Measure;
      const detail = `見える幅 ${result.width}px／面の幅 ${result.frameWidth}px／列とタブ：${JSON.stringify(await editorGroupTabs(page))}／WebView の重なり：${JSON.stringify(await webviewLayers(page))}`;

      // 写真と同じ形：列の右端が窓の外へ出て、見える幅が面の幅より狭い
      expect(result.width, `写真と同じ形になっていません（${detail}）`).toBeLessThan(result.frameWidth);
      expect(result.overflowing, `見える幅の右へはみ出した要素があります（${detail}）`).toEqual([]);
    },
    { ...OPEN_PROPOSALS_LAUNCH, windowSize: { width: 640, height: 800 } }
  );
});

/**
 * 列が窓の外へ出ていなくても、列そのものが狭いときに字数を右で切らない
 * （作者の実機、2026-10-10。0.101.11）。
 *
 * 左の列を約190pxまで狭めると、ボタンの段は折り返したのに、字数の行だけ
 * 「作品 17,841字 ／ このファイル 5,563字 ／ この話…」と右で切れていた。0.100.6 の直しは
 * 列が窓の外へ出たときだけ折り返しを許していたため。いまは内訳に、数を1行に1つずつ出す。
 *
 * 列の幅を190pxへ縮める操作（境目のドラッグ）は VS Code の版で動きが変わるので、
 * ここでは**内訳の幅だけを190pxに絞って**、本物の Chromium の組版で字数が
 * 欄に収まるか・1つの数の中で切れていないかを測る。
 */
test("列そのものが狭いときも、字数の内訳は1行に1つずつ、数の途中で切れずに欄へ収まる", async () => {
  await withVsCode(
    "字数の内訳・列が狭い",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      /*
        **作品の合計が届くまで待つ。** 字数は2便に分かれて届く——「このファイル」は開いて
        すぐの count、「作品」「この話で今日」は全話を数え終えてからの counts
        （`manuscriptEditor.ts` の `sendFootCounts`）。「このファイル」が出た瞬間に塊を数えると、
        遅い機械では「このファイル」「表示倍率」の2つしか無い（ノートPC・1.141.0、2026-10-11 の
        「expected 2 to be greater than or equal to 3」。10-10 の manuscriptFootKind も同じ形）
      */
      await waitUntil(async () => (await footText(frame, "counts")).includes("作品 "), "内訳に作品の合計の字数が出る", 30_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの内訳：「${await footText(frame, "counts")}」）`);
        }
      );

      await frame.locator("#countsButton").click();
      const narrow = await frame.evaluate(() => {
        const panel = document.getElementById("countsPanel") as HTMLElement;
        panel.style.width = "190px";
        panel.style.maxWidth = "190px";
        const right = panel.getBoundingClientRect().right;
        const pieces = Array.from(document.querySelectorAll("#counts > span")) as HTMLElement[];
        return {
          count: pieces.length,
          rows: [...new Set(pieces.map((piece) => Math.round(piece.getBoundingClientRect().top)))].length,
          overflowing: pieces
            .filter((piece) => piece.getBoundingClientRect().right > right + 1)
            .map((piece) => `${piece.textContent ?? ""}（右端${Math.round(piece.getBoundingClientRect().right)}／欄${Math.round(right)}）`),
          // 塊の中で行が分かれた（＝数字の途中などで切れた）もの
          split: pieces.filter((piece) => piece.getClientRects().length > 1 || piece.getBoundingClientRect().height > 30).map((piece) => piece.textContent ?? ""),
        };
      });
      expect(narrow.count, "字数が1つずつの塊に分かれていません").toBeGreaterThanOrEqual(3);
      expect(narrow.overflowing, "字数が欄の右へはみ出しています").toEqual([]);
      expect(narrow.rows, "数が1行に1つずつ並んでいません").toBe(narrow.count);
      expect(narrow.split, "1つの数の中で行が分かれています").toEqual([]);
    },
    { windowSize: { width: 1600, height: 900 } }
  );
});

test("広い窓では、原稿エディターの上の1行に手を付けず、1段に収まる", async () => {
  await withVsCode(
    "上の1行・広い",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await waitUntil(async () => (await footText(frame, "counts")).includes("このファイル"), "内訳に字数が出る", 15_000);
      const result = await measure(page, frame);

      expect(result.width, "列が広くなっていません").toBeGreaterThan(420);
      expect(result.overflowing).toEqual([]);
      // 切れていないときは、幅に手を付けない（広いときの見た目を変えない）
      expect(result.maxWidths).toEqual(["", "", ""]);
      const rows = await frame.evaluate(
        () =>
          new Set(
            // 閉じた段のボタン（大きさ0）は数えない
            Array.from(document.querySelectorAll("#bar button"))
              .map((button) => button.getBoundingClientRect())
              .filter((box) => box.height > 0)
              .map((box) => Math.round((box.top + box.bottom) / 2))
          ).size
      );
      expect(rows, "広い窓なのに、上の1行が2段に分かれています").toBe(1);
    },
    { windowSize: { width: 1600, height: 900 } }
  );
});

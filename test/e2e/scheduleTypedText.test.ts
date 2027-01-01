/**
 * スケジュールの画面：書きかけの字が、描き直しで消えない（受付 T0084 と同じ形。設計書6.111.7）。
 * **VS Code は起こさない**（画面を出さない Edge）。拡張機能の返事だけを作り物にする。
 */
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, afterEach, expect, test } from "vitest";
import { buildSchedulePanelHtml } from "../../src/views/schedulePanelHtml";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  // ブラウザの選び方は scripts/manuscriptHarness.mjs と同じ（Mac の古い Edge には変換を模す口が無い）
  const executablePath = process.env.NOVELAI_HARNESS_BROWSER;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "msedge" }) });
}, 60_000);
afterAll(() => browser.close());

const step = (id: string, label: string, note: string) => ({ id, label, status: "todo", days: 7, due: null, doneAt: null, note, parallelWith: null, key: "", actor: "self" });
const STEPS = [step("s1", "下書き", "元のメモ"), step("s2", "推敲", "")];
type Win = { POSTED: Record<string, unknown>[]; STEPS: typeof STEPS; BOARD(select?: unknown): void };

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const boot = `<script nonce="N">
    window.POSTED = []; window.STEPS = ${JSON.stringify(STEPS)};
    window.BOARD = function (select) {
      var steps = JSON.parse(JSON.stringify(window.STEPS));
      window.postMessage({ type: "board", select: select, board: { from: "2027-01-01", to: "2027-03-01", today: "2027-01-02", hiddenCount: 0, notes: [], workload: null, holidays: [],
        columns: [{ workId: "w", title: "試しの作品", plans: [{ name: "公募", kindLabel: "公募", milestone: "2027-02-20", milestoneLabel: "締切", alerts: [], shortageDays: 0, releases: [],
          schedule: { id: "p", name: "公募", kind: "contest", steps: steps, milestone: "2027-02-20", targetChars: 100000, note: "" },
          steps: steps.map(function (s, i) { return { step: s, start: "2027-01-0" + (3 + i * 3), end: "2027-01-0" + (5 + i * 3), days: 3, lateDays: 0, overlapDays: 0, peakLoad: 1, actor: "self" }; }) }] }] } }, "*");
    };
    window.acquireVsCodeApi = function () { return { getState: function () { return null; }, setState: function () {}, postMessage: function (m) {
      window.POSTED.push(m);
      if (m.type === "setShowFinished") window.BOARD();
    } }; };
  </script>`;
  await page.setContent(buildSchedulePanelHtml("N", "'self'").replace('<script nonce="N">', () => boot + '<script nonce="N">'));
  await page.waitForSelector(".bar");
  await openStep("下書き");
});
afterEach(() => page.close());

const openStep = (label: string): Promise<void> => page.locator(".bar", { hasText: label }).first().click({ force: true });
const memo = () => page.locator("#detail textarea");
const named = (name: string) => page.locator("#detail .row", { has: page.locator("label", { hasText: name }) }).locator("input");
const press = (name: string): Promise<void> => page.locator("#detail button", { hasText: name }).first().click();
/** 拡張機能が資料を読み直して送ってくる */
const board = async (select?: unknown): Promise<void> => {
  await page.evaluate((s) => (window as unknown as Win).BOARD(s), select);
  await page.waitForTimeout(40);
};
const at = (stepId: string) => ({ workId: "w", scheduleId: "p", stepId });
const change = (id: string, patch: Record<string, unknown>): Promise<void> =>
  page.evaluate(([i, p]) => void Object.assign((window as unknown as Win).STEPS.find((s) => s.id === i) as object, p), [id, patch] as const);

test("ほかの画面の操作で描き直されても、書きかけのメモとカーソルが残る", async () => {
  await memo().fill("書きかけのメモ");
  await page.keyboard.press("Home");
  await board();
  expect(await memo().inputValue()).toBe("書きかけのメモ");
  await page.keyboard.insertText("◎");
  expect(await memo().inputValue()).toBe("◎書きかけのメモ");
  await page.locator(".scale button").last().click();
  expect(await memo().inputValue()).toBe("◎書きかけのメモ");
});

test("段を動かす・別の段を見て戻る・後ろに段を足しても、書きかけが残る", async () => {
  await memo().fill("書きかけのメモ");
  await press("↓ 後ろへ");
  await board(at("s1"));
  expect(await memo().inputValue()).toBe("書きかけのメモ");
  await openStep("推敲");
  expect(await memo().inputValue(), "別の段へは移らない").toBe("");
  await openStep("下書き");
  expect(await memo().inputValue()).toBe("書きかけのメモ");
  await named("段の名前").last().fill("校正");
  await press("足す");
  await page.evaluate((s) => void (window as unknown as Win).STEPS.push(s), step("s3", "校正", ""));
  await board(at("s3"));
  await openStep("下書き");
  expect(await memo().inputValue()).toBe("書きかけのメモ");
  expect(await named("段の名前").last().inputValue(), "足し終えた名前は残さない").toBe("");
});

test("保存した字は保存した値になり、保存を待つ間に打ち足した字は残る", async () => {
  await memo().fill("保存するメモ");
  await named("段の名前").first().fill("下書き ");
  await press("保存");
  await memo().fill("保存するメモと続き");
  await change("s1", { note: "保存するメモ", label: "下書き" });
  await board(at("s1"));
  expect(await memo().inputValue()).toBe("保存するメモと続き");
  expect(await named("段の名前").first().inputValue(), "保存で整えられた値を出す").toBe("下書き");
  // もう一度保存したあとに外で変わったら、新しい値が出る
  await press("保存");
  await change("s1", { note: "保存するメモと続き" });
  await board(at("s1"));
  await change("s1", { note: "外で直したメモ" });
  await board();
  expect(await memo().inputValue()).toBe("外で直したメモ");
});

test("［閉じる］で閉じたら書きかけは捨て、［期日を外す］で書きかけの期日は戻らない", async () => {
  await memo().fill("捨てるメモ");
  await press("閉じる");
  await openStep("下書き");
  expect(await memo().inputValue()).toBe("元のメモ");
  await change("s1", { due: "2027-01-20" });
  await board();
  await named("期日").fill("2027-01-25");
  await memo().fill("残すメモ");
  await press("期日を外す");
  await change("s1", { due: null });
  await board(at("s1"));
  expect(await named("期日").inputValue()).toBe("");
  expect(await memo().inputValue()).toBe("残すメモ");
});

test("変換の途中に届いても、変換が切れない", async () => {
  await memo().fill("");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
  await board();
  await cdp.send("Input.insertText", { text: "変換" });
  await page.waitForTimeout(80);
  expect(await memo().inputValue()).toBe("変換");
  await page.keyboard.insertText("。");
  expect(await memo().inputValue()).toBe("変換。");
});

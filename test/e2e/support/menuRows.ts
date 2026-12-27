/**
 * 左の列の「メニュー」（WebView）の操作を、探す・押す・開く・読むための入口（設計書6.113・6.124.5）。
 *
 * テストの側は「どの分類の、何という名前の操作か」だけを言い、画面の作り（`data-key`・`aria-expanded`・
 * 分類は同時に1つしか開かないこと・灰色の押し口は aria-disabled になること）はここに閉じ込める。
 * 画面の作りの元は `src/views/mainMenuHtml.ts`。
 *
 * - 作品一覧・話の一覧・提案・エクスプローラー・選ぶ窓の行は対象外（`sidebar.ts`・`workbenchDom.ts`）
 * - 分類（絵だけのボタン）は、名前が `title` にある。中の小分類（「校正・校閲」など）は見出しの字で、
 *   開け閉めは無い。`openMenuGroup` に小分類を渡すと、出ていることだけを確かめる
 * - 隠れている所（探している間の分類、畳んだ作品の一覧）の物は「無い」と答える
 */
import type { Frame, Locator, Page } from "playwright-core";
import { setSidebarPane, treeRowLabels, type SidebarPaneOptions } from "./sidebar";
import { waitUntil } from "./wait";

/**
 * メニューのどの部分か。ビューは1つなので、見る所だけが違う。
 * - `steps`・`detail`：よく使う操作・分類・探した答え（どちらを渡しても同じ）
 * - `editor`：編集者モードの状態の行と手順
 */
export type MenuName = "steps" | "detail" | "editor";

const MENU_TITLE = "メニュー";

/** どこに出ている物を、どの順で見るか。同じ名前が2か所にあるとき（「AIに相談」）は、分類の中を先にする */
const AREAS: Record<MenuName, readonly string[]> = {
  steps: ["found", "list", "quick", "cats", "works", "pick"],
  detail: ["found", "list", "quick", "cats", "works", "pick"],
  editor: ["editor", "works", "pick"],
};

/**
 * 行の指し方。文字列なら、名前がちょうどその字の物、無ければその字で始まる物。
 * `exact` なら、見えている名前がちょうどその字の物だけ
 * （手順4の「4. 修正提案・メモ（意見）」と、その中の「修正提案」を分けるため）
 */
export type MenuRowTarget = string | { exact: string };

function targetName(target: MenuRowTarget): string {
  return typeof target === "string" ? target : target.exact;
}

/* ── 画面の中を読む（このファイルの外へ出さない） ── */

interface RawRow {
  /** 画面の中での見分け（`data-key`。小分類の見出しと状態の行は `data-part`） */
  key: string;
  attr: "data-key" | "data-part";
  kind: "button" | "heading" | "line";
  area: string;
  label: string;
  description: string;
  name: string;
  expanded: string | null;
  lit: boolean;
  /** 窓の中に、上下が切れずに見えているか */
  shown: boolean;
}

/** メニューの中身の面。まだ描かれていなければ undefined */
async function menuFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) {
    const has = await frame
      .evaluate(() => document.getElementById("cats") !== null && document.querySelector("#pick button") !== null)
      .catch(() => false);
    if (has) return frame;
  }
  return undefined;
}

export async function waitMenuFrame(page: Page, timeoutMs = 20_000): Promise<Frame> {
  let frame: Frame | undefined;
  await waitUntil(async () => (frame = await menuFrame(page)) !== undefined, "メニューの中身が描かれる", timeoutMs);
  return frame as Frame;
}

/** いま出ている物を、画面の並びの順に全部読む */
async function readRows(page: Page): Promise<RawRow[]> {
  const frame = await menuFrame(page);
  if (!frame) return [];
  return frame
    .evaluate(() => {
      const textOf = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
      const found = Array.from(document.querySelectorAll<HTMLElement>("button[data-key], #list p.cap[data-part], #editor .line[data-part]"));
      return found
        .filter((el) => el.closest("[hidden]") === null)
        .map((el) => {
          const box = el.getBoundingClientRect();
          const isButton = el.tagName === "BUTTON";
          const title = el.getAttribute("title") ?? "";
          const label = el.classList.contains("cat") || el.getAttribute("data-key") === "work"
            ? title
            : textOf(el.querySelector(".t")) || textOf(el.querySelector(".nm")) || textOf(el.querySelector(".grow")) || textOf(el) || (el.getAttribute("aria-label") ?? "");
          const extra = Array.from(el.querySelectorAll(".suffix, .hint, .small")).map(textOf);
          return {
            key: el.getAttribute(isButton ? "data-key" : "data-part") ?? "",
            attr: (isButton ? "data-key" : "data-part") as "data-key" | "data-part",
            kind: (isButton ? "button" : el.classList.contains("line") ? "line" : "heading") as "button" | "heading" | "line",
            area: el.closest("#pick, #works, #quick, #editor, #found, #cats, #list")?.id ?? "",
            label,
            description: extra.join(" "),
            name: el.getAttribute("aria-label") ?? label,
            expanded: el.getAttribute("aria-expanded"),
            lit: el.classList.contains("lit"),
            shown: box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight,
          };
        });
    })
    .catch((error: unknown) => {
      // 読んでいる最中に画面が作り直されたときだけ「まだ無い」とする。読み方の誤りまで空の並びに見せない
      if (frame.isDetached() || /context was destroyed|detached/i.test(String(error))) return [];
      throw error;
    });
}

async function areaRows(page: Page, menu: MenuName): Promise<RawRow[]> {
  return (await readRows(page)).filter((row) => AREAS[menu].includes(row.area));
}

function pickRow(rows: readonly RawRow[], menu: MenuName, target: MenuRowTarget): RawRow | undefined {
  const wanted = targetName(target);
  const byArea = AREAS[menu].flatMap((area) => rows.filter((row) => row.area === area));
  const exact = byArea.find((row) => row.label === wanted && row.kind === "button") ?? byArea.find((row) => row.label === wanted);
  if (exact || typeof target !== "string") return exact;
  return byArea.find((row) => row.label.startsWith(wanted) || row.name.startsWith(wanted));
}

async function findRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<RawRow | undefined> {
  return pickRow(await areaRows(page, menu), menu, target);
}

function locatorOf(frame: Frame, row: RawRow): Locator {
  return frame.locator(`[${row.attr}=${JSON.stringify(row.key)}]`).first();
}

/** 出ていることを求めて、その物を返す。無ければ、いま出ている物を添えて落とす */
async function requireRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<Locator> {
  const row = await findRow(page, menu, target);
  if (!row) throw new Error(`メニューに「${targetName(target)}」が見つかりません（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
  return locatorOf(await waitMenuFrame(page), row);
}

/* ── 区画と見出し ── */

/** メニューの見出し（VS Code の部品）。見出しそのもの（右クリック・「…」・指を載せる）を見る件だけが使う */
export function menuHeader(page: Page): Locator {
  return page.locator(".pane-header", { has: page.locator(".title", { hasText: new RegExp(`^${MENU_TITLE}$`) }) }).first();
}

/** 見出しの中の、メニューの名前の字（囲みを描くため） */
export function menuHeaderTitle(page: Page): Locator {
  return menuHeader(page).locator(".title").first();
}

/** 見出しの「…」（その他の操作）。見出しに指が載っている間だけ見える */
export function menuHeaderMoreButton(page: Page): Locator {
  return menuHeader(page).locator(".actions .action-label.codicon-toolbar-more, .actions .codicon-toolbar-more").first();
}

/** 見出しのボタンの名前とクラス（失敗の文に添える） */
export async function menuHeaderActions(page: Page): Promise<string[]> {
  return menuHeader(page).evaluate((node) =>
    Array.from(node.querySelectorAll(".actions .action-label")).map((el) => `${el.getAttribute("aria-label")}|${el.className}`)
  );
}

/** `editor` なら校閲の手順が、ほかなら分類が出ているか */
export async function isMenuShown(page: Page, menu: MenuName): Promise<boolean> {
  const own = menu === "editor" ? ["editor"] : ["cats", "found"];
  return (await readRows(page)).some((row) => own.includes(row.area));
}

/** メニューの見出しと中身が出るまで待つ */
export async function waitMenuShown(page: Page, timeoutMs = 15_000): Promise<void> {
  await menuHeader(page).waitFor({ state: "visible", timeout: timeoutMs });
  await waitMenuFrame(page, timeoutMs);
}

/** メニューの区画を畳む（作品一覧や相談の背を高くするため。畳んであれば何もしない） */
export async function foldMenu(page: Page, options: SidebarPaneOptions = {}): Promise<void> {
  await setSidebarPane(page, menuHeader(page), false, options);
}

/** メニューの区画を開く（開いていれば何もしない） */
export async function unfoldMenu(page: Page, options: SidebarPaneOptions = {}): Promise<void> {
  await setSidebarPane(page, menuHeader(page), true, options);
}

/* ── 選んだ作品（いちばん上の大きなボタン） ── */

/** いちばん上のボタンに出ている作品の題（選んでいなければ「作品選択」）。描かれていなければ空 */
export async function menuWorkTitle(page: Page): Promise<string> {
  return (await readRows(page)).find((row) => row.key === "work")?.label ?? "";
}

/** いちばん上のボタンを押して作品の一覧を開き、題がちょうど `title` の行を押す */
export async function pickMenuWork(page: Page, title: string): Promise<void> {
  const frame = await waitMenuFrame(page);
  const big = frame.locator('[data-key="work"]');
  if ((await big.getAttribute("aria-expanded")) !== "true") await big.click();
  const pick = async () => (await readRows(page)).find((row) => row.key.startsWith("pick:") && row.label === title);
  await waitUntil(async () => (await pick()) !== undefined, `メニューの作品の一覧に「${title}」が出る`, 15_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（一覧：${JSON.stringify((await readRows(page)).filter((row) => row.area === "works").map((row) => row.label))}）`);
  });
  await locatorOf(frame, (await pick()) as RawRow).click();
}

/** いちばん上のボタンを押して出る作品の題（見たあとは畳む） */
export async function menuWorkChoices(page: Page): Promise<string[]> {
  const big = (await waitMenuFrame(page)).locator('[data-key="work"]');
  const opened = async () => (await big.getAttribute("aria-expanded")) === "true";
  const wasOpen = await opened();
  if (!wasOpen) await big.click();
  await waitUntil(opened, "メニューの作品の一覧が開く", 5_000);
  const titles = (await readRows(page)).filter((row) => row.key.startsWith("pick:")).map((row) => row.label);
  if (!wasOpen) await big.click();
  return titles;
}

/** いちばん上の［作品を閉じる］を押す */
export async function closeMenuWork(page: Page): Promise<void> {
  await (await waitMenuFrame(page)).locator('[data-key="close"]').click();
}

/* ── 行を読む（押さない。いま出ている物だけを見る） ── */

/** その物が、いま出ているか */
export async function hasMenuRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<boolean> {
  return (await findRow(page, menu, target)) !== undefined;
}

/** 出ている物の、見えている名前と添え書き（画面の並びの順。小分類の見出しは含まない） */
export async function menuRows(page: Page, menu: MenuName): Promise<Array<{ label: string; description: string }>> {
  return (await areaRows(page, menu)).filter((row) => row.kind !== "heading").map(({ label, description }) => ({ label, description }));
}

/** 出ている物の、読み上げ用の名前（件数・灰色のわけを含む。画面の並びの順） */
export async function menuRowNames(page: Page, menu: MenuName): Promise<string[]> {
  return (await areaRows(page, menu)).map((row) => row.name);
}

/** 1つの物の、見えている名前。出ていなければ空 */
export async function menuRowName(page: Page, menu: MenuName, target: MenuRowTarget): Promise<string> {
  return (await findRow(page, menu, target))?.label ?? "";
}

/** 分類の名前（画面の並びの順） */
export async function menuCategories(page: Page): Promise<string[]> {
  return (await readRows(page)).filter((row) => row.area === "cats").map((row) => row.label);
}

/** 分類・手順が開いているか。小分類は、出ていれば開いている */
export async function isMenuGroupOpen(page: Page, menu: MenuName, head: string): Promise<boolean> {
  const row = await findGroup(page, menu, head);
  return row !== undefined && (row.kind === "heading" || row.expanded === "true");
}

async function findGroup(page: Page, menu: MenuName, head: string): Promise<RawRow | undefined> {
  const rows = (await areaRows(page, menu)).filter((row) => row.label === head);
  // 分類と同じ名前の操作があっても、開け閉めする物のほうを取る
  return rows.find((row) => row.area === "cats") ?? rows.find((row) => row.kind === "heading") ?? rows.find((row) => row.expanded !== null);
}

/**
 * 出ている物のうち、`head`（分類・小分類・手順）の中の名前（画面の並びの順）。無ければ空。
 * 分類なら、小分類の名前と、小分類に入らない操作
 */
export async function drawnMenuGroupItems(page: Page, menu: MenuName, head: string): Promise<string[]> {
  const group = await findGroup(page, menu, head);
  const frame = await menuFrame(page);
  if (!group || !frame) return [];
  if (group.area === "cats" && group.expanded !== "true") return [];
  return frame.evaluate(
    ({ key, kind }) => {
      const names = (parent: Element | null): string[] =>
        Array.from(parent?.querySelectorAll("button[data-command] .t") ?? []).map((el) => (el.textContent ?? "").trim());
      const by = (attr: string, value: string): Element | null =>
        Array.from(document.querySelectorAll(`[${attr}]`)).find((el) => el.getAttribute(attr) === value) ?? null;
      if (kind === "heading") return names(by("data-part", key)?.nextElementSibling ?? null);
      if (!key.startsWith("cat:")) return names(by("data-part", `in:${key}`));
      const out: string[] = [];
      for (const el of Array.from(document.getElementById("list")?.children ?? [])) {
        if (el.matches("p.cap")) out.push((el.textContent ?? "").trim());
        else if (el.matches(".chips") && !el.previousElementSibling?.matches("p.cap")) out.push(...names(el));
      }
      return out;
    },
    { key: group.key, kind: group.kind }
  );
}

/**
 * 左の列に出ている行の名前ぜんぶ（メニューの物も、作品一覧などの行も）。
 *
 * **「〜という名前がどこにも残っていない」を見る件のための口。** メニューは木ではないので、
 * 木の行だけを読む `treeRowLabels` には入らず、それだけを見ると、無くて当たり前になって素通りする
 */
export async function allSidebarRowNames(page: Page): Promise<string[]> {
  return [...(await treeRowLabels(page)), ...(await readRows(page)).map((row) => row.name)];
}

/** 案内で光っている操作の名前と、送らずに見える所にあるか */
export async function spotlightedMenuRows(page: Page): Promise<Array<{ label: string; shown: boolean }>> {
  return (await readRows(page)).filter((row) => row.lit).map(({ label, shown }) => ({ label, shown }));
}

export interface MenuRowBadgeColors {
  /** 件数の印 */
  badges: Array<{ content: string; color: string; background: string }>;
  /** 左の列の地の色 */
  sidebarBackground: string;
  /** 印の付いた物の DOM の切れ端（色が読めなかったときに見るため） */
  html: string;
}

/** 件数の印と、その色 */
export async function menuRowBadgeColors(page: Page, menu: MenuName, target: MenuRowTarget): Promise<MenuRowBadgeColors> {
  const read = await (await requireRow(page, menu, target)).evaluate((row) => ({
    badges: Array.from(row.querySelectorAll(".count")).map((el) => {
      const style = getComputedStyle(el);
      return { content: (el.textContent ?? "").trim(), color: style.color, background: style.backgroundColor };
    }),
    html: row.outerHTML.slice(0, 1200),
  }));
  const sidebarBackground = await page.evaluate(() => {
    const sidebar = document.querySelector(".part.sidebar");
    return sidebar ? getComputedStyle(sidebar).backgroundColor : "";
  });
  return { ...read, sidebarBackground };
}

/* ── 出す・押す・開く ── */

/**
 * 探す欄に `query` を入れ、その答えが描かれるまで待つ。空なら探すのをやめ、分類へ戻す。
 *
 * 新しい答えが届くまで前の答えが出ているので、一度空にしてから入れる。待たずに読むと
 * 「〜は探しても無い」が、答えの届く前に通ってしまう。答えが0件なら「見つかりません」の1行が出る
 */
export async function searchMenu(page: Page, query: string): Promise<void> {
  const frame = await waitMenuFrame(page);
  await frame.locator("#q").fill("");
  await waitUntil(() => frame.evaluate(() => document.getElementById("cats")?.hidden === false), "探すのをやめて分類が出る", 5_000);
  if (query.trim() === "") return;
  await frame.locator("#q").fill(query);
  await waitUntil(
    () => frame.evaluate(() => document.getElementById("cats")?.hidden === true && (document.getElementById("found")?.childElementCount ?? 0) > 0),
    `「${query}」を探した答えが出る`,
    20_000
  );
}

/**
 * 操作が出るまで待ち、見える所へ送る（出なければ時間切れで落とす）。分類は開かない
 * （どの分類にあるか決めずに探すのは `revealMenuRowOpeningGroups`）
 */
export async function revealMenuRow(
  page: Page,
  menu: MenuName,
  target: MenuRowTarget,
  options: { timeoutMs?: number } = {}
): Promise<Locator> {
  let row: RawRow | undefined;
  await waitUntil(async () => (row = await findRow(page, menu, target)) !== undefined, `メニューに「${targetName(target)}」が出る`, options.timeoutMs ?? 30_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
    }
  );
  const locator = locatorOf(await waitMenuFrame(page), row as RawRow);
  await locator.scrollIntoViewIfNeeded();
  return locator;
}

/** 灰色の押し口は aria-disabled でも押せる作り（押すと、わけを出す）なので、そのときだけ待たずに押す */
async function press(locator: Locator): Promise<void> {
  const disabled = (await locator.getAttribute("aria-disabled")) === "true";
  await locator.click(disabled ? { force: true } : {});
}

/** 見える所まで出してから押す */
export async function pressMenuRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<void> {
  await press(await revealMenuRow(page, menu, target));
}

/** 出ている字（名前と、名前の右の薄字。灰色のわけもここに出る） */
export async function menuRowText(page: Page, menu: MenuName, target: MenuRowTarget): Promise<string> {
  const locator = await revealMenuRow(page, menu, target);
  return (await locator.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

/** 探す欄で探してから押す（いまの分類に並ばない操作。作品を選んでいる間の「作者／編集者切替」など） */
export async function pressSearchedMenuRow(page: Page, name: string): Promise<void> {
  await searchMenu(page, name);
  await pressMenuRow(page, "detail", { exact: name });
}

async function setMenuGroup(page: Page, menu: MenuName, head: string, open: boolean): Promise<void> {
  const frame = await waitMenuFrame(page);
  // 探している間は分類が隠れている（光らせたときも、探した形になることがある）
  if (menu !== "editor" && (await frame.locator("#q").inputValue()) !== "") await searchMenu(page, "");
  let group: RawRow | undefined;
  await waitUntil(async () => (group = await findGroup(page, menu, head)) !== undefined, `メニューに「${head}」が出る`, 20_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
  });
  if ((group as RawRow).kind === "heading") return;
  if ((await isMenuGroupOpen(page, menu, head)) === open) return;
  await locatorOf(frame, group as RawRow).click();
  await waitUntil(async () => (await isMenuGroupOpen(page, menu, head)) === open, `メニューの「${head}」が${open ? "開く" : "畳まれる"}`);
}

/** 分類・手順を開く（開いていれば何もしない）。小分類なら、出ていることを確かめる */
export async function openMenuGroup(page: Page, menu: MenuName, head: string): Promise<void> {
  await setMenuGroup(page, menu, head, true);
}

/** 分類・手順を畳む（畳んであれば何もしない）。小分類は畳めないので何もしない */
export async function closeMenuGroup(page: Page, menu: MenuName, head: string): Promise<void> {
  await setMenuGroup(page, menu, head, false);
}

/** 分類・小分類・手順を開き、中の名前を画面の並びの順に返す */
export async function menuGroupItems(page: Page, menu: MenuName, head: string): Promise<string[]> {
  await openMenuGroup(page, menu, head);
  await waitUntil(async () => (await drawnMenuGroupItems(page, menu, head)).length > 0, `「${head}」の中身が描かれる`, 10_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（出ている物：${JSON.stringify(await menuRows(page, menu))}）`);
  });
  // 「〜が無い」を見る件があるので、出始めた途端に読まず、落ち着いてから読み直す
  await page.waitForTimeout(500);
  return drawnMenuGroupItems(page, menu, head);
}

/** どの分類の中にあるか決めずに、分類を順に開いて探し、見える所へ出す */
export async function revealMenuRowOpeningGroups(page: Page, head: string): Promise<void> {
  const seen: string[] = [];
  await waitUntil(async () => (await menuCategories(page)).length > 0, "メニューに分類が並ぶ", 20_000);
  for (const category of await menuCategories(page)) {
    await openMenuGroup(page, "detail", category);
    const items = (await areaRows(page, "detail")).filter((row) => row.area === "list");
    seen.push(...items.map((row) => row.label));
    const hit = items.find((row) => row.kind === "button" && row.label === head);
    if (!hit) continue;
    await locatorOf(await waitMenuFrame(page), hit).scrollIntoViewIfNeeded();
    return;
  }
  throw new Error(`メニューのどの分類にも「${head}」がありません（見た行：${seen.join(" / ")}）`);
}

/* ── 写真と動画（囲み・描いたカーソルのために、全体が見えていることまで求める） ── */

/** 囲む・カーソルを当てる所。小分類の見出しも指せる */
export async function menuRowSpot(page: Page, menu: MenuName, target: MenuRowTarget): Promise<Locator> {
  return requireRow(page, menu, target);
}

/** メニューの中に、上下が切れずに見えているか */
export async function isMenuRowFullyShown(page: Page, menu: MenuName, target: MenuRowTarget): Promise<boolean> {
  return (await findRow(page, menu, target))?.shown === true;
}

/** メニューの中に、切れずに収まる所まで送る */
export async function showMenuRowFully(page: Page, menu: MenuName, target: MenuRowTarget): Promise<void> {
  await revealMenuRow(page, menu, target);
  await waitUntil(() => isMenuRowFullyShown(page, menu, target), `メニューの「${targetName(target)}」が切れずに見える`, 5_000);
}

/** メニューの中身を一番上まで戻す */
export async function scrollMenuToTop(page: Page): Promise<void> {
  const frame = await waitMenuFrame(page);
  await frame.evaluate(() => {
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  });
  await page.waitForTimeout(300);
}

/**
 * 左の列のメニュー（簡単ステップメニュー・詳細メニュー・編集者メニュー）の行と区画を、
 * 探す・押す・開く・読むための入口（設計書6.113・6.124.5）。
 *
 * **メニューの作り替え（6.124.5 の2-2）のとき、中身を替えるのはこのファイル。**
 * いまの3つのメニューは VS Code の木のビューで、このあと WebView の「メニュー」1つに替わる。
 * テストの側は「どのメニューの、何という名前の行か」だけを言い、木の作り（行のクラス・
 * aria の印・見えている行しか描かれないので送って探す・区画を畳んで背を高くする）は
 * ここに閉じ込める。
 *
 * - 作品一覧・話の一覧・提案・エクスプローラー・選ぶ窓の行は対象外（`sidebar.ts`・`workbenchDom.ts`）
 * - 行は、渡したメニューの区画の中だけで探す（同じ名前の行が2つのメニューにあるため）。
 *   畳んだ区画は VS Code が中身ごと DOM から外すので、畳んだメニューの行は「無い」になる
 */
import type { Locator, Page } from "playwright-core";
import { setSidebarPane, treeRowLabels, treeRowSelector, type SidebarPaneOptions } from "./sidebar";
import { waitUntil } from "./wait";

/** どのメニューか：簡単ステップメニュー（作者モードだけ）・詳細メニュー・編集者メニュー（編集者モードだけ） */
export type MenuName = "steps" | "detail" | "editor";

const MENU_TITLES: Record<MenuName, string> = {
  steps: "簡単ステップメニュー",
  detail: "詳細メニュー",
  editor: "編集者メニュー",
};

/** 画面に出ているメニューの名前（見出しの字） */
export function menuTitle(menu: MenuName): string {
  return MENU_TITLES[menu];
}

/**
 * 行の指し方。文字列なら、行の名前がその字で始まる行。`exact` なら、見えている名前がちょうどその字の行
 * （手順4の「4. 修正提案・メモ（意見）」と、その中の「修正提案」を分けるため）
 */
export type MenuRowTarget = string | { exact: string };

function targetName(target: MenuRowTarget): string {
  return typeof target === "string" ? target : target.exact;
}

/* ── 木の作り（このファイルの外へ出さない） ── */

function menuPane(page: Page, menu: MenuName): Locator {
  return page.locator(".pane", { has: page.locator(".pane-header", { hasText: MENU_TITLES[menu] }) }).first();
}

function menuBody(page: Page, menu: MenuName): Locator {
  return menuPane(page, menu).locator(".pane-body").first();
}

function menuRow(page: Page, menu: MenuName, target: MenuRowTarget): Locator {
  const pane = menuPane(page, menu);
  if (typeof target === "string") return pane.locator(treeRowSelector(target)).first();
  const exact = new RegExp(`^${target.exact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return pane.locator(".monaco-list-row", { has: page.locator(".label-name", { hasText: exact }) }).first();
}

/**
 * メニューの中身を送る。選びを動かさないよう、キーでなくホイールで送る。
 * 上に貼り付く見出し（sticky scroll）の上で回すとその先へ送れないので、区画の下寄りで回す
 */
async function wheelMenu(page: Page, menu: MenuName, deltaY: number): Promise<boolean> {
  const box = await menuBody(page, menu).boundingBox();
  if (!box) return false;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
  await page.mouse.wheel(0, deltaY);
  return true;
}

interface RawRow {
  label: string;
  description: string;
  name: string;
  level: number;
}

/** 描かれている行を並びの順に読む（DOM の順は並びの順と限らないので、番号で並べる） */
async function readRows(page: Page, menu: MenuName): Promise<RawRow[]> {
  return page.evaluate((title) => {
    const pane = Array.from(document.querySelectorAll(".pane")).find((node) =>
      (node.querySelector(".pane-header")?.textContent ?? "").includes(title)
    );
    if (!pane) return [];
    return Array.from(pane.querySelectorAll<HTMLElement>(".monaco-list-row"))
      .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
      .map((row) => {
        const name = row.getAttribute("aria-label") ?? "";
        return {
          label: (row.querySelector(".label-name")?.textContent ?? name).trim(),
          description: (row.querySelector(".label-description")?.textContent ?? "").trim(),
          name,
          level: Number(row.getAttribute("aria-level") ?? "0"),
        };
      });
  }, MENU_TITLES[menu]);
}

/* ── 区画と見出し ── */

/**
 * メニューの見出し。見出しは VS Code の部品で、中身が WebView に替わってもこの形のまま残る。
 * 見出しそのもの（右クリック・「…」・指を載せる）を見る件だけが使う
 */
export function menuHeader(page: Page, menu: MenuName): Locator {
  return page.locator(".pane-header", { hasText: MENU_TITLES[menu] }).first();
}

/** 見出しの中の、メニューの名前の字（囲みを描くため） */
export function menuHeaderTitle(page: Page, menu: MenuName): Locator {
  return menuHeader(page, menu).locator(".title").first();
}

/** 見出しの字ぜんぶ（名前と、右の添え書き）。見出しは畳んでも、中を送っても隠れない */
export async function menuHeaderText(page: Page, menu: MenuName): Promise<string> {
  return ((await menuHeader(page, menu).textContent({ timeout: 5_000 }).catch(() => "")) ?? "").trim();
}

/** 見出しに指を載せて、出てきたボタン `label` を押す */
export async function pressMenuHeaderButton(page: Page, menu: MenuName, label: string): Promise<void> {
  const header = menuHeader(page, menu);
  await header.hover();
  await header.locator(`.action-label[aria-label="${label}"]`).first().click();
}

/** 見出しの「…」（その他の操作）。見出しに指が載っている間だけ見える */
export function menuHeaderMoreButton(page: Page, menu: MenuName): Locator {
  return menuHeader(page, menu).locator(".actions .action-label.codicon-toolbar-more, .actions .codicon-toolbar-more").first();
}

/** 見出しのボタンの名前とクラス（失敗の文に添える） */
export async function menuHeaderActions(page: Page, menu: MenuName): Promise<string[]> {
  return menuHeader(page, menu).evaluate((node) =>
    Array.from(node.querySelectorAll(".actions .action-label")).map((el) => `${el.getAttribute("aria-label")}|${el.className}`)
  );
}

/** メニューが左の列に出ているか（畳んであっても、見出しがあれば「出ている」） */
export async function isMenuShown(page: Page, menu: MenuName): Promise<boolean> {
  return (await menuHeader(page, menu).count()) > 0;
}

/** メニューの見出しが見えるまで待つ */
export async function waitMenuShown(page: Page, menu: MenuName, timeoutMs = 15_000): Promise<void> {
  await menuHeader(page, menu).waitFor({ state: "visible", timeout: timeoutMs });
}

/**
 * メニューの区画を畳む（畳んであれば何もしない）。**何のために場所を空けるかを必ず言う**：
 * - `"menu"`：別のメニューの背を高くするため。メニューが1つになれば要らなくなる（そのとき何もしない）
 * - `"others"`：作品一覧や相談の背を高くするため。メニューが1つになっても、そのメニューを畳む
 */
export async function foldMenu(page: Page, menu: MenuName, roomFor: "menu" | "others", options: SidebarPaneOptions = {}): Promise<void> {
  // いまはメニューごとに区画が分かれているので、どちらのためでも同じように畳む
  void roomFor;
  await setSidebarPane(page, MENU_TITLES[menu], false, options);
}

/** メニューの区画を開く（開いていれば何もしない） */
export async function unfoldMenu(page: Page, menu: MenuName, options: SidebarPaneOptions = {}): Promise<void> {
  await setSidebarPane(page, MENU_TITLES[menu], true, options);
}

/* ── 行を読む（送らない・押さない。いま描かれている行だけを見る） ── */

/** その行が、いま描かれているか */
export async function hasMenuRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<boolean> {
  return (await menuRow(page, menu, target).count()) > 0;
}

/** 描かれている行の、見えている名前と右の説明（並びの順） */
export async function menuRows(page: Page, menu: MenuName): Promise<Array<{ label: string; description: string }>> {
  return (await readRows(page, menu)).map(({ label, description }) => ({ label, description }));
}

/** 描かれている行の、読み上げ用の名前（添え書きを含む。並びの順） */
export async function menuRowNames(page: Page, menu: MenuName): Promise<string[]> {
  return (await readRows(page, menu)).map((row) => row.name);
}

/** 1つの行の、読み上げ用の名前（添え書きを含む）。描かれていなければ空 */
export async function menuRowName(page: Page, menu: MenuName, target: MenuRowTarget): Promise<string> {
  if (!(await hasMenuRow(page, menu, target))) return "";
  return (await menuRow(page, menu, target).getAttribute("aria-label")) ?? "";
}

/** 分類が開いているか */
export async function isMenuGroupOpen(page: Page, menu: MenuName, head: string): Promise<boolean> {
  return (await menuRow(page, menu, head).getAttribute("aria-expanded")) === "true";
}

/** 描かれている行のうち、分類 `head` の直下にある行の名前（並びの順）。`head` の行が無ければ空 */
export async function drawnMenuGroupItems(page: Page, menu: MenuName, head: string): Promise<string[]> {
  const rows = await readRows(page, menu);
  const exact = rows.findIndex((row) => row.label === head);
  const index = exact >= 0 ? exact : rows.findIndex((row) => row.name.startsWith(head));
  if (index < 0) return [];
  const level = rows[index].level;
  const items: string[] = [];
  for (const row of rows.slice(index + 1)) {
    if (row.level <= level) break;
    if (row.level === level + 1) items.push(row.label);
  }
  return items;
}

/**
 * 左の列に描かれている行の名前ぜんぶ（メニューの行も、作品一覧などの行も）。
 *
 * **「〜という名前がどこにも残っていない」を見る件のための口。** メニューが木でなくなると、
 * 木の行だけを読む `treeRowLabels` にはメニューの行が入らず、無くて当たり前になって素通りする。
 * 作り替えのときは、ここでメニューの行を足す
 */
export async function allSidebarRowNames(page: Page): Promise<string[]> {
  return treeRowLabels(page);
}

/** 案内で光っている（「▶」の印が付いている）行の名前と、選ばれているか。左の列ぜんぶから探す */
export async function spotlightedMenuRows(page: Page): Promise<Array<{ label: string; selected: boolean }>> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".monaco-list-row"))
      .filter((row) =>
        Array.from(row.querySelectorAll<HTMLElement>("*")).some((el) => {
          // 飾りの札は擬似要素の content に入る（DOM の字にはならない）
          const after = getComputedStyle(el, "::after").content;
          return after.includes("▶") || (el.textContent ?? "").includes("▶");
        })
      )
      .map((row) => ({ label: row.getAttribute("aria-label") ?? "", selected: row.getAttribute("aria-selected") === "true" }))
  );
}

export interface MenuRowBadgeColors {
  /** 行の中で、疑似要素（::after）に字の入っているもの（VS Code の印の描き方） */
  badges: Array<{ content: string; color: string }>;
  /** 行の名前の色。印の色は名前にも付く */
  labelColor: string;
  /** 左の列の地の色 */
  sidebarBackground: string;
  /** 行の DOM の切れ端（印の在りかが VS Code のバージョンで変わったときに読むため） */
  html: string;
}

/** 行に付いた件数の印と、その色 */
export async function menuRowBadgeColors(page: Page, menu: MenuName, target: MenuRowTarget): Promise<MenuRowBadgeColors> {
  return menuRow(page, menu, target).evaluate((row) => {
    const badges: Array<{ content: string; color: string }> = [];
    for (const element of [row, ...Array.from(row.querySelectorAll("*"))]) {
      const after = getComputedStyle(element, "::after");
      const content = after.content;
      if (content && content !== "none" && content !== "normal" && content !== '""') {
        badges.push({ content, color: after.color });
      }
    }
    const name = row.querySelector(".label-name");
    const sidebar = document.querySelector(".part.sidebar");
    return {
      badges,
      labelColor: name ? getComputedStyle(name).color : "",
      sidebarBackground: sidebar ? getComputedStyle(sidebar).backgroundColor : "",
      html: row.outerHTML.slice(0, 1200),
    };
  });
}

/* ── 行を出す・押す・開く ── */

/**
 * 行が描かれるまでメニューを送り、見える所へ出す（見つからなければ時間切れで落とす）。
 *
 * VS Code の木は見えている行しか描かない（仮想化）。窓が狭いと、開いた分類の下のほうの行は描かれず、
 * 探しても見つからない（2026-10-10 ノートPC。`NOVELAI_E2E_WINDOW=1024x640` でも同じ形に落ちる）。まず下へ送り、端に着いても（並びが変わらなくなっても）
 * 出なければ上へ戻す——分類を畳んだあとは行が上へ流れ、上にあることもある。描き直しの途中かも
 * しれないので、端まで見ても諦めず、時間切れまで往復する。
 * `appearMs` を渡すと、送り始める前にその間だけ待つ（写真を撮る件で、余計に送らないため）
 */
export async function revealMenuRow(
  page: Page,
  menu: MenuName,
  target: MenuRowTarget,
  options: { timeoutMs?: number; appearMs?: number } = {}
): Promise<void> {
  const row = menuRow(page, menu, target);
  if (options.appearMs) await row.waitFor({ state: "attached", timeout: options.appearMs }).catch(() => undefined);
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  let direction = 1;
  let last = "";
  let unchanged = 0;
  while ((await row.count()) === 0) {
    if (Date.now() > deadline) {
      throw new Error(`${MENU_TITLES[menu]}に「${targetName(target)}」の行が見つかりません（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
    }
    const sent = await wheelMenu(page, menu, 120 * direction);
    await page.waitForTimeout(200);
    if (!sent) continue;
    const now = (await menuRowNames(page, menu)).join("\n");
    unchanged = now === last ? unchanged + 1 : 0;
    last = now;
    if (unchanged >= 3) {
      direction = -direction;
      unchanged = 0;
    }
  }
  await row.scrollIntoViewIfNeeded();
}

/** 行を見える所まで出してから押す */
export async function pressMenuRow(page: Page, menu: MenuName, target: MenuRowTarget): Promise<void> {
  await revealMenuRow(page, menu, target);
  await menuRow(page, menu, target).click();
}

/** 行に出ている字（名前と、名前の右の薄字。灰色の理由もここに出る）。見える所まで出してから読む */
export async function menuRowText(page: Page, menu: MenuName, target: MenuRowTarget): Promise<string> {
  await revealMenuRow(page, menu, target);
  return (await menuRow(page, menu, target).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

async function setMenuGroup(page: Page, menu: MenuName, head: string, open: boolean, appearMs?: number): Promise<void> {
  const attempts = 4;
  for (let attempt = 1; ; attempt++) {
    await revealMenuRow(page, menu, head, { appearMs });
    // 押し直しの前にも見る：前の回の押しが遅れて届いていれば、もう一度押すと元へ戻ってしまう
    if ((await isMenuGroupOpen(page, menu, head)) === open) return;
    const clicked = await menuRow(page, menu, head)
      .click(attempt < attempts ? { timeout: 5_000 } : {})
      .then(() => true)
      .catch((error: unknown) => {
        if (attempt >= attempts) throw error;
        return false;
      });
    if (clicked) break;
    /*
      **行が区画の見出しの下に隠れていたら、少し上へ戻してから押し直す。** Mac（1440×795、2026-11-07）で、
      「新作構想」の行は visible・stable なのに「詳細メニュー」の見出しが押す点を覆い、30秒待って落ちた。
      scrollIntoView は木の中の送りを動かさないので、ホイールで上へ戻す
    */
    await wheelMenu(page, menu, -60);
    await page.waitForTimeout(300);
  }
  await waitUntil(
    async () => (await isMenuGroupOpen(page, menu, head)) === open,
    `${MENU_TITLES[menu]}の「${head}」が${open ? "開く" : "畳まれる"}`
  );
}

/** 分類を開く（開いていれば何もしない） */
export async function openMenuGroup(page: Page, menu: MenuName, head: string, options: { appearMs?: number } = {}): Promise<void> {
  await setMenuGroup(page, menu, head, true, options.appearMs);
}

/** 分類を畳む（畳んであれば何もしない） */
export async function closeMenuGroup(page: Page, menu: MenuName, head: string, options: { appearMs?: number } = {}): Promise<void> {
  await setMenuGroup(page, menu, head, false, options.appearMs);
}

/** 分類を開き、直下の行の名前を並びの順に返す */
export async function menuGroupItems(page: Page, menu: MenuName, head: string): Promise<string[]> {
  await openMenuGroup(page, menu, head);
  await waitUntil(async () => (await drawnMenuGroupItems(page, menu, head)).length > 0, `「${head}」の子の行が描かれる`, 10_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（区画の行：${JSON.stringify(await menuRows(page, menu))}）`);
    }
  );
  // 「〜が無い」を見る件があるので、出始めた途端に読まず、落ち着いてから読み直す
  await page.waitForTimeout(500);
  return drawnMenuGroupItems(page, menu, head);
}

/** どの分類の中にあるか決めずに、畳まれた分類を上から開きながら行を探し、見える所へ出す */
export async function revealMenuRowOpeningGroups(page: Page, menu: MenuName, head: string): Promise<void> {
  const row = menuRow(page, menu, head);
  const closed = menuPane(page, menu).locator('.monaco-list-row[aria-expanded="false"]');
  for (let attempt = 0; attempt < 30 && (await row.count()) === 0; attempt++) {
    if ((await closed.count()) > 0) {
      await closed.first().click();
      await page.waitForTimeout(300);
      continue;
    }
    await wheelMenu(page, menu, 120);
    await page.waitForTimeout(150);
  }
  if ((await row.count()) === 0) {
    throw new Error(`${MENU_TITLES[menu]}に「${head}」が見つかりません（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
  }
  await row.scrollIntoViewIfNeeded();
}

/* ── いちばん上の行（簡単ステップメニューの「選択作品：〜」） ── */

/**
 * いちばん上の行の名前。光らせると中身が下へ送られ、いちばん上が描かれなくなるので、
 * 描かれていなければ上へ戻してから読む
 */
export async function menuTopRowLabel(page: Page, menu: MenuName): Promise<string> {
  const read = () =>
    page.evaluate((title) => {
      const pane = Array.from(document.querySelectorAll(".pane")).find((node) =>
        (node.querySelector(".pane-header")?.textContent ?? "").includes(title)
      );
      const top = Array.from(pane?.querySelectorAll<HTMLElement>(".monaco-list-row") ?? []).find((row) => row.dataset.index === "0");
      return top ? (top.querySelector(".label-name")?.textContent ?? top.getAttribute("aria-label") ?? "").trim() : undefined;
    }, MENU_TITLES[menu]);
  for (let attempt = 0; attempt < 10; attempt++) {
    const label = await read();
    if (label !== undefined) return label;
    await wheelMenu(page, menu, -600);
    await page.waitForTimeout(150);
  }
  return "（最上段が描かれていません）";
}

/* ── 写真と動画（囲み・描いたカーソルのために、行ぜんぶが見えていることまで求める） ── */

/** 行の中の名前の字（行の箱は幅いっぱいなので、囲む・カーソルを当てるのは字のほう） */
export function menuRowSpot(page: Page, menu: MenuName, target: MenuRowTarget): Locator {
  return menuRow(page, menu, target).locator(".label-name, .monaco-highlighted-label").first();
}

/** 行が、メニューの中に切れずに収まって見えているか */
export async function isMenuRowFullyShown(page: Page, menu: MenuName, target: MenuRowTarget): Promise<boolean> {
  const row = menuRow(page, menu, target);
  if ((await row.count()) === 0) return false;
  const box = await menuBody(page, menu).boundingBox();
  const rowBox = await row.boundingBox();
  return box !== null && rowBox !== null && rowBox.y >= box.y && rowBox.y + rowBox.height <= box.y + box.height;
}

/** 行がメニューの中に切れずに収まるまで、少しずつ送る */
export async function showMenuRowFully(page: Page, menu: MenuName, target: MenuRowTarget): Promise<void> {
  const row = menuRow(page, menu, target);
  const box = await menuBody(page, menu).boundingBox();
  if (!box) throw new Error(`「${MENU_TITLES[menu]}」の区画が見えません`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40 && !(await isMenuRowFullyShown(page, menu, target)); i++) {
    // 上にあるのか下にあるのかを、描かれていれば位置で、無ければ下へ送って探す
    const rowBox = (await row.count()) > 0 ? await row.boundingBox() : null;
    await page.mouse.wheel(0, rowBox && rowBox.y < box.y ? -60 : 60);
    await page.waitForTimeout(150);
  }
  if (!(await isMenuRowFullyShown(page, menu, target))) {
    throw new Error(`「${MENU_TITLES[menu]}」に「${targetName(target)}」の行が出ません（いまの行：${(await menuRowNames(page, menu)).join(" / ")}）`);
  }
}

/** メニューの中身を一番上まで戻す（前の操作で下へ送ったままのことがある） */
export async function scrollMenuToTop(page: Page, menu: MenuName): Promise<void> {
  const box = await menuBody(page, menu).boundingBox();
  if (!box) return;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(300);
}
